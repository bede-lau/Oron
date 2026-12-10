import {JOB_LIMITS,type GoalRunCredentialEvidence} from './jobs';
import {addLocalDays,localDateTime,zonedTimeToUtc} from './schedule-time';
import {db,type Data} from './store';
import {agendaConfig,agendaCounts,agendaId,agendaKind,agendaState,nextAgenda,writeAgenda} from './student-daily-agenda';
import {studentNotificationPolicy,studentQuietUntil} from './student-notification-preferences';
import {studentGoogleDayCount,studentReadBinding} from './student-google-calendar';
import {sendStudentCheckin,studentDeliveryGuard,type StudentDeliveryBinding} from './student-telegram';
import {studentGoogleEnabled,studentTelegramGrantEnabled,type StudentGrant} from './student-workspace';

type Outcome={status:'sent'|'failed'|'uncertain'|'deferred'|'missed'|'empty'|null;attempted:boolean};
const none:Outcome={status:null,attempted:false};
type CalendarCount={status:'checked'|'partial'|'unavailable';text:string;notable:boolean;checkedAt?:number;guard?:Awaited<ReturnType<typeof studentReadBinding>>};
const noCalendar:CalendarCount={status:'unavailable',text:'Google Calendar unavailable',notable:true};
async function calendarCount(g:StudentGrant,version:string,day:'today'|'tomorrow',zone:string,date:string,takeCalendarRead:()=>boolean):Promise<CalendarCount|null>{
 if(!studentGoogleEnabled(g.actor))return noCalendar;
 try{
  const guard=await studentReadBinding(g,version);
  if(!takeCalendarRead())return null;
  const target=day==='today'?date:addLocalDays(date,1);
  const {count,partial,checkedAt}=await studentGoogleDayCount(g,version,day,zone,target,AbortSignal.timeout(3_000));
  const caption=count+' Google Calendar '+(count===1?'event':'events');
  return {status:partial?'partial':'checked',text:partial?(count?'At least '+caption:'Google Calendar count incomplete'):caption,notable:partial||count>0,checkedAt,guard};
 }catch{return noCalendar;}
}
export async function deliverDailyAgenda(g:StudentGrant,binding:StudentDeliveryBinding,now:number,credential:GoalRunCredentialEvidence,takeCalendarRead:()=>boolean):Promise<Outcome>{
 const {raw,current:row}=await agendaState(g),channel=studentDeliveryGuard(g,binding);
 if(!row?.telegram?.enabled||row.telegram.bindingVersion!==binding.version||row.telegram.dueAt>now)return none;
 const schedule=row.telegram;
 let config,policy;
 try{config=await agendaConfig(g,row);policy=await studentNotificationPolicy(g,config.timeZone);}
 catch{await writeAgenda(g,raw,{...row,telegram:{...schedule,readyAt:now+60000,quietDueAt:null}},channel,now);return {status:'failed',attempted:false};}
 if(schedule.readyAt>now&&!(schedule.quietDueAt===schedule.dueAt&&schedule.checkedPolicyVersion!==policy.version))return none;
 const gate={sql:channel.sql+policy.guard.sql,bindings:[...channel.bindings,...policy.guard.bindings]};
 const date=localDateTime(schedule.dueAt,config.timeZone).date,today=localDateTime(now,config.timeZone).date;
 const quiet=studentQuietUntil(now,policy),wasQuiet=schedule.quietDueAt===schedule.dueAt;
 const reassess=wasQuiet&&schedule.checkedPolicyVersion!==policy.version&&policy.updatedAt!==null?Math.min(now,policy.updatedAt):schedule.dueAt;
 const eligible=studentQuietUntil(reassess,policy)??reassess;
 const grace=Math.max(eligible,schedule.attempts?schedule.readyAt:0)+JOB_LIMITS.missedGraceMs;
 const expired=date!==today||!!(quiet&&localDateTime(quiet,config.timeZone).date!==date)||now>grace&&quiet===null;
 if(!expired&&quiet!==null){
  const held=await writeAgenda(g,raw,{...row,telegram:{...schedule,readyAt:quiet,quietDueAt:schedule.dueAt,checkedPolicyVersion:policy.version}},gate,now);
  return {status:held?'deferred':null,attempted:false};
 }
 // Coalesce missed dates to today's own nominal slot, which is evaluated separately.
 const next=date<today?nextAgenda(config,zonedTimeToUtc(today,'00:00',config.timeZone)-1,row.highDate):nextAgenda(config,now,date);
 const nextSchedule={enabled:true,bindingVersion:binding.version,dueAt:next,readyAt:next};
 const attemptId=crypto.randomUUID();
 const latest={date,at:now,attemptId,status:'uncertain',scheduledFor:schedule.dueAt,sourcePath:'/api/scheduler/tick',schedulerCredential:credential};
 const advanced={...row,telegram:nextSchedule,highDate:row.highDate&&row.highDate>date?row.highDate:date,latest};
 if(expired||row.highDate>=date&&!schedule.attempts){
  const status=schedule.readFailed?'failed':'missed';
  const saved=await writeAgenda(g,raw,{...advanced,latest:{...latest,status}},gate,now);
  return {status:saved?status:null,attempted:false};
 }
 let counts;
 try{counts=await agendaCounts(g,binding,config,date,now);}
 catch{
  const saved=await writeAgenda(g,raw,{...row,latest:{...latest,status:'failed'},telegram:{...schedule,readFailed:true,readyAt:now+60000,quietDueAt:null}},gate,now);
  return {status:saved?'failed':null,attempted:false};
 }
 const calendar=config.calendarVersion?await calendarCount(g,config.calendarVersion,config.day,config.timeZone,date,takeCalendarRead):null;
 if(config.calendarVersion&&!calendar)return none;
 const calendarDetails=calendar?{calendarStatus:calendar.status,...(calendar.checkedAt!==undefined?{calendarCheckedAt:calendar.checkedAt}:{})}:{};
 const commitments=counts.commitmentCount;
 const commitmentDetails=commitments?{commitmentStatus:commitments.status,...(commitments.checkedAt!==undefined?{commitmentCheckedAt:commitments.checkedAt}:{})}:{};
 const receipt={...latest,...calendarDetails,...commitmentDetails};
 const witness={sql:gate.sql+counts.guard.sql+(calendar?.guard?.sql??''),bindings:[...gate.bindings,...counts.guard.bindings,...(calendar?.guard?.bindings??[])]};
 if(!counts.count&&!calendar?.notable&&commitments?.status!=='unavailable'){
  const saved=await writeAgenda(g,raw,{...advanced,latest:{...receipt,status:'empty'}},witness,now);
  return {status:saved?'empty':null,attempted:false};
 }
 if(!await writeAgenda(g,raw,{...advanced,latest:receipt},witness,now))return none;
 const where=" WHERE owner=? AND id=? AND kind=? AND json_extract(data,'$.generation') IS ? AND json_extract(data,'$.latest.attemptId')=?";
 const pins=[g.scope,agendaId(g.scope),agendaKind,g.generation,attemptId];
 const active=" AND json_extract(data,'$.version')=? AND json_extract(data,'$.telegram.enabled')=1";
 let handedOff=false;
 const settle=async(status:string,messageId?:number)=>{
  const settled={...(handedOff?receipt:latest),status,...(messageId?{messageId}:{})};
  await db().prepare("UPDATE records SET data=json_set(data,'$.latest',json(?))"+where).bind(JSON.stringify(settled),...pins).run();
 };
 try{
  const text=counts.text+(calendar?' · '+calendar.text:'');
  const sent=await sendStudentCheckin(g,binding,text,async()=>{
   if(calendar?.guard&&(!studentGoogleEnabled(g.actor)||!await studentReadBinding(g,config.calendarVersion!).catch(()=>null)))return false;
   const ok=await db().prepare('SELECT 1 AS ok FROM records'+where+active+witness.sql).bind(...pins,row.version,...witness.bindings).first();
   const fresh=Date.now();
   if(!ok||!studentTelegramGrantEnabled(g)||localDateTime(fresh,config.timeZone).date!==date||fresh>grace||studentQuietUntil(fresh,policy)!==null)return false;
   handedOff=true;return true;
  },true);
  await settle('sent',sent.messageId);
  return {status:'sent',attempted:true};
 }catch(error){
  if(!error||typeof error!=='object'||!('uncertain' in error)||error.uncertain!==false)return {status:'uncertain',attempted:true};
  await settle('failed');
  // A final eligibility change made no provider request. Rebuild from current inputs.
  // For a definitive provider refusal, allow exactly one retry in this local date.
  const fresh=Date.now(),retry=handedOff?fresh+600000:fresh;
  if((!handedOff||!schedule.providerRetried)&&localDateTime(retry,config.timeZone).date===date&&retry<=grace){
   const reopened:Data={...schedule,readyAt:retry,quietDueAt:null,attempts:1,providerRetried:handedOff||!!schedule.providerRetried};
   await db().prepare("UPDATE records SET data=json_set(data,'$.telegram',json(?))"+where+active+channel.sql)
    .bind(JSON.stringify(reopened),...pins,row.version,...channel.bindings).run();
  }
  return {status:'failed',attempted:handedOff};
 }
}
