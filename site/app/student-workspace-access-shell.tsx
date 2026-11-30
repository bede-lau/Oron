"use client";

import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/self-access';
type Review={status:'review';token:string;expires:number};

export default function StudentWorkspaceAccessShell({scope,children}:{scope:string;children:ReactNode}){
 const [review,setReview]=useState<Review>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[left,setLeft]=useState(false);
 const [refreshAvailable,setRefreshAvailable]=useState(false);
 const receipt=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{
  if(typeof BroadcastChannel!=='function')return;
  const channel=new BroadcastChannel('oron-student-workspace-access');
  channel.onmessage=event=>{
   const message=event.data as {scope?:unknown}|null;
   if(message&&message.scope===scope){setReview(undefined);setLeft(true);}
  };
  return()=>channel.close();
 },[scope]);
 useEffect(()=>{
  if(!review)return;
  const timer=setTimeout(()=>{
   setReview(undefined);setError('The leave review expired. Open a new review.');
  },Math.max(0,review.expires-Date.now()));
  return ()=>clearTimeout(timer);
 },[review]);
 useEffect(()=>{if(left)receipt.current?.focus();},[left]);
 async function startReview(){
  if(busy)return;
  setBusy(true);setError('');
  try{
   const result=await request<Review>(endpoint,{method:'POST',cache:'no-store',body:JSON.stringify({operation:'review'})});
   if(result.status!=='review'||typeof result.token!=='string'||!Number.isFinite(result.expires)||result.expires<=Date.now())throw new Error('The leave review could not be confirmed.');
   setReview(result);setRefreshAvailable(false);
  }catch(e){setError(e instanceof Error?e.message:'Could not review workspace access.');}
  finally{setBusy(false);}
 }
 function cancelReview(){setReview(undefined);setError('');}
 async function confirmLeave(){
  if(busy||!review)return;
  setBusy(true);setError('');
  try{
   const result=await request<{status:string}>(endpoint,{method:'POST',cache:'no-store',body:JSON.stringify({operation:'leave',token:review.token})});
   if(result.status!=='left')throw new Error('The leave request was not confirmed. Check workspace access before trying again.');
   setReview(undefined);setLeft(true);
   if(typeof BroadcastChannel==='function'){
    const channel=new BroadcastChannel('oron-student-workspace-access');channel.postMessage({scope});channel.close();
   }
  }catch(e){setReview(undefined);setRefreshAvailable(true);setError(e instanceof Error?e.message:'Could not confirm leaving this workspace. Check access before trying again.');}
  finally{setBusy(false);}
 }
 if(left)return <section className="space-y-2" aria-label="Workspace access ended">
  <h1 ref={receipt} tabIndex={-1} className="text-2xl font-semibold">Workspace access ended</h1>
  <p role="status">Your access to this student workspace has been withdrawn. Contact the Site owner if you want access restored.</p>
 </section>;
 return <>
  {children}
  <section aria-label="Workspace access">
   <details className="rounded-lg border p-4">
    <summary className="cursor-pointer font-semibold">Workspace access</summary>
    <div className="mt-3 grid gap-3">
     <p>Leaving withdraws your access to this student workspace. The Site owner can restore your access to saved work. Linked Google, Gmail, Telegram and other connections must be set up again. Membership in shared groups remains unchanged.</p>
     {!review?<Button type="button" variant="outline" disabled={busy} onClick={()=>void startReview()}>Leave this workspace</Button>:
      <section className="grid gap-2" aria-label="Review leaving workspace">
       <p>Confirm to close your private workspace. Saved work and shared group memberships stay in place.</p>
       <p>Review expires <time dateTime={new Date(review.expires).toISOString()}>{new Date(review.expires).toLocaleString()}</time>.</p>
       <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void confirmLeave()}>Confirm leave workspace</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={cancelReview}>Cancel</Button></div>
      </section>}
     {busy&&<p role="status">Updating workspace access…</p>}
     {error&&<div className="space-y-2"><p role="alert">{error}</p>{refreshAvailable&&<Button type="button" variant="outline" onClick={()=>window.location.reload()}>Refresh workspace access</Button>}</div>}
    </div>
   </details>
  </section>
 </>;
}
