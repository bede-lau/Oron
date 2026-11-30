"use client";

import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';

type Review={recipient:string;subject:string;sourceSubject:string;body:string;threadId:string;account:string};
type Phase='empty'|'review'|'oauth'|'ready'|'checking'|'verified'|'uncertain'|'rejected';
type State={phase:Phase;revision?:string;review?:Review;draftId?:string;canCheck?:boolean};
const endpoint='/api/student-workspace/gmail-provider-draft';
const post=<T,>(body:object)=>request<T>(endpoint,{method:'POST',cache:'no-store',body:JSON.stringify(body)});

export default function StudentGmailProviderDraft({version,selection}:{version:string;selection:string}){
 const [state,setState]=useState<State>(),[busy,setBusy]=useState(false),[consent,setConsent]=useState(false),[error,setError]=useState('');
 async function action(operation:'status'|'review'|'authorize'|'create'|'check'|'cancel'){
  if(busy)return;
  setBusy(true);setError('');
  try{
   const needsRevision=operation==='authorize'||operation==='create'||operation==='check'||operation==='cancel';
   const data={operation,version,selection,...(needsRevision&&state?.revision?{revision:state.revision}:{})};
   if(operation==='authorize'){
    if(!consent)throw new Error('Choose to authorize Gmail draft access first.');
    const result=await post<{url:string}>(data),url=new URL(result.url);
    if(url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth')throw new Error('Google authorization could not be verified.');
    window.location.assign(url.href);return;
   }
   const result=await post<State>(data);setState(result);setConsent(false);
  }catch(e){
   if(operation==='create')setState({phase:'checking',canCheck:false});
   setError(e instanceof Error?e.message:'Could not complete the Gmail draft request.');
  }finally{setBusy(false);}
 }
 return <section className="grid gap-2 border-t pt-3" aria-label="Create a Gmail draft">
  <h5 className="font-medium">Copy to Gmail Drafts</h5>
  <p>Copy this saved reply to Gmail Drafts for review. Oron requests separate Google permission.</p>
  {!state&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void action('status')}>Check Gmail draft status</Button>}
  {state?.phase==='empty'&&<>
   <p role="status">No Gmail draft is being created. Review the saved reply and exact destination first.</p>
   <Button type="button" disabled={busy} onClick={()=>void action('review')}>Review Gmail draft copy</Button>
  </>}
  {state?.phase==='review'&&state.review&&<>
   <p>Check every detail. Oron will copy these exact details into Gmail Drafts after separate authorization and your final confirmation.</p>
   <dl className="grid gap-1"><dt className="font-medium">To</dt><dd><bdi>{state.review.recipient}</bdi></dd>
    <dt className="font-medium">Subject</dt><dd><bdi>{state.review.subject}</bdi></dd>
    <dt className="font-medium">Replying to</dt><dd><bdi>{state.review.sourceSubject}</bdi></dd>
    <dt className="font-medium">Google account</dt><dd><bdi>{state.review.account}</bdi></dd></dl>
   <pre aria-label="Exact Gmail draft text" className="whitespace-pre-wrap break-words">{state.review.body}</pre>
   <p>Thread: <code>{state.review.threadId}</code></p>
   <p>Google grants compose access, which includes sending. Oron uses it only to create this draft.</p>
   <label className="flex items-start gap-2"><input type="checkbox" checked={consent} disabled={busy} onChange={e=>setConsent(e.target.checked)}/><span>I want to authorize this separate Gmail Drafts permission for this copy.</span></label>
   <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy||!consent} onClick={()=>void action('authorize')}>Authorize Gmail draft access</Button>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void action('cancel')}>Cancel Gmail draft review</Button></div>
  </>}
  {state?.phase==='oauth'&&<>
   <p role="status">Google authorization is being checked. Return to the Inbox and reopen this message, then check Gmail draft status.</p>
   <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={busy} onClick={()=>void action('status')}>Check Gmail draft status</Button>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void action('cancel')}>Cancel Gmail draft review</Button></div>
  </>}
  {state?.phase==='ready'&&state.review&&<>
   <p>Google verified the account ending in <bdi>{state.review.account}</bdi>. Create this exact Gmail draft?</p>
   <dl className="grid gap-1"><dt className="font-medium">To</dt><dd><bdi>{state.review.recipient}</bdi></dd>
    <dt className="font-medium">Subject</dt><dd><bdi>{state.review.subject}</bdi></dd>
    <dt className="font-medium">Replying to</dt><dd><bdi>{state.review.sourceSubject}</bdi></dd></dl>
   <pre aria-label="Confirmed Gmail draft text" className="whitespace-pre-wrap break-words">{state.review.body}</pre>
   <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void action('create')}>Confirm and create Gmail draft</Button>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void action('cancel')}>Cancel</Button></div>
  </>}
  {state?.phase==='checking'&&<>
   <p role="status">Waiting for Gmail to confirm this draft.</p>
   {state.canCheck?<Button type="button" disabled={busy} onClick={()=>void action('check')}>Check original Gmail draft</Button>:
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void action('status')}>Refresh status</Button>}
  </>}
  {state?.phase==='uncertain'&&<>
   <p role="alert">Gmail’s response was inconclusive. {state.canCheck?'Check the original draft again.':'Open Gmail Drafts to see whether it appeared.'}</p>
   {state.canCheck&&<Button type="button" disabled={busy} onClick={()=>void action('check')}>Check original Gmail draft</Button>}
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void action('status')}>Refresh status</Button>
  </>}
  {state?.phase==='verified'&&<>
   <p role="status">Gmail verified your draft. It’s ready to review in Gmail Drafts.</p>
   {state.draftId&&<p>Gmail draft reference: <code>{state.draftId}</code></p>}
  </>}
  {state?.phase==='rejected'&&<>
   <p role="alert">The draft could not be created. Your private reply is still saved in Oron.</p>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void action('review')}>Review Gmail draft copy</Button>
  </>}
  {busy&&<p role="status">Checking Gmail draft…</p>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
