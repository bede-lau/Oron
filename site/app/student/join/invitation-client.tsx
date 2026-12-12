"use client";

import {useEffect,useState} from 'react';
import Link from 'next/link';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from '../../oron-shared';

const endpoint='/api/student-workspace/invitation';
const consentVersion='student-workspace-consent-v1';
type InvitationView={status:'pending'|'accepted'|'declined';expiresAt:number;consentVersion:string;features:string[]};
function validInvitation(value:unknown):value is InvitationView{
 if(!value||typeof value!=='object')return false;const row=value as InvitationView;
 return ['pending','accepted','declined'].includes(row.status)&&Number.isFinite(row.expiresAt)&&typeof row.consentVersion==='string'
  &&Array.isArray(row.features)&&row.features.length<=64&&row.features.every(feature=>typeof feature==='string'&&feature.length<=80);
}
function formatTime(value:number){return new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short'}).format(value);}

export default function StudentInvitationClient({email}:{email:string}){
 const [code,setCode]=useState(''),[invitation,setInvitation]=useState<InvitationView|null>(null);
 const [consent,setConsent]=useState(false),[expired,setExpired]=useState(false),[busy,setBusy]=useState(false);
 const [error,setError]=useState(''),[notice,setNotice]=useState('');
 useEffect(()=>{
  if(!invitation||invitation.status!=='pending')return;
  const timer=setTimeout(()=>setExpired(true),Math.max(0,invitation.expiresAt-Date.now()));
  return()=>clearTimeout(timer);
 },[invitation]);
 function editCode(value:string){setCode(value);setInvitation(null);setConsent(false);setExpired(false);setError('');setNotice('');}
 async function submit(operation:'preview'|'accept'|'decline'){
  if(busy)return;
  setBusy(true);setError('');setNotice('');
  try{
   const result=await request<InvitationView>(endpoint,{method:'POST',cache:'no-store',body:JSON.stringify(operation==='accept'?{operation,code:code.trim(),consentVersion}:{operation,code:code.trim()})});
   if(!validInvitation(result))throw new Error('The invitation response could not be verified. Try again.');
   setInvitation(result);setExpired(result.status==='pending'&&result.expiresAt<=Date.now());setConsent(false);
   if(result.status==='accepted'){setCode('');setNotice('You joined the private student workspace.');}
   else if(result.status==='declined'){setCode('');setNotice('This invitation was declined.');}
   else setNotice('Review the workspace details before you choose.');
  }catch(reason){setError(reason instanceof Error?reason.message:'The invitation could not be checked. Try again.');}
  finally{setBusy(false);}
 }
 const pending=invitation?.status==='pending';
 const termsCurrent=invitation?.consentVersion===consentVersion;
 return <main className="mx-auto w-full max-w-2xl space-y-5 px-4 py-10 sm:px-8">
  <Card render={<section/>} className="settings-card space-y-4 p-4" aria-labelledby="student-invitation-title">
   <div className="space-y-1"><h1 id="student-invitation-title" className="text-2xl font-semibold">Join a student workspace</h1><p className="text-sm text-muted-foreground">You are signed in as <strong>{email}</strong>.</p></div>
   <p>Enter the invitation code the workspace owner shared with you. The code is not part of this page’s web address.</p>
   <div className="grid gap-2"><label htmlFor="student-invitation-code" className="font-medium">Invitation code</label><input id="student-invitation-code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={1024} value={code} onChange={event=>editCode(event.target.value)} aria-describedby="student-invitation-code-help"/><p id="student-invitation-code-help" className="text-sm text-muted-foreground">Use the code exactly as provided. It can only be accepted by the account it was issued for.</p></div>
   <Button type="button" disabled={!code.trim()||busy} onClick={()=>void submit('preview')}>{busy?'Checking invitation…':'Review invitation'}</Button>
   {error&&<p role="alert">{error}</p>}
   <div role="status" aria-live="polite" aria-atomic="true">{notice}</div>
  </Card>
  {invitation&&<Card render={<section/>} className="settings-card space-y-4 p-4" aria-labelledby="student-invitation-review-title">
   <div className="space-y-1"><h2 id="student-invitation-review-title" className="text-lg font-semibold">Invitation details</h2>
    {pending&&<p>This invitation expires {formatTime(invitation.expiresAt)}.</p>}
    {invitation.status==='accepted'&&<p role="status">This account has already joined this workspace.</p>}
    {invitation.status==='declined'&&<p role="status">This invitation has already been declined.</p>}
   </div>
   <section aria-labelledby="student-invitation-scope-title" className="space-y-2">
    <h3 id="student-invitation-scope-title" className="font-medium">What this workspace includes</h3>
    <ul className="list-disc space-y-1 pl-5">
     <li>Your journal, memory and chat history are saved in your private student workspace.</li>
     <li>Web chat sends your messages to OpenAI to generate conversational replies.</li>
     <li>Study goals and reminders stay in your student workspace.</li>
     <li>You can start a public watch after reviewing its source and schedule. Telegram alerts require a separate private link and your choice for that watch.</li>
    </ul>
    {invitation.features.length>0&&<div className="space-y-1"><h4 className="text-sm font-medium">Feature permissions in this invitation</h4><ul className="list-disc space-y-1 pl-5">{invitation.features.map((feature,index)=><li key={`${feature}-${index}`}>{feature}</li>)}</ul></div>}
    <p className="text-sm text-muted-foreground">Joining does not connect Google, Gmail, Telegram or any other student account. Optional provider features require separate enrollment and their own connection and consent.</p>
   </section>
   <section aria-labelledby="student-invitation-control-title" className="space-y-2">
    <h3 id="student-invitation-control-title" className="font-medium">Your choice and control</h3>
    <p>You must be an adult to join. Participation is voluntary. The owner can revoke workspace access, and you can leave from Workspace access. Leaving or revocation ends access; saved work remains private, while connected services may need to be set up again.</p>
   </section>
   {pending&&<>
    {!termsCurrent&&<p role="alert">These invitation terms are no longer current. Ask the owner for a fresh invitation.</p>}
    {expired&&<p role="alert">This invitation has expired. Ask the owner for a new code.</p>}
    <label className="flex items-start gap-2"><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)} disabled={busy||expired||!termsCurrent}/><span>I am an adult, and I choose to join this private workspace voluntarily after reviewing what it includes.</span></label>
    <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy||expired||!termsCurrent||!consent} onClick={()=>void submit('accept')}>{busy?'Saving your choice…':'Accept and join'}</Button><Button type="button" variant="outline" disabled={busy||expired} onClick={()=>void submit('decline')}>Decline invitation</Button></div>
   </>}
   {invitation.status==='accepted'&&<Link className="inline-block underline" href="/">Open your student workspace</Link>}
   {invitation.status==='declined'&&<Link className="inline-block underline" href="/">Return to Oron</Link>}
  </Card>}
 </main>;
}
