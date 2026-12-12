import {HttpError} from './auth';
import {exactReminderTime} from './commitment-conversation';
import {reserveMonitorRead} from './monitor-limits';
import {addLocalDays,localDateTime,validClockTime,validTimeZone} from './schedule-time';
import {listCheekyVenues,readCheekyAvailability,readCheekyVenue,type CheekySlot,type CheekyVenue} from './student-cheeky-table';
import {confirmStudyGoal,reviewStudyGoal,studyGoalView} from './student-study-goals';
import {studentDiningEnabled,studentGrantCurrent,studentStudyEnabled,type StudentGrant} from './student-workspace';
import {db,getMany,seal,unseal,type Data} from './store';
import {runtime} from './store';

type Venue={id:string;name:string;city:string;area?:string;address:string;timeZone:string;source:'cheeky-table'|'restaurant-site';sourceUrl:string;bookingUrl:string};
type Official=Venue&{title:RegExp;keywords:string};
const london='Europe/London';
const official:Official[]=[
 {id:'dishoom-borough',name:'Dishoom Borough',city:'London',area:'Borough',address:'11–13 Park Street, London SE1 9AB',timeZone:london,
  source:'restaurant-site',sourceUrl:'https://www.dishoom.com/borough/',bookingUrl:'https://www.dishoom.com/borough/',title:/Borough.*Dishoom/i,keywords:'Indian Bombay London Bridge'},
 {id:'flat-iron-covent-garden',name:'Flat Iron Covent Garden',city:'London',area:'Covent Garden',address:'17–18 Henrietta Street, London WC2E 8QH',timeZone:london,
  source:'restaurant-site',sourceUrl:'https://flatironsteak.co.uk/restaurant/covent-garden/',bookingUrl:'https://flatironsteak.co.uk/restaurant/covent-garden/',title:/Flat Iron Covent Garden/i,keywords:'steak central London'},
 {id:'the-coco-lounge',name:'The Coco Lounge',city:'Mansfield',address:'123 Nottingham Road, Mansfield NG18 4AJ',timeZone:london,
  source:'restaurant-site',sourceUrl:'https://cocoathome.co.uk/pages/booking-options',bookingUrl:'https://cocoathome.co.uk/pages/booking-options',title:/Booking Options.*COCO/i,keywords:'small plates cafe afternoon tea'},
];
type Selection={kind:'selection';venue:Venue;expires:number};
type Observation={kind:'observation';venue:Venue;date:string;partySize:number;requestedTime:string|null;slots:CheekySlot[];checkedAt:number;expires:number};
type Handoff={kind:'handoff';id:string;legacyId?:string;name:string;expires:number};
type FollowUp={kind:'follow-up';id:string;planId?:string;legacyId?:string;studyToken:string;nextDueAt:number;expires:number};
type Proof=Selection|Observation|Handoff|FollowUp;
const goalKind='student-study-goal';
const removedKind=goalKind+'-removed';
const minute=60_000;
const unavailable=()=>new HttpError(404,'Restaurant planning is unavailable for this workspace.');
const changed=()=>new HttpError(409,'This restaurant selection expired or changed. Search again.');
const sourceUnavailable=()=>new HttpError(502,'The restaurant page could not be verified. Try again.');
const normalize=(s:string)=>s.normalize('NFC').trim().toLocaleLowerCase('en-GB');
const key=(g:StudentGrant)=>JSON.stringify(['student-dining-v1',g.scope,g.generation]);
async function opaqueId(value:string){
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
 return 'student-dining-follow-up:'+Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
}
function legacyFollowUpId(source:string){return opaqueId(source);}
async function scopedFollowUpId(g:StudentGrant,legacyId:string){
 const secret=runtime().TOKEN_ENCRYPTION_KEY;if(!secret)throw new Error('Private storage is not configured.');
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const digest=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(JSON.stringify(['student-dining-follow-up-v2',g.scope,legacyId])));
 return 'student-dining-follow-up:'+Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
async function followUpFingerprint(values:unknown[]){
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(values)));
 return Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
}
// Current proofs carry the plan ID. Earlier scoped proofs put it in legacyId.
// Derive every alias from that plan, never from a supplied storage ID.
async function followUpIds(g:StudentGrant,proof:Handoff|FollowUp){
 const current=proof.kind==='follow-up'&&proof.planId!==undefined;
 const planId=current?proof.planId!:proof.legacyId??proof.id;
 if(!/^student-dining-follow-up:[a-f0-9]{64}$/.test(planId))throw changed();
 const id='student-dining-follow-up:v2:'+await followUpFingerprint([g.scope,planId]);
 const scoped=await scopedFollowUpId(g,planId);
 if(current?proof.id!==id:proof.legacyId!==undefined&&proof.id!==scoped)throw changed();
 return [id,planId,scoped] as const;
}
function followUpFence(scope:string,ids:readonly string[]){
 const placeholders=ids.map(()=>'?').join(',');
 return {sql:` AND NOT EXISTS(SELECT 1 FROM records WHERE owner=? AND id IN (${placeholders}) AND kind IN ('${goalKind}','${removedKind}'))`,bindings:[scope,...ids]};
}
function venueView(venue:Venue){
 const {id,name,city,area,address,timeZone,source,sourceUrl}=venue;
 return {id,name,city,...(area?{area}:{}),address,timeZone,source,sourceUrl};
}
function publicCheeky(venue:CheekyVenue):Venue{
 const {id,name,city,address,timeZone,sourceUrl,bookingUrl}=venue;
 return {id,name,city,address,timeZone,source:'cheeky-table',sourceUrl,bookingUrl};
}
function publicOfficial(venue:Official):Venue{return {...venueView(venue),bookingUrl:venue.bookingUrl};}
const sealProof=(g:StudentGrant,data:Proof)=>seal(JSON.stringify(data),key(g));
async function proof<T extends Proof['kind']>(g:StudentGrant,value:unknown,kind:T,allowExpired=false):Promise<Extract<Proof,{kind:T}>>{
 try{
  if(typeof value!=='string'||value.length>32_000)throw changed();
  const data:Proof=JSON.parse(await unseal(value,key(g)));
  if(data.kind!==kind||!Number.isSafeInteger(data.expires)||(!allowExpired&&data.expires<=Date.now()))throw changed();
  return data as Extract<Proof,{kind:T}>;
 }catch{throw changed();}
}
async function access(g:StudentGrant){if(!studentDiningEnabled(g.actor)||!await studentGrantCurrent(g))throw unavailable();}
function exact(input:Data,keys:string[]){
 if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).some(k=>!keys.includes(k)))throw new HttpError(400,'Use the restaurant planning fields.');
}
function signedReader(g:StudentGrant,signal:AbortSignal):typeof fetch{
 return async (url,init)=>{
  signal.throwIfAborted();
  await access(g);
  if(!await reserveMonitorRead('dining',Date.now(),g.scope))throw new HttpError(429,'Restaurant checks are busy. Try again in a minute.');
  await access(g);
  signal.throwIfAborted();
  return fetch(url,{...init,signal:init?.signal?AbortSignal.any([signal,init.signal]):signal});
 };
}
async function checkOfficial(venue:Venue,reader:typeof fetch){
 const chosen=official.find(item=>item.id===venue.id);
 if(!chosen||chosen.sourceUrl!==venue.sourceUrl||chosen.bookingUrl!==venue.bookingUrl)throw changed();
 let response:Response;
 try{
  response=await reader(chosen.sourceUrl,{method:'GET',redirect:'manual',credentials:'omit',cache:'no-store',headers:{Accept:'text/html'},signal:AbortSignal.timeout(7_000)});
 }catch(error){if(error instanceof HttpError)throw error;throw sourceUnavailable();}
 if(!response.ok||!response.body||!/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type')??'')){
  await response.body?.cancel();throw sourceUnavailable();
 }
 const readerBody=response.body.getReader(),decode=new TextDecoder();
 let html='',bytes=0;
 try{
  while(bytes<65_536){
   const read=await readerBody.read();
   if(read.done)break;
   const prefix=read.value.subarray(0,65_536-bytes);
   bytes+=prefix.byteLength;html+=decode.decode(prefix,{stream:true});
   const title=/<title(?:\s[^>]*)?>([^<]{0,400})<\/title>/i.exec(html)?.[1]?.replace(/\s+/g,' ').trim();
   if(title!==undefined){
    if(!chosen.title.test(title))throw sourceUnavailable();
    return;
   }
  }
 }catch{throw sourceUnavailable();}
 finally{await readerBody.cancel().catch(()=>undefined);readerBody.releaseLock();}
 throw sourceUnavailable();
}
async function search(g:StudentGrant,input:Data,reader:typeof fetch){
 exact(input,['operation','city','query']);
 const city=typeof input.city==='string'?input.city.trim():'',query=typeof input.query==='string'?input.query.trim():'';
 if(!/^[\p{L}][\p{L}\p{M} .’'-]{0,59}$/u.test(city)||
  typeof input.query!=='string'||query.length>80||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(query))
  throw new HttpError(400,'Enter a city and an optional restaurant, cuisine or area.');
 const tokens=normalize(query).split(/\s+/u).filter(Boolean);
 const match=(item:Venue,keywords='')=>tokens.every(word=>normalize([item.name,item.area,item.city,item.address,keywords].filter(Boolean).join(' ')).includes(word));
 let coverage:'complete'|'limited'|'unavailable'='complete',venues:Venue[]=[];
 try{
  const result=await listCheekyVenues(city,reader);
  coverage=result.partial?'limited':'complete';
  venues=result.venues.map(publicCheeky).filter(item=>match(item));
 }catch(error){
  if(error instanceof HttpError&&![429,502,503].includes(error.status))throw error;
  coverage='unavailable';
 }
 const direct=official.filter(item=>normalize(item.city)===normalize(city)&&match(item,item.keywords));
 const existing=new Set(venues.map(v=>normalize(v.name)));
 venues.push(...direct.filter(item=>!existing.has(normalize(item.name))).map(publicOfficial));
 await access(g);
 const expires=Date.now()+10*minute;
 return {kind:'results' as const,coverage,venues:await Promise.all(venues.map(async venue=>({...venueView(venue),token:await sealProof(g,{kind:'selection',venue,expires})})))};
}
function checkInput(input:Data,venue:Venue,now:number){
 const {date,partySize,time}=input,today=localDateTime(now,venue.timeZone);
 if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||addLocalDays(date,0)!==date||date<today.date||date>addLocalDays(today.date,365)||
    typeof partySize!=='number'||!Number.isInteger(partySize)||partySize<1||partySize>100||
    (time!==undefined&&time!==''&&!validClockTime(time))||
    (date===today.date&&typeof time==='string'&&time!==''&&time<=today.time))
  throw new HttpError(400,'Choose a future local date and time and a party of 1 to 100.');
 return {date,partySize,requestedTime:typeof time==='string'&&time!==''?time:null};
}
async function check(g:StudentGrant,input:Data,reader:typeof fetch){
 exact(input,['operation','token','date','partySize','time']);
 const selected=await proof(g,input.token,'selection'),venue=selected.venue;
 const {date,partySize,requestedTime}=checkInput(input,venue,Date.now());
 let slots:CheekySlot[]=[];
 let checkedAt:number,notice:string|null=null;
 if(venue.source==='cheeky-table'){
  const current=await readCheekyVenue(venue.id,reader);
  if(current.name!==venue.name||current.timeZone!==venue.timeZone||current.address!==venue.address||current.city!==venue.city||
     current.sourceUrl!==venue.sourceUrl||current.bookingUrl!==venue.bookingUrl)throw changed();
  const result=await readCheekyAvailability(current,date,partySize,reader);
  ({slots,checkedAt,notice}=result);
 }else{
  await checkOfficial(venue,reader);
  checkedAt=Date.now();
 }
 await access(g);
 const expires=Math.min(Date.now()+2*minute,selected.expires,checkedAt+2*minute);
 if(expires<=Date.now())throw changed();
 const token=await sealProof(g,{kind:'observation',venue,date,partySize,requestedTime,slots,checkedAt,expires});
 return {kind:venue.source==='cheeky-table'?'availability' as const:'direct' as const,venue:venueView(venue),date,partySize,requestedTime,slots,checkedAt,notice,token,expires};
}
async function review(g:StudentGrant,input:Data){
 exact(input,['operation','token','slot']);
 const observed=await proof(g,input.token,'observation');
 const {venue,date,partySize,requestedTime,slots,checkedAt,expires}=observed;
 if(input.slot!==null&&typeof input.slot!=='string')throw new HttpError(400,'Choose an observed time or open the venue’s booking page.');
 const chosen=input.slot===null?null:slots.find(item=>item.startTime===input.slot);
 if(input.slot!==null&&(!chosen||Date.parse(chosen.startTime)<=Date.now()))throw changed();
 await access(g);
 const selectedTime=chosen?.time??requestedTime;
 const source=JSON.stringify([venue.source,venue.id,date,partySize,chosen?.startTime??selectedTime]);
 const id=await legacyFollowUpId(source);
 const token=await sealProof(g,{kind:'handoff',id,name:venue.name,expires});
 return {kind:'handoff' as const,venue:venueView(venue),date,partySize,selectedTime,
  availability:chosen?'observed' as const:'not-checked' as const,bookingUrl:venue.bookingUrl,checkedAt,expires,token};
}
async function reviewFollowUp(g:StudentGrant,input:Data){
 exact(input,['operation','token','date','time','timeZone']);
 const handoff=await proof(g,input.token,'handoff'),{date,time,timeZone}=input;
 if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||addLocalDays(date,0)!==date||
    !validClockTime(time)||!validTimeZone(timeZone))throw new HttpError(400,'Choose the local date, time and time zone for your private reminder.');
 const now=Date.now(),nextDueAt=exactReminderTime(date,time,timeZone,now);
 if(typeof nextDueAt==='string')throw new HttpError(400,nextDueAt);
 const ids=await followUpIds(g,handoff),[id,planId]=ids;
 const occupiedSql=`SELECT 1 FROM records WHERE owner=? AND id IN (${ids.map(()=>'?').join(',')}) AND kind IN ('${goalKind}','${removedKind}')`;
 if(await db().prepare(occupiedSql).bind(g.scope,...ids).first())
  throw new HttpError(409,'This booking plan already has a follow-up. Check Your day.');
 const title=('Check my booking plan for '+handoff.name).slice(0,120);
 const selected=await reviewStudyGoal(g,{title,nextStep:title,timeZone,tone:'gentle',schedule:{type:'once',date,time}},now,undefined,{person:null},{id},true);
 const expires=Math.min(handoff.expires,nextDueAt);
 const token=await sealProof(g,{kind:'follow-up',id,planId,studyToken:selected.token,nextDueAt,expires});
 return {kind:'follow-up-review' as const,title,date,time,timeZone,nextDueAt,token};
}
async function followUpResult(g:StudentGrant,ids:readonly string[],review:FollowUp){
 const rows=await getMany(g.scope,goalKind,ids);
 const row=rows.find(Boolean)??null;
 if(!row)return null;
 const reminder=await studyGoalView(g,row,Date.now());
 return {kind:reminder.nextDueAt===review.nextDueAt?'follow-up-saved' as const:'follow-up-conflict' as const,
  reminder:{id:reminder.id,title:reminder.title,nextDueAt:reminder.nextDueAt}};
}
async function completeFollowUp(g:StudentGrant,input:Data){
 const status=input.operation==='followUpStatus';
 exact(input,status?['operation','token']:['operation','token','approved']);
 if(!status&&input.approved!==true)throw new HttpError(400,'Confirm the private reminder before saving.');
 const review=await proof(g,input.token,'follow-up',true);
 const ids=await followUpIds(g,review),[id,planId]=ids;
 const saved=await followUpResult(g,ids,review);
 if(saved)return saved;
 if(review.expires<=Date.now()||(await getMany(g.scope,removedKind,ids)).some(Boolean))throw changed();
 if(status)return {kind:'follow-up-reviewable' as const};
 const fence=followUpFence(g.scope,ids);
 let destination:Parameters<typeof confirmStudyGoal>[6];
 if(review.planId===undefined){
  if(review.id===planId)destination={privateOrigin:{signedId:planId,id,nextDueAt:review.nextDueAt}};
  else if(review.id!==id)destination={createOnlyRekey:{fromId:review.id,toId:id}};
 }
 try{await confirmStudyGoal(g,review.studyToken,Date.now(),fence,review.expires,()=>access(g),destination);}
 catch(error){const existing=await followUpResult(g,ids,review);if(existing)return existing;throw error;}
 const confirmed=await followUpResult(g,ids,review);
 if(!confirmed)throw changed();
 return confirmed;
}
export async function studentDining(g:StudentGrant,input:Data,signal:AbortSignal){
 await access(g);
 if(['reviewFollowUp','confirmFollowUp','followUpStatus'].includes(input?.operation)){
  if(!studentStudyEnabled(g.actor))throw unavailable();
  return input.operation==='reviewFollowUp'?reviewFollowUp(g,input):completeFollowUp(g,input);
 }
 const reader=signedReader(g,signal);
 switch(input?.operation){
  case 'search':return search(g,input,reader);
  case 'check':return check(g,input,reader);
  case 'review':return review(g,input);
  default:throw new HttpError(400,'Choose a restaurant planning action.');
 }
}
