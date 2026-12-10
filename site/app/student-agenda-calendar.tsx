"use client";
import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';
import type {CalendarDayBrief} from '@/lib/oron/student-calendar-day-brief';

const endpoint='/api/student-workspace/google-calendar',dayEndpoint='/api/student-workspace/day';
type Connection={phase:'disconnected'|'review'|'pending'|'stale'|'connected';version?:string;account?:string;dayBriefPreference?:{enabled:boolean;revision:string|null}};
type CalendarSource=CalendarDayBrief['googleCalendar'];

export default function StudentAgendaCalendar({day,date,zone,refreshBrief,onBrief,onReset,sourceState}:{day:'today'|'tomorrow';date:string;zone:string;refreshBrief:()=>Promise<void>;onBrief:(value:CalendarDayBrief,generation:number)=>void;onReset:()=>number;sourceState?:CalendarSource['state']}){
 const [link,setLink]=useState<Connection>(),[busy,setBusy]=useState(false),[checking,setChecking]=useState(false),[savingPreference,setSavingPreference]=useState(false),[error,setError]=useState('');
 const current=useRef<AbortController|null>(null),statusController=useRef<AbortController|null>(null),channelRef=useRef<BroadcastChannel|null>(null);
 const readSerial=useRef(0),readInFlight=useRef(false),statusSerial=useRef(0),preferenceSerial=useRef(0),automaticKey=useRef('');
 const invalidatePreferenceRequest=useCallback(()=>{preferenceSerial.current++;},[]);
 const cancelRead=useCallback(()=>{readSerial.current++;current.current?.abort();current.current=null;readInFlight.current=false;setBusy(false);},[]);
 const include=useCallback(async(automaticRevision?:string)=>{
  if(readInFlight.current||document.visibilityState!=='visible')return;
  readInFlight.current=true;const serial=++readSerial.current,controller=new AbortController();current.current?.abort();current.current=controller;
  setBusy(true);setError('');const generation=onReset();
  try{
   const value=await request<CalendarDayBrief>(dayEndpoint,{method:'POST',body:JSON.stringify({operation:'calendar-brief',day,zone,expectedDate:date,...(automaticRevision?{automaticRevision}:{})}),signal:controller.signal});
   if(controller.signal.aborted||serial!==readSerial.current)return;
   if(value.date!==date||value.timeZone!==zone||(value.googleCalendar.state==='checked'&&!Number.isFinite(value.googleCalendar.checkedAt)))throw new Error('The selected day changed. Refresh the brief.');
   onBrief(value,generation);
  }catch(reason){if(!controller.signal.aborted&&serial===readSerial.current){onReset();setError(reason instanceof Error?reason.message:'Google Calendar is unavailable.');}}
  finally{if(!controller.signal.aborted&&serial===readSerial.current){readInFlight.current=false;current.current=null;setBusy(false);}}
 },[day,date,zone,onBrief,onReset]);
 const checkLink=useCallback(async(allowAutomatic=true)=>{
  statusController.current?.abort();const controller=new AbortController();statusController.current=controller;
  const serial=++statusSerial.current;setChecking(true);
  try{
   const received=await request<Connection>(endpoint,{signal:controller.signal});
   if(controller.signal.aborted||serial!==statusSerial.current)return;
   const value=received.phase==='connected'?{...received,dayBriefPreference:received.dayBriefPreference??{enabled:false,revision:null}}:received;
   setLink(value);setError('');
   if(value.phase!=='connected'||!value.dayBriefPreference?.enabled||!value.dayBriefPreference.revision){automaticKey.current='';onReset();return;}
   if(allowAutomatic){
    const key=[day,date,zone,value.dayBriefPreference.revision].join('|');
    if(automaticKey.current!==key){automaticKey.current=key;void include(value.dayBriefPreference.revision);}
   }
  }catch(reason){if(!controller.signal.aborted&&serial===statusSerial.current)setError(reason instanceof Error?reason.message:'Could not check your Google Calendar connection.');}
  finally{if(!controller.signal.aborted&&serial===statusSerial.current){statusController.current=null;setChecking(false);}}
 },[day,date,zone,include,onReset]);
 const invalidate=useCallback(()=>{cancelRead();statusController.current?.abort();statusController.current=null;setChecking(false);setLink(undefined);automaticKey.current='';onReset();},[cancelRead,onReset]);
 useEffect(()=>{
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed:'+endpoint):null;channelRef.current=channel;
  const refresh=()=>{cancelRead();automaticKey.current='';onReset();if(document.visibilityState==='visible')void refreshBrief().then(()=>checkLink());else invalidate();};
  const visibility=()=>{if(document.visibilityState==='visible')refresh();else invalidate();};
  const restore=(event:PageTransitionEvent)=>{if(event.persisted)refresh();};
  if(channel)channel.onmessage=refresh;
  let active=true;queueMicrotask(()=>{if(active)void checkLink();});
  document.addEventListener('visibilitychange',visibility);window.addEventListener('pageshow',restore);
  return ()=>{active=false;invalidatePreferenceRequest();cancelRead();statusController.current?.abort();channelRef.current=null;channel?.close();document.removeEventListener('visibilitychange',visibility);window.removeEventListener('pageshow',restore);};
 },[checkLink,refreshBrief,onReset,cancelRead,invalidate,invalidatePreferenceRequest]);
 async function setAutomatic(enabled:boolean){
  if(link?.phase!=='connected'||savingPreference)return;
  const before=link,revision=++preferenceSerial.current;
  setSavingPreference(true);setError('');
  if(!enabled){cancelRead();onReset();automaticKey.current='';}
  setLink({...before,dayBriefPreference:{enabled,revision:before.dayBriefPreference?.revision??null}});
  try{
   const value=await request<Connection>(endpoint,{method:'POST',body:JSON.stringify({operation:'set-day-brief-preference',version:before.version,revision:before.dayBriefPreference?.revision??null,enabled})});
   if(revision!==preferenceSerial.current)return;
   const normalized=value.phase==='connected'?{...value,dayBriefPreference:value.dayBriefPreference??{enabled:false,revision:null}}:value;
   setLink(normalized);channelRef.current?.postMessage('changed');
   if(enabled&&normalized.phase==='connected'&&normalized.dayBriefPreference?.enabled&&normalized.dayBriefPreference.revision){
    const key=[day,date,zone,normalized.dayBriefPreference.revision].join('|');automaticKey.current=key;void include(normalized.dayBriefPreference.revision);
   }
  }catch(reason){
   if(revision===preferenceSerial.current){setError(reason instanceof Error?reason.message:'Could not save the Calendar preference.');void checkLink(false);}
  }finally{if(revision===preferenceSerial.current)setSavingPreference(false);}
 }
 async function includeManually(){
  if(link?.phase==='connected'&&!readInFlight.current)await include();
 }
 return <section aria-label="Google Calendar in your brief" className="space-y-2">
  <h3 className="font-medium">Primary Google Calendar</h3>
  {checking&&!link&&<p role="status">Checking your connection…</p>}
  {link?.phase==='connected'?<>
   <p>Google account ending in {link.account}. {busy?'Checking Google Calendar…':'Ready to check for '+date+'.'}</p>
   <label className="flex items-center gap-2"><input type="checkbox" checked={link.dayBriefPreference?.enabled??false} disabled={savingPreference} onChange={event=>void setAutomatic(event.target.checked)}/> Automatically include Google Calendar in Your day</label>
   <p className="text-sm">Uses your connected Calendar read permission for this selected day. Turn it off to keep checking manually.</p>
   <Button type="button" variant="outline" disabled={busy||document.visibilityState!=='visible'} onClick={()=>void includeManually()}>{busy?'Checking Google Calendar…':sourceState==='checked'?'Refresh Google events':'Include Google events'}</Button>
  </>:link?<p>{link.phase==='disconnected'?'No Google Calendar connected.':'Calendar connection needs attention.'} <a className="underline" href="#student-google-calendar">Manage Google Calendar</a></p>:null}
  {error&&<><p role="alert">Google events could not be included. {error} Your workspace timeline is still available.</p><Button type="button" variant="outline" onClick={()=>{void refreshBrief().then(()=>checkLink());}}>Refresh brief and connection</Button></>}
 </section>;
}
