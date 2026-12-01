import type {ActionProviderReceipt,CalendarCancellationAction} from './action-types';

type Json=Record<string,unknown>;
type CalendarRequest=(url:URL,init?:RequestInit,mutation?:boolean)=>Promise<Json>;
type CancellationSnapshot=Pick<CalendarCancellationAction,'eventId'|'title'|'start'|'end'|'allDay'|'etag'>;
const object=(value:unknown):Json=>value&&typeof value==='object'&&!Array.isArray(value)?value as Json:{};
const fields='id,summary,status,etag,start,end,eventType,organizer(self),attendees,attendeesOmitted,recurrence,recurringEventId,originalStartTime';

export const calendarCancellationEventId=(value:unknown):value is string=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,1024}$/.test(value);
// A strong provider ETag only. Neither the wildcard nor a list of tags can enter If-Match.
export const calendarCancellationTag=(value:unknown):value is string=>typeof value==='string'&&/^"[!#-~]{1,490}"$/.test(value);
const validDate=(value:string)=>/^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
export function cancellationInterval(start:unknown,end:unknown,allDay:boolean){
 if(typeof start!=='string'||typeof end!=='string')return null;
 const zoned=/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/;
 if(allDay)return validDate(start)&&validDate(end)&&end>start?{start,end}:null;
 if(!zoned.test(start)||!zoned.test(end)||!Number.isFinite(Date.parse(start))||!Number.isFinite(Date.parse(end))||Date.parse(end)<=Date.parse(start))return null;
 return {start:new Date(start).toISOString(),end:new Date(end).toISOString()};
}

function eventUrl(id:string){
 return new URL(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(id)}`);
}
function readUrl(id:string){
 const url=eventUrl(id);
 url.searchParams.set('fields',fields);
 return url;
}
export async function readCalendarCancellationSnapshot(request:CalendarRequest,id:string):Promise<CancellationSnapshot|null>{
 if(!calendarCancellationEventId(id))return null;
 const result=await request(readUrl(id));
 const {id:eventId,etag,summary}=result;
 if(eventId!==id||!calendarCancellationTag(etag)||typeof summary!=='string'||!summary.trim()||summary.length>200||/[\x00-\x1f\x7f]/.test(summary))return null;
 if(!['confirmed','tentative'].includes(String(result.status))||object(result.organizer).self!==true||result.attendeesOmitted===true
   ||result.attendees!==undefined&&(!Array.isArray(result.attendees)||result.attendees.length!==0)
   ||result.eventType!=='default'||result.recurrence!==undefined||result.recurringEventId!==undefined||result.originalStartTime!==undefined)return null;
 const start=object(result.start),end=object(result.end),allDay=typeof start.date==='string'&&typeof end.date==='string';
 const interval=cancellationInterval(allDay?start.date:start.dateTime,allDay?end.date:end.dateTime,allDay);
 return interval?{eventId,title:summary.trim(),etag,allDay,...interval}:null;
}

export async function verifyCalendarCancellation(request:CalendarRequest,action:CalendarCancellationAction):Promise<ActionProviderReceipt|null>{
 const event=await request(readUrl(action.eventId));
 if(event.id!==action.eventId||event.status!=='cancelled')return null;
 return {provider:'calendar',externalId:action.eventId,url:'https://calendar.google.com/calendar/u/0/r',verified:true,detail:'Google Calendar confirmed the reviewed event was cancelled.'};
}

export async function deleteReviewedCalendarEvent(request:CalendarRequest,action:CalendarCancellationAction){
 const snapshot=await readCalendarCancellationSnapshot(request,action.eventId);
 if(!snapshot||snapshot.etag!==action.etag||snapshot.title!==action.title||snapshot.start!==action.start||snapshot.end!==action.end||snapshot.allDay!==action.allDay)return false;
 const url=eventUrl(action.eventId);
 url.searchParams.set('sendUpdates','none');
 await request(url,{method:'DELETE',headers:{'If-Match':action.etag}},true);
 return true;
}
