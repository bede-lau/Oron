"use client";

import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';

type Participant={tubeTimetable?:boolean;grocery?:boolean;actor:string;active:boolean;canRestore?:boolean;generation:string|null;studyGoals:boolean;telegram:boolean;publicWatches?:boolean;healthImport?:boolean;spendingLedger?:boolean;calendarCapture?:boolean};
type Roster={participants:Participant[]};
const endpoint='/api/student-workspace-access';
const invitationsEndpoint='/api/student-invitations';
type Invitation={id:string;email:string;status:'pending'|'accepted'|'declined'|'cancelled'|'expired'|'superseded';expiresAt:number;actor?:string};
type InvitationList={invitations:Invitation[]};
type CreatedInvitation={invitation:Invitation;code:string};
function validInvitation(value:unknown):value is Invitation{
 if(!value||typeof value!=='object')return false;const row=value as Invitation;
 return typeof row.id==='string'&&typeof row.email==='string'&&['pending','accepted','declined','cancelled','expired','superseded'].includes(row.status)&&Number.isFinite(row.expiresAt)
  &&(row.actor===undefined||typeof row.actor==='string');
}
function formatTime(value:number){return new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short'}).format(value);}

export default function StudentAccess(){
 const [roster,setRoster]=useState<Participant[]>([]);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const [invitations,setInvitations]=useState<Invitation[]>([]),[invitationError,setInvitationError]=useState(''),[invitationsLoading,setInvitationsLoading]=useState(true);
 const [email,setEmail]=useState(''),[created,setCreated]=useState<CreatedInvitation|null>(null),[copyMessage,setCopyMessage]=useState('');
 const [invitationBusy,setInvitationBusy]=useState(false);
 useEffect(()=>{
  const controller=new AbortController();
  request<Roster>(endpoint,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted)setRoster(data.participants);})
   .catch(()=>{if(!controller.signal.aborted)setError('Student access settings are unavailable.');});
  request<InvitationList>(invitationsEndpoint,{signal:controller.signal}).then(data=>{
   if(!controller.signal.aborted&&Array.isArray(data.invitations)&&data.invitations.every(validInvitation))setInvitations(data.invitations);
   else if(!controller.signal.aborted)setInvitationError('Invitation list could not be verified. Refresh it before making a change.');
  }).catch(()=>{if(!controller.signal.aborted)setInvitationError('Invitation settings are unavailable.');})
   .finally(()=>{if(!controller.signal.aborted)setInvitationsLoading(false);});
  return ()=>controller.abort();
 },[]);
 async function change(person:Participant){
  if(busy)return;
  setBusy(true);setError('');
  try{
   const next=await request<Roster>(endpoint,{method:'POST',body:JSON.stringify({actor:person.actor,generation:person.generation,active:!person.active})});
   setRoster(next.participants);
  }catch{
   setError('The access change could not be confirmed. Check the current status before trying again.');
   try{setRoster((await request<Roster>(endpoint)).participants);}catch{/* Preserve the previously displayed roster. */}
  }finally{setBusy(false);}
 }
 async function refreshInvitations(){
  setInvitationError('');
  try{const data=await request<InvitationList>(invitationsEndpoint,{cache:'no-store'});if(!Array.isArray(data.invitations)||!data.invitations.every(validInvitation))throw new Error();setInvitations(data.invitations);}
  catch{setInvitationError('Invitation list could not be refreshed. Check the current status before trying again.');}
 }
 async function createInvitation(event:React.FormEvent<HTMLFormElement>){
  event.preventDefault();if(invitationBusy)return;
  setInvitationBusy(true);setInvitationError('');setCopyMessage('');setCreated(null);
  try{
   const result=await request<CreatedInvitation>(invitationsEndpoint,{method:'POST',body:JSON.stringify({operation:'create',email:email.trim()})});
   if(!validInvitation(result.invitation)||typeof result.code!=='string'||!result.code)throw new Error('The invitation response could not be verified.');
   setCreated(result);setEmail('');
   const list=await request<InvitationList>(invitationsEndpoint,{cache:'no-store'});
   if(!Array.isArray(list.invitations)||!list.invitations.every(validInvitation))throw new Error('The invitation was created, but its status list could not be verified.');
   setInvitations(list.invitations);
  }catch(reason){setInvitationError(reason instanceof Error?reason.message:'The invitation could not be created. Try again.');}
  finally{setInvitationBusy(false);}
 }
 async function cancelInvitation(invitation:Invitation){
  if(invitationBusy||invitation.status!=='pending')return;
  setInvitationBusy(true);setInvitationError('');setCopyMessage('');
  try{
   const result=await request<{invitation:Invitation}>(invitationsEndpoint,{method:'POST',body:JSON.stringify({operation:'cancel',id:invitation.id})});
   if(!validInvitation(result.invitation))throw new Error('The cancellation response could not be verified.');
   setInvitations(current=>current.map(item=>item.id===result.invitation.id?result.invitation:item));
  }catch(reason){await refreshInvitations();setInvitationError(reason instanceof Error?reason.message:'The invitation could not be cancelled. Check its status.');}
  finally{setInvitationBusy(false);}
 }
 async function copyCode(){
  if(!created)return;
  try{if(!navigator.clipboard?.writeText)throw new Error();await navigator.clipboard.writeText(created.code);setCopyMessage('Invitation code copied. Share it manually with the student.');}
  catch{setCopyMessage('Clipboard access is unavailable. Select the invitation code and copy it manually.');}
 }
 const acceptedEmails=new Map(invitations.filter(invitation=>invitation.status==='accepted'&&invitation.actor).map(invitation=>[invitation.actor!,invitation.email]));
 return <div className="grid gap-3">
  {(roster.length>0||error)&&<Card className="space-y-3 p-4">
   <h3 className="font-semibold">Student workspace access</h3>
   {roster.length>0&&<p className="text-sm">Manage the private features listed for each student. Restoring access lets the student reopen saved work unless they chose to leave.</p>}
   {roster.map(person=><div key={person.actor} className="flex flex-wrap items-center justify-between gap-2">
    <span>{acceptedEmails.get(person.actor)??person.actor} · {person.telegram?'Journal, study goals and private Telegram':person.studyGoals?'Journal and in-app study goals':'Journal'}{person.publicWatches?', public watches':''}{person.healthImport?', Apple Health import':''}{person.spendingLedger?', spending ledger':''}{person.calendarCapture?', attachment calendar files':''}{person.grocery?', reviewed grocery basket':''}{person.tubeTimetable?', direct Tube timetable':''} · {person.active?'Active':person.canRestore===false?'Left voluntarily':'Revoked'}</span>
    {person.active?<Button type="button" variant="outline" disabled={busy} aria-label={'Revoke '+person.actor} onClick={()=>void change(person)}>Revoke access</Button>
     :person.canRestore===false?<p className="text-sm text-muted-foreground">This student withdrew consent. They can join again with a new invitation.</p>
     :<Button type="button" variant="outline" disabled={busy} aria-label={'Restore '+person.actor} onClick={()=>void change(person)}>Restore access</Button>}
   </div>)}
   {error&&<p role="alert">{error}</p>}
  </Card>}
  <Card className="space-y-3 p-4" aria-labelledby="student-invitations-title">
   <h3 id="student-invitations-title" className="font-semibold">Invite a student</h3>
   <p className="text-sm">Enter the student’s signed-in email. The student must open <a className="underline" href="/student/join">/student/join</a>, enter the code, review the scope and accept voluntarily. Share the code yourself; Oron will not send it.</p>
   <form className="grid gap-2 sm:grid-cols-[1fr_auto]" onSubmit={event=>void createInvitation(event)}>
    <label htmlFor="student-invite-email" className="sr-only">Student email address</label>
    <input id="student-invite-email" type="email" name="email" autoComplete="email" maxLength={254} required value={email} onChange={event=>setEmail(event.target.value)} placeholder="student@example.com"/>
    <Button type="submit" disabled={invitationBusy||!email.trim()}>{invitationBusy?'Working…':'Create invitation'}</Button>
   </form>
   {created&&<section aria-label="New student invitation" className="grid gap-2 rounded-lg border p-3">
    <h4 className="font-medium">Invitation code for {created.invitation.email}</h4>
    <p className="text-sm">This code is shown once. Copy it and share it manually with the student, along with the join page above. Do not put the code in a URL.</p>
    <label htmlFor="student-invitation-code" className="text-sm font-medium">Invitation code</label>
    <input id="student-invitation-code" readOnly value={created.code} autoComplete="off" spellCheck={false}/>
    <Button type="button" variant="outline" disabled={invitationBusy} onClick={()=>void copyCode()}>Copy invitation code</Button>
    {copyMessage&&<p role="status">{copyMessage}</p>}
   </section>}
   {invitationError&&<div className="space-y-2"><p role="alert">{invitationError}</p><Button type="button" variant="outline" disabled={invitationBusy} onClick={()=>void refreshInvitations()}>Refresh invitations</Button></div>}
   {invitationsLoading?<p role="status">Loading invitation status…</p>:invitations.length>0?<section aria-label="Student invitations" className="space-y-2"><h4 className="font-medium">Invitation status</h4><ul className="grid gap-2">{invitations.map(invitation=><li key={invitation.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
    <span>{invitation.email} · {invitation.status==='superseded'?'replaced':invitation.status}{invitation.status==='pending'?` · expires ${formatTime(invitation.expiresAt)}`:''}</span>
    {invitation.status==='pending'&&<Button type="button" variant="outline" disabled={invitationBusy} onClick={()=>void cancelInvitation(invitation)}>Cancel invitation for {invitation.email}</Button>}
   </li>)}</ul></section>:invitationError?null:<p className="text-sm text-muted-foreground">No invitations yet.</p>}
  </Card>
 </div>;
}
