import {HttpError} from './auth';
import {db,seal,unseal,type Data} from './store';
import {studentGrantCurrent,studentStudyGrantEnabled,type StudentGrant} from './student-workspace';
import {journalGrowthSource} from './wellbeing-journal';
import {reviewStudyGoal,confirmStudyGoal} from './student-study-goals';

type Guard={sql:string;bindings:(string|null)[]};
type Ticket={token:string;guard:Guard;generation:string|null;expires:number};
const context=(g:StudentGrant)=>g.scope+':journal-growth-reminder'+(g.invitation?':'+g.invitation:'');
const stale=()=>new HttpError(409,'The journal entry, consent or review changed. Review the reminder again.');
async function allowed(g:StudentGrant){if(!studentStudyGrantEnabled(g)||!await studentGrantCurrent(g))throw new HttpError(404,'Student reminders are unavailable.');}
function exact(input:Data,fields:string[]){if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!fields.includes(k)))throw new HttpError(400,'Choose one private reminder action.');}
export async function studentGrowthReminder(g:StudentGrant,input:Data){
 await allowed(g);
 if(input?.operation==='review'){
  exact(input,['operation','id','revision','title','date','time','timeZone']);
  const source=await journalGrowthSource(g,input.id,input.revision);
  if(typeof input.title!=='string'||!input.title.trim()||input.title.length>120||/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(input.title))throw new HttpError(400,'Choose a reminder title up to 120 characters.');
  const review=await reviewStudyGoal(g,{title:input.title,nextStep:input.title,tone:'gentle',timeZone:input.timeZone,schedule:{type:'once',date:input.date,time:input.time}},Date.now(),undefined,undefined,undefined,true);
  await allowed(g);
  if(!await db().prepare('SELECT 1 AS ok WHERE 1=1'+source.guard.sql).bind(...source.guard.bindings).first())throw stale();
  const ticket:Ticket={token:review.token,guard:source.guard,generation:g.generation,expires:Date.now()+10*60_000};
  const schedule=review.fields.schedule;if(schedule.type!=='once')throw stale();
  return {title:review.fields.title,date:schedule.date,time:schedule.time,timeZone:review.fields.timeZone,token:await seal(JSON.stringify(ticket),context(g))};
 }
 if(input?.operation==='confirm'){
  exact(input,['operation','token']);let ticket:Ticket;
  try{if(typeof input.token!=='string'||input.token.length>16000)throw stale();ticket=JSON.parse(await unseal(input.token,context(g)));}catch{throw stale();}
  if(ticket.generation!==g.generation)throw stale();
  await confirmStudyGoal(g,ticket.token,Date.now(),ticket.guard,ticket.expires);
  await allowed(g);return {saved:true};
 }
 throw new HttpError(400,'Choose one private reminder action.');
}
