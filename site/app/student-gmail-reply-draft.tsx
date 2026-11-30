"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';
import type {MailHeader} from '@/lib/oron/student-gmail';
import StudentGmailProviderDraft from './student-gmail-provider-draft';

const path='/api/student-workspace/gmail';
const post=<T,>(body:object,signal?:AbortSignal)=>request<T>(path,{method:'POST',body:JSON.stringify(body),signal});
type ReplyReview={header:MailHeader;body:string;token:string};
function Header({value}:{value:MailHeader}){
 return <p><span>Source only:</span> <bdi>{value.from}</bdi> · <bdi>{value.subject}</bdi> · <time dateTime={value.received}>{new Date(value.received).toLocaleString()}</time></p>;
}

export function GmailReplyDraft({selection,version}:{selection:string;version:string}){
 const [expanded,setExpanded]=useState(false),[body,setBody]=useState(''),[savedBody,setSavedBody]=useState<string|null>(null);
 const [providerDraftEnabled,setProviderDraftEnabled]=useState(false);
 const [review,setReview]=useState<ReplyReview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [suggestionEnabled,setSuggestionEnabled]=useState(false),[instructions,setInstructions]=useState(''),[context,setContext]=useState('');
 const [suggestion,setSuggestion]=useState(''),[suggestionBusy,setSuggestionBusy]=useState(false);
 const serial=useRef(0),busyRef=useRef(false),suggestionSerial=useRef(0),suggestionBusyRef=useRef(false),suggestionAbort=useRef<AbortController|null>(null),inputsRef=useRef({instructions:'',context:''});
 useEffect(()=>{
  const invalidate=()=>{serial.current++;};
  const invalidateSuggestion=()=>{suggestionSerial.current++;suggestionAbort.current?.abort();suggestionAbort.current=null;};
  const clear=()=>{invalidate();invalidateSuggestion();busyRef.current=false;suggestionBusyRef.current=false;inputsRef.current={instructions:'',context:''};setExpanded(false);setBody('');setSavedBody(null);setProviderDraftEnabled(false);setReview(null);setSuggestionEnabled(false);setInstructions('');setContext('');setSuggestion('');setBusy(false);setSuggestionBusy(false);setError('');setNotice('');};
  const updates=typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed:'+path):null;
  if(updates)updates.onmessage=clear;
  document.addEventListener('visibilitychange',clear);window.addEventListener('oron-student-gmail-changed',clear);
  return ()=>{invalidate();invalidateSuggestion();updates?.close();document.removeEventListener('visibilitychange',clear);window.removeEventListener('oron-student-gmail-changed',clear);};
 },[selection,version]);
 async function run(operation:'openReplyDraft'|'reviewReplyDraft'|'confirmReplyDraft'|'cancelReplyDraft',returnToEditor=false){
  if(busyRef.current)return;
  if(operation==='reviewReplyDraft')resetSuggestion();
  const id=++serial.current;busyRef.current=true;setBusy(true);setError('');setNotice('');
  try{
   if(operation==='openReplyDraft'){
    const result=await post<{body:string|null;suggestionEnabled?:boolean;providerDraftEnabled?:boolean}>({operation,version,selection});
    if(serial.current!==id)return;
    const value=result.body;setSavedBody(value);setBody(value??'');setSuggestionEnabled(result.suggestionEnabled===true);setProviderDraftEnabled(result.providerDraftEnabled===true);setReview(null);setExpanded(true);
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
 function stopSuggestion(){
  suggestionSerial.current++;suggestionAbort.current?.abort();suggestionAbort.current=null;suggestionBusyRef.current=false;setSuggestionBusy(false);
 }
 function resetSuggestion(){
  stopSuggestion();inputsRef.current={instructions:'',context:''};setInstructions('');setContext('');setSuggestion('');
 }
 function changeSuggestionInput(next:{instructions?:string;context?:string}){
  const value={...inputsRef.current,...next};inputsRef.current=value;setInstructions(value.instructions);setContext(value.context);
  if(suggestionBusyRef.current){stopSuggestion();setNotice('Inputs changed. The earlier suggestion was cancelled.');}
  setSuggestion('');
 }
 async function generateSuggestion(){
  const supplied=inputsRef.current;
  if(suggestionBusyRef.current||!supplied.instructions.trim())return;
  const id=++suggestionSerial.current,controller=new AbortController();suggestionAbort.current=controller;suggestionBusyRef.current=true;setSuggestionBusy(true);setError('');setNotice('');setSuggestion('');
  try{
   const result=await post<{body:string}>({operation:'suggestReplyDraft',version,selection,instructions:supplied.instructions,...(supplied.context.trim()?{context:supplied.context}:{}),consent:'generate'},controller.signal);
   if(suggestionSerial.current===id&&inputsRef.current.instructions===supplied.instructions&&inputsRef.current.context===supplied.context)setSuggestion(result.body);
  }catch(e){if(suggestionSerial.current===id)setError(e instanceof Error?e.message:'Could not generate a reply suggestion.');}
  finally{if(suggestionSerial.current===id){suggestionAbort.current=null;suggestionBusyRef.current=false;setSuggestionBusy(false);}}
 }
 function cancelSuggestion(){
  if(!suggestionBusyRef.current)return;stopSuggestion();setError('');setNotice('Suggestion cancelled. Your reply draft is unchanged.');
 }
 async function copy(){
  setError('');setNotice('');
  try{await navigator.clipboard.writeText(body);setNotice('Reply text copied.');}
  catch{setError('Could not copy the reply text. Check clipboard access and try again.');}
 }
 if(!expanded)return <div className="mt-2 grid gap-1">
  <Button type="button" variant="outline" disabled={busy} onClick={()=>void run('openReplyDraft')}>Open private reply draft</Button>
  {providerDraftEnabled&&savedBody!==null&&<StudentGmailProviderDraft key={selection+version} version={version} selection={selection}/>}
  {savedBody!==null&&<p role="status">A private reply draft is saved in Oron.</p>}
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 </div>;
 return <section className="mt-2 grid gap-2" aria-label="Private Gmail reply draft">
  <h4 className="font-medium">Private reply draft</h4>
  {review&&<><Header value={review.header}/><p>The sender and subject above identify the source only. Save this text privately in Oron. The review expires. It will not send or write anything to Gmail.</p><pre aria-label="Reviewed reply text" className="whitespace-pre-wrap">{review.body}</pre></>}
  <label className="grid gap-1">Edit your reply draft<textarea aria-label="Edit your reply draft" maxLength={4000} rows={5} value={body} disabled={busy||!!review} onChange={e=>{setBody(e.target.value);setNotice('');}}/></label>
  <p>{body.length}/4000 characters. This text is not saved until you explicitly save it in Oron.</p>
  {suggestionEnabled&&!review&&<section className="grid gap-2" aria-label="Assisted reply suggestion">
   <h5 className="font-medium">Get a reply suggestion</h5>
   <p>Only the instructions and optional excerpt you enter here are sent to OpenAI. The selected email header, message body, saved draft and other messages are not included. Inserting a suggestion changes this editor only; saving still needs your review.</p>
   <label className="grid gap-1">What should the reply say?<textarea aria-label="Reply suggestion instructions" maxLength={2000} rows={3} value={instructions} disabled={busy} onChange={e=>changeSuggestionInput({instructions:e.target.value})}/></label>
   <label className="grid gap-1">Optional excerpt or context<textarea aria-label="Optional reply suggestion context" maxLength={4000} rows={3} value={context} disabled={busy} onChange={e=>changeSuggestionInput({context:e.target.value})}/></label>
   <div className="flex flex-wrap gap-2"><Button type="button" disabled={suggestionBusy||busy||!instructions.trim()} onClick={()=>void generateSuggestion()}>Generate reply suggestion</Button>
    {suggestionBusy&&<Button type="button" variant="outline" onClick={cancelSuggestion}>Cancel suggestion</Button>}</div>
   {suggestion&&<div className="grid gap-2" aria-label="Generated reply suggestion">
    <label className="grid gap-1">Edit generated suggestion<textarea aria-label="Edit generated reply suggestion" maxLength={4000} rows={5} value={suggestion} disabled={busy} onChange={e=>setSuggestion(e.target.value)}/></label>
    <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy||!suggestion.trim()} onClick={()=>{setBody(suggestion);setSuggestion('');setNotice('Suggestion inserted into your reply draft. Review and save it explicitly when ready.');}}>Use suggestion in reply draft</Button>
     <Button type="button" variant="outline" disabled={busy} onClick={()=>setSuggestion('')}>Dismiss suggestion</Button></div>
   </div>}
  </section>}
  {review?<><Button type="button" disabled={busy} onClick={()=>void run('confirmReplyDraft')}>Save private reply draft</Button>
   <Button type="button" variant="outline" disabled={busy||!body} onClick={()=>void copy()}>Copy reply text</Button>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void run('cancelReplyDraft',true)}>Edit reply draft</Button>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void run('cancelReplyDraft')}>Cancel edit</Button></>:
   <><Button type="button" disabled={busy||!body.trim()} onClick={()=>void run('reviewReplyDraft')}>Review private reply</Button>
    <Button type="button" variant="outline" disabled={busy||!body} onClick={()=>void copy()}>Copy reply text</Button>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>{resetSuggestion();setSuggestionEnabled(false);setBody(savedBody??'');setExpanded(false);setError('');setNotice(savedBody===null?'Edit cancelled. No reply draft was saved.':'Edit cancelled. Your last saved reply draft is unchanged.');}}>Cancel edit</Button></>}
  {providerDraftEnabled&&savedBody!==null&&!review&&body===savedBody&&<StudentGmailProviderDraft key={selection+version} version={version} selection={selection}/>}
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 </section>;
}
