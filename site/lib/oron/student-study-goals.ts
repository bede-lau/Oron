import {validateGoalFields} from './accountability';
import {HttpError} from './auth';
import {nextOccurrence,type GoalRunSourcePath} from './jobs';
import {db,get,list,seal,unseal,type Data,type RecordItem} from './store';
import {studentMutationGuard,studentStudyEnabled,type StudentGrant} from './student-workspace';

const KIND='student-study-goal';
const LIMIT=100;
type Fields=ReturnType<typeof validateGoalFields>;
type Proposal={id:string;fields:Fields;generation:string|null;expires:number;nextDueAt:number};
type Saved=Fields&{nextDueAt:number|null;lastCheckedAt:number|null;status:'active'|'stopped'};
export type StudentCheckinReceipt={status:'sent'|'failed'|'uncertain'|'missed';at:number;scheduledFor:number;sourcePath:GoalRunSourcePath;messageId?:number};
export type StudentNotification={enabled:boolean;bindingVersion?:string;dueAt:number|null;readyAt:number|null;attempts:number;latest?:StudentCheckinReceipt & {attemptId:string;bindingVersion:string;goalVersion:string;replyUpdateId?:number;replyOperation?:string}};
export type StudentStudyGoal=Saved&{id:string;version:string;due:boolean;telegram?:{enabled:boolean;nextAt:number|null;latest?:StudentCheckinReceipt}};
export type StudyGoalReview={fields:Fields;token:string;nextDueAt:number};
const aad=(grant:StudentGrant,purpose:string)=>grant.scope+':study-goal:'+purpose;

function requireGoalAccess(grant:StudentGrant){
 if(!studentStudyEnabled(grant.actor))throw new HttpError(404,'Student study goals unavailable.');
}
function mutationGuard(grant:StudentGrant){
 requireGoalAccess(grant);
 return studentMutationGuard(grant);
}

export async function studyGoalView(grant:StudentGrant,row:RecordItem,now:number):Promise<StudentStudyGoal>{
 const stored:Saved=JSON.parse(await unseal(String(row.payload),aad(grant,row.id)));
 const notification=row.telegram as StudentNotification|undefined;
 const latest=notification?.latest;
 const receipt=latest?{status:latest.status,at:latest.at,scheduledFor:latest.scheduledFor,sourcePath:latest.sourcePath,...(latest.messageId?{messageId:latest.messageId}:{})}:undefined;
 return {...stored,id:row.id,version:String(row.version),due:stored.nextDueAt!==null&&stored.nextDueAt<=now,
  ...(notification?{telegram:{enabled:notification.enabled,nextAt:notification.readyAt,latest:receipt}}:{})};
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
export async function reviewStudyGoal(grant:StudentGrant,input:Data,now=Date.now()):Promise<StudyGoalReview>{
 requireGoalAccess(grant);
 if(typeof input.timeZone!=='string' || !input.timeZone.trim())throw new HttpError(400,'Choose a time zone for your check-in.');
 const fields=validateGoalFields(input,input.timeZone);
 const nextDueAt=nextOccurrence(fields.schedule,fields.timeZone,now);
 if(nextDueAt===null)throw new HttpError(400,'Choose a daily or weekly check-in.');
 const proposal:Proposal={id:crypto.randomUUID(),fields,nextDueAt,generation:grant.generation,expires:now+10*60_000};
 return {fields,nextDueAt,token:await seal(JSON.stringify(proposal),aad(grant,'review'))};
}
export async function confirmStudyGoal(grant:StudentGrant,token:unknown,now=Date.now(), originGuard?:ReturnType<typeof studentMutationGuard>){
 requireGoalAccess(grant);
 if(typeof token!=='string'||token.length>8000)throw new HttpError(400,'Review the goal before saving.');
 let proposal:Proposal;
 try{proposal=JSON.parse(await unseal(token,aad(grant,'review')));}
 catch{throw new HttpError(409,'Review the goal again in your workspace.');}
 if(proposal.generation!==grant.generation)throw new HttpError(409,'Workspace access changed. Review the goal again.');
 const existing=await get(grant.scope,KIND,proposal.id);
 if(existing)return studyGoalView(grant,existing,now);
 if(proposal.expires<=now)throw new HttpError(409,'The review expired. Review your goal again.');
 const saved:Saved={...proposal.fields,nextDueAt:proposal.nextDueAt,lastCheckedAt:null,status:'active'};
 const version=crypto.randomUUID(),payload=await seal(JSON.stringify(saved),aad(grant,proposal.id)),guard=mutationGuard(grant);
 await db().prepare(`INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at)
  SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?)<?${guard.sql}${originGuard?.sql??''}`)
  .bind(proposal.id,grant.scope,KIND,JSON.stringify({version,payload}),now,now,grant.scope,KIND,LIMIT,...guard.bindings,...(originGuard?.bindings??[])).run();
 const row=await get(grant.scope,KIND,proposal.id);
 if(!row)throw new HttpError(409,'Access changed or your workspace has reached its 100-goal limit.');
 return studyGoalView(grant,row,now);
}
type ReplyFence={sql:string;bindings:(string|number|null)[];updateId:number};
export async function changeStudyGoal(grant:StudentGrant,input:Data,now=Date.now(),replyFence?:ReplyFence){
 requireGoalAccess(grant);
 if(typeof input.id!=='string'||typeof input.version!=='string')throw new HttpError(400,'Choose a current study goal.');
 const row=await get(grant.scope,KIND,input.id);
 if(!row || row.version!==input.version)throw new HttpError(409,'Your goal changed. Refresh your workspace.');
 const goal=await studyGoalView(grant,row,now);
 const guard=mutationGuard(grant);
 const where=" WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.version')=?"+guard.sql+(replyFence?.sql??'');
 const bindings=[row.id,grant.scope,KIND,input.version,...guard.bindings,...(replyFence?.bindings??[])];
 const replyMark=replyFence?",'$.telegram.latest.replyUpdateId',?,'$.telegram.latest.replyOperation',?":'';
 const replyValues=replyFence?[replyFence.updateId,input.operation]:[];
 if(input.operation==='remove'){
  if(goal.status!=='stopped')throw new HttpError(409,'Stop the goal before removing it.');
  // Keep only an empty ID marker so retrying a confirmed review cannot recreate removed private text.
  const result=await db().prepare("UPDATE records SET kind='student-study-goal-removed',data='{}',updated_at=?"+where).bind(now,...bindings).run();
  if(!result.meta.changes)throw new HttpError(409,'Your goal or access changed. Refresh your workspace.');
  return {removed:true};
 }
 if(goal.status!=='active')throw new HttpError(409,'This study goal is stopped.');
 if(input.operation==='enableTelegram'||input.operation==='pauseTelegram'){
  const enable=input.operation==='enableTelegram';
  const {studentDeliveryBinding,studentDeliveryGuard}=await import('./student-telegram');
  const binding=enable?await studentDeliveryBinding(grant):null;
  if(enable&&!binding)throw new HttpError(409,'Link your own Telegram chat before enabling this goal.');
  if(!enable&&!goal.telegram?.enabled)throw new HttpError(409,'Telegram check-ins are already paused.');
  const channelGuard=binding?studentDeliveryGuard(grant,binding):{sql:'',bindings:[]};
  const nextDue=enable?nextOccurrence(goal.schedule,goal.timeZone,now):null;
  const version=crypto.randomUUID();
  // Patch only consent fields so a concurrently completed receipt survives a pause.
  const changed=await db().prepare(`UPDATE records SET data=json_set(data,'$.version',?,'$.telegram.enabled',json(?),'$.telegram.bindingVersion',?,
   '$.telegram.dueAt',?,'$.telegram.readyAt',?,'$.telegram.attempts',0${replyMark}),updated_at=?`+where+channelGuard.sql)
   .bind(version,JSON.stringify(enable),binding?.version??null,nextDue,nextDue,...replyValues,now,...bindings,...channelGuard.bindings).run();
  if(!changed.meta.changes)throw new HttpError(409,'Your goal or Telegram link changed. Refresh your workspace.');
  return studyGoalView(grant,(await get(grant.scope,KIND,row.id))!,now);
 }
 const {title,nextStep,schedule,timeZone,tone}=goal;
 let next:Saved;
 if(input.operation==='stop')next={title,nextStep,schedule,timeZone,tone,status:'stopped',lastCheckedAt:goal.lastCheckedAt,nextDueAt:null};
 else if(input.operation==='check'){
  if(!goal.due)throw new HttpError(409,'Your next check-in is still ahead.');
  next={title,nextStep,schedule,timeZone,tone,status:'active',lastCheckedAt:now,nextDueAt:nextOccurrence(schedule,timeZone,now)};
 }else throw new HttpError(400,'Choose a study goal action.');
 const version=crypto.randomUUID(),payload=await seal(JSON.stringify(next),aad(grant,row.id));
 // Stop also revokes delivery; logging a check-in advances only a still-unclaimed
 // notification for that check-in. Keep the latest provider receipt in either case.
 const changeDelivery=input.operation==='stop'
  ?",'$.telegram.enabled',json('false'),'$.telegram.dueAt',NULL,'$.telegram.readyAt',NULL,'$.telegram.bindingVersion',NULL"
  :", '$.telegram.attempts',0,'$.telegram.dueAt',CASE WHEN json_extract(data,'$.telegram.enabled')=1 THEN MAX(COALESCE(json_extract(data,'$.telegram.dueAt'),0),?) ELSE NULL END, '$.telegram.readyAt',CASE WHEN json_extract(data,'$.telegram.enabled')=1 THEN MAX(COALESCE(json_extract(data,'$.telegram.readyAt'),0),?) ELSE NULL END";
 const scheduled=goal.telegram?changeDelivery:'';
 const nextTimes=goal.telegram&&input.operation==='check'?[next.nextDueAt,next.nextDueAt]:[];
 const update=await db().prepare("UPDATE records SET data=json_set(data,'$.version',?,'$.payload',?"+scheduled+replyMark+"),updated_at=?"+where)
  .bind(version,payload,...nextTimes,...replyValues,now,...bindings).run();
 if(!update.meta.changes)throw new HttpError(409,'Your goal or access changed. Refresh your workspace.');
 return studyGoalView(grant,(await get(grant.scope,KIND,row.id))!,now);
}
