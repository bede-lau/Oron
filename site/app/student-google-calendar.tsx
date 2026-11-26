"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';
import StudentGoogleEvent from './student-google-event';

type Link={phase:'disconnected'|'pending'|'review'|'connected'|'stale';version?:string;account?:string};
type Day={date:string;zone:string;events:{time:string;title:string}[];partial:boolean};
const url='/api/student-workspace/google-calendar';
const post=<T,>(data:object)=>request<T>(url,{method:'POST',body:JSON.stringify(data)});
export default function StudentGoogleCalendar({canCreate=false}:{canCreate?:boolean}){
 const [link,setLink]=useState<Link>(),[day,setDay]=useState<Day>(),[zone,setZone]=useState('Europe/London');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[remove,setRemove]=useState(false);
 const serial=useRef(0),updates=useRef<BroadcastChannel|null>(null);
 const sync=useCallback(async()=>{
  const id=++serial.current;setDay(undefined);setRemove(false);
  try{const status=await request<Link>(url);if(serial.current===id){setLink(status);setError('');}}
  catch(e){if(serial.current===id){setLink(undefined);setError(e instanceof Error?e.message:'Could not check your connection.');}}
 },[]);
 useEffect(()=>{
  let mounted=true;
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed'):null;
  updates.current=channel;
  if(channel)channel.onmessage=()=>{void sync();};
  function visibility(){if(document.visibilityState==='visible')void sync();else{serial.current++;setDay(undefined);}}
  void Promise.resolve().then(()=>{if(mounted){setZone(Intl.DateTimeFormat().resolvedOptions().timeZone||'Europe/London');void sync();}});
  document.addEventListener('visibilitychange',visibility);
  return ()=>{mounted=false;updates.current=null;channel?.close();document.removeEventListener('visibilitychange',visibility);};
 },[sync]);
 async function run(operation:'start'|'confirm'|'disconnect'|'read',which?:'today'|'tomorrow'){
  const id=++serial.current;setBusy(true);setError('');setDay(undefined);
  try{
   if(operation==='start'){const response=await post<{url:string}>({operation});if(id===serial.current)window.location.assign(response.url);}
   else if(operation==='read'){const value=await post<Day>({operation,version:link?.version,day:which,zone});if(id===serial.current)setDay(value);}
   else{const value=await post<Link>({operation,version:link?.version});if(id===serial.current){setLink(value);setRemove(false);updates.current?.postMessage('changed');}}
  }catch(e){if(id===serial.current){await sync();setError(e instanceof Error?e.message:'Could not complete this calendar request.');}}
  finally{setBusy(false);}
 }
 return <Card className="space-y-3 p-4" id="student-google-calendar" aria-label="Student Google Calendar" role="region">
  <h2 className="text-lg font-semibold">Student Google Calendar</h2>
  <p>Read today or tomorrow from your primary Google calendar here. Event titles and times are shown on demand in this workspace.</p>
  {link?.phase==='disconnected'&&<Button disabled={busy} onClick={()=>void run('start')}>Choose a Google account</Button>}
  {link?.phase==='pending'&&<p>Google sign-in is waiting for approval.</p>}
  {link?.phase==='review'&&<><p>Google verified the account ending in {link.account}. Google’s account chooser showed the account address. Allow this workspace to read the primary calendar of the account you just chose?</p>
   <Button disabled={busy} onClick={()=>void run('confirm')}>Confirm read-only connection</Button></>}
  {link?.phase==='stale'&&<p>The Google configuration changed. Disconnect this saved link to set it up again.</p>}
  {link?.phase==='connected'&&<><p>Connected to the Google account ending in {link.account}</p>
   <label className="block">Calendar time zone <input value={zone} disabled={busy} onChange={e=>{setZone(e.target.value);setDay(undefined);}}/></label>
   <Button disabled={busy} onClick={()=>void run('read','today')}>Read today</Button>
   <Button disabled={busy} onClick={()=>void run('read','tomorrow')}>Read tomorrow</Button></>}
  {day&&<section aria-label="Primary calendar events"><h3>{day.date} · {day.zone}</h3>
   {day.events.length?<ul>{day.events.map((item,i)=><li key={i}>{item.time} · {item.title}</li>)}</ul>:<p>No events returned for this day.</p>}
   {day.partial&&<p>Google has more results. This view covers the first 50 entries.</p>}</section>}
  {link&&link.phase!=='disconnected'&&(remove?<><p>Remove this workspace’s stored Google access? You can separately remove the app’s permission in your Google Account.</p>
   <Button disabled={busy} onClick={()=>void run('disconnect')}>Confirm disconnect</Button>
   <Button disabled={busy} variant="outline" onClick={()=>setRemove(false)}>Keep connection</Button></>:
   <Button disabled={busy} variant="outline" onClick={()=>setRemove(true)}>Disconnect from this workspace</Button>)}
  {link?.phase==='disconnected'&&<a className="underline" href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Manage permissions in Google Account</a>}
  {canCreate&&link?.phase==='connected'&&link.version&&<StudentGoogleEvent key={link.version} readVersion={link.version} account={link.account??''}/>}
  {error&&<p role="alert">{error}</p>}
 </Card>;
}
