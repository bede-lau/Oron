import {exactReminderTime} from './commitment-conversation';
import {HttpError} from './auth';
import {nextStudentGoalOccurrence,previousStudentGoalOccurrence,validateStudentGoalFields,workoutSessionAt,type StudentGoalFields} from './student-workout-routine';
import type {GoalRunSourcePath} from './jobs';
import {db,get,list,seal,unseal,type Data,type RecordItem} from './store';
import {studentCaptureGrantEnabled,studentMutationGuard,studentStudyGrantEnabled,type StudentGrant} from './student-workspace';
import type {CommitmentTime,PublicDeadlineEvidence} from './student-commitment-capture';

const KIND='student-study-goal';
const LIMIT=100;
type Fields=StudentGoalFields;
export type ReminderTarget={id:string;version:string};
type GoalReplyGuard={sql:string;bindings:(string|number|null)[]};
type CreateOnlyRekey={fromId:string;toId:string};
type PrivateOriginDestination={signedId:string;id:string;nextDueAt:number};
type GoalStorageDestination={createOnlyRekey?:CreateOnlyRekey;privateOrigin?:PrivateOriginDestination};
type PrivateCommitment={person:string|null;deadline?:CommitmentTime;followUp?:CommitmentTime|null;source?:PublicDeadlineEvidence};
type Proposal={workspaceOnly?:boolean;id:string;gmailOrigin?:string;fields:Fields;commitment?:PrivateCommitment;generation:string|null;expires:number;nextDueAt:number;channelVersion?:string;target?:ReminderTarget};
type DeadlineSource={name:string;fingerprint:string;sheet?:string;row?:number;url?:string};
export type StudentStepOutcome={status:'completed'|'deferred';scheduledFor:number;recordedAt:number};
export type StudentWorkoutOutcome=StudentStepOutcome&{session:string};
type Saved=Fields&{workspaceOnly?:boolean;deadlineSource?:DeadlineSource;commitment?:PrivateCommitment;deferredFrom?:number;lastStepOutcome?:StudentStepOutcome;workoutHistory?:StudentWorkoutOutcome[];nextDueAt:number|null;lastCheckedAt:number|null;status:'active'|'stopped'|'completed';completedAt?:number};
export type StudentCheckinReceipt={status:'sent'|'failed'|'uncertain'|'missed';at:number;scheduledFor:number;sourcePath:GoalRunSourcePath;messageId?:number};
export type StudentNotification={enabled:boolean;bindingVersion?:string;dueAt:number|null;readyAt:number|null;attempts:number;quietDueAt?:number|null;checkedPolicyVersion?:string|null;latest?:StudentCheckinReceipt & {attemptId:string;bindingVersion:string;goalVersion:string;replyUpdateId?:number;replyOperation?:string;coachingMessageId?:number}};
export type StudentStudyGoal=Saved&{hasGmailSource?:true;id:string;version:string;due:boolean;deferOccurrence?:number;stepOccurrence?:number;telegram?:{enabled:boolean;nextAt:number|null;latest?:StudentCheckinReceipt}};
export type GoalAchievementReview={id:string;version:string;title:string;expires:number;token:string};
export type StudyGoalReview={fields:Fields;token:string;nextDueAt:number;telegram?:boolean};
const aad=(grant:StudentGrant,purpose:string)=>grant.scope+':study-goal:'+purpose;

function requireGoalAccess(grant:StudentGrant){
 if(!studentStudyGrantEnabled(grant))throw new HttpError(404,'Student study goals unavailable.');
}
function mutationGuard(grant:StudentGrant){
 requireGoalAccess(grant);
 return studentMutationGuard(grant);
}

const DEFER_MS=30*60_000;
type RecurrenceWindow={following:number;regular:number};
function recurrenceWindow(goal:Saved,now:number):RecurrenceWindow|undefined{
 if(goal.status!=='active'||goal.schedule.type==='once'||goal.nextDueAt===null||goal.nextDueAt>now)return;
 const following=nextStudentGoalOccurrence(goal.schedule,goal.timeZone,now);
 if(following===null)return;
 const regular=previousStudentGoalOccurrence(goal.schedule,goal.timeZone,following-1);
 if(regular===null)return;
 return {following,regular};
}
function stepOccurrence(goal:Saved,window:RecurrenceWindow|undefined){
 if(!window||goal.nextDueAt===null)return;
 const occurrence=Math.max(window.regular,goal.nextDueAt);
 return occurrence;
}
function deferrableOccurrence(goal:Saved,now:number,window:RecurrenceWindow|undefined){
 if(!window||goal.nextDueAt===null||goal.nextDueAt>now||now+DEFER_MS>=window.following)return;
 if(goal.deferredFrom!==undefined&&window.regular<=goal.deferredFrom)return;
 return Math.max(window.regular,goal.nextDueAt);
}
export async function studyGoalView(grant:StudentGrant,row:RecordItem,now:number):Promise<StudentStudyGoal>{
 const stored:Saved=JSON.parse(await unseal(String(row.payload),aad(grant,row.id)));
 const notification=row.telegram as StudentNotification|undefined;
 const latest=notification?.latest;
 const receipt=latest?{status:latest.status,at:latest.at,scheduledFor:latest.scheduledFor,sourcePath:latest.sourcePath,...(latest.messageId?{messageId:latest.messageId}:{})}:undefined;
 const {title,nextStep,timeZone,tone,schedule,status,nextDueAt,lastCheckedAt,lastStepOutcome,workoutHistory,deferredFrom,commitment,completedAt,deadlineSource}=stored;
 const window=recurrenceWindow(stored,now);
 return {title,nextStep,timeZone,tone,schedule,status,nextDueAt,lastCheckedAt,...(deadlineSource?{deadlineSource}:{}),...(status==='completed'&&completedAt!==undefined?{completedAt}:{}),...(deferredFrom!==undefined?{deferredFrom}:{}),
  ...(lastStepOutcome?{lastStepOutcome}:{}),...(schedule.type==='routine'&&workoutHistory?.length?{workoutHistory:workoutHistory.slice(-12)}:{}),...(commitment?{commitment:{...commitment},...(typeof row.gmailOrigin==='string'?{hasGmailSource:true as const}:{})}:{}),id:row.id,version:String(row.version),deferOccurrence:deferrableOccurrence(stored,now,window),stepOccurrence:stepOccurrence(stored,window),due:stored.nextDueAt!==null&&stored.nextDueAt<=now,
  ...(stored.workspaceOnly?{workspaceOnly:true}:{}),...(notification?{telegram:{enabled:notification.enabled,nextAt:notification.readyAt,latest:receipt}}:{})};
}
/** Validate and normalize a next-step-only edit against an existing goal's fields. */
export function validateDeliveredStudentNextStep(goal:StudentStudyGoal,input:string):string{
 const fields=validateStudentGoalFields({...goal,nextStep:input},goal.timeZone);
 return fields.nextStep;
}
/** Apply a confirmed next-step edit to the exact delivered active study goal. */
export async function reviseDeliveredStudentNextStep(grant:StudentGrant,target:ReminderTarget,nextStep:string,now:number,originGuard:GoalReplyGuard):Promise<void>{
 requireGoalAccess(grant);
 if(!target||typeof target.id!=='string'||!target.id||typeof target.version!=='string'||!target.version)throw new HttpError(409,'That check-in changed. Review the next step again.');
 const row=await get(grant.scope,KIND,target.id);
 if(!row||row.version!==target.version)throw new HttpError(409,'That check-in changed. Review the next step again.');
 const stored:Saved=JSON.parse(await unseal(String(row.payload),aad(grant,row.id)));
 if(stored.status!=='active'||(stored.schedule.type!=='daily'&&stored.schedule.type!=='weekly'))throw new HttpError(409,'Choose an active daily or weekly study goal.');
 const goal=await studyGoalView(grant,row,now);
 const normalized=validateDeliveredStudentNextStep(goal,nextStep);
 const revised:Saved={...stored,nextStep:normalized};
 const version=crypto.randomUUID(),payload=await seal(JSON.stringify(revised),aad(grant,row.id)),guard=mutationGuard(grant);
 const result=await db().prepare("UPDATE records SET data=json_remove(json_set(data,'$.version',?,'$.payload',?),'$.telegram.latest.nextStepReview'),updated_at=? WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.version')=?"+guard.sql+originGuard.sql)
  .bind(version,payload,now,row.id,grant.scope,KIND,target.version,...guard.bindings,...originGuard.bindings).run();
 if(result.meta.changes!==1)throw new HttpError(409,'That check-in changed. Review the next step again.');
}
export async function studentStudyGoals(grant:StudentGrant,now=Date.now()){
 requireGoalAccess(grant);
 const rows=await list(grant.scope,KIND,LIMIT);
 const binding=rows.some(row=>row.telegram?.enabled)?await (await import('./student-telegram')).studentDeliveryBinding(grant):null;
 return Promise.all(rows.map(async row=>{
  const goal=await studyGoalView(grant,row,now);
  if(goal.telegram?.enabled&&row.telegram.bindingVersion!==binding?.version){
   return {...goal,telegram:{...goal.telegram,enabled:false,nextAt:null}};
  }
  return goal;
 }));
}
function checkGoalRevision(current:StudentStudyGoal,fields:Fields,now:number){
 const wasReminder=current.schedule.type==='once',isReminder=fields.schedule.type==='once';
 if(wasReminder!==isReminder)throw new HttpError(409,'A one-time reminder and a study goal are revised separately.');
 if((current.schedule.type==='routine')!==(fields.schedule.type==='routine'))throw new HttpError(409,'A workout routine and a study goal are revised separately.');
 if(current.status!=='active')throw new HttpError(409,'Choose an active study goal or upcoming reminder to revise.');
 if(wasReminder&&(!current.nextDueAt||current.nextDueAt<=now))throw new HttpError(409,'Choose an upcoming active reminder to reschedule.');
}
export async function reviewStudyGoal(grant:StudentGrant,input:Data,now=Date.now(),target?:ReminderTarget,commitment?:PrivateCommitment,origin?:{id:string;gmailSource?:string},workspaceOnly=false):Promise<StudyGoalReview>{
 requireGoalAccess(grant);
 if(typeof input.timeZone!=='string' || !input.timeZone.trim())throw new HttpError(400,'Choose a time zone for your check-in.');
 const fields=validateStudentGoalFields(input,input.timeZone);
 if(commitment&&(input.notifyTelegram===true||fields.schedule.type!=='once'))throw new HttpError(400,'Save this commitment in your private workspace.');
 const once=fields.schedule.type==='once'?exactReminderTime(fields.schedule.date,fields.schedule.time,fields.timeZone,now):null;
 if(typeof once==='string')throw new HttpError(400,once);
 const nextDueAt=once??nextStudentGoalOccurrence(fields.schedule,fields.timeZone,now);
 let channelVersion:string|undefined;
 if(nextDueAt===null)throw new HttpError(400,'Choose a daily or weekly check-in.');
 if(target){
  const original=await get(grant.scope,KIND,target.id);
  if(!original||original.version!==target.version)throw new HttpError(409,'That reminder changed. Open it again.');
  const current=await studyGoalView(grant,original,now);
  checkGoalRevision(current,fields,now);
  if(current.workspaceOnly)workspaceOnly=true;
  if(current.workspaceOnly&&input.notifyTelegram===true)throw new HttpError(400,'This reminder stays in your private workspace.');
  if(current.commitment && input.notifyTelegram===true)throw new HttpError(400,'This commitment stays in your private workspace.');
  commitment=current.commitment??commitment;
  if(commitment?.deadline&&fields.schedule.type==='once')commitment={...commitment,followUp:{date:fields.schedule.date,time:fields.schedule.time,timeZone:fields.timeZone}};
  if(fields.schedule.type!=='once'&&current.telegram?.enabled){
   const binding=await (await import('./student-telegram')).studentDeliveryBinding(grant);
   if(binding&&original.telegram.bindingVersion===binding.version)channelVersion=binding.version;
  }
 }
 if(workspaceOnly&&(fields.schedule.type!=='once'||input.notifyTelegram===true))throw new HttpError(400,'This reminder stays in your private workspace.');
 if(input.notifyTelegram===true && fields.schedule.type==='once'){
  const binding=await (await import('./student-telegram')).studentDeliveryBinding(grant);
  if(!binding)throw new HttpError(409,'Link your private Telegram chat first or choose the workspace.');
  channelVersion=binding.version;
 }
 const proposal:Proposal={...(workspaceOnly?{workspaceOnly:true}:{}),id:origin?.id??crypto.randomUUID(),...(origin?.gmailSource?{gmailOrigin:origin.gmailSource}:{}),fields,commitment,nextDueAt,channelVersion,target,generation:grant.generation,expires:now+10*60_000};
 return {fields,nextDueAt,token:await seal(JSON.stringify(proposal),aad(grant,'review')),...(target?{telegram:!!channelVersion}:{})};
}
export async function confirmStudyGoal(grant:StudentGrant,token:unknown,now=Date.now(), originGuard?:ReturnType<typeof studentMutationGuard>,originExpires?:number,validateOrigin?:()=>Promise<void>,storageDestination?:GoalStorageDestination){
 requireGoalAccess(grant);
 if(typeof token!=='string'||token.length>8000)throw new HttpError(400,'Review the goal before saving.');
 let proposal:Proposal;
 try{proposal=JSON.parse(await unseal(token,aad(grant,'review')));}
 catch{throw new HttpError(409,'Review the goal again in your workspace.');}
 if(proposal.generation!==grant.generation)throw new HttpError(409,'Workspace access changed. Review the goal again.');
 const {createOnlyRekey,privateOrigin}=storageDestination??{};
 if(createOnlyRekey&&(
  !/^student-dining-follow-up:[a-f0-9]{64}$/.test(createOnlyRekey.fromId)||
  !(/^(?:student-dining-follow-up:[a-f0-9]{64}|student-dining-follow-up:v2:[a-f0-9]{64})$/.test(createOnlyRekey.toId))||
  createOnlyRekey.fromId===createOnlyRekey.toId||proposal.id!==createOnlyRekey.fromId||proposal.target!==undefined||
  proposal.workspaceOnly!==true||proposal.channelVersion!==undefined||proposal.fields.schedule.type!=='once'||proposal.commitment?.person!==null||privateOrigin
 ))throw new HttpError(409,'The original reminder changed. Review the follow-up again.');
 // A trusted origin may move the same signed private reminder to its corrected storage ID.
 if(privateOrigin&&(!originGuard||originExpires===undefined||!validateOrigin||proposal.id!==privateOrigin.signedId||
  proposal.nextDueAt!==privateOrigin.nextDueAt||proposal.target||proposal.workspaceOnly!==true||
  proposal.fields.schedule.type!=='once'||proposal.channelVersion||proposal.gmailOrigin||createOnlyRekey))
  throw new HttpError(409,'Review the goal again in your workspace.');
 const id=privateOrigin?.id??proposal.target?.id??createOnlyRekey?.toId??proposal.id;
 const existing=await get(grant.scope,KIND,id);
 if(existing&&(!proposal.target||existing.appliedReview===proposal.id))return studyGoalView(grant,existing,now);
 let revision:StudentStudyGoal|undefined;
 if(proposal.target){
  if(!existing||existing.version!==proposal.target.version)throw new HttpError(409,'The original reminder changed. Review the revised time again.');
  revision=await studyGoalView(grant,existing,now);
  checkGoalRevision(revision,proposal.fields,now);
 }
 if(proposal.expires<=now)throw new HttpError(409,'The review expired. Review your goal again.');
 if(proposal.fields.schedule.type==='once'&&proposal.nextDueAt<=now)throw new HttpError(409,'That reminder time has passed. Choose a future time.');
 let channelGuard:ReturnType<typeof studentMutationGuard>|undefined;
 let telegram:StudentNotification|undefined;
 if(proposal.channelVersion){
  const {studentDeliveryBinding,studentDeliveryGuard}=await import('./student-telegram');
  const binding=await studentDeliveryBinding(grant);
  if(!binding||binding.version!==proposal.channelVersion)throw new HttpError(409,'Your Telegram account changed. Review this reminder again.');
  channelGuard=studentDeliveryGuard(grant,binding);
  telegram={enabled:true,bindingVersion:binding.version,dueAt:proposal.nextDueAt,readyAt:proposal.nextDueAt,attempts:0};
 }
 const recurringRevision=revision&&revision.schedule.type!=='once';
 const revisedDue=proposal.nextDueAt;
 if(recurringRevision&&revisedDue<=now)throw new HttpError(409,'The next check-in passed. Review your revised time again.');
 if(telegram&&recurringRevision){telegram.dueAt=revisedDue;telegram.readyAt=revisedDue;}
 const saved:Saved={...proposal.fields,...(proposal.workspaceOnly||revision?.workspaceOnly?{workspaceOnly:true}:{}),...(revision?.deadlineSource?{deadlineSource:revision.deadlineSource}:{}),...(proposal.commitment?{commitment:proposal.commitment}:{}),...(revision?.lastStepOutcome?{lastStepOutcome:revision.lastStepOutcome}:{}),...(revision?.workoutHistory?.length?{workoutHistory:revision.workoutHistory.slice(-12)}:{}),nextDueAt:proposal.commitment?.deadline&&proposal.commitment.followUp===null?null:revisedDue,lastCheckedAt:recurringRevision?revision?.lastCheckedAt??null:null,status:'active'};
 const version=crypto.randomUUID(),payload=await seal(JSON.stringify(saved),aad(grant,id)),guard=mutationGuard(grant);
 // The reviewed row version pins the original one-time reminder while SQL checks both times.
 const deadline=Math.min(proposal.expires,originExpires??Infinity,
  revision||proposal.fields.schedule.type==='once'||originExpires!==undefined?revisedDue:Infinity,
  revision?.schedule.type==='once'?revision.nextDueAt??0:Infinity);
 const fence=guard.sql+(originGuard?.sql??'')+(channelGuard?.sql??'')+" AND ?>round(unixepoch('subsec')*1000)";
 const pins=[...guard.bindings,...(originGuard?.bindings??[]),...(channelGuard?.bindings??[]),deadline];
 const gmailOrigin=existing?.gmailOrigin??proposal.gmailOrigin;
 const data=JSON.stringify({version,payload,telegram,...(saved.workspaceOnly?{workspaceOnly:true}:{}),appliedReview:proposal.id,...(gmailOrigin?{gmailOrigin}:{})});
 if(validateOrigin)await validateOrigin();
 requireGoalAccess(grant);
 if(Math.max(now,Date.now())>=deadline)throw new HttpError(409,'This follow-up review or due time passed. Review the details again.');
 if(recurringRevision&&proposal.target){
  // Revise the next due occurrence without replacing a concurrently completed receipt.
  await db().prepare("UPDATE records SET data=json_set(data,'$.version',?,'$.payload',?,'$.appliedReview',?,'$.telegram',CASE WHEN json_type(data,'$.telegram')='object' THEN json_set(json_extract(data,'$.telegram'),'$.enabled',json(?),'$.bindingVersion',?,'$.dueAt',?,'$.readyAt',?,'$.attempts',0,'$.quietDueAt',NULL) ELSE NULL END),updated_at=? WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.version')=?"+fence)
   .bind(version,payload,proposal.id,JSON.stringify(!!telegram),telegram?.bindingVersion??null,telegram?.dueAt??null,telegram?.readyAt??null,now,id,grant.scope,KIND,proposal.target.version,...pins).run();
 }else if(proposal.target){
  await db().prepare("UPDATE records SET data=?,updated_at=? WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.version')=?"+fence)
   .bind(data,now,id,grant.scope,KIND,proposal.target.version,...pins).run();
 }else{
  await db().prepare('INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?)<?'+fence)
   .bind(id,grant.scope,KIND,data,now,now,grant.scope,KIND,LIMIT,...pins).run();
 }
 const row=await get(grant.scope,KIND,id);
 if(!row||row.appliedReview!==proposal.id)throw new HttpError(409,'Access or the reminder changed, or your workspace reached its 100-goal limit.');
 return studyGoalView(grant,row,now);
}
// Persist an explicitly reviewed private batch in one conditional statement.
export async function savePrivateDeadlineBatch(grant:StudentGrant,reviewId:string,revision:string,markerKey:string,expires:number,rows:{id:string;fields:Fields;nextDueAt:number;source:DeadlineSource;commitment?:PrivateCommitment}[]){
 requireGoalAccess(grant);
 const receipt='student-deadline-receipt:'+grant.scope,now=Date.now(),guard=mutationGuard(grant);
 const old=await get(grant.scope,'student-deadline-receipt',receipt);
 if(old?.reviewId===reviewId){
  const existing=await Promise.all(rows.map(r=>get(grant.scope,KIND,r.id)));
  if(existing.every(r=>r?.appliedReview===reviewId))return rows.map(r=>r.id);
  throw new HttpError(409,'This deadline batch changed. Review it again.');
 }
 if(expires<=now||rows.some(r=>r.nextDueAt<=now))throw new HttpError(409,'A deadline or review has passed. Review it again.');
 const records=await Promise.all(rows.map(async row=>({id:row.id,kind:KIND,data:JSON.stringify({version:crypto.randomUUID(),appliedReview:reviewId,workspaceOnly:true,payload:await seal(JSON.stringify({...row.fields,workspaceOnly:true,deadlineSource:row.source,...(row.commitment?{commitment:row.commitment}:{}),nextDueAt:row.nextDueAt,lastCheckedAt:null,status:'active'}),aad(grant,row.id))})})));
 records.push({id:receipt,kind:'student-deadline-receipt',data:JSON.stringify({reviewId,count:rows.length})});
 const encoded=JSON.stringify(records),at=Date.now();
 if(!studentCaptureGrantEnabled(grant)||!studentStudyGrantEnabled(grant))throw new HttpError(404,'Student deadline capture unavailable.');
 const result=await db().prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
  SELECT json_extract(value,'$.id'),?,json_extract(value,'$.kind'),json_extract(value,'$.data'),?,? FROM json_each(?)
  WHERE (SELECT value FROM keys WHERE key=?)=? AND round(unixepoch('subsec')*1000) < min(?,?)
  AND (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?) + ? <= ?
  AND NOT EXISTS(SELECT 1 FROM records WHERE id=? AND (owner<>? OR kind<>'student-deadline-receipt'))
  AND NOT EXISTS(SELECT 1 FROM records WHERE id<>? AND id IN (SELECT json_extract(value,'$.id') FROM json_each(?)))${guard.sql}
  ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind='student-deadline-receipt' AND excluded.kind='student-deadline-receipt'`)
  .bind(grant.scope,at,at,encoded,markerKey,revision,expires,Math.min(...rows.map(r=>r.nextDueAt)),grant.scope,KIND,rows.length,LIMIT,receipt,grant.scope,receipt,encoded,...guard.bindings).run();
 if(result.meta.changes!==records.length){
  const saved=await get(grant.scope,'student-deadline-receipt',receipt);
  if(saved?.reviewId===reviewId&&(await Promise.all(rows.map(r=>get(grant.scope,KIND,r.id)))).every(r=>r?.appliedReview===reviewId))return rows.map(r=>r.id);
  throw new HttpError(409,'The review changed or your workspace reached its 100-goal limit.');
 }
 return rows.map(r=>r.id);
}
type AchievementClaim={id:string;version:string;receipt:string;expires:number;generation:string|null};
const changedAchievement=()=>new HttpError(409,'This achievement review changed or expired. Refresh your goals and review it again.');
const achievementWhere=" WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.version')=?";

export async function reviewGoalAchievement(g:StudentGrant,input:Data):Promise<GoalAchievementReview>{
 requireGoalAccess(g);
 if(typeof input.id!=='string'||typeof input.version!=='string'||Object.keys(input).some(k=>!['operation','id','version'].includes(k)))throw changedAchievement();
 const row=await get(g.scope,KIND,input.id);
 if(!row||row.version!==input.version)throw changedAchievement();
 const goal=await studyGoalView(g,row,Date.now());
 if(goal.status!=='active'||goal.schedule.type==='once'||goal.commitment)throw new HttpError(409,'Choose an active recurring study goal.');
 const claim:AchievementClaim={id:row.id,version:input.version,receipt:crypto.randomUUID(),expires:Date.now()+600_000,generation:g.generation};
 const token=await seal(JSON.stringify(claim),aad(g,'achievement')),guard=mutationGuard(g);
 // Opening another review supersedes the old one. Neither action changes the schedule.
 const marked=await db().prepare("UPDATE records SET data=json_set(data,'$.achievementReview',?)"+achievementWhere+guard.sql)
  .bind(claim.receipt,row.id,g.scope,KIND,input.version,...guard.bindings).run();
 if(!marked.meta.changes)throw changedAchievement();
 return {id:row.id,version:input.version,title:goal.title,expires:claim.expires,token};
}

export async function settleGoalAchievement(g:StudentGrant,input:Data){
 requireGoalAccess(g);
 const cancel=input.operation==='cancelAchievement';
 const keys=cancel?['operation','id','version','token']:['operation','id','version','token','confirmed'];
 if((!cancel&&(input.operation!=='confirmAchievement'||input.confirmed!==true))||Object.keys(input).some(k=>!keys.includes(k))||typeof input.token!=='string'||input.token.length>2000)throw changedAchievement();
 let claim:AchievementClaim;
 try{claim=JSON.parse(await unseal(input.token,aad(g,'achievement')));}catch{throw changedAchievement();}
 if(claim.generation!==g.generation||claim.id!==input.id||claim.version!==input.version)throw changedAchievement();
 const row=await get(g.scope,KIND,claim.id);
 if(!row)throw changedAchievement();
 if(!cancel&&row.achievementReceipt===claim.receipt)return studyGoalView(g,row,Date.now());
 if(row.version!==claim.version||row.achievementReview!==claim.receipt)throw changedAchievement();
 const where=achievementWhere+" AND json_extract(data,'$.achievementReview')=?";
 const pins=[claim.id,g.scope,KIND,claim.version,claim.receipt];
 const guard=mutationGuard(g);
 if(cancel){
  const result=await db().prepare("UPDATE records SET data=json_remove(data,'$.achievementReview')"+where+guard.sql).bind(...pins,...guard.bindings).run();
  if(!result.meta.changes)throw changedAchievement();
  return {cancelled:true};
 }
 const goal=await studyGoalView(g,row,Date.now());
 if(goal.status!=='active'||goal.schedule.type==='once'||goal.commitment)throw changedAchievement();
 const completedAt=Date.now();
 const {title,nextStep,timeZone,tone,schedule,lastCheckedAt,lastStepOutcome,workoutHistory}=goal;
 const saved:Saved={title,nextStep,timeZone,tone,schedule,lastCheckedAt,...(lastStepOutcome?{lastStepOutcome}:{}),...(workoutHistory?.length?{workoutHistory:workoutHistory.slice(-12)}:{}),completedAt,nextDueAt:null,status:'completed'};
 const payload=await seal(JSON.stringify(saved),aad(g,claim.id));
 if(Date.now()>=claim.expires)throw changedAchievement();
 const finalGuard=mutationGuard(g);
 // Update only delivery consent and future deadlines. The in-flight provider still owns its exact attempt receipt.
 await db().prepare(`UPDATE records SET data=json_remove(json_set(data,'$.version',?,'$.payload',?,'$.achievementReceipt',?,
  '$.telegram',CASE WHEN json_type(data,'$.telegram')='object' THEN json_set(json_extract(data,'$.telegram'),
  '$.enabled',json('false'),'$.dueAt',NULL,'$.readyAt',NULL,'$.bindingVersion',NULL,'$.quietDueAt',NULL,'$.checkedPolicyVersion',NULL,'$.attempts',0) ELSE NULL END),'$.achievementReview'),updated_at=?`+where+finalGuard.sql)
  .bind(crypto.randomUUID(),payload,claim.receipt,completedAt,...pins,...finalGuard.bindings).run();
 const current=await get(g.scope,KIND,claim.id);
 if(!current||current.achievementReceipt!==claim.receipt)throw changedAchievement();
 return studyGoalView(g,current,Date.now());
}

type ReplyFence=GoalReplyGuard&{updateId:number;markReply?:boolean};
export async function changeStudyGoal(grant:StudentGrant,input:Data,now=Date.now(),replyFence?:ReplyFence){
 requireGoalAccess(grant);
 if(typeof input.id!=='string'||typeof input.version!=='string')throw new HttpError(400,'Choose a current study goal.');
 if((input.operation==='completeStep'||input.operation==='deferStep')&&(
  !Number.isSafeInteger(input.occurrence)||Object.keys(input).some(key=>!['operation','id','version','occurrence'].includes(key))
 ))throw new HttpError(400,'Choose one current step outcome.');
 const row=await get(grant.scope,KIND,input.id);
 if(!row || row.version!==input.version)throw new HttpError(409,'Your goal changed. Refresh your workspace.');
 const goal=await studyGoalView(grant,row,now);
 if(replyFence&&goal.workspaceOnly)throw new HttpError(404,'This reminder is unavailable in Telegram.');
 const guard=mutationGuard(grant);
 const where=" WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.version')=?"+guard.sql+(replyFence?.sql??'');
 const bindings=[row.id,grant.scope,KIND,input.version,...guard.bindings,...(replyFence?.bindings??[])];
 const replyMark=replyFence&&replyFence.markReply!==false?",'$.telegram.latest.replyUpdateId',?,'$.telegram.latest.replyOperation',?":'';
 const replyValues=replyMark&&replyFence?[replyFence.updateId,input.operation]:[];
 if(input.operation==='remove'){
  if(goal.commitment)throw new HttpError(409,'Review forgetting this private commitment in your day.');
  if(goal.status!=='stopped'&&goal.status!=='completed')throw new HttpError(409,'Stop the goal before removing it.');
  // Keep only an empty ID marker so retrying a confirmed review cannot recreate removed private text.
  const result=await db().prepare("UPDATE records SET kind='student-study-goal-removed',data='{}',updated_at=?"+where).bind(now,...bindings).run();
  if(!result.meta.changes)throw new HttpError(409,'Your goal or access changed. Refresh your workspace.');
  return {removed:true};
 }
 if(goal.status!=='active')throw new HttpError(409,goal.status==='completed'?'This study goal has been achieved.':'This study goal is stopped.');
 if(input.operation==='enableTelegram'||input.operation==='pauseTelegram'){
  const enable=input.operation==='enableTelegram';
  if(enable&&(goal.commitment||goal.workspaceOnly))throw new HttpError(400,'This commitment stays in your private workspace.');
  const {studentDeliveryBinding,studentDeliveryGuard}=await import('./student-telegram');
  const binding=enable?await studentDeliveryBinding(grant):null;
  if(enable&&!binding)throw new HttpError(409,'Link your own Telegram chat before enabling this goal.');
  if(!enable&&!goal.telegram?.enabled)throw new HttpError(409,'Telegram check-ins are already paused.');
  const channelGuard=binding?studentDeliveryGuard(grant,binding):{sql:'',bindings:[]};
  const nextDue=enable?(goal.deferredFrom!==undefined&&goal.nextDueAt!==null&&goal.nextDueAt>now?goal.nextDueAt:nextStudentGoalOccurrence(goal.schedule,goal.timeZone,now)):null;
  if(enable&&nextDue===null)throw new HttpError(409,'That reminder time has passed.');
  const version=crypto.randomUUID();
  // Patch only consent fields so a concurrently completed receipt survives a pause.
  const changed=await db().prepare(`UPDATE records SET data=json_set(data,'$.version',?,'$.telegram.enabled',json(?),'$.telegram.bindingVersion',?,
   '$.telegram.dueAt',?,'$.telegram.readyAt',?,'$.telegram.attempts',0${replyMark}),updated_at=?`+where+channelGuard.sql)
   .bind(version,JSON.stringify(enable),binding?.version??null,nextDue,nextDue,...replyValues,now,...bindings,...channelGuard.bindings).run();
  if(!changed.meta.changes)throw new HttpError(409,'Your goal or Telegram link changed. Refresh your workspace.');
  return studyGoalView(grant,(await get(grant.scope,KIND,row.id))!,now);
 }
 const {title,nextStep,schedule,timeZone,tone}=goal;
 const retainedOutcome=goal.lastStepOutcome?{lastStepOutcome:goal.lastStepOutcome}:{};
 const retainedWorkoutHistory=goal.workoutHistory?.length?{workoutHistory:goal.workoutHistory.slice(-12)}:{};
 let next:Saved;
 if(input.operation==='dismiss'&&goal.commitment?.deadline&&goal.commitment.followUp===null)throw new HttpError(409,'This commitment has no reminder to dismiss.');
 if(input.operation==='dismiss'&&schedule.type!=='once')throw new HttpError(400,'Choose a one-time reminder to dismiss.');
 if(input.operation==='stop'||input.operation==='dismiss')next={title,nextStep,schedule,timeZone,tone,...retainedOutcome,...retainedWorkoutHistory,status:'stopped',lastCheckedAt:goal.lastCheckedAt,nextDueAt:null};
 else if(input.operation==='defer'){
  if(goal.deferOccurrence===undefined||input.occurrence!==goal.deferOccurrence)throw new HttpError(409,'This check-in can no longer be deferred. Refresh your goal.');
  next={title,nextStep,schedule,timeZone,tone,...retainedOutcome,...retainedWorkoutHistory,status:'active',lastCheckedAt:goal.lastCheckedAt,deferredFrom:goal.deferOccurrence,nextDueAt:now+DEFER_MS};
 }
 else if(input.operation==='completeStep'||input.operation==='deferStep'){
  const occurrence=goal.stepOccurrence;
  if(occurrence===undefined||input.occurrence!==occurrence)throw new HttpError(409,'This step is no longer current. Refresh your goal.');
  const status=input.operation==='completeStep'?'completed':'deferred';
  const originalOccurrence=schedule.type==='routine'&&goal.deferredFrom!==undefined&&occurrence===goal.nextDueAt?goal.deferredFrom:occurrence;
  const lastStepOutcome={status,scheduledFor:originalOccurrence,recordedAt:now} as StudentStepOutcome;
  const session=workoutSessionAt(schedule,timeZone,originalOccurrence);
  if(schedule.type==='routine'&&!session)throw new HttpError(409,'This workout session changed. Refresh your routine.');
  const workoutHistory=schedule.type==='routine'?[...(goal.workoutHistory??[]),{...lastStepOutcome,scheduledFor:originalOccurrence,session:session!}].slice(-12):goal.workoutHistory;
  next={title,nextStep,schedule,timeZone,tone,status:'active',lastCheckedAt:goal.lastCheckedAt,lastStepOutcome,...(workoutHistory?.length?{workoutHistory}:{}),nextDueAt:nextStudentGoalOccurrence(schedule,timeZone,now)};
 }
 else if(input.operation==='check'||input.operation==='skip'){
  if(input.operation==='skip'&&schedule.type==='once')throw new HttpError(400,'A one-time reminder can be dismissed or recorded.');
  if(!goal.due)throw new HttpError(409,'Your next check-in is still ahead.');
  next={title,nextStep,schedule,timeZone,tone,...retainedOutcome,...retainedWorkoutHistory,status:schedule.type==='once'?'stopped':'active',lastCheckedAt:input.operation==='check'?now:goal.lastCheckedAt,nextDueAt:nextStudentGoalOccurrence(schedule,timeZone,now)};
 }else throw new HttpError(400,'Choose a study goal action.');
 if(goal.workspaceOnly)next.workspaceOnly=true;
 if(goal.commitment)next.commitment=goal.commitment;
 if(goal.deadlineSource)next.deadlineSource=goal.deadlineSource;
 const version=crypto.randomUUID(),payload=await seal(JSON.stringify(next),aad(grant,row.id));
 // Stop also revokes delivery; logging a check-in advances only a still-unclaimed
 // notification for that check-in. Keep the latest provider receipt in either case.
 const changeDelivery=next.status==='stopped'
  ?",'$.telegram.enabled',json('false'),'$.telegram.dueAt',NULL,'$.telegram.readyAt',NULL,'$.telegram.bindingVersion',NULL"
  :input.operation==='defer'
  ?", '$.telegram.attempts',0,'$.telegram.quietDueAt',NULL,'$.telegram.checkedPolicyVersion',NULL,'$.telegram.dueAt',CASE WHEN json_extract(data,'$.telegram.enabled')=1 THEN ? ELSE NULL END,'$.telegram.readyAt',CASE WHEN json_extract(data,'$.telegram.enabled')=1 THEN ? ELSE NULL END"
  :", '$.telegram.attempts',0,'$.telegram.dueAt',CASE WHEN json_extract(data,'$.telegram.enabled')=1 THEN MAX(COALESCE(json_extract(data,'$.telegram.dueAt'),0),?) ELSE NULL END, '$.telegram.readyAt',CASE WHEN json_extract(data,'$.telegram.enabled')=1 THEN MAX(COALESCE(json_extract(data,'$.telegram.readyAt'),0),?) ELSE NULL END";
 const scheduled=goal.telegram?changeDelivery:'';
 const nextTimes=goal.telegram&&next.status==='active'?[next.nextDueAt,next.nextDueAt]:[];
 const update=await db().prepare("UPDATE records SET data=json_set(data,'$.version',?,'$.payload',?"+scheduled+replyMark+"),updated_at=?"+where)
  .bind(version,payload,...nextTimes,...replyValues,now,...bindings).run();
 if(!update.meta.changes)throw new HttpError(409,'Your goal or access changed. Refresh your workspace.');
 return studyGoalView(grant,(await get(grant.scope,KIND,row.id))!,now);
}
