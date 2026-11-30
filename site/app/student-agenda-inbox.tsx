"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';
import type {StudentGmailDayBrief} from '@/lib/oron/student-gmail';

const endpoint='/api/student-workspace/day';

export default function StudentAgendaInbox(){
 const [brief,setBrief]=useState<StudentGmailDayBrief|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const serial=useRef(0),controller=useRef<AbortController|null>(null);
 useEffect(()=>{
  function cancelRead(){serial.current++;controller.current?.abort();controller.current=null;}
  function clear(){cancelRead();setBusy(false);setBrief(null);setError('');}
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed:/api/student-workspace/gmail'):null;
  const restore=(event:PageTransitionEvent)=>{if(event.persisted)clear();};
  if(channel)channel.onmessage=clear;
  window.addEventListener('oron-student-gmail-changed',clear);
  document.addEventListener('visibilitychange',clear);
  window.addEventListener('pageshow',restore);
  return ()=>{
   cancelRead();channel?.close();
   window.removeEventListener('oron-student-gmail-changed',clear);document.removeEventListener('visibilitychange',clear);window.removeEventListener('pageshow',restore);
  };
 },[]);
 async function check(){
  if(busy||document.visibilityState!=='visible')return;
  controller.current?.abort();const aborter=new AbortController();controller.current=aborter;
  const id=++serial.current;setBusy(true);setBrief(null);setError('');
  try{
   const value=await request<StudentGmailDayBrief>(endpoint,{method:'POST',body:JSON.stringify({operation:'gmail-brief'}),signal:aborter.signal});
   if(id!==serial.current||aborter.signal.aborted)return;
   if(value.state==='checked'&&(!Number.isFinite(new Date(value.checkedAt).getTime())||!Array.isArray(value.headers)||value.headers.length>3||value.headers.some(header=>!Number.isFinite(Date.parse(header.received)))))throw Error('Try checking the Inbox again.');
   setBrief(value);
  }catch(reason){if(id===serial.current&&!aborter.signal.aborted)setError(reason instanceof Error?reason.message:'Could not check Gmail Inbox.');}
  finally{if(id===serial.current&&!aborter.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Gmail Inbox in your day" className="space-y-2">
  <h3 className="font-medium">Gmail Inbox</h3>
  <p>See the sender, subject and received time for up to three recent Inbox messages.</p>
  <Button type="button" variant="outline" disabled={busy} onClick={()=>void check()}>{busy?'Checking Gmail Inbox…':'Check Gmail Inbox'}</Button>
  <a className="underline" href="#student-gmail">Open Gmail Inbox</a>
  {brief?.state==='checked'&&<div aria-live="polite">
   <p>Gmail Inbox checked <time dateTime={new Date(brief.checkedAt).toISOString()}>{new Date(brief.checkedAt).toLocaleTimeString()}</time>. {brief.partial?'This preview may be incomplete.':'Showing the recent headers returned.'}</p>
   {brief.headers.length?<ul className="space-y-1">{brief.headers.map((header,index)=><li key={index}><bdi>{header.subject}</bdi> · <bdi>{header.from}</bdi> · <time dateTime={header.received}>{new Date(header.received).toLocaleString()}</time></li>)}</ul>:<p>No recent Inbox headers were returned.</p>}
  </div>}
  {brief?.state==='not-enabled'&&<p role="status">Gmail is unavailable for this workspace.</p>}
  {brief?.state==='disconnected'&&<p role="status">Gmail is disconnected. You can reconnect in Gmail Inbox.</p>}
  {brief?.state==='unavailable'&&<p role="status">Gmail is unavailable. Try checking again.</p>}
  {error&&<p role="alert">Gmail Inbox check failed. {error}</p>}
 </section>;
}
