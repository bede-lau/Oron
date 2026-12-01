"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';
import StudentGoogleEvent from './student-google-event';
import {GmailFollowup} from './student-gmail-followup';
import {GmailReplyDraft} from './student-gmail-reply-draft';
import {GmailContent} from './student-gmail-content';
import {GmailMessageLabel} from './student-gmail-message-label';

type Link={phase:'disconnected'|'pending'|'review'|'connected'|'stale';version?:string;account?:string};
type Day={date:string;zone:string;events:{time:string;title:string}[];partial:boolean};
type InboxHeader={subject:string;from:string;received:string;selection?:string;draftSelection?:string;contentSelection?:string;labelSelection?:string};
type SearchHeader=InboxHeader&{resultKey:string};
type Inbox={headers:InboxHeader[];checked:number;skipped:number;more:boolean};
type SearchInbox={headers:SearchHeader[];checked:number;skipped:number;checkedAt:number;cursor?:string};
export default function StudentGoogleCalendar({canCreate=false,gmail=false,calendarCapture=false}:{canCreate?:boolean;gmail?:boolean;calendarCapture?:boolean}){
 const url=gmail?'/api/student-workspace/gmail':'/api/student-workspace/google-calendar';
 const heading=gmail?'Student Gmail Inbox':'Student Google Calendar';
 const [subject,setSubject]=useState(''),[query,setQuery]=useState(''),[inbox,setInbox]=useState<Inbox>(),[searchInbox,setSearchInbox]=useState<SearchInbox>(),[contentSelection,setContentSelection]=useState<InboxHeader|SearchHeader>();
 const post=<T,>(data:object)=>request<T>(url,{method:'POST',body:JSON.stringify(data)});
 const [link,setLink]=useState<Link>(),[contentLink,setContentLink]=useState<Link>(),[contentReady,setContentReady]=useState(false),[day,setDay]=useState<Day>(),[zone,setZone]=useState('Europe/London');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[remove,setRemove]=useState(false);
 const [disconnectingContent,setDisconnectingContent]=useState(false);
 const serial=useRef(0),updates=useRef<BroadcastChannel|null>(null),contentUpdates=useRef<BroadcastChannel|null>(null),linkRef=useRef<Link|undefined>(undefined),contentLinkRef=useRef<Link|undefined>(undefined);
 useEffect(()=>{linkRef.current=link;contentLinkRef.current=contentLink;},[link,contentLink]);
 const sync=useCallback(async(notice?:string)=>{
  const id=++serial.current;setBusy(false);
  if(notice)setError(notice);
  try{const status=await request<Link>(url);if(serial.current===id){const prior=linkRef.current;setLink(status);if(!notice)setError('');if(prior&&(prior.phase!==status.phase||prior.version!==status.version)){setDay(undefined);setInbox(undefined);setSearchInbox(undefined);setContentSelection(undefined);}}}
  catch(e){if(serial.current===id){setLink(undefined);if(!notice)setError(e instanceof Error?e.message:'Could not check your connection.');}}
  if(gmail){try{const status=await request<Link>('/api/student-workspace/gmail-content');if(serial.current===id){const prior=contentLinkRef.current;setContentLink(status);setContentReady(true);if(prior&&(prior.phase!==status.phase||prior.version!==status.version)){
   setSearchInbox(undefined);setDisconnectingContent(false);
   // Recent headers belong to the metadata connection; their reader manages content consent.
   setContentSelection(current=>current&&'resultKey' in current?undefined:current);
  }}}
   catch{if(serial.current===id){setContentLink(undefined);setContentReady(false);setSearchInbox(undefined);setContentSelection(undefined);}}
  }
 },[url,gmail]);
 useEffect(()=>{
  let mounted=true;
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed:'+url):null;
  updates.current=channel;
  if(channel)channel.onmessage=()=>{void sync();};
  const contentChannel=gmail&&typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed:/api/student-workspace/gmail-content'):null;
  contentUpdates.current=contentChannel;
  if(contentChannel)contentChannel.onmessage=()=>{void sync();};
  function visibility(){if(document.visibilityState==='visible')void sync();else{serial.current++;setBusy(false);setDay(undefined);setInbox(undefined);setSearchInbox(undefined);setContentSelection(undefined);setSubject('');}}
  void Promise.resolve().then(()=>{if(mounted){setZone(Intl.DateTimeFormat().resolvedOptions().timeZone||'Europe/London');void sync();}});
  document.addEventListener('visibilitychange',visibility);
  return ()=>{mounted=false;updates.current=null;contentUpdates.current=null;channel?.close();contentChannel?.close();document.removeEventListener('visibilitychange',visibility);};
 },[sync,url,gmail]);
 async function run(operation:'start'|'confirm'|'disconnect'|'read'|'search'|'more'|'startContent'|'confirmContent'|'disconnectContent',which?:'today'|'tomorrow'|'recent'|'subject'){
  const id=++serial.current;setBusy(true);setError('');setDay(undefined);if(operation!=='more')setInbox(undefined);setContentSelection(undefined);
  try{
   if(operation==='start'){const response=await post<{url:string}>({operation});if(id===serial.current)window.location.assign(response.url);}
   else if(operation==='startContent'){const response=await request<{url:string}>('/api/student-workspace/gmail-content',{method:'POST',body:JSON.stringify({operation:'start'})});if(id===serial.current)window.location.assign(response.url);}
   else if(operation==='confirmContent'){const value=await request<Link>('/api/student-workspace/gmail-content',{method:'POST',body:JSON.stringify({operation:'confirm',version:contentLink?.version})});if(id===serial.current){setContentLink(value);contentUpdates.current?.postMessage('changed');window.dispatchEvent(new Event('oron-student-gmail-content-changed'));}}
   else if(operation==='disconnectContent'){const value=await request<Link>('/api/student-workspace/gmail-content',{method:'POST',body:JSON.stringify({operation:'disconnect',version:contentLink?.version})});if(id===serial.current){setContentLink(value);setSearchInbox(undefined);setDisconnectingContent(false);contentUpdates.current?.postMessage('changed');window.dispatchEvent(new Event('oron-student-gmail-content-changed'));}}
   else if(operation==='read'&&gmail){const value=await post<Inbox>({operation,version:link?.version,mode:which,...(which==='subject'?{subject}:{})});if(id===serial.current)setInbox(value);}
   else if((operation==='search'||operation==='more')&&gmail){
    if(!link?.version||contentLink?.phase!=='connected')throw new Error('Connect the separate message access permission before searching Gmail.');
    const current=operation==='more'?searchInbox:undefined;
    const value=await request<SearchInbox>('/api/student-workspace/gmail-content',{method:'POST',body:JSON.stringify({operation:'searchInbox',version:contentLink.version,metadataVersion:link.version,query:query.trim(),consent:'search',...(current?.cursor?{cursor:current.cursor}:{})})});
    if(id===serial.current){const headers=operation==='more'?[...(current?.headers??[]),...value.headers.filter(item=>!(current?.headers??[]).some(old=>old.resultKey===item.resultKey))]:value.headers;setSearchInbox({...value,headers});setInbox(undefined);}
   }
   else if(operation==='read'){const value=await post<Day>({operation,version:link?.version,day:which,zone});if(id===serial.current)setDay(value);}
   else{const value=await post<Link>({operation,version:link?.version});if(id===serial.current){setLink(value);setRemove(false);setSubject('');setSearchInbox(undefined);if(gmail)window.dispatchEvent(new Event('oron-student-gmail-changed'));updates.current?.postMessage('changed');}}
  }catch(e){if(id===serial.current)await sync(e instanceof Error?e.message:'Could not complete this Google request.');}
  finally{if(id===serial.current)setBusy(false);}
 }
 const selectedContent=contentSelection?.contentSelection&&link?.version&&<GmailContent key={contentSelection.contentSelection} selection={contentSelection.contentSelection} metadataVersion={link.version} selectedHeader={contentSelection} onClose={()=>setContentSelection(undefined)} calendarCapture={calendarCapture} googleEvent={canCreate}/>;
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
    <Button type="submit" disabled={busy||!subject.trim()}>Find exact subject</Button></form>
    {!contentSelection&&contentReady&&<section className="grid gap-2 rounded-md border p-3" aria-label="Search Gmail Inbox"><h3 className="font-medium">Search Inbox</h3><p>Your query is sent to Google Gmail to find Inbox messages. Search returns headers only; it does not open message bodies or send anything to a model.</p>
     {contentLink?.phase==='connected'?<form onSubmit={e=>{e.preventDefault();void run('search');}}><label className="block">Gmail search query <input value={query} maxLength={500} disabled={busy} onChange={e=>{setQuery(e.target.value);setSearchInbox(undefined);}} placeholder="for example: project update"/></label><Button type="submit" disabled={busy||!query.trim()}>Search Inbox</Button></form>:<>
      {contentLink?.phase==='disconnected'&&<><p>Inbox search needs a separate, read-only Gmail permission. Connect it here without reading a message.</p><Button type="button" variant="outline" disabled={busy} onClick={()=>void run('startContent')}>Connect Gmail search access</Button></>}
      {contentLink?.phase==='pending'&&<><p role="status">Gmail search access setup is waiting for Google approval.</p><Button type="button" variant="outline" disabled={busy} onClick={()=>setDisconnectingContent(true)}>Cancel search access setup</Button></>}
      {contentLink?.phase==='review'&&<><p>Google verified the account ending in {contentLink.account}. Confirm the separate read-only Gmail permission to enable provider-side search.</p><Button type="button" disabled={busy} onClick={()=>void run('confirmContent')}>Confirm Gmail search access</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setDisconnectingContent(true)}>Cancel search access setup</Button></>}
      {contentLink?.phase==='stale'&&<><p>Gmail search access changed. Disconnect this separate permission to set it up again.</p><Button type="button" variant="outline" disabled={busy} onClick={()=>setDisconnectingContent(true)}>Disconnect Gmail search access</Button></>}
     </>}
     {disconnectingContent&&contentLink?.phase!=='connected'&&contentLink?.phase!=='disconnected'&&<div><p>Remove the pending or stale Gmail search permission from this workspace?</p><Button type="button" disabled={busy} onClick={()=>void run('disconnectContent')}>Confirm disconnect</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setDisconnectingContent(false)}>Keep setup</Button></div>}
    </section>}
   </>:<><label className="block">Calendar time zone <input value={zone} disabled={busy} onChange={e=>{setZone(e.target.value);setDay(undefined);}}/></label>
   <Button disabled={busy} onClick={()=>void run('read','today')}>Read today</Button>
   <Button disabled={busy} onClick={()=>void run('read','tomorrow')}>Read tomorrow</Button></>}</>}
  {inbox&&<section aria-label="Inbox results" aria-live="polite"><p>Checked {inbox.checked} Inbox {inbox.checked===1?'header':'headers'}.{inbox.more?' Google has more messages beyond this page.':''}</p>
   {inbox.skipped>0&&<p>{inbox.skipped} {inbox.skipped===1?'message changed':'messages changed'} before the read finished.</p>}
   {inbox.headers.length?<ul>{inbox.headers.map((item,i)=><li key={i}><bdi>{item.subject}</bdi> · <bdi>{item.from}</bdi> · <time dateTime={item.received}>{new Date(item.received).toLocaleString()}</time>{item.selection&&link?.version&&<GmailFollowup key={item.selection} selection={item.selection} version={link.version}/>}{item.draftSelection&&link?.version&&<GmailReplyDraft key={item.draftSelection} selection={item.draftSelection} version={link.version}/>} {item.labelSelection&&link?.version&&<GmailMessageLabel key={item.labelSelection} selection={item.labelSelection} version={link.version}/>} {gmail&&item.contentSelection&&<Button type="button" variant="outline" onClick={()=>setContentSelection(item)}>Select this message to read</Button>}</li>)}</ul>:<p>No matching messages on this Inbox page.</p>}
   {contentSelection&&!('resultKey' in contentSelection)&&selectedContent}
  </section>}
  {searchInbox&&<section aria-label="Gmail search results" aria-live="polite"><h3>Search results for <bdi>{query}</bdi></h3><p>Google Gmail search · checked {searchInbox.checked} matching Inbox {searchInbox.checked===1?'header':'headers'} · source checked <time dateTime={new Date(searchInbox.checkedAt).toISOString()}>{new Date(searchInbox.checkedAt).toLocaleString()}</time>.</p>
   {searchInbox.cursor&&<p>This page may be partial; Google has more matching messages.</p>}
   {searchInbox.skipped>0&&<p>{searchInbox.skipped} {searchInbox.skipped===1?'result changed':'results changed'} while checking this page. Results may be partial.</p>}
   {searchInbox.headers.length?<ul>{searchInbox.headers.map(item=><li key={item.resultKey}><bdi>{item.subject}</bdi> · <bdi>{item.from}</bdi> · <time dateTime={item.received}>{new Date(item.received).toLocaleString()}</time>{item.selection&&link?.version&&<GmailFollowup key={item.selection} selection={item.selection} version={link.version}/>}{item.draftSelection&&link?.version&&<GmailReplyDraft key={item.draftSelection} selection={item.draftSelection} version={link.version}/>} {item.labelSelection&&link?.version&&<GmailMessageLabel key={item.labelSelection} selection={item.labelSelection} version={link.version}/>} {item.contentSelection&&<Button type="button" variant="outline" onClick={()=>setContentSelection(item)}>Select this message to read</Button>}</li>)}</ul>:<p>No matching Inbox headers were returned for this page.</p>}
   {searchInbox.cursor&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void run('more')}>Load more results</Button>}
   {contentSelection&&'resultKey' in contentSelection&&selectedContent}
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
