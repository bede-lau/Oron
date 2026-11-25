import {validateGoalFields} from './accountability';
import {HttpError} from './auth';
import {nextOccurrence} from './jobs';
import {db,get,list,seal,unseal,type Data,type RecordItem} from './store';
import {studentMutationGuard,studentStudyEnabled,type StudentGrant} from './student-workspace';

const KIND='student-study-goal';
const LIMIT=100;
type Fields=ReturnType<typeof validateGoalFields>;
type Proposal={id:string;fields:Fields;generation:string|null;expires:number;nextDueAt:number};
type Saved=Fields&{nextDueAt:number|null;lastCheckedAt:number|null;status:'active'|'stopped'};
export type StudentStudyGoal=Saved&{id:string;version:string;due:boolean};
export type StudyGoalReview={fields:Fields;token:string;nextDueAt:number};
const aad=(grant:StudentGrant,purpose:string)=>grant.scope+':study-goal:'+purpose;

function requireGoalAccess(grant:StudentGrant){
 if(!studentStudyEnabled(grant.actor))throw new HttpError(404,'Student study goals unavailable.');
}
function mutationGuard(grant:StudentGrant){
 requireGoalAccess(grant);
 return studentMutationGuard(grant);
}

async function view(grant:StudentGrant,row:RecordItem,now:number):Promise<StudentStudyGoal>{
 const stored:Saved=JSON.parse(await unseal(String(row.payload),aad(grant,row.id)));
 return {...stored,id:row.id,version:String(row.version),due:stored.nextDueAt!==null&&stored.nextDueAt<=now};
}
export async function studentStudyGoals(grant:StudentGrant,now=Date.now()){
 requireGoalAccess(grant);
 return Promise.all((await list(grant.scope,KIND,LIMIT)).map(row=>view(grant,row,now)));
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
export async function confirmStudyGoal(grant:StudentGrant,token:unknown,now=Date.now()){
 requireGoalAccess(grant);
 if(typeof token!=='string'||token.length>8000)throw new HttpError(400,'Review the goal before saving.');
 let proposal:Proposal;
 try{proposal=JSON.parse(await unseal(token,aad(grant,'review')));}
 catch{throw new HttpError(409,'Review the goal again in your workspace.');}
 if(proposal.generation!==grant.generation)throw new HttpError(409,'Workspace access changed. Review the goal again.');
 const existing=await get(grant.scope,KIND,proposal.id);
 if(existing)return view(grant,existing,now);
 if(proposal.expires<=now)throw new HttpError(409,'The review expired. Review your goal again.');
 const saved:Saved={...proposal.fields,nextDueAt:proposal.nextDueAt,lastCheckedAt:null,status:'active'};
 const version=crypto.randomUUID(),payload=await seal(JSON.stringify(saved),aad(grant,proposal.id)),guard=mutationGuard(grant);
 await db().prepare(`INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at)
  SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?)<?${guard.sql}`)
  .bind(proposal.id,grant.scope,KIND,JSON.stringify({version,payload}),now,now,grant.scope,KIND,LIMIT,...guard.bindings).run();
 const row=await get(grant.scope,KIND,proposal.id);
 if(!row)throw new HttpError(409,'Access changed or your workspace has reached its 100-goal limit.');
 return view(grant,row,now);
}
export async function changeStudyGoal(grant:StudentGrant,input:Data,now=Date.now()){
 requireGoalAccess(grant);
 if(typeof input.id!=='string'||typeof input.version!=='string')throw new HttpError(400,'Choose a current study goal.');
 const row=await get(grant.scope,KIND,input.id);
 if(!row || row.version!==input.version)throw new HttpError(409,'Your goal changed. Refresh your workspace.');
 const goal=await view(grant,row,now);
 const guard=mutationGuard(grant);
 const where=" WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.version')=?"+guard.sql;
 const bindings=[row.id,grant.scope,KIND,input.version,...guard.bindings];
 if(input.operation==='remove'){
  if(goal.status!=='stopped')throw new HttpError(409,'Stop the goal before removing it.');
  // Keep only an empty ID marker so retrying a confirmed review cannot recreate removed private text.
  const result=await db().prepare("UPDATE records SET kind='student-study-goal-removed',data='{}',updated_at=?"+where).bind(now,...bindings).run();
  if(!result.meta.changes)throw new HttpError(409,'Your goal or access changed. Refresh your workspace.');
  return {removed:true};
 }
 if(goal.status!=='active')throw new HttpError(409,'This study goal is stopped.');
 const {title,nextStep,schedule,timeZone,tone}=goal;
 let next:Saved;
 if(input.operation==='stop')next={title,nextStep,schedule,timeZone,tone,status:'stopped',lastCheckedAt:goal.lastCheckedAt,nextDueAt:null};
 else if(input.operation==='check'){
  if(!goal.due)throw new HttpError(409,'Your next check-in is still ahead.');
  next={title,nextStep,schedule,timeZone,tone,status:'active',lastCheckedAt:now,nextDueAt:nextOccurrence(schedule,timeZone,now)};
 }else throw new HttpError(400,'Choose a study goal action.');
 const version=crypto.randomUUID(),payload=await seal(JSON.stringify(next),aad(grant,row.id));
 const update=await db().prepare('UPDATE records SET data=?,updated_at=?'+where)
  .bind(JSON.stringify({version,payload}),now,...bindings).run();
 if(!update.meta.changes)throw new HttpError(409,'Your goal or access changed. Refresh your workspace.');
 return {...next,id:row.id,version,due:false};
}
