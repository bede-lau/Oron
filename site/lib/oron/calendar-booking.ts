import type {CalendarAction} from './action-types';
import {localDateTime,zonedTimeToUtc,validTimeZone} from './schedule-time';
import {KIND_DEFAULTS,clockLabel,clockValue,parseFixedStart,parseKind,parseScope,readIntent,shortDate,type AvailabilityIntent,type AvailabilityKind,type OfferedSlot} from './calendar-availability';

/**
 * Deterministic handoff from a recent, successful availability answer to one
 * owner-selected exact interval and a Calendar draft. The slot always comes
 * from structured metadata (offered slots or legacy fixedStart/scope/duration),
 * never from prose, and the draft still needs the explicit Approve & run gate.
 */
export type BookingTurn={id?:string;role:string;availability?:unknown;booking?:unknown;createdAt?:number};
export type BookingSlot={start:number;end:number;timeZone:string;calendarId:string;kind:AvailabilityKind;from:'offered'|'fixed'|'explicit';durationMinutes?:number};
export type OptionalField='location'|'description';
export type PendingBooking={pending:true;request:string;slot:BookingSlot|null;options:BookingSlot[];title:string|null;location:string|null;description:string|null;omitted:OptionalField[];missing:'title'|'time'|'choice';availabilityMessageId:string|null};
export type BookingDraft={kind:'draft';payload:CalendarAction;slot:BookingSlot;assumed:string[];availabilityMessageId:string|null;request:string;omitted:OptionalField[]};
export type BookingClarification={kind:'clarify';question:string;pending:PendingBooking};
export type BookingAck={kind:'ack';actionId:string;fields:OptionalField[]};
export type BookingPlan=BookingDraft|BookingClarification|BookingAck;
export type BookingParseOptions={now:number;timeZone:string;priorTurns?:BookingTurn[]};

const STALE_MS=48*3_600_000;
const MAX_LOOKBACK=12;
const BOOK=/\b(?:(?:book|schedule|reserve)\s+(?:it|that|this|the|a|an|my|me|us|in|dinner|lunch|breakfast|brunch|coffee|drinks?|meeting|call|time|slot|\d|[“"])|lock(?:\s+(?:it|that|this))?\s+in|pencil(?:\s+(?:it|that|this))?\s+in|put\s+(?:it|that|this|the\s+\w+|\w+)\s+(?:in|on)(?:to)?\s+(?:my\s+|the\s+)?calendar|add\s+(?:it|that|this|the\s+\w+|\w+)\s+to\s+(?:my\s+|the\s+)?calendar|create\s+(?:an?\s+|the\s+)?(?:calendar\s+)?(?:event|entry)|block\s+(?:out|off)|hold\s+(?:it|that|this|the\s+slot))/i;
// Questions about status or past work, research prompts and cancellations are never bookings.
const NOT_BOOKING=/^(?:research|find|summari[sz]e|explain|tell|show|what|who|how|when|where|why|which|is|are|was|were|did|do|does|has|have|had|check|never\s*mind|cancel|forget|stop|don'?t|do\s+not)\b/i;
const CALENDAR_ISH=/\b(?:slot|calendar|event|dinner|lunch|breakfast|brunch|coffee|drinks?|meeting|call|time|that|it|this|one|first|second|third)\b/i;
const OTHER_ACTION=/\b(?:e-?mail|mail|gmail|notion|tasks?|to-?do|remind(?:er)?|invite|invitation|guests?|attendees?|recurring|every\s+(?:day|week|month))\b/i;
const REFERENCE=/\b(?:that|it|this|the)\s+(?:slot|one|time|window|option|dinner|lunch|meeting)\b|\b(?:that|it|this)\b/i;
const TITLE_PREFIX=/\b(?:as|called|titled|named|title[d]?\s*(?:is|:))\s+(.+?)(?=[,.;]|\s+(?:no|without|with|and|but)\b|$)/i;
const QUOTED=/[“"]([^“”"]{1,200})[”"]/;
const NO_LOCATION=/\b(?:no|without(?:\s+an?)?|skip(?:\s+the)?|leave(?:\s+the)?|blank|omit(?:\s+the)?)\s+(?:a\s+)?(?:location|venue|place|address)\b|\b(?:location|venue|place)\s*(?:[:=]\s*|\s+is\s+)?(?:tbd|tbc|none|blank|empty|unknown|not\s+(?:yet|needed|known)|later|n\/a|yet)\b/i;
const NO_DESCRIPTION=/\b(?:no|without(?:\s+an?)?|skip(?:\s+the)?|leave(?:\s+the)?|blank|omit(?:\s+the)?)\s+(?:a\s+|any\s+|other\s+|extra\s+|further\s+|more\s+|action\s+)?(?:description|notes?|details|extras|agenda)\b|\b(?:description|notes?)\s*(?:[:=]\s*|\s+is\s+)?(?:tbd|tbc|none|blank|empty|n\/a)\b/i;
const LOCATION_VALUE=/\b(?:location|venue|place)\s*(?:[:=]|\s+is|\s+at)\s*([^,.;]{1,200})/i;
const DESCRIPTION_VALUE=/\b(?:description|notes?)\s*(?:[:=]|\s+is|\s+are|\s+say(?:s|ing)?)\s*([^;]{1,500})/i;
const ORDINAL=/\b(?:the\s+)?(first|1st|second|2nd|third|3rd|last)\b(?:\s+(?:one|slot|option|time))?/i;
const BARE_TIME=/\b(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\s+(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)?\b|\b(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)\b/i;

const isRecord=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const minutes=(ms:number)=>Math.round(ms/60_000);
function pad(value:number){return String(value).padStart(2,'0');}
export function isoWithOffset(timestamp:number,timeZone:string){
 const {date,time}=localDateTime(timestamp,timeZone);
 const offset=minutes(Date.parse(`${date}T${time}:00Z`)-timestamp),abs=Math.abs(offset);
 return `${date}T${time}:00${offset<0?'-':'+'}${pad(Math.floor(abs/60))}:${pad(abs%60)}`;
}
export function slotLabel(slot:Pick<BookingSlot,'start'|'end'|'timeZone'>){
 const date=localDateTime(slot.start,slot.timeZone).date;
 return `${shortDate(date)} ${clockLabel(slot.start,slot.timeZone)}–${clockLabel(slot.end,slot.timeZone)}`;
}
function zoneLabel(timeZone:string){return timeZone==='Europe/London'?'London time':timeZone;}
function capitalise(value:string){return value.replace(/^./,c=>c.toUpperCase());}

export function looksLikeBookingRequest(message:string):boolean{
 if(typeof message!=='string'||message.length>400||/[\r\n]/.test(message))return false;
 const text=message.trim();
 return BOOK.test(text)&&CALENDAR_ISH.test(text)&&!NOT_BOOKING.test(text)&&!OTHER_ACTION.test(text)&&!/https?:\/\//i.test(text);
}

/** Slots recoverable from a saved intent: new offered slots, or a legacy exact fixedStart check. */
export function recoverSlots(intent:AvailabilityIntent):BookingSlot[]{
 const timeZone=validTimeZone(intent.timeZone)?intent.timeZone:'Europe/London';
 const calendarId=intent.calendars.includes('primary')||!intent.calendars.length?'primary':intent.calendars[0];
 const make=(slot:OfferedSlot,from:BookingSlot['from']):BookingSlot=>({start:slot.start,end:slot.end,timeZone,calendarId,kind:intent.kind,from,durationMinutes:intent.durationMinutes});
 if(intent.offered?.length)return intent.offered.map(slot=>make(slot,'offered'));
 if(intent.fixedStart){const start=zonedTimeToUtc(intent.scope.startDate,intent.fixedStart,timeZone);return [make({start,end:start+intent.durationMinutes*60_000},'fixed')];}
 return [];
}

export type RecentAvailability={intent:AvailabilityIntent;slots:BookingSlot[];messageId:string|null;checkedAt:number|null};
/** Most recent assistant availability turn within a bounded lookback, skipping unrelated replies in between. */
export function recentAvailability(priorTurns:BookingTurn[]|undefined):RecentAvailability|null{
 const turns=priorTurns||[];
 for(let index=turns.length-1,seen=0;index>=0&&seen<MAX_LOOKBACK;index--){
  const turn=turns[index];if(turn.role!=='assistant')continue;seen++;
  if(isRecord(turn.availability)&&turn.availability.pending===true)continue;
  const intent=readIntent(turn.availability);
  if(!intent)continue;
  return {intent,slots:recoverSlots(intent),messageId:turn.id||null,checkedAt:intent.checkedAt??turn.createdAt??null};
 }
 return null;
}

function readPending(value:unknown):PendingBooking|null{
 if(!isRecord(value)||value.pending!==true||typeof value.request!=='string')return null;
 const slot=readSlot(value.slot);
 const options=Array.isArray(value.options)?value.options.flatMap(item=>{const parsed=readSlot(item);return parsed?[parsed]:[];}):[];
 const text=(item:unknown)=>typeof item==='string'?item:null;
 const omitted=Array.isArray(value.omitted)?value.omitted.filter((item):item is OptionalField=>item==='location'||item==='description'):[];
 const missing=value.missing==='title'||value.missing==='time'||value.missing==='choice'?value.missing:null;
 if(!missing)return null;
 return {pending:true,request:value.request,slot,options,title:text(value.title),location:text(value.location),description:text(value.description),omitted,missing,availabilityMessageId:text(value.availabilityMessageId)};
}
function readSlot(value:unknown):BookingSlot|null{
 if(!isRecord(value)||typeof value.start!=='number'||typeof value.end!=='number'||value.end<=value.start||!validTimeZone(value.timeZone)||typeof value.calendarId!=='string')return null;
 const kind=typeof value.kind==='string'&&value.kind in KIND_DEFAULTS?value.kind as AvailabilityKind:'general';
 const from=value.from==='offered'||value.from==='fixed'?value.from:'explicit';
 return {start:value.start,end:value.end,timeZone:value.timeZone,calendarId:value.calendarId,kind,from,...(typeof value.durationMinutes==='number'&&value.durationMinutes>0?{durationMinutes:value.durationMinutes}:{})};
}
function priorDraftedBooking(priorTurns:BookingTurn[]|undefined):string|null{
 for(let index=(priorTurns?.length||0)-1;index>=0;index--){const turn=priorTurns![index];if(turn.role==='assistant')return isRecord(turn.booking)&&turn.booking.pending===false&&typeof turn.booking.actionId==='string'?turn.booking.actionId:null;}
 return null;
}
/** The previous assistant turn left a booking question or a fresh draft that a short reply may address. */
export function hasBookingFollowUp(priorTurns:BookingTurn[]|undefined):boolean{return priorPendingBooking(priorTurns)!==null||priorDraftedBooking(priorTurns)!==null;}
/** A pending booking question only continues from the immediately preceding assistant turn. */
export function priorPendingBooking(priorTurns:BookingTurn[]|undefined):PendingBooking|null{
 for(let index=(priorTurns?.length||0)-1;index>=0;index--){const turn=priorTurns![index];if(turn.role==='assistant')return readPending(turn.booking);}
 return null;
}

function parseTitle(text:string):string|null{
 const quoted=QUOTED.exec(text);
 if(quoted)return quoted[1].trim();
 const prefixed=TITLE_PREFIX.exec(text);
 if(prefixed){const value=prefixed[1].trim();if(value.length<=120&&!/^(?:soon|well|a|an|the|usual|planned|discussed|agreed|per|requested)\b/i.test(value))return value;}
 return null;
}
function parseOptional(text:string):{location:string|null;description:string|null;omitted:OptionalField[]}{
 const omitted:OptionalField[]=[];
 if(NO_LOCATION.test(text))omitted.push('location');
 if(NO_DESCRIPTION.test(text))omitted.push('description');
 const location=omitted.includes('location')?null:LOCATION_VALUE.exec(text)?.[1]?.trim()||null;
 const description=omitted.includes('description')?null:DESCRIPTION_VALUE.exec(text)?.[1]?.trim()||null;
 return {location,description,omitted};
}
function parseClock(text:string,evening:boolean):string|{ambiguous:string}|null{
 const fixed=parseFixedStart(text,evening);
 if(fixed)return fixed;
 const bare=BARE_TIME.exec(text);
 if(!bare)return null;
 return clockValue(bare[1]||bare[3],(bare[2]||bare[4])?.toLowerCase(),evening);
}
function sameDay(slot:BookingSlot,startDate:string,endDate:string){const date=localDateTime(slot.start,slot.timeZone).date;return date>=startDate&&date<=endDate;}

type Selection={slot:BookingSlot}|{ambiguous:BookingSlot[]}|{clarify:'time';date:string}|{clarify:'date'}|{past:BookingSlot}|null;
/** Pick exactly one interval from explicit date/time words, ordinals or a clear reference; never guess between several. */
function selectSlot(text:string,options:BookingSlot[],kind:AvailabilityKind,durationMinutes:number,timeZone:string,now:number):Selection{
 const today=localDateTime(now,timeZone).date;
 const evening=kind==='dinner'||/\b(?:evening|tonight|night)\b/i.test(text);
 const scope=parseScope(text,today);
 const clock=parseClock(text,evening);
 const ordinal=ORDINAL.exec(text);
 if(ordinal&&options.length){
  const word=ordinal[1].toLowerCase();
  const index=word==='last'?options.length-1:/^(?:first|1st)$/.test(word)?0:/^(?:second|2nd)$/.test(word)?1:2;
  return options[index]?{slot:options[index]}:{ambiguous:options};
 }
 const dated=scope&&!('invalid' in scope)?options.filter(slot=>sameDay(slot,scope.startDate,scope.endDate)):options;
 if(clock&&typeof clock==='string'){
  const byTime=dated.filter(slot=>localDateTime(slot.start,slot.timeZone).time===clock);
  if(byTime.length===1)return {slot:byTime[0]};
  if(scope&&!('invalid' in scope)&&scope.startDate===scope.endDate){
   const start=zonedTimeToUtc(scope.startDate,clock,timeZone);
   const slot:BookingSlot={start,end:start+durationMinutes*60_000,timeZone,calendarId:options[0]?.calendarId||'primary',kind,from:'explicit'};
   return start<now?{past:slot}:{slot};
  }
  if(byTime.length>1)return {ambiguous:byTime};
  if(!options.length)return {clarify:'date'};
 }
 if(scope&&!('invalid' in scope)){
  if(dated.length===1)return dated[0].start<now?{past:dated[0]}:{slot:dated[0]};
  if(dated.length>1)return {ambiguous:dated};
  if(scope.startDate===scope.endDate)return {clarify:'time',date:scope.startDate};
  return options.length?{ambiguous:options}:{clarify:'date'};
 }
 if(options.length===1&&(REFERENCE.test(text)||!clock))return options[0].start<now?{past:options[0]}:{slot:options[0]};
 if(options.length>1)return {ambiguous:options};
 return options.length?null:{clarify:'date'};
}

function choiceQuestion(options:BookingSlot[]){return `Which one: ${options.slice(0,3).map(slotLabel).join(', or ')}?`;}
/** An offered free window longer than the requested duration books that duration from its start, not the whole window. */
export function bookedInterval(slot:BookingSlot):BookingSlot{
 const wanted=(slot.durationMinutes||0)*60_000;
 return wanted&&slot.from==='offered'&&slot.end-slot.start>wanted?{...slot,end:slot.start+wanted}:slot;
}
function buildDraft(offered:BookingSlot,title:string,optional:{location:string|null;description:string|null;omitted:OptionalField[]},assumed:string[],availabilityMessageId:string|null,request:string):BookingDraft{
 const slot=bookedInterval(offered);
 const payload:CalendarAction={kind:'calendar',calendarId:slot.calendarId,title,start:isoWithOffset(slot.start,slot.timeZone),end:isoWithOffset(slot.end,slot.timeZone),timeZone:slot.timeZone,description:optional.description??'',location:optional.location??''};
 return {kind:'draft',payload,slot,assumed,availabilityMessageId,request,omitted:optional.omitted};
}

/**
 * Parse a booking request, or a short answer to a pending booking question.
 * Returns null when the message is not a clear single-event booking (the
 * ordinary action planner then handles it).
 */
export function parseBookingRequest(message:string,options:BookingParseOptions):BookingPlan|null{
 if(typeof message!=='string'||message.length>400||/[\r\n]/.test(message))return null;
 const text=message.trim();
 const timeZone=validTimeZone(options.timeZone)?options.timeZone:'Europe/London';
 const pending=priorPendingBooking(options.priorTurns);
 if(pending&&!looksLikeBookingRequest(text))return completePending(pending,text,options.now,timeZone);
 if(!looksLikeBookingRequest(text)){
  // "No location, no notes" right after a draft: the owner declined optional fields, so acknowledge rather than re-ask.
  const drafted=priorDraftedBooking(options.priorTurns);
  const optional=parseOptional(text);
  if(drafted&&optional.omitted.length&&!optional.location&&!optional.description&&text.length<=120&&!NOT_BOOKING.test(text))return {kind:'ack',actionId:drafted,fields:optional.omitted};
  return null;
 }
 const recent=recentAvailability(options.priorTurns);
 const explicitKind=parseKind(text);
 const kind=explicitKind??recent?.intent.kind??'general';
 const durationMinutes=recent&&(explicitKind===null||explicitKind===recent.intent.kind)?recent.intent.durationMinutes:KIND_DEFAULTS[kind].durationMinutes;
 const assumed:string[]=[];
 const slotOptions=recent?.slots.filter(slot=>slot.end>options.now)||[];
 const stale=recent&&recent.checkedAt!==null&&options.now-recent.checkedAt>STALE_MS;
 const selection=selectSlot(text,slotOptions,kind,durationMinutes,timeZone,options.now);
 const title=parseTitle(text)??(kind!=='general'?capitalise(kind):null);
 if(!parseTitle(text)&&title)assumed.push(`title “${title}”`);
 const optional=parseOptional(text);
 const base:Omit<PendingBooking,'missing'>={pending:true,request:text,slot:null,options:slotOptions,title,location:optional.location,description:optional.description,omitted:optional.omitted,availabilityMessageId:recent?.messageId||null};
 if(!selection||'clarify' in selection&&selection.clarify==='date'){
  if(recent&&!slotOptions.length&&recent.slots.length)return {kind:'clarify',question:'That time has already passed. Which day and time should I book instead?',pending:{...base,missing:'time'}};
  return {kind:'clarify',question:`Which day and time${kind==='general'?'':` for the ${kind}`}?`,pending:{...base,missing:'time'}};
 }
 if('clarify' in selection)return {kind:'clarify',question:`What time on ${shortDate(selection.date)}?`,pending:{...base,missing:'time',request:text}};
 if('past' in selection)return {kind:'clarify',question:`${slotLabel(selection.past)} has already passed. Which time should I book instead?`,pending:{...base,missing:'time'}};
 if('ambiguous' in selection)return {kind:'clarify',question:choiceQuestion(selection.ambiguous),pending:{...base,options:selection.ambiguous,missing:'choice'}};
 const slot=selection.slot;
 if(slot.from==='explicit'&&!recent?.slots.some(item=>item.start===slot.start&&item.end===slot.end))assumed.push(`${durationMinutes} min`);
 if(stale&&slot.from!=='explicit')return {kind:'clarify',question:`That free-time check was ${new Date(recent!.checkedAt!).toISOString().slice(0,10)}; shall I re-check ${slotLabel(slot)} and book it?`,pending:{...base,slot,missing:'choice',options:[slot]}};
 if(!title)return {kind:'clarify',question:`What should I call it? (${slotLabel(slot)})`,pending:{...base,slot,missing:'title'}};
 return buildDraft(slot,title,optional,assumed,recent?.messageId||null,text);
}

function completePending(pending:PendingBooking,answer:string,now:number,timeZone:string):BookingPlan|null{
 if(answer.length>200||/\b(?:never\s*mind|cancel|forget\s+it|stop|don'?t)\b/i.test(answer))return null;
 const optional=parseOptional(answer);
 const merged={location:pending.location??optional.location,description:pending.description??optional.description,omitted:[...new Set([...pending.omitted,...optional.omitted])]};
 let slot=pending.slot,title=pending.title;
 const assumed:string[]=[];
 if(pending.missing==='title'){
  const explicit=parseTitle(answer)??(/^(?:call|name|title)\s+it\s+(.+)$/i.exec(answer)?.[1]?.trim()||null);
  const plain=!explicit&&!optional.omitted.length&&!optional.location&&!optional.description&&answer.length<=100&&!/[?]/.test(answer)&&!/^(?:yes|no|ok|okay|sure|yep|nope|thanks|thank you)\b/i.test(answer)?answer.replace(/[.!]+$/,''):null;
  title=explicit??plain??title;
  if(!title)return null;
 }else if(pending.missing==='choice'){
  if(/^(?:yes|yep|yeah|sure|ok|okay|please|go ahead|do it|try again|retry|again)\b/i.test(answer)&&pending.options.length===1)slot=pending.options[0];
  else{
   const selection=selectSlot(answer,pending.options,pending.options[0]?.kind||'general',pending.options[0]?minutes(pending.options[0].end-pending.options[0].start):60,timeZone,now);
   if(!selection||!('slot' in selection)){
    if(selection&&'ambiguous' in selection)return {kind:'clarify',question:choiceQuestion(selection.ambiguous),pending:{...pending,...merged,options:selection.ambiguous}};
    if(selection&&'past' in selection)return {kind:'clarify',question:`${slotLabel(selection.past)} has already passed. Which time instead?`,pending:{...pending,...merged,missing:'time'}};
    return null;
   }
   slot=selection.slot;
  }
 }else{
  const kind=parseKind(answer)??pending.options[0]?.kind??parseKind(pending.request)??'general';
  const durationMinutes=pending.options[0]?minutes(pending.options[0].end-pending.options[0].start):KIND_DEFAULTS[kind].durationMinutes;
  const dateHint=parseScope(pending.request,localDateTime(now,timeZone).date);
  const text=dateHint&&!('invalid' in dateHint)&&!parseScope(answer,localDateTime(now,timeZone).date)?`${dateHint.label} ${answer}`:answer;
  const selection=selectSlot(text,pending.options,kind,durationMinutes,timeZone,now);
  if(!selection||!('slot' in selection)){
   if(selection&&'ambiguous' in selection)return {kind:'clarify',question:choiceQuestion(selection.ambiguous),pending:{...pending,...merged,options:selection.ambiguous,missing:'choice'}};
   if(selection&&'clarify' in selection&&selection.clarify==='time')return {kind:'clarify',question:`What time on ${shortDate(selection.date)}?`,pending:{...pending,...merged,request:`${pending.request} ${answer}`}};
   if(selection&&'past' in selection)return {kind:'clarify',question:`${slotLabel(selection.past)} has already passed. Which time instead?`,pending:{...pending,...merged}};
   return null;
  }
  slot=selection.slot;
  if(slot.from==='explicit')assumed.push(`${durationMinutes} min`);
  if(!title&&kind!=='general'){title=capitalise(kind);assumed.push(`title “${title}”`);}
 }
 if(!slot)return {kind:'clarify',question:'Which day and time?',pending:{...pending,...merged,title,missing:'time'}};
 if(!title)return {kind:'clarify',question:`What should I call it? (${slotLabel(slot)})`,pending:{...pending,...merged,slot,missing:'title'}};
 return buildDraft(slot,title,merged,assumed,pending.availabilityMessageId,pending.request);
}

/** Short, friendly draft readback; exact payload is reviewed on the action card. */
export function describeBookingDraft(draft:BookingDraft,calendarLabel:string):string{
 const blanks=[draft.payload.location?null:'location',draft.payload.description?null:'notes'].filter(Boolean) as string[];
 const where=draft.payload.location?` at ${draft.payload.location}`:'';
 const extras=blanks.length?`, ${blanks.join(' and ')} left blank`:'';
 const assumed=draft.assumed.length?` Assumed ${draft.assumed.join(', ')}.`:'';
 return `Drafted “${draft.payload.title}” for ${slotLabel(draft.slot)} ${zoneLabel(draft.slot.timeZone)}${where} on ${calendarLabel}, no guests${extras}. Still free as of just now.${assumed} Hit Approve & run and it’s in.`;
}
export function describeBookingConflict(slot:BookingSlot,alternatives:{start:number;end:number}[]):string{
 const alt=alternatives.length?` Free that day instead: ${alternatives.slice(0,2).map(item=>`${clockLabel(item.start,slot.timeZone)}–${clockLabel(item.end,slot.timeZone)}`).join(', ')}. Want one of those?`:' Want me to look at other times?';
 return `Hold on — ${slotLabel(slot)} is taken now; something landed on your calendar since I checked, so I haven’t drafted anything.${alt}`;
}
export function describeBookingUnavailable(slot:BookingSlot,reason:string):string{
 return `I couldn’t re-check your calendar for ${slotLabel(slot)} just now (${reason}), so I haven’t drafted anything. Try again in a moment?`;
}
