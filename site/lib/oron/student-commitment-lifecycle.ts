import {HttpError} from './auth';
import {exactReminderTime} from './commitment-conversation';
import {validTimeZone} from './schedule-time';
import {literalPerson,type CommitmentFields} from './student-commitment-capture';
import {studyGoalView,type StudentStudyGoal} from './student-study-goals';
import {studentMutationGuard,type StudentGrant} from './student-workspace';
import {db,get,keyGet,seal,unseal,type Data} from './store';

type Action='edit'|'complete'|'dismiss'|'forget';
export type CommitmentItem={id:string;version:string;gmailSource?:true;fields:CommitmentFields;status:'Unfinished'|'Completed'|'Dismissed'};
export type CommitmentChangeReview={id:string;version:string;review:string;token:string;action:Action;fields:CommitmentFields};
type Draft={version:string;action:Action;fields:CommitmentFields;at:number;expires:number;generation:string|null};
const kind='student-study-goal',removed=kind+'-removed';
const stale=()=>new HttpError(409,'This commitment or its review changed. Refresh your day and review it again.');

export function commitmentItem(g:StudentStudyGoal):CommitmentItem|null{
 if(!g.commitment||g.schedule.type!=='once')return null;
 return {id:g.id,version:g.version,...(g.hasGmailSource?{gmailSource:true as const}:{}),status:g.status==='active'?'Unfinished':g.lastCheckedAt!==null?'Completed':'Dismissed',
  fields:{task:g.title,person:g.commitment.person??'',personState:g.commitment.person?'named':'none',date:g.schedule.date,time:g.schedule.time,timeZone:g.timeZone}};
}
function cleanEdit(value:unknown):CommitmentFields{
 if(!value||typeof value!=='object')throw new HttpError(400,'Review your commitment details.');
 const {task,person,personState,date,time,timeZone}=value as CommitmentFields;
 if(typeof task!=='string'||!task.trim()||task.trim().length>120||/[\u0000-\u001f\u007f]/u.test(task)||!(
  personState==='named'&&literalPerson(person)||personState==='none'&&person==='')||
  typeof date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(date)||typeof time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||!validTimeZone(timeZone))
  throw new HttpError(400,'Check the task, literal name or no person, and exact deadline.');
 return {task:task.trim(),person,personState,date,time,timeZone};
}
export async function reviewCommitmentChange(g:StudentGrant,input:Data,now=Date.now()):Promise<CommitmentChangeReview>{
 const {id,version,action}=input;
 if(typeof id!=='string'||typeof version!=='string'||!['edit','complete','dismiss','forget'].includes(action))throw new HttpError(400,'Choose a commitment action.');
 const row=await get(g.scope,kind,id);
 if(!row||row.version!==version)throw stale();
 const goal=await studyGoalView(g,row,now),item=commitmentItem(goal);
 if(!item||action!=='forget'&&item.status!=='Unfinished')throw stale();
 const fields=action==='edit'?cleanEdit(input.fields):item.fields;
 let at=goal.nextDueAt??0;
 if(action==='edit'&&(fields.date!==item.fields.date||fields.time!==item.fields.time||fields.timeZone!==item.fields.timeZone)){
  const checked=exactReminderTime(fields.date,fields.time,fields.timeZone,now);
  if(typeof checked==='string')throw new HttpError(400,checked);
  at=checked;
 }
 const review=crypto.randomUUID(),guard=studentMutationGuard(g);
 const draft:Draft={version,fields,at,action,generation:g.generation,expires:now+600_000};
 const encrypted=await seal(JSON.stringify(draft),g.scope+':commitment-review:'+id+review);
 const result=await db().prepare("UPDATE records SET data=json_set(data,'$.commitmentReview',?) WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=?"+guard.sql)
  .bind(review,g.scope,kind,id,version,...guard.bindings).run();
 if(!result.meta.changes)throw stale();
 return {id,version,review,token:encrypted,action,fields};
}
export async function confirmCommitmentChange(g:StudentGrant,input:Data,now=Date.now()){
 const {id,version,review,token}=input;
 if(typeof id!=='string'||typeof version!=='string'||typeof review!=='string'||typeof token!=='string'||token.length>8000)throw stale();
 let draft:Draft;
 try{draft=JSON.parse(await unseal(token,g.scope+':commitment-review:'+id+review));}catch{throw stale();}
 if(draft.version!==version||draft.generation!==g.generation)throw stale();
 const accepted=async()=>[await get(g.scope,kind,id),await get(g.scope,removed,id)].some(row=>row?.commitmentReceipt===review&&row.receiptGeneration===g.generation);
 const row=await get(g.scope,kind,id);
 // An exact retry may acknowledge a completed action after the preview expires.
 if(!row||row.commitmentReview!==review||row.version!==version||draft.expires<=now){if(await accepted())return {saved:true};throw stale();}
 const goal=await studyGoalView(g,row,now),current=commitmentItem(goal);
 if(!current)throw stale();
 const {fields,action}=draft,guard=studentMutationGuard(g),receipt={commitmentReceipt:review,receiptGeneration:g.generation};
 let resultData:Data=receipt;
 if(action!=='forget'){
  const active=action==='edit';
  const saved={title:fields.task,nextStep:fields.task,timeZone:fields.timeZone,tone:goal.tone,schedule:{type:'once',date:fields.date,time:fields.time},
   commitment:{person:fields.personState==='named'?fields.person:null},status:active?'active':'stopped',lastCheckedAt:action==='complete'?now:null,nextDueAt:active?draft.at:null};
  resultData={...receipt,...(typeof row.gmailOrigin==='string'?{gmailOrigin:row.gmailOrigin}:{}),version:crypto.randomUUID(),payload:await seal(JSON.stringify(saved),g.scope+':study-goal:'+id),telegram:null};
 }
 // Older browser reschedule reviews were encrypted without a queryable target ID.
 const cursor='student-reminder-chat:web:'+g.scope,raw=await keyGet(cursor);
 let legacy:string|null=null;
 if(raw)try{
  const old=JSON.parse(raw);
  if(action==='forget'&&!old.sealed&&!old.targetId&&old.savedVersion)legacy=raw;
  else if(old.sealed&&!old.targetId&&old.generation===g.generation){
   const pending=JSON.parse(await unseal(old.sealed,JSON.stringify([cursor,g.generation,'web'])));
   if(pending.target?.id===id)legacy=raw;
   else if(action==='forget'&&pending.commitmentFields&&pending.token){
    const original=JSON.parse(await unseal(pending.token,g.scope+':study-goal:review'));
    if(original.id===id)legacy=raw;
   }
  }
 }catch{
  // An unreadable draft belongs to this workspace and cannot be resumed. Only
  // invalidate that exact cursor so a new draft in another tab survives.
  legacy=raw;
 }
 const writeAt=Math.max(now,Date.now());
 if(draft.expires<=writeAt||(action==='edit'&&draft.at!==goal.nextDueAt&&draft.at<=writeAt)){
  if(await accepted())return {saved:true};
  throw stale();
 }
 const changed=await db().batch([
  db().prepare("UPDATE records SET kind=?,data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=? AND json_extract(data,'$.commitmentReview')=?"+guard.sql)
   .bind(action==='forget'?removed:kind,JSON.stringify(resultData),writeAt,g.scope,kind,id,version,review,...guard.bindings),
  db().prepare("DELETE FROM keys WHERE key=? AND (value=? OR CASE WHEN json_valid(value) THEN json_extract(value,'$.targetId') END=?) AND EXISTS (SELECT 1 FROM records WHERE owner=? AND id=? AND json_extract(data,'$.commitmentReceipt')=?)"+guard.sql)
   .bind(cursor,legacy,id,g.scope,id,review,...guard.bindings),
 ]);
 if(!changed[0].meta.changes&&!await accepted())throw stale();
 return {saved:true};
}
