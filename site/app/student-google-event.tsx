"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';

type Fields={title:string;location:string;zone:string;start:string;end:string;allDay?:boolean};
type State={phase:'empty'|'review'|'oauth'|'exchange'|'ready'|'checking'|'verified'|'rejected';version?:string;fields?:Fields;eventId?:string;verifiedAt?:number;source?:'group-plan'|'capture'};
const api='/api/student-workspace/google-event';
const post=<T,>(body:object)=>request<T>(api,{method:'POST',body:JSON.stringify(body)});
function captureTime(value:string,zone:string){return new Intl.DateTimeFormat(undefined,{dateStyle:'long',timeStyle:'long',timeZone:zone}).format(new Date(value));}
export default function StudentGoogleEvent({readVersion,account}:{readVersion:string;account:string}){
 const [state,setState]=useState<State>(),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[closing,setClosing]=useState(false),[error,setError]=useState('');
 const [fields,setFields]=useState<Fields>({title:'',location:'',zone:'UTC',start:'',end:''});
 const heading=useRef<HTMLHeadingElement>(null),reload=useRef(0),focusCapture=useRef(false);
 const fromGroup=state?.source==='group-plan';
 useEffect(()=>{
  let mounted=true;const id=++reload.current;
  void request<State>(api).then(result=>{if(mounted&&reload.current===id)setState(result);}).catch(e=>{if(mounted&&reload.current===id)setError(e instanceof Error?e.message:'Could not load your event review.');});
  const captureReviewed=()=>{
   const next=++reload.current;focusCapture.current=true;setState(undefined);setEditing(false);setError('');
   void request<State>(api).then(result=>{if(mounted&&reload.current===next)setState(result);}).catch(e=>{if(mounted&&reload.current===next){focusCapture.current=false;setError(e instanceof Error?e.message:'Could not refresh the captured event review.');}});
  };
  window.addEventListener('oron-student-google-event-capture-reviewed',captureReviewed);
  return ()=>{mounted=false;window.removeEventListener('oron-student-google-event-capture-reviewed',captureReviewed);};
 },[readVersion]);
 useEffect(()=>{if(focusCapture.current&&state?.source==='capture'&&state.phase==='review'){focusCapture.current=false;heading.current?.focus();}},[state]);
 function edit(){
  setFields(state?.fields&&state.phase!=='verified'&&!fromGroup?state.fields:{title:'',location:'',start:'',end:'',zone:Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'});
  setError('');setEditing(true);
 }
 async function action(operation:string){
  setBusy(true);setError('');
  try{
   const body={operation,readVersion,version:state?.version??null,...(operation==='review'?{fields}:{})};
   if(operation==='authorize'){const r=await post<{url:string}>(body);window.location.assign(r.url);return;}
   setState(await post<State>(body));setEditing(false);setClosing(false);
  }catch(e){
   setError(e instanceof Error?e.message:'Could not complete this event action.');
   try{setState(await request<State>(api));}catch{setState(undefined);}
  }finally{setBusy(false);}
 }
 return <section className="space-y-2 border-t pt-3" aria-label="Create a Google Calendar event">
  <h3 ref={heading} tabIndex={-1} className="font-semibold">Create one event</h3>
  {state&&(state.phase==='empty'||state.phase==='verified'||state.phase==='rejected')&&!editing&&<Button variant="outline" disabled={busy} onClick={edit}>New calendar event</Button>}
  {editing&&<form className="space-y-2" onSubmit={e=>{e.preventDefault();void action('review');}}>
   {(['title','start','end','zone','location'] as const).map(key=><label key={key} className="block">{({title:'Event title',start:'Local start',end:'Local end',zone:'Event time zone',location:'Location (optional)'})[key]} <input required={key!=='location'} disabled={busy} type={key==='start'||key==='end'?'datetime-local':'text'} value={fields[key]} onChange={e=>setFields({...fields,[key]:e.target.value})}/></label>)}
   <Button disabled={busy} type="submit">Review event details</Button>
   <Button disabled={busy} type="button" variant="outline" onClick={()=>setEditing(false)}>Close editor</Button>
  </form>}
  {state?.fields&&!editing&&<div className="space-y-1"><p><strong>{state.fields.title}</strong></p>
   {state.fields.allDay?<p>{state.fields.start} through {state.fields.end} (end date exclusive) · All day</p>:state.source==='capture'?<p>{captureTime(state.fields.start,state.fields.zone)} to {captureTime(state.fields.end,state.fields.zone)} · {state.fields.zone}</p>:<p>{state.fields.start.replace('T',' ')} to {state.fields.end.replace('T',' ')} · {state.fields.zone}</p>}
   {state.fields.location&&<p>{state.fields.location}</p>}
   {fromGroup&&<p>Private copy of an agreed group plan</p>}
   <p>Primary calendar · Account ending in {account} · Private visibility · No guests or alerts</p></div>}
  {!editing&&state&&(state.phase==='review'||state.phase==='oauth')&&<>
   <p>Google will ask for permission to edit events on calendars you own. Oron uses this permission for the event shown here. No event is written during review or authorization; you’ll confirm again before it is created.</p>
   <Button disabled={busy} onClick={()=>void action('authorize')}>Authorize this event with Google</Button>
   {!fromGroup&&state.source!=='capture'&&<Button disabled={busy} variant="outline" onClick={edit}>Edit details</Button>}</>}
  {!editing&&state?.phase==='ready'&&<>
   <p>Google verified the connected account. Create this event with the details shown above?</p>
   <Button disabled={busy} onClick={()=>void action('create')}>Confirm and create event</Button>
   {!fromGroup&&state.source!=='capture'&&<Button disabled={busy} variant="outline" onClick={edit}>Edit details</Button>}</>}
  {!editing&&fromGroup&&(state.phase==='review'||state.phase==='oauth'||state.phase==='ready')&&
   <p>To change the details, cancel this review and update the plan on the group board.</p>}
  {!editing&&state?.source==='capture'&&(state.phase==='review'||state.phase==='oauth'||state.phase==='ready')&&
   <p>To change these details, cancel this Google review, then edit the original event in calendar capture.</p>}
  {state?.phase==='exchange'&&<p>Google authorization is being checked. Reload the calendar controls in a moment.</p>}
  {state?.phase==='checking'&&<><p>Creation is unverified. The event may already be on your calendar. Checking looks up the original event without sending another create request.</p>
   <Button disabled={busy} onClick={()=>void action('check')}>Check original event</Button>
   {closing?<><p>Check your Google calendar first. Closing this review only clears the local record. An event created by the original request stays on Google.</p>
    <Button disabled={busy} variant="outline" onClick={()=>void action('closeUnverified')}>I checked Google, close this review</Button></>:
    <Button disabled={busy} variant="outline" onClick={()=>setClosing(true)}>Close unverified review</Button>}</>}
  {state?.phase==='rejected'&&!editing&&<p role="status">{fromGroup?'This private copy could not be added. Return to your group to review the current plan.':'Google declined the creation request. Review the details and authorize a new request to try again.'}</p>}
  {state?.phase==='verified'&&!editing&&<><p role="status">Created and verified in your primary Google Calendar</p>
   <details><summary>Google verification receipt</summary><p>Event ID <code>{state.eventId}</code></p>{state.verifiedAt&&<p>Checked {new Date(state.verifiedAt).toLocaleString()}</p>}</details></>}
  {!editing&&state&&['review','oauth','exchange','ready'].includes(state.phase)&&<Button disabled={busy} variant="outline" onClick={()=>void action('discard')}>Cancel event review</Button>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
