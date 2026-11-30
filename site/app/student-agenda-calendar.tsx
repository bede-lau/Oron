"use client";
import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';
import type {CalendarDayBrief} from '@/lib/oron/student-calendar-day-brief';

const endpoint='/api/student-workspace/google-calendar',dayEndpoint='/api/student-workspace/day';
type Connection={phase:'disconnected'|'review'|'pending'|'stale'|'connected';version?:string;account?:string};
type CalendarSource=CalendarDayBrief['googleCalendar'];

export default function StudentAgendaCalendar({day,date,zone,refreshBrief,onBrief,onReset,sourceState}:{day:'today'|'tomorrow';date:string;zone:string;refreshBrief:()=>Promise<void>;onBrief:(value:CalendarDayBrief,generation:number)=>void;onReset:()=>number;sourceState?:CalendarSource['state']}){
 const [link,setLink]=useState<Connection>(),[busy,setBusy]=useState(false),[checking,setChecking]=useState(false),[error,setError]=useState('');
 const current=useRef<AbortController|null>(null);
 const invalidate=useCallback(()=>{current.current?.abort();current.current=null;setLink(undefined);setBusy(false);},[]);
 const checkLink=useCallback(()=>{
  current.current?.abort();
  const controller=new AbortController();current.current=controller;
  return Promise.resolve().then(async()=>{
   if(controller.signal.aborted)return;
   setChecking(true);setError('');
   try{const value=await request<Connection>(endpoint,{signal:controller.signal});if(!controller.signal.aborted)setLink(value);}
   catch{if(!controller.signal.aborted)setError('Could not check your Google Calendar connection.');}
   finally{if(!controller.signal.aborted)setChecking(false);}
  });
 },[]);
 useEffect(()=>{
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed:'+endpoint):null;
  const refresh=()=>{onReset();if(document.visibilityState==='visible'){void refreshBrief();void checkLink();}else{invalidate();}};
  const visibility=()=>{if(document.visibilityState==='visible')refresh();else{current.current?.abort();current.current=null;setBusy(false);onReset();}};
  const restore=(e:PageTransitionEvent)=>{if(e.persisted)refresh();};
  if(channel)channel.onmessage=refresh;
  void checkLink();
  document.addEventListener('visibilitychange',visibility);window.addEventListener('pageshow',restore);
  return ()=>{current.current?.abort();channel?.close();document.removeEventListener('visibilitychange',visibility);window.removeEventListener('pageshow',restore);};
 },[checkLink,refreshBrief,onReset,invalidate]);
 async function include(){
  if(link?.phase!=='connected'||busy||document.visibilityState!=='visible')return;
  current.current?.abort();const controller=new AbortController();current.current=controller;
  setBusy(true);setError('');const generation=onReset();
  try{
   const value=await request<CalendarDayBrief>(dayEndpoint,{method:'POST',body:JSON.stringify({operation:'calendar-brief',day,zone,expectedDate:date}),signal:controller.signal});
   if(controller.signal.aborted)return;
   if(value.date!==date||value.timeZone!==zone||(value.googleCalendar.state==='checked'&&!Number.isFinite(value.googleCalendar.checkedAt)))throw new Error('The selected day changed. Refresh the brief.');
   onBrief(value,generation);
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Google Calendar is unavailable.');}
  finally{if(!controller.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Google Calendar in your brief" className="space-y-2">
  <h3 className="font-medium">Primary Google Calendar</h3>
  {checking&&!link&&<p role="status">Checking your connection…</p>}
  {link?.phase==='connected'?<>
   <p>Google account ending in {link.account}. {busy?'Checking Google Calendar…':'Ready to check for '+date+'.'}</p>
   <Button type="button" variant="outline" disabled={busy||document.visibilityState!=='visible'} onClick={()=>void include()}>{busy?'Checking Google Calendar…':sourceState==='checked'?'Refresh Google events':'Include Google events'}</Button>
  </>:link?<p>{link.phase==='disconnected'?'No Google Calendar connected.':'Calendar connection needs attention.'} <a className="underline" href="#student-google-calendar">Manage Google Calendar</a></p>:null}
  {error&&<><p role="alert">Google events could not be included. {error} Your workspace timeline is still available.</p><Button type="button" variant="outline" onClick={()=>{void refreshBrief();void checkLink();}}>Refresh brief and connection</Button></>}
 </section>;
}
