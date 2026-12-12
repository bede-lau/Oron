import railStationIndex from './rail-stations-gb.json' with {type:'json'};
import {HttpError} from './auth';
import {exactReminderTime} from './commitment-conversation';
import {confirmStudyGoal,reviewStudyGoal,studyGoalView,type StudentStudyGoal} from './student-study-goals';
import {studentGrantCurrent,studentRailJourneyGrantEnabled,studentStudyGrantEnabled,type StudentGrant} from './student-workspace';
import {get,runtime,seal,unseal,type Data} from './store';

const zone='Europe/London',day=86_400_000,previewMs=10*60_000,goalKind='student-study-goal',removedKind=goalKind+'-removed';
const stations=(railStationIndex as {retrievedOn:string;stations:Record<string,string>}).stations;
const stationIndexDate=(railStationIndex as {retrievedOn:string;stations:Record<string,string>}).retrievedOn;
const unavailable=()=>new HttpError(404,'Student rail planning is unavailable.');
const changed=()=>new HttpError(409,'This rail journey or follow-up changed or expired. Review it again.');
type Station={code:string;name:string};
type Journey={kind:'journey';generation:string|null;from:Station;to:Station;date:string;time:string;departureAt:number;plannerUrl:string;id:string;expires:number};
type FollowUp={kind:'follow-up';generation:string|null;id:string;title:string;journey:Journey;date:string;time:string;nextDueAt:number;expires:number;studyToken:string};
type ReminderReceipt={id:string;title:string;nextDueAt:number};
type FollowUpResult={kind:'follow-up-saved'|'follow-up-conflict';reminder:ReminderReceipt};
const aad=(g:StudentGrant,purpose:string)=>JSON.stringify(['student-rail-journey-v1',g.scope,g.generation,purpose,...(g.invitation?[g.invitation]:[])]);
const safeText=(value:string)=>!/[\p{Cc}\p{Cf}]/u.test(value);
const stationWords=(value:string)=>value.normalize('NFKD').replace(/\p{M}/gu,'').toLocaleLowerCase('en-GB').replace(/['’]/gu,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/^london /,'');
function exact(input:Data,keys:string[]){if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==keys.length||Object.keys(input).some(key=>!keys.includes(key)))throw new HttpError(400,'Choose one supported rail journey action.');}
async function access(g:StudentGrant){if(!studentRailJourneyGrantEnabled(g)||!await studentGrantCurrent(g))throw unavailable();}
function dateValid(value:unknown):value is string{
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))return false;
 const stamp=Date.parse(value+'T00:00:00Z');return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===value;
}
async function departure(g:StudentGrant,input:Data,now:number):Promise<Journey>{
 if(typeof input.from!=='string'||typeof input.to!=='string'||! /^[A-Z0-9]{3}$/.test(input.from)||! /^[A-Z0-9]{3}$/.test(input.to)||input.from===input.to
  ||!Object.hasOwn(stations,input.from)||!Object.hasOwn(stations,input.to))throw new HttpError(400,'Choose two different stations from the station list.');
 if(typeof input.date!=='string'||typeof input.time!=='string'||!dateValid(input.date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time))throw new HttpError(400,'Choose a future London departure date and time.');
 if(Number(input.time.slice(3,5))%5!==0)throw new HttpError(400,'Choose a departure time on a five-minute interval.');
 const exact=exactReminderTime(input.date,input.time,zone,now);
 if(typeof exact==='string'||exact-now>=365*day)throw new HttpError(400,'Choose a valid future London departure less than one year away.');
 const departureAt=exact;
 const from={code:input.from,name:stations[input.from]},to={code:input.to,name:stations[input.to]};
 const planner=new URL('https://www.nationalrail.co.uk/journey-planner/');
 planner.searchParams.set('type','single');planner.searchParams.set('origin',from.code);planner.searchParams.set('destination',to.code);planner.searchParams.set('leavingType','departing');
 planner.searchParams.set('leavingDate',input.date.slice(8,10)+input.date.slice(5,7)+input.date.slice(2,4));planner.searchParams.set('leavingHour',input.time.slice(0,2));planner.searchParams.set('leavingMin',input.time.slice(3,5));planner.searchParams.set('adults','1');
 return {kind:'journey',generation:g.generation,from,to,date:input.date,time:input.time,departureAt,plannerUrl:planner.href,id:await journeyId(g,from,to,input.date,input.time),expires:now+previewMs};
}
function claimToken(value:unknown,max=12_000):value is string{return typeof value==='string'&&value.length>0&&value.length<=max;}
async function journeyId(g:StudentGrant,from:Station,to:Station,date:string,time:string){
 const secret=runtime().TOKEN_ENCRYPTION_KEY;if(!secret)throw new Error('Private storage is not configured.');
 // Restoring access invalidates prior approvals but retains the student's reminders.
 const source=JSON.stringify(['student-rail-journey-receipt-v1',g.scope,from.code,to.code,date,time]);
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const digest=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(source));
 return 'student-rail-journey:'+Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
async function readJourney(g:StudentGrant,token:unknown,now:number):Promise<Journey>{
 if(!claimToken(token))throw changed();
 try{
  const claim=JSON.parse(await unseal(token,aad(g,'journey'))) as Journey;
  if(claim.kind!=='journey'||claim.generation!==g.generation||claim.expires<=now||claim.departureAt<=now||claim.departureAt-now>=365*day
   ||!claim.from||!claim.to||!Object.hasOwn(stations,claim.from.code)||!Object.hasOwn(stations,claim.to.code)||claim.from.name!==stations[claim.from.code]||claim.to.name!==stations[claim.to.code]
   ||claim.id!==await journeyId(g,claim.from,claim.to,claim.date,claim.time))throw changed();
  const exact=exactReminderTime(claim.date,claim.time,zone,now);if(typeof exact==='string'||claim.departureAt!==exact)throw changed();
  const expected=await departure(g,{from:claim.from.code,to:claim.to.code,date:claim.date,time:claim.time},now);
  if(claim.plannerUrl!==expected.plannerUrl)throw changed();
  return claim;
 }catch{throw changed();}
}
function reminder(goal:StudentStudyGoal):ReminderReceipt{return {id:goal.id,title:goal.title,nextDueAt:goal.nextDueAt??0};}
function matchesFollowUp(goal:StudentStudyGoal,claim:FollowUp){
 const deadline=goal.commitment?.deadline,followUp=goal.commitment?.followUp;
 return goal.id===claim.id&&goal.title===claim.title&&goal.status==='active'&&goal.workspaceOnly===true&&goal.commitment?.person===null&&goal.schedule.type==='once'
  &&goal.schedule.date===claim.date&&goal.schedule.time===claim.time&&goal.timeZone===zone&&goal.nextDueAt===claim.nextDueAt
  &&deadline?.date===claim.journey.date&&deadline?.time===claim.journey.time&&deadline?.timeZone===zone
  &&followUp?.date===claim.date&&followUp?.time===claim.time&&followUp?.timeZone===zone;
}
async function existing(g:StudentGrant,claim:FollowUp):Promise<FollowUpResult|null>{
 const row=await get(g.scope,goalKind,claim.id);
 if(row){const goal=await studyGoalView(g,row,Date.now());return matchesFollowUp(goal,claim)?{kind:'follow-up-saved',reminder:reminder(goal)}:{kind:'follow-up-conflict',reminder:reminder(goal)};}
 if(await get(g.scope,removedKind,claim.id))throw changed();
 return null;
}
async function readFollowUp(g:StudentGrant,token:unknown,now:number,allowExpired=false):Promise<FollowUp>{
 if(!claimToken(token))throw changed();
 try{
  const claim=JSON.parse(await unseal(token,aad(g,'follow-up'))) as FollowUp;
  if(claim.kind!=='follow-up'||claim.generation!==g.generation||typeof claim.id!=='string'||typeof claim.title!=='string'||typeof claim.studyToken!=='string'
   ||!Number.isSafeInteger(claim.expires)||!Number.isSafeInteger(claim.nextDueAt)||!claim.journey||claim.journey.id!==claim.id||!allowExpired&&claim.expires<=now||!allowExpired&&claim.nextDueAt<=now||claim.expires>claim.nextDueAt)throw changed();
  return claim;
 }catch{throw changed();}
}
async function reviewFollowUp(g:StudentGrant,input:Data,now:number){
 exact(input,['operation','token','date','time']);
 const journey=await readJourney(g,input.token,now);
 if(typeof input.date!=='string'||typeof input.time!=='string'||!dateValid(input.date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time))throw new HttpError(400,'Choose a valid London reminder time before departure.');
 const due=exactReminderTime(input.date,input.time,zone,now);
 if(typeof due==='string'||due>=journey.departureAt)throw new HttpError(400,'Choose a future London reminder time before departure.');
 const title=`Check your rail journey from ${journey.from.name} to ${journey.to.name}`.slice(0,120);
 const prior:FollowUp={kind:'follow-up',generation:g.generation,id:journey.id,title,journey,date:input.date,time:input.time,nextDueAt:due,expires:Math.min(journey.expires,due),studyToken:''};
 const saved=await existing(g,prior);
 if(saved)return saved;
 if(await get(g.scope,removedKind,journey.id))throw changed();
 if(!studentStudyGrantEnabled(g))throw new HttpError(404,'Private study reminders are unavailable.');
 const proposal=await reviewStudyGoal(g,{title,nextStep:title,timeZone:zone,tone:'gentle',schedule:{type:'once',date:input.date,time:input.time}},now,undefined,
  {person:null,deadline:{date:journey.date,time:journey.time,timeZone:zone},followUp:{date:input.date,time:input.time,timeZone:zone}},{id:journey.id},true);
 const claim={...prior,studyToken:proposal.token},expires=Math.min(journey.expires,due,now+previewMs);
 if(expires<=Date.now())throw changed();
 return {kind:'follow-up-review' as const,title,date:input.date,time:input.time,nextDueAt:due,token:await seal(JSON.stringify({...claim,expires}),aad(g,'follow-up'))};
}
async function completeFollowUp(g:StudentGrant,input:Data,now:number){
 const status=input.operation==='followUpStatus';exact(input,status?['operation','token']:['operation','token','approved']);
 if(!status&&input.approved!==true)throw new HttpError(400,'Confirm the private journey reminder before saving it.');
 const claim=await readFollowUp(g,input.token,now,true),saved=await existing(g,claim);
 if(saved)return saved;
 if(claim.expires<=now||await get(g.scope,removedKind,claim.id))throw changed();
 if(status)return {kind:'follow-up-reviewable' as const};
 const guard={sql:' AND NOT EXISTS(SELECT 1 FROM records WHERE id=? AND owner=? AND kind=?)',bindings:[claim.id,g.scope,removedKind]};
 try{await confirmStudyGoal(g,claim.studyToken,now,guard,claim.expires,()=>access(g));}
 catch(error){const result=await existing(g,claim);if(result)return result;throw error;}
 return await existing(g,claim)??{kind:'follow-up-reviewable' as const};
}
export async function studentRailJourney(g:StudentGrant,input:Data):Promise<Data>{
 await access(g);
 if(input?.operation==='search'){
  exact(input,['operation','query']);
  if(typeof input.query!=='string'||input.query.length>80||!safeText(input.query)||input.query.trim().length<2)throw new HttpError(400,'Search for at least two station characters.');
  const query=stationWords(input.query),code=input.query.trim().toUpperCase();
  const entries=Object.entries(stations).filter(([stationCode,name])=>/^[A-Z0-9]{3}$/.test(stationCode)&&typeof name==='string'&&name.trim().length>0);
  const exactCode=entries.find(([stationCode])=>stationCode===code);
  const exactNames=entries.filter(([,name])=>stationWords(name)===query);
  const partial=entries.filter(([stationCode,name])=>stationCode!==code&&!exactNames.some(([exact])=>exact===stationCode)&&(stationWords(name).includes(query)||query.split(' ').every((word,index)=>stationWords(name).split(' ')[index]===word)));
  const found=exactCode?[exactCode]:[...exactNames,...partial.filter(([stationCode])=>!exactNames.some(([exact])=>exact===stationCode))].slice(0,8);
  await access(g);return {stations:found.map(([stationCode,name])=>({code:stationCode,name})),stationIndexDate};
 }
 if(input?.operation==='preview'){
  exact(input,['operation','from','to','date','time']);
  const claim=await departure(g,input,Date.now()),token=await seal(JSON.stringify(claim),aad(g,'journey'));
  await access(g);
  return {kind:'journey',from:claim.from,to:claim.to,date:claim.date,time:claim.time,plannerUrl:claim.plannerUrl,token,expires:claim.expires};
 }
 if(input?.operation==='reviewFollowUp')return reviewFollowUp(g,input,Date.now());
 if(input?.operation==='confirmFollowUp'||input?.operation==='followUpStatus')return completeFollowUp(g,input,Date.now());
 throw new HttpError(400,'Choose one supported rail journey action.');
}
