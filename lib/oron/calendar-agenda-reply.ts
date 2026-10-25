import {ASSISTANT_REPLY_LIMITS} from './format';
import type {AgendaEvent} from './calendar-agenda';

type AgendaSection={title:string;items:string[]};
export type CalendarAgendaDisplay={summary:string;sections:AgendaSection[]};
type Options={
 events:AgendaEvent[]; date:string; endDate?:string; label:string; timeZone:string; message:string; asksEventTime?:boolean; today:string;
 clockLabel:(instant:number,timeZone:string)=>string; dayLabel:(date:string,today:string)=>string;
};

const clean=(value:string)=>value.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
function bounded(value:string,max:number):string{
 const text=clean(value);if(text.length<=max)return text;
 const Segmenter=(Intl as unknown as {Segmenter?:new(locale?:string,options?:{granularity:'grapheme'})=>{segment:(input:string)=>Iterable<{segment:string}>}}).Segmenter;
 const graphemes=Segmenter?Array.from(new Segmenter(undefined,{granularity:'grapheme'}).segment(text),part=>part.segment):Array.from(text);
 let out='';for(const point of graphemes){if(out.length+point.length>max-1)break;out+=point;}
 return `${out.trimEnd()}…`;
}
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
function eventItem(event:AgendaEvent,options:Options,includeLocation:boolean):string{
 let when=event.allDay?'all day':'';
 if(!event.allDay&&event.start!==null&&event.end!==null){
  const startDay=localDate(event.start,options.timeZone),endDay=localDate(event.end,options.timeZone);
  when=startDay===endDay?clockRange(event.start,event.end,options.clockLabel,options.timeZone):`${options.dayLabel(startDay,options.today)} ${options.clockLabel(event.start,options.timeZone)}–${options.dayLabel(endDay,options.today)} ${options.clockLabel(event.end,options.timeZone)}`;
 }
 const title=bounded(event.title,120);
 const location=includeLocation&&event.location?` · ${bounded(event.location,45)}`:'';
 const item=[when,title].filter(Boolean).join(' · ')+location;
 return bounded(item,ASSISTANT_REPLY_LIMITS.item);
}
const plural=(count:number,word:string)=>`${count} ${word}${count===1?'':'s'}`;

/** Format a complete calendar read into a concise summary and bounded, day-grouped event bullets. */
export function formatCalendarAgendaReply(options:Options):CalendarAgendaDisplay{
 const {events,date,endDate,label}=options;
 const isRange=!!endDate;
 const asksEventTime=options.asksEventTime===true;
 const timed=asksEventTime?events.filter(event=>!event.allDay):[];
 const eventsForReply=timed.length?timed:events;

 if(asksEventTime&&eventsForReply.length===1){
  const event=eventsForReply[0];
  const startOnly=/\b(?:what\s+time\s+does|when\s+does)\b.{0,60}\b(?:start|starts|begin|begins)\b/i.test(options.message);
  const answer=event.start!==null&&event.end!==null
   ?startOnly?`${event.title} starts at ${options.clockLabel(event.start,options.timeZone)}`:`${event.title} · ${clockRange(event.start,event.end,options.clockLabel,options.timeZone)}`
   :`${event.title}${event.allDay?' · all day':''}`;
  return {summary:`ok, ${answer}`,sections:[]};
 }

 const grouped=new Map<string,AgendaEvent[]>();
 for(const event of eventsForReply){const day=eventDay(event,options.timeZone,date);grouped.set(day,[...(grouped.get(day)||[]),event]);}
 const days=[...grouped.keys()].sort();
 const visibleDayCount=days.length>ASSISTANT_REPLY_LIMITS.sections?ASSISTANT_REPLY_LIMITS.sections-1:days.length;
 const sections:AgendaSection[]=days.slice(0,visibleDayCount).map(day=>{
  const dayEvents=grouped.get(day)!;
  const overflow=dayEvents.length>ASSISTANT_REPLY_LIMITS.itemsPerSection;
  const visible=dayEvents.slice(0,overflow?ASSISTANT_REPLY_LIMITS.itemsPerSection-1:ASSISTANT_REPLY_LIMITS.itemsPerSection);
  const items=visible.map(event=>eventItem(event,options,!isRange));
  if(overflow)items.push(`+ ${plural(dayEvents.length-visible.length,'more event')}`);
  return {title:bounded(options.dayLabel(day,options.today),ASSISTANT_REPLY_LIMITS.sectionTitle),items};
 });
 if(days.length>visibleDayCount){
  const hiddenDays=days.slice(visibleDayCount),hiddenEvents=hiddenDays.reduce((count,day)=>count+grouped.get(day)!.length,0);
  sections.push({title:'More days',items:[`${plural(hiddenDays.length,'day')} · ${plural(hiddenEvents,'event')} omitted`]});
 }
 const total=eventsForReply.length;
 return {summary:`ok, ${label}: ${plural(total,'event')}${eventsForReply.length!==events.length?' with times':''}`,sections};
}
