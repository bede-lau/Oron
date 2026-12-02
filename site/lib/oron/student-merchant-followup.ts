import {HttpError} from './auth';
import {exactReminderTime} from './commitment-conversation';
import {merchantRequestTemplates} from './merchant-request-copy';
import {validClockTime,validTimeZone} from './schedule-time';
import {confirmStudyGoal,reviewStudyGoal,studyGoalView,type StudentStudyGoal} from './student-study-goals';
import {studentMerchantDraft,studentMerchantDraftGuard} from './student-merchant-requests';
import {studentGrantCurrent,studentStudyEnabled,type StudentGrant} from './student-workspace';
import {get,seal,unseal,type Data} from './store';

const goalKind='student-study-goal';
const aad=(g:StudentGrant)=>JSON.stringify(['student-merchant-followup',g.scope,g.generation]);
const goalId=(id:string)=>'student-merchant-followup:'+id;
const changed=()=>new HttpError(409,'The draft or follow-up changed. Open the saved request again.');

type Claim={id:string;version:string;expires:number;studyToken:string};

function exact(input:Data,keys:string[]){
 if(!input||Array.isArray(input)||Object.keys(input).some(key=>!keys.includes(key)))throw new HttpError(400,'Use the displayed follow-up fields.');
}
function receipt(goal:StudentStudyGoal){
 return {phase:'saved' as const,reminder:{id:goal.id,title:goal.title,nextDueAt:goal.nextDueAt}};
}

async function exactDraft(g:StudentGrant,id:string,version:string){
 try{return await studentMerchantDraft(g,id,version);}
 catch(error){if(error instanceof HttpError&&error.status===409)return null;throw error;}
}

async function readClaim(g:StudentGrant,token:unknown):Promise<Claim>{
 try{
  if(typeof token!=='string'||token.length>7000)throw changed();
  const claim=JSON.parse(await unseal(token,aad(g))) as Claim;
  if(!claim||typeof claim.id!=='string'||typeof claim.version!=='string'||typeof claim.studyToken!=='string'||!Number.isSafeInteger(claim.expires))throw changed();
  return claim;
 }catch{throw changed();}
}

export async function studentMerchantFollowUp(g:StudentGrant,input:Data){
 if(!studentStudyEnabled(g.actor)||!await studentGrantCurrent(g))throw new HttpError(404,'Private merchant requests are unavailable.');
 if(input.operation==='reviewFollowUp'){
  exact(input,['operation','id','version','date','time','timeZone']);
  if(typeof input.id!=='string'||typeof input.version!=='string'||typeof input.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(input.date)||
    !Number.isFinite(Date.parse(input.date+'T00:00:00Z'))||!validClockTime(input.time)||!validTimeZone(input.timeZone))throw new HttpError(400,'Choose the draft and exact local date, time and time zone.');
  const {id,version,date,time,timeZone}=input;
  const draft=await exactDraft(g,id,version);
  if(!draft)throw changed();
  if(await get(g.scope,goalKind,goalId(id))||await get(g.scope,goalKind+'-removed',goalId(id)))throw new HttpError(409,'A follow-up for this draft already exists or was removed. Check Your day.');
  const now=Date.now();
  const nextDueAt=exactReminderTime(date,time,timeZone,now);
  if(typeof nextDueAt==='string')throw new HttpError(400,nextDueAt);
  const label=merchantRequestTemplates[draft.kind].label.toLowerCase();
  const title=('Check my '+label+' request for '+draft.merchant).slice(0,120);
  const reviewed=await reviewStudyGoal(g,{title,nextStep:title,timeZone,tone:'gentle',schedule:{type:'once',date,time}},now,undefined,{person:null},{id:goalId(id)},true);
  const expires=Math.min(now+5*60_000,nextDueAt);
  const claim:Claim={id,version,expires,studyToken:reviewed.token};
  return {phase:'review' as const,task:{title,date,time,timeZone,nextDueAt},token:await seal(JSON.stringify(claim),aad(g)),expires};
 }
 const status=input.operation==='followUpStatus';
 if(!status&&input.operation!=='confirmFollowUp')throw new HttpError(400,'Choose a follow-up action.');
 exact(input,status?['operation','token']:['operation','token','approved']);
 if(!status&&input.approved!==true)throw new HttpError(400,'Confirm the exact private follow-up before saving.');
 const claim=await readClaim(g,input.token);
 const id=goalId(claim.id);
 const existing=await get(g.scope,goalKind,id);
 if(existing)return receipt(await studyGoalView(g,existing,Date.now()));
 if(await get(g.scope,goalKind+'-removed',id))return {phase:'changed' as const};
 if(!await exactDraft(g,claim.id,claim.version))return {phase:'changed' as const};
 if(claim.expires<=Date.now())return {phase:'expired' as const};
 if(status)return {phase:'reviewable' as const};
 const guard=studentMerchantDraftGuard(g,claim.id,claim.version);
 try{
  return receipt(await confirmStudyGoal(g,claim.studyToken,Date.now(),guard,claim.expires));
 }catch(error){
  const saved=await get(g.scope,goalKind,id);
  if(saved)return receipt(await studyGoalView(g,saved,Date.now()));
  if(!await exactDraft(g,claim.id,claim.version))return {phase:'changed' as const};
  throw error;
 }
}
