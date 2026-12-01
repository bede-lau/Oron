import type {CalendarCancellationAction} from './action-types';
import type {GoogleConnectionGuard} from './conversations';
import {readCalendarAgenda} from './calendar-agenda';
import {inspectCalendarCancellation} from './action-providers';
import {parseCalendarDay} from './calendar-agenda-intent';
import {ownerDirectiveText,ADVICE,LEAD_IN,NEGATED} from './owner-authority';
import {localDateTime,validClockTime} from './schedule-time';
import {googleToken} from './google';
import {settings} from './store';

const verb='(?:(?:please|just|kindly)\\s+)*(?:cancel|remove|delete)';
const direct=new RegExp(`^(?:(?:can|could|would|will)\\s+you\\s+|i\\s+(?:want|need|would like)\\s+(?:you\\s+)?to\\s+)?${verb}\\b`,'i');
const quoted=String.raw`(?:"([^"\r\n]{1,200})"|“([^”\r\n]{1,200})”|‘([^’\r\n]{1,200})’|'([^'\r\n]{1,200})')`;
const exact=new RegExp(`^${direct.source.slice(1)}\\s+(?:(?:the|my)\\s+)?(?:(?:existing|saved)\\s+)?(?:google\\s+)?calendar\\s+event\\s+${quoted}\\s+(?:on|for)\\s+(.+)$`,'i');
const exactSuffix=new RegExp(`^${direct.source.slice(1)}\\s+${quoted}\\s+(?:on|for)\\s+(.+?)\\s+(?:on|in|from)\\s+(?:my|the)\\s+(?:google\\s+)?calendar$`,'i');
const when=/^(\d{4}-\d\d-\d\d|today|tomorrow|tmrw?|(?:(?:this|next)\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))(?:\s+at\s+(\d{1,2})(?::(\d\d))?(?:\s*(am|pm))?)?$/i;
const titleKey=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
const ask='Send the exact title and date together. For example, cancel Calendar event “Dinner” on 2026-12-15';

export function isCalendarCancellationRequest(message:string){
 if(/[\r\n]/.test(message))return false;
 const directive=ownerDirectiveText(message);
 return !!directive&&!ADVICE.test(directive)&&!NEGATED.test(directive)&&direct.test(directive.replace(LEAD_IN,''))
   &&/\bcalendar\b/i.test(directive)&&!/\b(?:draft|review|booking request)\b/i.test(directive);
}

type Result={summary:string;payload?:CalendarCancellationAction;guard?:GoogleConnectionGuard;source?:{title:string;url:string}};
export async function prepareCalendarCancellation(owner:string,message:string,timeZone:string,now=Date.now()):Promise<Result>{
 if(!isCalendarCancellationRequest(message))return {summary:ask};
 const raw=message.trim().replace(LEAD_IN,'').replace(/[.!?]$/,'').trim();
 const match=exact.exec(raw)??exactSuffix.exec(raw);
 const title=match?.slice(1,5).find(value=>value!==undefined)?.trim();
 const parts=when.exec(match?.[5]?.trim()||'');
 if(!title||!parts)return {summary:ask};
 const day=parseCalendarDay(parts[1].replace(/^tmrw?$/i,'tomorrow'),now,timeZone);
 if(!day||!('date' in day))return {summary:'What date does the event start? Use YYYY-MM-DD if the day is ambiguous'};
 let clock:string|undefined;
 if(parts[2]){
  let hour=Number(parts[2]);
  if(parts[4]){
   if(hour<1||hour>12)return {summary:'What time does the event start?'};
   hour=hour%12+(parts[4].toLowerCase()==='pm'?12:0);
  }else if(!parts[3])return {summary:'What time does the event start? Use a time like 7 pm or 19:00'};
  clock=String(hour).padStart(2,'0')+':'+(parts[3]||'00');
  if(!validClockTime(clock))return {summary:'What time does the event start?'};
 }
 const unavailable={summary:'I couldn’t verify that event in Google Calendar. Check the connection and try again'};
 try{
  const before=await settings(owner),token=await googleToken(owner),current=await settings(owner);
  const identity=(state:typeof before)=>state.googleConnectionId??state.googleRefreshToken??state.googleAccessToken;
  if(!identity(before)||identity(before)!==identity(current))return unavailable;
  const field=typeof current.googleRefreshToken==='string'&&current.googleRefreshToken?'googleRefreshToken':'googleAccessToken';
  const value=current[field];
  if(typeof value!=='string'||!value)return unavailable;
  const agenda=await readCalendarAgenda(owner,['primary'],day.date,timeZone,{token:async()=>token});
  if(agenda.status!=='complete')return unavailable;
  const candidates=agenda.events.filter(event=>{
   if(titleKey(event.title)!==titleKey(title))return false;
   if(event.allDay)return event.day===day.date&&!clock;
   if(event.start===null)return false;
   const start=localDateTime(event.start,timeZone);
   return start.date===day.date&&(!clock||start.time===clock);
  });
  if(!candidates.length)return {summary:`I couldn’t find “${title}” starting ${day.label} on your primary calendar`};
  if(candidates.length!==1)return {summary:clock?'I found more than one match at that time. Check the events in Google Calendar':'I found more than one match. Include its start time with the title and date'};
  const [event]=candidates;
  const snapshot=await inspectCalendarCancellation(event.id,token);
  if(!snapshot)return {summary:'I can only cancel a one-off event you organize with no guests. Open this one in Google Calendar'};
  const verifiedStart=snapshot.allDay?{date:snapshot.start,time:null}:localDateTime(Date.parse(snapshot.start),timeZone);
  if(titleKey(snapshot.title)!==titleKey(title)||snapshot.allDay!==event.allDay||verifiedStart.date!==day.date
    ||(clock&&verifiedStart.time!==clock)||(!snapshot.allDay&&(Date.parse(snapshot.start)!==event.start||Date.parse(snapshot.end)!==event.end||snapshot.etag!==event.etag)))return {summary:'That event changed while I was checking it. Ask again for a fresh review'};
  const latest=await settings(owner);
  if(identity(latest)!==identity(current)||latest[field]!==value)return unavailable;
  return {summary:'I found it. Review the event below before cancelling',guard:{field,value},payload:{kind:'calendar-cancel',timeZone,...snapshot},source:{title:snapshot.title,url:event.url}};
 }catch{return unavailable;}
}
