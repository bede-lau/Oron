import {db,get,type Data} from './store';
import {HttpError} from './auth';
import {JOB_LIMITS,nextOccurrence,type GoalRunSourcePath,type GoalRunCredentialEvidence} from './jobs';
import {deliverySchedule,isQuietTime,quietHoursEnd} from './schedule-time';
import {studentDeliveryActors,studentDeliveryBinding,studentDeliveryGuard,sendStudentCheckin,type StudentDeliveryBinding} from './student-telegram';
import {studentWorkspace,studentWorkspaceScope,type StudentGrant} from './student-workspace';
import {changeStudyGoal,studyGoalView,type StudentNotification} from './student-study-goals';

const KIND='student-study-goal';
const QUIET=deliverySchedule({}).quietHours;
export const STUDENT_DELIVERY_LIMITS={perTick:4,candidates:12,retryMs:10*60_000} as const;
const sameGoal=" WHERE id=? AND owner=? AND kind='student-study-goal' AND json_extract(data,'$.version')=? AND json_extract(data,'$.telegram.enabled')=1 AND json_extract(data,'$.telegram.dueAt')=? AND json_extract(data,'$.telegram.readyAt')=?";

export async function tickStudentStudyGoals(owner:string,now:number,sourcePath:GoalRunSourcePath,schedulerCredential?:GoalRunCredentialEvidence){
 const report={sent:0,failed:0,uncertain:0,deferred:0,missed:0};
 const scopes=new Map(await Promise.all(studentDeliveryActors().filter(actor=>actor!==owner).map(async actor=>[await studentWorkspaceScope(owner,actor),actor] as const)));
 if(!scopes.size)return report;
 const candidates=(await db().prepare(`SELECT id,owner FROM records WHERE kind=? AND json_valid(data)=1 AND owner IN (${[...scopes].map(()=>'?').join(',')})
  AND json_extract(data,'$.telegram.enabled')=1 AND json_type(data,'$.telegram.readyAt') IN ('integer','real')
  AND json_extract(data,'$.telegram.readyAt')<=? ORDER BY json_extract(data,'$.telegram.readyAt'),id LIMIT ?`)
  .bind(KIND,...scopes.keys(),now,STUDENT_DELIVERY_LIMITS.candidates).all<{id:string;owner:string}>()).results;
 let sends=0;
 for(const candidate of candidates){
  if(sends>=STUDENT_DELIVERY_LIMITS.perTick)break;
  const row=await get(candidate.owner,KIND,candidate.id);
  const schedule=row?.telegram as StudentNotification|undefined;
  if(!row||!schedule?.enabled||!schedule.dueAt||!schedule.readyAt||schedule.readyAt>now)continue;
  const access=await studentWorkspace(scopes.get(candidate.owner)!);
  const binding=access.mode==='student'&&access.grant.scope===candidate.owner?await studentDeliveryBinding(access.grant):null;
  const pins=[row.id,candidate.owner,row.version,schedule.dueAt,schedule.readyAt];
  if(access.mode!=='student'||!binding||binding.version!==schedule.bindingVersion){
   await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.enabled',json('false'),'$.telegram.dueAt',NULL,'$.telegram.readyAt',NULL)"+sameGoal).bind(...pins).run();
   continue;
  }
  const grant=access.grant;
  let goal;
  try{goal=await studyGoalView(grant,row,now);}catch{
   // Defer an unreadable goal without withdrawing consent or blocking peers.
   await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.readyAt',?)"+sameGoal).bind(now+60*60_000,...pins).run();
   report.failed++;continue;
  }
  if(goal.status!=='active')continue;
  const guard=studentDeliveryGuard(grant,binding);
  if(isQuietTime(now,goal.timeZone,QUIET)){
   await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.readyAt',?)"+sameGoal+guard.sql)
    .bind(quietHoursEnd(now,goal.timeZone,QUIET),...pins,...guard.bindings).run();
   report.deferred++;continue;
  }
  const firstEligible=isQuietTime(schedule.dueAt,goal.timeZone,QUIET)?quietHoursEnd(schedule.dueAt,goal.timeZone,QUIET):schedule.dueAt;
  const graceStart=schedule.attempts>0?Math.max(firstEligible,schedule.readyAt):firstEligible;
  const missed=now-graceStart>JOB_LIMITS.missedGraceMs;
  const next=nextOccurrence(goal.schedule,goal.timeZone,now);
  const attemptId=crypto.randomUUID();
  const latest={attemptId,bindingVersion:binding.version,goalVersion:row.version,...(schedulerCredential&&sourcePath==='/api/scheduler/tick'?{schedulerCredential}:{}),scheduledFor:schedule.dueAt,at:now,status:missed?'missed':'uncertain',sourcePath};
  // Move past this occurrence before external I/O. A crash can leave uncertainty,
  // but a restarted or overlapping worker cannot resend the claimed occurrence.
  const claimed=await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.latest',json(?),'$.telegram.dueAt',?,'$.telegram.readyAt',?,'$.telegram.attempts',0)"+sameGoal+guard.sql)
   .bind(JSON.stringify(latest),next,next,...pins,...guard.bindings).run();
  if(!claimed.meta.changes)continue;
  if(missed){report.missed++;continue;}
  const current=" WHERE id=? AND owner=? AND kind='student-study-goal' AND json_extract(data,'$.telegram.latest.attemptId')=?";
  const receiptPins=[row.id,grant.scope,attemptId];
  const beforeSend=async()=>!!await db().prepare("SELECT 1 AS ok FROM records"+current+" AND json_extract(data,'$.version')=? AND json_extract(data,'$.telegram.enabled')=1"+guard.sql)
   .bind(...receiptPins,row.version,...guard.bindings).first();
  sends++;
  let messageId:number;
  try{
   const sent=await sendStudentCheckin(grant,binding,'Study check-in: '+goal.title+'\n'+goal.nextStep+'\nReply to this message with “check in”, “pause”, or “stop”.',beforeSend);
   messageId=sent.messageId;
  }catch(error){
   if(!(error && typeof error==='object' && 'uncertain' in error && error.uncertain===false)){report.uncertain++;continue;}
   await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.latest.status','failed')"+current).bind(...receiptPins).run();
   // The provider explicitly rejected this request. Retry once, only if the same
   // student's current settings, goal revision and channel consent still match.
   if(schedule.attempts===0){
    await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.dueAt',?,'$.telegram.readyAt',?,'$.telegram.attempts',1)"+current+" AND json_extract(data,'$.version')=? AND json_extract(data,'$.telegram.enabled')=1"+guard.sql)
     .bind(schedule.dueAt,now+STUDENT_DELIVERY_LIMITS.retryMs,...receiptPins,row.version,...guard.bindings).run();
   }
   report.failed++;continue;
  }
  // A storage failure after Telegram acceptance keeps the prewritten uncertainty.
  const finished=await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.latest.status','sent','$.telegram.latest.messageId',?)"+current)
   .bind(messageId,...receiptPins).run();
  if(finished.meta.changes)report.sent++;else report.uncertain++;
 }
 return report;
}


const replyChoices=new Map([
 ['pause','pauseTelegram'],['pause check-ins','pauseTelegram'],['stop','stop'],['stop goal','stop'],
 ['check','check'],['check in','check'],['checked in','check'],['done','check'],
]);
const controlAnswers:Record<string,string>={
 pauseTelegram:'Telegram check-ins for this goal are paused. You can resume them in your workspace.',
 stop:'This study goal is stopped.',check:'Your check-in was recorded.',
};
const oldReply='This reply does not match a current check-in. Open your workspace to choose a goal.';

export async function studentGoalDeliveryReply(grant:StudentGrant,binding:StudentDeliveryBinding,updateId:number,message:Data):Promise<string|null>{
 const op=typeof message.text==='string'?replyChoices.get(message.text.toLowerCase().trim().replace(/[.!]$/,'')):null;
 const parent=message.reply_to_message;
 if(!op||!parent)return null;
 if(!Number.isSafeInteger(updateId)||message.chat?.type!=='private'||String(message.chat.id)!==binding.chatId||
  message.from?.is_bot!==false||String(message.from.id)!==binding.userId||parent.chat?.type!=='private'||
  String(parent.chat.id)!==binding.chatId||parent.from?.is_bot!==true||String(parent.from.id)!==binding.botId||
  !Number.isSafeInteger(parent.message_id)||parent.message_id<=0)return oldReply;
 const channel=studentDeliveryGuard(grant,binding);
 const receiptWhere=" AND json_extract(data,'$.telegram.latest.status')='sent' AND json_extract(data,'$.telegram.latest.bindingVersion')=? AND json_extract(data,'$.telegram.latest.messageId')=?";
 const pins=[binding.version,parent.message_id];
 const matches=(await db().prepare("SELECT id FROM records WHERE owner=? AND kind=?"+receiptWhere+channel.sql+" LIMIT 2")
  .bind(grant.scope,KIND,...pins,...channel.bindings).all<{id:string}>()).results;
 if(matches.length!==1)return oldReply;
 const goal=await get(grant.scope,KIND,matches[0].id), latest=(goal?.telegram as StudentNotification|undefined)?.latest;
 if(!goal||!latest)return oldReply;
 if(latest.replyUpdateId===updateId&&latest.replyOperation===op)return controlAnswers[op];
 if(latest.goalVersion!==goal.version)return oldReply;
 try{
  await changeStudyGoal(grant,{operation:op,id:goal.id,version:goal.version},Date.now(),{
   sql:receiptWhere+" AND json_extract(data,'$.telegram.latest.attemptId')=?"+channel.sql,bindings:[...pins,latest.attemptId,...channel.bindings],updateId,
  });
 }catch(error){
  if(error instanceof HttpError && [404,409].includes(error.status))return oldReply;
  throw error;
 }
 return controlAnswers[op];
}
