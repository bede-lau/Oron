import type {Data} from './store';

export type AccountabilitySetupDraft={
 proposalId:string;
 expiresAt:number;
 goal:string|null;
 nextStep:string|null;
 cadence:{type:'daily'|'weekly';time:string;weekday?:number}|null;
 timeZone:string|null;
 tone:'gentle'|'direct'|null;
 waitingFor:'goal'|'nextStep'|'cadence'|'timeZone'|'tone'|'confirmation';
};

const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const blank=():AccountabilitySetupDraft=>({proposalId:crypto.randomUUID(),expiresAt:Date.now()+30*60_000,goal:null,nextStep:null,cadence:null,timeZone:null,tone:null,waitingFor:'goal'});
const nextMissing=(draft:AccountabilitySetupDraft):AccountabilitySetupDraft['waitingFor']=>!draft.goal?'goal':!draft.nextStep?'nextStep':!draft.cadence?'cadence':!draft.timeZone?'timeZone':!draft.tone?'tone':'confirmation';
const clean=(value:string,max:number)=>{const normalized=value.trim().replace(/\s+/g,' ');return normalized&&normalized.length<=max?normalized:null;};
const question=(field:AccountabilitySetupDraft['waitingFor'])=>({
 goal:'What exact study goal or unfinished commitment should I track? I’ll save only the wording you provide.',
 nextStep:'What is one small next step for that goal?',
 cadence:'When should I check in? Give a daily time, such as “daily at 18:00”, or a weekly day and time, such as “weekly on Tuesday at 18:00”.',
 timeZone:'Which IANA time zone should that schedule use? For example, Europe/London or America/New_York.',
 tone:'Which check-in tone do you want: gentle or direct?',
 confirmation:'',
}[field]);

export function isAccountabilitySetupIntent(text:string){
 const value=text.trim();
 if(/^(?:summari[sz]e|quote|repeat|translate|explain|what does)\b/i.test(value)||/^['"“‘][\s\S]*['"”’]$/.test(value))return false;
 return /^(?:(?:please|could you|can you|i want to|i'd like to|i would like to)\s+)?(?:set up|create|start|track|keep me accountable|help me stay on track|help me finish|help me study)\b/i.test(value)
  && /\b(?:study|studying|assignment|coursework|exam|dissertation|commitment|goal|unfinished|finish)\b/i.test(value);
}

function explicitCadence(text:string):AccountabilitySetupDraft['cadence']{
 const timeText='(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?';
 const daily=new RegExp(`\\bdaily(?:\\s+at)?\\s+${timeText}\\b`,'i').exec(text);
 const weekly=new RegExp(`\\bweekly(?:\\s+on)?\\s+(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\\s+at\\s+${timeText}\\b`,'i').exec(text);
 const match=daily||weekly;if(!match)return null;
 const offset=daily?1:2,hour=Number(match[offset]),minute=Number(match[offset+1]||'0'),meridiem=match[offset+2]?.toLowerCase();
 if(!meridiem&&!match[offset+1])return null;
 if(minute>59||hour<1||hour>(meridiem?12:23)||(!meridiem&&hour>23))return null;
 const normalizedHour=meridiem?(hour%12+(meridiem==='pm'?12:0)):hour;
 const time=`${String(normalizedHour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;
 return daily?{type:'daily',time}:{type:'weekly',time,weekday:weekdays.indexOf(match[1])};
}
function explicitGoal(text:string){
 const match=/\b(?:help me study|track my study goal(?: of)?|keep me accountable for|help me finish)\s+(.+?)(?=\s+(?:daily|weekly|tomorrow|by\s+|at\s+)\b|[.!?]|$)/i.exec(text);
 return match?clean(match[1],120):null;
}

export function accountabilitySetupFromTurn(text:string,prior:Data|null,defaults:{timeZone?:string;tone?:'gentle'|'direct';telegramReady?:boolean}={}){
 const message=text.trim();
 const existing=prior&&typeof prior==='object'&&prior.accountabilitySetup&&typeof prior.accountabilitySetup==='object'
  ? prior.accountabilitySetup as AccountabilitySetupDraft:null;
 if(/^cancel goal[.!]?$/i.test(message))return {kind:'reply' as const,summary:'Okay, I cancelled this goal setup. Nothing was saved or scheduled.',draft:null};
 if(existing&&(!Number.isFinite(existing.expiresAt)||existing.expiresAt<Date.now()))return {kind:'reply' as const,summary:'This goal proposal expired without being saved. Ask me to set it up again if you still want check-ins.',draft:null};
 if(!existing){
  if(!isAccountabilitySetupIntent(message))return null;
  const draft=blank();
  draft.goal=explicitGoal(message);draft.cadence=explicitCadence(message);
  if(defaults.timeZone){try{new Intl.DateTimeFormat('en',{timeZone:defaults.timeZone}).format();draft.timeZone=defaults.timeZone;}catch{/* invalid profile value is never used */}}
  draft.tone=defaults.tone??null;
  draft.waitingFor=nextMissing(draft);
  return {kind:'reply' as const,summary:question(draft.waitingFor),draft};
 }
 if(existing.waitingFor==='confirmation'){
  if(!/^confirm goal[.!]?$/i.test(message))return {kind:'reply' as const,summary:'Nothing has been saved yet. Reply “confirm goal” to create this goal and enable its check-ins, or “cancel goal” to discard it.',draft:existing};
  return {kind:'confirm' as const,draft:existing};
 }
 const draft={...existing};
 if(draft.waitingFor==='goal'){
  const value=clean(message,120);if(!value)return {kind:'reply' as const,summary:message.length>120?'Please give the exact goal wording in 120 characters or fewer.':question('goal'),draft};
  draft.goal=value;draft.waitingFor='nextStep';
 }else if(draft.waitingFor==='nextStep'){
  const value=clean(message,500);if(!value)return {kind:'reply' as const,summary:message.length>500?'Please give the exact next-step wording in 500 characters or fewer.':question('nextStep'),draft};
  draft.nextStep=value;draft.waitingFor='cadence';
 }else if(draft.waitingFor==='cadence'){
  const parsed=explicitCadence(message);
  if(!parsed)return {kind:'reply' as const,summary:'Please give the cadence explicitly as “daily at HH:MM” or “weekly on Tuesday at HH:MM”. 24-hour time or am/pm is fine.',draft};
  draft.cadence=parsed;draft.waitingFor='timeZone';
 }else if(draft.waitingFor==='timeZone'){
  const value=clean(message,100);
  if(!value)return {kind:'reply' as const,summary:'Please give a valid IANA time zone such as Europe/London or America/New_York.',draft};
  try{new Intl.DateTimeFormat('en',{timeZone:value}).format();}catch{return {kind:'reply' as const,summary:'That does not look like a valid IANA time zone. Please give one such as Europe/London or America/New_York.',draft};}
  draft.timeZone=value;draft.waitingFor='tone';
 }else if(draft.waitingFor==='tone'){
  const value=/^gentle[.!]?$/i.test(message.trim())?'gentle':/^direct[.!]?$/i.test(message.trim())?'direct':null;
  if(!value)return {kind:'reply' as const,summary:'Please choose exactly “gentle” or “direct” for the check-in tone.',draft};
  draft.tone=value;draft.waitingFor='confirmation';
 }else{
  return {kind:'reply' as const,summary:'Nothing has been saved yet. Reply “confirm goal” to create this goal and enable its check-ins, or “cancel goal” to discard it.',draft};
 }
 draft.waitingFor=nextMissing(draft);
 if(draft.waitingFor!=='confirmation')return {kind:'reply' as const,summary:question(draft.waitingFor),draft};
 const cadence=draft.cadence!;
 const schedule=`${cadence.type==='daily'?'Daily':`Weekly on ${weekdays[cadence.weekday!]}`} at ${cadence.time}`;
 const delivery=defaults.telegramReady?'Telegram paired chat':'Telegram paired chat (not connected yet; delivery requires setup in Settings)';
 return {kind:'reply' as const,summary:`Please review this goal setup:\n\nGoal: ${draft.goal}\nNext step: ${draft.nextStep}\nCheck-ins: ${schedule}\nTime zone: ${draft.timeZone}\nTone: ${draft.tone}\nDelivery: ${delivery}\n\nNothing has been saved or scheduled yet. Reply “confirm goal” to create it, or “cancel goal” to discard it.`,draft};
}

export function accountabilityGoalInput(draft:AccountabilitySetupDraft):Data{
 if(!draft.goal||!draft.nextStep||!draft.cadence||!draft.timeZone||!draft.tone||draft.waitingFor!=='confirmation')throw new Error('The goal setup is incomplete.');
 return {title:draft.goal,nextStep:draft.nextStep,schedule:draft.cadence,timeZone:draft.timeZone,tone:draft.tone};
}
