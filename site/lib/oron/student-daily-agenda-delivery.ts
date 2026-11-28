import {JOB_LIMITS,type GoalRunCredentialEvidence} from './jobs';
import {localDateTime,zonedTimeToUtc} from './schedule-time';
import {db,type Data} from './store';
import {agendaConfig,agendaCounts,agendaId,agendaKind,agendaState,nextAgenda,writeAgenda} from './student-daily-agenda';
import {studentNotificationPolicy,studentQuietUntil} from './student-notification-preferences';
import {sendStudentCheckin,studentDeliveryGuard,type StudentDeliveryBinding} from './student-telegram';
import {studentTelegramEnabled,type StudentGrant} from './student-workspace';

type Outcome={status:'sent'|'failed'|'uncertain'|'deferred'|'missed'|'empty'|null;attempted:boolean};
const none:Outcome={status:null,attempted:false};
export async function deliverDailyAgenda(g:StudentGrant,binding:StudentDeliveryBinding,now:number,credential:GoalRunCredentialEvidence):Promise<Outcome>{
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
 const witness={sql:gate.sql+counts.guard.sql,bindings:[...gate.bindings,...counts.guard.bindings]};
 if(!counts.count){
  const saved=await writeAgenda(g,raw,{...advanced,latest:{...latest,status:'empty'}},witness,now);
  return {status:saved?'empty':null,attempted:false};
 }
 if(!await writeAgenda(g,raw,advanced,witness,now))return none;
 const where=" WHERE owner=? AND id=? AND kind=? AND json_extract(data,'$.generation') IS ? AND json_extract(data,'$.latest.attemptId')=?";
 const pins=[g.scope,agendaId(g.scope),agendaKind,g.generation,attemptId];
 const active=" AND json_extract(data,'$.version')=? AND json_extract(data,'$.telegram.enabled')=1";
 const settle=async(status:string,messageId?:number)=>{
  const receipt={...latest,status,...(messageId?{messageId}:{})};
  await db().prepare("UPDATE records SET data=json_set(data,'$.latest',json(?))"+where).bind(JSON.stringify(receipt),...pins).run();
 };
 let handedOff=false;
 try{
  const sent=await sendStudentCheckin(g,binding,counts.text,async()=>{
   const ok=await db().prepare('SELECT 1 AS ok FROM records'+where+active+witness.sql).bind(...pins,row.version,...witness.bindings).first();
   const fresh=Date.now();
   if(!ok||!studentTelegramEnabled(g.actor)||localDateTime(fresh,config.timeZone).date!==date||fresh>grace||studentQuietUntil(fresh,policy)!==null)return false;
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
