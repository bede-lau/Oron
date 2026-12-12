import {HttpError} from './auth';
import {exactReminderTime} from './commitment-conversation';
import {localDateTime} from './schedule-time';
import type {CapturePreview,NoticeTicket} from './student-calendar-capture';
import {exactCommitmentZone,extractPastedStudentCommitment,type CommitmentFields} from './student-commitment-capture';
import {validateStudentCommitmentFields} from './student-commitment-lifecycle';
import {reviewStudyGoal,savePrivateDeadlineBatch} from './student-study-goals';
import {studentCaptureGrantEnabled,studentStudyGrantEnabled,studentGrantCurrent,type StudentGrant} from './student-workspace';
import {keyGet,seal,unseal,type Data} from './store';

type CaptureAccess={
 current:(grant:StudentGrant,token:unknown)=>Promise<NoticeTicket>;
 marker:(grant:StudentGrant,previous:string,next:string,unlessSavedId:string)=>Promise<void>;
 preview:(grant:StudentGrant,ticket:NoticeTicket)=>Promise<CapturePreview>;
 currentKey:(grant:StudentGrant)=>string;
};
const stale=()=>new HttpError(409,'This notice or review changed. Choose the source again.');
const context=(g:StudentGrant)=>JSON.stringify(['student-notice-commitment-v1',g.scope,g.generation,g.invitation??null]);
const available=(g:StudentGrant)=>studentStudyGrantEnabled(g)&&studentCaptureGrantEnabled(g);
const selected=(t:NoticeTicket)=>t.readable&&!t.kind&&!t.gmail&&!t.source.url&&!t.source.provider;

export function noticeDraft(g:StudentGrant,t:NoticeTicket):CommitmentFields|undefined{
 if(!available(g)||!selected(t))return;
 const event=t.question?null:t.fields;
 const title=event?.title??t.draft?.title??'';
 const zone=event&&!event.allDay?event.timeZone:'';
 const parsed=extractPastedStudentCommitment(title,zone||'UTC',t.stamp);
 const start=event&&!event.allDay?localDateTime(Date.parse(event.start),zone):null;
 // All-day notices have no agreed clock or zone. A source cannot opt into a reminder.
 return {task:parsed.task||title,person:parsed.person,personState:parsed.personState,
  date:start?.date??event?.start??'',time:start?.time??'',timeZone:zone,followUp:null};
}

function exactKeys(input:Data,keys:string[]){
 if(Object.keys(input).some(k=>!keys.includes(k)))throw new HttpError(400,'Only use the reviewed commitment details.');
}

async function proposal(g:StudentGrant,value:unknown,t:NoticeTicket){
 const now=Date.now();
 const fields=validateStudentCommitmentFields(value);
 exactKeys(value as Data,['task','person','personState','date','time','timeZone','followUp']);
 const {task,date,time,timeZone,person}=fields,followUp=fields.followUp??null;
 if(!exactCommitmentZone(timeZone)||followUp&&!exactCommitmentZone(followUp.timeZone))
  throw new HttpError(400,'Use an exact time zone for the deadline and follow-up.');
 const due=exactReminderTime(date,time,timeZone,now);
 if(typeof due==='string')throw new HttpError(400,due);
 const deadline={date,time,timeZone},slot=followUp??deadline;
 const checked=await reviewStudyGoal(g,{title:task,nextStep:task,timeZone:slot.timeZone,tone:'gentle',
  schedule:{type:'once',date:slot.date,time:slot.time}},now,undefined,undefined,undefined,true);
 if(checked.fields.title!==task)throw new HttpError(400,'Check the exact task before continuing.');
 const {name,fingerprint,sheet,row}=t.source;
 const source={name,fingerprint,...(sheet?{sheet,row}:{})};
 const write={id:t.eventId,fields:checked.fields,nextDueAt:checked.nextDueAt,source,commitment:{person:person||null,deadline,followUp}};
 return {write,fields:{...fields,followUp},expires:Math.min(t.expires,now+300_000,due,checked.nextDueAt)};
}

type Approval={ticket:NoticeTicket;plan:Awaited<ReturnType<typeof proposal>>};
export async function noticeAction(g:StudentGrant,input:Data,capture:CaptureAccess){
 const key=capture.currentKey(g);
 const guard=async()=>{
  if(!available(g)||!await studentGrantCurrent(g))throw new HttpError(404,'Private notice capture is unavailable.');
 };
 const verify=async(revision:string,expires:number)=>{
  await guard();
  if(await keyGet(key)!==revision||Date.now()>=expires)throw stale();
 };
 await guard();
 if(input.operation==='reviewNoticeCommitment'){
  exactKeys(input,['operation','token','fields']);
  const original=await capture.current(g,input.token);
  if(!selected(original))throw stale();
  const plan=await proposal(g,input.fields,original);
  const ticket={...original,revision:crypto.randomUUID()};
  const token=await seal(JSON.stringify({ticket,plan} satisfies Approval),context(g));
  await capture.marker(g,original.revision,ticket.revision,ticket.eventId);
  await verify(ticket.revision,plan.expires);
  return {phase:'review' as const,token,source:plan.write.source,expires:plan.expires,fields:plan.fields};
 }
 let approval:Approval;
 try{
  if(typeof input.token!=='string'||input.token.length>32_000)throw stale();
  approval=JSON.parse(await unseal(input.token,context(g)));
 }catch{throw stale();}
 const {ticket,plan}=approval;
 await verify(ticket.revision,plan.expires);
 if(input.operation==='cancelNoticeCommitment'){
  exactKeys(input,['operation','token']);
  const next={...ticket,revision:crypto.randomUUID()};
  await capture.marker(g,ticket.revision,next.revision,ticket.eventId);
  const result=await capture.preview(g,next);
  await verify(next.revision,next.expires);
  return result;
 }
 exactKeys(input,['operation','token','approved']);
 if(input.operation!=='confirmNoticeCommitment'||input.approved!==true)
  throw new HttpError(400,'Confirm the exact private commitment before saving.');
 const [id]=await savePrivateDeadlineBatch(g,ticket.revision,ticket.revision,key,plan.expires,[plan.write]);
 await guard();
 if(id!==ticket.eventId)throw stale();
 return {phase:'saved' as const,id};
}
