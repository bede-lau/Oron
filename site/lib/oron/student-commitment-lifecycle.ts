import {HttpError} from './auth';
import {exactReminderTime} from './commitment-conversation';
import {validTimeZone,zonedTimeToUtc} from './schedule-time';
import {literalPerson,type CommitmentFields,type PublicDeadlineEvidence} from './student-commitment-capture';
import {studyGoalView,type StudentStudyGoal} from './student-study-goals';
import {studentGrantCurrent,studentMutationGuard,type StudentGrant} from './student-workspace';
import {db,get,keyGet,seal,unseal,type Data} from './store';

type Action='edit'|'complete'|'dismiss'|'forget';
export type CommitmentItem={id:string;version:string;gmailSource?:true;noticeSource?:StudentStudyGoal['deadlineSource'];source?:PublicDeadlineEvidence;fields:CommitmentFields;deadlineAt:number;overdue:boolean;status:'Unfinished'|'Completed'|'Dismissed'};
export type CommitmentChangeReview={id:string;version:string;review:string;token:string;action:Action;fields:CommitmentFields};
type Draft={version:string;action:Action;fields:CommitmentFields;at:number|null;expires:number;generation:string|null;invitation?:string};
const kind='student-study-goal',removed=kind+'-removed';
const stale=()=>new HttpError(409,'This commitment or its review changed. Refresh your day and review it again.');
const reviewContext=(g:StudentGrant,id:string,review:string)=>g.invitation?JSON.stringify(['student-commitment-review-v2',g.scope,id,review,g.invitation,g.generation]):g.scope+':commitment-review:'+id+review;
export const studentReminderCursorContext=(g:StudentGrant,key:string,channel:string)=>g.invitation?JSON.stringify([key,g.generation,channel,g.invitation]):JSON.stringify([key,g.generation,channel]);

export function commitmentItem(g:StudentStudyGoal,now=Date.now()):CommitmentItem|null{
 if(!g.commitment||g.schedule.type!=='once')return null;
 const deadline=g.commitment.deadline??{date:g.schedule.date,time:g.schedule.time,timeZone:g.timeZone};
 const deadlineAt=zonedTimeToUtc(deadline.date,deadline.time,deadline.timeZone);
 return {id:g.id,version:g.version,...(g.deadlineSource?{noticeSource:g.deadlineSource}:{}),...(g.hasGmailSource?{gmailSource:true as const}:{}),...(g.commitment.source?{source:g.commitment.source}:{}),deadlineAt,overdue:g.status==='active'&&deadlineAt<now,status:g.status==='active'?'Unfinished':g.lastCheckedAt!==null?'Completed':'Dismissed',
  fields:{task:g.title,person:g.commitment.person??'',personState:g.commitment.person?'named':'none',...deadline,...(g.commitment.followUp!==undefined?{followUp:g.commitment.followUp}:{})}};
}
export function validateStudentCommitmentFields(value:unknown):CommitmentFields{
 if(!value||typeof value!=='object')throw new HttpError(400,'Review your commitment details.');
 const {task,person,personState,date,time,timeZone,followUp}=value as CommitmentFields;
 if(typeof task!=='string'||!task.trim()||task.trim().length>120||/[\u0000-\u001f\u007f]/u.test(task)||!(
  personState==='named'&&literalPerson(person)||personState==='none'&&person==='')||
  typeof date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(date)||typeof time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||!validTimeZone(timeZone))
  throw new HttpError(400,'Check the task, literal name or no person, and exact deadline.');
 if(followUp!==undefined&&followUp!==null&&(!followUp||typeof followUp!=='object'||typeof followUp.date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(followUp.date)||typeof followUp.time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(followUp.time)||!validTimeZone(followUp.timeZone)||Object.keys(followUp).some(k=>!['date','time','timeZone'].includes(k))))throw new HttpError(400,'Check the follow-up date, time and time zone.');
 const cleanFollowUp=followUp==null?followUp:{date:followUp.date,time:followUp.time,timeZone:followUp.timeZone};
 return {task:task.trim(),person,personState,date,time,timeZone,...(cleanFollowUp!==undefined?{followUp:cleanFollowUp}:{})};
}
export async function reviewCommitmentChange(g:StudentGrant,input:Data,now=Date.now()):Promise<CommitmentChangeReview>{
 const {id,version,action}=input;
 if(typeof id!=='string'||typeof version!=='string'||!['edit','complete','dismiss','forget'].includes(action))throw new HttpError(400,'Choose a commitment action.');
 const row=await get(g.scope,kind,id);
 if(!row||row.version!==version)throw stale();
 const goal=await studyGoalView(g,row,now),item=commitmentItem(goal);
 if(!item||action!=='forget'&&item.status!=='Unfinished')throw stale();
 const edited=action==='edit'?validateStudentCommitmentFields(input.fields):item.fields;
 const fields=action==='edit'&&edited.followUp===undefined&&item.fields.followUp!==undefined?{...edited,followUp:item.fields.followUp}:edited;
 let at=goal.nextDueAt;
 if(action==='edit'){
  const changedDeadline=fields.date!==item.fields.date||fields.time!==item.fields.time||fields.timeZone!==item.fields.timeZone;
  if(changedDeadline){const checked=exactReminderTime(fields.date,fields.time,fields.timeZone,now);if(typeof checked==='string')throw new HttpError(400,checked);}
  const next=fields.followUp===undefined?{date:fields.date,time:fields.time,timeZone:fields.timeZone}:fields.followUp;
  const previous=item.fields.followUp===undefined?{date:item.fields.date,time:item.fields.time,timeZone:item.fields.timeZone}:item.fields.followUp;
  if(JSON.stringify(next)!==JSON.stringify(previous)){
   if(next===null)at=null;else {const checked=exactReminderTime(next.date,next.time,next.timeZone,now);if(typeof checked==='string')throw new HttpError(400,checked);at=checked;}
  }
 }
 const review=crypto.randomUUID(),guard=studentMutationGuard(g);
 const draft:Draft={version,fields,at,action,generation:g.generation,expires:now+600_000,...(g.invitation?{invitation:g.invitation}:{})};
 const encrypted=await seal(JSON.stringify(draft),reviewContext(g,id,review));
 const result=await db().prepare("UPDATE records SET data=json_set(data,'$.commitmentReview',?) WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=? AND ?>round(unixepoch('subsec')*1000)"+guard.sql)
  .bind(review,g.scope,kind,id,version,draft.expires,...guard.bindings).run();
 if(!result.meta.changes)throw stale();
 return {id,version,review,token:encrypted,action,fields};
}
export async function confirmCommitmentChange(g:StudentGrant,input:Data,now=Date.now()){
 const {id,version,review,token}=input;
 if(typeof id!=='string'||typeof version!=='string'||typeof review!=='string'||typeof token!=='string'||token.length>8000)throw stale();
 if(!await studentGrantCurrent(g))throw stale();
 let draft:Draft;
 try{draft=JSON.parse(await unseal(token,reviewContext(g,id,review)));}catch{throw stale();}
 if(draft.version!==version||draft.generation!==g.generation||draft.invitation!==g.invitation)throw stale();
 const accepted=async()=>[await get(g.scope,kind,id),await get(g.scope,removed,id)].some(row=>row?.commitmentReceipt===review&&row.receiptGeneration===g.generation&&row.receiptInvitation===g.invitation);
 const row=await get(g.scope,kind,id);
 // An exact retry may acknowledge a completed action after the preview expires.
 if(!row||row.commitmentReview!==review||row.version!==version||draft.expires<=now){if(await accepted())return {saved:true};throw stale();}
 const goal=await studyGoalView(g,row,now),current=commitmentItem(goal);
 if(!current)throw stale();
 const {fields,action}=draft,guard=studentMutationGuard(g),receipt={commitmentReceipt:review,receiptGeneration:g.generation,...(g.invitation?{receiptInvitation:g.invitation}:{})};
 let resultData:Data=receipt;
 if(action!=='forget'){
  const active=action==='edit';
  const chosen=fields.followUp??{date:fields.date,time:fields.time,timeZone:fields.timeZone};
  const saved={...(goal.deadlineSource?{deadlineSource:goal.deadlineSource,workspaceOnly:true}:{}),title:fields.task,nextStep:fields.task,timeZone:chosen.timeZone,tone:goal.tone,schedule:{type:'once',date:chosen.date,time:chosen.time},
   commitment:{person:fields.personState==='named'?fields.person:null,...(fields.followUp!==undefined?{deadline:{date:fields.date,time:fields.time,timeZone:fields.timeZone},followUp:fields.followUp}:{}),...(goal.commitment?.source?{source:goal.commitment.source}:{})},status:active?'active':'stopped',lastCheckedAt:action==='complete'?now:null,nextDueAt:active?draft.at:null};
  resultData={...receipt,...(typeof row.gmailOrigin==='string'?{gmailOrigin:row.gmailOrigin}:{}),version:crypto.randomUUID(),payload:await seal(JSON.stringify(saved),g.scope+':study-goal:'+id),telegram:null};
 }
 // Older browser reschedule reviews were encrypted without a queryable target ID.
 const cursor='student-reminder-chat:web:'+g.scope,raw=await keyGet(cursor);
 let legacy:string|null=null,old:Record<string,unknown>|null=null;
 if(raw){
  try{old=JSON.parse(raw) as Record<string,unknown>;}catch{legacy=raw;}
  if(old)try{
   if(old.invitation===g.invitation&&old.generation===g.generation&&action==='forget'&&!old.sealed&&!old.targetId&&old.savedVersion)legacy=raw;
   else if(old.invitation===g.invitation&&old.sealed&&!old.targetId&&old.generation===g.generation&&typeof old.sealed==='string'){
    const pending=JSON.parse(await unseal(old.sealed,studentReminderCursorContext(g,cursor,'web')));
    if(pending.target?.id===id)legacy=raw;
    else if(action==='forget'&&pending.commitmentFields&&pending.token){
     const original=JSON.parse(await unseal(pending.token,g.scope+':study-goal:review'));
     if(original.id===id)legacy=raw;
    }
   }
  }catch{
   // Only the exact matching grant context owns this unreadable legacy cursor.
   if(old&&old.invitation===g.invitation&&old.generation===g.generation&&typeof old.sealed==='string')legacy=raw;
  }
 }
 const writeAt=Math.max(now,Date.now());
 const deadlineChanged=fields.date!==current.fields.date||fields.time!==current.fields.time||fields.timeZone!==current.fields.timeZone;
 const writeDeadline=Math.min(draft.expires,...(action==='edit'&&deadlineChanged?[zonedTimeToUtc(fields.date,fields.time,fields.timeZone)]:[]),...(action==='edit'&&draft.at!==null&&draft.at!==goal.nextDueAt?[draft.at]:[]));
 if(writeDeadline<=writeAt){
  if(await accepted())return {saved:true};
  throw stale();
 }
 const changed=await db().batch([
  db().prepare("UPDATE records SET kind=?,data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=? AND json_extract(data,'$.commitmentReview')=? AND ?>round(unixepoch('subsec')*1000)"+guard.sql)
   .bind(action==='forget'?removed:kind,JSON.stringify(resultData),writeAt,g.scope,kind,id,version,review,writeDeadline,...guard.bindings),
  db().prepare("DELETE FROM keys WHERE key=? AND (value=? OR CASE WHEN json_valid(value) THEN json_extract(value,'$.targetId') END=?) AND EXISTS (SELECT 1 FROM records WHERE owner=? AND id=? AND json_extract(data,'$.commitmentReceipt')=? AND json_extract(data,'$.receiptGeneration') IS ? AND json_extract(data,'$.receiptInvitation') IS ?)"+guard.sql)
   .bind(cursor,legacy,id,g.scope,id,review,g.generation,g.invitation??null,...guard.bindings),
 ]);
 if(!changed[0].meta.changes&&!await accepted())throw stale();
 return {saved:true};
}
