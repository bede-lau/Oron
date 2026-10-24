/**
 * Read-only, bounded day-agenda lookup for owner questions such as
 * "what is on my calendar Friday?". This deliberately does not share the
 * availability reader because that reader drops event summaries.
 */
import {addLocalDays,validTimeZone,zonedTimeToUtc} from './schedule-time';
import {googleToken} from './google';
import {settings} from './store';
import type {GoogleConnectionGuard} from './conversations';

/** etag/updated/recurringEventId identify the exact provider revision and occurrence; they never authorize a write. */
/** `day` is the local start date of an all-day event (timed events carry `start`). */
export type AgendaEvent={id:string;calendarId:string;title:string;start:number|null;end:number|null;allDay:boolean;day?:string;location:string|null;url:string;etag?:string;updated?:string;recurringEventId?:string};
export type AgendaRead={status:'complete';events:AgendaEvent[];calendars:string[]}|{status:'unavailable';reason:string;calendars:string[]};
/** `endDate` (inclusive local day) bounds a multi-day read; it is capped at MAX_RANGE_DAYS. */
export type AgendaReadOptions={fetcher?:typeof fetch;token?:()=>Promise<string>;onConnectionGuard?:(guard:GoogleConnectionGuard)=>void;endDate?:string};

const MAX_CALENDARS=6,MAX_PAGES=8,MAX_PAGE_BYTES=512_000,MAX_RANGE_DAYS=31;
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const validDate=(value:string)=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const instant=Date.parse(value+'T12:00:00Z');
  return Number.isFinite(instant)&&new Date(instant).toISOString().slice(0,10)===value;
};
const identity=(value:Record<string,unknown>)=>value.googleConnectionId??value.googleRefreshToken??value.googleAccessToken;

async function boundedJson(response:Response):Promise<Record<string,unknown>>{
  if(!response.body)throw new Error('empty response');
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_PAGE_BYTES)throw new Error('too large');chunks.push(value);}}
  catch(error){await reader.cancel().catch(()=>undefined);throw error;}
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  const parsed:unknown=JSON.parse(new TextDecoder().decode(bytes));
  if(!record(parsed))throw new Error('invalid result');
  return parsed;
}

function eventUrl(value:unknown,id:string):string{
  if(typeof value==='string')try{const url=new URL(value);if(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&(url.hostname==='calendar.google.com'||url.hostname==='www.google.com'&&url.pathname==='/calendar/event'))return url.href;}catch{/* fall through */}
  return 'https://calendar.google.com/calendar/u/0/r/eventedit/'+encodeURIComponent(id);
}

function readEvent(item:unknown,calendarId:string):AgendaEvent|null{
  if(!record(item)||item.status==='cancelled')return null;
  if(typeof item.id!=='string'||!/^[a-zA-Z0-9_-]{1,1024}$/.test(item.id)||typeof item.summary!=='string'||!item.summary.trim())throw new Error('invalid event');
  const title=item.summary.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,300);
  if(!title)throw new Error('invalid event title');
  const start=record(item.start)?item.start:null,end=record(item.end)?item.end:null;
  if(!start||!end)throw new Error('invalid event');
  if(typeof start.date==='string'&&typeof end.date==='string'){
    if(!validDate(start.date)||!validDate(end.date)||end.date<start.date)throw new Error('invalid date');
    return {id:item.id,calendarId,title,start:null,end:null,allDay:true,day:start.date,location:typeof item.location==='string'&&item.location.trim()?item.location.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,300):null,url:eventUrl(item.htmlLink,item.id)};
  }
  const startMs=typeof start.dateTime==='string'?Date.parse(start.dateTime):NaN,endMs=typeof end.dateTime==='string'?Date.parse(end.dateTime):NaN;
  if(!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<startMs)throw new Error('invalid time');
  const revision={...(typeof item.etag==='string'&&item.etag.length<=500?{etag:item.etag}:{}),...(typeof item.updated==='string'&&item.updated.length<=80?{updated:item.updated}:{}),...(typeof item.recurringEventId==='string'&&/^[a-zA-Z0-9_-]{1,1024}$/.test(item.recurringEventId)?{recurringEventId:item.recurringEventId}:{})};
  return {id:item.id,calendarId,title,start:startMs,end:endMs,allDay:false,location:typeof item.location==='string'&&item.location.trim()?item.location.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,300):null,url:eventUrl(item.htmlLink,item.id),...revision};
}

/** Read every selected calendar for one local day (or a bounded inclusive range), or return no agenda. */
export async function readCalendarAgenda(owner:string,calendarIds:string[],date:string,timeZone:string,options:AgendaReadOptions={}):Promise<AgendaRead>{
  const calendars=[...new Set(calendarIds.filter(id=>typeof id==='string'&&id.length>0&&id.length<=200&&!/[\r\n\0]/.test(id)))];
  if(!validDate(date)||!validTimeZone(timeZone))return {status:'unavailable',reason:'the requested calendar date or time zone is invalid',calendars};
  const endDate=options.endDate??date;
  if(!validDate(endDate)||endDate<date)return {status:'unavailable',reason:'the requested calendar range is invalid',calendars};
  if(Math.round((Date.parse(endDate+'T00:00:00Z')-Date.parse(date+'T00:00:00Z'))/86_400_000)+1>MAX_RANGE_DAYS)return {status:'unavailable',reason:`the requested range is longer than ${MAX_RANGE_DAYS} days`,calendars};
  if(!calendars.length)return {status:'unavailable',reason:'no calendar is connected',calendars};
  if(calendars.length>MAX_CALENDARS)return {status:'unavailable',reason:`more calendars are connected (${calendars.length}) than one check can read`,calendars};
  const before=options.token?null:await settings(owner).catch(()=>null);
  if(!options.token&&!before?.googleAccessToken)return {status:'unavailable',reason:'Google Calendar is not connected',calendars};
  let token:string;
  try{token=await (options.token??(()=>googleToken(owner)))();}catch(error){return {status:'unavailable',reason:error instanceof Error&&/reconnect|expired|revoked/i.test(error.message)?'Google access needs reconnecting':'Google access could not be refreshed',calendars};}
  const initial=options.token?null:await settings(owner).catch(()=>null);
  if(before&&(!initial||identity(before)!==identity(initial)))return {status:'unavailable',reason:'the Google connection changed during the check',calendars};
  const timeMin=zonedTimeToUtc(date,'00:00',timeZone),timeMax=zonedTimeToUtc(addLocalDays(endDate,1),'00:00',timeZone);
  const fetcher=options.fetcher??fetch,deadline=AbortSignal.timeout(20_000),events:AgendaEvent[]=[];
  for(const calendarId of calendars){
    let pageToken:string|undefined;
    for(let page=0;;page++){
      if(page>=MAX_PAGES)return {status:'unavailable',reason:`the ${calendarId==='primary'?'primary':'connected'} calendar has more events than one check can read`,calendars};
      const url=new URL('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events');
      url.search=new URLSearchParams({timeMin:new Date(timeMin).toISOString(),timeMax:new Date(timeMax).toISOString(),singleEvents:'true',orderBy:'startTime',maxResults:'250',timeZone,fields:'nextPageToken,items(id,status,summary,start,end,location,htmlLink,etag,updated,recurringEventId)',...(pageToken?{pageToken}:{})}).toString();
      let response:Response;
      try{response=await fetcher(url,{headers:{Authorization:'Bearer '+token},redirect:'manual',signal:deadline});}catch{return {status:'unavailable',reason:'Google Calendar did not respond in time',calendars};}
      if(response.status===401||response.status===403)return {status:'unavailable',reason:`Google denied read access to the ${calendarId==='primary'?'primary':'connected'} calendar`,calendars};
      if(response.status===404)return {status:'unavailable',reason:`a connected calendar (${calendarId==='primary'?'primary':'secondary'}) was not found`,calendars};
      if(!response.ok)return {status:'unavailable',reason:'Google Calendar returned an error',calendars};
      let result:Record<string,unknown>;
      try{result=await boundedJson(response);if(!Array.isArray(result.items))throw new Error('invalid list');for(const item of result.items){const event=readEvent(item,calendarId);if(event)events.push(event);}}catch{return {status:'unavailable',reason:'the calendar response could not be read completely',calendars};}
      if(result.nextPageToken===undefined||result.nextPageToken===null||result.nextPageToken==='')break;
      if(typeof result.nextPageToken!=='string'||result.nextPageToken.length>2000)return {status:'unavailable',reason:'the calendar returned an invalid continuation',calendars};
      pageToken=result.nextPageToken;
    }
  }
  if(initial){
    const after=await settings(owner).catch(()=>null);
    if(!after||identity(initial)!==identity(after))return {status:'unavailable',reason:'the Google connection changed during the check',calendars};
    const field=typeof initial.googleRefreshToken==='string'&&initial.googleRefreshToken?'googleRefreshToken':'googleAccessToken';
    if(typeof initial[field]!=='string'||!initial[field])return {status:'unavailable',reason:'the Google connection is unavailable',calendars};
    options.onConnectionGuard?.({field,value:initial[field]} as GoogleConnectionGuard);
  }
  return {status:'complete',events:events.sort((a,b)=>(a.start??-Infinity)-(b.start??-Infinity)||a.title.localeCompare(b.title)),calendars};
}
