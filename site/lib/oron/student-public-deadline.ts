import {HttpError} from './auth';
import {exactReminderTime} from './commitment-conversation';
import {reserveMonitorRead} from './monitor-limits';
import type {CommitmentFields,PublicDeadlineEvidence} from './student-commitment-capture';
import {validateStudentCommitmentFields} from './student-commitment-lifecycle';
import {publicDeadlineUrl,readPublicDeadlineSource} from './student-public-deadline-source';
import {confirmStudyGoal,reviewStudyGoal} from './student-study-goals';
import {studentGrantCurrent,studentMutationGuard,studentStudyGrantEnabled,type StudentGrant} from './student-workspace';
import {db,keyGet,seal,unseal,type Data} from './store';

type Snapshot=Awaited<ReturnType<typeof readPublicDeadlineSource>>;
type SourceTicket={kind:'source';capture:string;expires:number;snapshot:Snapshot};
type ApprovalTicket={kind:'approval';capture:string;expires:number;approval:string;goalToken:string};
type Ticket=SourceTicket|ApprovalTicket;
type Cursor={capture:string;expires:number;approval?:string};
export type PublicDeadlineRead=Snapshot&{token:string};
export type PublicDeadlineReview={fields:CommitmentFields;source:PublicDeadlineEvidence;token:string;expires:number};
const keyFor=(g:StudentGrant)=>'student-reminder-chat:public-deadline:'+g.scope;
const context=(g:StudentGrant)=>JSON.stringify(['student-public-deadline',g.scope,g.generation,...(g.invitation?[g.invitation]:[])]);
const stale=()=>new HttpError(409,'This deadline review changed or expired. Read the page again.');
const lifetime=10*60_000;
const exact=(input:Data,allowed:string[])=>{if(Object.keys(input).some(key=>!allowed.includes(key)))throw new HttpError(400,'Use the public deadline review controls.');};

async function access(g:StudentGrant){
 if(!studentStudyGrantEnabled(g)||!await studentGrantCurrent(g))throw new HttpError(404,'Public deadline review unavailable.');
}

async function replace(g:StudentGrant,expected:string|null,cursor:Cursor){
 const guard=studentMutationGuard(g),key=keyFor(g),value=JSON.stringify(cursor),now=Date.now();
 if(!studentStudyGrantEnabled(g))throw stale();
 const changed=await db().prepare(`INSERT INTO keys(key,value,updated_at)
  SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?${guard.sql}
  ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`).bind(key,value,now,key,expected,...guard.bindings).run();
 if(changed.meta.changes!==1)throw stale();
 return value;
}

async function current(g:StudentGrant,input:unknown){
 let ticket:Ticket,cursor:Cursor;
 const raw=await keyGet(keyFor(g)),now=Date.now();
 if(!raw||typeof input!=='string'||input.length>16_000)throw stale();
 try{ticket=JSON.parse(await unseal(input,context(g))) as Ticket;cursor=JSON.parse(raw) as Cursor;}catch{throw stale();}
 if(!['source','approval'].includes(ticket.kind)||ticket.expires<=now||cursor.expires!==ticket.expires||cursor.capture!==ticket.capture||
   ticket.kind==='approval'&&ticket.approval!==cursor.approval)throw stale();
 return {ticket,cursor,raw};
}

export async function studentPublicDeadlineAction(g:StudentGrant,input:Data){
 await access(g);
 const now=Date.now(),key=keyFor(g);
 if(input.operation==='read-public-deadlines'){
  exact(input,['operation','url','consent']);
  const url=publicDeadlineUrl(input.url);
  if(input.consent!==true||!url)throw new HttpError(400,'Choose a supported public education or government page and confirm the read.');
  const category=new URL(url).hostname==='raw.githubusercontent.com'?'github':'gov';
  if(!await reserveMonitorRead(category,now,g.scope))throw new HttpError(429,'The public reader is busy. Try again in a minute.');
  const capture=crypto.randomUUID(),expires=now+lifetime;
  const value=await replace(g,await keyGet(key),{capture,expires});
  const ensureCurrent=async()=>{
   await access(g);
   if(Date.now()>=expires||await keyGet(key)!==value)throw stale();
  };
  let snapshot:Snapshot;
  try{
   snapshot=await readPublicDeadlineSource(url,async(address,options)=>{
    await ensureCurrent();
    return fetch(address,{...options,credentials:'omit',referrerPolicy:'no-referrer'});
   });
  }catch(error){
   if(error instanceof HttpError)throw error;
   await access(g);throw new HttpError(502,'The public page could not be verified.');
  }
  await ensureCurrent();
  if(!snapshot.candidates.length)throw new HttpError(422,'This page did not show an explicit published deadline date.');
  const token=await seal(JSON.stringify({kind:'source',capture,expires,snapshot} satisfies SourceTicket),context(g));
  await ensureCurrent();
  return {...snapshot,token} satisfies PublicDeadlineRead;
 }

 const {ticket,cursor,raw}=await current(g,input.token);
 if(input.operation==='discard-public-deadline'){
  exact(input,['operation','token']);
  await replace(g,raw,{capture:crypto.randomUUID(),expires:now});
  return {discarded:true};
 }
 if(input.operation==='review-public-deadline'&&ticket.kind==='source'){
  exact(input,['operation','token','selection','fields']);
  const selected=Number.isSafeInteger(input.selection)?ticket.snapshot.candidates[input.selection]:null;
  if(!selected)throw new HttpError(400,'Choose one published deadline to review.');
  const fields=validateStudentCommitmentFields(input.fields);
  const deadline={date:fields.date,time:fields.time,timeZone:fields.timeZone};
  const exactDeadline=exactReminderTime(deadline.date,deadline.time,deadline.timeZone,now);
  if(typeof exactDeadline==='string')throw new HttpError(400,exactDeadline);
  const followUp=fields.followUp===undefined?null:fields.followUp;
  const schedule=followUp??deadline;
  const {url,checkedAt}=ticket.snapshot,source={url,checkedAt,quote:selected.quote};
  const approval=crypto.randomUUID();
  const goal=await reviewStudyGoal(g,{title:fields.task,nextStep:fields.task,timeZone:schedule.timeZone,tone:'gentle',
   schedule:{type:'once',date:schedule.date,time:schedule.time}},now,undefined,
   {person:fields.personState==='named'?fields.person:null,deadline,followUp,source},{id:approval},true);
  const token=await seal(JSON.stringify({kind:'approval',capture:ticket.capture,expires:ticket.expires,approval,goalToken:goal.token} satisfies ApprovalTicket),context(g));
  if(Date.now()>=ticket.expires)throw stale();
  const active=await replace(g,raw,{...cursor,approval});
  await access(g);if(await keyGet(key)!==active)throw stale();
  return {fields:{...fields,followUp},source,token,expires:ticket.expires} satisfies PublicDeadlineReview;
 }
 if(input.operation==='confirm-public-deadline'&&ticket.kind==='approval'){
  exact(input,['operation','token','approved']);
  if(input.approved!==true)throw new HttpError(400,'Approve this exact private commitment before saving it.');
  const guard={sql:' AND (SELECT value FROM keys WHERE key=?)=?',bindings:[key,raw]};
  await confirmStudyGoal(g,ticket.goalToken,now,guard,ticket.expires);
  await access(g);
  return {saved:true};
 }
 throw stale();
}
