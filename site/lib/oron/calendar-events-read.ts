import {googleToken} from './google';
import {settings} from './store';
import {consumeBoundedBody} from './bounded-response-bytes';
import type {GoogleConnectionGuard} from './conversations';

export type CalendarReadFailure={status:'unavailable';reason:string;calendars:string[]};
export type CalendarReadOptions={fetcher?:typeof fetch;token?:()=>Promise<string>;onConnectionGuard?:(guard:GoogleConnectionGuard)=>void};
type EventRead={
  timeZone:string;
  window:()=>readonly [start:number,end:number];
  fields:()=>string;
  consume:(items:unknown,calendarId:string)=>string|undefined;
  /** Duplicate checks publish the evidence guard before reading any Calendar page. */
  inviteConnectionGuard?:(connection:Record<string,unknown>)=>GoogleConnectionGuard;
};
const MAX_CALENDARS=6,MAX_PAGES=8,MAX_PAGE_BYTES=512_000;
export const INCOMPLETE_CALENDAR_RESPONSE='the calendar response could not be read completely';
export const calendarConnectionIdentity=(value:Record<string,unknown>)=>value.googleConnectionId??value.googleRefreshToken??value.googleAccessToken;

export function calendarEventUrl(value:unknown,id:string):string{
  if(typeof value==='string')try{
    const url=new URL(value);
    if(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&(url.hostname==='calendar.google.com'||url.hostname==='www.google.com'&&url.pathname==='/calendar/event'))return url.href;
  }catch{/* Use the canonical provider fallback. */}
  return 'https://calendar.google.com/calendar/u/0/r/eventedit/'+encodeURIComponent(id);
}

export function calendarReadIds(ids:string[]):string[]{
  return [...new Set(ids.filter(id=>typeof id==='string'&&id.length>0&&id.length<=200&&!/[\r\n\0]/.test(id)))];
}

export async function boundedCalendarJson(response:Response,maxBytes:number):Promise<Record<string,unknown>>{
  if(!response.body)throw new Error('empty calendar response');
  const decoder=new TextDecoder();
  let text='';
  await consumeBoundedBody(response.body,maxBytes,()=>new Error('calendar page exceeded its size limit'),'cancel-on-error',chunk=>{
    text+=decoder.decode(chunk,{stream:true});
  });
  return parseCalendarJson(text+decoder.decode());
}

export function parseCalendarJson(text:string,invalid='calendar returned an invalid result'):Record<string,unknown>{
  const parsed:unknown=JSON.parse(text);
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error(invalid);
  return parsed as Record<string,unknown>;
}

/** Consume complete Events pages for selected calendars using one stable, read-only connection. */
export async function readCalendarEventPages(owner:string,calendars:string[],options:CalendarReadOptions,read:EventRead):Promise<CalendarReadFailure|null>{
  const unavailable=(reason:string):CalendarReadFailure=>({status:'unavailable',reason,calendars});
  if(!calendars.length)return unavailable('no calendar is connected');
  const invite=read.inviteConnectionGuard;
  if(!invite&&calendars.length>MAX_CALENDARS)return unavailable(`more calendars are connected (${calendars.length}) than one check can read`);
  const before=options.token?null:await settings(owner).catch(()=>null);
  if(!options.token&&!before?.googleAccessToken)return unavailable('Google Calendar is not connected');
  let token:string;
  try{token=await (options.token??(()=>googleToken(owner)))();}
  catch(error){return unavailable(error instanceof Error&&/reconnect|expired|revoked/i.test(error.message)?'Google access needs reconnecting':'Google access could not be refreshed');}
  const initial=options.token?null:await settings(owner).catch(()=>null);
  if(before&&(!initial||calendarConnectionIdentity(before)!==calendarConnectionIdentity(initial)))return unavailable('the Google connection changed during the check');
  if(initial&&invite)options.onConnectionGuard?.(invite(initial));
  const [timeMin,timeMax]=read.window();
  const fetcher=options.fetcher??fetch,deadline=AbortSignal.timeout(invite?10_000:20_000);
  const maxPages=invite?3:MAX_PAGES,maxPageBytes=invite?256_000:MAX_PAGE_BYTES;
  for(const calendarId of calendars){
    const primary=calendarId==='primary';
    let pageToken:string|undefined;
    for(let page=0;;page++){
      if(page>=maxPages)return unavailable(invite?'the calendar has more events that day than one check can read':`the ${primary?'primary':'connected'} calendar has more events than one check can read`);
      const url=new URL('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events');
      url.search=new URLSearchParams({timeMin:new Date(timeMin).toISOString(),timeMax:new Date(timeMax).toISOString(),singleEvents:'true',orderBy:'startTime',maxResults:'250',timeZone:read.timeZone,fields:read.fields(),...(pageToken?{pageToken}:{})}).toString();
      let response:Response;
      try{response=await fetcher(url,{headers:{Authorization:'Bearer '+token},redirect:'manual',signal:deadline});}
      catch{return unavailable('Google Calendar did not respond in time');}
      if(response.status===401||response.status===403)return unavailable(invite?'Google denied read access to the calendar':`Google denied read access to the ${primary?'primary':'connected'} calendar`);
      if(!invite&&response.status===404)return unavailable(`a connected calendar (${primary?'primary':'secondary'}) was not found`);
      if(!response.ok)return unavailable('Google Calendar returned an error');
      let result:Record<string,unknown>;
      try{result=await boundedCalendarJson(response,maxPageBytes);}catch{return unavailable(INCOMPLETE_CALENDAR_RESPONSE);}
      const reason=read.consume(result.items,calendarId);
      if(reason!==undefined)return unavailable(reason);
      const next=result.nextPageToken;
      if(next===undefined||next===null||next==='')break;
      if(typeof next!=='string'||next.length>2000)return unavailable('the calendar returned an invalid continuation');
      pageToken=next;
    }
  }
  if(initial){
    const after=await settings(owner).catch(()=>null);
    if(!after||calendarConnectionIdentity(initial)!==calendarConnectionIdentity(after))return unavailable('the Google connection changed during the check');
    if(invite)return null;
    const field=typeof initial.googleRefreshToken==='string'&&initial.googleRefreshToken?'googleRefreshToken':'googleAccessToken';
    const value=initial[field];
    if(typeof value!=='string'||!value)return unavailable('the Google connection is unavailable');
    options.onConnectionGuard?.({field,value});
  }
  return null;
}
