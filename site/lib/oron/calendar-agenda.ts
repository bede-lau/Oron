/**
 * Read-only, bounded day-agenda lookup for owner questions such as
 * "what is on my calendar Friday?". The agenda owns its event projection and
 * requests the summaries and exact provider revisions it needs.
 */
import {addLocalDays,validTimeZone,zonedTimeToUtc} from './schedule-time';
import {calendarEventUrl,calendarReadIds,INCOMPLETE_CALENDAR_RESPONSE,readCalendarEventPages,type CalendarReadFailure,type CalendarReadOptions} from './calendar-events-read';

/** etag/updated/recurringEventId identify the exact provider revision and occurrence; they never authorize a write. */
/** `day` is the local start date of an all-day event (timed events carry `start`). */
export type AgendaEvent={id:string;calendarId:string;title:string;start:number|null;end:number|null;allDay:boolean;day?:string;location:string|null;url:string;etag?:string;updated?:string;recurringEventId?:string};
export type AgendaRead={status:'complete';events:AgendaEvent[];calendars:string[]}|CalendarReadFailure;
/** `endDate` (inclusive local day) bounds a multi-day read; it is capped at MAX_RANGE_DAYS. */
export type AgendaReadOptions=CalendarReadOptions&{endDate?:string};

const MAX_RANGE_DAYS=31;
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const validDate=(value:string)=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const instant=Date.parse(value+'T12:00:00Z');
  return Number.isFinite(instant)&&new Date(instant).toISOString().slice(0,10)===value;
};

function readEvent(item:unknown,calendarId:string):AgendaEvent|null{
  if(!record(item)||item.status==='cancelled')return null;
  if(typeof item.id!=='string'||!/^[a-zA-Z0-9_-]{1,1024}$/.test(item.id)||typeof item.summary!=='string'||!item.summary.trim())throw new Error('invalid event');
  const title=item.summary.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
  if(!title)throw new Error('invalid event title');
  const start=record(item.start)?item.start:null,end=record(item.end)?item.end:null;
  if(!start||!end)throw new Error('invalid event');
  if(typeof start.date==='string'&&typeof end.date==='string'){
    if(!validDate(start.date)||!validDate(end.date)||end.date<start.date)throw new Error('invalid date');
    return {id:item.id,calendarId,title,start:null,end:null,allDay:true,day:start.date,location:typeof item.location==='string'&&item.location.trim()?item.location.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim():null,url:calendarEventUrl(item.htmlLink,item.id)};
  }
  const startMs=typeof start.dateTime==='string'?Date.parse(start.dateTime):NaN,endMs=typeof end.dateTime==='string'?Date.parse(end.dateTime):NaN;
  if(!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<startMs)throw new Error('invalid time');
  const revision={...(typeof item.etag==='string'&&item.etag.length<=500?{etag:item.etag}:{}),...(typeof item.updated==='string'&&item.updated.length<=80?{updated:item.updated}:{}),...(typeof item.recurringEventId==='string'&&/^[a-zA-Z0-9_-]{1,1024}$/.test(item.recurringEventId)?{recurringEventId:item.recurringEventId}:{})};
  return {id:item.id,calendarId,title,start:startMs,end:endMs,allDay:false,location:typeof item.location==='string'&&item.location.trim()?item.location.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim():null,url:calendarEventUrl(item.htmlLink,item.id),...revision};
}

/** Read every selected calendar for one local day (or a bounded inclusive range), or return no agenda. */
export async function readCalendarAgenda(owner:string,calendarIds:string[],date:string,timeZone:string,options:AgendaReadOptions={}):Promise<AgendaRead>{
  const calendars=calendarReadIds(calendarIds);
  if(!validDate(date)||!validTimeZone(timeZone))return {status:'unavailable',reason:'the requested calendar date or time zone is invalid',calendars};
  const endDate=options.endDate??date;
  if(!validDate(endDate)||endDate<date)return {status:'unavailable',reason:'the requested calendar range is invalid',calendars};
  if(Math.round((Date.parse(endDate+'T00:00:00Z')-Date.parse(date+'T00:00:00Z'))/86_400_000)+1>MAX_RANGE_DAYS)return {status:'unavailable',reason:`the requested range is longer than ${MAX_RANGE_DAYS} days`,calendars};
  const events:AgendaEvent[]=[];
  const failure=await readCalendarEventPages(owner,calendars,options,{
    timeZone,
    window:()=>[zonedTimeToUtc(date,'00:00',timeZone),zonedTimeToUtc(addLocalDays(endDate,1),'00:00',timeZone)],
    fields:()=> 'nextPageToken,items(id,status,summary,start,end,location,htmlLink,etag,updated,recurringEventId)',
    consume(items,calendarId){
      if(!Array.isArray(items))return INCOMPLETE_CALENDAR_RESPONSE;
      try{
        for(const item of items){
          const event=readEvent(item,calendarId);
          if(event)events.push(event);
        }
      }catch{return INCOMPLETE_CALENDAR_RESPONSE;}
    },
  });
  if(failure)return failure;
  return {status:'complete',events:events.sort((a,b)=>(a.start??-Infinity)-(b.start??-Infinity)||a.title.localeCompare(b.title)),calendars};
}
