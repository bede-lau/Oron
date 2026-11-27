'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {StudentContactsResult} from '@/lib/oron/student-contacts';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/contacts';
const changeChannel='oron-student-google-changed:'+endpoint;
const clock=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'});
type Link={phase:'disconnected'|'pending'|'review'|'connected'|'stale';version?:string;account?:string};

const post=<T,>(body:object,signal:AbortSignal)=>request<T>(endpoint,{method:'POST',signal,body:JSON.stringify(body)});

export default function StudentContacts(){
 const [link,setLink]=useState<Link>(),[name,setName]=useState(''),[includeEmail,setEmail]=useState(false);
 const [result,setResult]=useState<StudentContactsResult>(),[error,setError]=useState(''),[busy,setBusy]=useState<'search'|'link'>();
 const [removing,setRemoving]=useState(false);
 const active=useRef<AbortController|null>(null),channel=useRef<BroadcastChannel|null>(null);

 const invalidate=useCallback(()=>{
  active.current?.abort();active.current=null;
  setResult(undefined);setError('');setBusy(undefined);
 },[]);
 const clearPrivate=useCallback(()=>{
  invalidate();setLink(undefined);setName('');setEmail(false);setRemoving(false);
 },[invalidate]);
 const refresh=useCallback(async()=>{
  clearPrivate();
  const controller=new AbortController();active.current=controller;
  try{
   const state=await request<Link>(endpoint,{signal:controller.signal});
   if(active.current===controller)setLink(state);
  }catch{
   if(active.current===controller)setError('Could not check your Contacts connection.');
  }finally{if(active.current===controller)active.current=null;}
 },[clearPrivate]);
 useEffect(()=>{
  let mounted=true;
  const bus=typeof BroadcastChannel==='function'?new BroadcastChannel(changeChannel):null;
  channel.current=bus;
  if(bus)bus.onmessage=()=>void refresh();
  function storage(e:StorageEvent){if(e.key===changeChannel)void refresh();}
  function visible(){if(document.visibilityState==='visible')void refresh();else clearPrivate();}
  function restored(e:PageTransitionEvent){if(e.persisted)void refresh();}
  window.addEventListener('pageshow',restored);window.addEventListener('pagehide',clearPrivate);
  if(!bus)window.addEventListener('storage',storage);
  document.addEventListener('visibilitychange',visible);
  void Promise.resolve().then(()=>{if(mounted)void refresh();});
  return ()=>{
   mounted=false;active.current?.abort();active.current=null;channel.current=null;bus?.close();
   window.removeEventListener('pageshow',restored);window.removeEventListener('pagehide',clearPrivate);
   window.removeEventListener('storage',storage);document.removeEventListener('visibilitychange',visible);
  };
 },[refresh,clearPrivate]);
 function announceChange(){
  if(channel.current)channel.current.postMessage('changed');
  else try{localStorage.setItem(changeChannel,crypto.randomUUID());}catch{/* Visibility refreshes the connection when storage is unavailable. */}
 }
 async function connection(operation:'start'|'confirm'|'disconnect'){
  if(busy==='link')return;
  invalidate();
  const controller=new AbortController();active.current=controller;setBusy('link');
  try{
   if(operation==='start'){
    const response=await post<{url:string}>({operation},controller.signal);
    if(active.current===controller)window.location.assign(response.url);
   }else{
    const response=await post<Link>({operation,version:link?.version},controller.signal);
    if(active.current!==controller)return;
    setLink(response);setRemoving(false);setName('');setEmail(false);announceChange();
   }
  }catch(e){if(active.current===controller)setError(e instanceof Error?e.message:'Could not update this Contacts connection.');}
  finally{if(active.current===controller){active.current=null;setBusy(undefined);}}
 }
 async function search(){
  if(link?.phase!=='connected'||!link.version||name.trim().length<2||busy)return;
  invalidate();setBusy('search');
  const controller=new AbortController();active.current=controller;
  try{
   const data=await post<StudentContactsResult>({operation:'search',version:link.version,name:name.trim(),includeEmail},controller.signal);
   if(active.current===controller)setResult(data);
  }catch(e){
   if(active.current!==controller)return;
   const message=e instanceof Error?e.message:'Could not search Google Contacts.';
   try{
    const state=await request<Link>(endpoint,{signal:controller.signal});
    if(active.current!==controller)return;
    if(state.version!==link.version||state.phase!=='connected'){setName('');setEmail(false);}
    setLink(state);
   }catch{if(active.current!==controller)return;setLink(undefined);setName('');setEmail(false);}
   setError(message);
  }finally{if(active.current===controller){active.current=null;setBusy(undefined);}}
 }
 return <Card render={<section/>} id="student-contacts" aria-labelledby="student-contacts-heading" className="settings-card space-y-3">
  <h2 id="student-contacts-heading" className="text-lg font-semibold">Your Google Contacts</h2>
  <p>Search the contacts you saved in your own Google account. Search names and results stay out of workspace history.</p>
  {link?.phase==='disconnected'&&<Button disabled={busy==='link'} onClick={()=>void connection('start')}>Choose a Google account for Contacts</Button>}
  {link?.phase==='pending'&&<p>Waiting for Google account approval.</p>}
  {link?.phase==='review'&&<>
   <p>Google verified the account ending in {link.account}. Allow this workspace to search saved names and, when you choose, show saved email addresses?</p>
   <Button disabled={busy==='link'} onClick={()=>void connection('confirm')}>Confirm read-only Contacts connection</Button>
  </>}
  {link?.phase==='stale'&&<p>Your Contacts connection changed. Disconnect it before choosing an account again.</p>}
  {link?.phase==='connected'&&!removing&&<>
   <p>Connected to the Google account ending in {link.account}.</p>
   <form className="grid gap-2" onSubmit={e=>{e.preventDefault();void search();}}>
    <label>Exact saved name <input required minLength={2} maxLength={100} autoComplete="off" value={name} onChange={e=>{invalidate();setName(e.target.value);}}/></label>
    <label><input type="checkbox" checked={includeEmail} onChange={e=>{invalidate();setEmail(e.target.checked);}}/> Include saved email addresses</label>
    <p>Google searches by prefix. Oron checks the first 10 returned records for an exact display name, ignoring case and extra spaces.</p>
    <Button type="submit" disabled={name.trim().length<2||!!busy}>{busy==='search'?'Searching Google Contacts…':'Search saved contacts'}</Button>
   </form>
  </>}
  {result&&link?.phase==='connected'&&<section aria-label="Contact search results" aria-live="polite" className="space-y-2">
   <p>Google Contacts · account ending in {link.account} · checked <time dateTime={new Date(result.checkedAt).toISOString()}>{clock.format(result.checkedAt)} UTC</time></p>
   {result.matches.length?<><p>{result.matches.length} exact {result.matches.length===1?'match':'matches'} for <bdi>{name.trim()}</bdi>.</p>
    {result.matches.length>1&&<p>More than one saved contact has this name.{!includeEmail?' To compare their saved email addresses, select the email option and search again.':''}</p>}
    <ul className="list-disc space-y-1 pl-5">{result.matches.map((person,i)=><li key={i}><bdi>{person.name}</bdi>
     {includeEmail&&<p>{person.emails?.length?person.emails.map((email,index)=><span key={index}>{index>0?' · ':''}<bdi>{email}</bdi></span>):'No saved email returned.'}</p>}
    </li>)}</ul></>:<p>No exact name match in the records Google returned.</p>}
   {result.atLimit&&<p>Google returned the 10-record limit. More matches may exist.</p>}
  </section>}
  {link&&link.phase!=='disconnected'&&(removing?<><p>Remove the stored Contacts connection from this workspace?</p>
   <Button disabled={busy==='link'} onClick={()=>void connection('disconnect')}>Confirm disconnect</Button>
   <Button variant="outline" disabled={busy==='link'} onClick={()=>setRemoving(false)}>Keep connection</Button>
  </>:<Button variant="outline" disabled={busy==='link'} onClick={()=>{invalidate();setRemoving(true);}}>Disconnect Contacts</Button>)}
  <a href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Manage app permissions in Google Account</a>
  {error&&<p role="alert">{error}</p>}
  {!link&&error&&<Button variant="outline" onClick={()=>void refresh()}>Check Contacts connection</Button>}
 </Card>;
}
