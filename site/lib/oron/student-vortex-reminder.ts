import {HttpError} from './auth';
import {exactReminderTime} from './commitment-conversation';
import {validClockTime} from './schedule-time';
import {readVortex,vortexObservation,earliestVenueInstant} from './vortex-events';
import {reviewStudyGoal,confirmStudyGoal} from './student-study-goals';
import {seal,unseal,type Data} from './store';
import {studentGrantCurrent,studentMutationGuard,studentStudyGrantEnabled,studentWatchGrantEnabled,type StudentGrant} from './student-workspace';

type Event={id:string;title:string;url:string;listedStart:string};
type Ticket={event:Event;date:string;time:string;token:string;generation:string|null;expires:number};
const context=(g:StudentGrant)=>g.scope+':vortex-reminder';
const unavailable=()=>new HttpError(404,'Student event reminders are unavailable.');
const stale=()=>new HttpError(409,'The event or reminder review changed. Review it again.');
async function allowed(g:StudentGrant){if(!studentWatchGrantEnabled(g)||!studentStudyGrantEnabled(g)||!await studentGrantCurrent(g))throw unavailable();}
function exact(input:Data,keys:string[]){if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!keys.includes(k)))throw new HttpError(400,'Choose one supported event reminder action.');}
async function listings(g:StudentGrant){
 await allowed(g);let feed;
 try{feed=await readVortex();}catch{await allowed(g);throw new HttpError(502,'The official event calendar is unavailable. Try again.');}
 await allowed(g);
 const all=feed.items.flatMap(item=>{const v=vortexObservation(item.id);if(!v||v.status==='cancelled')return [];
  const start=v.start;return [{id:item.id,title:item.title,url:item.url,listedStart:start.slice(0,4)+'-'+start.slice(4,6)+'-'+start.slice(6,8)+' '+start.slice(9,11)+':'+start.slice(11,13)}];});
 return {events:all.slice(0,50),checkedAt:feed.checkedAt,partial:all.length>50};
}
function reminderTitle(title:string){
 if(title.length<=120)return title;
 let result='';for(const char of title){if(result.length+char.length>119)break;result+=char;}return result+'…';
}
function same(a:Event,b:Event){return a.id===b.id&&a.title===b.title&&a.url===b.url&&a.listedStart===b.listedStart;}
async function current(g:StudentGrant,event:Event){const {events}=await listings(g);const found=events.find(item=>item.id===event.id);if(!found||!same(found,event))throw stale();}
export async function vortexReminders(g:StudentGrant,input:Data){
 await allowed(g);
 if(input?.operation==='list'){exact(input,['operation']);return listings(g);}
 if(input?.operation==='review'){
  exact(input,['operation','id','date','time']);
  if(typeof input.id!=='string'||input.id.length>100||typeof input.date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(input.date)||typeof input.time!=='string'||!validClockTime(input.time)||!Number.isFinite(Date.parse(input.date+'T00:00:00Z'))||new Date(input.date+'T00:00:00Z').toISOString().slice(0,10)!==input.date)throw new HttpError(400,'Choose a listing and a future London reminder time.');
  const due=exactReminderTime(input.date,input.time,'Europe/London',Date.now());if(typeof due==='string')throw new HttpError(400,due);
  const {events}=await listings(g),event=events.find(item=>item.id===input.id);if(!event)throw stale();
  const start=earliestVenueInstant(event.listedStart.replace(' ','T')+':00.000Z');if(due>start)throw new HttpError(400,'Choose a reminder no later than the listed calendar start.');
  const detail='Vortex event: '+event.title,withUrl=detail+' · '+event.url;
  const proposal=await reviewStudyGoal(g,{title:reminderTitle(event.title),nextStep:withUrl.length<=500?withUrl:detail,timeZone:'Europe/London',tone:'gentle',schedule:{type:'once',date:input.date,time:input.time}});
  await allowed(g);const ticket:Ticket={event,date:input.date,time:input.time,token:proposal.token,generation:g.generation,expires:Date.now()+10*60_000};
  return {event,date:ticket.date,time:ticket.time,token:await seal(JSON.stringify(ticket),context(g))};
 }
 if(input?.operation==='confirm'){
  exact(input,['operation','token']);let ticket:Ticket;
  try{if(typeof input.token!=='string'||input.token.length>16000)throw stale();ticket=JSON.parse(await unseal(input.token,context(g)));}catch{throw stale();}
  if(ticket.generation!==g.generation)throw stale();
  const validate=async()=>{await current(g,ticket.event);await allowed(g);};
  await confirmStudyGoal(g,ticket.token,Date.now(),studentMutationGuard(g),ticket.expires,validate);
  await allowed(g);return {event:ticket.event,date:ticket.date,time:ticket.time,saved:true};
 }
 throw new HttpError(400,'Choose one supported event reminder action.');
}
