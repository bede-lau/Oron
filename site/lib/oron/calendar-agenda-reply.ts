import {ASSISTANT_REPLY_LIMITS, MAX_RENDERED_REPLY_UNITS} from './format';
import type {AgendaEvent} from './calendar-agenda';

type AgendaSection={title:string;items:string[]};
/** `shape` says, for each section and row, which lines follow the title: a time line and a location line. */
export type AgendaRowShape={time?:true;place?:'text'|'address'};
export type CalendarAgendaDisplay={summary:string;sections:AgendaSection[];limited?:true;shape?:AgendaRowShape[][]};
type Options={
 events:AgendaEvent[]; date:string; endDate?:string; label:string; timeZone:string; message:string; asksEventTime?:boolean; today:string;
 clockLabel:(instant:number,timeZone:string)=>string; dayLabel:(date:string,today:string)=>string;
};

const clean=(value:string)=>value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007f]/g,' ').replace(/\s+/gu,' ').trim();
function eventDay(event:AgendaEvent,timeZone:string,date:string):string{
 if(event.start!==null){
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(event.start);
  const get=(type:string)=>parts.find(part=>part.type===type)?.value??'';
  const actual=`${get('year')}-${get('month')}-${get('day')}`;
  return actual<date?date:actual;
 }
 return event.day&&event.day>date?event.day:date;
}
function localDate(instant:number,timeZone:string):string{
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(instant);
 const get=(type:string)=>parts.find(part=>part.type===type)?.value??'';
 return `${get('year')}-${get('month')}-${get('day')}`;
}
function clockRange(start:number,end:number,clockLabel:Options['clockLabel'],timeZone:string):string{
 const first=clockLabel(start,timeZone),last=clockLabel(end,timeZone);
 const meridiem=/\s(am|pm)$/i.exec(first)?.[1],lastMeridiem=/\s(am|pm)$/i.exec(last)?.[1];
 return `${meridiem&&meridiem===lastMeridiem?first.replace(/\s(am|pm)$/i,''):first}–${last}`;
}
/**
 * A location that reads as a street address: no web address or meeting word, and a street word with a number or a
 * postcode. Anything else (a room, a video call, a link) is plain text and never gets a directions link.
 */
export function isStreetAddress(location:string):boolean{
 const text=clean(location);
 if(text.length<8||text.length>200||/:\/\/|www\.|@|\b[a-z0-9-]+\.(?:com|net|org|io|us|co|me|app|ly|gg)\b/i.test(text))return false;
 if(/\b(?:zoom|meet|teams|webex|skype|slack|discord|call|online|virtual|remote|video|dial|tbc|tbd|link)\b/i.test(text))return false;
 const postcode=/\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/i.test(text)||/\b\d{5}(?:-\d{4})?\b/.test(text);
 const street=/\b(?:street|st|road|rd|avenue|ave|lane|ln|square|sq|place|pl|way|drive|dr|court|ct|boulevard|blvd|terrace|row|quay|wharf|crescent|close|gardens|hill|park|parade|walk|highway|hwy)\b\.?/i.test(text);
 return postcode&&/[\p{L}]{3}/u.test(text)||street&&/\d/.test(text);
}
function eventShape(event:AgendaEvent):AgendaRowShape{
 const timed=event.allDay||event.start!==null&&event.end!==null,location=event.location?clean(event.location):'';
 return {...(timed?{time:true as const}:{}),...(location?{place:isStreetAddress(location)?'address' as const:'text' as const}:{})};
}
function eventItem(event:AgendaEvent,options:Options):string{
 let when=event.allDay?'all day':'';
 if(!event.allDay&&event.start!==null&&event.end!==null){
  const startDay=localDate(event.start,options.timeZone),endDay=localDate(event.end,options.timeZone);
  when=startDay===endDay?clockRange(event.start,event.end,options.clockLabel,options.timeZone):`${options.dayLabel(startDay,options.today)} ${options.clockLabel(event.start,options.timeZone)}–${options.dayLabel(endDay,options.today)} ${options.clockLabel(event.end,options.timeZone)}`;
 }
 const title=clean(event.title);
 const location=event.location?clean(event.location):'';
 return [title,when,location].filter(Boolean).join('\n');
}
const limited=(summary='That’s too much for one reply. Which day or week should I show?'):CalendarAgendaDisplay=>({summary,sections:[],limited:true});

function exceedsAggregateLimit(summary:string,sections:AgendaSection[],events:AgendaEvent[]):boolean{
 // Match the reply renderer's estimate, including bullet prefixes and citations.
 let units=summary.length;
 for(const section of sections){
  units+=2+section.title.length;
  for(const item of section.items)units+=1+item.length+2+Math.max(0,item.split('\n').length-1)*2;
  if(units>MAX_RENDERED_REPLY_UNITS)return true;
 }
 const sources=events.slice(0,ASSISTANT_REPLY_LIMITS.sources).filter((event,index,all)=>all.findIndex(candidate=>candidate.url===event.url)===index);
 if(sources.some(event=>event.title.length>ASSISTANT_REPLY_LIMITS.sourceTitle||event.url.length>2_048))return true;
 if(sources.length)units+=2+'Sources'.length+sources.reduce((total,event)=>total+1+event.title.length+event.url.length,0);
 return units>MAX_RENDERED_REPLY_UNITS;
}

/** Format a complete calendar read into a concise summary and complete, day-grouped event bullets. */
export function formatCalendarAgendaReply(options:Options):CalendarAgendaDisplay{
 const {events,date}=options;
 const asksEventTime=options.asksEventTime===true;
 const timed=asksEventTime?events.filter(event=>!event.allDay):[];
 const eventsForReply=timed.length?timed:events;

 if(asksEventTime&&eventsForReply.length===1){
  const event=eventsForReply[0];
  const startOnly=/\b(?:what\s+time\s+does|when\s+does)\b.{0,60}\b(?:start|starts|begin|begins)\b/i.test(options.message);
  const answer=event.start!==null&&event.end!==null
   ?startOnly?`${clean(event.title)} starts at ${options.clockLabel(event.start,options.timeZone)}`:`${clean(event.title)} · ${clockRange(event.start,event.end,options.clockLabel,options.timeZone)}`
   :`${clean(event.title)}${event.allDay?' · all day':''}`;
  return answer.length>ASSISTANT_REPLY_LIMITS.summary||exceedsAggregateLimit(answer,[],eventsForReply)?limited():{summary:answer,sections:[]};
 }

 const grouped=new Map<string,AgendaEvent[]>();
 for(const event of eventsForReply){const day=eventDay(event,options.timeZone,date);grouped.set(day,[...(grouped.get(day)||[]),event]);}
 const days=[...grouped.keys()].sort();
 const sections:AgendaSection[]=[],shape:AgendaRowShape[][]=[];
 const maxItems=ASSISTANT_REPLY_LIMITS.itemsPerSection;
 const maxSections=ASSISTANT_REPLY_LIMITS.sections;
 for(const day of days){
  const dayEvents=grouped.get(day)!;
  const rows=dayEvents.map(event=>eventItem(event,options));
  // Partition large days into additional headed sections without discarding an event.
  const chunks=Math.ceil(rows.length/maxItems);
  for(let chunk=0;chunk<chunks;chunk++){
   const title=chunk===0?options.dayLabel(day,options.today):`${options.dayLabel(day,options.today)} · continued ${chunk+1}`;
   if(title.length>ASSISTANT_REPLY_LIMITS.sectionTitle)return limited();
   const items=rows.slice(chunk*maxItems,(chunk+1)*maxItems);
   if(items.some(item=>!item||item.length>ASSISTANT_REPLY_LIMITS.item))return limited();
   sections.push({title,items});shape.push(dayEvents.slice(chunk*maxItems,(chunk+1)*maxItems).map(eventShape));
   if(sections.length>maxSections)return limited();
  }
 }

 const count=eventsForReply.length;
 const summary=count===0?'No events found.':`I found ${count===1?'one':count} ${count===1?'event':'events'}${eventsForReply.length!==events.length?' with times':''}.`;
 if(summary.length>ASSISTANT_REPLY_LIMITS.summary||exceedsAggregateLimit(summary,sections,eventsForReply))return limited();
 return {summary,sections,shape};
}
