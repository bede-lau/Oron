/**
 * Typed calendar task state for one conversation. The state is persisted only
 * as metadata on the assistant turn that produced it (owner + conversation
 * scoped, written by the same fenced append), so replay, forget and turn
 * fences apply to it exactly as to the answer. It distinguishes a bounded
 * read, event selection, an update draft and cancellation. Selection, resume
 * or "yes" never approves anything: drafts still need the action card.
 */
import {googleToken} from './google';
import {settings} from './store';
import {clockLabel} from './calendar-availability';
import {looksLikeCalendarAgendaRequest,parseCalendarDay,hasCalendarDateToken,parseCalendarRange} from './calendar-agenda-intent';
import {localDateTime,validTimeZone,zonedTimeToUtc} from './schedule-time';
import type {AgendaEvent,AgendaRead} from './calendar-agenda';
import type {CalendarUpdateAction} from './action-types';
import type {GoogleConnectionGuard} from './conversations';
import {requestsSupportedAction} from './action-preparation';
import {ADVICE,LEAD_IN,NEGATED,calendarTitleKey,hasOwnerEditAuthority,ownerDirectiveText,quotedCalendarLocation,quotedCalendarTarget} from './owner-authority';
export {normalizeCalendarMessage,ownerDirectiveText} from './owner-authority';
import type {AssistantReply} from './format';

export type CalendarTaskEvent={calendarId:string;eventId:string;title:string;start:number|null;end:number|null;allDay:boolean;location:string|null;url:string;etag?:string;updated?:string;recurringEventId?:string};
export type CalendarTaskSelection={calendarId:string;eventId:string;title:string;start:number;end:number;location:string|null;url:string;etag:string;updated:string;recurringEventId?:string;timeZone:string;date:string;selectedAt:number};
export type CalendarTaskChange={clock?:string;endClock?:string;location?:string;literalLocation?:boolean};
export type CalendarTaskHint={type:string|null;name:string|null;exactTitle?:string};
export type CalendarTaskPhase='needs_date'|'answered'|'select_target'|'choose_change'|'drafted'|'cancelled';
/** candidates are exactly the events shown to the owner; truncated counts matching events that were not shown. */
export type CalendarTask={v:1;operation:'read'|'update';phase:CalendarTaskPhase;date:string|null;label:string|null;timeZone:string;hint:CalendarTaskHint;candidates:CalendarTaskEvent[];truncated:number;readAt:number|null;selection:CalendarTaskSelection|null;change:CalendarTaskChange|null;actionId:string|null;paused:CalendarTask|null;pausedIntent:boolean};

const MAX_CANDIDATES=8,DISPLAY_LIMIT=5;
const PHASES:CalendarTaskPhase[]=['needs_date','answered','select_target','choose_change','drafted','cancelled'];
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const str=(value:unknown,max:number)=>typeof value==='string'&&value.length<=max?value:null;
const validDate=(value:unknown):value is string=>{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const instant=new Date(value+'T00:00:00Z');return Number.isFinite(instant.getTime())&&instant.toISOString().slice(0,10)===value;};
const finite=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:null;
const clockValue=(value:unknown)=>typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)?value:undefined;

function parseEvent(value:unknown):CalendarTaskEvent|null{
 if(!record(value))return null;
 const calendarId=str(value.calendarId,254),eventId=str(value.eventId,1024),title=str(value.title,300),url=str(value.url,2000);
 if(!calendarId||!eventId||!/^[a-zA-Z0-9_-]+$/.test(eventId)||!title||!url)return null;
 const etag=str(value.etag,500),updated=str(value.updated,80),recurringEventId=str(value.recurringEventId,1024);
 return {calendarId,eventId,title,start:finite(value.start),end:finite(value.end),allDay:value.allDay===true,location:str(value.location,300),url,...(etag?{etag}:{}),...(updated?{updated}:{}),...(recurringEventId?{recurringEventId}:{})};
}
function parseSelection(value:unknown):CalendarTaskSelection|null{
 const event=parseEvent(value);if(!event||!record(value))return null;
 const start=finite(value.start),end=finite(value.end),selectedAt=finite(value.selectedAt);
 if(start===null||end===null||selectedAt===null||!event.etag||!event.updated||!validTimeZone(value.timeZone)||!validDate(value.date))return null;
 return {calendarId:event.calendarId,eventId:event.eventId,title:event.title,start,end,location:event.location,url:event.url,etag:event.etag,updated:event.updated,...(event.recurringEventId?{recurringEventId:event.recurringEventId}:{}),timeZone:value.timeZone as string,date:value.date as string,selectedAt};
}
/** Strict, backward-compatible decoder: legacy turns without a valid state have none. */
export function parseCalendarTask(value:unknown,depth=0):CalendarTask|null{
 if(!record(value)||value.v!==1||(value.operation!=='read'&&value.operation!=='update')||!PHASES.includes(value.phase as CalendarTaskPhase)||!validTimeZone(value.timeZone))return null;
 const exactTitle=record(value.hint)?str(value.hint.exactTitle,200):null;
 const hint=record(value.hint)?{type:str(value.hint.type,40),name:str(value.hint.name,60),...(exactTitle?{exactTitle}:{})}:{type:null,name:null};
 const location=record(value.change)?str(value.change.location,180):null;
 const change=record(value.change)?{...(clockValue(value.change.clock)?{clock:clockValue(value.change.clock)}:{}),...(clockValue(value.change.endClock)?{endClock:clockValue(value.change.endClock)}:{}),
  ...(location?{location,...(value.change.literalLocation===true?{literalLocation:true}:{})}:{})}:null;
 return {v:1,operation:value.operation,phase:value.phase as CalendarTaskPhase,date:validDate(value.date)?value.date:null,label:str(value.label,40),timeZone:value.timeZone as string,hint,
  candidates:(Array.isArray(value.candidates)?value.candidates:[]).slice(0,MAX_CANDIDATES).map(parseEvent).filter((item):item is CalendarTaskEvent=>!!item),
  truncated:typeof value.truncated==='number'&&Number.isInteger(value.truncated)&&value.truncated>0&&value.truncated<10_000?value.truncated:0,
  readAt:finite(value.readAt),selection:parseSelection(value.selection),change:change&&Object.keys(change).length?change:null,actionId:str(value.actionId,200),
  paused:depth===0?parseCalendarTask(value.paused,1):null,pausedIntent:value.pausedIntent===true};
}

// ---------------------------------------------------------------- recognizers
const EVENT_NOUN=/\b(?:events?|dinner|lunch|breakfast|brunch|coffee|drinks|meeting|call|appointment|plans?|booking|reservation|catch[- ]?up)\b/i;
const CAL_NOUN=/\b(?:calendar|schedule|agenda|diary)\b/i;
const READ_EXISTENCE=/\b(?:is there|are there|do i have|have i got|got anything|anything (?:on|for|planned))\b/i;
const READ_CONFIRM=/\b(?:confirm|check|verify|look(?:\s+(?:at|in))?|see)\b[^.?!]{0,40}\b(?:calendar|schedule|agenda|diary)\b/i;
const CREATE=/\b(?:book|create|add|invite|send|put\s+(?:it\s+)?(?:on|in)|make\s+(?:a|an|me)\b|schedule\s+(?:a|an|the|this|that|it|me|my|us)\b|draft)\b/i;
const EDIT=/\b(?:edit|change|move|reschedule|update|modify|shift|push(?:\s+(?:it\s+)?back)?|bring\s+(?:it\s+)?forward|amend)\b/i;
const NON_CALENDAR_TARGET=/\b(?:e-?mails?|notion|doc(?:ument)?s?|tasks?|reminders?|note|password|settings?)\b/i;
const AVAILABILITY=/\b(?:free|availability|available|open slots?|spare time|when am i|do i have (?:any )?(?:time|room|space))\b/i;
const EXPLICIT_EXISTING=/\b(?:edit|change|move|reschedule|update|modify)\s+(?:an?|my|the|that|this)\s+(?:existing\s+)?(?:event|dinner|lunch|breakfast|meeting|call|appointment|coffee|booking)\b/i;
const NAME_STOP=new Set(['my','me','the','a','an','you','it','that','this','calendar','google','them','us','him','her']);

const eligibleText=(message:string)=>message.length<=300&&!/[\r\n]/.test(message)&&!/https?:\/\//i.test(message);
const INDEPENDENT=/^(?:please\s+|also\s+|first,?\s+|then\s+|now\s+)*(?:(?:can|could|would|will)\s+you\s+)?(?:send|e-?mail|reply|forward|search|find|look\s+up|google|research|summari[sz]e|write|draft|compose|create|add|book|remind|schedule|tell\s+me|show\s+me|explain|translate|call|text|message)\b/i;
const CLOCK_X='(?:\\d{1,2}(?:[:.]\\d{2})?\\s*(?:am|pm)|noon)';
const ASK_PREFIX='(?:(?:can|could|would|will)\\s+you\\s+)?(?:(?:please|just)\\s+)*';
/** The validated shapes of an answer to "what should I change?". */
const CHANGE_ANSWER=[
 new RegExp(`^${ASK_PREFIX}(?:(?:make|move|change|set|push|bring|shift|put)\\s+it\\s+(?:to|at|for)\\s+|(?:change|set|move|make)\\s+(?:the\\s+)?(?:start\\s+)?time\\s+(?:to|at)\\s+|(?:to|at|for|how\\s+about|maybe|let'?s\\s+do|make\\s+it)\\s+)?${CLOCK_X}(?:\\s+instead)?(?:\\s+please)?$`,'i'),
 new RegExp(`^${ASK_PREFIX}(?:(?:change|set|make|move|push)\\s+(?:the\\s+)?end(?:\\s+time)?\\s+(?:to|at)|(?:it\\s+should\\s+)?ends?\\s+at|ending\\s+at)\\s+${CLOCK_X}(?:\\s+please)?$`,'i'),
 new RegExp(`^${ASK_PREFIX}(?:(?:change|set|make|move|update)\\s+(?:the\\s+)?(?:location|venue|place|address)\\s+(?:to|as)|(?:the\\s+)?(?:location|venue|place|address)\\s+(?:to|as|is|should\\s+be|:))\\s+[^?]{1,180}$`,'i'),
];
/** Polite wrappers around a field value ("8pm please", "Can you make it 8pm?") carry no meaning of their own. */
const POLITE_EDGES=(text:string)=>text.replace(/[,\s]*\bplease[.!?]*$/i,'').replace(/^(?:(?:can|could|would|will)\s+you\s+)?(?:(?:please|just)\s+)*/i,'').replace(/[.!?]+$/,'').trim();
/**
 * Positive direct-read admission: an existence/agenda question or a direct
 * check/confirm request at a clause start. Requests for instructions ("explain
 * how to check my calendar") never reach the provider.
 */
const READ_ADMISSION=/(?:^|[,;.!?]\s*)(?:(?:please|just)\s+)*(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:check|confirm|verify|look\s+(?:at|in)|see|show\s+me|tell\s+me|list|return|get|give\s+me|fetch|pull(?:\s+up)?|read(?:\s+me|\s+out)?|grab|send\s+me|share|display|retrieve|bring\s+up)\b|^(?:is|are)\s+there\b|^(?:do|did)\s+i\s+have\b|^have\s+i\s+got\b|^(?:got\s+)?anything\b|^what(?:'s|\s+is|\s+do\s+i\s+have|\s+have\s+i\s+got|\s+am\s+i\s+doing)\b|^when(?:'s|\s+is)\b/i;
const SELECTION_VERBS=/\b(?:send|search|find|look|write|draft|create|add|book|remind|schedule|tell|show|explain|call|text|e-?mail|change|move|edit|make|set|update|should|could|would|can|will|recommend|cancel|delete)\b/i;
const answerText=(message:string)=>POLITE_EDGES((ownerDirectiveText(message)||'').replace(LEAD_IN,''));
export function isChangeAnswer(message:string){const text=answerText(message);return !!text&&CHANGE_ANSWER.some(pattern=>pattern.test(text));}
/** The validated shapes of an answer to "which one?": ordinal, "the 7pm one", yes, or a short bare title. */
export function isSelectionAnswer(message:string){
 const text=answerText(message).toLowerCase();if(!text)return false;
 if(/^(?:the\s+)?(?:first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|last)(?:\s+one)?(?:\s+please)?$/.test(text)||/^the\s+\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\s+one$/.test(text))return true;
 if(/^(?:yes|yeah|yep|yup|correct|right|that one|this one|that's (?:it|the one|right)|it is|sure)(?:,?\s+(?:that|this) one)?$/.test(text))return true;
 return text.split(' ').length<=5&&!SELECTION_VERBS.test(text)&&!/\?$/.test(text);
}
/** A short answer to the pending field or selection, not an independent new request. */
export function isFieldAnswer(message:string){
 const text=ownerDirectiveText(message);
 // A modal "can you …?" is a request, not a question; other questions are never field values.
 if(!text)return false;
 const modal=/^(?:(?:can|could|would|will)\s+you)\b/i.test(text.replace(LEAD_IN,''));
 return !ADVICE.test(text)&&!NEGATED.test(text)&&!NON_CALENDAR_TARGET.test(text)&&text.split(' ').length<=8&&!INDEPENDENT.test(text)&&!requestsSupportedAction(message)&&(modal||!/\?\s*$/.test(text.replace(/\bthe\s+\S+\s+one\?$/i,'')));
}
export function isCalendarReadQuestion(message:string){
 const text=ownerDirectiveText(message);
 if(!text||!eligibleText(message)||CREATE.test(text)||EDIT.test(text)||AVAILABILITY.test(text)||/^(?:please\s+)?(?:don't|do not|never)\b/i.test(text)||!READ_ADMISSION.test(text.replace(LEAD_IN,'')))return false;
 return READ_EXISTENCE.test(text)&&(EVENT_NOUN.test(text)||CAL_NOUN.test(text)||hasCalendarDateToken(text))||READ_CONFIRM.test(text)||looksLikeCalendarAgendaRequest(text);
}
export function isCalendarEditRequest(message:string){
 const text=ownerDirectiveText(message);
 if(!text||!eligibleText(message)||!EDIT.test(text)||!hasOwnerEditAuthority(message)||NON_CALENDAR_TARGET.test(text)||/\b(?:create|add|book|invite|send)\b/i.test(text))return false;
 return EVENT_NOUN.test(text)||CAL_NOUN.test(text)||/\b(?:it|that|this one|QUOTEDTITLE)\b/.test(text)||/\b(?:it|that|this one)\b/i.test(text);
}
export function parseCalendarHint(message:string):CalendarTaskHint{
 const text=ownerDirectiveText(message)??'';
 const exactTitle=quotedCalendarTarget(message);
 if(exactTitle)return {type:null,name:null,exactTitle};
 const type=text.match(/\b(dinner|lunch|breakfast|brunch|coffee|drinks|meeting|call|appointment)\b/i)?.[1]?.toLowerCase()??null;
 const named=[...text.matchAll(/\bwith\s+([\p{L}][\p{L}'-]{1,60})/giu)].map(match=>match[1]).find(name=>!NAME_STOP.has(name.toLowerCase())&&name!=='QUOTEDTITLE')??null;
 return {type,name:named};
}
function toClock(hourText:string,minuteText:string|undefined,meridiem:string){let hour=Number(hourText);const minute=Number(minuteText||'0');if(hour<1||hour>12||minute>59)return undefined;hour=(hour%12)+(meridiem.toLowerCase()==='pm'?12:0);return `${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;}
const CLOCK=/(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i;
/** Only explicit time/location edits; an hour without am/pm is never guessed. */
export function parseCalendarChange(message:string):CalendarTaskChange|null{
 const directive=ownerDirectiveText(message);
 if(!directive||ADVICE.test(directive)||NEGATED.test(directive)||NON_CALENDAR_TARGET.test(directive))return null;
 let text=POLITE_EDGES(directive.replace(LEAD_IN,'')).replace(/\bthe\s+\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\s+one\b/gi,' ');
 const out:CalendarTaskChange={};
 const endPattern=new RegExp(String.raw`\bend(?:s|ing)?(?:\s+time)?\s+(?:to|at|by)\s*`+CLOCK.source,'i');
 const end=text.match(endPattern);
 if(end){out.endClock=toClock(end[1],end[2],end[3]);text=text.replace(endPattern,' ');}
 const target=text.match(new RegExp(String.raw`\b(?:to|at|for)\s*`+CLOCK.source,'i'))||(end?null:text.match(new RegExp(String.raw`^(?:make it\s+|maybe\s+|how about\s+)?`+CLOCK.source+String.raw`\s*[.!]?$`,'i')));
 if(target)out.clock=toClock(target[1],target[2],target[3]);
 if(/\b(?:to|at)\s*noon\b/i.test(text))out.clock='12:00';
 const location=text.match(/\b(?:location|venue|place|address)\s+(?:to|as|is|should be|=)\s+([^,.!?;]{1,180})/i);
 if(location?.[1]?.trim()){
  const value=location[1].trim();
  if(value.includes('QUOTEDTITLE')){
   const literal=value==='QUOTEDTITLE'?quotedCalendarLocation(message):null;
   if(!literal||literal.length>180)return null;
   out.location=literal;
   out.literalLocation=true;
  }else{
   out.location=value;
  }
 }
 if(out.clock===undefined)delete out.clock;if(out.endClock===undefined)delete out.endClock;
 return Object.keys(out).length?out:null;
}
const words=(value:string)=>value.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().split(' ').filter(word=>word.length>=3);
const GENERIC=new Set(['the','one','event','events','that','this','with','for','and','can','you','please','edit','change','move','update','make','time','location','friday','monday','tuesday','wednesday','thursday','saturday','sunday','today','tomorrow','yes','yeah','calendar','have','there','any','what','about','want','need','just','actually']);
function near(left:string,right:string){
 if(left===right)return true;if(left.length<4||right.length<4||Math.abs(left.length-right.length)>1)return false;
 const cells=Array.from({length:right.length+1},(_,i)=>i);
 for(let i=1;i<=left.length;i++){let diagonal=cells[0]++;for(let j=1;j<=right.length;j++){const above=cells[j];cells[j]=Math.min(cells[j]+1,cells[j-1]+1,diagonal+(left[i-1]===right[j-1]?0:1));diagonal=above;}}return cells[right.length]<=1;
}
const titleMatches=(title:string,token:string)=>words(title).some(word=>near(word,token)||word===token+'s'||token===word+'s');
/** Resolve a reference to exactly one shown event; anything ambiguous stays unresolved. */
export function selectCalendarCandidate(message:string,pool:CalendarTaskEvent[],timeZone:string,truncated=0):CalendarTaskEvent|null{
 // A target is never inferred from a partial list: undisplayed events could match too.
 if(!pool.length||truncated>0)return null;
 const directive=ownerDirectiveText(message);if(!directive)return null;
 const exactTitle=quotedCalendarTarget(message);
 if(exactTitle){
  const matches=pool.filter(event=>calendarTitleKey(event.title)===calendarTitleKey(exactTitle));
  return matches.length===1?matches[0]:null;
 }
 const text=directive.toLowerCase();
 const ORD='(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|last)';
 const ordinal=text.match(new RegExp(`^(?:(?:yes|ok|okay),?\\s+)?(?:the\\s+)?${ORD}(?:\\s+one)?(?:\\s+please)?[.!]?$`))||text.match(new RegExp(`\\bthe\\s+${ORD}\\s+one\\b`));
 if(ordinal){const index={first:0,'1st':0,second:1,'2nd':1,third:2,'3rd':2,fourth:3,'4th':3,fifth:4,'5th':4,last:pool.length-1}[ordinal[1]]!;return pool[index]??null;}
 const timed=text.match(/\bthe\s+(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\s+one\b/);
 if(timed){const clock=toClock(timed[1],timed[2],timed[3]);const hits=pool.filter(event=>event.start!==null&&localDateTime(event.start,timeZone).time===clock);return hits.length===1?hits[0]:null;}
 const tokens=words(text).filter(word=>!GENERIC.has(word)&&word!=='quotedtitle');
 const byTitle=tokens.length?pool.filter(event=>tokens.some(token=>titleMatches(event.title,token))):[];
 if(byTitle.length===1)return byTitle[0];
 if(byTitle.length>1)return null;
 if(pool.length===1&&/^(?:yes|yeah|yep|yup|correct|right|that one|this one|that's (?:it|the one|right)|it is|sure)\b/.test(text))return pool[0];
 return null;
}
function hintMatches(event:CalendarTaskEvent|AgendaEvent,hint:CalendarTaskHint){
 const title=event.title;
 if(hint.exactTitle)return calendarTitleKey(title)===calendarTitleKey(hint.exactTitle);
 if(hint.name&&!words(hint.name).some(token=>titleMatches(title,token)))return false;
 if(hint.type&&!titleMatches(title,hint.type))return false;
 return !!(hint.name||hint.type);
}
const hasCalendarHint=(hint:CalendarTaskHint)=>!!(hint.exactTitle||hint.type||hint.name);
const WINDOWS:Record<string,[number,number,string]>={dinner:[17,23,'evening'],drinks:[17,24,'evening'],lunch:[11,15,'afternoon'],breakfast:[6,11,'morning'],brunch:[9,14,'morning']};

// ---------------------------------------------------------------- decision
export type CalendarTaskDecision=
 {kind:'read';date:string|null;label:string|null;hint:CalendarTaskHint;paused:CalendarTask|null;timeZone:string}
 |{kind:'update';date:string|null;label:string|null;hint:CalendarTaskHint;change:CalendarTaskChange|null;select:CalendarTaskEvent|null;base:CalendarTask|null;timeZone:string;narrow?:string|null}
 |{kind:'cancel';base:CalendarTask;timeZone:string}
 |{kind:'mismatch';text:string;timeZone:string};
export type CalendarTaskContext={task:CalendarTask|null;now:number;timeZone:string;cancel:boolean;eventbriteLinked:boolean;legacyPending:boolean;continuation?:boolean;completeNamedEdit:boolean};

/** Cheap gate before any settings/provider read. */
export function mayBeCalendarTaskTurn(message:string,task:CalendarTask|null){
 if(!eligibleText(message))return false;
 if(task&&(task.operation==='update'||task.paused||task.phase==='needs_date'||task.candidates.length))return true;
 return isCalendarReadQuestion(message)||isCalendarEditRequest(message);
}
export function decideCalendarTurn(message:string,context:CalendarTaskContext):CalendarTaskDecision|null{
 if(!eligibleText(message))return null;
 const text=ownerDirectiveText(message)??'',timeZone=validTimeZone(context.timeZone)?context.timeZone:'Europe/London',task=context.task;
 const activeUpdate=task?.operation==='update'&&['needs_date','select_target','choose_change'].includes(task.phase)?task:task?.operation==='read'&&task.paused?.operation==='update'?task.paused:null;
 const read=isCalendarReadQuestion(message),edit=isCalendarEditRequest(message);
 const parsedDay=parseCalendarDay(text,context.now,timeZone);
 if(parsedDay&&'mismatch' in parsedDay)return read||edit?{kind:'mismatch',text:`I can’t match ${parsedDay.mismatch} with that date. Which one should I check?`,timeZone}:null;
 const day=parsedDay&&'date' in parsedDay?parsedDay:null,dateToken=hasCalendarDateToken(text);
 const hint=parseCalendarHint(message),hasHint=hasCalendarHint(hint);
 if(context.cancel)return activeUpdate?{kind:'cancel',base:activeUpdate,timeZone}:null;
 if(read){
  // A linked-event receipt/status question stays on its own verified path.
  if(context.eventbriteLinked&&!day&&!hasHint)return null;
  // With no task or pending prompt, plain agenda questions keep the existing agenda route and its follow-ups.
  // A bounded multi-day range is always the agenda route; the task reader is one day.
  if(!task&&!context.continuation&&!context.legacyPending&&looksLikeCalendarAgendaRequest(text)&&(!READ_EXISTENCE.test(text)||parseCalendarRange(text,context.now,timeZone)!==null))return null;
  const inherited=!day&&!dateToken?(task?.date?{date:task.date,label:task.label}:activeUpdate?.date?{date:activeUpdate.date,label:activeUpdate.label}:null):null;
  const target=day??inherited;
  return {kind:'read',date:target?.date??null,label:target?.label??null,hint:hasHint?hint:(!day&&task?.hint)||hint,paused:activeUpdate,timeZone};
 }
 const shortAnswer=text.split(' ').length<=6;
 if(task?.phase==='needs_date'&&day&&shortAnswer&&!edit){
  if(task.operation==='read')return {kind:'read',date:day.date,label:day.label,hint:task.hint,paused:task.paused,timeZone};
  return {kind:'update',date:day.date,label:day.label,hint:task.hint,change:parseCalendarChange(message),select:null,base:task,timeZone};
 }
 if(activeUpdate?.hint.exactTitle&&activeUpdate.phase==='select_target'&&!activeUpdate.candidates.length&&day&&shortAnswer&&!edit&&isFieldAnswer(message)){
  return {kind:'update',date:day.date,label:day.label,hint:activeUpdate.hint,change:null,select:null,base:activeUpdate,timeZone};
 }
 if(activeUpdate?.hint.exactTitle&&activeUpdate.phase==='select_target'&&!activeUpdate.candidates.length&&hint.exactTitle&&!edit&&isSelectionAnswer(message)){
  return {kind:'update',date:activeUpdate.date,label:activeUpdate.label,hint,change:null,select:null,base:activeUpdate,timeZone};
 }
 // A finished draft is reused only for an anaphoric follow-up ("change it to 9pm"), never for a new dated or named edit.
 const seed=activeUpdate??(task&&(task.operation==='read'||task.phase==='drafted'&&!day&&!hasHint)?task:null);
 const pool=seed?(seed.phase==='drafted'&&seed.selection?[{...seed.selection,allDay:false}]:seed.candidates.filter(event=>!event.allDay)):[];
 const select=pool.length?selectCalendarCandidate(message,pool,timeZone,seed?.phase==='drafted'?0:seed?.truncated??0):null;
 const change=parseCalendarChange(message);
 if(edit){
  const sameTarget=seed?.operation!=='update'||!hasHint||(
   hint.exactTitle&&seed.hint.exactTitle
    ?calendarTitleKey(seed.hint.exactTitle)===calendarTitleKey(hint.exactTitle)
    :!hint.exactTitle&&!seed.hint.exactTitle);
  const editBase=sameTarget?seed:null;
  // A fully named edit with no task context keeps the existing deterministic resolver.
  if(!editBase&&context.completeNamedEdit)return null;
  // An older create/research prompt keeps short field answers unless the turn clearly targets an existing event.
  if(context.legacyPending&&!seed&&!day&&!hint.name&&!hint.exactTitle&&!EXPLICIT_EXISTING.test(text))return null;
  const sameDay=!day||day.date===editBase?.date;
  return {kind:'update',date:day?.date??editBase?.date??null,label:day?.label??editBase?.label??null,hint:hasHint?hint:editBase?.hint??hint,change,select:sameDay&&sameTarget?select:null,base:sameDay?editBase:null,timeZone};
 }
 // Resuming a pending edit accepts only a short field/selection answer. An
 // independent request ("Send Sam the report at 8pm", "First, search my
 // emails…") is a new topic even when it contains a time or an ordinal.
 // Only a validated answer shape is accepted: a short advisory sentence cannot
 // acquire authority just because it contains a time or a title word.
 if(!activeUpdate||!isFieldAnswer(message))return null;
 const changeAnswer=change&&isChangeAnswer(message)?change:null,selectAnswer=select&&isSelectionAnswer(message)?select:null;
 if(changeAnswer||selectAnswer)return {kind:'update',date:activeUpdate.date,label:activeUpdate.label,hint:activeUpdate.hint,change:changeAnswer,select:selectAnswer,base:activeUpdate,timeZone};
 // After a list was too long to show, a title or start time narrows a fresh read of the same day.
 if(activeUpdate.phase==='select_target'&&activeUpdate.truncated>0&&activeUpdate.date&&isSelectionAnswer(message))return {kind:'update',date:activeUpdate.date,label:activeUpdate.label,hint:activeUpdate.hint,change:null,select:null,base:activeUpdate,timeZone,narrow:message};
 return null;
}

// ---------------------------------------------------------------- provider
export type ExactCalendarEvent={calendarId:string;eventId:string;rawTitle:string;title:string;start:number;end:number;rawLocation:string;etag:string;updated:string;recurringEventId?:string;timeZone:string|null;url:string};
export type ExactEventRead={status:'ok';event:ExactCalendarEvent}|{status:'gone'|'unsupported'|'unavailable';reason:string};
type ProviderOptions={fetcher?:typeof fetch;token?:()=>Promise<string>;onConnectionGuard?:(guard:GoogleConnectionGuard)=>void};
const identity=(value:Record<string,unknown>)=>value.googleConnectionId??value.googleRefreshToken??value.googleAccessToken;
const clean=(value:string)=>value.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,300);
/** Read-only GET of one exact event revision; the same connection must hold before and after. */
export async function fetchExactCalendarEvent(owner:string,calendarId:string,eventId:string,options:ProviderOptions={}):Promise<ExactEventRead>{
 if(!calendarId||calendarId.length>254||/[\r\n\0]/.test(calendarId)||!/^[a-zA-Z0-9_-]{1,1024}$/.test(eventId))return {status:'gone',reason:'invalid_target'};
 const before=options.token?null:await settings(owner).catch(()=>null);
 if(!options.token&&!before?.googleAccessToken)return {status:'unavailable',reason:'not_connected'};
 let token:string;
 try{token=await (options.token??(()=>googleToken(owner)))();}catch{return {status:'unavailable',reason:'reconnect'};}
 const initial=options.token?null:await settings(owner).catch(()=>null);
 if(before&&(!initial||identity(before)!==identity(initial)))return {status:'unavailable',reason:'connection_changed'};
 let response:Response;
 try{response=await (options.fetcher??fetch)(new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`),{headers:{Authorization:'Bearer '+token},redirect:'manual',signal:AbortSignal.timeout(10_000)});}catch{return {status:'unavailable',reason:'timeout'};}
 if(response.status===401||response.status===403)return {status:'unavailable',reason:'denied'};
 if(response.status===404||response.status===410)return {status:'gone',reason:'not_found'};
 if(!response.ok)return {status:'unavailable',reason:'provider_error'};
 let event:Record<string,unknown>;
 try{const body=await response.text();if(body.length>512_000)throw new Error('too large');const parsed:unknown=JSON.parse(body);if(!record(parsed))throw new Error('invalid');event=parsed;}catch{return {status:'unavailable',reason:'invalid_response'};}
 if(event.id!==eventId||event.status==='cancelled')return {status:'gone',reason:'cancelled'};
 const start=record(event.start)?event.start:{},end=record(event.end)?event.end:{};
 if(typeof start.dateTime!=='string'||typeof end.dateTime!=='string')return {status:'unsupported',reason:'all_day'};
 const startMs=Date.parse(start.dateTime),endMs=Date.parse(end.dateTime);
 if(!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<=startMs||typeof event.etag!=='string'||typeof event.updated!=='string'||typeof event.summary!=='string'||!event.summary.trim())return {status:'unavailable',reason:'invalid_response'};
 if(initial){
  const after=await settings(owner).catch(()=>null);
  if(!after||identity(initial)!==identity(after))return {status:'unavailable',reason:'connection_changed'};
  const field=typeof initial.googleRefreshToken==='string'&&initial.googleRefreshToken?'googleRefreshToken':'googleAccessToken';
  if(typeof initial[field]!=='string'||!initial[field])return {status:'unavailable',reason:'not_connected'};
  options.onConnectionGuard?.({field,value:initial[field]} as GoogleConnectionGuard);
 }
 const url=typeof event.htmlLink==='string'&&/^https:\/\/(?:calendar\.google\.com|www\.google\.com\/calendar\/event)/.test(event.htmlLink)?event.htmlLink:'https://calendar.google.com/calendar/u/0/r/eventedit/'+encodeURIComponent(eventId);
 return {status:'ok',event:{calendarId,eventId,rawTitle:event.summary,title:clean(event.summary),start:startMs,end:endMs,rawLocation:typeof event.location==='string'?event.location:'',etag:event.etag,updated:event.updated,...(typeof event.recurringEventId==='string'?{recurringEventId:event.recurringEventId}:{}),timeZone:validTimeZone(start.timeZone)?start.timeZone:null,url}};
}

// ---------------------------------------------------------------- execution
export type CalendarTaskCompletion={status:'evidence_ready'|'needs_input'|'incomplete'|'approval_required';checks:{id:string;status:'satisfied'|'missing';detail:string}[];limitations:string[]};
export type CalendarTaskResult={reply:AssistantReply;completion:CalendarTaskCompletion;task:CalendarTask|null;calendarAgenda?:{date:string;timeZone:string;label:string;calendars:string[]};actionIds:string[];draft?:boolean;reason:string};
export type CalendarTaskDeps={
 now:()=>number;
 readDay:(date:string,timeZone:string)=>Promise<AgendaRead>;
 readEvent:(calendarId:string,eventId:string)=>Promise<ExactEventRead>;
 createDraft:(payload:CalendarUpdateAction)=>Promise<{id:string;status:string}>;
 dayLabel:(date:string)=>string;
};
const reply=(summary:string,sources:AssistantReply['sources']=[],followUp:string|null=null):AssistantReply=>({summary,sections:[],sources,followUp});
const toEvent=(event:AgendaEvent):CalendarTaskEvent=>({calendarId:event.calendarId,eventId:event.id,title:event.title,start:event.start,end:event.end,allDay:event.allDay,location:event.location,url:event.url,...(event.etag?{etag:event.etag}:{}),...(event.updated?{updated:event.updated}:{}),...(event.recurringEventId?{recurringEventId:event.recurringEventId}:{})});
function range(event:{start:number|null;end:number|null;allDay?:boolean},timeZone:string){
 if(event.allDay||event.start===null||event.end===null)return 'all day';
 const first=clockLabel(event.start,timeZone),last=clockLabel(event.end,timeZone);
 const a=/\s(am|pm)$/i.exec(first)?.[1],b=/\s(am|pm)$/i.exec(last)?.[1];
 return `${a&&a===b?first.replace(/\s(am|pm)$/i,''):first}–${last}`;
}
const line=(event:CalendarTaskEvent,timeZone:string)=>`${event.title} · ${range(event,timeZone)}${event.location?` · ${event.location}`:''}`;
const lines=(events:CalendarTaskEvent[],timeZone:string)=>{const shown=events.slice(0,5).map(event=>line(event,timeZone));if(events.length>5)shown.push(`+ ${events.length-5} more`);return shown.join('; ');};
const sourcesFor=(events:CalendarTaskEvent[],date:string,label:string)=>events.length?events.slice(0,5).map(event=>({title:event.title,url:event.url})).filter((source,index,all)=>all.findIndex(item=>item.url===source.url)===index):[{title:`Google Calendar — ${label}`,url:`https://calendar.google.com/calendar/u/0/r/day/${date.replace(/-/g,'/')}`}];
function unavailableSummary(reason:string){
 return reason==='Google Calendar is not connected'||reason==='not_connected'?'Google Calendar isn’t connected yet. Connect it in Settings and I’ll check.':/reconnect|revoked|expired|denied/i.test(reason)?'I can’t read Google Calendar yet. Reconnect it in Settings and I’ll try again.':'I couldn’t load your calendar just now. Try again in a bit.';
}
const readCheck=(complete:boolean,detail:string):CalendarTaskCompletion=>({status:complete?'evidence_ready':'incomplete',checks:[{id:'calendar_events_read',status:complete?'satisfied':'missing',detail}],limitations:complete?[]:['The calendar read did not complete; nothing was inferred about this day.']});
const needs=(id:string,detail:string,limitation:string):CalendarTaskCompletion=>({status:'needs_input',checks:[{id,status:'missing',detail}],limitations:[limitation]});
const blank=(timeZone:string,operation:'read'|'update'):CalendarTask=>({v:1,operation,phase:'answered',date:null,label:null,timeZone,hint:{type:null,name:null},candidates:[],truncated:0,readAt:null,selection:null,change:null,actionId:null,paused:null,pausedIntent:false});
const stripPaused=(task:CalendarTask):CalendarTask=>({...task,paused:null,pausedIntent:false});

export async function runCalendarTask(decision:CalendarTaskDecision,deps:CalendarTaskDeps,options:{pausedIntent?:boolean}={}):Promise<CalendarTaskResult>{
 const timeZone=decision.timeZone,now=deps.now();
 if(decision.kind==='mismatch')return {reply:reply(decision.text),completion:needs('calendar_events_read','The requested weekday and date disagree.',decision.text),task:{...blank(timeZone,'read'),phase:'needs_date'},actionIds:[],reason:'calendar_task_date_mismatch'};
 if(decision.kind==='cancel')return {reply:reply('I dropped that edit. Nothing on your calendar was changed'),completion:{status:'evidence_ready',checks:[{id:'calendar_update_cancelled',status:'satisfied',detail:'The pending calendar edit was cancelled before any draft or change.'}],limitations:[]},task:{...stripPaused(decision.base),phase:'cancelled'},actionIds:[],reason:'calendar_task_cancelled'};
 if(decision.kind==='read')return runRead(decision,deps,now,options.pausedIntent===true);
 return runUpdate(decision,deps,now);
}

async function runRead(decision:Extract<CalendarTaskDecision,{kind:'read'}>,deps:CalendarTaskDeps,now:number,pausedIntent:boolean):Promise<CalendarTaskResult>{
 const {timeZone,hint}=decision,paused=decision.paused?stripPaused(decision.paused):null;
 const base:CalendarTask={...blank(timeZone,'read'),hint,paused,pausedIntent};
 if(!decision.date)return {reply:reply('Which date should I check?'),completion:needs('calendar_events_read','A specific date is needed before reading the calendar.','Which date should I check?'),task:{...base,phase:'needs_date'},actionIds:[],reason:'calendar_task_read_needs_date'};
 const date=decision.date,label=decision.label||deps.dayLabel(date);
 const read=await deps.readDay(date,timeZone);
 if(read.status!=='complete')return {reply:reply(unavailableSummary(read.reason)),completion:readCheck(false,read.reason),task:{...base,date,label,readAt:now},actionIds:[],reason:'calendar_task_read_unavailable'};
 const events=read.events.map(toEvent);
 const hasHint=hasCalendarHint(hint);
 const matches=hasHint?events.filter(event=>hintMatches(event,hint)):[];
 const window=hint.type&&!hint.name?WINDOWS[hint.type]:undefined;
 const possible=hasHint&&!matches.length&&window?events.filter(event=>{if(event.allDay||event.start===null)return false;const hour=Number(localDateTime(event.start,timeZone).time.slice(0,2));return hour>=window[0]&&hour<window[1];}):[];
 const what=hint.exactTitle?`“${hint.exactTitle}”`:hint.name?`${hint.type??'anything'} with ${hint.name}`:hint.type??'that';
 let summary:string,shown:CalendarTaskEvent[];
 if(!events.length){summary=`Nothing on your connected calendar for ${label}`;shown=[];}
 else if(!hasHint){summary=`${label}: ${lines(events,timeZone)}`;shown=events;}
 else if(matches.length){summary=matches.length===1?`${line(matches[0],timeZone)} on ${label}`:`${label}: ${lines(matches,timeZone)}`;shown=matches;}
 else if(possible.length){summary=`Nothing called ${what} on ${label}, but you’ve got ${lines(possible,timeZone)} that ${window![2]}`;shown=possible;}
 else{summary=`Nothing called ${what} on ${label}. You’ve got ${events.length} other event${events.length===1?'':'s'} that day`;shown=[];}
 // Only displayed events are stored as selectable; anything beyond the display is counted, never inferred.
 const candidates=shown.slice(0,DISPLAY_LIMIT),truncated=Math.max(0,shown.length-DISPLAY_LIMIT);
 const editableShown=candidates.filter(event=>!event.allDay),editableHidden=truncated>0||editableShown.length<shown.filter(event=>!event.allDay).length;
 // A paused edit resumes against what was just shown; its own target date wins when it already had one.
 const resumed=paused?(paused.date===null||paused.date===date?{...paused,date,label,candidates:editableHidden?[]:editableShown,truncated:editableHidden?shown.filter(event=>!event.allDay).length:0,readAt:now,phase:'select_target' as const,selection:null}:paused):null;
 const editable=resumed&&resumed.date===date?resumed.candidates:[];
 const followUp=resumed&&resumed.date===date?(resumed.truncated>0?'Which one should I edit? Tell me its title or start time.':editable.length===1?`Is ${editable[0].title} the one to edit?`:editable.length>1?'Which one should I edit?':null):null;
 return {reply:reply(summary,sourcesFor(shown,date,label),followUp),completion:readCheck(true,`Read ${events.length} calendar event${events.length===1?'':'s'} for ${label}.`),task:{...base,phase:'answered',date,label,candidates,truncated,readAt:now,paused:resumed},calendarAgenda:{date,timeZone,label,calendars:read.calendars},actionIds:[],reason:'calendar_task_read'};
}

async function runUpdate(decision:Extract<CalendarTaskDecision,{kind:'update'}>,deps:CalendarTaskDeps,now:number):Promise<CalendarTaskResult>{
 const {timeZone}=decision,base=decision.base;
 let task:CalendarTask={...blank(timeZone,'update'),phase:'select_target',hint:decision.hint,
  date:decision.date,label:decision.label,
  candidates:base&&base.date===decision.date&&!(base.truncated>0&&base.phase!=='drafted')?(base.phase==='drafted'&&base.selection?[{...base.selection,allDay:false}]:base.candidates.filter(event=>!event.allDay)):[],
  readAt:base?.readAt??null,selection:base?.operation==='update'&&base.phase!=='drafted'&&base.date===decision.date?base.selection:null,
  change:decision.change?{...(base?.operation==='update'&&base.phase!=='drafted'?base.change:null),...decision.change}:base?.operation==='update'&&base.phase!=='drafted'?base.change:null};
 if(decision.change?.location!==undefined&&!decision.change.literalLocation&&task.change)delete task.change.literalLocation;
 const ask=(summary:string,check:string,detail:string,followUp:string|null=null,sources:AssistantReply['sources']=[]):CalendarTaskResult=>({reply:reply(summary,sources,followUp),completion:needs(check,detail,'No calendar draft or change has been made.'),task,actionIds:[],reason:'calendar_task_'+check});
 if(!task.date)return (task={...task,phase:'needs_date'},ask('Which day is the event on?','calendar_update_target','The event date is needed before reading the calendar.'));
 const day=task.date,label=task.label||deps.dayLabel(day);task.label=label;
 if(decision.select)task.selection=null;
 if(task.hint.exactTitle&&task.selection&&calendarTitleKey(task.selection.title)!==calendarTitleKey(task.hint.exactTitle))task.selection=null;
 let target=decision.select;
 if(target&&task.hint.exactTitle&&!hintMatches(target,task.hint))target=null;
 if(!task.selection&&!target){
  const read=await deps.readDay(day,timeZone);
  if(read.status!=='complete')return {reply:reply(unavailableSummary(read.reason)),completion:readCheck(false,read.reason),task,actionIds:[],reason:'calendar_task_update_read_unavailable'};
  const timed=read.events.filter(event=>!event.allDay).map(toEvent);
  const hasHint=hasCalendarHint(decision.hint);
  const matched=hasHint?timed.filter(event=>hintMatches(event,decision.hint)):[];
  const candidates=matched.length||decision.hint.exactTitle?matched:timed;
  const narrowed=decision.narrow?narrowCandidates(candidates,decision.narrow,timeZone):null;
  const pool=narrowed??candidates;
  if(decision.hint.exactTitle&&!pool.length){
   task={...task,candidates:[],truncated:0,readAt:now};
   return ask(`I couldn’t find “${decision.hint.exactTitle}” on ${label}. What’s the exact title or date?`,'calendar_update_target','No timed event matched the exact title.',null,sourcesFor([],day,label));
  }
  if(pool.length>DISPLAY_LIMIT||narrowed&&!narrowed.length){
   // Too many to show (or nothing matched the narrowing): ask for a title/time instead of guessing.
   task={...task,candidates:[],truncated:Math.max(pool.length,1),readAt:now};
   return ask(narrowed&&!narrowed.length?`I don’t see that one on ${label}. Which event is it? Tell me its title or start time.`:`You’ve got ${pool.length} events on ${label}. Which one? Tell me its title or start time.`,'calendar_update_target','The matching events were not all shown; one must be identified.',null,sourcesFor([],day,label));
  }
  task={...task,candidates:pool,truncated:0,readAt:now};
  if(!timed.length){
   const sources=sourcesFor([],day,label);
   task={...task,phase:'needs_date',date:null,label:null,candidates:[]};
   return ask(`I don’t see a timed event on ${label}. Which day is it on?`,'calendar_update_target','No editable timed event exists on the requested day.',null,sources);
  }
  if(pool.length===1&&(narrowed||matched.length===1||!hasHint))target=pool[0];
  else{
   const question=pool.length===1?`Is it ${line(pool[0],timeZone)}?`:`Which one on ${label}? ${lines(pool,timeZone)}`;
   return ask(question,'calendar_update_target',pool.length===1?'One possible event needs confirmation before it is selected.':'Several events match; one must be selected.',null,sourcesFor(pool,day,label));
  }
 }
 if(target){
  // Selection binds the exact calendar, event/occurrence and provider revision from a fresh read.
  const exact=await deps.readEvent(target.calendarId,target.eventId);
  if(exact.status!=='ok')return failClosed(task,exact,label);
  // Day membership is judged in the task/query timezone; the provider zone is kept only for the payload.
  const zone=exact.event.timeZone||timeZone,date=localDateTime(exact.event.start,timeZone).date;
  if(date!==task.date)return (task={...task,selection:null,phase:'select_target'},ask(`That event isn’t on ${label} any more, so I left it alone. Want me to check ${label} again?`,'calendar_update_target','The selected event moved after it was shown.'));
  if(task.hint.exactTitle&&calendarTitleKey(exact.event.rawTitle)!==calendarTitleKey(task.hint.exactTitle)){
   task={...task,selection:null,candidates:[],phase:'select_target'};
   return ask('That event was renamed while I was checking. Ask me again with the current title','calendar_update_target','The exact Calendar title changed.');
  }
  task={...task,selection:{calendarId:exact.event.calendarId,eventId:exact.event.eventId,title:exact.event.title,start:exact.event.start,end:exact.event.end,location:exact.event.rawLocation?clean(exact.event.rawLocation):null,url:exact.event.url,etag:exact.event.etag,updated:exact.event.updated,...(exact.event.recurringEventId?{recurringEventId:exact.event.recurringEventId}:{}),timeZone:zone,date,selectedAt:now}};
 }
 const selection=task.selection!;
 const occurrence=selection.recurringEventId?' (just this occurrence)':'';
 if(!task.change)return (task={...task,phase:'choose_change'},ask(`${line({...selection,allDay:false},timeZone)} on ${label}${occurrence}. What should I change, the time or the location?`,'calendar_update_change','The event is selected; the requested change is missing.',null,[{title:selection.title,url:selection.url}]));
 // Re-read the exact selected revision immediately before drafting; any provider change fails closed.
 const fresh=await deps.readEvent(selection.calendarId,selection.eventId);
 if(fresh.status!=='ok')return failClosed(task,fresh,label);
 if(fresh.event.etag!==selection.etag||fresh.event.updated!==selection.updated||fresh.event.start!==selection.start||fresh.event.end!==selection.end||
  (task.hint.exactTitle&&calendarTitleKey(fresh.event.rawTitle)!==calendarTitleKey(task.hint.exactTitle))){
  task={...task,selection:null,phase:'select_target',candidates:[]};
  return ask(`That event changed since I picked it, so I didn’t draft anything. Want me to check ${label} again?`,'calendar_update_target','The selected event revision changed before drafting.');
 }
 const zone=selection.timeZone,change=task.change;
 const duration=fresh.event.end-fresh.event.start;
 let nextStart=fresh.event.start,nextEnd=fresh.event.end;
 // The owner's spoken time is interpreted in the task timezone on the selected local day.
 if(change.clock){nextStart=zonedTimeToUtc(selection.date,change.clock,timeZone);nextEnd=nextStart+duration;}
 if(change.endClock){nextEnd=zonedTimeToUtc(selection.date,change.endClock,timeZone);}
 if(nextEnd<=nextStart)return (task={...task,change:null,phase:'choose_change'},ask('That would end before it starts. What time should it end?','calendar_update_change','The requested end is not after the start.'));
 const nextLocation=change.location??fresh.event.rawLocation;
 if(nextStart===fresh.event.start&&nextEnd===fresh.event.end&&nextLocation===fresh.event.rawLocation)return (task={...task,change:null,phase:'choose_change'},ask('That event already has those details. What should change?','calendar_update_change','The requested change matches the current event.'));
 const payload:CalendarUpdateAction={kind:'calendar-update',calendarId:selection.calendarId,eventId:selection.eventId,title:fresh.event.rawTitle,timeZone:zone,start:new Date(nextStart).toISOString(),end:new Date(nextEnd).toISOString(),location:nextLocation,...(change.literalLocation?{literalLocation:true}:{}),previous:{start:new Date(fresh.event.start).toISOString(),end:new Date(fresh.event.end).toISOString(),location:fresh.event.rawLocation,etag:fresh.event.etag,updated:fresh.event.updated}};
 const action=await deps.createDraft(payload);
 const after=`${range({start:nextStart,end:nextEnd},timeZone)}${change.location?` at ${change.location}`:''}`;
 const drafted=action.status==='draft'||action.status==='approved';
 task={...task,phase:'drafted',actionId:action.id};
 return {reply:reply(drafted?`Draft’s ready: ${selection.title} on ${label}${occurrence} → ${after}. Have a look then tap Approve & run when you’re good`:`That update already has a saved action (${action.status}). Open the card to check it`,[{title:'Calendar event to update',url:selection.url}]),
  completion:{status:drafted?'approval_required':'incomplete',checks:[{id:'external_action_receipt',status:'missing',detail:'The calendar update is a draft; no external change has occurred.'}],limitations:['Review and explicitly approve the exact calendar update before it can run']},
  task,actionIds:[action.id],draft:true,reason:'calendar_task_update_draft'};
}
function narrowCandidates(events:CalendarTaskEvent[],text:string,timeZone:string){
 const exactTitle=quotedCalendarTarget(text);
 if(exactTitle)return events.filter(event=>calendarTitleKey(event.title)===calendarTitleKey(exactTitle));
 const directive=ownerDirectiveText(text)??'';
 const clock=directive.match(CLOCK),time=clock?toClock(clock[1],clock[2],clock[3]):undefined;
 const tokens=words(directive).filter(word=>!GENERIC.has(word)&&word!=='quotedtitle'&&!/^\d/.test(word)&&!['am','pm'].includes(word));
 return events.filter(event=>(!time||event.start!==null&&localDateTime(event.start,timeZone).time===time)&&(!tokens.length||tokens.some(token=>titleMatches(event.title,token)))&&(time||tokens.length));
}
function failClosed(task:CalendarTask,read:Exclude<ExactEventRead,{status:'ok'}>,label:string):CalendarTaskResult{
 const next={...task,selection:null,phase:'select_target' as const,candidates:read.status==='gone'?[]:task.candidates};
 const summary=read.status==='gone'?`That event isn’t on your calendar any more, so I didn’t draft anything. Want me to check ${label} again?`:read.status==='unsupported'?'That’s an all-day event, and I can only edit timed events here. Nothing was changed':unavailableSummary(read.reason);
 return {reply:reply(summary),completion:{status:read.status==='unavailable'?'incomplete':'needs_input',checks:[{id:'calendar_update_target',status:'missing',detail:`The exact event could not be re-read (${read.reason}).`}],limitations:['No calendar draft or change has been made.']},task:next,actionIds:[],reason:'calendar_task_update_target_unavailable'};
}
