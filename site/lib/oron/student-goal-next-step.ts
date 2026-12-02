import {HttpError} from './auth';
import {classifyCheckinReply} from './accountability';
import {db,seal,unseal,type RecordItem} from './store';
import {reviseDeliveredStudentNextStep,validateDeliveredStudentNextStep,type StudentStudyGoal} from './student-study-goals';
import type {StudentGrant,studentMutationGuard} from './student-workspace';

type Intent={kind:'propose';nextStep:string}|{kind:'confirm'|'cancel';code:string};
type Gate=ReturnType<typeof studentMutationGuard>;
type Review={updateId:number;code?:string;expires?:number;token?:string};
type ReviewReply={text:string;disablePreview:true;beforeSend:()=>Promise<boolean>};
const reviewPath='$.telegram.latest.nextStepReview';
const reviewExpired='That next-step review is no longer current. Reply to the current check-in to review it again.';
const reviewLifetime=10*60_000;

export function studentNextStepReplyIntent(message:string):Intent|null{
 const text=message.trim();
 const decision=/^(confirm|cancel) next step ([a-f0-9]{8})[.!]?$/i.exec(text);
 if(decision)return {kind:decision[1].toLowerCase()==='confirm'?'confirm':'cancel',code:decision[2].toLowerCase()};
 if(!/^(?:please )?change (?:(?:my|the) )?next step to [^\r\n]+$/i.test(text))return null;
 const request=classifyCheckinReply(text.replace(/^please /i,''));
 return request.kind==='next-step'?{kind:'propose',nextStep:request.nextStep}:null;
}

export async function handleStudentNextStepReply(grant:StudentGrant,row:RecordItem,goal:StudentStudyGoal,
 intent:Intent,updateId:number,attemptId:string,expiresAt:number,receipt:Gate,now=Date.now()):Promise<string|ReviewReply>{
 if(goal.status!=='active'||goal.schedule.type==='once'||goal.schedule.type==='routine'||!goal.telegram?.enabled)
  return 'You can change the next step for an active study goal with Telegram check-ins on. Open your workspace to edit other plans.';
 const prior=row.telegram?.latest?.nextStepReview as Review|undefined;
 const context=JSON.stringify(['student-goal-next-step',grant.scope,grant.generation,goal.id,goal.version,attemptId]);
 const where=" WHERE id=? AND owner=? AND kind='student-study-goal' AND json_extract(data,'$.version')=? AND json_extract(data,'$.telegram.enabled')=1"+receipt.sql;
 const pins=[goal.id,grant.scope,goal.version,...receipt.bindings];
 const readFence=" AND json_extract(data,'"+reviewPath+".code')=? AND json_extract(data,'"+reviewPath+".updateId')=? AND json_extract(data,'"+reviewPath+".token')=? AND json_extract(data,'"+reviewPath+".expires')>?";

 if(intent.kind==='propose'){
  let nextStep:string;
  try{nextStep=validateDeliveredStudentNextStep(goal,intent.nextStep);}
  catch(error){if(error instanceof HttpError&&error.status===400)return error.message;throw error;}
  if(nextStep===goal.nextStep)return 'That is already your next step.';
  const expires=Math.min(expiresAt,now+reviewLifetime);
  const code=crypto.randomUUID().slice(0,8),token=await seal(nextStep,context);
  if(Date.now()>=expires)return reviewExpired;
  const draft={updateId,code,expires,token} satisfies Review;
  const changed=await db().prepare("UPDATE records SET data=json_set(data,?,json(?))"+where+" AND COALESCE(json_extract(data,?),-1)<?")
   .bind(reviewPath,JSON.stringify(draft),...pins,reviewPath+'.updateId',updateId).run();
  if(!changed.meta.changes)return reviewExpired;
  return {
   text:'Review your next step for “'+goal.title+'”\nCurrent step · '+goal.nextStep+'\nNew step · '+nextStep+
    '\nReply to the original check-in with “confirm next step '+code+'” or “cancel next step '+code+'”. Your regular check-ins stay on schedule.',
   disablePreview:true,
   beforeSend:async()=>{
    const fresh=Date.now();
    return fresh<expires&&!!await db().prepare("SELECT 1 AS ok FROM records"+where+readFence)
     .bind(...pins,code,updateId,token,fresh).first();
   },
  };
 }
 if(!prior?.token||!prior.code||!prior.expires||prior.code!==intent.code||prior.updateId>=updateId||prior.expires<=now)return reviewExpired;
 const reviewPins=[prior.code,prior.updateId,prior.token,now];
 if(intent.kind==='cancel'){
  const changed=await db().prepare("UPDATE records SET data=json_set(data,?,json(?))"+where+readFence)
   .bind(reviewPath,JSON.stringify({updateId}),...pins,...reviewPins).run();
  return changed.meta.changes?'Discarded this draft. Your next step stays the same.':reviewExpired;
 }
 try{
  const nextStep=await unseal(prior.token,context);
  const fresh=Date.now();
  if(fresh>=prior.expires)return reviewExpired;
  await reviseDeliveredStudentNextStep(grant,{id:goal.id,version:goal.version},nextStep,fresh,{
   sql:" AND json_extract(data,'$.telegram.enabled')=1"+receipt.sql+readFence,
   bindings:[...receipt.bindings,prior.code,prior.updateId,prior.token,fresh],
  });
 }catch(error){
  if(error instanceof HttpError&&[400,404,409].includes(error.status))return reviewExpired;
  throw error;
 }
 return 'Saved your new next step. Your regular check-ins stay on schedule.';
}
