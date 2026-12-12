import {validateScheduledGoalFields} from './accountability';
import {HttpError} from './auth';
import {nextOccurrence,type JobSchedule} from './jobs';
import {addLocalDays,localDateTime,validClockTime,validTimeZone,zonedTimeToUtc} from './schedule-time';
import type {Data} from './store';

export type StudentWorkoutSlot={weekday:number;time:string;label:string};
export type StudentRoutineSchedule={type:'routine';slots:StudentWorkoutSlot[]};
export type StudentGoalSchedule=JobSchedule|StudentRoutineSchedule;
export type StudentGoalFields=Omit<ReturnType<typeof validateScheduledGoalFields>,'schedule'>&{schedule:StudentGoalSchedule};

function parseRoutine(value:unknown):StudentRoutineSchedule{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new HttpError(400,'Choose a valid workout routine.');
 const source=value as Record<string,unknown>;
 if(Object.keys(source).some(key=>!['type','slots'].includes(key))||source.type!=='routine'||!Array.isArray(source.slots)||source.slots.length<1||source.slots.length>7)throw new HttpError(400,'Add 1 to 7 workout sessions on different days.');
 const weekdays=new Set<number>(),slots:StudentWorkoutSlot[]=[];
 for(const raw of source.slots){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new HttpError(400,'Choose valid workout sessions.');
  const slot=raw as Record<string,unknown>;
  if(Object.keys(slot).some(key=>!['weekday','time','label'].includes(key))||!Number.isInteger(slot.weekday)||Number(slot.weekday)<0||Number(slot.weekday)>6||!validClockTime(slot.time))throw new HttpError(400,'Each workout session needs a day and exact HH:MM time.');
  const weekday=Number(slot.weekday),label=typeof slot.label==='string'?slot.label.trim():'';
  if(weekdays.has(weekday))throw new HttpError(400,'Choose each workout day only once.');
  if(!label||label.length>80||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(label))throw new HttpError(400,'Give each workout session a short label under 80 characters.');
  weekdays.add(weekday);slots.push({weekday,time:slot.time,label});
 }
 return {type:'routine',slots};
}

export function validateStudentGoalFields(input:Data,zone:string):StudentGoalFields{
 const raw=input.schedule as {type?:unknown;slots?:unknown}|undefined;
 if(raw?.type!=='routine')return validateScheduledGoalFields(input,zone) as StudentGoalFields;
 const schedule=parseRoutine(raw);
 const chosenZone=input.timeZone===undefined?zone:input.timeZone;
 if(!validTimeZone(chosenZone))throw new HttpError(400,'Choose a valid time zone.');
 const base=validateScheduledGoalFields({...input,schedule:{type:'daily',time:schedule.slots[0].time}},zone);
 return {...base,schedule};
}

function routineOccurrence(schedule:StudentRoutineSchedule,timeZone:string,date:string):number|null{
 const weekday=new Date(`${date}T12:00:00Z`).getUTCDay();
 const times=schedule.slots.filter(slot=>slot.weekday===weekday).map(slot=>zonedTimeToUtc(date,slot.time,timeZone));
 return times.length?Math.min(...times):null;
}

export function nextStudentGoalOccurrence(schedule:StudentGoalSchedule,timeZone:string,after:number):number|null{
 if(schedule.type!=='routine')return nextOccurrence(schedule,timeZone,after);
 if(!validTimeZone(timeZone))return null;
 const start=localDateTime(after,timeZone).date;
 for(let offset=0;offset<=7;offset++){
  const at=routineOccurrence(schedule,timeZone,addLocalDays(start,offset));
  if(at!==null&&at>after)return at;
 }
 return null;
}

export function previousStudentGoalOccurrence(schedule:StudentGoalSchedule,timeZone:string,at:number):number|null{
 if(schedule.type==='once'){
  const occurrence=zonedTimeToUtc(schedule.date,schedule.time,timeZone);
  return occurrence<=at?occurrence:null;
 }
 const current=localDateTime(at,timeZone).date;
 for(let offset=0;offset<=7;offset++){
  const date=addLocalDays(current,-offset);
  const occurrence=schedule.type==='routine'?routineOccurrence(schedule,timeZone,date):(()=>{
   if(schedule.type==='weekly'&&new Date(`${date}T12:00:00Z`).getUTCDay()!==schedule.weekday)return null;
   return zonedTimeToUtc(date,schedule.time,timeZone);
  })();
  if(occurrence!==null&&occurrence<=at)return occurrence;
 }
 return null;
}

export function workoutSessionAt(schedule:StudentGoalSchedule,timeZone:string,regularAt:number):string|undefined{
 if(schedule.type!=='routine')return undefined;
 const {date}=localDateTime(regularAt,timeZone);
 const sessionOn=(day:string)=>{
  const weekday=new Date(`${day}T12:00:00Z`).getUTCDay();
  return schedule.slots.find(slot=>slot.weekday===weekday&&zonedTimeToUtc(day,slot.time,timeZone)===regularAt)?.label;
 };
 // A calendar gap can shift a nominal session into the next date. If both dates resolve to the same instant, keep the effective date's session.
 return sessionOn(date)??sessionOn(addLocalDays(date,-1));
}
