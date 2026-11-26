"use client";
import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/google-calendar';
type Connection={phase:'disconnected'|'review'|'pending'|'stale'|'connected';version?:string;account?:string};
type CalendarDay={date:string;zone:string;checkedAt:number;events:{title:string;time:string}[];partial:boolean};

export default function StudentAgendaCalendar({day,date,zone,refreshBrief}:{day:'today'|'tomorrow';date:string;zone:string;refreshBrief:()=>Promise<void>}){
 const [link,setLink]=useState<Connection>(),[result,setResult]=useState<CalendarDay>(),[error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const current=useRef<AbortController|null>(null);
 const invalidate=useCallback(()=>{
  current.current?.abort();current.current=null;
  setLink(undefined);setResult(undefined);setBusy(false);setError('');
 },[]);
 const checkLink=useCallback(async()=>{
  invalidate();
  const controller=new AbortController();current.current=controller;
  try{
   const value=await request<Connection>(endpoint,{signal:controller.signal});
   if(!controller.signal.aborted)setLink(value);
  }catch{if(!controller.signal.aborted)setError('Could not check your Google Calendar connection.');}
 },[invalidate]);
 useEffect(()=>{
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed:'+endpoint):null;
  const refresh=()=>{if(document.visibilityState==='visible')void checkLink();else invalidate();};
  const restore=(e:PageTransitionEvent)=>{if(e.persisted)refresh();};
  if(channel)channel.onmessage=refresh;
  refresh();
  document.addEventListener('visibilitychange',refresh);window.addEventListener('pageshow',restore);
  return ()=>{current.current?.abort();channel?.close();document.removeEventListener('visibilitychange',refresh);window.removeEventListener('pageshow',restore);};
 },[checkLink,invalidate]);
 async function include(){
  if(!link?.version||link.phase!=='connected'||busy||document.visibilityState!=='visible')return;
  current.current?.abort();
  const controller=new AbortController();current.current=controller;
  setBusy(true);setResult(undefined);setError('');
  try{
   const value=await request<CalendarDay>(endpoint,{method:'POST',body:JSON.stringify({operation:'read',version:link.version,day,expectedDate:date,zone}),signal:controller.signal});
   if(controller.signal.aborted)return;
   if(value.date!==date||value.zone!==zone||!Number.isFinite(value.checkedAt))throw new Error('The selected day changed. Refresh the brief.');
   setResult(value);
  }catch(e){
   if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Google Calendar is unavailable.');
  }finally{if(!controller.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Google Calendar in your brief" className="space-y-2">
  <h3 className="font-medium">Primary Google Calendar</h3>
  {link?.phase==='connected'?<>
   <p>Google account ending in {link.account}. {result?'':busy?'Checking Google Calendar…':'Ready to check for '+date+'.'}</p>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void include()}>{result?'Refresh calendar events':'Include calendar events'}</Button>
  </>:link?<p>{link.phase==='disconnected'?'No Google Calendar connected.':'Calendar connection needs attention.'} <a className="underline" href="#student-google-calendar">Manage Google Calendar</a></p>:null}
  {error&&<><p role="alert">Google events unavailable. {error} Your workspace agenda is shown above.</p>
   <Button type="button" variant="outline" onClick={()=>{void refreshBrief();void checkLink();}}>Refresh brief and connection</Button></>}
  {result&&<div role="status"><p>Primary Google Calendar · {result.date} · {zone} · Checked <time dateTime={new Date(result.checkedAt).toISOString()}>{new Date(result.checkedAt).toLocaleString(undefined,{timeZone:zone,dateStyle:'medium',timeStyle:'medium'})}</time></p>
   {result.events.length?<ul>{result.events.map((e,i)=><li key={i}>{e.time} · {e.title}</li>)}</ul>:<p>No Google events returned for this day.</p>}
   {result.partial&&<p>Google has more events. This read covers the first 50 entries.</p>}</div>}
 </section>;
}
