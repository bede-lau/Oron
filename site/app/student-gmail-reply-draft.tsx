"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';
import type {MailHeader} from '@/lib/oron/student-gmail';

const path='/api/student-workspace/gmail';
const post=<T,>(body:object)=>request<T>(path,{method:'POST',body:JSON.stringify(body)});
type ReplyReview={header:MailHeader;body:string;token:string};
function Header({value}:{value:MailHeader}){
 return <p><span>Source only:</span> <bdi>{value.from}</bdi> · <bdi>{value.subject}</bdi> · <time dateTime={value.received}>{new Date(value.received).toLocaleString()}</time></p>;
}

export function GmailReplyDraft({selection,version}:{selection:string;version:string}){
 const [expanded,setExpanded]=useState(false),[body,setBody]=useState(''),[savedBody,setSavedBody]=useState<string|null>(null);
 const [review,setReview]=useState<ReplyReview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const serial=useRef(0),busyRef=useRef(false);
 useEffect(()=>{
  const invalidate=()=>{serial.current++;};
  const clear=()=>{invalidate();busyRef.current=false;setExpanded(false);setBody('');setSavedBody(null);setReview(null);setBusy(false);setError('');setNotice('');};
  const updates=typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed:'+path):null;
  if(updates)updates.onmessage=clear;
  document.addEventListener('visibilitychange',clear);window.addEventListener('oron-student-gmail-changed',clear);
  return ()=>{invalidate();updates?.close();document.removeEventListener('visibilitychange',clear);window.removeEventListener('oron-student-gmail-changed',clear);};
 },[selection,version]);
 async function run(operation:'openReplyDraft'|'reviewReplyDraft'|'confirmReplyDraft'|'cancelReplyDraft',returnToEditor=false){
  if(busyRef.current)return;
  const id=++serial.current;busyRef.current=true;setBusy(true);setError('');setNotice('');
  try{
   if(operation==='openReplyDraft'){
    const result=await post<{body:string|null}>({operation,version,selection});
    if(serial.current!==id)return;
    const value=result.body;setSavedBody(value);setBody(value??'');setReview(null);setExpanded(true);
   }else if(operation==='reviewReplyDraft'){
    const result=await post<ReplyReview>({operation,version,selection,body});
    if(serial.current===id)setReview(result);
   }else if(operation==='confirmReplyDraft'){
    if(!review)return;
    const result=await post<{saved:true;body:string}>({operation,version,token:review.token,confirmed:true});
    if(serial.current===id){setSavedBody(result.body);setBody(result.body);setReview(null);setExpanded(false);setNotice('Private reply draft saved in Oron. Nothing was sent to Gmail.');}
   }else{
    if(!review)return;
    const result=await post<{cancelled?:true;saved?:true;body?:string}>({operation,version,token:review.token});
    if(serial.current===id){if(result.saved){setSavedBody(result.body??null);setBody(result.body??'');setNotice('The save completed before cancellation. Your private reply draft is saved in Oron.');setReview(null);setExpanded(false);}else if(returnToEditor){setReview(null);setNotice('Review closed. The text is still an unsaved private edit.');}else{setBody(savedBody??'');setReview(null);setExpanded(false);setNotice(savedBody===null?'Edit cancelled. No reply draft was saved.':'Edit cancelled. Your last saved reply draft is unchanged.');}}
   }
  }catch(e){if(serial.current===id)setError(e instanceof Error?e.message:'Could not complete this private reply draft.');}
  finally{if(serial.current===id){busyRef.current=false;setBusy(false);}}
 }
 async function copy(){
  setError('');setNotice('');
  try{await navigator.clipboard.writeText(body);setNotice('Reply text copied.');}
  catch{setError('Could not copy the reply text. Check clipboard access and try again.');}
 }
 if(!expanded)return <div className="mt-2 grid gap-1">
  <Button type="button" variant="outline" disabled={busy} onClick={()=>void run('openReplyDraft')}>Open private reply draft</Button>
  {savedBody!==null&&<p role="status">A private reply draft is saved in Oron.</p>}
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 </div>;
 return <section className="mt-2 grid gap-2" aria-label="Private Gmail reply draft">
  <h4 className="font-medium">Private reply draft</h4>
  {review&&<><Header value={review.header}/><p>The sender and subject above identify the source only. Save this text privately in Oron. The review expires. It will not send or write anything to Gmail.</p><pre aria-label="Reviewed reply text" className="whitespace-pre-wrap">{review.body}</pre></>}
  <label className="grid gap-1">Edit your reply draft<textarea aria-label="Edit your reply draft" maxLength={4000} rows={5} value={body} disabled={busy||!!review} onChange={e=>{setBody(e.target.value);setNotice('');}}/></label>
  <p>{body.length}/4000 characters. This text is not saved until you explicitly save it in Oron.</p>
  {review?<><Button type="button" disabled={busy} onClick={()=>void run('confirmReplyDraft')}>Save private reply draft</Button>
   <Button type="button" variant="outline" disabled={busy||!body} onClick={()=>void copy()}>Copy reply text</Button>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void run('cancelReplyDraft',true)}>Edit reply draft</Button>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void run('cancelReplyDraft')}>Cancel edit</Button></>:
   <><Button type="button" disabled={busy||!body.trim()} onClick={()=>void run('reviewReplyDraft')}>Review private reply</Button>
    <Button type="button" variant="outline" disabled={busy||!body} onClick={()=>void copy()}>Copy reply text</Button>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>{setBody(savedBody??'');setExpanded(false);setError('');setNotice(savedBody===null?'Edit cancelled. No reply draft was saved.':'Edit cancelled. Your last saved reply draft is unchanged.');}}>Cancel edit</Button></>}
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 </section>;
}
