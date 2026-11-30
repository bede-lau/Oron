import {HttpError} from './auth';
import {addLocalDays,localDateTime,validTimeZone} from './schedule-time';
import {studentDayBrief,type StudentDayResult} from './student-reminder-brief';
import {studentGoogleDay,studentGoogleStatus} from './student-google-calendar';
import {studentGoogleEnabled,type StudentGrant} from './student-workspace';

type CalendarSource={state:'not-enabled'|'disconnected'|'unavailable'}|{state:'checked';checkedAt:number;partial:boolean;events:{title:string;time:string}[]};
export type CalendarDayBrief=StudentDayResult&{googleCalendar:CalendarSource};
const stale=()=>new HttpError(409,'The selected day changed. Refresh your day brief and try again.');
export async function studentCalendarDayBrief(grant:StudentGrant,input:{day:unknown;zone:unknown;expectedDate?:unknown}):Promise<CalendarDayBrief>{
 const {day,zone,expectedDate}=input;
 if((day!=='today'&&day!=='tomorrow')||typeof zone!=='string'||!validTimeZone(zone))throw new HttpError(400,'Choose today or tomorrow and a valid time zone.');
 const selected=()=>{const today=localDateTime(Date.now(),zone).date;return day==='today'?today:addLocalDays(today,1);};
 const local=await studentDayBrief(grant,day,zone);
 if(local.date!==selected()||(expectedDate!==undefined&&expectedDate!==local.date))throw stale();
 if(!studentGoogleEnabled(grant.actor))return {...local,googleCalendar:{state:'not-enabled'}};
 let googleCalendar:CalendarSource={state:'unavailable'};
 try{
  const status=await studentGoogleStatus(grant);
  if(status.phase==='disconnected'||status.phase==='pending'||status.phase==='review')googleCalendar={state:'disconnected'};
  else if(status.phase==='connected'){
   const result=await studentGoogleDay(grant,status.version,day,zone,local.date);
   const current=await studentGoogleStatus(grant);
   if(current.phase==='connected'&&current.version===status.version)googleCalendar={state:'checked',checkedAt:result.checkedAt,partial:result.partial,events:result.events};
  }
 }catch{/* Local records remain usable if the provider or connection changes. */}
 if(local.date!==selected())throw stale();
 return {...local,googleCalendar};
}
