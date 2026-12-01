import {HttpError} from './auth';
import {exactReminderTime} from './commitment-conversation';
import {extractPastedStudentCommitment,literalPerson,type CommitmentFields,type CommitmentTime,exactCommitmentZone} from './student-commitment-capture';
import {confirmStudyGoal,reviewStudyGoal,studyGoalView,type StudentStudyGoal} from './student-study-goals';
import {studentReadBinding} from './student-google-calendar';
import {get,seal,unseal,type Data} from './store';
import {studentGmailContentEnabled,studentGrantCurrent,studentMutationGuard,studentStudyEnabled,type StudentGrant} from './student-workspace';
import {openStudentGmailCommitmentProof,verifyStudentGmailCommitmentProof} from './student-gmail-content';

const kind='student-study-goal';
const stale=()=>new HttpError(409,'The selected message, review or connection changed. Read the message and review the commitment again.');
const unavailable=()=>new HttpError(404,'Selected-message commitments are unavailable.');
const draftAad=(g:StudentGrant)=>g.scope+':gmail-body-commitment:draft';
const reviewAad=(g:StudentGrant)=>g.scope+':gmail-body-commitment:review';
type Draft={generation:string|null;proof:string;expires:number};
type ApprovedFields={task:string;person:string;personState:'named'|'none';date:string;time:string;timeZone:string;followUp?:CommitmentTime|null};
type Approval={generation:string|null;id:string;proof:string;studySelection:string;goalToken:string;expires:number};

async function allowed(g:StudentGrant){
 if(!studentStudyEnabled(g.actor)||!studentGmailContentEnabled(g.actor)||!await studentGrantCurrent(g))throw unavailable();
}
function exactKeys(input:Data,keys:string[]){if(Object.keys(input).some(key=>!keys.includes(key)))throw new HttpError(400,'Use only the selected message commitment fields.');}
function safeBody(text:string){
 if(new TextEncoder().encode(text).length>100000)throw new HttpError(422,'This message is too long to review as one commitment.');
 const lines=text.replace(/\r\n?/gu,'\n').split('\n'),included:string[]=[];
 for(const line of lines){
  const clean=line.trim();
  if(/^\s*>/u.test(line)||/^\s*(?:-{2,}\s*original message\s*-{2,}|begin forwarded message:|on .+ wrote:)\s*$/iu.test(clean)||/^\s*(?:from|sent|to|subject):\s/iu.test(clean)||/^--\s*$/u.test(line)||/^sent from my\b/iu.test(clean))break;
  included.push(line);
 }
 while(included.length&&/^(?:hi|hello|dear)(?:\s+[^,!:]{1,80})?[,!:]?$/iu.test(included[0].trim()))included.shift();
 const prose=included.join('\n').trim();
 if(!prose||new TextEncoder().encode(prose).length>6000)throw new HttpError(422,'Open a shorter message with one commitment to review.');
 return prose;
}
function candidate(header:{received:string},body:string,timeZone:string):CommitmentFields{
 const safe=safeBody(body),received=Date.parse(header.received);
 if(!Number.isFinite(received))throw stale();
 const explicit=/^(?:capture (?:a |my )?commitment\s*[:–-]|i (?:promised|told)\s)/iu.test(safe);
 const source=explicit?safe:'Capture a commitment: '+safe;
 let fields:CommitmentFields;
 try{fields=extractPastedStudentCommitment(source,timeZone,received);}catch{throw new HttpError(422,'Add a clear task before reviewing this commitment.');}
 const task=fields.task.trim();
 if(!task||task.length>120||/[\u0000-\u001f\u007f-\u009f]/u.test(task)||task!==task.replace(/\s+/gu,' ').trim())throw new HttpError(422,'Choose one clear task of up to 120 characters.');
 return {...fields,task,personState:fields.personState==='none'?'unresolved':fields.personState};
}
function timeFields(value:unknown):value is CommitmentTime{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const row=value as Record<string,unknown>;
 return Object.keys(row).length===3&&typeof row.date==='string'&&/^\d{4}-\d{2}-\d{2}$/u.test(row.date)&&typeof row.time==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(row.time)&&exactCommitmentZone(row.timeZone);
}
function validateFields(value:unknown):ApprovedFields{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new HttpError(400,'Review the selected message commitment fields.');
 const fields=value as Data;
 exactKeys(fields,['task','person','personState','date','time','timeZone','followUp']);
 if(typeof fields.task!=='string'||!fields.task.trim()||fields.task.trim()!==fields.task||fields.task.length>120||/[\r\n\u0000-\u001f\u007f-\u009f]/u.test(fields.task))throw new HttpError(400,'Enter one clear task of up to 120 characters.');
 if(fields.personState!=='named'&&fields.personState!=='none')throw new HttpError(400,'Choose a person or choose no person.');
 if(fields.personState==='named'&&!literalPerson(fields.person)||fields.personState==='none'&&fields.person!==''&&fields.person!==null)throw new HttpError(400,'Choose a literal person or no person.');
 if(typeof fields.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(fields.date)||typeof fields.time!=='string'||!/^\d{2}:\d{2}$/u.test(fields.time)||!exactCommitmentZone(fields.timeZone))throw new HttpError(400,'Choose a date, time and time zone for this private commitment.');
 if(fields.followUp!==undefined&&fields.followUp!==null&&!timeFields(fields.followUp))throw new HttpError(400,'Choose a valid optional follow-up time.');
 return {task:fields.task,person:fields.personState==='named'?fields.person as string:'',personState:fields.personState,date:fields.date,time:fields.time,timeZone:fields.timeZone,...(fields.followUp!==undefined?{followUp:fields.followUp as CommitmentTime|null}:{})};
}
function publicFields(goal:StudentStudyGoal):ApprovedFields{
 const person=goal.commitment?.person??'';
 const deadline=goal.commitment?.deadline,schedule=goal.schedule;
 return {task:goal.nextStep,person,personState:person?'named':'none',date:deadline?.date??(schedule.type==='once'?schedule.date:''),time:deadline?.time??(schedule.type==='once'?schedule.time:''),timeZone:deadline?.timeZone??goal.timeZone,...(goal.commitment?.followUp!==undefined?{followUp:goal.commitment.followUp}:{})};
}
async function unsealDraft(g:StudentGrant,value:unknown):Promise<Draft>{
 try{
  if(typeof value!=='string'||value.length>18000)throw stale();
  const result:unknown=JSON.parse(await unseal(value,draftAad(g)));
  if(!result||typeof result!=='object'||Array.isArray(result))throw stale();
  const draft=result as Draft;
  if(draft.generation!==g.generation||typeof draft.proof!=='string'||typeof draft.expires!=='number'||draft.expires<=Date.now())throw stale();
  return draft;
 }catch{throw stale();}
}
async function unsealApproval(g:StudentGrant,value:unknown):Promise<Approval>{
 try{
  if(typeof value!=='string'||value.length>24000)throw stale();
  const result:unknown=JSON.parse(await unseal(value,reviewAad(g)));
  if(!result||typeof result!=='object'||Array.isArray(result))throw stale();
  const approval=result as Approval;
  if(approval.generation!==g.generation||typeof approval.id!=='string'||typeof approval.proof!=='string'||typeof approval.studySelection!=='string'||typeof approval.goalToken!=='string'||typeof approval.expires!=='number')throw stale();
  return approval;
 }catch{throw stale();}
}
async function proofAndSource(g:StudentGrant,value:unknown){
 const proof=await openStudentGmailCommitmentProof(g,value);
 const source=await verifyStudentGmailCommitmentProof(g,proof);
 return {proof,source};
}
export async function gmailBodyCommitment(g:StudentGrant,input:Data){
 await allowed(g);
 if(input.operation==='draftBodyCommitment'){
  exactKeys(input,['operation','commitmentProof','timeZone']);
  if(!exactCommitmentZone(input.timeZone))throw new HttpError(400,'Choose a valid time zone.');
  const {proof,source}=await proofAndSource(g,input.commitmentProof);
  const fields=candidate(source.header,source.body,input.timeZone);
  const now=Date.now(),expires=Math.min(proof.expires,now+300000);
  if(expires<=now)throw stale();
  const draft:Draft={generation:g.generation,proof:String(input.commitmentProof),expires};
  return {phase:'draft' as const,header:source.header,fields,draftToken:await seal(JSON.stringify(draft),draftAad(g))};
 }
 if(input.operation==='reviewBodyCommitment'){
  exactKeys(input,['operation','draftToken','fields']);
  const draft=await unsealDraft(g,input.draftToken),fields=validateFields(input.fields);
  const {proof,source}=await proofAndSource(g,draft.proof);
  if(proof.expires<=Date.now()||draft.expires<=Date.now())throw stale();
  const approved=fields;
  const deadline={date:approved.date,time:approved.time,timeZone:approved.timeZone},followUp=approved.followUp??null;
  const deadlineAt=exactReminderTime(deadline.date,deadline.time,deadline.timeZone,Date.now());
  if(typeof deadlineAt==='string')throw new HttpError(400,'Choose a future commitment date and time.');
  const followUpAt=followUp?exactReminderTime(followUp.date,followUp.time,followUp.timeZone,Date.now()):null;
  if(typeof followUpAt==='string')throw new HttpError(400,'Choose a future optional follow-up time.');
  const id=crypto.randomUUID();
  const scheduled=followUp??deadline;
  const goal=await reviewStudyGoal(g,{title:approved.task,nextStep:approved.task,tone:'gentle',timeZone:scheduled.timeZone,schedule:{type:'once',date:scheduled.date,time:scheduled.time}},Date.now(),undefined,{person:approved.person||null,deadline,followUp},{id,gmailSource:proof.studySelection},true);
  const expires=Math.min(proof.expires,draft.expires,deadlineAt,goal.nextDueAt);
  if(expires<=Date.now())throw stale();
  const token=await seal(JSON.stringify({generation:g.generation,id,proof:draft.proof,studySelection:proof.studySelection,goalToken:goal.token,expires} satisfies Approval),reviewAad(g));
  return {phase:'review' as const,header:source.header,fields:approved,token,expires};
 }
 if(input.operation==='confirmBodyCommitment'){
  exactKeys(input,['operation','token','approved']);
  if(input.approved!==true)throw new HttpError(400,'Explicitly confirm the reviewed private commitment.');
  const approval=await unsealApproval(g,input.token);
  if(approval.expires<=Date.now()){
   const saved=await get(g.scope,kind,approval.id);
   if(saved?.appliedReview===approval.id&&saved.gmailOrigin===approval.studySelection){const view=await studyGoalView(g,saved,Date.now());return {phase:'saved' as const,id:view.id,fields:publicFields(view)};}
   throw stale();
  }
  const saved=await get(g.scope,kind,approval.id);
  if(saved?.appliedReview===approval.id&&saved.gmailOrigin===approval.studySelection){const view=await studyGoalView(g,saved,Date.now());return {phase:'saved' as const,id:view.id,fields:publicFields(view)};}
  const proof=await openStudentGmailCommitmentProof(g,approval.proof);
  if(proof.studySelection!==approval.studySelection)throw stale();
  const metadata={...g,readService:'gmail' as const},content={...g,readService:'gmail-content' as const};
  const [mailBinding,contentBinding]=await Promise.all([studentReadBinding(metadata,proof.metadataVersion),studentReadBinding(content,proof.version)]);
  if(mailBinding.sub!==contentBinding.sub)throw stale();
  const workspace=studentMutationGuard(g);
  const guard={sql:workspace.sql+mailBinding.sql+contentBinding.sql,bindings:[...workspace.bindings,...mailBinding.bindings,...contentBinding.bindings]};
  const validateOrigin=async()=>{await verifyStudentGmailCommitmentProof(g,proof);if(!studentStudyEnabled(g.actor)||!studentGmailContentEnabled(g.actor))throw stale();};
  try{
   const view=await confirmStudyGoal(g,approval.goalToken,Date.now(),guard,approval.expires,validateOrigin);
   if(view.id!==approval.id)throw stale();
   return {phase:'saved' as const,id:view.id,fields:publicFields(view)};
  }catch(error){
   const current=await get(g.scope,kind,approval.id);
   if(current?.appliedReview===approval.id&&current.gmailOrigin===approval.studySelection){const view=await studyGoalView(g,current,Date.now());return {phase:'saved' as const,id:view.id,fields:publicFields(view)};}
   throw error;
  }
 }
 throw new HttpError(400,'Choose a selected-message commitment action.');
}
