import type {CalendarAction} from './action-types';
import type {BookingDraft} from './calendar-booking';
import {bookingConflictReply,extractExplicitCalendarTitle,isoWithOffset,priorPendingBooking,requestsPrivateCalendarEvent,type BookingTurn} from './calendar-booking';
import {readIntent,shortDate} from './calendar-availability';
import {calendarColorIdFor,isCalendarEventColorId,CALENDAR_EVENT_COLORS,CALENDAR_COLOR_WORDS} from './calendar-colors';
import {calendarEndSuggestionForLocalStart,parseExplicitCalendarDate,requestsSupportedAction} from './action-preparation';
import {isFreshCalendarScheduleRequest,isPausedReadDetour} from './action-continuation';
import {isHighConfidenceCalendarRead} from './calendar-agenda-intent';
import {coordinatedCalendarOmissions,NO_LOCATION_PHRASE,isNoLocationWord,ownerLocation} from './calendar-location';
import {addLocalDays,localDateTime,validTimeZone,zonedTimeToUtc} from './schedule-time';

/**
 * Dialogue state for one unresolved Calendar event in one owner conversation.
 * It is saved on the assistant clarification turn (actionIntent.pendingEvent),
 * merged with only the fields the current human turn supplies, and ends when
 * a draft is created, the owner cancels, the owner clearly starts another
 * event, or the clarification goes stale (PENDING_EVENT_TTL_MS).
 * `sourceMessageIds` are the human turns that supplied its fields; they become
 * the context-message guard of every later clarification and the draft.
 */
export type PendingEventState={v:1;calendarId:string;timeZone:string;title:string|null;date:string|null;startTime:string|null;endTime:string|null;durationMinutes:number|null;location:string|null;description:string|null;colorId:string|null;visibility?:'private';/** The owner said the event has no location; a later venue clears this. */noLocation?:boolean;/** The location is a venue whose name is also a no-location word. */literalLocation?:boolean;/** The owner asked for a Google Meet link on this event. */meet?:boolean;/** The owner explicitly asked for no title, which differs from not having given one yet. */noTitle?:boolean;venueSearchQuery?:string|null;anchorMessageId?:string;sourceMessageIds:string[]};
/** An unanswered event clarification older than this is not resumed by a later short reply. */
export const PENDING_EVENT_TTL_MS=12*3_600_000;
const MAX_SOURCE_MESSAGES=24;
const MERGEABLE=['title','date','startTime','endTime','durationMinutes','location','description','colorId','visibility','venueSearchQuery','meet','noTitle','noLocation','literalLocation'] as const;
export type PendingEventUpdate=Partial<Pick<PendingEventState,typeof MERGEABLE[number]>> & {noDescription?:true};
export type EventField='title'|'date'|'startTime'|'end';
export type ActiveEventChain={state:PendingEventState;request:string;anchorMessageId?:string;refs:string[];turnId?:string};
type Turn={id?:unknown;role?:unknown;content?:unknown;completion?:unknown;actionIntent?:unknown;booking?:unknown;calendarTask?:unknown;createdAt?:unknown;pausedEvent?:unknown};
const turnText=(turn:Turn)=>typeof turn.content==='string'?turn.content:isRecord(turn.content)&&typeof turn.content.summary==='string'?turn.content.summary:'';

const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const DATE=/^\d{4}-\d{2}-\d{2}$/,CLOCK=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const validDate=(value:unknown):value is string=>typeof value==='string'&&DATE.test(value)&&new Date(`${value}T00:00:00.000Z`).toISOString().slice(0,10)===value;
const clock=(value:unknown)=>typeof value==='string'&&CLOCK.test(value)?value:null;
const str=(value:unknown,max:number)=>typeof value==='string'&&value.trim()&&!value.includes('\0')?value.trim().slice(0,max):null;
const duration=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value<=1440?value:null;
const CALENDAR_REQUEST=/\b(?:calendar|event|meeting|appointment|dinner|lunch|breakfast|brunch|coffee|booking)\b/i;

export function readPendingEvent(value:unknown):PendingEventState|null{
 if(!isRecord(value)||value.v!==1||!validTimeZone(value.timeZone)||typeof value.calendarId!=='string'||!value.calendarId||value.calendarId.length>254)return null;
 // A saved no-location word is a location only when it was saved as a literal venue.
 const raw=str(value.location,500),literal=!!raw&&isNoLocationWord(raw)&&value.literalLocation===true,stored={location:raw&&(literal||!isNoLocationWord(raw))?raw:null,literal,noLocation:value.noLocation===true||(!!raw&&isNoLocationWord(raw)&&!literal)};
 return {v:1,calendarId:value.calendarId,timeZone:value.timeZone,title:str(value.title,200),date:validDate(value.date)?value.date:null,startTime:clock(value.startTime),endTime:clock(value.endTime),durationMinutes:duration(value.durationMinutes),location:stored.location,description:str(value.description,8000),colorId:isCalendarEventColorId(value.colorId)?value.colorId:null,...(value.visibility==='private'?{visibility:'private' as const}:{}),...(stored.noLocation?{noLocation:true}:{}),...(stored.literal?{literalLocation:true}:{}),...(value.meet===true?{meet:true}:{}),...(value.noTitle===true&&!str(value.title,200)?{noTitle:true}:{}),...(str(value.venueSearchQuery,200)?{venueSearchQuery:str(value.venueSearchQuery,200)}:{}),...(typeof value.anchorMessageId==='string'?{anchorMessageId:value.anchorMessageId}:{}),sourceMessageIds:Array.isArray(value.sourceMessageIds)?value.sourceMessageIds.filter((id):id is string=>typeof id==='string'&&!!id&&id.length<=200).slice(-MAX_SOURCE_MESSAGES):[]};
}

export function emptyEventState(timeZone:string):PendingEventState{
 return {v:1,calendarId:'primary',timeZone:validTimeZone(timeZone)?timeZone:'Europe/London',title:null,date:null,startTime:null,endTime:null,durationMinutes:null,location:null,description:null,colorId:null,sourceMessageIds:[]};
}

/** A title-only reply may look like a question or contain words that look like dates. */
export function literalEventTitleReply(value:unknown,message:string):string|null{
 const selected=str(value,200);
 const text=message.trim();
 const literal=/^(?:"([^"\n]+)"|“([^”\n]+)”|'([^'\n]+)'|‘([^’\n]+)’)$/u.exec(text)?.slice(1).find(part=>part!==undefined)?.trim()??text;
 if(!selected||!literal||literal.length>200||/[\r\n\0]/.test(literal))return null;
 return literal.toLocaleLowerCase()===selected.toLocaleLowerCase()?literal:null;
}

/** Typed fields the router extracted from the current human turn only. */
export function eventFieldsFromArgs(args:Record<string,unknown>,message=''):PendingEventUpdate{
 const update:PendingEventUpdate={};
 const coordinated=coordinatedCalendarOmissions(message);
 const venueSearchQuery=coordinated.location?null:str(args.venueSearchQuery,200);
 if(venueSearchQuery)update.venueSearchQuery=venueSearchQuery;
 const title=str(args.title,200),named=ownerLocation(args.location,message),location=named.location,description=str(args.description,8000),colorId=calendarColorIdFor(args.colour);
 if(title)update.title=title;
 if(validDate(args.date))update.date=args.date;
 if(clock(args.startTime))update.startTime=clock(args.startTime);
 if(clock(args.endTime))update.endTime=clock(args.endTime);
 if(duration(args.durationMinutes))update.durationMinutes=duration(args.durationMinutes);
 // The router sometimes fills the location with the owner's "none" or "blank". That is no location, not a place.
 if(named.none||coordinated.location&&!named.literal)update.noLocation=true;
 else if(location&&!venueSearchQuery){update.location=location;if(named.literal)update.literalLocation=true;}
 if(coordinated.description)update.noDescription=true;
 else if(description)update.description=description;
 if(colorId)update.colorId=colorId;
 if(args.meet===true)update.meet=true;
 if(args.meet===false)update.meet=false;
 if(args.noTitle===true&&!title)update.noTitle=true;
 return update;
}

const CLOCK_TOKEN='(?:noon|midnight|(?:1[0-2]|0?[1-9])(?:[:.][0-5]\\d)?\\s*[ap]\\.?m\\.?|(?:[01]?\\d|2[0-3]):[0-5]\\d)';
function clockValue(token:string):string|null{
 const value=token.toLowerCase().replace(/(\d)\.(\d{2})/,'$1:$2').replace(/[\s.]+/g,'');
 if(value==='noon')return '12:00';
 if(value==='midnight')return '00:00';
 const meridiem=/^(\d{1,2})(?::(\d{2}))?([ap])m$/.exec(value);
 if(meridiem){let hour=Number(meridiem[1]);const minute=Number(meridiem[2]||0);if(hour<1||hour>12||minute>59)return null;if(meridiem[3]==='a'){if(hour===12)hour=0;}else if(hour!==12)hour+=12;return `${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;}
 const plain=/^(\d{1,2}):(\d{2})$/.exec(value);
 return plain&&Number(plain[1])<24&&Number(plain[2])<60?`${plain[1].padStart(2,'0')}:${plain[2]}`:null;
}
const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

/** Exact fields for amending an already-shown review. The caller binds the draft and the model selects the tool. */
export function calendarDraftTitleEdit(message:string):{title:string;endTime:string|null}|null{
 const value=message.trim();
 if(!value||value.length>260||/[\r\n;]/.test(value))return null;
 const match=new RegExp(`^(?:(?:please|(?:can|could|would) you)\\s+)?(?:(?:end(?:s|ing)?\\s+(?:at\\s+)?)?(${CLOCK_TOKEN})\\s*,\\s*)?(?:call\\s+it|name\\s+it|rename\\s+it\\s+to|(?:change|set)\\s+the\\s+title\\s+to)\\s+(.+)$`,'i').exec(value);
 if(!match)return null;
 const remainder=match[2].replace(/[.?!]+$/,'').trim();
 const title=extractExplicitCalendarTitle(`call it ${remainder}`);
 // A compound or malformed clause must never become an implicit draft edit.
 if(!title||![title,`"${title}"`,`“${title}”`,`'${title}'`,`‘${title}’`].includes(remainder)||/\b(?:and\s+(?:then\s+)?(?:add|change|create|send|invite|book|approve|schedule|set)|instead\s+of)\b/i.test(title))return null;
 return {title,endTime:clockValue(match[1]??'')};
}

/** A copied opening/deadline window is an exact event interval. Parse each line independently. */
export function calendarWindowDraft(message:string,timeZone:string,now:number):BookingDraft|null{
 if(message.length>12_000)return null;
 const [heading,opening,deadline,...rest]=message.trim().split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
 if(!heading||!opening||!deadline)return null;
 const target=/^(?:please\s+)?(?:set|add|create|schedule)\s+(?:an?\s+)?(?:calendar\s+)?event\s+(?:on|in|to)\s+my\s+calendar\s+for\s+(?:my\s+)?([^:\n]{1,160}):?$/i.exec(heading);
 const from=/^(?:opens?|starts?)\s*:\s*(.+)$/i.exec(opening)?.[1];
 const to=/^(?:due|closes?|ends?)\s*:\s*(.+)$/i.exec(deadline)?.[1];
 if(!target||!from||!to)return null;
 const read=(value:string)=>{
  const normalized=value.replace(/,/g,' ');
  let date:string|null;
  try{date=parseExplicitCalendarDate(normalized,new Date(now).toISOString());}catch{return null;}
  const clocks=[...normalized.matchAll(new RegExp(`\\b${CLOCK_TOKEN}\\b`,'gi'))];
  const time=clockValue(clocks.length===1?clocks[0][0]:'');
  if(!date||!time)return null;
  const instant=zonedTimeToUtc(date,time,timeZone);
  return localDateTime(instant,timeZone).time===time?instant:null;
 };
 const start=read(from),end=read(to);
 if(start===null||end===null||start<now||end<=start)return null;
 const description=/^(?:add (?:this|the following) (?:in|to) the description|description|notes)\s*:\s*([\s\S]*)$/i.exec(rest.join('\n'));
 if(rest.length&&!description)return null;
 const title=target[1].trim(),notes=description?.[1].trim().slice(0,8000)??'';
 if(!title||title.includes('\0')||notes.includes('\0'))return null;
 const slot={start,end,timeZone,calendarId:'primary',kind:'general' as const,from:'explicit' as const};
 const payload:CalendarAction={kind:'calendar',calendarId:slot.calendarId,title,start:isoWithOffset(start,timeZone),end:isoWithOffset(end,timeZone),timeZone,description:notes,location:''};
 return {kind:'draft',payload,slot,assumed:[],availabilityMessageId:null,request:message,omitted:[]};
}

/** Before conflicts stored their requested interval, recover only an unchanged, explicitly copied window. */
export function recoverCalendarWindowConflict(turns:(BookingTurn&{content?:unknown;completion?:unknown})[],timeZone:string,now:number){
 const index=turns.findLastIndex(turn=>turn.role==='assistant'),last=turns[index];
 const pending=priorPendingBooking(turns);
 if(!last?.id||!isRecord(last.completion)||last.completion.status!=='needs_input'||typeof last.createdAt!=='number'||last.createdAt>now+60_000||now-last.createdAt>PENDING_EVENT_TTL_MS||!pending?.title||pending.slot)return null;
 const checked=readIntent(last.availability);
 if(!checked?.checkedAt||checked.fixedStart||checked.scope.startDate!==checked.scope.endDate)return null;
 const zone=checked.timeZone??timeZone,title=pending.title.trim().toLocaleLowerCase();
 for(const turn of turns.slice(Math.max(0,index-16),index).reverse()){
  if(turn.role!=='user')continue;
  if(typeof turn.content!=='string')return null;
  if(bookingConflictReply(turn.content)||turn.content.trim().toLocaleLowerCase()===title)continue;
  const plan=calendarWindowDraft(turn.content,zone,now);
  if(!turn.id||!plan||plan.payload.title.toLocaleLowerCase()!==title||plan.slot.calendarId!==(pending.options[0]?.calendarId??'primary')||
    localDateTime(plan.slot.start,zone).date!==checked.scope.startDate||(plan.slot.end-plan.slot.start)/60_000!==checked.durationMinutes)return null;
  return {plan,turnId:last.id,sourceId:turn.id,booking:{...pending,request:plan.request,conflict:{slot:plan.slot,payload:plan.payload,sourceId:turn.id}}};
 }
 return null;
}

/**
 * Deterministic extraction from one human turn. It recovers an anchored request
 * and its clarification answers without trusting a router label, and is the
 * fallback when the router omits a field. A lone time answers whichever of
 * start/end the state is still missing.
 */
export type EventAmbiguity={field:EventField|'colour';ask:string};
export type TextExtraction={update:PendingEventUpdate;ambiguous:EventAmbiguity[]};
const COLOUR_STOPWORDS=/^(?:the|a|an|any|event|calendar|default|same|different|other|new|this|that|it|its|my|your|of|is|to|as|colou?rs?)$/i;
const DATE_HINT=/\b(?:today|tonight|tomorrow|tmr|(?:mon|tues|wednes|thurs|fri|satur|sun)day|next\s+week|this\s+weekend|\d{1,2}(?:st|nd|rd|th)|\d{4}-\d{2}-\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2})\b/i;
// Scan whole quoted spans so a Notes label inside a quoted title stays literal.
// A closing single quote cannot be an apostrophe within a word.
function calendarCorrection(input:string){
 const quoted=/“[^”\n]*”|"[^"\n]*"|‘(?:[^’\n]|’(?=[\p{L}\d]))*’(?![\p{L}\d])|(?<![\p{L}\d])'(?:[^'\n]|'(?=[\p{L}\d]))*'(?![\p{L}\d])/gu;
 // Only the gap after the previous quoted span can contain the next label.
 let cursor=0;
 for(const span of input.matchAll(quoted)){
  const label=/\b(?:description|notes?)\s*(?:is|:|=|says?|should\s+say)\s*$/i.exec(input.slice(cursor,span.index));
  if(label)return {text:input.slice(0,cursor+label.index)+' '+input.slice(span.index+span[0].length),note:str(span[0].slice(1,-1),8000)};
  cursor=span.index+span[0].length;
 }
 return {text:input,note:null};
}
/**
 * Explicit fields from one human turn plus required fields it mentions but
 * that cannot be read safely (a clock without am/pm, an unreadable day, two
 * competing times). Unclear fields are never merged; Oron asks about each alone.
 */
export function extractEventText(input:string,state:Pick<PendingEventState,'startTime'|'endTime'|'durationMinutes'>,now:number):TextExtraction{
 const correction=calendarCorrection(input),{text}=correction;
 const update=readEventFields(correction,state,now),ambiguous:EventAmbiguity[]=[];
 const outside=text.replace(/[’‘]/g,"'").replace(/[“"][^”"\n]*[”"]|(?<![\p{L}\d])'[^'\n]*'(?![\p{L}\d])/gu,' ');
 // A bare hour ("at 7", "7 o'clock", or just "7") has no am/pm; a model guess
 // is never accepted for it. Addresses ("at 7 Oxford Street") are not hours:
 // "at N" counts only when followed by a clause boundary or time/day word.
 const bareHour='(1[0-2]|0?[1-9])(?![:.\\d])(?!\\s*[ap]\\.?m)(?:\\s*o\'?clock)?(?!\\s*[ap]\\.?m)';
 const startHour=new RegExp(`\\b(?:start(?:s|ing)?|begin(?:s|ning)?|from|kick(?:s)?\\s+off)\\s*(?:at|around)?\\s*${bareHour}`,'i').exec(outside);
 const endHour=new RegExp(`\\b(?:end(?:s|ing)?|finish(?:es|ing)?|until|till|til)\\s*(?:at|by|around)?\\s*${bareHour}`,'i').exec(outside);
 const atPattern=`\\b(?:at|around)\\s+${bareHour}(?=\\s*(?:$|[,.;!?]|-|(?:and|to|until|till|on|tonight|tomorrow|today|then|please|pls|ish|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\\b))`;
 // Only suppress the generic hour inside a qualified start or end clause.
 const unqualifiedHour=Array.from(outside.matchAll(new RegExp(atPattern,'gi'))).find(({index})=>
  ![startHour,endHour].some(named=>named&&index>=named.index&&index<named.index+named[0].length))
  ??new RegExp('^\\s*'+bareHour+'\\s*(?:please|pls|ish)?\\s*[.!]?\\s*$','i').exec(outside);
 const atField:EventField=state.startTime&&!state.endTime&&!state.durationMinutes?'end':'startTime';
 const start=startHour??(atField==='startTime'?unqualifiedHour:null),end=endHour??(atField==='end'?unqualifiedHour:null);
 if(!update.startTime&&start){const h=Number(start[1]);ambiguous.push({field:'startTime',ask:`Does it start at ${h}am or ${h}pm?`});}
 if(!update.endTime&&!update.durationMinutes&&end){const h=Number(end[1]);ambiguous.push({field:'end',ask:`Should it end at ${h}am or ${h}pm?`});}
 if(!update.date&&DATE_HINT.test(outside))ambiguous.push({field:'date',ask:'I couldn’t pin down the day. Which date should it be?'});
 const times=[...new Set([...outside.matchAll(new RegExp(CLOCK_TOKEN,'gi'))].map(match=>clockValue(match[0])).filter((v):v is string=>!!v))];
 if(times.length>1&&!update.startTime!==!update.endTime&&/\bor\b/i.test(outside)){
  const field:EventField=update.endTime?'end':'startTime';
  delete update.startTime;delete update.endTime;
  ambiguous.push({field,ask:`Which time should it ${field==='end'?'end':'start'}, ${times.slice(0,3).map(timeLabel).join(' or ')}?`});
 }
 // An explicitly named colour Google Calendar doesn't offer is asked about,
 // never silently dropped or replaced by a model guess.
 if(!update.colorId){
  const named=/\bcolou?r(?:ed)?\s*(?:is|:|to|of|as|should\s+be)?\s*([a-z]+(?:[\s-][a-z]+)?)/i.exec(outside)?.[1]??/\b([a-z]+(?:[\s-][a-z]+)?)\s+colou?r(?:ed)?\b/i.exec(outside)?.[1];
  const words=named?.trim().split(/[\s-]+/).filter(word=>!COLOUR_STOPWORDS.test(word));
  const asked=words?.join(' ');
  if(asked&&!calendarColorIdFor(asked)&&!words!.some(word=>calendarColorIdFor(word)))ambiguous.push({field:'colour',ask:`Google Calendar doesn’t have “${asked}”. Which colour should I use: blue, light blue, lavender, green, sage, purple, pink, red, orange, yellow or grey?`});
 }
 return {update,ambiguous};
}

export function eventFieldsFromText(text:string,state:Pick<PendingEventState,'startTime'|'endTime'|'durationMinutes'>,now:number):PendingEventUpdate{
 return readEventFields(calendarCorrection(text),state,now);
}

function readEventFields({text,note}:ReturnType<typeof calendarCorrection>,state:Pick<PendingEventState,'startTime'|'endTime'|'durationMinutes'>,now:number):PendingEventUpdate{
 const update:PendingEventUpdate=note?{description:note}:{};
 // "Sunday, 25 October" (as Oron itself phrases dates) is one date, not two.
 const value=text.replace(/[’‘]/g,"'").replace(/\b((?:mon|tues|wednes|thurs|fri|satur|sun)day),\s+(?=\d)/gi,'$1 ').trim();
 if(!value)return update;
 if(requestsPrivateCalendarEvent(text))update.visibility='private';
 const outside=value.replace(/[“"][^”"\n]*[”"]|(?<![\p{L}\d])'[^'\n]*'(?![\p{L}\d])/gu,' ');
 const date=parseExplicitCalendarDate(outside,new Date(now).toISOString());
 if(date)update.date=date;
 const range=new RegExp(`\\b(?:from\\s+)?(${CLOCK_TOKEN})\\s*(?:-|–|to|until|till)\\s*(${CLOCK_TOKEN})`,'i').exec(outside);
 const start=new RegExp(`\\b(?:start(?:s|ing)?|begin(?:s|ning)?|kick(?:s)?\\s+off)\\s*(?:at|from|:)?\\s*(${CLOCK_TOKEN})|\\bfrom\\s+(${CLOCK_TOKEN})`,'i').exec(outside);
 const end=new RegExp(`\\b(?:end(?:s|ing)?|finish(?:es|ing)?|until|till|til)\\s*(?:at|by|:)?\\s*(${CLOCK_TOKEN})`,'i').exec(outside);
 const startTime=clockValue(range?.[1]??start?.[1]??start?.[2]??''),endTime=clockValue(range?.[2]??end?.[1]??'');
 if(startTime)update.startTime=startTime;
 if(endTime)update.endTime=endTime;
 if(!startTime&&!endTime){
  const bare=new RegExp(`(?:^|\\s|at\\s)(${CLOCK_TOKEN})\\b`,'i').exec(outside);
  const time=clockValue(bare?.[1]??'');
  if(time){if(state.startTime&&!state.endTime&&!state.durationMinutes)update.endTime=time;else update.startTime=time;}
 }
 const minutes=/\bfor\s+(\d{1,3}(?:\.5)?)\s*(hours?|hrs?|h|minutes?|mins?)\b/i.exec(outside);
 if(minutes){const amount=Number(minutes[1])*(/^h/i.test(minutes[2])?60:1);if(Number.isInteger(amount)&&amount>0&&amount<=1440)update.durationMinutes=amount;}
 for(const word of CALENDAR_COLOR_WORDS){
  const name=escape(word);
  if(new RegExp(`\\b(?:colou?r(?:ed)?\\s*(?:is|:|to|of|as)?\\s*${name}|${name}\\s+colou?r|make\\s+(?:it|the\\s+(?:calendar\\s+)?event)\\s+${name}|in\\s+${name})\\b`,'i').test(outside)){const id=calendarColorIdFor(word);if(id){update.colorId=id;break;}}
 }
 const location=/\b(?:location|venue|place|address)\s*(?:is|:|=|for|at|to|of)?\s+(?:the\s+)?([^,;\n]{1,120}?)(?=\s*(?:[,;.\n]|$|\s+and\s+(?:make|description|it|the)\b))/i.exec(outside);
 const quotedVenue=new RegExp(`\\b(?:location|venue|place|address)\\s*(?:is|:|=|at|to)?\\s+(?:called\\s+|named\\s+)?(?:the\\s+)?["“‘']([^"”’'\\n]{1,120})["”’']`,'i').exec(text);
 const named=ownerLocation(quotedVenue?.[1]??location?.[1]?.replace(/^(?:called|named)\s+/i,'')??null,text);
 const coordinated=coordinatedCalendarOmissions(text);
 if(!named.literal&&(coordinated.location||NO_LOCATION_PHRASE.test(outside)||named.none))update.noLocation=true;
 else if(named.location&&!/^(?:a|an)$/i.test(named.location)){update.location=named.location;if(named.literal)update.literalLocation=true;}
 const descriptionText=note??str(/\b(?:description|notes?)\s*(?:is|:|=|says?|should\s+say)\s+([^;\n]{1,500})/i.exec(outside)?.[1],8000);
 const title=extractExplicitCalendarTitle(text);
 if(title)update.title=title;
 if(coordinated.description)update.noDescription=true;
 else if(descriptionText)update.description=descriptionText;
 const meet=meetRequestIn(outside);
 if(meet!==null)update.meet=meet;
 if(!update.title&&NO_TITLE.test(outside))update.noTitle=true;
 return update;
}
const NO_TITLE=/\b(?:no|without(?:\s+an?)?|skip(?:\s+the)?|leave(?:\s+the)?|blank|omit(?:\s+the)?|drop(?:\s+the)?)\s+(?:a\s+|any\s+)?(?:title|name)\b|\b(?:title|name)\s*(?:[:=]\s*|\s+is\s+)?(?:none|blank|empty|n\/a)\b|\b(?:leave|keep)\s+(?:it|the\s+(?:title|name))\s+(?:untitled|blank|empty)\b|\buntitled\b/i;
const MEET=/\b(?:google\s+meet|g\s?meet|meet\s+(?:link|call|invite|url)|hangouts?\s+meet|(?:video|online|virtual)\s+(?:call|meeting|conference)\s+link|(?:video|conference|conferencing)\s+link)\b/i;
const NO_MEET=/\b(?:no|without(?:\s+an?)?|skip(?:\s+the)?|remove(?:\s+the)?|drop(?:\s+the)?|don'?t\s+(?:add|include|need|want)(?:\s+an?|\s+the)?|do\s+not\s+(?:add|include|need|want)(?:\s+an?|\s+the)?)\s+(?:google\s+meet|g\s?meet|meet\s+(?:link|call)|meet|video\s+(?:call|link)|conference\s+link)\b/i;
/** true when the owner asks for a Google Meet link, false when they decline one, null when the text says neither. */
export function meetRequestIn(text:string):boolean|null{
 const value=text.replace(/[’‘]/g,"'");
 if(NO_MEET.test(value))return false;
 return MEET.test(value)?true:null;
}

/** Newly supplied values replace older ones; absent values never erase known fields. */
export function mergeEventState(state:PendingEventState,update:PendingEventUpdate):PendingEventState{
 const next={...state};
 // Only event fields are mergeable; identity, calendar, zone and provenance never come from an update.
 for(const key of MERGEABLE){const value=update[key];if(value!==null&&value!==undefined)(next as Record<string,unknown>)[key]=value;}
 // "No location" clears a venue given earlier; a venue given later replaces "no location". Within one update the explicit removal wins.
 if(update.noLocation===true){next.location=null;next.venueSearchQuery=null;next.literalLocation=false;}
 else if(update.location||update.venueSearchQuery){next.noLocation=false;next.literalLocation=update.location?update.literalLocation===true:false;}
 if(update.noDescription)next.description=null;
 if(!next.noLocation)delete next.noLocation;
 if(!next.literalLocation)delete next.literalLocation;
 if(update.title)next.noTitle=false;
 else if(update.noTitle===true)next.title=null;
 if(!next.meet)delete next.meet;
 if(!next.noTitle)delete next.noTitle;
 if(update.endTime)next.durationMinutes=null;
 else if(update.durationMinutes)next.endTime=null;
 return next;
}

function interval(state:PendingEventState):{start:number;end:number}|null{
 if(!state.date||!state.startTime)return null;
 const start=zonedTimeToUtc(state.date,state.startTime,state.timeZone);
 if(state.endTime){
  const sameDay=zonedTimeToUtc(state.date,state.endTime,state.timeZone);
  // "7pm until 1am" ends the next morning; an identical end is still missing.
  return {start,end:state.endTime<state.startTime?zonedTimeToUtc(addLocalDays(state.date,1),state.endTime,state.timeZone):sameDay};
 }
 return state.durationMinutes?{start,end:start+state.durationMinutes*60_000}:null;
}

export function missingEventFields(state:PendingEventState,now:number):{missing:EventField[];note?:string}{
 const missing:EventField[]=[];
 if(!state.title&&!state.noTitle)missing.push('title');
 if(!state.date)missing.push('date');
 if(!state.startTime)missing.push('startTime');
 if(!state.endTime&&!state.durationMinutes)missing.push('end');
 if(missing.length)return {missing};
 const range=interval(state)!;
 if(range.end<=range.start)return {missing:['end'],note:'That end time is the same as the start.'};
 if(range.start<now)return {missing:['date'],note:'That time’s already passed.'};
 return {missing:[]};
}

function timeLabel(value:string){const [h,m]=value.split(':').map(Number);return `${h%12===0?12:h%12}${m?`:${String(m).padStart(2,'0')}`:''}${h>=12?'pm':'am'}`;}

/** One natural question for only the genuinely missing fields, with a short recap. */
export function eventStateQuestion(state:PendingEventState,result:{missing:readonly string[];note?:string},ambiguity?:EventAmbiguity){
 // An unclear field is asked about alone and left out of the recap.
 if(ambiguity)state={...state,...(ambiguity.field==='date'?{date:null}:ambiguity.field==='startTime'?{startTime:null}:ambiguity.field==='colour'?{colorId:null}:{endTime:null})};
 const recap=[state.title?`“${state.title}”`:state.noTitle?'no title':'',state.date?`on ${shortDate(state.date)}`:'',state.startTime?`from ${timeLabel(state.startTime)}${state.endTime?` to ${timeLabel(state.endTime)}`:''}`:'',state.location?`at ${state.location}`:'',state.colorId&&isCalendarEventColorId(state.colorId)?`in ${CALENDAR_EVENT_COLORS[state.colorId].plain}`:'',state.meet?'with a Google Meet link':''].filter(Boolean).join(' ');
 const has=(field:EventField)=>result.missing.includes(field as string);
 let ask:string;
 if(ambiguity)ask=ambiguity.ask;
 else if(result.missing.length===1&&has('end')&&state.date&&state.startTime)ask=calendarEndSuggestionForLocalStart(state.date,state.startTime,state.timeZone);
 else if(result.missing.length===1)ask=has('title')?'What should I call it?':has('date')?'Which day should it be?':has('startTime')?'What time does it start?':'What time should it end?';
 else{
  const parts=[has('title')?'what’s it called':'',has('date')?'which day':'',has('startTime')&&has('end')?'what time does it start and end':has('startTime')?'what time does it start':has('end')?'what time should it end':''].filter(Boolean);
  ask=`${parts.slice(0,-1).join(', ')}${parts.length>1?', and ':''}${parts[parts.length-1]}?`.replace(/^./,c=>c.toUpperCase());
 }
 return `${result.note?`${result.note} `:''}${recap?`Got it, ${recap}. `:''}${ask}`.slice(0,500);
}

/** A complete state becomes the existing booking draft, so the fresh busy re-check, normalization and approval gate still apply. */
export function eventStateDraft(state:PendingEventState,request:string):BookingDraft|null{
 const range=interval(state);
 if(!range||(!state.title&&!state.noTitle))return null;
 const literal=!!state.location&&state.literalLocation===true&&isNoLocationWord(state.location);
 const slot={start:range.start,end:range.end,timeZone:state.timeZone,calendarId:state.calendarId,kind:'general' as const,from:'explicit' as const,durationMinutes:Math.round((range.end-range.start)/60_000)};
 const payload:CalendarAction={kind:'calendar',calendarId:state.calendarId,title:state.title??'',start:isoWithOffset(range.start,state.timeZone),end:isoWithOffset(range.end,state.timeZone),timeZone:state.timeZone,description:state.description??'',location:literal||!isNoLocationWord(state.location)?state.location??'':'',...(literal?{literalLocation:true}:{}),...(state.colorId&&isCalendarEventColorId(state.colorId)?{colorId:state.colorId}:{}),...(state.meet?{meet:true}:{}),...(state.visibility==='private'?{visibility:state.visibility}:{})};
 return {kind:'draft',payload,slot,assumed:[],availabilityMessageId:null,request:request.slice(0,12000),omitted:[]};
}

/**
 * Only explicit wording starts a different event; a router label alone never
 * does. The existing fresh-task boundary (a complete new schedule command) is
 * kept, except when the message refers back to the event being set up.
 */
export function isSeparateEventRequest(message:string){
 // Negated mentions ("not a new event", "don't make another one") confirm the same event.
 const value=message.trim().replace(/[’‘]/g,"'").replace(/\b(?:not|no|never|isn't|is\s+not|it's\s+not|don't|do\s+not|doesn't|without|rather\s+than|instead\s+of)\s+(?:(?:make|create|add|book|schedule|set\s+up|start|want|need|a|an|the|any)\s+){0,3}(?:new|another|separate|second|different)\s+(?:calendar\s+)?(?:event|meeting|appointment|booking|draft|one)\b/gi,' ').replace(/^\s*(?:don't|do\s+not|never)\s+(?:schedule|book|create|add|make|set\s+up|put)\b.*$/i,' ');
 return /\b(?:new|another|separate|second|different)\s+(?:calendar\s+)?(?:event|meeting|appointment|booking|draft|one)\b/i.test(value)
  ||/^(?:(?:ok(?:ay)?|also|and|now)[,\s]+)?(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:schedule|book|create|add|make|set\s+up|put)\s+(?:me\s+)?(?:a|an)\s+(?:[\p{L}'’-]+\s+){0,2}(?:event|meeting|appointment|dinner|lunch|breakfast|brunch|coffee|call)\b/iu.test(value)
  ||isFreshCalendarScheduleRequest(value)&&!/\b(?:it|this|that|the\s+(?:calendar\s+)?event|same\s+event)\b/i.test(value.replace(/[“"][^”"\n]*[”"]/g,' '));
}
/** A question routed to a read tool is a detour, not an answer to the pending event. */
export function isQuestionDetour(message:string){
 const value=message.trim();
 return /\?\s*$/.test(value)||/^(?:what|when|where|who|why|how|which|is|are|do|does|did|can you (?:tell|check|find|show|look))\b/i.test(value)||isHighConfidenceCalendarRead(value);
}

const STANDALONE_LEAD='(?:(?:ok(?:ay)?|so|and|also|now|hey|hi|btw|please|pls|quick\\s+question|(?:can|could|would|will)\\s+you|i\\s+(?:want|need)\\s+you\\s+to)[,:\\s]+)*';
const WH_QUESTION=new RegExp(`^${STANDALONE_LEAD}(?:what|what's|whats|who|who's|whose|why|how|which|where|when)\\b`,'i');
const AUX_QUESTION=/^(?:is|are|was|were|do|does|did|can|could|would|will|should|has|have)\b[\s\S]*\?$/i;
const ANSWER_COMMAND=new RegExp(`^${STANDALONE_LEAD}(?:reply|respond|answer|tell\\s+me|explain|summari[sz]e|translate|calculate|compute|solve|define|compare|convert|count|spell|describe|recommend|suggest|list|write|give\\s+me|show\\s+me|help\\s+me|search|look\\s+up|google|research)\\b`,'i');
// The message points back at the pending event itself, not merely at a word such as "time" or "calendar".
const EVENT_REFERENCE=/\b(?:make|call|name|title|set|put|move|keep|book|schedule|add|change)\s+(?:it|that|this)\b|\b(?:the|this|that)\s+(?:event|meeting|appointment|booking|draft|invite)\b|^(?:(?:ok(?:ay)?|so|and|or)[,\s]+)?(?:what|how)\s+about\b/i;
const NAMING=/\b(?:title[ds]?|called|named|(?:call|name|rename)\s+it)\b/i;
/**
 * A self-contained question or answer instruction that neither supplies a slot
 * value for the pending event nor refers to that event. It is a turn of its
 * own: the pending clarification is paused, never re-asked, and the message is
 * never merged as event data. Slot values are judged by the same extraction
 * the event merge uses, so "What about tomorrow at 3?" continues the event
 * while "What time is it in Tokyo?" does not. Short non-question answers and
 * anything that carries a field always stay continuations.
 */
export function isStandaloneRequest(message:string,state:Pick<PendingEventState,'startTime'|'endTime'|'durationMinutes'>,now:number){
 const value=message.trim().replace(/[’‘]/g,"'");
 if(!value||EVENT_REFERENCE.test(value))return false;
 const text=extractEventText(value,state,now);
 // A bare quotation in a question is its subject ('Who wrote "Dune"?'), a title only when the message names it.
 const slots=Object.keys(text.update).filter(key=>key!=='title'||NAMING.test(value));
 if(slots.length||text.ambiguous.length)return false;
 const sentences=value.split(/(?<=[.!?])\s+|\n+/).map(sentence=>sentence.trim()).filter(Boolean);
 // "what time?" or "which day?" echoes the pending question; a self-contained question says what it is about.
 const wh=(sentence:string)=>WH_QUESTION.test(sentence)&&sentence.split(/\s+/).length>2;
 // A yes/no question about "it", "that", a bare number or a quoted name ("Would 'Team Sync' work?") is about the pending event.
 const auxiliary=(sentence:string)=>AUX_QUESTION.test(sentence)&&!text.update.title&&!/\b(?:it|that|this|there|\d{1,2})\b/i.test(sentence);
 return sentences.some(sentence=>wh(sentence)||auxiliary(sentence)||ANSWER_COMMAND.test(sentence))||/\d\s*(?:[+*×÷=]|\s\/\s)\s*\d/.test(value.replace(/["“][^"”\n]*["”]/g,' '));
}

/**
 * Rebuild typed state for a generic needs_input action (e.g. a
 * prepare_external_action clarification saved with only its request and the
 * assistant question). Each anchored human turn is merged oldest-first, so a
 * later answer replaces an earlier value. Saved typed booking fields fill
 * gaps; assistant prose is never a field source.
 */
function seedState(humanTurns:string[],booking:Record<string,unknown>|null,timeZone:string,now:number):PendingEventState{
 let state=emptyEventState(timeZone);
 const slot=isRecord(booking?.slot)?booking!.slot as Record<string,unknown>:null;
 if(slot&&typeof slot.start==='number'&&typeof slot.end==='number'&&validTimeZone(slot.timeZone)){
  const start=localDateTime(slot.start,slot.timeZone),end=localDateTime(slot.end,slot.timeZone);
  state={...state,timeZone:slot.timeZone,date:start.date,startTime:start.time,endTime:end.time};
 }
 for(const text of humanTurns)state=mergeEventState(state,eventFieldsFromText(text,state,now));
 const omitted=Array.isArray(booking?.omitted)&&booking!.omitted.includes('location'),saved=ownerLocation(booking?.location,humanTurns.join('\n'));
 if(booking)state=mergeEventState(state,{title:str(booking.title,200),location:booking.venueSearchQuery||omitted?null:saved.location,...(omitted||saved.none?{noLocation:true}:saved.literal?{literalLocation:true}:{}),description:str(booking.description,8000),colorId:isCalendarEventColorId(booking.colorId)?booking.colorId:null,venueSearchQuery:str(booking.venueSearchQuery,200)});
 return state;
}

const assistantNeedsInput=(turn:Turn|undefined)=>!!turn&&turn.role==='assistant'&&((isRecord(turn.completion)&&turn.completion.status==='needs_input')||(isRecord(turn.actionIntent)&&turn.actionIntent.status==='needs_input'));
/**
 * Human turns of the unresolved action, newest clarification back to its
 * anchor: a user turn continues the chain only when the assistant turn before
 * it was asking for input; the anchored original request ends the walk.
 */
function anchoredHumanTurns(history:Turn[],index:number,request:string):Turn[]{
 const firstLine=request.split('\n')[0]?.trim()||'';
 const chain:Turn[]=[];
 for(let i=index-1;i>=0&&chain.length<MAX_SOURCE_MESSAGES;i--){
  const turn=history[i];
  if(turn.role!=='user')continue;
  chain.unshift(turn);
  const text=turnText(turn).trim();
  const previousAssistant=history.slice(0,i).reverse().find(item=>item.role==='assistant');
  if(text===firstLine||requestsSupportedAction(text)||!assistantNeedsInput(previousAssistant))break;
 }
 return chain;
}

/**
 * The active Calendar clarification is the latest assistant turn in this
 * conversation when it is waiting for input on a Calendar request. A typed
 * pendingEvent wins; an older generic needs_input Calendar turn is seeded from
 * its saved human request. Flows with their own typed state (restaurant/end-time
 * pending actions, slot choices, calendar-task edits) keep their existing paths.
 * Freshness: a clarification without a timestamp or older than
 * PENDING_EVENT_TTL_MS is not resumed (fail closed).
 */
export function activePendingEvent(turns:Turn[],timeZone:string,now:number,exactTitleCorrection=false):ActiveEventChain|null{
 // A paused read detour (its question and read answer) is not part of the task.
 const roles=turns.filter(turn=>turn.role==='user'||turn.role==='assistant');
 const history=roles.filter((turn,i)=>!isPausedReadDetour(turn)&&!(turn.role==='user'&&roles[i+1]&&isPausedReadDetour(roles[i+1])));
 let index=-1;
 for(let i=history.length-1;i>=0;i--)if(history[i].role==='assistant'){index=i;break;}
 if(index<0)return null;
 const turn=history[index],intent=isRecord(turn.actionIntent)?turn.actionIntent:null;
 const needsInput=(isRecord(turn.completion)&&turn.completion.status==='needs_input')||intent?.status==='needs_input';
 const typed=readPendingEvent(intent?.pendingEvent);
 if(!needsInput||!intent||typeof intent.request!=='string'||intent.pendingCalendarAction&&!(typed&&exactTitleCorrection)||intent.pendingCalendarUpdateLocation||intent.pendingLocationLookup||isRecord(turn.calendarTask))return null;
 // A link-based event (an Eventbrite or other URL) keeps its verified public-read path; it is never seeded into free-text event state.
 if(!typed&&/https?:\/\//i.test(intent.request))return null;
 if(typeof turn.createdAt!=='number'||!Number.isFinite(turn.createdAt)||now-turn.createdAt>PENDING_EVENT_TTL_MS||turn.createdAt>now+60_000)return null;
 const booking=isRecord(turn.booking)&&turn.booking.pending===true?turn.booking:null;
 if(booking&&Array.isArray(booking.options)&&booking.options.length)return null;
 // A generic action clarification is recovered from its anchored human turns.
 const chain=typed?[]:anchoredHumanTurns(history,index,intent.request);
 const chainTexts=chain.map(item=>turnText(item).trim()).filter(Boolean);
 const humanTexts=chainTexts.length?chainTexts:intent.request.split('\n').map(line=>line.trim()).filter(Boolean);
 const taskText=humanTexts.join('\n');
 if(!typed&&!booking&&(!CALENDAR_REQUEST.test(`${intent.request}\n${taskText}`)||/\b(?:e-?mail|notion|google tasks?)\b/i.test(taskText)))return null;
 const priorUser=history.slice(0,index).reverse().find(item=>item.role==='user');
 const chainAnchor=typeof chain[0]?.id==='string'?chain[0].id:undefined;
 const anchor=typeof intent.anchorMessageId==='string'?intent.anchorMessageId:typed?.anchorMessageId??chainAnchor??(typeof priorUser?.id==='string'?priorUser.id:undefined);
 // Contributing human turns: those already recorded on the typed state, or the
 // whole recovered anchor-plus-clarification chain, plus the turn just answered.
 const sourceMessageIds=[...new Set([...(typed?.sourceMessageIds||[]),...chain.map(item=>item.id),anchor,priorUser?.id].filter((id):id is string=>typeof id==='string'&&!!id))].slice(-MAX_SOURCE_MESSAGES);
 const state={...(typed??seedState(humanTexts,booking,timeZone,now)),...(anchor?{anchorMessageId:anchor}:{}),sourceMessageIds};
 const refs=[...new Set([...sourceMessageIds,...(typeof turn.id==='string'&&turn.id?[turn.id]:[])])];
 return {state,request:typed?intent.request:taskText||intent.request,...(anchor?{anchorMessageId:anchor}:{}),refs,...(typeof turn.id==='string'&&turn.id?{turnId:turn.id}:{})};
}
