import {env} from 'cloudflare:workers';
import {exportJWK,generateKeyPair,SignJWT} from 'jose';
import {studentFixture} from './student-workspace-fixture.ts';

export const api='/api/student-workspace/google-calendar',eventApi='/api/student-workspace/google-event';
const writer='881133-once.apps.googleusercontent.com',writeScope='openid https://www.googleapis.com/auth/calendar.events.owned';
const client='771122-oron.apps.googleusercontent.com',scope='openid https://www.googleapis.com/auth/calendar.events.owned.readonly';
const {privateKey,publicKey}=await generateKeyPair('RS256'),jwk=await exportJWK(publicKey);
const badKeys=await generateKeyPair('RS256');
export type GoogleOptions={scope?:string;refreshScope?:string;nonce?:string;audience?:string;issuer?:string;expired?:boolean;badSignature?:boolean;accessSub?:string;refreshSub?:string;short?:boolean};
export function googleFixture(origin='http://localhost'){
 const f=studentFixture(origin),config=env as unknown as Record<string,unknown>,previous=globalThis.fetch;
 Object.assign(config,{STUDENT_GOOGLE_CALENDAR_PARTICIPANTS:'["student-a","student-b"]',STUDENT_GOOGLE_CLIENT_ID:client,STUDENT_GOOGLE_PROJECT_NUMBER:'771122',OWNER_GOOGLE_PROJECT_NUMBER:'991133',STUDENT_GOOGLE_CLIENT_SECRET:'fixture-student-secret',SITE_ORIGIN:origin});
 const calls:{path:string;token:string}[]=[],codes=new Map<string,{sub:string;nonce:string;challenge:string;write:boolean;options:GoogleOptions}>();
 const access=new Map<string,{sub:string;options:GoogleOptions;write?:boolean}>(),refresh=new Map<string,{sub:string;options:GoogleOptions}>();
 const providerEvents=new Map<string,Record<string,unknown>>(),inserts:{sub:string;body:Record<string,unknown>}[]=[];
 let failInsert=false,hideRead=false,refusal=false,duplicate=false;let beforeExactRead:(()=>Promise<void>)|undefined;
 function enableWrites(){
  Object.assign(config,{STUDENT_GOOGLE_EVENT_PARTICIPANTS:'["student-a","student-b"]',STUDENT_GOOGLE_WRITE_PROJECT_NUMBER:'881133',STUDENT_GOOGLE_WRITE_CLIENT_ID:writer,STUDENT_GOOGLE_WRITE_CLIENT_SECRET:'fixture-write-secret'});
 }
 let onEvents:(()=>Promise<void>)|undefined,onRefresh:(()=>Promise<void>)|undefined;
 globalThis.fetch=async (input,init)=>{
  const url=new URL(input instanceof Request?input.url:input.toString());
  const token=(new Headers(init?.headers)).get('Authorization')?.replace('Bearer ','')??'';
  calls.push({path:url.hostname+url.pathname,token});
  if(url.hostname==='www.googleapis.com'&&url.pathname==='/oauth2/v3/certs')return Response.json({keys:[{...jwk,kid:'test-key',alg:'RS256',use:'sig'}]});
  if(url.href==='https://oauth2.googleapis.com/token'){
   const body=new URLSearchParams(String(init?.body));
   const write=body.get('client_id')===writer;
   if((!write&&body.get('client_id')!==client)||body.get('client_secret')!==(write?'fixture-write-secret':'fixture-student-secret'))return Response.json({error:'invalid_client'},{status:400});
   if(body.get('grant_type')==='refresh_token'){
    const flow=refresh.get(body.get('refresh_token')??'');if(!flow)return Response.json({error:'invalid_grant'},{status:400});
    await onRefresh?.();
    const key='renewed-'+crypto.randomUUID();access.set(key,{...flow,sub:flow.options.refreshSub??flow.sub});
    return Response.json({token_type:'Bearer',access_token:key,expires_in:3600,...(flow.options.refreshScope?{scope:flow.options.refreshScope}:{})});
   }
   const c=codes.get(body.get('code')??'');if(!c||c.write!==write)return Response.json({error:'invalid_grant'},{status:400});
   const verifier=body.get('code_verifier')??'';
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
   if(Buffer.from(digest).toString('base64url')!==c.challenge||body.get('redirect_uri')!==origin+(write?eventApi:api)+'/callback')return Response.json({error:'invalid_grant'},{status:400});
   const now=Math.floor(Date.now()/1000),o=c.options;
   const id=await new SignJWT({nonce:o.nonce??c.nonce}).setProtectedHeader({alg:'RS256',kid:'test-key'}).setIssuer(o.issuer??'https://accounts.google.com').setAudience(o.audience??(write?writer:client)).setSubject(c.sub).setIssuedAt(now).setExpirationTime(now+(o.expired?-60:300)).sign(o.badSignature?badKeys.privateKey:privateKey);
   const a='fixture-access-'+crypto.randomUUID(),r='fixture-refresh-'+crypto.randomUUID();
   access.set(a,c);refresh.set(r,c);
   return Response.json({token_type:'Bearer',access_token:a,...(write?{}:{refresh_token:r}),id_token:id,scope:o.scope??(write?writeScope:scope),expires_in:o.short?1:3600});
  }
  const who=access.get(token);
  if(url.href==='https://openidconnect.googleapis.com/v1/userinfo'&&who)return Response.json({sub:who.options.accessSub??who.sub});
  const collection='/calendar/v3/calendars/primary/events';
  if(url.hostname==='www.googleapis.com'&&url.pathname===collection&&init?.method==='POST'&&who){
   if(!who.write)throw new Error('Read credentials attempted a provider write');
   const body=JSON.parse(String(init.body)) as Record<string,unknown>;
   if(typeof body.id!=='string'||!/^[0-9a-v]{5,1024}$/.test(body.id))throw new Error('Invalid provider ID');
   inserts.push({sub:who.sub,body});if(refusal)return Response.json({error:{code:403,message:'Fixture denied permission'}},{status:403});const key=who.sub+'/'+body.id;
   if(providerEvents.has(key))return Response.json({error:{code:409}},{status:409});
   providerEvents.set(key,{...body,status:'confirmed'});if(failInsert)throw new Error('Lost provider response');
   if(duplicate)return Response.json({error:{code:409}},{status:409});return Response.json({id:body.id});
  }
  if(url.hostname==='www.googleapis.com'&&url.pathname.startsWith(collection+'/')&&who){
   if(who.write||init?.method&&init.method!=='GET')throw new Error('Receipt must use independent read credentials');
   await beforeExactRead?.();const found=providerEvents.get(who.sub+'/'+url.pathname.split('/').at(-1));
   return hideRead||!found?Response.json({error:{code:404}},{status:404}):Response.json(found);
  }
  if(url.hostname==='www.googleapis.com'&&url.pathname==='/calendar/v3/calendars/primary/events'&&who){
   await onEvents?.();
   const fields=url.searchParams.get('fields')??'';
   if(fields.includes('attendees')||fields.includes('description')||url.searchParams.get('maxResults')!=='50'||url.searchParams.get('singleEvents')!=='true')throw new Error('Invalid provider projection');
   const start=url.searchParams.get('timeMin')!,end=url.searchParams.get('timeMax')!;
   return Response.json({nextPageToken:'more',items:[
    {summary:'Seminar '+who.sub,status:'confirmed',start:{dateTime:start},end:{dateTime:end},description:'private detail excluded'},
    {summary:'Cancelled meeting',status:'cancelled',start:{dateTime:start},end:{dateTime:end}}]});
  }
  throw new Error('Unrecognized synthetic provider request');
 };
 const op=(actor:string,body:object)=>f.request(actor,api,'POST',body);
 const status=async(actor:string)=>(await (await f.request(actor,api)).json()) as {phase:string;version:string;account?:string};
 async function begin(actor:string,sub:string,options:GoogleOptions={}){
  const started=await op(actor,{operation:'start'});
  if(started.status!==200)throw new Error('Start failed '+started.status);
  const auth=new URL((await started.json() as {url:string}).url);
  return {auth,path:approvalPath(auth,sub,options)};
 }
 function approvalPath(auth:URL,sub:string,options:GoogleOptions={}){
  const q=auth.searchParams,code=crypto.randomUUID();
  const write=q.get('client_id')===writer;codes.set(code,{sub,options,write,nonce:q.get('nonce')!,challenge:q.get('code_challenge')!});
  return (write?eventApi:api)+'/callback?'+new URLSearchParams({state:q.get('state')!,code});
 }
 async function connect(actor:string,sub:string,options:GoogleOptions={}){
  const flow=await begin(actor,sub,options);
  const callback=await f.request(actor,flow.path);if(callback.status!==303)throw new Error('Callback failed '+callback.status+' '+await callback.text());
  const review=await status(actor);
  const result=await op(actor,{operation:'confirm',version:review.version});if(result.status!==200)throw new Error('Confirm failed');
  return status(actor);
 }
 return {...f,config,op,status,begin,approvalPath,connect,calls,enableWrites,providerEvents,inserts,atExactRead:(fn?:()=>Promise<void>)=>{beforeExactRead=fn;},refuseInsert:(v:boolean)=>{refusal=v;},duplicateInsert:(v:boolean)=>{duplicate=v;},loseInsert:(v:boolean)=>{failInsert=v;},hideRead:(v:boolean)=>{hideRead=v;},atEvents:(fn?:()=>Promise<void>)=>{onEvents=fn;},atRefresh:(fn?:()=>Promise<void>)=>{onRefresh=fn;},close:()=>{globalThis.fetch=previous;f.close();}};
}
