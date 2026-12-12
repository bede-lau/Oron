import {HttpError} from './auth';
import {addLocalDays,localDateTime} from './schedule-time';
import {studentDayBrief,type DayItem} from './student-reminder-brief';
import {studentGoogleDay,studentGoogleStatus} from './student-google-calendar';
import {studentGmailDayBrief,type StudentGmailDayBrief} from './student-gmail';
import {studentGoogleEnabled,studentGmailEnabled,studentGrantCurrent,type StudentGrant} from './student-workspace';

type Selection={day:'today'|'tomorrow';calendar:boolean;gmail:boolean};
type Off={state:'not-requested'|'not-enabled'|'disconnected'|'unavailable'};
type Calendar=Off|{state:'checked';checkedAt:number;partial:boolean;events:{title:string;time:string}[]};
type Inbox=Off|StudentGmailDayBrief;
export type AttentionBrief={
 day:Selection['day'];date:string;timeZone:string;checkedAt:number;
 items:Pick<DayItem,'kind'|'title'|'time'>[];
 overdue:{task:string;date:string;time:string;timeZone:string}[];
 googleCalendar:Calendar;gmail:Inbox;
};

// Match the whole request. A reminder about Gmail, a quoted question or a
// request to send mail must not be mistaken for permission to read a source.
export function attentionQuestion(input:string):Selection|null{
 const q=input.trim().toLowerCase().replace(/’/g,"'").replace(/\s+/g,' ').replace(/[?!.]+$/,'')
  .replace(/^(?:please )?(?:(?:can|could|would) (?:you|u) )?(?:please )?/,'');
 const parts=q.split(/,? (?:with|including|include|plus) (?:my )?/);
 if(parts.length>2)return null;
 const [base,extra='']=parts;
 if(extra&&!/^(?:google calendar|gmail(?: inbox)?)(?: (?:and|&) (?:my )?(?:google calendar|gmail(?: inbox)?))?$/.test(extra))return null;
 if((base.match(/\b(?:today|tomorrow|tmr)\b/g)?.length??0)>1)return null;
 const direct=/^(?:what|show |give |read |tell |check |pull up |can i get )/.test(base);
 if(!direct&&(extra||base.includes('google calendar')))return null;
 const request=base.replace(/^(?:what(?:'s| is) (?:on |in )?|(?:show|give|read|tell) (?:me )?|check |pull up |can i get )/,'');
 const topic=request.replace(/^(?:my |a )/,'').replace(/^(?:today|tomorrow|tmr)'s /,'')
  .replace(/ (?:for )?(?:today|tomorrow|tmr)$/,'');
 // A definition question (e.g. “What is Google Calendar?”) is not a read.
 const definition=/^what(?:'s| is) (?!my |on |in |(?:today|tomorrow|tmr)'s )/.test(base);
 const agenda=!definition&&/^(?:google calendar|calendar|schedule|timetable|agenda|(?:daily |morning |attention )?brief)$/.test(topic);
 const dayQuery=/^what (?:does|will) (?:today|tomorrow|tmr) look like(?: for me)?$/.test(base) ||
  /^(?:what (?:needs my attention|(?:classes )?do i have(?: on| going on)?|have i got(?: on)?)|what(?:'s| is) (?:on|happening)) (?:today|tomorrow|tmr)$/.test(base) ||
  /^(?:how(?:'s| is) my day looking|what(?:'s| is) my day looking like)(?: today)?$/.test(base) ||
  base==='what needs my attention';
 const inbox=/^(?:what(?:'s| is) in|show(?: me)?|check|read) (?:my )?(?:recent )?gmail(?: inbox| headers)?$/.test(base);
 if(!agenda&&!dayQuery&&!inbox)return null;
 return {day:/\b(?:tomorrow|tmr)\b/.test(base)?'tomorrow':'today',
  calendar:base.includes('google calendar')||extra.includes('google calendar'),gmail:inbox||extra.includes('gmail')};
}

const unavailable=():Off=>({state:'unavailable'});
type Source<T>={value:T|Off;version?:string};
async function read<T>(grant:StudentGrant,which:'calendar'|'gmail',requested:boolean,
  load:(version:string)=>Promise<T>):Promise<Source<T>>{
 const enabled=which==='calendar'?studentGoogleEnabled:studentGmailEnabled;
 if(!enabled(grant.actor))return {value:{state:'not-enabled'}};
 if(!requested)return {value:{state:'not-requested'}};
 try{
  const status=await studentGoogleStatus({...grant,readService:which});
  if(status.phase==='stale')return {value:unavailable()};
  if(status.phase!=='connected')return {value:{state:'disconnected'}};
  return {value:await load(status.version),version:status.version};
 }catch{return {value:unavailable()};}
}

// One source may finish long before the other. Discard that data if its
// connection changed in the meantime. Never return account identifiers.
async function finish<T>(grant:StudentGrant,readService:'calendar'|'gmail',source:Source<T>):Promise<T|Off>{
 if(!source.version)return source.value;
 try{
  const now=await studentGoogleStatus({...grant,readService});
  if(now.phase==='connected'&&now.version===source.version)return source.value;
 }catch{/* The remaining sources still have their own independent checks. */}
 return unavailable();
}

export async function studentAttentionBrief(grant:StudentGrant,selection:Selection,timeZone:string,expectedDate?:string):Promise<AttentionBrief>{
 const {day,calendar,gmail}=selection;
 const selected=()=>{
  const today=localDateTime(Date.now(),timeZone).date;
  return day==='today'?today:addLocalDays(today,1);
 };
 const date=selected();
 const changed=()=>new HttpError(409,'The selected day changed. Ask for your schedule again.');
 if(expectedDate!==undefined&&date!==expectedDate)throw changed();
 const [events,mail]=await Promise.all([
  read<Calendar>(grant,'calendar',calendar,async version=>{
   const result=await studentGoogleDay(grant,version,day,timeZone,date);
   return {state:'checked',checkedAt:result.checkedAt,partial:result.partial,
    events:result.events.map(({time,title})=>({time,title}))};
  }),
  read<Inbox>(grant,'gmail',gmail,version=>studentGmailDayBrief(grant,version)),
 ]);
 const local=await studentDayBrief(grant,day,timeZone);
 const [googleCalendar,inbox]=await Promise.all([finish(grant,'calendar',events),finish(grant,'gmail',mail)]);
 if(!await studentGrantCurrent(grant))throw new HttpError(404,'Student chat unavailable.');
 if(local.date!==date||selected()!==date)throw changed();
 const items=(local.items??[]).map(({kind,time,title})=>({kind,time,title}));
 const overdue=(local.commitments??[]).filter(item=>item.status==='Unfinished'&&item.overdue)
  .sort((a,b)=>a.deadlineAt-b.deadlineAt)
  .map(({fields:{task,date,time,timeZone}})=>({task,date,time,timeZone}));
 return {day,date,timeZone,checkedAt:Date.now(),items,overdue,googleCalendar,gmail:inbox};
}
