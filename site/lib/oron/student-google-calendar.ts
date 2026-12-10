import {HttpError} from './auth';
import {db,keyGet,seal,unseal} from './store';
import {studentGoogleEnabled,studentGmailEnabled,studentGmailContentEnabled,studentContactsEnabled,studentGrantCurrent,studentMutationGuard,studentStudyEnabled,type StudentGrant} from './student-workspace';
import {authorizeCode,authorizeUrl,clientProject,countPrimaryCalendar,hash,randomSecret,readPrimaryCalendar,renewTokens,studentGoogleConfiguration,type Credentials,type ReadService} from './student-google-provider';

type Pending={state:string;nonce:string;verifier:string};
type Phase='oauth'|'exchange'|'review'|'connected';
type DayBriefPreference={enabled:boolean;revision:string|null};
type Envelope={phase:Phase;version:string;generation:string|null;config:string;until:number|null;subject?:string;refreshUntil?:number;sealed:string;dayBriefPreference?:DayBriefPreference};
type Snapshot={raw:string|null;entry:Envelope|null};
type ReadGrant=StudentGrant&{readService?:ReadService};
const readPermissions={calendar:{prefix:'student-google-calendar:',enabled:studentGoogleEnabled},gmail:{prefix:'student-gmail:',enabled:studentGmailEnabled},'gmail-content':{prefix:'student-gmail-content:',enabled:studentGmailContentEnabled},contacts:{prefix:'student-contacts:',enabled:studentContactsEnabled}};
const prefix=(g:ReadGrant)=>readPermissions[g.readService??'calendar'].prefix;
const changed=()=>new HttpError(409,'This Google connection changed. Reload the connection controls and try again.');
const unavailable=()=>new HttpError(404,'This student Google connection is unavailable.');
const ttl=10*60_000;
async function ensure(g:ReadGrant){
 if(!await studentGrantCurrent(g)||!readPermissions[g.readService??'calendar'].enabled(g.actor))throw unavailable();
}
async function configured(g:ReadGrant){
 await ensure(g);
 const config=studentGoogleConfiguration(g.readService);
 // Owner OAuth can also be configured in the Site settings. Project only the
 // public client ID, so owner access tokens and secrets never enter this flow.
 const stored=await db().prepare("SELECT json_extract(value,'$.googleClientId') AS id FROM keys WHERE key=?").bind('settings:'+g.owner).first<{id:string|null}>();
 if(stored?.id&&clientProject(stored.id)!==config.ownerProject)throw new HttpError(503,'Choose an independent Google project for this student connection.');
 return {config,witness:await hash(JSON.stringify([config.client,config.redirect,config.secret]))};
}
async function snapshot(g:ReadGrant):Promise<Snapshot>{
 const raw=await keyGet(prefix(g)+g.scope);return {raw,entry:raw?JSON.parse(raw):null};
}
async function replace(g:ReadGrant,previous:Snapshot,next:Envelope|null,extra:{sql:string;bindings:unknown[]}={sql:'',bindings:[]}){
 await ensure(g);
 const key=prefix(g)+g.scope,guard=studentMutationGuard(g);
 if(!next){
  if(previous.raw===null)return;
  const erase=db().prepare('DELETE FROM keys WHERE key=? AND value=?'+guard.sql).bind(key,previous.raw,...guard.bindings);
  const draft=db().prepare('DELETE FROM keys WHERE key=? AND (SELECT value FROM keys WHERE key=?) IS NULL'+guard.sql).bind('student-google-event:'+g.scope,key,...guard.bindings);
  const [r]=await db().batch((g.readService??'calendar')==='calendar'?[erase,draft]:[erase]);
  if(!r.meta.changes)throw changed();return;
 }
 const raw=JSON.stringify(next);
 // The subject is an opaque digest and can belong to only one workspace.
 const ownSubject=" AND NOT EXISTS(SELECT 1 FROM keys WHERE key GLOB ? AND key<>? AND json_extract(value,'$.subject')=? AND (json_extract(value,'$.until') IS NULL OR json_extract(value,'$.until')>?))";
 const previousDeadline=next.phase==='oauth'?null:previous.entry?.until??null;
 const query='INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ? AND (? IS NULL OR ?>?)'+guard.sql+extra.sql+ownSubject+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at';
 const now=Date.now();
 const res=await db().prepare(query).bind(key,raw,now,key,previous.raw,previousDeadline,previousDeadline,now,...guard.bindings,...extra.bindings,prefix(g)+'*',key,next.subject??null,now).run();
 if(!res.meta.changes)throw changed();
}
function matches(entry:Envelope|null,g:ReadGrant,witness:string){
 return !!entry&&entry.generation===g.generation&&entry.config===witness&&(entry.until===null||entry.until>Date.now());
}
async function exact(g:ReadGrant,s:Snapshot,witness:string){
 if((await configured(g)).witness!==witness||s.raw!==await keyGet(prefix(g)+g.scope)||!matches(s.entry,g,witness))throw changed();
}
async function encrypted(g:ReadGrant,value:Pending|Credentials){
 return seal(JSON.stringify(value),prefix(g)+g.scope);
}
async function contents<T>(g:ReadGrant,entry:Envelope):Promise<T>{
 return JSON.parse(await unseal(entry.sealed,prefix(g)+g.scope)) as T;
}
export async function studentGoogleStatus(g:ReadGrant){
 await ensure(g);
 const s=await snapshot(g);
 if(!s.entry)return {phase:'disconnected' as const};
 if(s.entry.generation!==g.generation||s.entry.until!==null&&s.entry.until<=Date.now()){
  await replace(g,s,null);return {phase:'disconnected' as const};
 }
 let witness:string;
 try{({witness}=await configured(g));}catch(e){if(e instanceof HttpError&&e.status===503)return {phase:'stale' as const,version:s.entry.version};throw e;}
 if(s.entry.config!==witness)return {phase:'stale' as const,version:s.entry.version};
 if(s.entry.phase==='connected'||s.entry.phase==='review'){
  const {sub}=await contents<Credentials>(g,s.entry);await exact(g,s,witness);
  return {phase:s.entry.phase,version:s.entry.version,account:sub.slice(-6),...( (g.readService??'calendar')==='calendar'?{dayBriefPreference:s.entry.dayBriefPreference??{enabled:false,revision:null}}:{})};
 }
 return {phase:'pending' as const,version:s.entry.version};
}
export async function setStudentCalendarDayBriefPreference(g:ReadGrant,input:{version:unknown;revision:unknown;enabled:unknown}){
 if((g.readService??'calendar')!=='calendar'||!studentStudyEnabled(g.actor))throw unavailable();
 const {witness}=await configured(g);
 if(typeof input.enabled!=='boolean'||typeof input.version!=='string'||input.version.length>100||
  input.revision!==null&&(typeof input.revision!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.revision)))throw new HttpError(400,'Choose the current Calendar preference.');
 const s=await snapshot(g),entry=s.entry;
 if(!entry||entry.phase!=='connected'||entry.version!==input.version||!matches(entry,g,witness))throw changed();
 const current=entry.dayBriefPreference??{enabled:false,revision:null};
 if(input.revision!==current.revision)throw changed();
 const next={...entry,dayBriefPreference:{enabled:input.enabled,revision:crypto.randomUUID()}};
 await replace(g,s,next);
 return studentGoogleStatus(g);
}
export async function beginStudentGoogle(g:ReadGrant){
 const {config,witness}=await configured(g),s=await snapshot(g);
 if(s.entry&&matches(s.entry,g,witness)&&(s.entry.phase==='connected'||s.entry.phase==='review'))throw changed();
 const state=randomSecret(),nonce=randomSecret(),verifier=randomSecret();
 const entry:Envelope={phase:'oauth',version:crypto.randomUUID(),generation:g.generation,config:witness,until:Date.now()+ttl,sealed:await encrypted(g,{state,nonce,verifier})};
 await replace(g,s,entry);
 return {url:await authorizeUrl(config,state,nonce,verifier)};
}
export async function callbackStudentGoogle(g:ReadGrant,url:URL){
 const {config,witness}=await configured(g),s=await snapshot(g),entry=s.entry;
 if(url.origin+url.pathname!==config.redirect||!entry||entry.phase!=='oauth'||!matches(entry,g,witness))throw changed();
 const flow=await contents<Pending>(g,entry);
 if(url.searchParams.getAll('state').length!==1||flow.state!==url.searchParams.get('state'))throw changed();
 if(url.searchParams.has('error')){await replace(g,s,null);throw new HttpError(400,'Google access was not granted.');}
 const code=url.searchParams.get('code');if(url.searchParams.getAll('code').length!==1||!code||code.length>4096)throw changed();
 const exchanging:Envelope={...entry,phase:'exchange',sealed:'',version:crypto.randomUUID()};
 await replace(g,s,exchanging);
 const reservation={raw:JSON.stringify(exchanging),entry:exchanging};
 try{
  const tokens=await authorizeCode(config,code,flow.verifier,flow.nonce);
  await exact(g,reservation,witness);
  await replace(g,reservation,{...exchanging,phase:'review',version:crypto.randomUUID(),until:Date.now()+ttl,subject:await hash(config.project+'|'+tokens.sub),sealed:await encrypted(g,tokens)});
 }catch(error){try{await replace(g,reservation,null);}catch{/* A newer state belongs to another operation. */}throw error;}
}
export async function changeStudentGoogle(g:ReadGrant,operation:unknown,version:unknown){
 await ensure(g);const s=await snapshot(g),entry=s.entry;
 if(!entry||typeof version!=='string'||entry.version!==version||entry.generation!==g.generation)throw changed();
 if(operation==='disconnect'){await replace(g,s,null);return {phase:'disconnected' as const};}
 const {witness}=await configured(g);
 if(operation!=='confirm'||entry.phase!=='review'||!matches(entry,g,witness))throw changed();
 let bindingGuard:{sql:string;bindings:unknown[]}={sql:'',bindings:[]};
 if(g.readService==='gmail-content'){
  const metadata={...g,readService:'gmail' as const},status=await studentGoogleStatus(metadata);
  if(status.phase!=='connected')throw changed();
  const binding=await studentReadBinding(metadata,status.version);
  const credentials=await contents<Credentials>(g,entry);
  if(binding.sub!==credentials.sub)throw changed();
  bindingGuard=binding;
  await exact(g,s,witness);
 }
 const next={...entry,phase:'connected' as const,until:null,version:crypto.randomUUID()};
 await replace(g,s,next,bindingGuard);return studentGoogleStatus(g);
}
export async function studentReadBinding(g:ReadGrant,version:unknown){
 const {witness}=await configured(g),s=await snapshot(g),entry=s.entry;
 if(!entry||entry.phase!=='connected'||entry.version!==version||!matches(entry,g,witness))throw changed();
 const {sub}=await contents<Credentials>(g,entry);await exact(g,s,witness);
 return {sub,sql:" AND EXISTS(SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.phase')='connected' AND json_extract(value,'$.version')=? AND json_extract(value,'$.generation') IS ? AND json_extract(value,'$.config')=?)",bindings:[prefix(g)+g.scope,entry.version,g.generation,witness]};
}
export async function withStudentReadToken<T>(g:ReadGrant,version:unknown,read:(access:string,stillConnected:()=>Promise<void>)=>Promise<T>,signal?:AbortSignal){
 const {config,witness}=await configured(g);let s=await snapshot(g);
 if(!s.entry||s.entry.phase!=='connected'||s.entry.version!==version||!matches(s.entry,g,witness))throw changed();
 let tokens=await contents<Credentials>(g,s.entry);await exact(g,s,witness);
 if(tokens.expires<=Date.now()+60_000){
  if((s.entry.refreshUntil??0)>Date.now())throw new HttpError(409,'Google access is refreshing. Try again shortly.');
  const claim={...s.entry,refreshUntil:Date.now()+60_000};
  await replace(g,s,claim);
  const claimed={entry:claim,raw:JSON.stringify(claim)};
  try{
   await exact(g,claimed,witness);tokens=await renewTokens(config,tokens,signal);await exact(g,claimed,witness);
   const next={...s.entry,sealed:await encrypted(g,tokens)};delete next.refreshUntil;
   await replace(g,claimed,next);s={raw:JSON.stringify(next),entry:next};
  }catch(error){
   // Release only this lease. Unlink or a fresh link always wins.
   try{if(matches(claim,g,witness))await replace(g,claimed,s.entry);}catch{}
   throw error;
  }
 }
 await exact(g,s,witness);const result=await read(tokens.access,()=>exact(g,s,witness));await exact(g,s,witness);
 return result;
}
export const studentGoogleDay=(g:ReadGrant,version:unknown,day:unknown,zone:unknown,expectedDate?:unknown)=>withStudentReadToken(g,version,access=>readPrimaryCalendar(access,day,zone,expectedDate));
export const studentGoogleDayCount=(g:StudentGrant,version:unknown,day:unknown,zone:unknown,expectedDate:unknown,signal:AbortSignal)=>withStudentReadToken(g,version,access=>countPrimaryCalendar(access,day,zone,expectedDate,signal),signal);
export const purgeStudentGoogleReviews=(now:number)=>db().prepare("DELETE FROM keys WHERE (key GLOB 'student-google-calendar:*' OR key GLOB 'student-gmail:*' OR key GLOB 'student-gmail-content:*' OR key GLOB 'student-contacts:*') AND json_extract(value,'$.until')<=?").bind(now).run();
