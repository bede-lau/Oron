"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import type {CapturePreview} from '@/lib/oron/student-calendar-capture';
import type {CommitmentFields} from '@/lib/oron/student-commitment-capture';
import {request} from './oron-shared';
import StudentCalendarCapture from './student-calendar-capture';
import StudentCommitmentFields from './student-commitment-fields';

type Link={phase:'disconnected'|'pending'|'review'|'connected'|'stale';version?:string;account?:string};
type Header={subject:string;from:string;received:string};
type Message={header:Header;body:string;checkedAt:number;summaryProof?:string;calendarProof?:string;commitmentProof?:string};
type Summary={summary:string;checkedAt:number};
type CommitmentDraft={phase:'draft';header:Header;fields:CommitmentFields;draftToken:string};
type CommitmentReview={phase:'review';header:Header;fields:CommitmentFields;token:string;expires:number;draftToken:string};
type CommitmentReviewResponse=Omit<CommitmentReview,'draftToken'>;
type CommitmentSaved={phase:'saved';id:string;fields:CommitmentFields};
type CommitmentState=CommitmentDraft|CommitmentReview|CommitmentSaved;
type Operation='start'|'confirm'|'disconnect'|'readContent'|'summarizeContent'|'captureCalendar'|'draftBodyCommitment'|'reviewBodyCommitment'|'confirmBodyCommitment';
const url='/api/student-workspace/gmail-content';
const commitmentReady=(fields:CommitmentFields)=>!!fields.task.trim()&&!!fields.date&&!!fields.time&&!!fields.timeZone&&fields.personState!=='unresolved'&&(fields.personState!=='named'||!!fields.person.trim());
class CommitmentActionError extends Error{constructor(readonly status:number|undefined,message:string){super(message);}}
async function commitmentPost<T>(body:object,signal:AbortSignal|undefined){
 const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
 const value=await response.json().catch(()=>({})) as {error?:unknown;message?:unknown};
 if(!response.ok)throw new CommitmentActionError(response.status,typeof value.error==='string'?value.error:typeof value.message==='string'?value.message:'Could not update the private commitment.');
 return value as T;
}

export function GmailContent({selection,metadataVersion,selectedHeader,onClose,calendarCapture=false,googleEvent=false}:{selection:string;metadataVersion:string;selectedHeader:{subject:string;from:string;received:string};onClose:()=>void;calendarCapture?:boolean;googleEvent?:boolean}){
 const [link,setLink]=useState<Link>(),[message,setMessage]=useState<Message>(),[consent,setConsent]=useState(false);
 const [pending,setPending]=useState<Operation>(),[error,setError]=useState(''),[disconnecting,setDisconnecting]=useState(false),[summaryConsent,setSummaryConsent]=useState(false),[summary,setSummary]=useState<Summary>();
 const [calendarReview,setCalendarReview]=useState<CapturePreview>();
 const [commitment,setCommitment]=useState<CommitmentState>();
 const [retryCommitmentSave,setRetryCommitmentSave]=useState(false);
 const busy=!!pending;
 const serial=useRef(0),activeSelection=useRef(selection),abort=useRef<AbortController|null>(null),updates=useRef<BroadcastChannel|null>(null);
 const invalidate=useCallback(()=>{serial.current++;abort.current?.abort();abort.current=null;},[]);
 const clear=useCallback(()=>{invalidate();setMessage(undefined);setConsent(false);setSummaryConsent(false);setSummary(undefined);setCalendarReview(undefined);setCommitment(undefined);setRetryCommitmentSave(false);setPending(undefined);setError('');setDisconnecting(false);},[invalidate]);
 const sync=useCallback(async()=>{
  const id=++serial.current;
  try{const value=await request<Link>(url);if(id===serial.current){setLink(value);setError('');}}
  catch(e){if(id===serial.current)setError(e instanceof Error?e.message:'Could not check message access.');}
 },[]);
 useEffect(()=>{
  let mounted=true;
  activeSelection.current=selection;
  const refresh=()=>{if(mounted){clear();void sync();}};
  void Promise.resolve().then(refresh);
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed:'+url):null;
  updates.current=channel;
  if(channel)channel.onmessage=refresh;
  const visibility=()=>{if(document.visibilityState==='hidden')clear();else refresh();};
  const hash=()=>{if(location.hash==='#student-gmail')refresh();else clear();};
  const pageRestore=(event:PageTransitionEvent)=>{if(event.persisted)refresh();};
  document.addEventListener('visibilitychange',visibility);window.addEventListener('hashchange',hash);window.addEventListener('pageshow',pageRestore);
  return()=>{mounted=false;invalidate();updates.current=null;channel?.close();document.removeEventListener('visibilitychange',visibility);window.removeEventListener('hashchange',hash);window.removeEventListener('pageshow',pageRestore);};
 },[selection,metadataVersion,clear,invalidate,sync]);
 async function run(operation:Operation){
  const id=++serial.current;setPending(operation);setError('');
  const controller=operation==='readContent'||operation==='summarizeContent'||operation==='captureCalendar'||operation==='draftBodyCommitment'||operation==='reviewBodyCommitment'||operation==='confirmBodyCommitment'?new AbortController():null;abort.current=controller;
  const post=<T,>(data:object)=>request<T>(url,{method:'POST',body:JSON.stringify(data),...(controller?{signal:controller.signal}:{})});
  try{
   if(operation==='start'){
    const response=await post<{url:string}>({operation});
    if(id===serial.current)window.location.assign(response.url);
   }else if(operation==='readContent'){
    if(!consent||!link?.version)return;
    const value=await post<Message>({operation,version:link.version,metadataVersion,selection,consent:'read'});
    if(id===serial.current&&activeSelection.current===selection&&document.visibilityState!=='hidden'){setMessage(value);setSummary(undefined);setSummaryConsent(false);}
   }else if(operation==='summarizeContent'){
    if(!summaryConsent||!message?.summaryProof||!link?.version)return;
    const value=await post<Summary>({operation,version:link.version,metadataVersion,selection,summaryProof:message.summaryProof,consent:'summarize'});
    if(id===serial.current&&activeSelection.current===selection&&document.visibilityState!=='hidden'&&link?.phase==='connected')setSummary(value);
   }else if(operation==='captureCalendar'){
    if(!calendarCapture||!message?.calendarProof||link?.phase!=='connected')return;
    const value=await request<CapturePreview>('/api/student-workspace/calendar-capture',{method:'POST',body:JSON.stringify({operation:'captureGmailMessage',calendarProof:message.calendarProof}),signal:controller?.signal});
    if(id===serial.current&&activeSelection.current===selection&&document.visibilityState!=='hidden')setCalendarReview(value);
   }else if(operation==='draftBodyCommitment'){
    if(!message?.commitmentProof||link?.phase!=='connected')return;
    const value=await commitmentPost<CommitmentDraft>({operation,commitmentProof:message.commitmentProof,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'},controller?.signal);
    if(id===serial.current&&activeSelection.current===selection&&document.visibilityState!=='hidden'&&value.phase==='draft'&&value.draftToken&&value.fields){setRetryCommitmentSave(false);setCommitment(value);}
    else throw new Error('The private commitment draft was incomplete. Open the selected message again.');
   }else if(operation==='reviewBodyCommitment'){
    if(!commitment||commitment.phase==='saved')return;
    const {fields,draftToken}=commitment;
    if(fields.personState==='unresolved')throw new Error('Choose a person or no person before reviewing this commitment.');
    const value=await commitmentPost<CommitmentReviewResponse>({operation,draftToken,fields:{task:fields.task,person:fields.person,personState:fields.personState,date:fields.date,time:fields.time,timeZone:fields.timeZone,followUp:fields.followUp}},controller?.signal);
    if(id===serial.current&&activeSelection.current===selection&&document.visibilityState!=='hidden'&&value.phase==='review'&&value.token&&value.fields&&Number.isFinite(value.expires)){setRetryCommitmentSave(false);setCommitment({...value,draftToken});}
    else throw new Error('The private commitment review was incomplete. Open the selected message again.');
   }else if(operation==='confirmBodyCommitment'){
    if(!commitment||commitment.phase!=='review')return;
    const value=await commitmentPost<CommitmentSaved>({operation,token:commitment.token,approved:true},controller?.signal);
    if(id===serial.current&&activeSelection.current===selection&&document.visibilityState!=='hidden'&&value.phase==='saved'&&value.id&&value.fields){setRetryCommitmentSave(false);setCommitment(value);}
    else throw new Error('The private commitment receipt was incomplete. Check Your day before trying again.');
   }else{
    const value=await post<Link>({operation,version:link?.version});
    if(id===serial.current){setLink(value);setMessage(undefined);setConsent(false);setDisconnecting(false);updates.current?.postMessage('changed');window.dispatchEvent(new Event('oron-student-gmail-content-changed'));}
   }
  }catch(e){if(id===serial.current){const bodyAction=operation==='draftBodyCommitment'||operation==='reviewBodyCommitment'||operation==='confirmBodyCommitment';if(bodyAction&&e instanceof CommitmentActionError&&e.status===409){clear();}else if(operation==='confirmBodyCommitment'){setRetryCommitmentSave(true);}setError(e instanceof Error?e.message:'Could not complete message access.');}}
  finally{if(id===serial.current){abort.current=null;setPending(undefined);}}
 }
 return <section className="mt-2 grid gap-2" aria-label="Selected Gmail message content">
  {!message&&link?.phase==='disconnected'&&<><p>Google’s permission can read your mailbox. Oron opens only the one message you explicitly choose here. The selected message is shown temporarily and is not saved or sent to a model.</p><Button type="button" variant="outline" disabled={busy} onClick={()=>void run('start')}>Connect to read this message</Button></>}
  {link?.phase==='pending'&&<><p role="status">Google sign-in is waiting for approval.</p><Button type="button" variant="outline" disabled={busy} onClick={()=>setDisconnecting(true)}>Cancel message access setup</Button></>}
  {link?.phase==='review'&&<><p>Google verified the account ending in {link.account}. Google’s permission can read your mailbox. Oron opens only the one message you explicitly choose here. Confirming connects this content permission; it does not read the message.</p>
   <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void run('confirm')}>Confirm message access</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setDisconnecting(true)}>Cancel message access setup</Button></div></>}
  {link?.phase==='stale'&&<><p>This message access link changed. Disconnect it and connect again.</p><Button type="button" variant="outline" disabled={busy} onClick={()=>setDisconnecting(true)}>Disconnect message access</Button></>}
  {disconnecting&&link?.phase!=='connected'&&link?.phase!=='disconnected'&&<div><p>Cancel this workspace’s pending message access?</p><Button type="button" disabled={busy} onClick={()=>void run('disconnect')}>Confirm disconnect</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setDisconnecting(false)}>Keep setup</Button></div>}
  {link?.phase==='connected'&&!message&&<p>Selected message: <bdi>{selectedHeader.subject}</bdi> · <bdi>{selectedHeader.from}</bdi> · <time dateTime={selectedHeader.received}>{new Date(selectedHeader.received).toLocaleString()}</time></p>}
  {link?.phase==='connected'&&!message&&<><p>Google’s permission can read your mailbox. Oron will open only the one message you explicitly choose here. The message is shown temporarily in this page and is not saved or sent to a model.</p>
   <label className="flex items-start gap-2"><input type="checkbox" checked={consent} disabled={busy} onChange={e=>setConsent(e.target.checked)}/><span>I consent to Oron reading this selected message now.</span></label>
   <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy||!consent} onClick={()=>void run('readContent')}>Read this message</Button>
    {disconnecting?<><Button type="button" variant="outline" disabled={busy} onClick={()=>void run('disconnect')}>Confirm disconnect</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setDisconnecting(false)}>Keep access</Button></>:<Button type="button" variant="outline" disabled={busy} onClick={()=>{clear();setDisconnecting(true);}}>Disconnect message access</Button>}</div>
  </>}
  {message&&<><div aria-label="Selected message" className="grid gap-1"><p><strong>Subject:</strong> <bdi>{message.header.subject}</bdi></p><p><strong>From:</strong> <bdi>{message.header.from}</bdi></p><p><strong>Received:</strong> <time dateTime={message.header.received}>{new Date(message.header.received).toLocaleString()}</time></p></div>
   <div aria-label="Message body" className="max-h-80 overflow-auto whitespace-pre-wrap break-words">{message.body}</div>
   <p role="status">Oron shows this message here temporarily.</p>
   {message.summaryProof&&<>
    <p>To summarize, Oron sends only this selected message’s plain text to OpenAI. The summary is shown temporarily and is not saved.</p>
    {pending==='summarizeContent'&&<p role="status" aria-live="polite">Summarizing this selected message…</p>}
    {!summary&&<>
     <label className="flex items-start gap-2"><input type="checkbox" checked={summaryConsent} disabled={busy} onChange={e=>setSummaryConsent(e.target.checked)}/><span>I consent to sending this selected message’s text to OpenAI for a summary now.</span></label>
     <Button type="button" disabled={busy||!summaryConsent} onClick={()=>void run('summarizeContent')}>{pending==='summarizeContent'?'Summarizing…':'Summarize this message'}</Button>
    </>}
    {summary&&<div aria-label="Selected message summary" className="grid gap-1"><p><strong>Summary:</strong> {summary.summary}</p><p role="status">Source checked <time dateTime={new Date(summary.checkedAt).toISOString()}>{new Date(summary.checkedAt).toLocaleString()}</time></p></div>}
   </>}
   {calendarCapture&&message.calendarProof&&(!calendarReview?<><p>Oron checks this email for event details. You can fill in anything missing, then choose how to add it to your calendar.</p><Button type="button" variant="outline" disabled={busy} onClick={()=>void run('captureCalendar')}>{pending==='captureCalendar'?'Checking this email…':'Review a calendar event from this email'}</Button></>:<StudentCalendarCapture initialGmailReview={calendarReview} googleEvent={googleEvent} onCloseGmailReview={()=>setCalendarReview(undefined)}/>)}
   {message.commitmentProof&&!commitment&&<section aria-label="Private commitment from selected message" className="grid gap-2"><p>Draft a private commitment from this selected message. The sender is source context, not the person in a commitment. Nothing is saved until you review and approve the exact details.</p><Button type="button" variant="outline" disabled={busy} onClick={()=>void run('draftBodyCommitment')}>{pending==='draftBodyCommitment'?'Drafting private commitment…':'Draft private commitment'}</Button></section>}
   {commitment?.phase==='draft'&&<section aria-label="Edit private commitment from selected message" className="grid gap-2"><p>Check the task, person and deadline. The message stays visible only in this selected-message view.</p><p>Source: <bdi>{commitment.header.subject}</bdi> · <bdi>{commitment.header.from}</bdi></p><StudentCommitmentFields fields={commitment.fields} source="" disabled={busy} change={fields=>setCommitment({...commitment,fields})}/><div className="flex flex-wrap gap-2"><Button type="button" disabled={busy||!commitmentReady(commitment.fields)} onClick={()=>void run('reviewBodyCommitment')}>{pending==='reviewBodyCommitment'?'Reviewing private commitment…':'Review private commitment'}</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setCommitment(undefined)}>Cancel draft</Button></div></section>}
   {commitment?.phase==='review'&&<section aria-label="Review private commitment from selected message" className="grid gap-2"><h3>Review private commitment</h3><p>Source: <bdi>{commitment.header.subject}</bdi> · <bdi>{commitment.header.from}</bdi></p><StudentCommitmentFields fields={commitment.fields} source="" disabled change={()=>{}}/><p>This saves only the reviewed commitment and its private source reference. It does not send an email or save the message body.</p><div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void run('confirmBodyCommitment')}>{pending==='confirmBodyCommitment'?'Saving private commitment…':retryCommitmentSave?'Retry same approved save':'Approve and save private commitment'}</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>{setRetryCommitmentSave(false);setCommitment({phase:'draft',header:commitment.header,fields:commitment.fields,draftToken:commitment.draftToken});}}>Edit commitment</Button></div></section>}
   {commitment?.phase==='saved'&&<section aria-label="Saved private commitment" className="grid gap-1"><p role="status">Private commitment saved in Your day.</p><p>{commitment.fields.task} · {commitment.fields.date} at {commitment.fields.time} {commitment.fields.timeZone}</p></section>}
   <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={()=>{clear();onClose();}}>Close message</Button><Button type="button" variant="outline" onClick={()=>{clear();setDisconnecting(true);}}>Disconnect message access</Button></div>
   {disconnecting&&<div><p>Disconnect this workspace’s message access?</p><Button type="button" disabled={busy} onClick={()=>void run('disconnect')}>Confirm disconnect</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setDisconnecting(false)}>Keep access</Button></div>}
  </>}
  {!message&&<Button type="button" variant="outline" onClick={()=>{clear();onClose();}}>Close message selection</Button>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
