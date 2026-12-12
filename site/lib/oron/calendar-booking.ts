import type {CalendarAction} from './action-types';
import {isCalendarEventColorId} from './calendar-colors';
import {localDateTime,zonedTimeToUtc,validTimeZone} from './schedule-time';
import {coordinatedCalendarOmissions,NO_LOCATION_PHRASE,isNoLocationWord,namesLiteralVenue,ownerLocation} from './calendar-location';
import {KIND_DEFAULTS,clockRangeLabel,clockValue,parseDuration,parseFixedStart,parseKind,parseScope,readIntent,replaceToken,shortDate,withoutCalendarDates,type AvailabilityIntent,type AvailabilityKind,type OfferedSlot} from './calendar-availability';

/**
 * Deterministic handoff from a recent, successful availability answer to one
 * owner-selected exact interval and a Calendar draft. The slot always comes
 * from structured metadata (offered slots or legacy fixedStart/scope/duration)
 * or an explicit day and time, never from prose, and the draft still needs the
 * explicit Approve & run gate.
 */
export type BookingTurn={id?:string;role:string;availability?:unknown;booking?:unknown;completion?:unknown;createdAt?:number};
export type BookingSlot={start:number;end:number;timeZone:string;calendarId:string;kind:AvailabilityKind;from:'offered'|'fixed'|'explicit';durationMinutes?:number};
export type OptionalField='location'|'description';
export type PendingBooking={pending:true;request:string;slot:BookingSlot|null;options:BookingSlot[];title:string|null;location:string|null;description:string|null;omitted:OptionalField[];missing:'title'|'time'|'choice';token?:string;availabilityMessageId:string|null;colorId?:string|null;venueSearchQuery?:string|null;/** Absolute date resolved from the original request at request time; later answers keep it. */anchorDate?:string|null};
export type BookingDraft={kind:'draft';payload:CalendarAction;slot:BookingSlot;assumed:string[];availabilityMessageId:string|null;request:string;omitted:OptionalField[]};
export type BookingClarification={kind:'clarify';question:string;pending:PendingBooking};
export type BookingAck={kind:'ack';actionId:string;fields:OptionalField[]};
export type BookingPlan=BookingDraft|BookingClarification|BookingAck;
export type BookingParseOptions={now:number;timeZone:string;priorTurns?:BookingTurn[]};

const STALE_MS=48*3_600_000;
const MAX_LOOKBACK=12;
const BOOK=/\b(?:(?:book|schedule|reserve)\s+(?:it|that|this|the|a|an|my|me|us|in|on|for|dinner|lunch|breakfast|brunch|coffee|drinks?|meeting|call|time|slot|today|tomorrow|tonight|next|mon|tue|wed|thu|fri|sat|sun|\d)|lock(?:\s+(?:it|that|this))?\s+in|pencil(?:\s+(?:it|that|this))?\s+in|put\s+(?:it|that|this|the\s+\w+|\w+)\s+(?:in|on)(?:to)?\s+(?:my\s+|the\s+)?calendar|add\s+(?:it|that|this|the\s+\w+|\w+)\s+to\s+(?:my\s+|the\s+)?calendar|create\s+(?:an?\s+|the\s+)?(?:calendar\s+)?(?:event|entry)|block\s+(?:out|off)|hold\s+(?:it|that|this|the\s+slot))/i;
// Questions about status or past work, research prompts and cancellations are never bookings.
const NOT_BOOKING=/^(?:research|find|summari[sz]e|explain|tell|show|what|who|how|when|where|why|which|is|are|was|were|did|do|does|has|have|had|check|never\s*mind|cancel|forget|stop|don'?t|do\s+not)\b/i;
const NEGATED_BOOKING=/^(?:(?:i|we)\s+)?(?:do\s+not|don'?t|never)(?:\s+(?:want|need|intend)\s+to)?\s+(?:book|schedule|reserve)\b/i;
const CALENDAR_ISH=/\b(?:slot|calendar|event|dinner|lunch|breakfast|brunch|coffee|drinks?|meeting|call|time|that|it|this|one|first|second|third|today|tomorrow|tonight|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)|at\s+\d{1,2})\b/i;
const OTHER_ACTION=/\b(?:e-?mail|mail|gmail|notion|tasks?|to-?do|remind(?:er)?|invite|invitation|guests?|attendees?|recurring|every\s+(?:day|week|month))\b/i;
const REFERENCE=/\b(?:that|it|this|the)\s+(?:slot|one|time|window|option|dinner|lunch|meeting)\b|^(?:yes,?\s*)?(?:please\s+)?(?:book|take|use|go with)?\s*(?:that|it|this)\b|\b(?:book|take|use|go with)\s+(?:that|it|this)\b/i;
const TITLE_PREFIX=/\b(?:as|called|titled|named|title[d]?\s*(?:is|:)|(?:call|name)\s+it|rename\s+it\s+to)\s+/i;
const QUOTED=/[“"]([^“”"]{1,200})[”"]/;
// A same-style apostrophe followed by a letter or digit can be part of the title.
const QUOTED_TITLE_SPANS=/[“"][^”"\n]*[”"]|‘(?:[^’\n]|’(?=[\p{L}\d]))*’(?![\p{L}\d])|(?<![\p{L}\d])'(?:[^'\n]|'(?=[\p{L}\d]))*'(?![\p{L}\d])/gu;
const TITLE_DATE_TOKEN='(?:today|tonight|tomorrow|tmr|(?:(?:next|this)\\s+)?(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\s+\\d{1,2}(?:,?\\s+\\d{4})?|\\d{4}-\\d{2}-\\d{2})';
const TITLE_TIME_TOKEN='(?:midnight|noon|(?:1[0-2]|0?[1-9])(?::[0-5]\\d)?\\s*[ap]\\.?m\\.?|(?:[01]?\\d|2[0-3]):[0-5]\\d)';
const TITLE_SCHEDULE_DETAIL=new RegExp(`\\s+(?=(?:(?:for|on)\\s+(?:${TITLE_DATE_TOKEN}|${TITLE_TIME_TOKEN})\\b|from\\s+(?:${TITLE_DATE_TOKEN}|${TITLE_TIME_TOKEN})\\b|at\\s+${TITLE_TIME_TOKEN}\\b))`,'i');
const TITLE_CLAUSE_END=/[,;]|\s+(?:no|without)\b|\s+with\s+(?:no\s+)?(?:guests?|attendees?|location|venue|place|address|notes?|description)\b|\s+(?:and|but)\s+(?:no|without)\b/i;
const TITLE_SLASH_DATE=/(?<!\S)(?:for|on|from)\s+(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)(?=$|[\s,;!?]|\.(?!\w))/gi;
const AFTER_TITLE_SLASH_DATE=new RegExp(`^(?:$|[,;.!?]|(?:at|from|until|till)\\b|${TITLE_TIME_TOKEN}\\b)`,'i');
const NO_LOCATION=NO_LOCATION_PHRASE;
const NO_DESCRIPTION=/\b(?:no|without(?:\s+an?)?|skip(?:\s+the)?|leave(?:\s+the)?|blank|omit(?:\s+the)?|remove(?:\s+the)?|drop(?:\s+the)?)\s+(?:a\s+|any\s+|other\s+|extra\s+|further\s+|more\s+|action\s+)?(?:description|notes?|details|extras|agenda)\b|\b(?:description|notes?)\s*(?:[:=]\s*|\s+is\s+)?(?:tbd|tbc|none|blank|empty|n\/a)\b/i;
const LOCATION_VALUE=/\b(?:location|venue|place)\s*(?:[:=]|\s+is|\s+at)\s*([^,.;]{1,200})/i;
const DESCRIPTION_VALUE=/\b(?:description|notes?)\s*(?:[:=]|\s+is|\s+are|\s+say(?:s|ing)?)\s*([^;]{1,500})/i;
const ORDINAL=/\b(?:the\s+)?(first|1st|second|2nd|third|3rd|last)\b(?:\s+(?:one|slot|option|time))?/i;
const BARE_TIME=/\b(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\s+(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)?\b|\b(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)\b|^\s*(\d{1,2}(?:[:.]\d{2})?)\s*$/i;
const MERIDIEM_ANSWER=/^(?:in\s+the\s+)?(?:(am|a\.m\.|morning)|(pm|p\.m\.|evening|night|afternoon))\.?$/i;
const YES=/^(?:yes|yep|yeah|sure|ok|okay|please|go ahead|do it|try again|retry|again)\b/i;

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
 return `${shortDate(date)} ${clockRangeLabel(slot.start,slot.end,slot.timeZone)}`;
}
function capitalise(value:string){return value.replace(/^./,c=>c.toUpperCase());}
/** Quoted text is data (a title), never booking authority. */
const unquoted=(text:string)=>text.replace(QUOTED_TITLE_SPANS,' ');

/** Explicit privacy travels with the reviewed event. Quoted content cannot set it. */
export function requestsPrivateCalendarEvent(message:string):boolean{
 const text=unquoted(message);
 return /(?<!\b(?:not|never|no)\s+)\bprivate[ ,]+(?:google\s+)?(?:calendar\s+)?event\b/i.test(text)
  || /(?<!\b(?:don['’]t|do\s+not|never|not)\s+)\b(?:make|mark|keep|set)\s+(?:it|(?:the|this)\s+(?:calendar\s+)?event)\s+(?:as\s+)?private\b/i.test(text);
}
function isNonBookingIntent(text:string):boolean{
 const normalized=unquoted(text).trim().replace(/^(?:(?:please|kindly|could you|can you|would you)\s+)+/i,'').trim();
 return NOT_BOOKING.test(normalized)||NEGATED_BOOKING.test(normalized);
}

export function looksLikeBookingRequest(message:string):boolean{
 if(typeof message!=='string'||message.length>400||/[\r\n]/.test(message))return false;
 const text=message.trim(),outside=unquoted(text);
 // The model router emits a normalized “Schedule event …” request. Accept
 // that explicit tool-selected form here; the older BOOK expression was aimed
 // at casual phrasing (“book dinner Friday”) and rejected “schedule event”.
 const explicitEventCommand=/\b(?:schedule|book|reserve|create|add|make|prepare|draft)\s+(?:(?:a|an|the|my|new|separate)\s+)*(?:(?:google|my|primary)\s+)?(?:calendar\s+)?(?:event|meeting|appointment|draft)\b/i.test(outside);
 // An explicit absence of guests is supported by the single-owner event path.
 // Positive guest/invitation requests still need the ordinary action planner.
 const constrained=outside.replace(/\b(?:with\s+)?no\s+(?:guests|attendees)\b/gi,'');
 return (BOOK.test(outside)||explicitEventCommand)&&CALENDAR_ISH.test(outside)&&!isNonBookingIntent(text)&&!OTHER_ACTION.test(constrained)&&!/https?:\/\//i.test(text);
}

/** Slots recoverable from a saved intent: new offered slots, or a legacy exact fixedStart check. */
export function recoverSlots(intent:AvailabilityIntent):BookingSlot[]{
 const timeZone=validTimeZone(intent.timeZone)?intent.timeZone:'Europe/London';
 const calendarId=intent.calendars.includes('primary')||!intent.calendars.length?'primary':intent.calendars[0];
 const make=(slot:OfferedSlot,from:BookingSlot['from']):BookingSlot=>({start:slot.start,end:slot.end,timeZone,calendarId,kind:intent.kind,from,durationMinutes:intent.durationMinutes});
 if(intent.offered!==undefined)return intent.offered.map(slot=>make(slot,'offered'));
 if(intent.checkedAt!==undefined)return [];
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
  const incomplete=isRecord(turn.completion)&&turn.completion.status==='incomplete';
  const slots=incomplete?[]:recoverSlots(intent);
  const checkedAt=incomplete?null:intent.checkedAt??(slots.length?turn.createdAt??null:null);
  return {intent,slots,messageId:turn.id||null,checkedAt};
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
 const anchorDate=typeof value.anchorDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value.anchorDate)?value.anchorDate:null;
 return {pending:true,request:value.request,slot,options,title:text(value.title),location:text(value.location),description:text(value.description),omitted,missing,...(text(value.token)?{token:text(value.token)!}:{}),availabilityMessageId:text(value.availabilityMessageId),...(isCalendarEventColorId(value.colorId)?{colorId:value.colorId}:{}),...(text(value.venueSearchQuery)?{venueSearchQuery:text(value.venueSearchQuery)!.slice(0,200)}:{}),...(anchorDate?{anchorDate}:{})};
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

const BOOKING_CONFLICT_TTL_MS=12*3_600_000;
/** A conflict follow-up only acts on the exact draft saved by the latest answer. */
export function latestBookingConflict(turns:BookingTurn[],now:number):{plan:BookingDraft;turnId:string;booking:unknown;sourceId?:string}|null{
 const turn=turns.findLast(item=>item.role==='assistant');
 if(!turn?.id||typeof turn.createdAt!=='number'||!Number.isFinite(turn.createdAt)||turn.createdAt>now+60_000||now-turn.createdAt>BOOKING_CONFLICT_TTL_MS)return null;
 const pending=readPending(turn.booking);
 const conflict=isRecord(turn.booking)&&isRecord(turn.booking.conflict)?turn.booking.conflict:null;
 const slot=readSlot(conflict?.slot),payload=conflict?.payload;
 if(!pending||!slot||slot.start<=now||!isRecord(payload)||payload.kind!=='calendar'||payload.allDay===true||
  typeof payload.title!=='string'||typeof payload.description!=='string'||typeof payload.location!=='string'||
  Date.parse(String(payload.start))!==slot.start||Date.parse(String(payload.end))!==slot.end||
  payload.calendarId!==slot.calendarId||payload.timeZone!==slot.timeZone)return null;
 const sourceId=typeof conflict?.sourceId==='string'?conflict.sourceId:undefined;
 if(sourceId&&!turns.some(item=>item.role==='user'&&item.id===sourceId))return null;
 return {turnId:turn.id,booking:turn.booking,sourceId,plan:{kind:'draft',payload:payload as CalendarAction,slot,request:pending.request,omitted:pending.omitted,assumed:[],availabilityMessageId:pending.availabilityMessageId}};
}

export function bookingConflictReply(text:string):'explain'|'allow'|null{
 const value=text.trim().toLowerCase().replace(/’/g,"'");
 if(/^(?:taken by(?: what| whom)?|(?:what|who|which event) (?:is|was) (?:it |this )?(?:taken|blocking (?:it|that|the slot)|overlapping)|what(?:'s| is) (?:the conflict|conflicting(?: with it)?))[?.!\s]*$/.test(value))return 'explain';
 if(value.length>200||/\b(?:don't|do not|never|unless|new|separate|different)\b|\d/.test(value))return null;
 const add=/^(?:(?:can|could|would) you\s+)?(?:(?:please|just|go ahead and)\s+)*(?:add|create|schedule|book)\s+(?:it|that|the (?:same )?(?:calendar )?event)(?:\s+(?:anyway|anyways|at the original time))?(?:[,.]?\s+(?:it's|it is|that's|that is)\s+(?:ok(?:ay)?|fine)\s+(?:if|that)\s+it\s+(?:conflicts?|overlaps?)|\s+even if it\s+(?:conflicts?|overlaps?))?[.!?]*$/;
 const accept=/^(?:(?:yes|okay|ok)[,.]?\s+)?(?:(?:it's|it is|that's|that is)\s+)?(?:ok(?:ay)?|fine)\s+(?:if|that)\s+it\s+(?:conflicts?|overlaps?)[.!?]*$/;
 return accept.test(value)||(add.test(value)&&/\b(?:anyways?|overlaps?|conflicts?)\b/.test(value))?'allow':null;
}

function slashDateClauseIndex(value:string,today?:string):number|null{
 for(const clause of value.matchAll(TITLE_SLASH_DATE)){
  const tail=value.slice(clause.index+clause[0].length);
  if(!AFTER_TITLE_SLASH_DATE.test(tail.trimStart())&&TITLE_CLAUSE_END.exec(tail)?.index!==0)continue;
  const date=parseScope(clause[1],today??new Date().toISOString().slice(0,10));
  if(date&&'startDate' in date)return clause.index;
 }
 return null;
}

function quotedTitleAtStart(value:string,today?:string):{matched:boolean;title:string|null}{
 const opening=/^\s*["“'‘]/.exec(value);
 if(!opening)return {matched:false,title:null};
 const quote=opening[0].trim(),start=opening[0].length;
 const closing=quote==='“'?'”':quote==='‘'?'’':quote;
 const following=new RegExp(`^(?:(?:for|on)\\s+(?:${TITLE_DATE_TOKEN}|${TITLE_TIME_TOKEN})|from\\s+(?:${TITLE_DATE_TOKEN}|${TITLE_TIME_TOKEN})|at\\s+(?:${TITLE_TIME_TOKEN}|["“'‘]|[^,;.!?]+)|(?:no|without|with|and|but)\\b)`,'i');
 for(let index=start;index<value.length;index++){
  if(value[index]!==closing)continue;
  const title=value.slice(start,index).trim(),tail=value.slice(index+1).trimStart();
  if(title&&title.length<=200&&(!tail||/^[,;.!?]/.test(tail)||following.test(tail)||slashDateClauseIndex(tail,today)===0))return {matched:true,title};
 }
 return {matched:true,title:null};
}

export function extractExplicitCalendarTitle(text:string,today?:string):string|null{
 const prefix=TITLE_PREFIX.exec(text);
 if(prefix){
  if(/\b(?:don['’]?t|do\s+not|never|not\s+to)\s+$/i.test(text.slice(0,prefix.index)))return null;
  const remainder=text.slice(prefix.index+prefix[0].length);
  const quoted=quotedTitleAtStart(remainder,today);
  if(quoted.matched)return quoted.title;
  const outside=remainder.replace(QUOTED_TITLE_SPANS,match=>' '.repeat(match.length));
  const end=Math.min(
   TITLE_SCHEDULE_DETAIL.exec(outside)?.index??outside.length,
   TITLE_CLAUSE_END.exec(outside)?.index??outside.length,
   slashDateClauseIndex(outside,today)??outside.length,
  );
  const value=remainder.slice(0,end).trim().replace(/\.+$/,'');
  if(value.length<=120&&!/^(?:soon|well|a|an|the|it|that|this|usual|planned|discussed|agreed|per|requested)\b/i.test(value))return value||null;
  return null;
 }
 const quoted=QUOTED.exec(text);
 if(quoted)return quoted[1].trim();
 const singleQuoted=/‘([^’\n]{1,160})’|(?<![\p{L}\d])'([^'\n]{1,160})'(?![\p{L}\d])/u.exec(text);
 return (singleQuoted?.[1]??singleQuoted?.[2])?.trim()||null;
}
type Optional={location:string|null;description:string|null;omitted:OptionalField[]};
function parseOptional(text:string):Optional{
 const outside=unquoted(text);
 const omitted:OptionalField[]=[];
 // A quoted or "called" venue is read from the full text, so a place really named Blank survives; a bare
 // "location: none" or "location blank" is an omission, never a value.
 const quotedVenue=/\b(?:location|venue|place)\s*(?:[:=]|\s+is|\s+at)\s*(?:called\s+|named\s+)?(?:the\s+)?(?:"([^"\n]{1,200})"|“([^”\n]{1,200})”|[‘']([^\n]{1,200}?)[’'](?![\p{L}\p{N}]))/iu.exec(text);
 const named=ownerLocation(LOCATION_VALUE.exec(outside)?.[1]?.trim()||quotedVenue?.[1]||quotedVenue?.[2]||quotedVenue?.[3]||null,text);
 const coordinated=coordinatedCalendarOmissions(text);
 if(!named.literal&&(coordinated.location||NO_LOCATION.test(outside)||named.none))omitted.push('location');
 if(coordinated.description||NO_DESCRIPTION.test(outside))omitted.push('description');
 const location=omitted.includes('location')?null:named.location;
 const description=omitted.includes('description')?null:DESCRIPTION_VALUE.exec(outside)?.[1]?.trim()||null;
 return {location,description,omitted};
}
/** A later explicit omission clears an earlier value; a later value replaces an earlier one. */
function mergeOptional(previous:Optional,latest:Optional):Optional{
 const omitted=[...new Set([...previous.omitted.filter(field=>!(field==='location'?latest.location:latest.description)),...latest.omitted])];
 return {location:omitted.includes('location')?null:latest.location??previous.location,description:omitted.includes('description')?null:latest.description??previous.description,omitted};
}
const INVALID_CLOCK=/\b(?:at\s+)?(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm))\b|\bat\s+(\d{1,2}(?:[:.]\d{2})?)\b/i;
function parseClock(text:string,evening:boolean):string|{ambiguous:string}|{invalid:string}|null{
 const outside=unquoted(text);
 const fixed=parseFixedStart(outside,evening);
 if(fixed)return fixed;
 const bare=BARE_TIME.exec(outside);
 const value=bare?clockValue(bare[1]||bare[3]||bare[5],(bare[2]||bare[4])?.toLowerCase(),evening):null;
 if(value)return value;
 // A clock was written but is not a real time ("at 25 pm"): ask, never fall back to another slot.
 const written=INVALID_CLOCK.exec(outside);
 return written?{invalid:(written[1]||written[2]).trim()}:null;
}
const localDate=(slot:BookingSlot)=>localDateTime(slot.start,slot.timeZone).date;
const CLOCK_RANGE=/\b(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)?\s*(?:-|–|—|\bto\b|\buntil\b|\btill\b)\s*(\d{1,2}(?:[:.]\d{2})?)\s*(am|pm)?\b/i;
const hourOf=(value:string)=>parseInt(value,10);
/** "10am to 6pm", "9 to 7:30pm", "1 - 3pm" in a first message: the stated end, when its start is the parsed clock. */
function parseRange(outside:string,evening:boolean):{start:string;end:string}|null{
 const match=CLOCK_RANGE.exec(outside);
 if(!match)return null;
 const startMeridiem=match[2]?.toLowerCase(),endMeridiem=match[4]?.toLowerCase();
 const inferredStart=startMeridiem??(endMeridiem?(endMeridiem==='pm'&&hourOf(match[1])<hourOf(match[3])?'pm':'am'):undefined);
 const inferredEnd=endMeridiem??(startMeridiem==='am'&&hourOf(match[3])<hourOf(match[1])?'pm':startMeridiem);
 const start=clockValue(match[1],inferredStart,evening),end=clockValue(match[3],inferredEnd,evening);
 return typeof start==='string'&&typeof end==='string'&&end!==start?{start,end}:null;
}
function parseRangeEnd(outside:string,startClock:string,evening:boolean):string|null{
 const range=parseRange(outside,evening);
 return range&&range.start===startClock?range.end:null;
}
function sameDay(slot:BookingSlot,startDate:string,endDate:string){const date=localDate(slot);return date>=startDate&&date<=endDate;}

type Selection={slot:BookingSlot}|{ambiguous:BookingSlot[]}|{clarify:'time';date:string}|{clarify:'date'}|{clarify:'meridiem';token:string}|{clarify:'invalidDate';token:string}|{clarify:'invalidClock';token:string}|{past:BookingSlot}|null;
/**
 * Pick exactly one interval. An explicit date or clock is resolved (or questioned)
 * first and is never overridden by an ordinal, a reference or a lone option.
 */
function selectSlot(text:string,options:BookingSlot[],kind:AvailabilityKind,durationMinutes:number,timeZone:string,now:number):Selection{
 const today=localDateTime(now,timeZone).date;
 const outside=unquoted(text);
 const evening=kind==='dinner'||/\b(?:evening|tonight|night)\b/i.test(outside);
 const scope=parseScope(outside,today);
 if(scope&&'invalid' in scope){const at=outside.toLowerCase().indexOf(scope.invalid);return {clarify:'invalidDate',token:at>=0?outside.slice(at,at+scope.invalid.length):scope.invalid};}
 const clockText=withoutCalendarDates(outside);
 const parsedClock=parseClock(clockText,evening);
 // "9 to 10:30am" settles the bare start's am/pm, and "from 22:15 to 22:20" (24-hour, no am/pm, no "at") is a
 // stated range too: whenever no single clock was found or it is ambiguous, a parsed range supplies the start.
 const clock=parsedClock===null||(typeof parsedClock==='object'&&'ambiguous' in parsedClock)?parseRange(clockText,evening)?.start??parsedClock:parsedClock;
 if(clock&&typeof clock==='object')return 'invalid' in clock?{clarify:'invalidClock',token:clock.invalid}:{clarify:'meridiem',token:clock.ambiguous};
 const calendarId=options[0]?.calendarId||'primary';
 const dated=scope?options.filter(slot=>sameDay(slot,scope.startDate,scope.endDate)):options;
 const rangeEnd=typeof clock==='string'?parseRangeEnd(clockText,clock,evening):null;
 // A stated range ("10am to 6pm") fixes the exact end; otherwise the kind's default length applies.
 const ranged=(slot:BookingSlot):BookingSlot=>{if(!rangeEnd)return slot;const end=zonedTimeToUtc(localDate(slot),rangeEnd,slot.timeZone);return end>slot.start?{...slot,end,from:'explicit',durationMinutes:minutes(end-slot.start)}:slot;};
 const explicit=(date:string,time:string):Selection=>{const start=zonedTimeToUtc(date,time,timeZone);const slot=ranged({start,end:start+durationMinutes*60_000,timeZone,calendarId,kind,from:'explicit',durationMinutes});return start<now?{past:slot}:{slot};};
 if(clock){
  const byTime=dated.filter(slot=>localDateTime(slot.start,slot.timeZone).time===clock);
  if(byTime.length===1)return {slot:ranged(byTime[0])};
  if(byTime.length>1)return {ambiguous:byTime};
  const days=[...new Set(dated.map(localDate))];
  const date=scope?(scope.startDate===scope.endDate?scope.startDate:null):days.length===1?days[0]:null;
  if(date)return explicit(date,clock);
  return dated.length>1?{ambiguous:dated}:{clarify:'date'};
 }
 const ordinal=ORDINAL.exec(outside);
 if(ordinal&&dated.length){
  const word=ordinal[1].toLowerCase();
  const index=word==='last'?dated.length-1:/^(?:first|1st)$/.test(word)?0:/^(?:second|2nd)$/.test(word)?1:2;
  return dated[index]?pastOr(dated[index],now):{ambiguous:dated};
 }
 if(scope){
  if(dated.length===1)return pastOr(dated[0],now);
  if(dated.length>1)return {ambiguous:dated};
  if(scope.startDate===scope.endDate){
   // A new day with no slot on it keeps the one exact time already under discussion ("Saturday" after a 7 pm check).
   const times=[...new Set(options.map(slot=>localDateTime(slot.start,slot.timeZone).time))];
   return times.length===1?explicit(scope.startDate,times[0]):{clarify:'time',date:scope.startDate};
  }
  return options.length?{ambiguous:options}:{clarify:'date'};
 }
 if(options.length===1)return pastOr(options[0],now);
 if(options.length>1)return REFERENCE.test(outside)||ordinal?{ambiguous:options}:{ambiguous:options};
 return {clarify:'date'};
}
const pastOr=(slot:BookingSlot,now:number):Selection=>slot.start<now?{past:slot}:{slot};

function choiceQuestion(options:BookingSlot[]){return `Which one: ${options.slice(0,3).map(slotLabel).join(', or ')}?`;}
function withDuration(slot:BookingSlot,durationMinutes:number|null):BookingSlot{return durationMinutes?{...slot,end:slot.start+durationMinutes*60_000,durationMinutes}:slot;}
/** An offered free window longer than the requested duration books that duration from its start, not the whole window. */
export function bookedInterval(slot:BookingSlot):BookingSlot{
 const wanted=(slot.durationMinutes||0)*60_000;
 return wanted&&slot.from==='offered'&&slot.end-slot.start>wanted?{...slot,end:slot.start+wanted}:slot;
}
function buildDraft(offered:BookingSlot,title:string,optional:Optional,assumed:string[],availabilityMessageId:string|null,request:string,colorId?:string|null,privateRequested=requestsPrivateCalendarEvent(request)):BookingDraft{
 const slot=bookedInterval(offered);
 const literal=!!optional.location&&isNoLocationWord(optional.location)&&namesLiteralVenue(optional.location,request),location=optional.location&&(literal||!isNoLocationWord(optional.location))?optional.location:'';
 const payload:CalendarAction={kind:'calendar',calendarId:slot.calendarId,title,start:isoWithOffset(slot.start,slot.timeZone),end:isoWithOffset(slot.end,slot.timeZone),timeZone:slot.timeZone,description:optional.description??'',location,...(literal?{literalLocation:true}:{}),...(isCalendarEventColorId(colorId)?{colorId}:{}),...(privateRequested?{visibility:'private' as const}:{})};
 return {kind:'draft',payload,slot,assumed,availabilityMessageId,request,omitted:optional.omitted};
}
/** One short question for an unresolved selection; the pending state keeps every detail already given. */
function selectionQuestion(selection:Exclude<Selection,{slot:BookingSlot}|null>,base:Omit<PendingBooking,'missing'>,kind:AvailabilityKind,hadOptions:boolean):BookingClarification{
 if('ambiguous' in selection)return {kind:'clarify',question:choiceQuestion(selection.ambiguous),pending:{...base,options:selection.ambiguous,missing:'choice'}};
 if('past' in selection)return {kind:'clarify',question:`${slotLabel(selection.past)} has already passed. What day and time should I check instead?`,pending:{...base,missing:'time'}};
 if(selection.clarify==='time')return {kind:'clarify',question:`What time on ${shortDate(selection.date)}?`,pending:{...base,missing:'time',anchorDate:selection.date}};
 if(selection.clarify==='meridiem')return {kind:'clarify',question:`Did you mean ${selection.token}am or ${selection.token}pm?`,pending:{...base,missing:'time',token:selection.token}};
 if(selection.clarify==='invalidDate')return {kind:'clarify',question:`“${selection.token}” isn’t a real date. Which date should I book?`,pending:{...base,missing:'time',token:selection.token}};
 if(selection.clarify==='invalidClock')return {kind:'clarify',question:`“${selection.token}” isn’t a valid time. What time should I book (for example 7pm or 19:30)?`,pending:{...base,missing:'time',token:selection.token}};
 if(hadOptions&&!base.options.length)return {kind:'clarify',question:'That time’s already passed. What day and time should I check instead?',pending:{...base,missing:'time'}};
 return {kind:'clarify',question:`Which day and time${kind==='general'?'':` for the ${kind}`}?`,pending:{...base,missing:'time'}};
}

/**
 * Parse a booking request, or a short answer to a pending booking question.
 * Returns null when the message is not a clear single-event booking (the
 * ordinary action planner then handles it).
 */
export function parseBookingRequest(message:string,options:BookingParseOptions):BookingPlan|null{
 if(typeof message!=='string'||message.length>400||/[\r\n]/.test(message))return null;
 const text=message.trim();
 if(isNonBookingIntent(text))return null;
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
 const outside=unquoted(text);
 const explicitKind=parseKind(outside);
 const kind=explicitKind??recent?.intent.kind??'general';
 const explicitDuration=parseDuration(outside);
 const inheritedDuration=recent&&(explicitKind===null||explicitKind===recent.intent.kind)?recent.intent.durationMinutes:null;
 const durationMinutes=explicitDuration??inheritedDuration??KIND_DEFAULTS[kind].durationMinutes;
 const assumed:string[]=[];
 const slotOptions=recent?.slots.filter(slot=>slot.end>options.now)||[];
 const stale=recent&&recent.checkedAt!==null&&options.now-recent.checkedAt>STALE_MS;
 const selection=selectSlot(text,slotOptions,kind,durationMinutes,timeZone,options.now);
 const explicitTitle=extractExplicitCalendarTitle(text,localDateTime(options.now,timeZone).date);
 const title=explicitTitle??(kind!=='general'?capitalise(kind):null);
 if(!explicitTitle&&title)assumed.push(`title “${title}”`);
 const optional=parseOptional(text);
 const base:Omit<PendingBooking,'missing'>={pending:true,request:text,slot:null,options:slotOptions,title,location:optional.location,description:optional.description,omitted:optional.omitted,availabilityMessageId:recent?.messageId||null};
 if(!selection)return selectionQuestion({clarify:'date'},base,kind,!!recent?.slots.length);
 if(!('slot' in selection))return selectionQuestion(selection,base,kind,!!recent?.slots.length);
 const slot=withDuration(selection.slot,explicitDuration);
 if(slot.from==='explicit'&&!explicitDuration&&inheritedDuration===null&&slot.durationMinutes===durationMinutes)assumed.push(`${durationMinutes} min`);
 if(stale&&slot.from!=='explicit')return {kind:'clarify',question:`I checked ${slotLabel(bookedInterval(slot))} on ${new Date(recent!.checkedAt!).toISOString().slice(0,10)}. Want me to check again and draft it if it’s still free?`,pending:{...base,slot,missing:'choice',options:[slot]}};
 if(!title)return {kind:'clarify',question:`What should I call it? (${slotLabel(bookedInterval(slot))})`,pending:{...base,slot,missing:'title'}};
 return buildDraft(slot,title,optional,assumed,recent?.messageId||null,text);
}

function completePending(pending:PendingBooking,answer:string,now:number,timeZone:string):BookingPlan|null{
 if(answer.length>200||/\b(?:never\s*mind|cancel|forget\s+it|stop|don'?t)\b/i.test(answer))return null;
 const today=localDateTime(now,timeZone).date;
 const latest=parseOptional(answer);
 const merged=mergeOptional({location:pending.location,description:pending.description,omitted:pending.omitted},latest);
 const kind=pending.options[0]?.kind??pending.slot?.kind??parseKind(unquoted(pending.request))??'general';
 const explicitDuration=parseDuration(unquoted(answer));
 const inherited=pending.slot?.durationMinutes??pending.options[0]?.durationMinutes??(pending.options[0]?minutes(pending.options[0].end-pending.options[0].start):KIND_DEFAULTS[kind].durationMinutes);
 const durationMinutes=explicitDuration??inherited;
 const assumed:string[]=[];
 let slot=pending.slot,title=pending.title;
 if(title&&kind!=='general'&&title===capitalise(kind)&&!extractExplicitCalendarTitle(pending.request,today))assumed.push(`title “${title}”`);
 const base:Omit<PendingBooking,'missing'>={...pending,...merged};
 if(pending.missing==='title'){
  const explicit=extractExplicitCalendarTitle(answer,today)??(/^(?:call|name|title)\s+it\s+(.+)$/i.exec(answer)?.[1]?.trim()||null);
  const plain=!explicit&&!latest.omitted.length&&!latest.location&&!latest.description&&answer.length<=100&&!/[?]/.test(answer)&&!YES.test(answer)&&!/^(?:no|nope|thanks|thank you)\b/i.test(answer)?answer.replace(/[.!]+$/,''):null;
  title=explicit??plain??title;
  if(!title)return null;
 }else if(pending.missing==='choice'&&YES.test(answer)&&pending.options.length===1){
  slot=pending.options[0];
 }else if(pending.anchorDate&&!pending.token&&!parseScope(unquoted(answer),today)&&!ORDINAL.test(answer)&&!REFERENCE.test(answer)&&typeof parseClock(answer,kind==='dinner'||/\b(?:evening|tonight|night)\b/i.test(answer))==='string'){
  // The original request fixed the day; a later time-only answer keeps that absolute date even if "sunday" would now mean another week.
  const evening=kind==='dinner'||/\b(?:evening|tonight|night)\b/i.test(answer);
  const clock=parseClock(answer,evening) as string;
  const start=zonedTimeToUtc(pending.anchorDate,clock,timeZone);
  // "9am to 7:30pm": a stated range sets the end directly.
  const halves=unquoted(answer).split(/\s*(?:-|–|—|\bto\b|\buntil\b|\btill\b)\s*/i);
  const endClock=halves.length===2?parseClock(halves[1],evening):null;
  const rangeEnd=typeof endClock==='string'?zonedTimeToUtc(pending.anchorDate,endClock,timeZone):null;
  const anchored:BookingSlot=rangeEnd!==null&&rangeEnd>start?{start,end:rangeEnd,timeZone,calendarId:pending.options[0]?.calendarId||pending.slot?.calendarId||'primary',kind,from:'explicit',durationMinutes:minutes(rangeEnd-start)}:{start,end:start+durationMinutes*60_000,timeZone,calendarId:pending.options[0]?.calendarId||pending.slot?.calendarId||'primary',kind,from:'explicit',durationMinutes};
  if(start<now)return {kind:'clarify',question:`${slotLabel(anchored)} has already passed. What day and time should I check instead?`,pending:{...base,missing:'time'}};
  slot=anchored;
  if(rangeEnd===null&&!explicitDuration&&!pending.options.length&&!pending.slot)assumed.push(`${durationMinutes} min`);
  if(!title&&kind!=='general'){title=capitalise(kind);assumed.push(`title “${title}”`);}
 }else{
  const meridiem=pending.token&&MERIDIEM_ANSWER.exec(answer.trim());
  // Only an actual pick continues: an ordinal, a day or date, a time, a reference, or the asked am/pm.
  if(!meridiem&&!ORDINAL.test(answer)&&!parseScope(unquoted(answer),today)&&!parseClock(answer,true)&&!REFERENCE.test(answer))return null;
  const replacement=meridiem?`${pending.token}${meridiem[1]?'am':'pm'}`:answer;
  const merged=pending.token?replaceToken(pending.request,pending.token,replacement):ORDINAL.test(answer)||REFERENCE.test(answer)?answer:`${pending.request} ${answer}`;
  const selection=selectSlot(merged??answer,pending.options,kind,durationMinutes,timeZone,now);
  if(!selection||!('slot' in selection))return selectionQuestion(selection??{clarify:'date'},{...base,request:merged??pending.request,token:undefined},kind,pending.options.length>0);
  slot=selection.slot;
  if(slot.from==='explicit'&&!explicitDuration&&!pending.options.length&&!pending.slot)assumed.push(`${durationMinutes} min`);
  if(!title&&kind!=='general'){title=capitalise(kind);assumed.push(`title “${title}”`);}
 }
 if(!slot)return selectionQuestion({clarify:'date'},{...base,title},kind,false);
 slot=withDuration(slot,explicitDuration);
 if(!title)return {kind:'clarify',question:`What should I call it? (${slotLabel(bookedInterval(slot))})`,pending:{...base,slot,missing:'title'}};
 return buildDraft(slot,title,merged,assumed,pending.availabilityMessageId,pending.request,pending.colorId,requestsPrivateCalendarEvent(pending.request)||requestsPrivateCalendarEvent(answer));
}

/** Short, friendly draft readback; exact payload is reviewed on the action card. */
export function describeBookingDraft(_draft:BookingDraft,_calendarLabel:string):string{
 return `Draft’s ready. Have a look, then tap Approve & run when you’re good.`;
}
export function describeBookingConflict(_slot:BookingSlot,_alternatives:{start:number;end:number}[]):string{
 const alternatives=_alternatives.slice(0,2).map(item=>slotLabel({..._slot,start:item.start,end:item.end}));
 return alternatives.length?`That time’s taken. ${alternatives.join(' or ')} works instead.`:'That time’s taken, and I couldn’t find another free slot in the times I checked.';
}
export function describeBookingUnavailable(_slot:BookingSlot,_reason:string):string{
 return `I couldn’t recheck that time, so I haven’t made a draft. Try again in a bit?`;
}
