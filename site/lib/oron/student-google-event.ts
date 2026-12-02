import {z} from 'zod';
import {HttpError} from './auth';
import {db,keyGet,seal,unseal} from './store';
import {studentEventEnabled,studentGrantCurrent,studentMutationGuard,type StudentGrant} from './student-workspace';
import {studentReadBinding,withStudentReadToken} from './student-google-calendar';
import {authorizeCode,authorizeUrl,hash,randomSecret,studentGoogleWriteConfiguration} from './student-google-provider';
import {localDateTime,validTimeZone} from './schedule-time';
import {agreedGroupCalendarSource,assertGroupCalendarSource,groupCalendarGuard} from './group-coordination';
import {captureEventForGoogle,assertCaptureEventSource,type CaptureEventSource} from './student-calendar-capture';

type Fields={title:string;location:string;start:string;end:string;zone:string;allDay?:boolean};
type GroupSource={id:string;revision:string;planId:string;digest:string};
type EventData={source?:GroupSource|CaptureEventSource;fields:Fields;id:string;marker:string;start:string;end:string;proof?:{state:string;nonce:string;verifier:string};access?:string;config?:string;verifiedAt?:number};
type Phase='review'|'oauth'|'exchange'|'ready'|'checking'|'verified'|'rejected';
type Record={phase:Phase;version:string;readVersion:string;generation:string|null;expires:number;sealed:string};
type Snapshot={raw:string|null;entry:Record|null};
const minute=60_000,day=24*60*minute;
const eventKey=(g:StudentGrant)=>'student-google-event:'+g.scope;
const changed=()=>new HttpError(409,'The event review or Google connection changed. Reload before continuing.');
const keyUnavailable=()=>new HttpError(404,'Student calendar event creation is unavailable.');
const eventsUrl='https://www.googleapis.com/calendar/v3/calendars/primary/events';
async function enabled(g:StudentGrant){if(!studentEventEnabled(g.actor)||!await studentGrantCurrent(g))throw keyUnavailable();}
async function load(g:StudentGrant):Promise<Snapshot>{
 await enabled(g);const raw=await keyGet(eventKey(g));return {raw,entry:raw?JSON.parse(raw):null};
}
async function readData(g:StudentGrant,s:Snapshot){
 if(!s.entry||s.entry.generation!==g.generation||s.entry.expires<=Date.now())throw changed();
 return JSON.parse(await unseal(s.entry.sealed,eventKey(g))) as EventData;
}
async function sourceGuard(g:StudentGrant,source:GroupSource|CaptureEventSource){
 if('kind' in source&&source.kind==='capture')return assertCaptureEventSource(g,source);
 return groupCalendarGuard(await assertGroupCalendarSource(g.actor,source as GroupSource));
}
async function transition(g:StudentGrant,s:Snapshot,readVersion:string,phase:Phase,data:EventData,expires:number){
 const identity=await studentReadBinding(g,readVersion);await enabled(g);const guard=studentMutationGuard(g),key=eventKey(g);
 const sourceCheck=data.source && phase!=='verified' && phase!=='rejected' && s.entry?.phase!=='checking' ? await sourceGuard(g,data.source) : {sql:'',bindings:[]};
 const now=Date.now(),entry:Record={phase,readVersion,expires,generation:g.generation,version:crypto.randomUUID(),sealed:await seal(JSON.stringify(data),key)};
 const raw=JSON.stringify(entry);
 const result=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ? AND ?>?'+guard.sql+identity.sql+sourceCheck.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
  .bind(key,raw,now,key,s.raw,phase==='review'?expires:s.entry?.expires??0,Date.now(),...guard.bindings,...identity.bindings,...sourceCheck.bindings).run();
 if(!result.meta.changes)throw changed();return {raw,entry};
}
async function assertCurrent(g:StudentGrant,s:Snapshot){
 if(!s.entry)throw changed();
 const identity=await studentReadBinding(g,s.entry.readVersion);await enabled(g);
 if(s.entry.expires<=Date.now()||await keyGet(eventKey(g))!==s.raw)throw changed();
 return identity;
}
async function discard(g:StudentGrant,s:Snapshot){
 if(!s.raw)return;await enabled(g);const guard=studentMutationGuard(g);
 const r=await db().prepare('DELETE FROM keys WHERE key=? AND value=?'+guard.sql).bind(eventKey(g),s.raw,...guard.bindings).run();
 if(!r.meta.changes)throw changed();
}
function instant(value:string,zone:string){
 if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value))throw new HttpError(400,'Choose a date and time for the event.');
 const naive=Date.parse(value+':00Z');if(!Number.isFinite(naive)||new Date(naive).toISOString().slice(0,16)!==value)throw new HttpError(400,'Choose a valid calendar date and time.');
 const matches=new Set<number>();
 for(const sample of [naive-day*2,naive,naive+day*2]){
  const local=localDateTime(sample,zone),offset=Date.parse(local.date+'T'+local.time+':00Z')-sample,t=naive-offset;
  const check=localDateTime(t,zone);if(check.date+'T'+check.time===value)matches.add(t);
 }
 if(matches.size!==1)throw new HttpError(400,'That local time is skipped or repeats. Choose a different time or use UTC.');
 return new Date([...matches][0]).toISOString();
}
function reviewed(input:unknown):EventData{
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['title','location','start','end','zone'].includes(k)))throw new HttpError(400,'Review one timed event with a title and an optional location.');
 const v=input as Fields;
 if(typeof v.title!=='string'||!v.title.trim()||v.title.length>200||typeof v.location!=='string'||v.location.length>300||/[\u0000-\u001f\u007f]/.test(v.title+v.location)||typeof v.start!=='string'||typeof v.end!=='string'||!validTimeZone(v.zone))throw new HttpError(400,'Check the title, location and time zone.');
 const fields={title:v.title.trim(),location:v.location.trim(),start:v.start,end:v.end,zone:v.zone},start=instant(v.start,v.zone),end=instant(v.end,v.zone);
 if(Date.parse(start)<=Date.now()||end<=start)throw new HttpError(400,'Choose an upcoming event with an end after its start.');
 return {fields,start,end,id:crypto.randomUUID().replaceAll('-',''),marker:randomSecret()};
}
const projectWitness=async()=>{const c=studentGoogleWriteConfiguration();return hash(JSON.stringify([c.client,c.secret,c.redirect]));};
function view(s:Snapshot,d:EventData){
 return {phase:s.entry!.phase,version:s.entry!.version,fields:d.fields,expires:s.entry!.expires,...(d.source?{source:'kind' in d.source&&d.source.kind==='capture'?'capture' as const:'group-plan' as const}:{}),...(s.entry!.phase==='verified'?{eventId:d.id,verifiedAt:d.verifiedAt}:{})};
}
export async function eventStatus(g:StudentGrant){
 const s=await load(g);if(!s.entry)return {phase:'empty' as const};
 if(s.entry.expires<=Date.now()){await discard(g,s);return {phase:'empty' as const};}
 const d=await readData(g,s);await assertCurrent(g,s);return view(s,d);
}
export async function reviewEvent(g:StudentGrant,readVersion:unknown,version:unknown,input:unknown){
 const s=await load(g);
 if(typeof readVersion!=='string'||version!==(s.entry?.version??null)||s.entry?.phase==='checking')throw changed();
 const d=reviewed(input);const next=await transition(g,s,readVersion,'review',d,Date.now()+10*minute);
 return view(next,d);
}
export async function reviewGroupPlan(g:StudentGrant,readVersion:unknown,version:unknown,id:unknown,revision:unknown,planId:unknown){
 const s=await load(g);
 if(typeof readVersion!=='string'||version!==(s.entry?.version??null)||s.entry?.phase==='checking')throw changed();
 const plan=await agreedGroupCalendarSource(g.actor,id,revision,planId);
 const start=new Date(plan.start).toISOString(),end=new Date(plan.end).toISOString();
 // Stable, opaque provider identity makes re-review of the same plan safe across discarded receipts.
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['group-plan',g.scope,plan.id,plan.planId]))));
 const stable=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
 const source={id:plan.id,revision:plan.revision,planId:plan.planId,digest:await hash(plan.raw)};
 const d:EventData={source,fields:{title:plan.title,location:plan.location,start:start.slice(0,19),end:end.slice(0,19),zone:'UTC'},start,end,id:stable,marker:stable};
 const next=await transition(g,s,readVersion,'review',d,Date.now()+10*minute);
 return view(next,d);
}
export async function reviewCapture(g:StudentGrant,readVersion:unknown,version:unknown,token:unknown){
 const s=await load(g);
 if(typeof readVersion!=='string'||version!==(s.entry?.version??null)||s.entry?.phase==='checking')throw changed();
 const identity=await studentReadBinding(g,readVersion),capture=await captureEventForGoogle(g,token),f=capture.fields;
 const fields:Fields={title:f.title,location:f.location,start:f.start,end:f.end,zone:f.allDay?'UTC':f.timeZone,allDay:f.allDay};
 const start=f.allDay?f.start:new Date(f.start).toISOString(),end=f.allDay?f.end:new Date(f.end).toISOString();
 if((f.allDay?start<=new Date(Date.now()).toISOString().slice(0,10):Date.parse(start)<=Date.now())||end<=start)throw new HttpError(400,'Choose an upcoming event with an end after its start.');
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['capture-event',g.scope,identity.sub,capture.source.digest,fields]))));
 const stable=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
 const d:EventData={source:capture.source,fields,start,end,id:stable,marker:stable};
 const next=await transition(g,s,readVersion,'review',d,Math.min(Date.now()+10*minute,capture.source.expires));
 return view(next,d);
}
export async function beginEventConsent(g:StudentGrant,version:unknown){
 const s=await load(g);if(!s.entry||s.entry.version!==version||!['review','oauth'].includes(s.entry.phase))throw changed();
 const d=await readData(g,s);if(d.source)await sourceGuard(g,d.source);
 const proof={nonce:randomSecret(),state:randomSecret(),verifier:randomSecret()},c=studentGoogleWriteConfiguration();
 const next={...d,proof,config:await projectWitness()};
 await transition(g,s,s.entry.readVersion,'oauth',next,s.entry.expires);
 return {url:await authorizeUrl(c,proof.state,proof.nonce,proof.verifier)};
}
export async function eventCallback(g:StudentGrant,url:URL){
 const s=await load(g);if(!s.entry||s.entry.phase!=='oauth')throw changed();
 const d=await readData(g,s),c=studentGoogleWriteConfiguration(),proof=d.proof;
 if(url.origin+url.pathname!==c.redirect||!proof||url.searchParams.getAll('state').length!==1||url.searchParams.get('state')!==proof.state||d.config!==await projectWitness())throw changed();
 if(url.searchParams.has('error')){await discard(g,s);throw new HttpError(400,'Google access was declined.');}
 const code=url.searchParams.get('code');if(!code||code.length>4096||url.searchParams.getAll('code').length!==1)throw changed();
 const clean={...d};delete clean.proof;
 const claimed=await transition(g,s,s.entry.readVersion,'exchange',clean,s.entry.expires);
 try{
  const tokens=await authorizeCode(c,code,proof.verifier,proof.nonce),identity=await assertCurrent(g,claimed);
  if(tokens.sub!==identity.sub||d.config!==await projectWitness())throw new HttpError(409,'Choose the same Google account as your read-only calendar connection.');
  await transition(g,claimed,s.entry.readVersion,'ready',{...clean,access:tokens.access},Math.min(s.entry.expires,tokens.expires-10_000));
 }catch(e){try{await discard(g,claimed);}catch{}throw e;}
}
function eventPayload(d:EventData){
 return {id:d.id,eventType:'default',summary:d.fields.title,...(d.fields.location?{location:d.fields.location}:{}),
  start:d.fields.allDay?{date:d.start}:{dateTime:d.start,timeZone:d.fields.zone},end:d.fields.allDay?{date:d.end}:{dateTime:d.end,timeZone:d.fields.zone},visibility:'private',reminders:{useDefault:false},extendedProperties:{private:{oronReview:d.marker}}};
}
const projection=z.object({
 id:z.string(),eventType:z.literal('default'),status:z.literal('confirmed'),summary:z.string(),location:z.string().optional(),
 start:z.union([z.object({dateTime:z.string().datetime({offset:true}),timeZone:z.string().optional()}),z.object({date:z.string().regex(/^\d{4}-\d\d-\d\d$/)})]),
 end:z.union([z.object({dateTime:z.string().datetime({offset:true}),timeZone:z.string().optional()}),z.object({date:z.string().regex(/^\d{4}-\d\d-\d\d$/)})]),
 visibility:z.literal('private'),reminders:z.object({useDefault:z.literal(false),overrides:z.array(z.unknown()).max(0).optional()}),
 extendedProperties:z.object({private:z.object({oronReview:z.string()})}),
 attendees:z.array(z.unknown()).max(0).optional(),recurrence:z.array(z.unknown()).max(0).optional(),
 attachments:z.array(z.unknown()).max(0).optional(),conferenceData:z.null().optional(),
});
function verifies(d:EventData,raw:unknown){
 const parsed=projection.safeParse(raw);if(!parsed.success)return false;
 const e=parsed.data;
 const times=d.fields.allDay?'date' in e.start&&'date' in e.end&&e.start.date===d.start&&e.end.date===d.end:
  'dateTime' in e.start&&'dateTime' in e.end&&Date.parse(e.start.dateTime)===Date.parse(d.start)&&Date.parse(e.end.dateTime)===Date.parse(d.end)&&
  (!e.start.timeZone||e.start.timeZone===d.fields.zone)&&(!e.end.timeZone||e.end.timeZone===d.fields.zone);
 return e.id===d.id&&e.extendedProperties.private.oronReview===d.marker&&e.summary===d.fields.title&&(e.location??'')===d.fields.location&&times;
}
async function reconcile(g:StudentGrant,s:Snapshot,d:EventData,refused=false){
 const response=await withStudentReadToken(g,s.entry!.readVersion,async access=>{
  try{
   const url=new URL(eventsUrl+'/'+d.id);url.searchParams.set('fields','id,eventType,status,summary,location,start,end,visibility,reminders,extendedProperties/private,attendees,recurrence,attachments,conferenceData');
   const res=await fetch(url,{headers:{Authorization:'Bearer '+access},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(10000)});
   if(res.status>=300&&res.status<400)return 'unavailable';
   if(res.status===404||res.status===410)return 'absent';
   if(!res.ok)return 'unavailable';
   return verifies(d,await res.json())?'matched':'different';
  }catch{return 'unavailable';}
 });
 await assertCurrent(g,s);
 if(response!=='matched'&&!(refused&&response==='absent'))return view(s,d);
 const verified=response==='matched',receipt=verified?{...d,verifiedAt:Date.now()}:d;
 const confirmed=await transition(g,s,s.entry!.readVersion,verified?'verified':'rejected',receipt,Date.now()+7*day);return view(confirmed,receipt);
}
export async function resolveEvent(g:StudentGrant,operation:unknown,version:unknown){
 const s=await load(g);if(!s.entry||s.entry.version!==version)throw changed();
 if(operation==='discard'||operation==='closeUnverified'){
  if(s.entry.phase==='checking'){
   if(operation!=='closeUnverified'||Date.now()<s.entry.expires-7*day+30_000)throw new HttpError(409,'Check the original event first. Allow 30 seconds for Google to finish the request.');
  }else if(operation!=='discard')throw changed();
  await discard(g,s);return {phase:'empty' as const};
 }
 const d=await readData(g,s);await assertCurrent(g,s);
 if(operation==='check'&&s.entry.phase==='checking')return reconcile(g,s,d);
 if(operation!=='create'||s.entry.phase!=='ready'||!d.access||(d.fields.allDay?d.start<=new Date(Date.now()).toISOString().slice(0,10):Date.parse(d.start)<=Date.now())||d.config!==await projectWitness())throw changed();
 const token=d.access,clean={...d};delete clean.access;delete clean.config;
 // Commit the provider ID and burn write authority before the first network write.
 // A retry, replica, or process restart can only GET the same event.
 const sent=await transition(g,s,s.entry.readVersion,'checking',clean,Date.now()+7*day);
 await assertCurrent(g,sent);
 try{if(d.config!==await projectWitness())throw changed();if(clean.source)await sourceGuard(g,clean.source);}
 catch(e){await transition(g,sent,s.entry.readVersion,'rejected',clean,Date.now()+7*day);throw e;}
 let refused=false;
 try{
  const res=await fetch(eventsUrl+'?fields=id,status',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(eventPayload(clean)),redirect:'manual',signal:AbortSignal.timeout(10000)});
  if(res.status>=300&&res.status<400){await res.body?.cancel();}
  else if([400,401,403,404,422,429].includes(res.status)){
   const error=z.object({error:z.object({code:z.number()})}).safeParse(await res.json());refused=error.success&&error.data.error.code===res.status;
  }else await res.body?.cancel();
 }catch{/* The provider may have committed despite a lost response. */}
 return reconcile(g,sent,clean,refused);
}
export const purgeStudentEvents=(now:number)=>db().prepare("DELETE FROM keys WHERE key GLOB 'student-google-event:*' AND json_extract(value,'$.expires')<=?").bind(now).run();
