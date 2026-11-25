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
 oneOffDueDateMentioned?:boolean;
};

const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const blank=():AccountabilitySetupDraft=>({proposalId:crypto.randomUUID(),expiresAt:Date.now()+30*60_000,goal:null,nextStep:null,cadence:null,timeZone:null,tone:null,waitingFor:'goal',oneOffDueDateMentioned:false});
const nextMissing=(draft:AccountabilitySetupDraft):AccountabilitySetupDraft['waitingFor']=>!draft.goal?'goal':!draft.nextStep?'nextStep':!draft.cadence?'cadence':!draft.timeZone?'timeZone':!draft.tone?'tone':'confirmation';
const clean=(value:string,max:number)=>{const normalized=value.trim().replace(/\s+/g,' ');return normalized&&normalized.length<=max?normalized:null;};
const mentionsOneOffDueDate=(text:string)=>{
 const explicit=/\b(?:by|due(?:\s+on)?|deadline(?:\s+is|\s*:)?)\s+(?:the\s+)?(?:today\b|tomorrow\b|tonight\b|end\s+of\s+(?:today|this\s+week|the\s+week|this\s+month|the\s+month)|(?:this|next)\s+(?:week|weekend|month|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|\d{1,2}(?:st|nd|rd|th)?(?:\s+[A-Za-z]+)?|[A-Za-z]+\s+\d{1,2}(?:st|nd|rd|th)?)/i.test(text);
 const actionDeadline=/\b(?:finish|complete|submit|send|write|read|practice|study|draft|turn\s+in)\b[\s\S]{0,160}(?<!and )\b(?:today|tomorrow|tonight)\s*[.!?]?$/i.test(text);
 return explicit||actionDeadline;
};
const dueDateNotice=(draft:AccountabilitySetupDraft)=>draft.oneOffDueDateMentioned?'\n\nThis setup schedules recurring check-ins only. It does not schedule a one-off deadline or reminder for the date you mentioned.':'';
const includeDueDateMention=(draft:AccountabilitySetupDraft,text:string)=>{if(mentionsOneOffDueDate(text))draft.oneOffDueDateMentioned=true;return draft;};
const question=(field:AccountabilitySetupDraft['waitingFor'])=>({
 goal:'What exact study goal or unfinished commitment should I track? I’ll save only the wording you provide.',
 nextStep:'What is one small next step for that goal?',
 cadence:'When should I check in? Give a daily time, such as “daily at 18:00”, or a weekly day and time, such as “weekly on Tuesday at 18:00”.',
 timeZone:'Which IANA time zone should that schedule use? For example, Europe/London or America/New_York.',
 tone:'Which check-in tone do you want: gentle or direct?',
 confirmation:'',
}[field]);

function conversationalGoal(text:string){
 const prompt=/^(?:(?:please|can you|could you)\s+)?(?:help me (?:stay consistent with|stick (?:with|to)|keep up with)|hold me accountable (?:for|to)|keep me on track with)\s+(.+?)(?=[.!?;,]|\s+(?:and\s+)?(?:check in|check on me|every |each |daily |weekly )|$)/i.exec(text);
 const stated=/^I (?:want to|would like to|keep putting off|am trying to|[’']m trying to)\s+(.+?)[.!?;,]\s*(?:can you |could you |please )?(?:check in(?: on me)?|keep me accountable|hold me accountable)\b/i.exec(text);
 return clean((prompt??stated)?.[1]??'',120);
}
function cadenceWording(text:string){
 return text.replace(/\b(?:each|every) day\b/gi,'daily')
  .replace(/\b(?:each|every) (Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\b/gi,'weekly on $1')
  .replace(/\bon (Sundays|Mondays|Tuesdays|Wednesdays|Thursdays|Fridays|Saturdays)\b/gi,(_,day:string)=>'weekly on '+day.slice(0,-1));
}
export function requestedTone(text:string):AccountabilitySetupDraft['tone']{
 const value=text.trim().replace(/[.!]+$/,'').toLowerCase();
 if(/^(?:please )?(?:keep (?:it|them) |be |use (?:a )?)?(?:gentle|encouraging|gentler|more encouraging)(?: tone| check-ins?)?(?: please)?$/.test(value))return 'gentle';
 if(/^(?:please )?(?:keep (?:it|them) |be |use (?:a )?)?(?:direct|more direct|straightforward)(?: tone| check-ins?)?(?: please)?$/.test(value))return 'direct';
 return null;
}

export function isAccountabilitySetupIntent(text:string){
 const value=text.trim();
 if(/^(?:summari[sz]e|quote|repeat|translate|explain|what does)\b/i.test(value)||/^['"“‘][\s\S]*['"”’]$/.test(value))return false;
 if(conversationalGoal(value))return true;
 const direct=/^(?:(?:please|could you|can you|i want to|i'd like to|i would like to)\s+)?(?:set up|create|start|track|keep me accountable|help me stay on track|help me finish|help me study)\b/i.test(value);
 const wantsGoal=/^(?:i want|i'd like|i would like|i need)\s+(?:to\s+set\s+up\s+)?(?:a|an)\b[\s\S]{0,100}\b(?:study|assignment|coursework|exam|dissertation|commitment|unfinished)\s+goal\b/i.test(value);
 const commitmentIntent=/^(?:(?:please|could you|can you)\s+)?(?:i have|i want|i need|help me|set up|create|track|keep me accountable|stay accountable)\b[\s\S]{0,180}\b(?:unfinished|uncompleted)?\s*commitment\b/i.test(value);
 return (direct||wantsGoal||commitmentIntent)
  && /\b(?:study|studying|assignment|coursework|exam|dissertation|commitment|goal|unfinished|finish|workouts?|fitness|running|training)\b/i.test(value);
}

export function explicitCadence(text:string):AccountabilitySetupDraft['cadence']{
 text=cadenceWording(text);
 if(/\b(?:daily|weekly)\b[^.!?;\n]{0,65}\b(?:and|or)\s+(?:(?:also|on|at|every|each)\s+)*(?:daily|weekly|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|\d{1,2}(?::\d\d)?\s*(?:am|pm))\b/i.test(text))return null;
 const timeText='(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?';
 const daily=new RegExp(`\\bdaily(?:\\s+at)?\\s+${timeText}\\b(?!:)`,'i').exec(text);
 const weekly=new RegExp(`\\bweekly(?:\\s+on)?\\s+(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\\s+at\\s+${timeText}\\b(?!:)`,'i').exec(text);
 const match=daily||weekly;if(!match)return null;
 const offset=daily?1:2,hour=Number(match[offset]),minute=Number(match[offset+1]||'0'),meridiem=match[offset+2]?.toLowerCase();
 if(!meridiem&&!match[offset+1])return null;
 if(minute>59||hour<(meridiem?1:0)||hour>(meridiem?12:23))return null;
 const normalizedHour=meridiem?(hour%12+(meridiem==='pm'?12:0)):hour;
 const time=`${String(normalizedHour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;
 return daily?{type:'daily',time}:{type:'weekly',time,weekday:weekdays.findIndex(day=>day.toLowerCase()===match[1].toLowerCase())};
}
function explicitGoal(text:string){
 const exactCall=/\b(?:call it|name it)\s+exactly\s*[:=]?\s*(.+?)(?=\s+(?:the\s+)?next step\b|$)/i.exec(text);
 if(exactCall)return clean(exactCall[1].replace(/[.!?]+$/,'').replace(/^['"“‘]|['"”’]$/g,''),120);
 const labelled=/\bgoal(?: title)?\b[^:\n]{0,120}:\s*(.+?)(?=\s+(?:the\s+)?next step\b|\n|$)/i.exec(text);
 if(labelled)return clean(labelled[1].replace(/[.!?]+$/,'').replace(/^['"“‘]|['"”’]$/g,''),120);
 const commitment=/\b(?:(?:unfinished|uncompleted)\s+)?commitment\s*(?::\s*|is\s+|to\s+)(.+?)(?=\s+(?:(?:the\s+)?next step\b|daily\b|weekly\b|at\s+\d)\b|\n|$)/i.exec(text);
 if(commitment)return clean(commitment[1].replace(/[.!?]+$/,'').replace(/^['"“‘]|['"”’]$/g,''),120);
 const match=/\b(?:help me study|track my study goal(?: of)?|keep me accountable for|help me finish)\s+(.+?)(?=\s+(?:daily|weekly|tomorrow|by\s+|at\s+)\b|[.!?]|$)/i.exec(text);
 return match?clean(match[1],120):conversationalGoal(text);
}
function explicitNextStep(text:string){
 const match=/\b(?:the\s+)?next step\s*(?::|is\b|should be\b)\s*(.+?)(?=\s+(?:the\s+)?(?:check-ins?|schedule|time zone|tone)\b|\n|$)/i.exec(text);
 return match?clean(match[1].replace(/[.!?]+$/,'').replace(/^['"“‘]|['"”’]$/g,''),500):null;
}
export function explicitTimeZone(text:string){
 text=cadenceWording(text);
 const schedule=/\b(?:daily(?:\s+at)?\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|weekly(?:\s+on)?\s+(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\s+at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b([\s\S]*)/i.exec(text);
 const candidate=/^\s*(?:in\s+|time\s+zone\s*[:=]?\s*)?([A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)+)(?=$|[\s.,;!?])/i.exec(schedule?.[1]??'')?.[1];
 if(!candidate)return null;
 try{new Intl.DateTimeFormat('en',{timeZone:candidate}).format();return candidate;}catch{return null;}
}
type SetupDefaults={timeZone?:string;tone?:'gentle'|'direct';telegramReady?:boolean;delivery?:'student-workspace'};
function reviewSummary(draft:AccountabilitySetupDraft,defaults:SetupDefaults){
 const cadence=draft.cadence!;
 const schedule=`${cadence.type==='daily'?'Daily':`Weekly on ${weekdays[cadence.weekday!]}`} at ${cadence.time}`;
 const delivery=defaults.delivery==='student-workspace'?'Your private student workspace':defaults.telegramReady?'Telegram paired chat':'Telegram paired chat (not connected yet; delivery requires setup in Settings)';
 return `Please review this goal setup:\n\nGoal: ${draft.goal}\nNext step: ${draft.nextStep}\nCheck-ins: ${schedule}\nTime zone: ${draft.timeZone}\nTone: ${draft.tone}\nDelivery: ${delivery}\n\nNothing has been saved or scheduled yet. Reply “confirm goal” to create it, or “cancel goal” to discard it.${dueDateNotice(draft)}`;
}
function correctReviewedDraft(message:string,draft:AccountabilitySetupDraft){
 const next={...draft};let changed=false;
 const tone=requestedTone(message);if(tone){next.tone=tone;changed=true;}
 const goal=/\b(?:set|change|update)\s+(?:the\s+)?goal(?:\s+title)?\s+exactly\s+to\s*[:=]?\s*(.+?)(?=\s+(?:and\s+)?keep\s+(?:the\s+)?next step\b|$)/i.exec(message)
  ||/\b(?:set|change|update)\s+(?:the\s+)?goal title\s+to\s*[:=]?\s*(.+?)(?=\n|$)/i.exec(message);
 if(goal){const value=clean(goal[1].replace(/[.!?]+$/,'').replace(/^['"“‘]|['"”’]$/g,''),120);if(value){next.goal=value;changed=true;}}
 const step=/\b(?:keep|set|change|update)\s+(?:the\s+)?next step\s+(?:exactly\s+)?(?:as|to)\s*[:=]?\s*(.+?)(?=\n|$)/i.exec(message);
 if(step){const value=clean(step[1].replace(/[.!?]+$/,'').replace(/^['"“‘]|['"”’]$/g,''),500);if(value){next.nextStep=value;changed=true;}}
 if(/^\s*(?:please\s+)?(?:set|change|update)\b/i.test(message)&&/\b(?:check-?ins?|schedule|cadence|time)\b/i.test(message)){
  const cadence=explicitCadence(message),timeZone=explicitTimeZone(message);
  if(cadence){next.cadence=cadence;changed=true;}
  if(timeZone){next.timeZone=timeZone;changed=true;}
 }
 return changed?next:null;
}

export function accountabilitySetupFromTurn(text:string,prior:Data|null,defaults:SetupDefaults={}){
 const message=text.trim();
 const existing=prior&&typeof prior==='object'&&prior.accountabilitySetup&&typeof prior.accountabilitySetup==='object'
  ? prior.accountabilitySetup as AccountabilitySetupDraft:null;
 if(/^cancel goal[.!]?$/i.test(message))return {kind:'reply' as const,summary:'Okay, I cancelled this goal setup. Nothing was saved or scheduled.',draft:null};
 if(existing&&(!Number.isFinite(existing.expiresAt)||existing.expiresAt<Date.now()))return {kind:'reply' as const,summary:'This goal proposal expired without being saved. Ask me to set it up again if you still want check-ins.',draft:null};
 if(!existing){
  if(!isAccountabilitySetupIntent(message))return null;
  const draft=blank();
  draft.oneOffDueDateMentioned=mentionsOneOffDueDate(message);
  draft.goal=explicitGoal(message);draft.nextStep=explicitNextStep(message);draft.cadence=explicitCadence(message);
  if(draft.cadence){const timeZone=explicitTimeZone(message);if(timeZone)draft.timeZone=timeZone;}
  if(!draft.timeZone&&defaults.timeZone){try{new Intl.DateTimeFormat('en',{timeZone:defaults.timeZone}).format();draft.timeZone=defaults.timeZone;}catch{/* invalid profile value is never used */}}
  const toneClause=message.split(/[.!?;,]/).map(requestedTone).filter(Boolean);
  draft.tone=toneClause.length===1?toneClause[0]!:defaults.tone??null;
  draft.waitingFor=nextMissing(draft);
  const summary=draft.waitingFor==='confirmation'?reviewSummary(draft,defaults):`${question(draft.waitingFor)}${dueDateNotice(draft)}`;
  return {kind:'reply' as const,summary,draft};
 }
 if(existing.waitingFor==='confirmation'){
  if(/^confirm goal[.!]?$/i.test(message))return {kind:'confirm' as const,draft:existing};
  const current=includeDueDateMention({...existing},message);
  const corrected=correctReviewedDraft(message,current);
  if(corrected)return {kind:'reply' as const,summary:reviewSummary(includeDueDateMention(corrected,message),defaults),draft:corrected};
  return {kind:'reply' as const,summary:`Nothing has been saved yet. To edit the review, state the exact goal title or next step you want, or change the check-in schedule. Reply “confirm goal” to create it, or “cancel goal” to discard it.${dueDateNotice(current)}`,draft:current};
 }
 const draft=includeDueDateMention({...existing},message);
 if(draft.waitingFor==='goal'){
  const value=clean(message,120);if(!value)return {kind:'reply' as const,summary:message.length>120?'Please give the exact goal wording in 120 characters or fewer.':question('goal'),draft};
  draft.goal=value;draft.waitingFor='nextStep';
 }else if(draft.waitingFor==='nextStep'){
  const value=clean(message,500);if(!value)return {kind:'reply' as const,summary:message.length>500?'Please give the exact next-step wording in 500 characters or fewer.':question('nextStep'),draft};
  draft.nextStep=value;draft.waitingFor='cadence';
 }else if(draft.waitingFor==='cadence'){
  const parsed=explicitCadence(message);
  if(!parsed)return {kind:'reply' as const,summary:'Please give the cadence explicitly as “daily at HH:MM” or “weekly on Tuesday at HH:MM”. 24-hour time or am/pm is fine.',draft};
  draft.cadence=parsed;draft.timeZone=explicitTimeZone(message)||draft.timeZone;draft.waitingFor='timeZone';
 }else if(draft.waitingFor==='timeZone'){
  const value=clean(message,100);
  if(!value)return {kind:'reply' as const,summary:'Please give a valid IANA time zone such as Europe/London or America/New_York.',draft};
  try{new Intl.DateTimeFormat('en',{timeZone:value}).format();}catch{return {kind:'reply' as const,summary:'That does not look like a valid IANA time zone. Please give one such as Europe/London or America/New_York.',draft};}
  draft.timeZone=value;draft.waitingFor='tone';
 }else if(draft.waitingFor==='tone'){
  const value=requestedTone(message);
  if(!value)return {kind:'reply' as const,summary:'Please choose exactly “gentle” or “direct” for the check-in tone.',draft};
  draft.tone=value;draft.waitingFor='confirmation';
 }else{
  return {kind:'reply' as const,summary:'Nothing has been saved yet. Reply “confirm goal” to create this goal and enable its check-ins, or “cancel goal” to discard it.',draft};
 }
 draft.waitingFor=nextMissing(draft);
 if(draft.waitingFor!=='confirmation')return {kind:'reply' as const,summary:`${question(draft.waitingFor)}${dueDateNotice(draft)}`,draft};
 return {kind:'reply' as const,summary:reviewSummary(draft,defaults),draft};
}

export function accountabilityGoalInput(draft:AccountabilitySetupDraft):Data{
 if(!draft.goal||!draft.nextStep||!draft.cadence||!draft.timeZone||!draft.tone||draft.waitingFor!=='confirmation')throw new Error('The goal setup is incomplete.');
 return {title:draft.goal,nextStep:draft.nextStep,schedule:draft.cadence,timeZone:draft.timeZone,tone:draft.tone};
}
