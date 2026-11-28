import {db,keyGet,seal,unseal} from './store';
import {addLocalDays,localDateTime,validTimeZone} from './schedule-time';
import {studentGoogleDay,studentGoogleStatus,studentReadBinding} from './student-google-calendar';
import {studentNotificationPolicy} from './student-notification-preferences';
import {studentDeliveryGuard,type StudentDeliveryBinding} from './student-telegram';
import {studentGoogleEnabled,studentGrantCurrent,type StudentGrant} from './student-workspace';

type Review={code:string;day:'today'|'tomorrow';zone:string;date:string;readVersion:string;binding:string;generation:string|null;update:number;expires:number};
type Stored={sealed:string;update:number;expires:number;state:'review'|'claimed'};
type Reply={text:string;beforeSend?:()=>Promise<boolean>;disablePreview?:true};
const key=(g:StudentGrant)=>'student-telegram-calendar-day:'+g.scope;
const aad=(g:StudentGrant)=>key(g)+':review';
const unavailable='That calendar review is unavailable. Request your Google Calendar day again.';
const localDay=(day:Review['day'],zone:string)=>{const today=localDateTime(Date.now(),zone).date;return day==='today'?today:addLocalDays(today,1);};
const safeTitle=(title:string)=>/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]|https?:\/\/|www\.|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:\/|\b)|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|(?:^|\s)@[a-z0-9_]+|\b(?:sk-[a-z0-9_-]{8,}|(?:password|secret|token|api[-_ ]?key)\s*[:=])/i.test(title)?'Private event':title.slice(0,160);
async function current(g:StudentGrant,b:StudentDeliveryBinding,review:Review,raw:string){
 try{
  if(!studentGoogleEnabled(g.actor)||!await studentGrantCurrent(g)||review.generation!==g.generation||review.binding!==b.version||review.expires<=Date.now()||localDay(review.day,review.zone)!==review.date)return false;
  const identity=await studentReadBinding(g,review.readVersion),guard=studentDeliveryGuard(g,b);
  const result=await db().prepare('SELECT 1 AS ok WHERE (SELECT value FROM keys WHERE key=?)=?'+guard.sql+identity.sql).bind(key(g),raw,...guard.bindings,...identity.bindings).first();
  return !!result&&studentGoogleEnabled(g.actor)&&review.expires>Date.now()&&localDay(review.day,review.zone)===review.date;
 }catch{return false;}
}
export async function studentTelegramCalendarChat(g:StudentGrant,b:StudentDeliveryBinding,updateId:number,text:string,forwarded=false):Promise<Reply|null>{
 const input=text.trim();
 const decision=/^(confirm|cancel) calendar day ([a-f0-9]{8})[.!]?$/i.exec(input);
 const request=/^(?:(?:please\s+)?my google calendar|what(?:’s|'s| is) on my google calendar)\s+(today|tomorrow)(?:\s+in\s+(UTC|GMT|[A-Za-z][A-Za-z0-9_.+-]*(?:\/[A-Za-z0-9_.+-]+)+))?[?!.]?$/i.exec(input);
 if(!decision&&!request)return null;
 if(forwarded)return {text:'Type your calendar request or confirmation directly in this chat.'};
 if(!Number.isSafeInteger(updateId)||!studentGoogleEnabled(g.actor)||!await studentGrantCurrent(g))return {text:unavailable};
 const storage=key(g),raw=await keyGet(storage),guard=studentDeliveryGuard(g,b);
 if(decision){
  let stored:Stored,review:Review;
  try{if(!raw)throw Error();stored=JSON.parse(raw);review=JSON.parse(await unseal(stored.sealed,aad(g)));}catch{return {text:unavailable};}
  if(stored.state!=='review'||review.code!==decision[2].toLowerCase()||updateId<=review.update||!await current(g,b,review,raw!))return {text:unavailable};
  const identity=await studentReadBinding(g,review.readVersion).catch(()=>null);
  if(!identity)return {text:unavailable};
  const claimed=JSON.stringify({...stored,update:updateId,state:'claimed'});
  const res=await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND ?>?'+guard.sql+identity.sql).bind(claimed,Date.now(),storage,raw,review.expires,Date.now(),...guard.bindings,...identity.bindings).run();
  if(!res.meta.changes)return {text:unavailable};
  if(decision[1].toLowerCase()==='cancel')return {text:'Calendar day review cancelled.'};
  if(!await current(g,b,review,claimed))return {text:unavailable};
  try{
   const result=await studentGoogleDay(g,review.readVersion,review.day,review.zone,review.date);
   if(!await current(g,b,review,claimed))return {text:unavailable};
   const lines=result.events.slice(0,10).map(event=>event.time+' · '+safeTitle(event.title));
   const empty=result.partial?'Google returned a partial list with no events in this page.':'No Google Calendar events found.';
   return {text:[(review.day==='today'?'Today':'Tomorrow')+' · '+review.date+' · '+review.zone,...(lines.length?lines:[empty]),...(result.partial&&lines.length?['Google returned a partial list.']:[]),...(result.events.length>10?['Showing the first 10 events.']:[])].join('\n'),beforeSend:()=>current(g,b,review,claimed),disablePreview:true};
  }catch{return {text:'Google Calendar could not be read. Request the day again.'};}
 }
 const day=request![1].toLowerCase() as Review['day'];let zone=request![2];
 if(!zone){try{zone=(await studentNotificationPolicy(g)).timeZone;}catch{return {text:unavailable};}}
 if(!validTimeZone(zone))return {text:'Choose a valid time zone, such as Europe/London.'};
 const status=await studentGoogleStatus(g).catch(()=>null);
 if(!status||status.phase!=='connected')return {text:'Connect your private Google Calendar in your student workspace first.'};
 const identity=await studentReadBinding(g,status.version).catch(()=>null);if(!identity)return {text:unavailable};
 const review:Review={code:crypto.randomUUID().slice(0,8),day,zone,date:localDay(day,zone),readVersion:status.version,binding:b.version,generation:g.generation,update:updateId,expires:Date.now()+10*60_000};
 const stored:Stored={sealed:await seal(JSON.stringify(review),aad(g)),update:updateId,expires:review.expires,state:'review'},next=JSON.stringify(stored);
 const result=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?'+guard.sql+identity.sql+" ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE COALESCE(json_extract(keys.value,'$.update'),-1)<?")
  .bind(storage,next,Date.now(),storage,raw,...guard.bindings,...identity.bindings,updateId).run();
 if(!result.meta.changes)return {text:unavailable};
 return {text:'Review Google Calendar for '+(day==='today'?'today':'tomorrow')+' · '+review.date+' · '+zone+'. Confirming reads your primary calendar and sends event titles and times to this private Telegram chat. Reply “confirm calendar day '+review.code+'” or “cancel calendar day '+review.code+'”.',beforeSend:()=>current(g,b,review,next)};
}
