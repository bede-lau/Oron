// Oron scheduler service (B2a): a separate, minimal deployable that wakes the Site on an interval.
// It owns no data and sends no user notifications; it only signs and POSTs an empty tick to the
// Site's authenticated scheduler ingress. The Site decides what, if anything, is due and still
// applies its own opt-ins, quiet hours, pause/cancel and uncertain-delivery rules.
// Opt-in: nothing runs unless ENABLED=true and both ORON_SITE_URL and ORON_SCHEDULER_SECRET are set.
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {dirname} from 'node:path';

export const TICK_PATH='/api/scheduler/tick';
export const STUDENT_TOPIC_WATCH_PATH='/api/scheduler/student-topic-watches';
export const LIMITS={minIntervalMs:15_000,maxIntervalMs:3_600_000,requestTimeoutMs:120_000,studentTopicWatchTimeoutMs:30_000,maxBodyChars:4_000,backoffMaxMs:600_000};

export function signTick(secret,{timestamp,nonce,path=TICK_PATH,caller}){
 const prefix=timestamp+'.'+nonce+'.'+path;
 return createHmac('sha256',secret).update(caller?'v2.'+prefix+'.'+caller:prefix).digest('hex');
}
export function tickHeaders(secret,now=Date.now(),identity,path=TICK_PATH){
 const timestamp=String(Math.floor(now/1000)),nonce=randomBytes(16).toString('hex');
 const caller=identity?JSON.stringify(identity):undefined;
 return {'content-type':'application/json','x-oron-timestamp':timestamp,'x-oron-nonce':nonce,
  ...(caller?{'x-oron-scheduler-caller':caller}:{}),
  authorization:(caller?'Oron-HMAC-v2 ':'Oron-HMAC ')+signTick(secret,{timestamp,nonce,path,caller})};
}
function configuredCaller(env,problems){
 if(env.ORON_SCHEDULER_PROTOCOL==='legacy')return undefined;
 if(env.ORON_SCHEDULER_PROTOCOL && env.ORON_SCHEDULER_PROTOCOL!=='auto'){problems.push('ORON_SCHEDULER_PROTOCOL must be auto or legacy');return undefined;}
 const caller={};
 const fields=[['automationId','ORON_AUTOMATION_ID',/^[a-z][a-z0-9-]{0,49}$/],
  ...[['serviceId','RAILWAY_SERVICE_ID'],['deploymentId','RAILWAY_DEPLOYMENT_ID'],['replicaId','RAILWAY_REPLICA_ID']].map(([field,name])=>[field,name,/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i])];
 for(const [field,name,pattern] of fields){
  const value=env[name];
  if(!value)continue;
  if(typeof value!=='string'||!pattern.test(value)||value===env.ORON_SCHEDULER_SECRET||value===env.ORON_SITE_ACCESS_TOKEN){problems.push(name+' has an invalid identifier format');continue;}
  caller[field]=value;
 }
 return Object.keys(caller).length?caller:undefined;
}
export function safeEqual(a,b){const x=Buffer.from(String(a));const y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y);}

export function readConfig(env=process.env){
 const enabled=env.ENABLED==='true';
 const siteUrl=String(env.ORON_SITE_URL||'').replace(/\/+$/,'');
 const secret=String(env.ORON_SCHEDULER_SECRET||'');
 const siteAccessToken=String(env.ORON_SITE_ACCESS_TOKEN||'');
 const interval=Math.min(LIMITS.maxIntervalMs,Math.max(LIMITS.minIntervalMs,Number(env.ORON_TICK_INTERVAL_MS)||60_000));
 const studentTopicWatchWorker=env.ORON_STUDENT_TOPIC_WATCH_WORKER==='true';
 const problems=[];
 if(!enabled)problems.push('ENABLED is not true');
 if(!/^https:\/\//.test(siteUrl)&&!(env.ORON_ALLOW_HTTP_FIXTURE==='true'&&/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(siteUrl)))problems.push('ORON_SITE_URL must be https (loopback http only with ORON_ALLOW_HTTP_FIXTURE=true for owned fixtures)');
 try{const target=new URL(siteUrl);if(target.username||target.password||target.search||target.hash||target.pathname!=='/')problems.push('ORON_SITE_URL must be an origin without credentials, path, query or fragment');}catch{problems.push('ORON_SITE_URL is invalid');}
 if(secret.length<32)problems.push('ORON_SCHEDULER_SECRET must be at least 32 characters');
 return {enabled,siteUrl,secret,siteAccessToken,caller:configuredCaller(env,problems),interval,studentTopicWatchWorker,stateFile:String(env.ORON_STATE_FILE||'./state/scheduler-state.json'),port:Number(env.PORT)||8787,problems};
}

export async function loadState(file){try{const parsed=JSON.parse(await readFile(file,'utf8'));return {ticks:Number(parsed.ticks)||0,lastTickAt:Number(parsed.lastTickAt)||null,lastStatus:String(parsed.lastStatus||'never'),failures:Number(parsed.failures)||0,startedRuns:Number(parsed.startedRuns)||0};}catch{return {ticks:0,lastTickAt:null,lastStatus:'never',failures:0,startedRuns:0};}}
export async function saveState(file,state){
 await mkdir(dirname(file),{recursive:true});
 const pendingFile = file + '.' + process.pid + '.tmp';
 await writeFile(pendingFile,JSON.stringify(state),'utf8');
 await rename(pendingFile,file);
}

const failureCategories=new Map([
 ['ENOTFOUND','dns'],['EAI_AGAIN','dns'],
 ['ECONNREFUSED','refused'],['ECONNRESET','socket'],['EPIPE','socket'],['UND_ERR_SOCKET','socket'],
 ['UND_ERR_CONNECT_TIMEOUT','connect_timeout'],['UND_ERR_HEADERS_TIMEOUT','headers_timeout'],['UND_ERR_BODY_TIMEOUT','body_timeout'],
 ['CERT_HAS_EXPIRED','tls'],['ERR_TLS_CERT_ALTNAME_INVALID','tls'],['UNABLE_TO_VERIFY_LEAF_SIGNATURE','tls'],
]);

function headerRetryDelay(response,now){
 if(response.status!==429&&response.status!==503)return 0;
 const value=response.headers.get('retry-after');
 if(!value)return 0;
 if(/^\d+$/.test(value))return Math.min(Number(value)*1000,LIMITS.backoffMaxMs);
 const at=Date.parse(value);
 return Number.isFinite(at)&&new Date(at).toUTCString()===value?Math.min(LIMITS.backoffMaxMs,Math.max(0,at-now)):0;
}

function unhintedFailureDelay(interval,previousBackoff){
 return Math.max(interval,Math.min(LIMITS.backoffMaxMs,(previousBackoff||interval)*2));
}

/** One signed tick. Returns a content-free summary; the Site's response body is bounded and never logged verbatim. */
export async function sendTick(config,fetchImpl=globalThis.fetch,now=Date.now()){
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),LIMITS.requestTimeoutMs);
 let httpStatus=0,headerDelay=0,phase='request';
 try{
  const response=await fetchImpl(config.siteUrl+TICK_PATH,{method:'POST',headers:{...tickHeaders(config.secret,now,config.caller),...(config.siteAccessToken?{'OAI-Sites-Authorization':`Bearer ${config.siteAccessToken}`}:{})},body:'{}',redirect:'error',signal:controller.signal});
  httpStatus=response.status;headerDelay=headerRetryDelay(response,now);phase='body';
  const reader=response.body?.getReader();let text='';let size=0;const decoder=new TextDecoder();
  try{while(reader){const part=await reader.read();if(part.done){text+=decoder.decode();break;}size+=part.value.byteLength;if(size>LIMITS.maxBodyChars){phase='body_limit';throw new Error('oversized');}text+=decoder.decode(part.value,{stream:true});}}finally{await reader?.cancel().catch(()=>{});}
  let body=null;try{body=JSON.parse(text);}catch{body=null;}
  const degraded=body&&typeof body.degraded==='object'&&body.degraded?{segment:String(body.degraded.segment||'unknown'),category:String(body.degraded.category||'unknown')}:null;
  const bodyDelay=Number((body&&body.degraded&&body.degraded.retryAfterMs)||(body&&body.retryAfterMs)||0);
  const retryAfterMs=Math.max(headerDelay,Number.isFinite(bodyDelay)?bodyDelay:0);
  return {ok:response.ok,status:response.status,accepted:!!(body&&body.ok),duplicate:!!(body&&body.duplicate),at:now,...(degraded?{degraded}:{}),...(Number.isFinite(retryAfterMs)&&retryAfterMs>0?{retryAfterMs:Math.min(LIMITS.backoffMaxMs,retryAfterMs)}:{})};
 }catch(error){
  const timedOut=controller.signal.aborted;
  const category=timedOut?'deadline':phase==='body_limit'?'size_limit':failureCategories.get(error?.cause?.code??error?.code)??'unknown';
  return {ok:false,status:httpStatus,accepted:false,duplicate:false,at:now,error:timedOut?'timeout':'unreachable',failure:{phase,category},
   ...(headerDelay>0?{retryAfterMs:Math.min(LIMITS.backoffMaxMs,headerDelay)}:{})};
 }
 finally{clearTimeout(timer);}
}

/** One separately authenticated, empty student-topic wake. Its response is reduced to aggregate counts only. */
export async function sendStudentTopicWatchWake(config,fetchImpl=globalThis.fetch,now=Date.now()){
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),LIMITS.studentTopicWatchTimeoutMs);
 let httpStatus=0,phase='request';
 try{
  const response=await fetchImpl(config.siteUrl+STUDENT_TOPIC_WATCH_PATH,{method:'POST',headers:{...tickHeaders(config.secret,now,config.caller,STUDENT_TOPIC_WATCH_PATH),...(config.siteAccessToken?{'OAI-Sites-Authorization':`Bearer ${config.siteAccessToken}`}:{})},body:'',redirect:'error',signal:controller.signal});
  httpStatus=response.status;
  if(!response.ok){const retryAfterMs=headerRetryDelay(response,now);await response.body?.cancel().catch(()=>{});return {ok:false,accepted:false,status:httpStatus,at:now,...(retryAfterMs>0?{retryAfterMs}:{})};}
  phase='body';let text='';let size=0;const reader=response.body?.getReader(),decoder=new TextDecoder();
  try{while(reader){const part=await reader.read();if(part.done){text+=decoder.decode();break;}size+=part.value.byteLength;if(size>LIMITS.maxBodyChars){phase='body_limit';throw new Error('oversized');}text+=decoder.decode(part.value,{stream:true});}}finally{await reader?.cancel().catch(()=>{});}
  let body;try{body=JSON.parse(text);}catch{return {ok:false,accepted:false,status:httpStatus,at:now,error:'invalid_response'};}
  const counts=['checked','changes','sent','failed'];
  if(!body||body.ok!==true||counts.some(key=>!Number.isSafeInteger(body[key])||body[key]<0))return {ok:false,accepted:false,status:httpStatus,at:now,error:'invalid_response'};
  return {ok:true,accepted:true,status:httpStatus,at:now,counts:Object.fromEntries(counts.map(key=>[key,body[key]]))};
 }catch(error){
  const timedOut=controller.signal.aborted;
  const category=timedOut?'deadline':phase==='body_limit'?'size_limit':failureCategories.get(error?.cause?.code??error?.code)??'unknown';
  return {ok:false,accepted:false,status:httpStatus,at:now,error:timedOut?'timeout':'unreachable',failure:{phase,category}};
 }finally{clearTimeout(timer);}
}

export function createService(config,{fetchImpl=globalThis.fetch,log=console.log,now=Date.now}={}){
 let state=null;let timer=null;let topicTimer=null;let stopped=false;let backoff=0,topicBackoff=0;
 let activeTick = null,activeTopicWatch=null;
 const topicState={runs:0,lastAt:null,lastStatus:'never',failures:0};
 async function runTick(){
  const started=performance.now();
  const result=await sendTick(config,fetchImpl,now());
  const durationMs=Math.round(performance.now()-started);
  // A degraded tick (the Site ran, one segment failed) is reported as degraded, never as ok; when the Site names a
  // retry window (database overload) the next tick waits exactly that long instead of doubling a failure backoff.
  const healthy=result.ok&&result.accepted;
  const failureStatus=result.status>=400?result.status:result.error||result.status;
  state.ticks+=1;state.lastTickAt=result.at;state.lastStatus=healthy?(result.duplicate?'duplicate':result.degraded?`degraded:${result.degraded.category}`:'ok'):`failed:${failureStatus}`;
  state.failures=healthy?0:state.failures+1;
  await saveState(config.stateFile,state);
  backoff=result.retryAfterMs?Math.max(config.interval,result.retryAfterMs):healthy?0:unhintedFailureDelay(config.interval,backoff);
  log(JSON.stringify({event:'tick',status:state.lastStatus,ticks:state.ticks,durationMs,httpStatus:result.status||null,
   ...(result.failure?{failurePhase:result.failure.phase,failureCategory:result.failure.category}:{})}));
  return result;
 }
 function tickOnce(){
  if (!activeTick) activeTick = runTick().finally(() => { activeTick = null; });
  return activeTick;
 }
 async function runTopicWatchWake(){
  const started=performance.now(),result=await sendStudentTopicWatchWake(config,fetchImpl,now()),durationMs=Math.round(performance.now()-started);
  topicState.runs++;topicState.lastAt=result.at;topicState.lastStatus=result.accepted?'ok':`failed:${result.status||result.error||'unknown'}`;topicState.failures=result.accepted?0:topicState.failures+1;
  topicBackoff=result.accepted?0:result.retryAfterMs?Math.max(config.interval,result.retryAfterMs):unhintedFailureDelay(config.interval,topicBackoff);
  log(JSON.stringify({event:'student_topic_watch_wake',status:topicState.lastStatus,runs:topicState.runs,durationMs,httpStatus:result.status||null,...(result.counts?{counts:result.counts}:{}),...(result.failure?{failurePhase:result.failure.phase,failureCategory:result.failure.category}:{})}));
  return result;
 }
 function studentTopicWatchOnce(){
  if(!config.studentTopicWatchWorker)return Promise.resolve({ok:false,accepted:false,status:0,error:'disabled'});
  if(!activeTopicWatch)activeTopicWatch=runTopicWatchWake().finally(()=>{activeTopicWatch=null;});
  return activeTopicWatch;
 }
 function schedule(){if(stopped)return;timer=setTimeout(async()=>{try{await tickOnce();}catch(error){state.failures+=1;log(JSON.stringify({event:'tick_error'}));}schedule();},backoff||config.interval);timer.unref?.();}
 function scheduleStudentTopicWatch(){if(stopped||!config.studentTopicWatchWorker)return;topicTimer=setTimeout(async()=>{try{await studentTopicWatchOnce();}catch{log(JSON.stringify({event:'student_topic_watch_wake_error'}));}scheduleStudentTopicWatch();},topicBackoff||config.interval);topicTimer.unref?.();}
 return {
  async start(){state=await loadState(config.stateFile);state.startedRuns+=1;await saveState(config.stateFile,state);schedule();scheduleStudentTopicWatch();return state;},
  async stop(){stopped=true;if(timer)clearTimeout(timer);if(topicTimer)clearTimeout(topicTimer);await Promise.all([activeTick,activeTopicWatch]);},
  tickOnce,
  studentTopicWatchOnce,
  health(){return {ok:true,enabled:config.enabled,interval:config.interval,ticks:state?.ticks??0,lastTickAt:state?.lastTickAt??null,lastStatus:state?.lastStatus??'never',failures:state?.failures??0,startedRuns:state?.startedRuns??0,nextDelayMs:backoff||config.interval,studentTopicWatchWorker:!!config.studentTopicWatchWorker,studentTopicWatchRuns:topicState.runs,studentTopicWatchLastAt:topicState.lastAt,studentTopicWatchLastStatus:topicState.lastStatus,studentTopicWatchFailures:topicState.failures,studentTopicWatchNextDelayMs:topicBackoff||config.interval};},
 };
}

/** Health endpoint only: GET /healthz. There is no public ingress into the Site from here; the service only calls out. */
export function startHealthServer(service,port,host='127.0.0.1'){
 const server=createServer((req,res)=>{
  if(req.method==='GET'&&req.url==='/healthz'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify(service.health()));}
  res.writeHead(404);res.end();
 });
 return new Promise(resolve=>server.listen(port,host,()=>resolve(server)));
}

if(process.argv[1]&&import.meta.url.endsWith('/'+process.argv[1].split('/').pop())){
 const config=readConfig();
 if(config.problems.length){console.log(JSON.stringify({event:'disabled',problems:config.problems}));process.exit(config.enabled?1:0);}
 const service=createService(config);
 await service.start();
 await startHealthServer(service,config.port,process.env.HOST||'0.0.0.0');
 console.log(JSON.stringify({event:'started',interval:config.interval}));
 for(const signal of ['SIGINT','SIGTERM'])process.on(signal,async()=>{await service.stop();process.exit(0);});
}
