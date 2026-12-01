/**
 * Deterministic, read-only calendar availability for chat and Telegram.
 *
 * - Only an explicit owner question about their own free time qualifies; a
 *   create/book/invite request is never handled here (it stays on the approval
 *   path), and no model call is involved before or after this stage.
 * - Busy time is read fresh from Google Calendar with the existing token, from
 *   `primary` plus explicitly connected calendar IDs only. The granted scope may
 *   be `calendar.events.readonly`, which does not authorise calendarList or
 *   freeBusy, so neither is called and the reply names what was checked.
 * - Recurring events are expanded server-side (`singleEvents`), pages are read
 *   completely within a bound, and any error, truncation or unparsable time
 *   fails the whole read: a slot is only ever reported from a complete read.
 * - Cancelled, declined and transparent ("free") events never block.
 * - All wall-clock work uses the owner's IANA zone through schedule-time, so
 *   DST transitions inside the window are handled.
 */
import {addLocalDays,localDateTime,validTimeZone,zonedTimeToUtc} from './schedule-time';
import {googleToken} from './google';
import {settings} from './store';
import type {GoogleConnectionGuard} from './conversations';
import type {AssistantReply} from './format';

export type AvailabilityKind='dinner'|'lunch'|'breakfast'|'coffee'|'meeting'|'general';
export type AvailabilityScope={label:string;startDate:string;endDate:string};
export type AvailabilityRequest={
  kind:AvailabilityKind;durationMinutes:number;dayStart:string;dayEnd:string;scope:AvailabilityScope;timeZone:string;
  /** Defaults the owner did not state, named briefly in the reply. */
  assumed:string[];
  /** A named companion: the reply must say only the owner's calendar was read. */
  companion:string|null;
  followUp:boolean;
  /** An explicit start ("Friday at 7pm"): a yes/no check of exactly that time. */
  fixedStart:string|null;
};
/** The question is about availability but one stated detail is unusable; ask, do not guess. */
/** Saved on the clarification turn so a one-word answer ("Friday", "pm") completes the original request. */
export type PendingAvailability={pending:true;request:string;missing:'date'|'meridiem'|'range';token:string};
export type AvailabilityClarification={clarification:string;pending:PendingAvailability};
export function isAvailabilityClarification(value:unknown):value is AvailabilityClarification{return isRecord(value)&&typeof value.clarification==='string';}
function readPending(value:unknown):PendingAvailability|null{
  if(!isRecord(value)||value.pending!==true||typeof value.request!=='string'||typeof value.token!=='string'||!['date','meridiem','range'].includes(String(value.missing)))return null;
  return {pending:true,request:value.request,missing:value.missing as PendingAvailability['missing'],token:value.token};
}
export function priorPendingAvailability(priorTurns:PriorTurn[]|undefined):PendingAvailability|null{
  for(let index=(priorTurns?.length||0)-1;index>=0;index--){const turn=priorTurns![index];if(turn.role==='assistant')return readPending(turn.availability);}
  return null;
}
/** Merge a short answer into the request that was waiting for it, or null when it does not answer it. */
function replaceToken(request:string,token:string,replacement:string):string|null{
  const index=request.toLowerCase().indexOf(token.toLowerCase());
  return index<0?null:request.slice(0,index)+replacement+request.slice(index+token.length);
}
export function completePendingRequest(pending:PendingAvailability,answer:string):string|null{
  const reply=answer.trim();
  if(!reply||reply.length>40||/[\r\n]/.test(reply)||NOT_READ_ONLY.test(reply))return null;
  if(pending.missing==='meridiem'){
    const meridiem=/^(?:in\s+the\s+)?(?:(am|a\.m\.|morning)|(pm|p\.m\.|evening|night|afternoon))\.?$/i.exec(reply);
    if(!meridiem)return null;
    return replaceToken(pending.request,pending.token,pending.token+(meridiem[1]?'am':'pm'));
  }
  if(!SCOPE_WORD.test(reply)&&!(pending.missing==='range'&&/\d/.test(reply)))return null;
  const stripped=reply.replace(/^(?:on|for|try|maybe|how about|what about)\s+/i,'').replace(/[.!?]+$/,'');
  return replaceToken(pending.request,pending.token,stripped);
}
/** Saved on the assistant turn so a short follow-up can inherit the request. */
/** One exact free interval offered to the owner, in UTC milliseconds. */
export type OfferedSlot={start:number;end:number};
export type AvailabilityIntent={kind:AvailabilityKind;durationMinutes:number;dayStart:string;dayEnd:string;scope:AvailabilityScope;calendars:string[];fixedStart?:string|null;timeZone?:string;checkedAt?:number;offered?:OfferedSlot[]};
export type BusyInterval={start:number;end:number;calendarId:string;allDay:boolean;title?:string};
export type AvailabilityRead=
  |{status:'complete';busy:BusyInterval[];calendars:string[];events:number}
  |{status:'unavailable';reason:string;calendars:string[]};
export type FreeSlot={date:string;start:number;end:number};
type PriorTurn={role:string;availability?:unknown};
type ParseOptions={now:number;timeZone:string;priorTurns?:PriorTurn[]};

const DAY_MS=86_400_000;
const MAX_DAYS=14;
const MAX_PAGES=8;
const MAX_PAGE_BYTES=512_000;
const MAX_CALENDARS=6;
const MAX_OFFERED=3;
const WEEKDAYS=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const MONTHS=['january','february','march','april','may','june','july','august','september','october','november','december'];
const MONTH_TOKEN='(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const ISO_DATE=/\b(\d{4}-\d{2}-\d{2})\b/;
const DAY_MONTH=new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_TOKEN})(?:\\s+(\\d{4}))?\\b`);
const MONTH_DAY=new RegExp(`\\b(${MONTH_TOKEN})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`);
const SLASH_DATE=/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/;
const DATE_MENTION=new RegExp([ISO_DATE,DAY_MONTH,MONTH_DAY,SLASH_DATE].map(pattern=>pattern.source).join('|'),'gi');

// Calendar dates are selected separately and must not double as clock tokens.
export function withoutCalendarDates(text:string):string{
  return text.replace(DATE_MENTION,match=>' '.repeat(match.length));
}

export const KIND_DEFAULTS:Record<AvailabilityKind,{dayStart:string;dayEnd:string;durationMinutes:number;window:string}>={
  dinner:{dayStart:'18:00',dayEnd:'22:00',durationMinutes:90,window:'6–10 pm'},
  lunch:{dayStart:'12:00',dayEnd:'14:00',durationMinutes:60,window:'12–2 pm'},
  breakfast:{dayStart:'07:00',dayEnd:'10:00',durationMinutes:60,window:'7–10 am'},
  coffee:{dayStart:'09:00',dayEnd:'18:00',durationMinutes:30,window:'9 am–6 pm'},
  meeting:{dayStart:'09:00',dayEnd:'18:00',durationMinutes:60,window:'9 am–6 pm'},
  general:{dayStart:'09:00',dayEnd:'18:00',durationMinutes:60,window:'9 am–6 pm'},
};

const FREE_TIME=/\b(?:free(?:\s+(?:time|slot|slots|evening|evenings|night|nights|day|days|window|windows|spot|spots|gap|gaps|afternoon|morning|hour|hours))?|availability|available|open\s+(?:slot|slots|time|evening|evenings|window)|gaps?|slots?|when\s+(?:am|could|can|would|should|do|will)\s+i|do\s+i\s+have\s+(?:any\s+)?(?:time|room|space)|have\s+(?:any\s+)?time|fit\s+(?:in\s+)?an?\b|squeeze\s+in|room\s+(?:in\s+my\s+(?:week|day|diary|schedule|calendar)|for)|spare\s+time|a\s+time\s+(?:for|to|when)|good\s+time\s+(?:for|to))\b/i;
const CALENDAR_CONTEXT=/\b(?:calendar|diary|schedule|agenda|dinner|lunch|breakfast|brunch|coffee|drinks?|meeting|call|catch[- ]?up|appointment|session|workout|gym|date\s+night)\b/i;
const SCOPE_WORD=new RegExp(`\\b(?:today|tonight|this\\s+(?:evening|afternoon|morning|week|weekend)|tomorrow|next\\s+(?:week|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|weekend|(?:in\\s+the\\s+)?next\\s+\\d{1,2}\\s+days|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_TOKEN}|${MONTH_TOKEN}\\s+\\d{1,2}(?:st|nd|rd|th)?|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?)\\b`,'i');
/** A write, invitation or someone else's diary is never answered here. */
const NOT_READ_ONLY=/\b(?:book|create|add|put|set\s+up|send|invite|email|cancel|move|reschedule|delete|remind|block\s+(?:out|off)|hold\s+the|schedule\s+(?:a|an|the|it|this|that|me|my|our|dinner|lunch|meeting|call|event|time))\b|\b(?:we|us|our|everyone|the\s+team|he|she|they|his|her|their|both)\b|\b(?:is|are|when(?:'s|\s+is|\s+are))\s+(?:he|she|they|[A-Z][\p{L}'-]+)\s+(?:free|available)\b/iu;
const FOLLOW_UP=/^(?:(?:and|or|ok|okay|hmm|what|how)\s+)?(?:(?:what|how)\s+about|and|or|instead|try|check|maybe|also|anything|any(?:thing)?\s+(?:earlier|later|else|shorter|longer|on|for|next|this)|same\s+for|how\s+about|earlier|later|shorter|longer|only|just)\b/i;

function isRecord(value:unknown):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value);}
function validDate(value:unknown):value is string{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const parsed=Date.parse(value+'T00:00:00Z');return Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===value;}
function validClock(value:unknown):value is string{return typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);}
export function readIntent(value:unknown):AvailabilityIntent|null{
  if(!isRecord(value)||!isRecord(value.scope))return null;
  const {kind,durationMinutes,dayStart,dayEnd,scope,calendars}=value;
  if(typeof kind!=='string'||!(kind in KIND_DEFAULTS)||typeof durationMinutes!=='number'||!validClock(dayStart)||!validClock(dayEnd))return null;
  if(typeof scope.label!=='string'||!validDate(scope.startDate)||!validDate(scope.endDate))return null;
  const offered=Array.isArray(value.offered)?value.offered.flatMap(slot=>isRecord(slot)&&typeof slot.start==='number'&&typeof slot.end==='number'&&Number.isFinite(slot.start)&&Number.isFinite(slot.end)&&slot.end>slot.start?[{start:slot.start,end:slot.end}]:[]).slice(0,MAX_OFFERED):[];
  return {kind:kind as AvailabilityKind,durationMinutes,dayStart,dayEnd,scope:{label:scope.label,startDate:scope.startDate,endDate:scope.endDate},calendars:Array.isArray(calendars)?calendars.filter((id):id is string=>typeof id==='string'):[],fixedStart:validClock(value.fixedStart)?value.fixedStart:null,...(validTimeZone(value.timeZone)?{timeZone:value.timeZone}:{}),...(typeof value.checkedAt==='number'&&Number.isFinite(value.checkedAt)?{checkedAt:value.checkedAt}:{}),...(offered.length?{offered}:{})};
}
export function weekdayIndex(date:string){return new Date(date+'T00:00:00Z').getUTCDay();}
function daysBetween(a:string,b:string){return Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/DAY_MS);}
/** Monday-start week containing `date`. */
function weekOf(date:string){const offset=(weekdayIndex(date)+6)%7;const monday=addLocalDays(date,-offset);return {monday,sunday:addLocalDays(monday,6)};}

type ScopeParse=AvailabilityScope|{invalid:string}|null;
export function parseScope(text:string,today:string):ScopeParse{
  const lower=text.toLowerCase();
  const iso=ISO_DATE.exec(lower);
  if(iso)return validDate(iso[1])?{label:'on '+shortDate(iso[1]),startDate:iso[1],endDate:iso[1]}:{invalid:iso[1]};
  const dayMonth=DAY_MONTH.exec(lower)||(()=>{const m=MONTH_DAY.exec(lower);return m?[m[0],m[2],m[1],m[3]]:null;})();
  if(dayMonth){
    const day=Number(dayMonth[1]),month=MONTHS.findIndex(name=>name.startsWith(dayMonth[2].slice(0,3)));
    const year=dayMonth[3]?Number(dayMonth[3]):Number(today.slice(0,4));
    let date=`${year}-${String(month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
    if(month<0||!validDate(date))return {invalid:dayMonth[0].trim()};
    if(!dayMonth[3]&&date<today){date=`${year+1}${date.slice(4)}`;if(!validDate(date))return {invalid:dayMonth[0].trim()};}
    return {label:'on '+shortDate(date),startDate:date,endDate:date};
  }
  const slash=SLASH_DATE.exec(lower);
  if(slash){
    const year=slash[3]?Number(slash[3].length===2?'20'+slash[3]:slash[3]):Number(today.slice(0,4));
    let date=`${year}-${slash[2].padStart(2,'0')}-${slash[1].padStart(2,'0')}`;
    if(!validDate(date))return {invalid:slash[0]};
    if(!slash[3]&&date<today){date=`${year+1}${date.slice(4)}`;if(!validDate(date))return {invalid:slash[0]};}
    return {label:'on '+shortDate(date),startDate:date,endDate:date};
  }
  if(/\b(?:today|tonight|this\s+(?:evening|afternoon|morning))\b/.test(lower))return {label:'today',startDate:today,endDate:today};
  if(/\btomorrow\b/.test(lower)){const date=addLocalDays(today,1);return {label:'tomorrow',startDate:date,endDate:date};}
  const nextDays=/\b(?:in\s+the\s+)?next\s+(\d{1,2})\s+days\b/.exec(lower);
  if(nextDays){const count=Math.min(MAX_DAYS,Math.max(1,Number(nextDays[1])));return {label:`in the next ${count} days`,startDate:today,endDate:addLocalDays(today,count-1)};}
  if(/\bnext\s+weekend\b/.test(lower)){const {sunday}=weekOf(today);const saturday=addLocalDays(sunday,6);return {label:'next weekend',startDate:saturday,endDate:addLocalDays(saturday,1)};}
  if(/\b(?:this\s+)?weekend\b/.test(lower)){const {sunday}=weekOf(today);const saturday=addLocalDays(sunday,-1);return {label:'this weekend',startDate:saturday<today?today:saturday,endDate:sunday};}
  if(/\bnext\s+week\b/.test(lower)){const {sunday}=weekOf(today);return {label:'next week',startDate:addLocalDays(sunday,1),endDate:addLocalDays(sunday,7)};}
  if(/\bthis\s+week\b/.test(lower)){const {sunday}=weekOf(today);return {label:'this week',startDate:today,endDate:sunday};}
  const weekday=/\b(?:(next|this)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thur?s?|fri|sat|sun)\b/.exec(lower);
  if(weekday){
    const target=WEEKDAYS.findIndex(name=>name.startsWith(weekday[2].slice(0,3)));
    if(weekday[1]==='next'){const {sunday}=weekOf(today);const monday=addLocalDays(sunday,1);const date=addLocalDays(monday,(target+6)%7);return {label:'next '+WEEKDAYS[target][0].toUpperCase()+WEEKDAYS[target].slice(1),startDate:date,endDate:date};}
    const ahead=(target-weekdayIndex(today)+7)%7;const date=addLocalDays(today,ahead);
    return {label:'on '+shortDate(date),startDate:date,endDate:date};
  }
  return null;
}

export function parseDuration(text:string):number|null{
  let lower=text.toLowerCase(),total=0;
  // Whole phrases first, then the remaining hour and minute parts are summed.
  if(/\b(?:an?\s+hour\s+and\s+a\s+half|one\s+and\s+a\s+half\s+hours?)\b/.test(lower)){total+=90;lower=lower.replace(/\b(?:an?\s+hour\s+and\s+a\s+half|one\s+and\s+a\s+half\s+hours?)\b/,' ');}
  if(/\bhalf\s+an?\s+hour\b/.test(lower)){total+=30;lower=lower.replace(/\bhalf\s+an?\s+hour\b/,' ');}
  const hours=/\b(\d+(?:\.\d+)?|an?)\s*(?:-\s*)?(?:h|hr|hrs|hour|hours)\b/.exec(lower);
  const minutes=/\b(\d{1,3})\s*(?:-\s*)?(?:m|min|mins|minute|minutes)\b/.exec(lower);
  if(hours)total+=Math.round((hours[1]==='a'||hours[1]==='an'?1:Number(hours[1]))*60);
  if(minutes)total+=Number(minutes[1]);
  if(!total)return null;
  return Math.min(480,Math.max(15,total));
}
type WindowParse={dayStart:string;dayEnd:string;label:string;explicitBounds?:true}|{ambiguous:string}|{invalidRange:string}|null;
/** Clock words; an hour without am/pm is read as evening for dinner/evening questions, otherwise asked. */
export function clockValue(value:string,meridiem:string|undefined,evening:boolean):string|{ambiguous:string}|null{
  const [h,m='0']=value.split(/[:.]/);let hour=Number(h);
  if(hour>23||Number(m)>59)return null;
  if(!meridiem&&hour>=1&&hour<=11){if(!evening)return {ambiguous:value};hour+=12;}
  if(meridiem==='pm'&&hour<12)hour+=12;if(meridiem==='am'&&hour===12)hour=0;
  return `${String(hour).padStart(2,'0')}:${m.padStart(2,'0')}`;
}
function parseWindow(text:string,evening:boolean):WindowParse{
  const lower=text.toLowerCase();
  const between=/\bbetween\s+(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)?\s+and\s+(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)?\b/.exec(lower)||/\b(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)?\s*(?:-|–|to)\s*(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)\b/.exec(lower);
  const clockRange = between ? null : /\b((?:[01]?\d|2[0-3]):[0-5]\d)\s*(?:-|–|to|until|till)\s*((?:[01]?\d|2[0-3]):[0-5]\d)\b/.exec(lower);
  const startText = between?.[1] ?? clockRange?.[1], endText = between?.[3] ?? clockRange?.[2];
  if(startText&&endText){
    const endM=between?.[4]||between?.[2]||undefined;const startM=between?.[2]||endM;
    const absoluteClock=!endM&&[startText,endText].every(value=>/^\d{1,2}:\d{2}$/.test(value))
      &&[startText,endText].some(value=>/^(?:0\d|1[3-9]|2[0-3]):/.test(value));
    const start=absoluteClock?startText.padStart(5,'0'):clockValue(startText,startM,evening);
    const end=absoluteClock?endText.padStart(5,'0'):clockValue(endText,endM,evening);
    if(start&&typeof start==='object')return start;if(end&&typeof end==='object')return end;
    if(!start||!end||start>=end)return {invalidRange:(between??clockRange)![0].trim()};
    return {dayStart:start,dayEnd:end,label:`${start}–${end}`,explicitBounds:true};
  }
  const after=/\b(?:after|from)\s+(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)?\b/.exec(lower);
  const before=/\b(?:before|until|till)\s+(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)?\b/.exec(lower);
  if(after||before){
    const start=after?clockValue(after[1],after[2],evening):null,end=before?clockValue(before[1],before[2],evening):null;
    if(start&&typeof start==='object')return start;if(end&&typeof end==='object')return end;
    if((after&&!start)||(before&&!end))return {invalidRange:(after??before)![0].trim()};
    const dayStart=start||(evening?'18:00':'09:00'),dayEnd=end||(evening?'23:00':'22:00');
    if(dayStart>=dayEnd)return {invalidRange:[after?.[0],before?.[0]].filter(Boolean).join(' ')};
    return {dayStart,dayEnd,label:`${dayStart}–${dayEnd}`};
  }
  if(/\b(?:in\s+the\s+)?morning\b/.test(lower))return {dayStart:'08:00',dayEnd:'12:00',label:'8 am–12 pm'};
  if(/\b(?:in\s+the\s+)?afternoon\b/.test(lower))return {dayStart:'12:00',dayEnd:'17:00',label:'12–5 pm'};
  if(/\b(?:in\s+the\s+)?(?:evening|tonight)\b/.test(lower))return {dayStart:'18:00',dayEnd:'22:00',label:'6–10 pm'};
  return null;
}
/** "at 7pm" / "at 19:00": one exact start; ambiguous without am/pm outside evening questions. */
export function parseFixedStart(text:string,evening:boolean):string|{ambiguous:string}|null{
  const match=/\bat\s+(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)?\b/.exec(text.toLowerCase());
  return match?clockValue(match[1],match[2],evening):null;
}
export function parseKind(text:string):AvailabilityKind|null{
  const lower=text.toLowerCase();
  if(/\b(?:dinner|supper|date\s+night)\b/.test(lower))return 'dinner';
  if(/\b(?:lunch|brunch)\b/.test(lower))return 'lunch';
  if(/\bbreakfast\b/.test(lower))return 'breakfast';
  if(/\b(?:coffee|drinks?|quick\s+chat)\b/.test(lower))return 'coffee';
  if(/\b(?:meeting|call|catch[- ]?up|appointment|session|interview|1:1|one[- ]to[- ]one)\b/.test(lower))return 'meeting';
  return null;
}
function parseCompanion(text:string):string|null{
  const match=/\bwith\s+(?:my\s+(\w+)|([A-Z][\p{L}'-]{1,30}(?:\s+(?:and|&)\s+[A-Z][\p{L}'-]{1,30})?))\b/u.exec(text);
  if(!match)return null;
  const name=match[1]?'your '+match[1]:match[2];
  return /^(?:the|a|an|my|some|no|google|oron|calendar)$/i.test(name)?null:name;
}

/** Cheap pre-check before any settings read; the full parse decides. */
export function looksLikeAvailabilityRequest(message:string):boolean{
  if(typeof message!=='string'||message.length>600||/[\r\n]/.test(message))return false;
  return FREE_TIME.test(message)&&(CALENDAR_CONTEXT.test(message)||SCOPE_WORD.test(message));
}
export function priorAvailabilityIntent(priorTurns:PriorTurn[]|undefined):AvailabilityIntent|null{
  for(let index=(priorTurns?.length||0)-1;index>=0;index--){const turn=priorTurns![index];if(turn.role==='assistant')return readIntent(turn.availability);}
  return null;
}

// These questions ask about a single interval, unlike “find a slot between X and Y.”
const EXACT_INTERVAL_QUESTION = /^(?:(?:(?:can|could|would) you )?(?:check|see|tell me) (?:if|whether) )?(?:(?:am i|i am|i['’]m) (?:free|available)\b|is (?:my calendar|(?:the|this|that) (?:slot|time)) (?:free|available)\b)/i;

/** A standalone owner question about their own free time, or a short follow-up to one. */
export function parseAvailabilityRequest(message:string,options:ParseOptions):AvailabilityRequest|AvailabilityClarification|null{
  if(typeof message!=='string'||message.length>600||/[\r\n]/.test(message))return null;
  const text=message.trim();
  if(NOT_READ_ONLY.test(text))return null;
  const timeZone=validTimeZone(options.timeZone)?options.timeZone:'Europe/London';
  const today=localDateTime(options.now,timeZone).date;
  const pending=priorPendingAvailability(options.priorTurns);
  if(pending&&!looksLikeAvailabilityRequest(text)){
    // "Which date?" → "Friday": the original request is completed and parsed afresh.
    const merged=pending.missing==='date'&&pending.token===pending.request?`${pending.request} ${text}`:completePendingRequest(pending,text);
    if(merged&&merged!==pending.request)return parseAvailabilityRequest(merged,{now:options.now,timeZone});
  }
  const prior=priorAvailabilityIntent(options.priorTurns);
  const standalone=looksLikeAvailabilityRequest(text);
  const explicitKind=parseKind(text);
  const evening=(explicitKind??prior?.kind)==='dinner'||/\b(?:evening|tonight|night)\b/i.test(text);
  const followUp=!standalone&&!!prior&&text.length<=120&&(FOLLOW_UP.test(text)||SCOPE_WORD.test(text))&&(SCOPE_WORD.test(text)||explicitKind!==null||parseDuration(text)!==null||parseWindow(text,evening)!==null||parseFixedStart(text,evening)!==null);
  if(!standalone&&!followUp)return null;
  const assumed:string[]=[];
  const kind=explicitKind??(followUp?prior!.kind:'general');
  const defaults=KIND_DEFAULTS[kind];
  const duration=parseDuration(text);
  const parsedScope=parseScope(text,today);
  if(parsedScope&&'invalid' in parsedScope)return {clarification:`“${parsedScope.invalid}” isn’t a real date. What date should I check?`,pending:{pending:true,request:text,missing:'date',token:parsedScope.invalid}};
  const ownFixed=parseFixedStart(text,evening);
  if(ownFixed&&typeof ownFixed==='object')return {clarification:`Did you mean ${ownFixed.ambiguous}am or ${ownFixed.ambiguous}pm?`,pending:{pending:true,request:text,missing:'meridiem',token:ownFixed.ambiguous}};
  // A follow-up that names no new time or window keeps the exact start it was asked about.
  const requestedStart:string|null=ownFixed??(followUp&&prior!.kind===kind&&prior!.fixedStart&&!parseWindow(text,evening)?prior!.fixedStart:null);
  const window=requestedStart?null:parseWindow(text,evening);
  if(window&&'ambiguous' in window)return {clarification:`Did you mean ${window.ambiguous}am or ${window.ambiguous}pm?`,pending:{pending:true,request:text,missing:'meridiem',token:window.ambiguous}};
  if(window&&'invalidRange' in window)return {clarification:`I couldn’t read “${window.invalidRange}”. What start and end times should I check?`,pending:{pending:true,request:text,missing:'range',token:window.invalidRange}};
  const intervalMinutes = !duration && window?.explicitBounds && parsedScope && parsedScope.startDate===parsedScope.endDate
    && EXACT_INTERVAL_QUESTION.test(text)
    ? (zonedTimeToUtc(parsedScope.startDate,window.dayEnd,timeZone)-zonedTimeToUtc(parsedScope.startDate,window.dayStart,timeZone))/60_000 : 0;
  const intervalStart = intervalMinutes>0 && window ? window.dayStart : null;
  const fixed = requestedStart ?? intervalStart;
  const durationMinutes=intervalStart?intervalMinutes:duration??(followUp&&prior!.kind===kind?prior!.durationMinutes:defaults.durationMinutes);
  const dayStart=window?.dayStart??(followUp&&prior!.kind===kind?prior!.dayStart:defaults.dayStart);
  const dayEnd=window?.dayEnd??(followUp&&prior!.kind===kind?prior!.dayEnd:defaults.dayEnd);
  if(!duration&&!intervalStart)assumed.push(durationMinutes%60===0?`${durationMinutes/60} hour${durationMinutes===60?'':'s'}`:`${durationMinutes} min`);
  if(!window&&!fixed)assumed.push((followUp&&prior!.kind===kind?`${hourLabel(dayStart)}–${hourLabel(dayEnd)}`:defaults.window)+' '+zoneLabel(timeZone));
  let scope:AvailabilityScope|null=parsedScope;
  if(!scope){
    if(followUp)scope=prior!.scope;
    else if(fixed)return {clarification:`What day should I check at ${hourLabel(fixed)}?`,pending:{pending:true,request:text,missing:'date',token:text}};
    else {scope={label:'in the next 7 days',startDate:today,endDate:addLocalDays(today,6)};assumed.push('next 7 days');}
  }
  if(fixed&&scope.startDate!==scope.endDate)scope={...scope,endDate:scope.startDate};
  if(scope.endDate<today)return null;
  if(scope.startDate<today)scope={...scope,startDate:today};
  if(daysBetween(scope.startDate,scope.endDate)+1>MAX_DAYS)scope={...scope,endDate:addLocalDays(scope.startDate,MAX_DAYS-1)};
  return {kind,durationMinutes,dayStart,dayEnd,scope,timeZone,assumed,companion:parseCompanion(text),followUp,fixedStart:fixed};
}

async function boundedJson(response:Response):Promise<Record<string,unknown>>{
  if(!response.body)throw new Error('empty calendar response');
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_PAGE_BYTES)throw new Error('calendar page exceeded its size limit');chunks.push(value);}}
  catch(error){await reader.cancel().catch(()=>undefined);throw error;}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  const value:unknown=JSON.parse(new TextDecoder().decode(bytes));
  if(!isRecord(value))throw new Error('calendar returned an invalid result');
  return value;
}
const isSelfDeclined=(attendees:unknown)=>Array.isArray(attendees)&&attendees.some(item=>isRecord(item)&&item.self===true&&item.responseStatus==='declined');

type ReadOptions={fetcher?:typeof fetch;token?:()=>Promise<string>;onConnectionGuard?:(guard:GoogleConnectionGuard)=>void;now?:number;includeTitles?:boolean};
/** Complete busy intervals for the window, or an honest `unavailable`. Never partial. */
export async function readCalendarBusy(owner:string,calendarIds:string[],timeMin:number,timeMax:number,timeZone:string,options:ReadOptions={}):Promise<AvailabilityRead>{
  const calendars=[...new Set(calendarIds.filter(id=>typeof id==='string'&&id.length>0&&id.length<=200&&!/[\r\n\0]/.test(id)))];
  if(!calendars.length)return {status:'unavailable',reason:'no calendar is connected',calendars};
  if(calendars.length>MAX_CALENDARS)return {status:'unavailable',reason:`more calendars are connected (${calendars.length}) than one check can read`,calendars};
  const identity=(value:Record<string,unknown>)=>value.googleConnectionId??value.googleRefreshToken??value.googleAccessToken;
  let token:string;
  const before=options.token?null:await settings(owner).catch(()=>null);
  if(!options.token&&!before?.googleAccessToken)return {status:'unavailable',reason:'Google Calendar is not connected',calendars};
  try{token=await (options.token??(()=>googleToken(owner)))();}catch(error){return {status:'unavailable',reason:error instanceof Error&&/reconnect|expired|revoked/i.test(error.message)?'Google access needs reconnecting':'Google access could not be refreshed',calendars};}
  const initial=options.token?null:await settings(owner).catch(()=>null);
  if(before&&(!initial||identity(before)!==identity(initial)))return {status:'unavailable',reason:'the Google connection changed during the check',calendars};
  const fetcher=options.fetcher??fetch;
  const deadline=AbortSignal.timeout(20_000);
  const busy:BusyInterval[]=[];let events=0;
  for(const calendarId of calendars){
    let pageToken:string|undefined;
    for(let page=0;;page++){
      if(page>=MAX_PAGES)return {status:'unavailable',reason:`the ${calendarId==='primary'?'primary':'connected'} calendar has more events than one check can read`,calendars};
      const url=new URL('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events');
      url.search=new URLSearchParams({timeMin:new Date(timeMin).toISOString(),timeMax:new Date(timeMax).toISOString(),singleEvents:'true',orderBy:'startTime',maxResults:'250',timeZone,fields:`nextPageToken,items(id,status,transparency,eventType,start,end,attendees(self,responseStatus)${options.includeTitles?',summary':''})`,...(pageToken?{pageToken}:{})}).toString();
      let response:Response;
      try{response=await fetcher(url,{headers:{Authorization:'Bearer '+token},redirect:'manual',signal:deadline});}
      catch{return {status:'unavailable',reason:'Google Calendar did not respond in time',calendars};}
      if(response.status===401||response.status===403)return {status:'unavailable',reason:`Google denied read access to the ${calendarId==='primary'?'primary':'connected'} calendar`,calendars};
      if(response.status===404)return {status:'unavailable',reason:`a connected calendar (${calendarId==='primary'?'primary':'secondary'}) was not found`,calendars};
      if(!response.ok)return {status:'unavailable',reason:'Google Calendar returned an error',calendars};
      let result:Record<string,unknown>;
      try{result=await boundedJson(response);}catch{return {status:'unavailable',reason:'the calendar response could not be read completely',calendars};}
      if(!Array.isArray(result.items))return {status:'unavailable',reason:'the calendar returned an invalid event list',calendars};
      for(const item of result.items){
        if(!isRecord(item))return {status:'unavailable',reason:'the calendar returned an invalid event',calendars};
        events++;
        if(item.status==='cancelled'||item.transparency==='transparent'||item.eventType==='workingLocation'||item.eventType==='birthday'||isSelfDeclined(item.attendees))continue;
        const title=options.includeTitles&&typeof item.summary==='string'?item.summary.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,160):'';
        const start=isRecord(item.start)?item.start:{},end=isRecord(item.end)?item.end:{};
        if(typeof start.date==='string'&&typeof end.date==='string'){
          if(!validDate(start.date)||!validDate(end.date))return {status:'unavailable',reason:'an all-day event had an unreadable date',calendars};
          busy.push({start:zonedTimeToUtc(start.date,'00:00',timeZone),end:zonedTimeToUtc(end.date,'00:00',timeZone),calendarId,allDay:true,...(title?{title}:{})});
          continue;
        }
        const startMs=typeof start.dateTime==='string'?Date.parse(start.dateTime):NaN,endMs=typeof end.dateTime==='string'?Date.parse(end.dateTime):NaN;
        if(!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<startMs)return {status:'unavailable',reason:'an event had an unreadable time',calendars};
        busy.push({start:startMs,end:endMs,calendarId,allDay:false,...(title?{title}:{})});
      }
      if(result.nextPageToken===undefined||result.nextPageToken===null||result.nextPageToken==='')break;
      if(typeof result.nextPageToken!=='string'||result.nextPageToken.length>2000)return {status:'unavailable',reason:'the calendar returned an invalid continuation',calendars};
      pageToken=result.nextPageToken;
    }
  }
  if(initial){
    const after=await settings(owner).catch(()=>null);
    if(!after||identity(initial)!==identity(after))return {status:'unavailable',reason:'the Google connection changed during the check',calendars};
    const field=typeof initial.googleRefreshToken==='string'&&initial.googleRefreshToken?'googleRefreshToken':'googleAccessToken';
    if(typeof initial[field]!=='string'||!initial[field])return {status:'unavailable',reason:'the Google connection is unavailable',calendars};
    options.onConnectionGuard?.({field,value:initial[field]} as GoogleConnectionGuard);
  }
  return {status:'complete',busy,calendars,events};
}

/** Free gaps of at least the requested duration inside each day's window, owner zone. */
export function freeSlots(request:Pick<AvailabilityRequest,'durationMinutes'|'dayStart'|'dayEnd'|'scope'|'timeZone'>,busy:BusyInterval[],now:number):FreeSlot[]{
  const slots:FreeSlot[]=[];
  const minimum=request.durationMinutes*60_000;
  const lead=Math.ceil(now/900_000)*900_000;
  for(let date=request.scope.startDate;date<=request.scope.endDate;date=addLocalDays(date,1)){
    let windowStart=zonedTimeToUtc(date,request.dayStart,request.timeZone);
    const windowEnd=zonedTimeToUtc(date,request.dayEnd,request.timeZone);
    if(windowStart<lead)windowStart=lead;
    if(windowEnd-windowStart<minimum)continue;
    const blocks=busy.filter(item=>item.end>windowStart&&item.start<windowEnd).sort((a,b)=>a.start-b.start);
    let cursor=windowStart;
    for(const block of blocks){
      if(block.start-cursor>=minimum)slots.push({date,start:cursor,end:block.start});
      cursor=Math.max(cursor,block.end);
    }
    if(windowEnd-cursor>=minimum)slots.push({date,start:cursor,end:windowEnd});
  }
  return slots;
}

export function shortDate(date:string){const [y,m,d]=date.split('-').map(Number);return `${WEEKDAYS[weekdayIndex(date)].slice(0,3).replace(/^./,c=>c.toUpperCase())} ${d} ${MONTHS[m-1].slice(0,3).replace(/^./,c=>c.toUpperCase())}${y!==new Date().getUTCFullYear()?' '+y:''}`;}
function hourLabel(time:string){const [h,m]=time.split(':').map(Number);const suffix=h>=12?'pm':'am';const hour=h%12===0?12:h%12;return m?`${hour}:${String(m).padStart(2,'0')} ${suffix}`:`${hour} ${suffix}`;}
export function clockLabel(timestamp:number,timeZone:string){return hourLabel(localDateTime(timestamp,timeZone).time);}
function zoneLabel(timeZone:string){return timeZone==='Europe/London'?'London time':timeZone;}
export function durationLabel(minutes:number){return minutes%60===0?`${minutes/60}-hour`:`${minutes}-minute`;}
export function kindLabel(kind:AvailabilityKind){return kind==='general'?'slot':kind;}
export function calendarsLabel(calendars:string[]){const others=calendars.filter(id=>id!=='primary').length;return calendars.includes('primary')?others?`your primary calendar and ${others} other connected calendar${others===1?'':'s'}`:'your primary Google Calendar':`${calendars.length} connected calendar${calendars.length===1?'':'s'}`;}

export type AvailabilityAnswer={reply:AssistantReply;completion:{status:'evidence_ready'|'incomplete';checks:{id:string;status:'satisfied'|'missing';detail:string}[];limitations:string[]};availability:AvailabilityIntent;slots:FreeSlot[]};
/** Deterministic reply: exact slots from a complete read, or an honest refusal. */
export function describeAvailability(request:AvailabilityRequest,read:AvailabilityRead,now:number):AvailabilityAnswer{
  const availability:AvailabilityIntent={kind:request.kind,durationMinutes:request.durationMinutes,dayStart:request.dayStart,dayEnd:request.dayEnd,scope:request.scope,calendars:read.calendars,fixedStart:request.fixedStart,timeZone:request.timeZone};
  // Offered slots are recorded only from a complete read, so a later booking can never pick a guessed interval.
  const offering=(slots:FreeSlot[]):AvailabilityIntent=>({...availability,checkedAt:now,offered:slots.slice(0,MAX_OFFERED).map(slot=>({start:slot.start,end:slot.end}))});
  const scopeText=request.scope.label;
  const companion=request.companion?` I’ve only checked your calendar, not ${request.companion}’s.`:'';
  const weekUrl=(()=>{const [y,m,d]=request.scope.startDate.split('-').map(Number);return `https://calendar.google.com/calendar/u/0/r/week/${y}/${m}/${d}`;})();
  const sources=read.status==='complete'?[{title:`Google Calendar (${read.calendars.join(', ')})`,url:weekUrl}]:[];
  if(read.status!=='complete'){
    const summary=`I couldn’t check your calendar just now, so I can’t confirm a time yet.`;
    return {reply:{summary,sections:[],sources,followUp:null},completion:{status:'incomplete',checks:[{id:'calendar_availability_read',status:'missing',detail:read.reason}],limitations:['The calendar read was incomplete; no availability was inferred.']},availability,slots:[]};
  }
  const detail=`${read.events} event${read.events===1?'':'s'} read across ${read.calendars.length} calendar${read.calendars.length===1?'':'s'} with recurring events expanded.`;
  const completion={status:'evidence_ready' as const,checks:[{id:'calendar_availability_read',status:'satisfied' as const,detail}],limitations:[]};
  const endOf=(slot:FreeSlot)=>Math.min(slot.end,slot.start+request.durationMinutes*60_000);
  const span=(slot:FreeSlot)=>`${shortDate(slot.date)} ${clockLabel(slot.start,request.timeZone)}–${clockLabel(endOf(slot),request.timeZone)}`;
  if(request.fixedStart){
    // One exact time: yes/no for that start and duration, then the nearest fits that day.
    const start=zonedTimeToUtc(request.scope.startDate,request.fixedStart,request.timeZone),end=start+request.durationMinutes*60_000;
    const clash=read.busy.some(item=>item.end>start&&item.start<end);
    const past=start<now;
    const asked=`${shortDate(request.scope.startDate)} ${clockLabel(start,request.timeZone)}–${clockLabel(end,request.timeZone)}`;
    const alternatives=freeSlots({...request,scope:{...request.scope,endDate:request.scope.startDate}},read.busy,now).filter(slot=>slot.start!==start).slice(0,2);
    const verdict=past?`${asked} has already passed.`:clash?`${asked} is taken.`:`Yep, ${asked} is free (${zoneLabel(request.timeZone)}).`;
    const backup=(past||clash)&&alternatives.length?` ${alternatives.map(slot=>`${clockLabel(slot.start,request.timeZone)}–${clockLabel(endOf(slot),request.timeZone)}`).join(' or ')} works instead.`:'';
    const fixedSlots=clash||past?alternatives:[{date:request.scope.startDate,start,end}];
    return {reply:{summary:`${verdict}${backup}${companion}`.slice(0,420),sections:[],sources,followUp:null},completion,availability:offering(fixedSlots),slots:fixedSlots};
  }
  const slots=freeSlots(request,read.busy,now);
  if(!slots.length){
    const summary=`I couldn’t find a free ${durationLabel(request.durationMinutes)} ${kindLabel(request.kind)} ${scopeText} between ${hourLabel(request.dayStart)} and ${hourLabel(request.dayEnd)} (${zoneLabel(request.timeZone)}).${companion}`;
    return {reply:{summary:summary.slice(0,420),sections:[],sources,followUp:null},completion,availability:offering([]),slots};
  }
  // Lead with one real fit, then at most two backups (other days first).
  const [first,...rest]=slots;
  const backups:FreeSlot[]=[];
  for(const slot of rest){if(backups.length>=2)break;if(slot.date!==first.date&&!backups.some(item=>item.date===slot.date))backups.push(slot);}
  for(const slot of rest){if(backups.length>=2)break;if(!backups.includes(slot))backups.push(slot);}
  const summary=`${span(first)} works for ${kindLabel(request.kind)} (${zoneLabel(request.timeZone)}).${backups.length?` ${backups.map(span).join(' or ')} also works.`:''}${companion}`;
  return {reply:{summary:summary.slice(0,420),sections:[],sources,followUp:null},completion,availability:offering([first,...backups]),slots};
}

type AnswerOptions=ReadOptions&{calendarIds:string[]};
/** Fresh bounded read plus deterministic reply for one parsed request. */
export async function answerAvailability(owner:string,request:AvailabilityRequest,options:AnswerOptions):Promise<AvailabilityAnswer>{
  const now=options.now??Date.now();
  const timeMin=zonedTimeToUtc(request.scope.startDate,'00:00',request.timeZone);
  const dayEnd=zonedTimeToUtc(addLocalDays(request.scope.endDate,1),'00:00',request.timeZone);
  // An exact start may run past midnight: read through its end, not just the day.
  const fixedEnd=request.fixedStart?zonedTimeToUtc(request.scope.startDate,request.fixedStart,request.timeZone)+request.durationMinutes*60_000:0;
  const timeMax=Math.max(dayEnd,fixedEnd);
  const read=await readCalendarBusy(owner,options.calendarIds,timeMin,timeMax,request.timeZone,options);
  return describeAvailability(request,read,now);
}
