import {db,get,type Data} from './store';
import {HttpError} from './auth';
import {classifyCheckinReply,SAFETY_REPLY,smallGoalStep} from './accountability';
import {JOB_LIMITS,type GoalRunSourcePath,type GoalRunCredentialEvidence} from './jobs';
import {studentNotificationPolicy,studentQuietUntil} from './student-notification-preferences';
import {studentDeliveryBinding,studentDeliveryGuard,sendStudentCheckin,type StudentDeliveryBinding} from './student-telegram';
import {billMessage,billTimes} from './student-bill-reminders';
import {agendaKind} from './student-daily-agenda';
import {deliverDailyAgenda} from './student-daily-agenda-delivery';
import {studentBillKind} from './spending-ledger';
import {studentLedgerGrantEnabled,studentMessagingActors,studentStudyGrantEnabled,studentWorkspace,studentWorkspaceScope,type StudentGrant} from './student-workspace';
import {changeStudyGoal,studyGoalView,type StudentNotification,type StudentStudyGoal} from './student-study-goals';
import {nextStudentGoalOccurrence,previousStudentGoalOccurrence,workoutSessionAt} from './student-workout-routine';
import {handleStudentNextStepReply,studentNextStepReplyIntent} from './student-goal-next-step';

const KIND='student-study-goal';
export const STUDENT_DELIVERY_LIMITS={perTick:4,candidates:12,retryMs:10*60_000} as const;
const sameGoal=" WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.version')=? AND json_extract(data,'$.telegram.enabled')=1 AND json_extract(data,'$.telegram.dueAt')=? AND json_extract(data,'$.telegram.readyAt')=?";

export async function tickStudentStudyGoals(owner:string,now:number,sourcePath:GoalRunSourcePath,schedulerCredential?:GoalRunCredentialEvidence){
 const report={sent:0,failed:0,uncertain:0,deferred:0,missed:0};
 const scopes=new Map(await Promise.all((await studentMessagingActors(owner)).map(async actor=>[await studentWorkspaceScope(owner,actor),actor] as const)));
 if(!scopes.size)return report;
 const candidates=(await db().prepare(`SELECT id,owner,kind FROM records WHERE (kind IN (?,?) OR kind=?) AND json_valid(data)=1 AND owner IN (SELECT value FROM json_each(?))
  AND json_extract(data,'$.telegram.enabled')=1 AND json_type(data,'$.telegram.readyAt') IN ('integer','real')
  AND (json_extract(data,'$.telegram.readyAt')<=? OR (
   json_extract(data,'$.telegram.quietDueAt')=json_extract(data,'$.telegram.dueAt')
   AND json_extract(data,'$.telegram.dueAt')<=?
   AND (SELECT json_extract(value,'$.version') FROM keys WHERE key='student-delivery-preferences:'||records.owner) IS NOT json_extract(data,'$.telegram.checkedPolicyVersion')))
  ORDER BY json_extract(data,'$.telegram.readyAt'),id LIMIT ?`)
  .bind(KIND,studentBillKind,schedulerCredential&&sourcePath==='/api/scheduler/tick'?agendaKind:'',JSON.stringify([...scopes.keys()]),now,now,STUDENT_DELIVERY_LIMITS.candidates).all<{id:string;owner:string;kind:string}>()).results;
 let sends=0,calendarReadReserved=false;
 function takeCalendarRead(){
  // Keep one slow Calendar request chain from multiplying scheduler wake latency.
  if(calendarReadReserved)return false;
  calendarReadReserved=true;return true;
 }
 for(const candidate of candidates){
  if(sends>=STUDENT_DELIVERY_LIMITS.perTick)break;
  const bill=candidate.kind===studentBillKind;
  const row=await get(candidate.owner,candidate.kind,candidate.id);
  const schedule=row?.telegram as StudentNotification|undefined;
  if(!row||!schedule?.enabled||!schedule.dueAt||!schedule.readyAt||schedule.dueAt>now)continue;
  const access=await studentWorkspace(scopes.get(candidate.owner)!);
  const binding=access.mode==='student'&&access.grant.scope===candidate.owner?await studentDeliveryBinding(access.grant):null;
  const pins=[row.id,candidate.owner,candidate.kind,row.version,schedule.dueAt,schedule.readyAt];
  if(access.mode!=='student'||!binding||binding.version!==schedule.bindingVersion||(candidate.kind===KIND&&!studentStudyGrantEnabled(access.grant))||(bill&&!studentLedgerGrantEnabled(access.grant)||(bill||candidate.kind===agendaKind)&&row.generation!==access.grant.generation)){
   await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.enabled',json('false'),'$.telegram.dueAt',NULL,'$.telegram.readyAt',NULL)"+sameGoal).bind(...pins).run();
   continue;
  }
  const grant=access.grant;
  if(candidate.kind===agendaKind&&schedulerCredential){
   const result=await deliverDailyAgenda(grant,binding,now,schedulerCredential,takeCalendarRead);
   if(result.attempted)sends++;
   if(result.status&&result.status!=='empty')report[result.status]++;
   continue;
  }
  let goal;
  try{
   if(bill){
    const times=await billTimes(grant,row);
    goal={title:billMessage,nextStep:'',tone:'gentle',timeZone:times.timeZone,status:row.status,nextDueAt:times.remindAt,
     schedule:{type:'once' as const,date:times.remindDate,time:times.remindTime},deferredFrom:undefined,deferOccurrence:undefined,stepOccurrence:undefined};
   }else goal=await studyGoalView(grant,row,now);
  }catch{
   // Defer an unreadable goal without withdrawing consent or blocking peers.
   await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.readyAt',?)"+sameGoal).bind(now+60*60_000,...pins).run();
   report.failed++;continue;
  }
  if(goal.status!=='active')continue;
  const channelGuard=studentDeliveryGuard(grant,binding);
  let policy;
  try{policy=await studentNotificationPolicy(grant,goal.timeZone);}catch{
   await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.readyAt',?,'$.telegram.quietDueAt',NULL)"+sameGoal+channelGuard.sql)
    .bind(now+60_000,...pins,...channelGuard.bindings).run();
   report.failed++;continue;
  }
  const guard={sql:channelGuard.sql+policy.guard.sql,bindings:[...channelGuard.bindings,...policy.guard.bindings]};
  if(goal.deferredFrom!==undefined&&goal.nextDueAt===schedule.dueAt){
   const regular=nextStudentGoalOccurrence(goal.schedule,goal.timeZone,goal.deferredFrom);
   if(regular!==null&&regular<=now){
    // A long quiet window or outage can carry the exception into the next regular slot.
    await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.dueAt',?,'$.telegram.readyAt',?,'$.telegram.quietDueAt',NULL,'$.telegram.attempts',0)"+sameGoal+guard.sql)
     .bind(regular,regular,...pins,...guard.bindings).run();
    continue;
   }
  }
  const alreadyHeld=schedule.quietDueAt===schedule.dueAt;
  const changedAfterHold=alreadyHeld&&schedule.checkedPolicyVersion!==policy.version;
  // Moving a quiet window does not turn an hours-late unobserved check-in into a fresh one.
  const reassessAt=changedAfterHold&&policy.updatedAt!==null?Math.min(now,policy.updatedAt):schedule.dueAt;
  const eligibleFrom=studentQuietUntil(reassessAt,policy)??reassessAt;
  const quietUntil=studentQuietUntil(now,policy);
  if(quietUntil!==null){
   await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.readyAt',?,'$.telegram.quietDueAt',?,'$.telegram.checkedPolicyVersion',?)"+sameGoal+guard.sql)
    .bind(quietUntil,schedule.dueAt,policy.version,...pins,...guard.bindings).run();
   report.deferred++;continue;
  }
  const graceStart=schedule.attempts>0?Math.max(eligibleFrom,Math.min(now,schedule.readyAt)):eligibleFrom;
  const workout=workoutSessionAt(goal.schedule,goal.timeZone,
   goal.nextDueAt===schedule.dueAt?(goal.deferredFrom??schedule.dueAt):schedule.dueAt);
  const isRoutine=goal.schedule.type==='routine';
  const nextSlot=isRoutine?nextStudentGoalOccurrence(goal.schedule,goal.timeZone,schedule.dueAt):null;
  const superseded=nextSlot!==null&&nextSlot<=now;
  const missed=now-graceStart>JOB_LIMITS.missedGraceMs||superseded||(isRoutine&&!workout);
  // A long quiet hold can overlap another slot. Leave the newest due slot for
  // the next wake to assess on its own, including its own quiet-hours grace.
  const latestDue=superseded?previousStudentGoalOccurrence(goal.schedule,goal.timeZone,now):null;
  const next=latestDue??nextStudentGoalOccurrence(goal.schedule,goal.timeZone,now);
  const attemptId=crypto.randomUUID();
  const latest={attemptId,bindingVersion:binding.version,goalVersion:row.version,...(schedulerCredential&&sourcePath==='/api/scheduler/tick'?{schedulerCredential}:{}),scheduledFor:schedule.dueAt,at:now,status:missed?'missed':'uncertain',sourcePath};
  // Move past this occurrence before external I/O. A crash can leave uncertainty,
  // but a restarted or overlapping worker cannot resend the claimed occurrence.
  const claimed=await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.latest',json(?),'$.telegram.dueAt',?,'$.telegram.readyAt',?,'$.telegram.attempts',0,'$.telegram.quietDueAt',NULL)"+sameGoal+guard.sql)
   .bind(JSON.stringify(latest),next,next,...pins,...guard.bindings).run();
  if(!claimed.meta.changes)continue;
  if(missed){report.missed++;continue;}
  const current=" WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.telegram.latest.attemptId')=?";
  const receiptPins=[row.id,grant.scope,candidate.kind,attemptId];
  const sendFence=" AND json_extract(data,'$.version')=? AND json_extract(data,'$.telegram.enabled')=1";
  let preferenceChanged=false,handedOff=false;
  // Only the provider outcome may settle an old claim after its source changed.
  // This statement cannot change scheduling, consent, or any newer attempt.
  const billSettlement=(status:string,messageId?:number)=>{
   const receipt=JSON.stringify({attemptId,status,...(messageId?{messageId}:{})});
   return db().prepare("UPDATE records SET data=json_set(data,'$.billSettlement',json(?),'$.previousReceipt',CASE WHEN json_extract(data,'$.previousReceipt.attemptId')=? THEN json(?) ELSE json_extract(data,'$.previousReceipt') END) WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.generation') IS ?")
    .bind(receipt,attemptId,receipt,row.id,grant.scope,studentBillKind,grant.generation);
  };
  const beforeSend=async()=>{
   const permitted=await db().prepare("SELECT 1 AS ok FROM records"+current+sendFence+guard.sql)
    .bind(...receiptPins,row.version,...guard.bindings).first();
   if((bill&&!studentLedgerGrantEnabled(grant))||(candidate.kind===KIND&&!studentStudyGrantEnabled(grant)))return false;
   if(permitted){
    if((bill||isRoutine)&&studentQuietUntil(Date.now(),policy)!==null){preferenceChanged=true;return false;}
    handedOff=true;return true;
   }
   preferenceChanged=!!await db().prepare("SELECT 1 AS ok FROM records"+current+sendFence+channelGuard.sql)
    .bind(...receiptPins,row.version,...channelGuard.bindings).first();
   return false;
  };
  sends++;
  let messageId:number;
  try{
   const text=bill?billMessage:goal.schedule.type==='once'
    ?'Reminder: '+goal.title+'\nReply “done” to record it or “dismiss” to close it.'
    :(workout?'Workout check-in: ':'Study check-in: ')+goal.title+(workout?'\nSession: '+workout:'')+'\n'+(goal.tone==='gentle'?'Try one small step when you’re ready. ':'Next step: ')+goal.nextStep+(goal.stepOccurrence===schedule.dueAt?'\nReply “step done” or “defer this step” to record how it went.':'')+'\nYou can reply “I did half”, “I missed my '+(workout?'workout':'study session')+'”, or “one small next step?”. To change this check-in, reply “check in”, '+(goal.deferOccurrence===schedule.dueAt?'“defer 30 minutes”, ':'')+'“skip”, “pause”, or “stop”.';
   const nextStepControl=!bill&&goal.schedule.type!=='once'&&goal.schedule.type!=='routine'
    ?'\nTo update your plan, reply “change my next step to” followed by your new step.':'';
   const sent=await sendStudentCheckin(grant,binding,text+nextStepControl,beforeSend);
   messageId=sent.messageId;
  }catch(error){
   if(!(error && typeof error==='object' && 'uncertain' in error && error.uncertain===false)){report.uncertain++;continue;}
   if(bill)await billSettlement(handedOff?'failed':'not sent').run();
   if(preferenceChanged){
    // The final check stopped the provider request. Reconsider the same occurrence with the new preference.
    await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.latest.status','failed','$.telegram.dueAt',?,'$.telegram.readyAt',?,'$.telegram.attempts',?)"+current+sendFence+channelGuard.sql)
     .bind(schedule.dueAt,now,schedule.attempts,...receiptPins,row.version,...channelGuard.bindings).run();
    report.deferred++;continue;
   }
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
  const finish=db().prepare("UPDATE records SET data=json_set(data,'$.telegram.latest.status','sent','$.telegram.latest.messageId',?)"+current)
   .bind(messageId,...receiptPins);
  if(bill){await db().batch([finish,billSettlement('sent',messageId)]);report.sent++;}
  else if((await finish.run()).meta.changes)report.sent++;else report.uncertain++;
 }
 return report;
}


const replyChoices=new Map([
 ['defer 30 minutes','defer'],['skip','skip'],['skip this check-in','skip'],['pause','pauseTelegram'],['pause check-ins','pauseTelegram'],['stop','stop'],['stop goal','stop'],['dismiss','dismiss'],
 ['check','check'],['check in','check'],['checked in','check'],['done','check'],
 ['step done','completeStep'],['defer this step','deferStep'],
]);
const controlAnswers:Record<string,string>={
 pauseTelegram:'Telegram check-ins for this goal are paused. You can resume them in your workspace.',
 defer:'Deferred this check-in for 30 minutes. Your regular schedule stays the same. Telegram quiet hours still apply.',
 skip:'Skipped this check-in. Your next one stays on schedule.',
 dismiss:'Your reminder was dismissed.',stop:'This study goal is stopped.',check:'Your check-in was recorded.',
 completeStep:'Study step completed. Your next check-in stays on schedule.',
 deferStep:'Study step deferred. You can come back to it at your next check-in.',
};
const workoutAnswers:Record<string,string>={
 stop:'This workout routine is stopped.',
 completeStep:'Workout session completed. Your next check-in stays on schedule.',
 deferStep:'Workout session deferred. You can come back to it at your next check-in.',
};
const oldReply='This reply does not match a current check-in. Open your workspace to choose a goal.';

type Coaching = {text:string|null;beforeSend?:()=>Promise<boolean>;disablePreview?:boolean};
const noCoaching:Coaching={text:null};
function forwarded(message:Data){
 return Boolean(message.forward_origin||message.forward_date||message.forward_from||message.forward_from_chat||message.forward_sender_name||message.is_automatic_forward||message.via_bot||message.sender_business_bot||message.external_reply);
}
function supportiveIntent(text:string){
 const intent=classifyCheckinReply(text);
 if(intent.kind==='safety')return intent;
 if(text.length>240)return null;
 if(intent.kind==='partial'||intent.kind==='missed-session'||intent.kind==='small-step'||intent.kind==='struggling'||intent.kind==='victory')return intent;
 if(intent.kind!=='unknown')return null;
 // A bounded progress sentence followed by one explicit request is still a report, never an edit.
 const pair=/^([^.!?\n]+)[.!]\s+([^.!?\n]+[?]?)$/u.exec(text.trim());
 if(!pair)return null;
 const report=classifyCheckinReply(pair[1]),request=classifyCheckinReply(pair[2]);
 return (report.kind==='partial'||report.kind==='missed-session'||report.kind==='struggling')&&request.kind==='small-step'?report:null;
}
function coachingText(goal:StudentStudyGoal,intent:NonNullable<ReturnType<typeof supportiveIntent>>){
 if(intent.kind==='safety')return SAFETY_REPLY;
 const gentle=goal.tone==='gentle';
 if(intent.kind==='victory'){
  const praise=gentle?'Nice work. Take a moment to enjoy that.':'Well done.';
  return praise+' If that was your planned step, reply “step done” to the original check-in to record it.';
 }
 const lead=intent.kind==='partial'?(gentle?'The part you did counts. ':'You made progress. '):
  intent.kind==='missed-session'?(gentle?'Plans change. You can start again when you’re ready. ':'You can restart with one small action. '):
  intent.kind==='struggling'?(gentle?'You can take this at your own pace. ':'Take a moment to reset. '):'';
 const suggestion=goal.schedule.type==='routine'?goal.nextStep:smallGoalStep(goal,'area' in intent?intent.area:null);
 return lead+(gentle?'If it helps, try one small step: ':'One next step: ')+suggestion+'.';
}
export async function studentGoalDeliveryReply(grant:StudentGrant,binding:StudentDeliveryBinding,updateId:number,message:Data):Promise<string|Coaching|null>{
 if(typeof message.text!=='string')return null;
 const op=replyChoices.get(message.text.toLowerCase().trim().replace(/[.!]$/,''));
 const revision=studentNextStepReplyIntent(message.text);
 const parent=message.reply_to_message;
 if(!parent)return revision&&revision.kind!=='propose'?'Use Telegram’s Reply action on your current study check-in to confirm or cancel its next step.':null;
 const support=!op&&!revision?supportiveIntent(message.text):null;
 if(!op&&!support&&!revision)return null;
 const stale=support?noCoaching:oldReply;
 if(!studentStudyGrantEnabled(grant)||forwarded(message)||forwarded(parent))return stale;
 if(!Number.isSafeInteger(updateId)||message.chat?.type!=='private'||String(message.chat.id)!==binding.chatId||
  message.from?.is_bot!==false||String(message.from.id)!==binding.userId||parent.chat?.type!=='private'||
  String(parent.chat.id)!==binding.chatId||parent.from?.is_bot!==true||String(parent.from.id)!==binding.botId||
  !Number.isSafeInteger(parent.message_id)||parent.message_id<=0)return stale;
 const channel=studentDeliveryGuard(grant,binding);
 const receiptWhere=" AND json_extract(data,'$.telegram.latest.status')='sent' AND json_extract(data,'$.telegram.latest.bindingVersion')=? AND json_extract(data,'$.telegram.latest.messageId')=?";
 const pins=[binding.version,parent.message_id];
 const matches=(await db().prepare("SELECT id FROM records WHERE owner=? AND kind=?"+receiptWhere+channel.sql+" LIMIT 2")
  .bind(grant.scope,KIND,...pins,...channel.bindings).all<{id:string}>()).results;
 if(matches.length!==1)return stale;
 const goal=await get(grant.scope,KIND,matches[0].id), latest=(goal?.telegram as StudentNotification|undefined)?.latest;
 if(!goal||!latest)return stale;
 const routineAnswer=op?workoutAnswers[op]:undefined;
 const answer=routineAnswer&&(await studyGoalView(grant,goal,Date.now())).schedule.type==='routine'?routineAnswer:op?controlAnswers[op]:null;
 if(op&&latest.replyUpdateId===updateId&&latest.replyOperation===op)return answer;
 if(latest.goalVersion!==goal.version)return stale;
 const stepAction=op==='completeStep'||op==='deferStep';
 const occurrenceScoped=revision||support||op==='skip'||op==='check'||op==='defer'||stepAction;
 const view=occurrenceScoped?await studyGoalView(grant,goal,Date.now()):null;
 // A quiet-hours delivery may arrive long after its slot. The original cadence sets the
 // receipt deadline even when the scheduler has not yet replaced the previous receipt.
 let expiresAt=Infinity;
 if(view&&view.schedule.type!=='once'){
  if(!Number.isSafeInteger(latest.scheduledFor))return stale;
  expiresAt=nextStudentGoalOccurrence(view.schedule,view.timeZone,latest.scheduledFor)??0;
 }
 const replyAt=Date.now();
 if(replyAt>=expiresAt)return stale;
 if(revision&&view){
  if(!latest.attemptId||!Number.isSafeInteger(message.message_id)||message.message_id<=parent.message_id)return oldReply;
  return handleStudentNextStepReply(grant,goal,view,revision,updateId,latest.attemptId,expiresAt,{
   sql:receiptWhere+" AND json_extract(data,'$.telegram.latest.attemptId')=?"+channel.sql,
   bindings:[...pins,latest.attemptId,...channel.bindings],
  },replyAt);
 }
 if(support&&view){
  if(!Number.isSafeInteger(message.message_id)||message.message_id<=parent.message_id||!latest.attemptId)return noCoaching;
  if(view.schedule.type==='once'||view.status!=='active'||!view.telegram?.enabled)return noCoaching;
  // Urgent guidance directly answers the student's message, even during scheduled quiet hours.
  const policy=support.kind==='safety'?null:await studentNotificationPolicy(grant,view.timeZone);
  const where=" WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.version')=? AND json_extract(data,'$.telegram.enabled')=1 AND json_extract(data,'$.telegram.bindingVersion')=? AND json_extract(data,'$.telegram.latest.attemptId')=?"+receiptWhere+channel.sql+(policy?.guard.sql??'');
  const args=[goal.id,grant.scope,KIND,goal.version,binding.version,latest.attemptId,...pins,...channel.bindings,...(policy?.guard.bindings??[])];
  // A receipt only remembers the inbound message ID. A redelivery or older message cannot reply a second time.
  const claimed=await db().prepare("UPDATE records SET data=json_set(data,'$.telegram.latest.coachingMessageId',?)"+where+" AND COALESCE(json_extract(data,'$.telegram.latest.coachingMessageId'),0)<?")
   .bind(message.message_id,...args,message.message_id).run();
  if(!claimed.meta.changes||(policy&&studentQuietUntil(Date.now(),policy)!==null))return noCoaching;
  return {text:coachingText(view,support),beforeSend:async()=>{
   const current=await db().prepare("SELECT 1 AS ok FROM records"+where+" AND json_extract(data,'$.telegram.latest.coachingMessageId')=?")
    .bind(...args,message.message_id).first();
   const sendAt=Date.now();
   return Boolean(current) && sendAt<expiresAt && (!policy||studentQuietUntil(sendAt,policy)===null);
  }};
 }
 if(!op)return oldReply;
 try{
  await changeStudyGoal(grant,{operation:op,id:goal.id,version:goal.version,...(op==='defer'||stepAction?{occurrence:latest.scheduledFor}:{})},replyAt,{
   sql:receiptWhere+" AND json_extract(data,'$.telegram.latest.attemptId')=?"+channel.sql,bindings:[...pins,latest.attemptId,...channel.bindings],updateId,
  });
 }catch(error){
  if(error instanceof HttpError && [400,404,409].includes(error.status))return oldReply;
  throw error;
 }
 return answer;
}
