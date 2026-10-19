import {googleToken} from './google';
import {settings} from './store';
import type {ActionPayload} from './action-types';
import type {GoogleConnectionGuard} from './conversations';

type CalendarPayload = Extract<ActionPayload, {kind:'calendar'}>;
export type ExistingCalendarEvent = {id:string;url:string;description:string;eventType:string};
type Options = {fetcher?:typeof fetch;token?:()=>Promise<string>;onConnectionGuard?:(guard:GoogleConnectionGuard)=>void};
const connectionGuards=new WeakMap<ExistingCalendarEvent,GoogleConnectionGuard>();
/** Transient compare-and-swap guard; credentials never enter saved replies. */
export function calendarEventConnectionGuard(event:ExistingCalendarEvent):GoogleConnectionGuard|undefined {return connectionGuards.get(event);}

async function boundedJson(response:Response):Promise<Record<string,unknown>> {
  if (!response.body) throw new Error('The calendar could not be checked. No duplicate was created.');
  const reader=response.body.getReader(), chunks:Uint8Array[]=[];
  let size=0;
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      size+=value.byteLength;
      if (size>256_000) throw new Error('The calendar check exceeded its limit. No duplicate was created.');
      chunks.push(value);
    }
  } catch(error) {await reader.cancel().catch(()=>undefined);throw error;}
  const bytes=new Uint8Array(size);let offset=0;
  for (const chunk of chunks) {bytes.set(chunk,offset);offset+=chunk.byteLength;}
  const value:unknown=JSON.parse(new TextDecoder().decode(bytes));
  if (!value||typeof value!=='object'||Array.isArray(value)) throw new Error('The calendar returned an invalid result.');
  return value as Record<string,unknown>;
}

const titleKey=(title:string)=>title.normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
function eventUrl(value:unknown,id:string):string {
  if (typeof value==='string') {
    try {const url=new URL(value);if (url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&(url.hostname==='calendar.google.com'||url.hostname==='www.google.com'&&url.pathname==='/calendar/event'))return url.href;}catch{/* Use the canonical provider fallback. */}
  }
  return 'https://calendar.google.com/calendar/u/0/r/eventedit/'+encodeURIComponent(id);
}

/** Read only: an exact existing event prevents a second create draft. */
export async function findExistingCalendarEvent(owner:string,payload:CalendarPayload,options:Options={}):Promise<ExistingCalendarEvent|null> {
  const identity=(value:Record<string,unknown>)=>value.googleConnectionId??value.googleRefreshToken??value.googleAccessToken;
  const beforeToken=options.token?null:await settings(owner);
  const fetcher=options.fetcher??fetch, token=await (options.token??(()=>googleToken(owner)))();
  const initial=options.token?null:await settings(owner);
  if (beforeToken&&initial&&identity(beforeToken)!==identity(initial)) throw new Error('The Google connection changed during the calendar check. Try again.');
  const signal=AbortSignal.timeout(10_000), matches=new Map<string,ExistingCalendarEvent>();
  let pageToken:string|undefined;
  for (let page=0;page<3;page++) {
    const url=new URL('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(payload.calendarId)+'/events');
    const allDay=payload.allDay===true;
    url.search=new URLSearchParams({timeMin:allDay?`${payload.start}T00:00:00.000Z`:new Date(Date.parse(payload.start)-1000).toISOString(),timeMax:allDay?`${payload.end}T00:00:00.000Z`:new Date(Date.parse(payload.end)+1000).toISOString(),singleEvents:'true',maxResults:'100',q:payload.title,...(pageToken?{pageToken}:{})}).toString();
    const response=await fetcher(url,{headers:{Authorization:'Bearer '+token},redirect:'manual',signal});
    if (!response.ok) throw new Error('The calendar could not be checked. No duplicate was created.');
    const result=await boundedJson(response);
    if (!Array.isArray(result.items)) throw new Error('The calendar returned an invalid event list.');
    for (const item of result.items) {
      const event=object(item),start=object(event.start),end=object(event.end);
      const sameTime=allDay?start.date===payload.start&&end.date===payload.end:typeof start.dateTime==='string'&&typeof end.dateTime==='string'&&Date.parse(start.dateTime)===Date.parse(payload.start)&&Date.parse(end.dateTime)===Date.parse(payload.end);
      if (event.status==='cancelled'||typeof event.id!=='string'||!/^[a-zA-Z0-9_-]{1,1024}$/.test(event.id)||typeof event.summary!=='string'||titleKey(event.summary)!==titleKey(payload.title)||!sameTime)continue;
      matches.set(event.id,{id:event.id,url:eventUrl(event.htmlLink,event.id),description:typeof event.description==='string'?event.description:'',eventType:typeof event.eventType==='string'?event.eventType:'default'});
    }
    if (!result.nextPageToken) {pageToken=undefined;break;}
    if (typeof result.nextPageToken!=='string'||result.nextPageToken.length>2000) throw new Error('The calendar returned an invalid continuation.');
    pageToken=result.nextPageToken;
  }
  if (pageToken) throw new Error('The calendar check is incomplete. No duplicate was created.');
  if (initial&&identity(initial)!==identity(await settings(owner))) throw new Error('The Google connection changed during the calendar check. Try again.');
  if (matches.size>1) throw new Error('Several matching calendar events already exist. Review them before adding another.');
  const event=matches.values().next().value??null;
  if (initial) {
    const field=typeof initial.googleRefreshToken==='string'&&initial.googleRefreshToken?'googleRefreshToken':'googleAccessToken';
    if (typeof initial[field]!=='string'||!initial[field]) throw new Error('The Google connection is unavailable.');
    const guard={field,value:initial[field]} as GoogleConnectionGuard;
    if (event) connectionGuards.set(event,guard);
    options.onConnectionGuard?.(guard);
  }
  return event;
}
