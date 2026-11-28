"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';
import StudentGoogleEvent from './student-google-event';
import {GmailFollowup} from './student-gmail-followup';
import {GmailReplyDraft} from './student-gmail-reply-draft';
import {GmailContent} from './student-gmail-content';

type Link={phase:'disconnected'|'pending'|'review'|'connected'|'stale';version?:string;account?:string};
type Day={date:string;zone:string;events:{time:string;title:string}[];partial:boolean};
type Inbox={headers:{subject:string;from:string;received:string;selection?:string;draftSelection?:string;contentSelection?:string}[];checked:number;skipped:number;more:boolean};
export default function StudentGoogleCalendar({canCreate=false,gmail=false}:{canCreate?:boolean;gmail?:boolean}){
 const url=gmail?'/api/student-workspace/gmail':'/api/student-workspace/google-calendar';
 const heading=gmail?'Student Gmail Inbox':'Student Google Calendar';
 const [subject,setSubject]=useState(''),[inbox,setInbox]=useState<Inbox>(),[contentSelection,setContentSelection]=useState<Inbox['headers'][number]>();
 const post=<T,>(data:object)=>request<T>(url,{method:'POST',body:JSON.stringify(data)});
 const [link,setLink]=useState<Link>(),[day,setDay]=useState<Day>(),[zone,setZone]=useState('Europe/London');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[remove,setRemove]=useState(false);
 const serial=useRef(0),updates=useRef<BroadcastChannel|null>(null);
 const sync=useCallback(async()=>{
  const id=++serial.current;setDay(undefined);setInbox(undefined);setContentSelection(undefined);setSubject('');setRemove(false);
  try{const status=await request<Link>(url);if(serial.current===id){setLink(status);setError('');}}
  catch(e){if(serial.current===id){setLink(undefined);setError(e instanceof Error?e.message:'Could not check your connection.');}}
 },[url]);
 useEffect(()=>{
  let mounted=true;
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed:'+url):null;
  updates.current=channel;
  if(channel)channel.onmessage=()=>{void sync();};
  function visibility(){if(document.visibilityState==='visible')void sync();else{serial.current++;setDay(undefined);setInbox(undefined);setContentSelection(undefined);setSubject('');}}
  void Promise.resolve().then(()=>{if(mounted){setZone(Intl.DateTimeFormat().resolvedOptions().timeZone||'Europe/London');void sync();}});
  document.addEventListener('visibilitychange',visibility);
  return ()=>{mounted=false;updates.current=null;channel?.close();document.removeEventListener('visibilitychange',visibility);};
 },[sync,url]);
 async function run(operation:'start'|'confirm'|'disconnect'|'read',which?:'today'|'tomorrow'|'recent'|'subject'){
  const id=++serial.current;setBusy(true);setError('');setDay(undefined);setInbox(undefined);setContentSelection(undefined);
  try{
   if(operation==='start'){const response=await post<{url:string}>({operation});if(id===serial.current)window.location.assign(response.url);}
   else if(operation==='read'&&gmail){const value=await post<Inbox>({operation,version:link?.version,mode:which,...(which==='subject'?{subject}:{})});if(id===serial.current)setInbox(value);}
   else if(operation==='read'){const value=await post<Day>({operation,version:link?.version,day:which,zone});if(id===serial.current)setDay(value);}
   else{const value=await post<Link>({operation,version:link?.version});if(id===serial.current){setLink(value);setRemove(false);setSubject('');if(gmail)window.dispatchEvent(new Event('oron-student-gmail-changed'));updates.current?.postMessage('changed');}}
  }catch(e){if(id===serial.current){await sync();setError(e instanceof Error?e.message:'Could not complete this Google request.');}}
  finally{setBusy(false);}
 }
 return <Card className="space-y-3 p-4" id={gmail?'student-gmail':'student-google-calendar'} aria-label={heading} role="region">
  <h2 className="text-lg font-semibold">{heading}</h2>
  {gmail?<p>See sender, subject and received time for up to 12 Inbox messages. Exact subject searches cover those same headers. Header reads do not open message bodies or attachments. You can separately choose one eligible message to read its plain-text body here; attachments stay in Gmail.</p>:<p>Read today or tomorrow from your primary Google calendar here. Event titles and times are shown on demand in this workspace.</p>}
  {link?.phase==='disconnected'&&<Button disabled={busy} onClick={()=>void run('start')}>Choose a Google account</Button>}
  {link?.phase==='pending'&&<p>Google sign-in is waiting for approval.</p>}
  {link?.phase==='review'&&<><p>Google verified the account ending in {link.account}. Google’s account chooser showed the account address. Allow this workspace to read {gmail?'Inbox headers':'the primary calendar'} of the account you just chose?</p>
   {gmail&&<p>Google’s permission covers mailbox metadata. Oron requests only Inbox senders, subjects and received times when you ask here.</p>}
   <Button disabled={busy} onClick={()=>void run('confirm')}>Confirm read-only connection</Button></>}
  {link?.phase==='stale'&&<p>The Google configuration changed. Disconnect this saved link to set it up again.</p>}
  {link?.phase==='connected'&&<><p>Connected to the Google account ending in {link.account}</p>
   {gmail?<><Button disabled={busy} onClick={()=>void run('read','recent')}>Read Inbox headers</Button>
    <form onSubmit={e=>{e.preventDefault();void run('read','subject');}}><label className="block">Exact subject <input value={subject} maxLength={500} disabled={busy} onChange={e=>{setSubject(e.target.value);setInbox(undefined);setContentSelection(undefined);}}/></label>
    <Button type="submit" disabled={busy||!subject.trim()}>Find exact subject</Button></form></>:<><label className="block">Calendar time zone <input value={zone} disabled={busy} onChange={e=>{setZone(e.target.value);setDay(undefined);}}/></label>
   <Button disabled={busy} onClick={()=>void run('read','today')}>Read today</Button>
   <Button disabled={busy} onClick={()=>void run('read','tomorrow')}>Read tomorrow</Button></>}</>}
  {inbox&&<section aria-label="Inbox results" aria-live="polite"><p>Checked {inbox.checked} Inbox {inbox.checked===1?'header':'headers'}.{inbox.more?' Google has more messages beyond this page.':''}</p>
   {inbox.skipped>0&&<p>{inbox.skipped} {inbox.skipped===1?'message changed':'messages changed'} before the read finished.</p>}
   {inbox.headers.length?<ul>{inbox.headers.map((item,i)=><li key={i}><bdi>{item.subject}</bdi> · <bdi>{item.from}</bdi> · <time dateTime={item.received}>{new Date(item.received).toLocaleString()}</time>{item.selection&&link?.version&&<GmailFollowup key={item.selection} selection={item.selection} version={link.version}/>}{item.draftSelection&&link?.version&&<GmailReplyDraft key={item.draftSelection} selection={item.draftSelection} version={link.version}/>} {gmail&&item.contentSelection&&<Button type="button" variant="outline" onClick={()=>setContentSelection(item)}>Select this message to read</Button>}</li>)}</ul>:<p>No matching messages on this Inbox page.</p>}
   {contentSelection?.contentSelection&&link?.version&&<GmailContent key={contentSelection.contentSelection} selection={contentSelection.contentSelection} metadataVersion={link.version} selectedHeader={contentSelection} onClose={()=>setContentSelection(undefined)}/>}
  </section>}
  {day&&<section aria-label="Primary calendar events"><h3>{day.date} · {day.zone}</h3>
   {day.events.length?<ul>{day.events.map((item,i)=><li key={i}>{item.time} · {item.title}</li>)}</ul>:<p>No events returned for this day.</p>}
   {day.partial&&<p>Google has more results. This view covers the first 50 entries.</p>}</section>}
  {link&&link.phase!=='disconnected'&&(remove?<><p>Remove this workspace’s stored Google access? You can separately remove the app’s permission in your Google Account.</p>
   <Button disabled={busy} onClick={()=>void run('disconnect')}>Confirm disconnect</Button>
   <Button disabled={busy} variant="outline" onClick={()=>setRemove(false)}>Keep connection</Button></>:
   <Button disabled={busy} variant="outline" onClick={()=>setRemove(true)}>Disconnect from this workspace</Button>)}
  {link?.phase==='disconnected'&&<a className="underline" href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Manage permissions in Google Account</a>}
  {!gmail&&canCreate&&link?.phase==='connected'&&link.version&&<StudentGoogleEvent key={link.version} readVersion={link.version} account={link.account??''}/>}
  {error&&<p role="alert">{error}</p>}
 </Card>;
}
