import {googleToken} from './google';
import {settings} from './store';
import {localDateTime,validTimeZone,zonedTimeToUtc} from './schedule-time';
import {parseCalendarDay} from './calendar-agenda-intent';
import {hasOwnerEditAuthority,quotedCalendarTarget} from './owner-authority';
import type {CalendarUpdateAction} from './action-types';
import {NO_LOCATION_PHRASE,ownerLocation} from './calendar-location';
import type {GoogleConnectionGuard} from './conversations';

type Json=Record<string,unknown>;
type Options={fetcher?:typeof fetch;token?:()=>Promise<string>;now?:()=>number;timeZone?:string;onConnectionGuard?:(guard:GoogleConnectionGuard)=>void};
export type CalendarUpdatePreparation={payload:CalendarUpdateAction|null;clarification:string|null};
const object=(value:unknown):Json=>value&&typeof value==='object'&&!Array.isArray(value)?value as Json:{};
const key=(value:string)=>value.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const words=(value:string)=>key(value).split(' ').filter(word=>word.length>1);
function near(left:string,right:string){
 if(left===right)return true;if(Math.abs(left.length-right.length)>1)return false;
 const cells=Array.from({length:right.length+1},(_,i)=>i);
 for(let i=1;i<=left.length;i++){let diagonal=cells[0]++;for(let j=1;j<=right.length;j++){const above=cells[j];cells[j]=Math.min(cells[j]+1,cells[j-1]+1,diagonal+(left[i-1]===right[j-1]?0:1));diagonal=above;}}return cells[right.length]<=1;
}
function requestedEventType(message:string):string|null{
 const match=message.match(/\b(dinner|lunch|coffee|meeting|call)\b/i);return match?.[1]?.toLowerCase()??null;
}
function requestedName(message:string):string|null{
 const match=message.match(/\b(?:dinner|lunch|coffee|meeting|call|plans?)\s+with\s+([\p{L}][\p{L}'-]{1,60})\b/iu)||message.match(/\bwith\s+([\p{L}][\p{L}'-]{1,60})\b/iu);
 return match?.[1]??null;
}
function clock(message:string):string|null{
 const match=message.match(/\b(?:time\s+)?(?:to|at)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
 if(!match)return null;let hour=Number(match[1]);const minute=Number(match[2]||'0');if(hour<1||hour>12||minute>59)return null;hour=(hour%12)+(match[3].toLowerCase()==='pm'?12:0);return `${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;
}
/** A new venue, or '' when the owner asks for the location to be removed. */
function requestedLocation(message:string):{location:string;literal:boolean}|null{
 const match=message.match(/\b(?:location|venue|place)\s+(?:to|as)\s+([^,.!?;]{1,180})/i);
 if(match){const named=ownerLocation(match[1],message);return named.none?{location:'',literal:false}:named.location?{location:named.location,literal:named.literal}:null;}
 return NO_LOCATION_PHRASE.test(message)?{location:'',literal:false}:null;
}
export function isCalendarUpdateRequest(message:string):boolean{
 // A named target avoids taking a bare clarification away from a pending create flow;
 // quoted, reported, advice or negated phrasing never authorizes an edit.
 return hasOwnerEditAuthority(message)&&!quotedCalendarTarget(message)&&!!requestedName(message)&&/\b(?:change|edit|move|reschedule|update)\b/i.test(message)&&/\b(?:dinner|lunch|coffee|meeting|call|calendar|event|location|time)\b/i.test(message)&&!!(clock(message)||requestedLocation(message));
}
function snapshot(event:Json):CalendarUpdateAction['previous']|null{
 const start=object(event.start),end=object(event.end);
 if(typeof start.dateTime!=='string'||typeof end.dateTime!=='string'||typeof event.etag!=='string'||typeof event.updated!=='string'||!Number.isFinite(Date.parse(start.dateTime))||!Number.isFinite(Date.parse(end.dateTime)))return null;
 return {start:new Date(start.dateTime).toISOString(),end:new Date(end.dateTime).toISOString(),location:typeof event.location==='string'?event.location:'',etag:event.etag,updated:event.updated};
}
function hasConflictingEventType(title:string, requestedType:string|null):boolean{
 if(!requestedType)return false;const types=Array.from(title.matchAll(/\b(dinner|lunch|coffee|meeting|call)\b/gi),match=>match[1].toLowerCase());return types.some(type=>type!==requestedType);
}
function eventTimeZone(event:Json,calendarTimeZone:unknown):string|null{
 const zone=object(event.start).timeZone;
 return validTimeZone(zone)?zone:validTimeZone(calendarTimeZone)?calendarTimeZone:null;
}
async function json(response:Response):Promise<Json>{
 if(!response.ok)throw new Error('The calendar could not be checked');const text=await response.text();if(text.length>512_000)throw new Error('The calendar response was too large to check safely');const value:unknown=JSON.parse(text);if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('The calendar returned an invalid result');return value as Json;
}
/** Read-only resolver for one current, non-recurring timed primary-calendar event */
export async function prepareCalendarUpdate(owner:string,message:string,options:Options={}):Promise<CalendarUpdatePreparation>{
 if(!isCalendarUpdateRequest(message))return {payload:null,clarification:null};
 const name=requestedName(message),requestedType=requestedEventType(message),newClock=clock(message),location=requestedLocation(message);
 if(!name)return {payload:null,clarification:'Which calendar event should I change'};
 if(!newClock&&!location)return {payload:null,clarification:'What time or location should I change'};
 const before=options.token?null:await settings(owner),fetcher=options.fetcher??fetch,token=await (options.token??(()=>googleToken(owner)))(),current=options.token?null:await settings(owner);
 const identity=(s:Json|undefined)=>s?.googleConnectionId??s?.googleRefreshToken??s?.googleAccessToken;
 if(before&&current&&identity(before)!==identity(current))throw new Error('The Google connection changed while checking the event');
 const start=options.now?options.now():Date.now(),until=start+90*24*60*60*1000;
 const findCandidates=(items:unknown[])=>items.flatMap(item=>{
  const event=object(item),title=typeof event.summary==='string'?event.summary:'',id=typeof event.id==='string'?event.id:'';
  if(!id||event.status==='cancelled'||!snapshot(event))return [];
  const titleWords=words(title),nameWord=key(name);return titleWords.some(word=>near(word,nameWord))?[event]:[];
 });
 // Do not use q here: its exact spelling match can conceal another local fuzzy match
 const listEvents=async()=>{const items:unknown[]=[];let pageToken:string|undefined,calendarTimeZone:unknown;
  for(let page=0;page<3;page++){
   const list=new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');list.search=new URLSearchParams({timeMin:new Date(start).toISOString(),timeMax:new Date(until).toISOString(),singleEvents:'true',maxResults:'100',...(pageToken?{pageToken}:{}),}).toString();
   const result=await json(await fetcher(list,{headers:{Authorization:'Bearer '+token},redirect:'manual',signal:AbortSignal.timeout(10_000)}));if(Array.isArray(result.items))items.push(...result.items);if(calendarTimeZone===undefined)calendarTimeZone=result.timeZone;
   if(!result.nextPageToken)return {items,calendarTimeZone};if(typeof result.nextPageToken!=='string'||!result.nextPageToken||result.nextPageToken.length>2000)throw new Error('The calendar returned an invalid continuation');pageToken=result.nextPageToken;
  }
  throw new Error('The calendar search was incomplete');
 };
 const listed=await listEvents();
 // An explicitly requested day constrains the target: a same-name event on another day is never chosen.
 const zone=validTimeZone(options.timeZone)?options.timeZone:validTimeZone(before?.timeZone)?before!.timeZone as string:validTimeZone(listed.calendarTimeZone)?listed.calendarTimeZone:'Europe/London';
 const day=parseCalendarDay(message,start,zone);
 if(day&&'mismatch' in day)return {payload:null,clarification:`I can’t match ${day.mismatch} with that date, which day is the event`};
 const requestedDate=day&&'date' in day?day.date:null;
 // Day membership is judged in the request/user zone; the provider zone is payload metadata only.
 const candidates=findCandidates(listed.items).filter(event=>!requestedDate||localDateTime(Date.parse(String(object(event.start).dateTime)),zone).date===requestedDate);
 if(candidates.length!==1)return {payload:null,clarification:candidates.length?'I found a couple events with that name, which date should I change':requestedDate&&day&&'label' in day?`I couldn’t find an event with ${name} on ${day.label}, which date is it`:`I couldn’t find one upcoming event with ${name}, which date is it`};
 const candidate=candidates[0],id=String(candidate.id),get=new URL(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(id)}`),event=await json(await fetcher(get,{headers:{Authorization:'Bearer '+token},redirect:'manual',signal:AbortSignal.timeout(10_000)}));
 const previous=snapshot(event),title=typeof event.summary==='string'?event.summary:'',timeZone=eventTimeZone(event,listed.calendarTimeZone);
 if(!previous||event.id!==id||event.status==='cancelled'||!title)return {payload:null,clarification:'That calendar event changed while I was checking it, try again for a fresh review'};
 if(typeof event.recurringEventId==='string'||Array.isArray(event.recurrence))return {payload:null,clarification:'That is a repeating event, tell me which single occurrence you want to change'};
 if(hasConflictingEventType(title,requestedType))return {payload:null,clarification:`I found a ${requestedEventType(title)} with ${name}, is that the event you mean`};
 if(!timeZone)return {payload:null,clarification:'I couldn’t verify that event’s time zone, please check the event in Calendar and try again'};
 let nextStart=previous.start,nextEnd=previous.end;
 // The owner's replacement clock is interpreted on the event's local day in the request/user zone.
 if(newClock){const date=localDateTime(Date.parse(previous.start),zone).date,next=zonedTimeToUtc(date,newClock,zone),duration=Date.parse(previous.end)-Date.parse(previous.start);nextStart=new Date(next).toISOString();nextEnd=new Date(next+duration).toISOString();}
 const nextLocation=location?location.location:previous.location;
 if(nextStart===previous.start&&nextEnd===previous.end&&nextLocation===previous.location)return {payload:null,clarification:'That event already has those details'};
 if(current&&identity(current)!==identity(await settings(owner)))throw new Error('The Google connection changed while checking the event');
 if(current){const field=typeof current.googleRefreshToken==='string'&&current.googleRefreshToken?'googleRefreshToken':'googleAccessToken',value=current[field];if(typeof value!=='string'||!value)throw new Error('The Google connection is unavailable');options.onConnectionGuard?.({field,value} as GoogleConnectionGuard);}
 return {payload:{kind:'calendar-update',calendarId:'primary',eventId:id,title,timeZone,start:nextStart,end:nextEnd,location:nextLocation,...(location?.literal?{literalLocation:true}:{}),previous},clarification:null};
}
