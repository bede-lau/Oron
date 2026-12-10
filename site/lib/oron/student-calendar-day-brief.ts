import {HttpError} from './auth';
import {addLocalDays,localDateTime,validTimeZone} from './schedule-time';
import {studentDayBrief,type StudentDayResult} from './student-reminder-brief';
import {studentGoogleDay,studentGoogleStatus} from './student-google-calendar';
import {studentGoogleEnabled,type StudentGrant} from './student-workspace';

type CalendarSource={state:'not-enabled'|'disconnected'|'unavailable'}|{state:'checked';checkedAt:number;partial:boolean;events:{title:string;time:string}[]};
export type CalendarDayBrief=StudentDayResult&{googleCalendar:CalendarSource};
const stale=()=>new HttpError(409,'The selected day changed. Refresh your day brief and try again.');
export async function studentCalendarDayBrief(grant:StudentGrant,input:{day:unknown;zone:unknown;expectedDate?:unknown;automaticRevision?:unknown}):Promise<CalendarDayBrief>{
 const {day,zone,expectedDate,automaticRevision}=input,automatic=automaticRevision!==undefined;
 if((day!=='today'&&day!=='tomorrow')||typeof zone!=='string'||!validTimeZone(zone))throw new HttpError(400,'Choose today or tomorrow and a valid time zone.');
 if(automatic&&(typeof automaticRevision!=='string'||!automaticRevision||automaticRevision.length>100))throw new HttpError(400,'Choose the current automatic Calendar preference.');
 const selected=()=>{const today=localDateTime(Date.now(),zone).date;return day==='today'?today:addLocalDays(today,1);};
 const local=await studentDayBrief(grant,day,zone);
 if(local.date!==selected()||(expectedDate!==undefined&&expectedDate!==local.date)||automatic&&(typeof expectedDate!=='string'||expectedDate!==local.date))throw stale();
 if(!studentGoogleEnabled(grant.actor))return {...local,googleCalendar:{state:'not-enabled'}};
 let googleCalendar:CalendarSource={state:'unavailable'};
 try{
  const status=await studentGoogleStatus(grant);
  if(status.phase==='disconnected'||status.phase==='pending'||status.phase==='review'){
   if(automatic)throw stale();
   googleCalendar={state:'disconnected'};
  }
  else if(status.phase==='connected'){
   const preference=status.dayBriefPreference??{enabled:false,revision:null};
   if(automatic&&(!preference.enabled||preference.revision!==automaticRevision))throw stale();
   const result=await studentGoogleDay(grant,status.version,day,zone,local.date);
   const current=await studentGoogleStatus(grant);
   const currentPreference=current.phase==='connected'?current.dayBriefPreference??{enabled:false,revision:null}:null;
   if(current.phase==='connected'&&current.version===status.version&&(!automatic||!!currentPreference?.enabled&&currentPreference.revision===automaticRevision))googleCalendar={state:'checked',checkedAt:result.checkedAt,partial:result.partial,events:result.events};
   else if(automatic)throw stale();
  }else if(automatic)throw stale();
 }catch(error){if(automatic&&error instanceof HttpError&&error.status===409)throw stale();/* Local records remain usable if the provider or connection changes. */}
 if(local.date!==selected())throw stale();
 return {...local,googleCalendar};
}
