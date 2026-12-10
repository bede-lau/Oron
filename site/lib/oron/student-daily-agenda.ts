import {HttpError} from './auth';
import {addLocalDays,localDateTime,validClockTime,validTimeZone,zonedTimeToUtc} from './schedule-time';
import {db,keyGet,seal,unseal,type Data} from './store';
import {studentNotificationPolicy,studentQuietUntil} from './student-notification-preferences';
import {studentGoogleStatus,studentReadBinding} from './student-google-calendar';
import {studyGoalView} from './student-study-goals';
import {commitmentItem} from './student-commitment-lifecycle';
import {nextStudentGoalOccurrence} from './student-workout-routine';
import {studentDeliveryBinding,studentDeliveryGuard,type StudentDeliveryBinding} from './student-telegram';
import {studentGoogleEnabled,studentGrantCurrent,studentMutationGuard,studentTelegramGrantEnabled,type StudentGrant} from './student-workspace';

export const agendaKind='student-daily-agenda';
type AgendaConfig={day:'today'|'tomorrow';time:string;timeZone:string;calendarVersion?:string;includeCommitments?:true};
type Status='sent'|'empty'|'missed'|'failed'|'uncertain'|'stopped';
export type AgendaCalendarStatus='checked'|'partial'|'unavailable';
export type AgendaCommitmentStatus='checked'|'unavailable';
export type AgendaView={version:string|null;enabled:boolean;day:AgendaConfig['day']|null;time:string|null;timeZone:string|null;chatSuffix:string|null;nextAt:number|null;includeCalendar?:true;includeCommitments?:true;latest:{date:string;status:Status;at:number;messageId?:number;calendarStatus?:AgendaCalendarStatus;calendarCheckedAt?:number;commitmentStatus?:AgendaCommitmentStatus;commitmentCheckedAt?:number}|null};
export type AgendaReview=Pick<AgendaConfig,'day'|'time'|'timeZone'>&{version:string;token:string;nextAt:number;chatSuffix:string;sample:string;expires:number;includeCalendar?:true;calendarAccount?:string;includeCommitments?:true};
type Proposal=AgendaConfig&{previous:string|null;generation:string|null;binding:string;revision:string;expires:number;dueAt:number;policy:string|null};
type Guard={sql:string;bindings:(string|null)[]};
export const agendaId=(scope:string)=>agendaKind+':'+scope;
const reviewKey=(g:StudentGrant)=>agendaId(g.scope)+':review';
const context=(g:StudentGrant,kind:string)=>JSON.stringify([agendaKind,g.scope,g.generation,kind]);
const stale=()=>new HttpError(409,'The agenda, private chat or review changed. Review your schedule again.');
function exact(input:Data,fields:string[]){if(!input||Object.keys(input).some(k=>!fields.includes(k)))throw new HttpError(400,'Choose the displayed agenda settings.');}
async function allowed(g:StudentGrant){if(!studentTelegramGrantEnabled(g)||!await studentGrantCurrent(g))throw new HttpError(404,'Student daily agenda unavailable.');}
export async function agendaState(g:StudentGrant){
 const row=await db().prepare('SELECT data FROM records WHERE owner=? AND kind=? AND id=?').bind(g.scope,agendaKind,agendaId(g.scope)).first<{data:string}>();
 const raw=row?.data??null,record:Data|null=raw?JSON.parse(raw):null;
 return {raw,current:record&&record.generation===g.generation?record:null};
}
export async function writeAgenda(g:StudentGrant,raw:string|null,next:Data,guard:Guard,now:number){
 return !!(await db().prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE (SELECT data FROM records WHERE id=? AND owner=? AND kind=?) IS ?'+guard.sql+' ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind=excluded.kind')
  .bind(agendaId(g.scope),g.scope,agendaKind,JSON.stringify(next),now,now,agendaId(g.scope),g.scope,agendaKind,raw,...guard.bindings).run()).meta.changes;
}
export async function agendaConfig(g:StudentGrant,row:Data):Promise<AgendaConfig>{return JSON.parse(await unseal(row.payload,context(g,'schedule')));}
export function nextAgenda(config:AgendaConfig,after:number,highDate?:string){
 const local=localDateTime(after,config.timeZone).date;
 let date=highDate&&local<=highDate?addLocalDays(highDate,1):local;
 let due=zonedTimeToUtc(date,config.time,config.timeZone);
 if(due<=after){date=addLocalDays(date,1);due=zonedTimeToUtc(date,config.time,config.timeZone);}
 return due;
}
// A revision changes when an item is edited, paused, completed or redirected. Pin the whole
// bounded, bound-channel set so both new items and withdrawals invalidate a computed count.
const goalScope=" FROM records WHERE owner=? AND kind='student-study-goal'";
const eligibleGoals=" AND json_extract(data,'$.telegram.enabled')=1 AND json_extract(data,'$.telegram.bindingVersion')=?";
const goalLimit=" ORDER BY id LIMIT 101";

export async function agendaCounts(g:StudentGrant,binding:StudentDeliveryBinding,config:AgendaConfig,deliveryDate:string,now:number){
 const date=config.day==='today'?deliveryDate:addLocalDays(deliveryDate,1);
 const start=zonedTimeToUtc(date,'00:00',config.timeZone),end=zonedTimeToUtc(addLocalDays(date,1),'00:00',config.timeZone);
 const includes=(at:number|null)=>at!==null&&at>=start&&at<end;
 const goalSource=goalScope+(config.includeCommitments?'':eligibleGoals)+goalLimit;
 const bindings=config.includeCommitments?[g.scope]:[g.scope,binding.version];
 const rows=(await db().prepare('SELECT id,data'+goalSource).bind(...bindings).all<{id:string;data:string}>()).results;
 if(rows.length>100)throw new HttpError(503,'The eligible agenda items could not be checked.');
 let goals=0,reminders=0,routines=0,commitments=0;
 let commitmentStatus:AgendaCommitmentStatus='checked';
 const revisions:string[][]=[];
 for(const item of rows){
  const data=JSON.parse(item.data);
  if(typeof data.version!=='string')throw new HttpError(503,'The eligible agenda items could not be checked.');
  revisions.push([item.id,data.version]);
  const bound=!config.includeCommitments||((data.telegram?.enabled===true||data.telegram?.enabled===1)&&data.telegram.bindingVersion===binding.version);
  try{
   const goal=await studyGoalView(g,{...data,id:item.id},now);
   if(goal.status!=='active')continue;
   if(goal.commitment){
    if(config.includeCommitments){
     const commitment=commitmentItem(goal,now);
     if(!commitment||!Number.isFinite(commitment.deadlineAt))throw new Error('The commitment deadline could not be read.');
     if(commitment.status==='Unfinished'&&(commitment.deadlineAt<end||includes(goal.nextDueAt)))commitments++;
    }
    continue;
   }
   if(!bound||goal.workspaceOnly||goal.nextDueAt===null)continue;
   const at=nextStudentGoalOccurrence(goal.schedule,goal.timeZone,Math.max(start-1,goal.nextDueAt-1));
   if(!includes(at)&&!(goal.deferredFrom!==undefined&&includes(goal.nextDueAt)))continue;
   if(goal.schedule.type==='once')reminders++;
   else if(goal.schedule.type==='routine')routines++;
   else goals++;
  }catch(error){
   // Old and ordinary bound inputs still fail closed on unreadable data. An
   // unreadable private input can affect the optional count, so withhold it.
   if(!config.includeCommitments||bound)throw error;
   commitmentStatus='unavailable';
  }
 }
 const guard={sql:" AND (SELECT json_group_array(json_array(id,version)) FROM (SELECT id,json_extract(data,'$.version') AS version"+goalSource+'))=?',bindings:[...bindings,JSON.stringify(revisions)]};
 const workoutText=routines?' · '+routines+' '+(routines===1?'workout routine':'workout routines'):'';
 const commitmentCount=config.includeCommitments?{
  status:commitmentStatus,
  checkedAt:commitmentStatus==='checked'?now:undefined,
  count:commitmentStatus==='checked'?commitments:0,
  text:commitmentStatus==='checked'?commitments+' open '+(commitments===1?'commitment':'commitments'):'Open commitments unavailable',
 }:undefined;
 return {count:goals+reminders+routines+(commitmentCount?.count??0),commitmentCount,
  text:date+' · '+reminders+' '+(reminders===1?'reminder':'reminders')+' · '+goals+' '+(goals===1?'study goal':'study goals')+workoutText+(commitmentCount?' · '+commitmentCount.text:''),guard};
}
export async function dailyAgendaView(g:StudentGrant):Promise<AgendaView>{
 await allowed(g);const {current}=await agendaState(g),binding=await studentDeliveryBinding(g);
 const enabled=!!(binding&&current?.telegram?.enabled&&binding.version===current.telegram.bindingVersion);
 const config=current?.payload?await agendaConfig(g,current):null;
 const last=current?.latest;
 return {version:current?.version??null,enabled,day:config?.day??null,time:config?.time??null,timeZone:config?.timeZone??null,
  chatSuffix:binding?.chatId.slice(-4)??null,nextAt:enabled?current!.telegram.readyAt:null,
  ...(config?.calendarVersion?{includeCalendar:true as const}:{}),...(config?.includeCommitments?{includeCommitments:true as const}:{}),
  latest:last?{date:last.date,status:last.status,at:last.at,...(last.messageId?{messageId:last.messageId}:{}),
   ...(last.calendarStatus?{calendarStatus:last.calendarStatus}:{}),...(Number.isFinite(last.calendarCheckedAt)?{calendarCheckedAt:last.calendarCheckedAt}:{}),
   ...(last.commitmentStatus?{commitmentStatus:last.commitmentStatus}:{}),...(Number.isFinite(last.commitmentCheckedAt)?{commitmentCheckedAt:last.commitmentCheckedAt}:{})}:null};
}
export async function dailyAgendaAction(g:StudentGrant,input:Data):Promise<AgendaReview|AgendaView>{
 await allowed(g);
 if(input?.operation==='review'){
  exact(input,['operation','version','day','time','timeZone','includeCalendar','includeCommitments']);
  if(!['today','tomorrow'].includes(input.day)||!validClockTime(input.time)||!validTimeZone(input.timeZone)||!/^(?:UTC|GMT|[A-Za-z][A-Za-z0-9_.+-]*(?:\/[A-Za-z0-9_.+-]+)+)$/.test(input.timeZone))throw new HttpError(400,'Choose Today or Tomorrow, a local time and a time zone.');
  if(input.includeCalendar!==undefined&&typeof input.includeCalendar!=='boolean')throw new HttpError(400,'Choose whether to include a Google Calendar count.');
  if(input.includeCommitments!==undefined&&typeof input.includeCommitments!=='boolean')throw new HttpError(400,'Choose whether to include a count of open commitments.');
  const {current,raw}=await agendaState(g);if(input.version!==(current?.version??null))throw stale();
  const binding=await studentDeliveryBinding(g);if(!binding)throw new HttpError(409,'Link your private Telegram before reviewing a daily agenda.');
  const calendar=input.includeCalendar&&studentGoogleEnabled(g.actor)?await studentGoogleStatus(g).catch(()=>null):null;
  if(input.includeCalendar&&calendar?.phase!=='connected')throw new HttpError(409,'Connect your private Google Calendar before including its event count.');
  const calendarGuard=calendar?.phase==='connected'?await studentReadBinding(g,calendar.version).catch(()=>null):null;
  if(input.includeCalendar&&!calendarGuard)throw stale();
  const settings={day:input.day as AgendaConfig['day'],time:input.time as string,timeZone:input.timeZone as string};
  const config:AgendaConfig={...settings,...(calendar?.phase==='connected'?{calendarVersion:calendar.version}:{}),...(input.includeCommitments?{includeCommitments:true as const}:{})};
  const policy=await studentNotificationPolicy(g,config.timeZone),now=Date.now(),dueAt=nextAgenda(config,now,current?.highDate);
  const nextAt=studentQuietUntil(dueAt,policy)??dueAt,date=localDateTime(dueAt,config.timeZone).date;
  if(localDateTime(nextAt,config.timeZone).date!==date)throw new HttpError(400,'Choose a time whose quiet hours end on the same local date.');
  const counts=await agendaCounts(g,binding,config,date,now);
  const p:Proposal={...config,generation:g.generation,previous:current?.version??null,binding:binding.version,policy:policy.version,dueAt,revision:crypto.randomUUID(),expires:now+600000};
  const token=await seal(JSON.stringify(p),context(g,'review')),guard=studentDeliveryGuard(g,binding);
  const saved=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT data FROM records WHERE owner=? AND id=? AND kind=?) IS ?'+guard.sql+policy.guard.sql+counts.guard.sql+(calendarGuard?.sql??'')+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
   .bind(reviewKey(g),p.revision,now,g.scope,agendaId(g.scope),agendaKind,raw,...guard.bindings,...policy.guard.bindings,...counts.guard.bindings,...(calendarGuard?.bindings??[])).run();
  if(!saved.meta.changes)throw stale();
  return {...settings,version:p.revision,token,nextAt,expires:p.expires,chatSuffix:binding.chatId.slice(-4),sample:counts.text,
   ...(calendar?.phase==='connected'?{includeCalendar:true as const,calendarAccount:calendar.account}:{}),...(config.includeCommitments?{includeCommitments:true as const}:{})};
 }
 if(input?.operation==='stop'){
  exact(input,['operation','version']);if(typeof input.version!=='string')throw stale();
  for(let n=0;n<3;n++){
   const {current,raw}=await agendaState(g);if(!current)throw stale();
   if(current.stoppedFrom===input.version&&!current.telegram?.enabled)return dailyAgendaView(g);
   if(current.version!==input.version)throw stale();
   const next={...current,version:crypto.randomUUID(),stoppedFrom:input.version,accepted:null,payload:null,telegram:{enabled:false}};
   if(await writeAgenda(g,raw,next,studentMutationGuard(g),Date.now()))return dailyAgendaView(g);
  }
  throw stale();
 }
 if(input?.operation!=='confirm')throw new HttpError(400,'Choose a daily agenda action.');
 exact(input,['operation','token']);let p:Proposal;
 try{if(typeof input.token!=='string'||input.token.length>7000)throw stale();p=JSON.parse(await unseal(input.token,context(g,'review')));}catch{throw stale();}
 for(let n=0;n<3;n++){
  const {current,raw}=await agendaState(g);if(p.generation!==g.generation)throw stale();
  if(current?.accepted===p.revision)return dailyAgendaView(g);
  if((current?.version??null)!==p.previous||await keyGet(reviewKey(g))!==p.revision)throw stale();
  const binding=await studentDeliveryBinding(g);if(binding?.version!==p.binding||!binding)throw stale();
  const policy=await studentNotificationPolicy(g,p.timeZone);if(policy.version!==p.policy)throw stale();
  const calendarGuard=p.calendarVersion&&studentGoogleEnabled(g.actor)?await studentReadBinding(g,p.calendarVersion).catch(()=>null):null;
  if(p.calendarVersion&&!calendarGuard)throw stale();
  const config:AgendaConfig={day:p.day,time:p.time,timeZone:p.timeZone,...(p.calendarVersion?{calendarVersion:p.calendarVersion}:{}),...(p.includeCommitments===true?{includeCommitments:true as const}:{})};
  const payload=await seal(JSON.stringify(config),context(g,'schedule')),now=Date.now();
  if(p.expires<=now||p.dueAt<=now||nextAgenda(config,now,current?.highDate)!==p.dueAt)throw stale();
  const guard=studentDeliveryGuard(g,binding),readyAt=studentQuietUntil(p.dueAt,policy)??p.dueAt;
  const next={generation:g.generation,version:p.revision,payload,accepted:p.revision,highDate:current?.highDate??null,latest:current?.latest??null,
   telegram:{enabled:true,bindingVersion:binding.version,dueAt:p.dueAt,readyAt,quietDueAt:readyAt===p.dueAt?null:p.dueAt,checkedPolicyVersion:policy.version}};
  if(await writeAgenda(g,raw,next,{sql:guard.sql+policy.guard.sql+(calendarGuard?.sql??'')+' AND (SELECT value FROM keys WHERE key=?)=?',bindings:[...guard.bindings,...policy.guard.bindings,...(calendarGuard?.bindings??[]),reviewKey(g),p.revision]},now))return dailyAgendaView(g);
 }
 throw stale();
}
