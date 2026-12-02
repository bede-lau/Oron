import {requestedTone} from './accountability-conversation';
import {validTimeZone} from './schedule-time';
import type {StudentRoutineSchedule} from './student-workout-routine';

const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const slotsPrompt='Which sessions do you want each week? Include a weekday, time and your own label. For example, “Monday at 18:00 Campus walk; Thursday at 07:30 Gym”.';

type WorkoutFields={title:string;nextStep:string;timeZone:string;tone:'gentle'|'direct';schedule:StudentRoutineSchedule};

export type WorkoutDraft={
 kind:'workout';expiresAt:number;waitingFor:'title'|'nextStep'|'schedule'|'timeZone'|'tone'|'confirmation';fields:Partial<WorkoutFields>;
};

export function workoutSetupIntent(text:string){
 return /^(?:(?:please|could you|can you) )?(?:set up|create|plan|start|track)(?: (?:a|my))? workout routine[.!]?$/iu.test(text);
}

const clean=(value:string,limit:number)=>value.length<=limit&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value)?value:'';

function workoutSchedule(text:string):StudentRoutineSchedule|null{
 const lines=text.split(/[;\n]/u).map(line=>line.trim()).filter(Boolean),slots:StudentRoutineSchedule['slots']=[];
 if(!lines.length||lines.length>7)return null;
 for(const line of lines){
  const match=/^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s+for\s+|\s*[:–—-]\s*|\s+)(.+)$/iu.exec(line);
  if(!match)return null;
  const [,name,hours,minutes,meridiem,description]=match;
  const hour=Number(hours),minute=Number(minutes??'0'),mode=meridiem?.toLowerCase();
  if((!mode&&!minutes)||minute>59||hour<(mode?1:0)||hour>(mode?12:23))return null;
  const weekday=days.findIndex(day=>day.toLowerCase()===name.toLowerCase()),label=clean(description.trim(),80);
  if(!label||slots.some(slot=>slot.weekday===weekday))return null;
  slots.push({weekday,time:String(mode?hour%12+(mode==='pm'?12:0):hour).padStart(2,'0')+':'+String(minute).padStart(2,'0'),label});
 }
 return {type:'routine',slots};
}

export function workoutSetupTurn(text:string,prior:WorkoutDraft|undefined,now:number){
 if(!prior){
  const draft:WorkoutDraft={kind:'workout',expiresAt:now+30*60_000,waitingFor:'title',fields:{}};
  return {draft,summary:'What would you like to call your private workout routine?'};
 }
 const draft={...prior,fields:{...prior.fields}};
 switch(draft.waitingFor){
  case 'title':{
   const title=clean(text,120);
   if(!title)return {draft,summary:'Give your routine a short name of up to 120 characters.'};
   draft.fields.title=title;draft.waitingFor='nextStep';
   return {draft,summary:'What’s one small way you’d like to get ready? For example, “Pack my gym bag”.'};
  }
  case 'nextStep':{
   const nextStep=clean(text,500);
   if(!nextStep)return {draft,summary:'Choose one preparation step in your own words.'};
   draft.fields.nextStep=nextStep;draft.waitingFor='schedule';
   return {draft,summary:slotsPrompt};
  }
  case 'schedule':{
   const schedule=workoutSchedule(text);
   if(!schedule)return {draft,summary:'Give each session a different weekday, a clear time, and a short label. '+slotsPrompt};
   draft.fields.schedule=schedule;draft.waitingFor='timeZone';
   return {draft,summary:'Which time zone should the sessions use? For example, Europe/London.'};
  }
  case 'timeZone':{
   if(!validTimeZone(text))return {draft,summary:'Choose a time zone such as Europe/London or UTC.'};
   draft.fields.timeZone=text;draft.waitingFor='tone';
   return {draft,summary:'Would you like gentle or direct check-ins?'};
  }
  case 'tone':{
   const tone=requestedTone(text);
   if(!tone)return {draft,summary:'Choose gentle or direct.'};
   draft.fields.tone=tone;draft.waitingFor='confirmation';
   return {draft,summary:workoutReviewText(draft.fields as WorkoutFields)};
  }
  case 'confirmation':
   return {draft,summary:'Reply “confirm goal” to save this routine or “cancel goal” to discard it.'};
 }
}

function workoutReviewText(fields:WorkoutFields){
 return [
  'Review your private workout routine',fields.title,
  ...fields.schedule.slots.map(slot=>days[slot.weekday]+' '+slot.time+' · '+slot.label),
  'Time zone: '+fields.timeZone,'Preparation: '+fields.nextStep,'Tone: '+fields.tone,
  'Check-ins appear in your private workspace. You can choose Telegram there later.',
  'Reply “confirm goal” to save or “cancel goal” to discard.',
 ].join('\n');
}
