// Signed lane requests for the Vercel wake-up candidate. The signature is the Site's own `signSchedulerRequest`
// (legacy and v2), and the result shapes, timeouts, body bound and Retry-After rules mirror scheduler-service/index.mjs.
import {signSchedulerRequest} from '@/lib/oron/scheduler-ingress';
import {LIMITS,STUDENT_TOPIC_WATCH_PATH,TICK_PATH,type LaneName,type SchedulerConfig} from './contract';

export type LaneResult={ok:boolean;accepted:boolean;duplicate?:boolean;status:number;at:number;error?:string;failure?:{phase:string;category:string};
 degraded?:{segment:string;category:string};retryAfterMs?:number;counts?:Record<string,number>};
type Target=Pick<SchedulerConfig,'targetOrigin'|'secret'|'siteAccessToken'|'caller'>;

const failureCategories=new Map([['ENOTFOUND','dns'],['EAI_AGAIN','dns'],['ECONNREFUSED','refused'],['ECONNRESET','socket'],['EPIPE','socket'],['UND_ERR_SOCKET','socket'],
 ['UND_ERR_CONNECT_TIMEOUT','connect_timeout'],['UND_ERR_HEADERS_TIMEOUT','headers_timeout'],['UND_ERR_BODY_TIMEOUT','body_timeout'],
 ['CERT_HAS_EXPIRED','tls'],['ERR_TLS_CERT_ALTNAME_INVALID','tls'],['UNABLE_TO_VERIFY_LEAF_SIGNATURE','tls']]);

export async function laneHeaders(secret:string,now:number,path:string,caller?:{automationId:string}):Promise<Record<string,string>>{
 const timestamp=String(Math.floor(now/1000));
 const nonce=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
 const declared=caller?JSON.stringify(caller):undefined;
 return {'content-type':'application/json','x-oron-timestamp':timestamp,'x-oron-nonce':nonce,...(declared?{'x-oron-scheduler-caller':declared}:{}),
  authorization:(declared?'Oron-HMAC-v2 ':'Oron-HMAC ')+await signSchedulerRequest(secret,timestamp,nonce,path,declared)};
}
function headerRetryDelay(response:Response,now:number){
 if(response.status!==429&&response.status!==503)return 0;
 const value=response.headers.get('retry-after');
 if(!value)return 0;
 if(/^\d+$/.test(value))return Math.min(Number(value)*1000,LIMITS.backoffMaxMs);
 const at=Date.parse(value);
 return Number.isFinite(at)&&new Date(at).toUTCString()===value?Math.max(0,at-now):0;
}
async function boundedText(response:Response,phase:{value:string}){
 const reader=response.body?.getReader();let text='',size=0;const decoder=new TextDecoder();
 try{while(reader){const part=await reader.read();if(part.done){text+=decoder.decode();break;}size+=part.value.byteLength;if(size>LIMITS.maxBodyChars){phase.value='body_limit';throw new Error('oversized');}text+=decoder.decode(part.value,{stream:true});}}
 finally{await reader?.cancel().catch(()=>{});}
 return text;
}
function failureOf(error:unknown,timedOut:boolean,phase:string){
 const code=(error as {cause?:{code?:string};code?:string}|null)?.cause?.code??(error as {code?:string}|null)?.code;
 return {phase,category:timedOut?'deadline':phase==='body_limit'?'size_limit':failureCategories.get(String(code))??'unknown'};
}

/** One signed request to the exact configured origin. Redirects are errors, so a signature never follows one to another host. */
export async function sendLane(target:Target,lane:LaneName,fetchImpl:typeof fetch,now:number):Promise<LaneResult>{
 const tick=lane==='tick',path=tick?TICK_PATH:STUDENT_TOPIC_WATCH_PATH;
 const url=new URL(path,target.targetOrigin);
 if(url.origin!==target.targetOrigin||url.pathname!==path)return {ok:false,accepted:false,status:0,at:now,error:'target_mismatch',failure:{phase:'request',category:'target'}};
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),tick?LIMITS.requestTimeoutMs:LIMITS.studentTopicWatchTimeoutMs);
 let httpStatus=0,headerDelay=0;const phase={value:'request'};
 try{
  const response=await fetchImpl(url.href,{method:'POST',headers:{...await laneHeaders(target.secret,now,path,target.caller),...(target.siteAccessToken?{'OAI-Sites-Authorization':`Bearer ${target.siteAccessToken}`}:{})},body:tick?'{}':'',redirect:'error',signal:controller.signal});
  httpStatus=response.status;headerDelay=headerRetryDelay(response,now);
  if(!tick&&!response.ok){await response.body?.cancel().catch(()=>{});return {ok:false,accepted:false,status:httpStatus,at:now,...(headerDelay>0?{retryAfterMs:headerDelay}:{})};}
  phase.value='body';
  const text=await boundedText(response,phase);
  let body:Record<string,unknown>|null=null;try{body=JSON.parse(text);}catch{body=null;}
  if(!tick){
   const counts=['checked','changes','sent','failed'];
   if(!body||body.ok!==true||counts.some(key=>!Number.isSafeInteger(body![key])||(body![key] as number)<0))return {ok:false,accepted:false,status:httpStatus,at:now,error:'invalid_response'};
   return {ok:true,accepted:true,status:httpStatus,at:now,counts:Object.fromEntries(counts.map(key=>[key,body![key] as number]))};
  }
  const raw=body&&typeof body.degraded==='object'&&body.degraded?body.degraded as Record<string,unknown>:null;
  const degraded=raw?{segment:String(raw.segment||'unknown'),category:String(raw.category||'unknown')}:null;
  const bodyDelay=Number((raw&&raw.retryAfterMs)||(body&&body.retryAfterMs)||0);
  const retryAfterMs=Math.max(headerDelay,Number.isFinite(bodyDelay)?bodyDelay:0);
  return {ok:response.ok,status:response.status,accepted:!!(body&&body.ok),duplicate:!!(body&&body.duplicate),at:now,...(degraded?{degraded}:{}),...(Number.isFinite(retryAfterMs)&&retryAfterMs>0?{retryAfterMs:Math.min(LIMITS.backoffMaxMs,retryAfterMs)}:{})};
 }catch(error){
  const timedOut=controller.signal.aborted;
  return {ok:false,accepted:false,status:httpStatus,at:now,error:timedOut?'timeout':'unreachable',failure:failureOf(error,timedOut,phase.value),
   ...(tick&&headerDelay>0?{retryAfterMs:Math.min(LIMITS.backoffMaxMs,headerDelay)}:{})};
 }finally{clearTimeout(timer);}
}
