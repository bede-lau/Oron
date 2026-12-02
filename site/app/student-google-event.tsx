"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';

type Fields={title:string;location:string;zone:string;start:string;end:string;allDay?:boolean};
type Move={previous:{start:string;end:string;zone:string}};
type State={phase:'empty'|'review'|'oauth'|'exchange'|'ready'|'checking'|'verified'|'rejected'|'cancelled';version?:string;fields?:Fields;eventId?:string;verifiedAt?:number;source?:'group-plan'|'capture';canMove?:true;canCancel?:true;cancellation?:true;move?:Move};
const api='/api/student-workspace/google-event';
const post=<T,>(body:object)=>request<T>(api,{method:'POST',body:JSON.stringify(body)});
function captureTime(value:string,zone:string){return new Intl.DateTimeFormat(undefined,{dateStyle:'long',timeStyle:'long',timeZone:zone}).format(new Date(value));}
export default function StudentGoogleEvent({readVersion,account}:{readVersion:string;account:string}){
 const [state,setState]=useState<State>(),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[closing,setClosing]=useState(false),[error,setError]=useState('');
 const [moving,setMoving]=useState(false);
 const [fields,setFields]=useState<Fields>({title:'',location:'',zone:'UTC',start:'',end:''});
 const heading=useRef<HTMLHeadingElement>(null),moveHeading=useRef<HTMLHeadingElement>(null),reload=useRef(0),focusCapture=useRef(false);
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
 useEffect(()=>{if(moving)moveHeading.current?.focus();},[moving]);
 function edit(){
  setFields(state?.fields&&state.phase!=='verified'&&state.phase!=='cancelled'&&!fromGroup?state.fields:{title:'',location:'',start:'',end:'',zone:Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'});
  setError('');setEditing(true);
 }
 function beginMove(){
  if(!state?.fields)return;
  setFields({title:state.fields.title,location:state.fields.location,zone:state.fields.zone,start:state.fields.start,end:state.fields.end});
  setClosing(false);setEditing(false);setError('');setMoving(true);
 }
 function beginCancellation(){
  if(!state?.fields)return;
  setClosing(false);setEditing(false);setMoving(false);setError('');
  void action('reviewCancel');
 }
 async function action(operation:string){
  setBusy(true);setError('');
  try{
   const body=operation==='review'?{operation,readVersion,version:state?.version??null,fields}:
    operation==='reviewMove'?{operation,readVersion,version:state?.version??null,start:fields.start,end:fields.end,zone:fields.zone}:
    operation==='reviewCancel'?{operation,readVersion,version:state?.version??null}:
    operation==='move'||operation==='cancel'?{operation,version:state?.version??null}:
    {operation,readVersion,version:state?.version??null};
   if(operation==='authorize'){const r=await post<{url:string}>(body);window.location.assign(r.url);return;}
   setState(await post<State>(body));setEditing(false);setMoving(false);setClosing(false);
  }catch(e){
   setError(e instanceof Error?e.message:'Could not complete this event action.');
   try{setState(await request<State>(api));}catch{setState(undefined);}
  }finally{setBusy(false);}
 }
 const movingReview=!!state?.move&&['review','oauth','exchange','ready','checking','rejected'].includes(state.phase);
 const cancellationReview=!!state?.cancellation&&['review','oauth','exchange','ready','checking','rejected'].includes(state.phase);
 const eventTime=(start:string,end:string,zone:string)=>`${captureTime(start,zone)} to ${captureTime(end,zone)} · ${zone}`;
 const localEventTime=(start:string,end:string,zone:string)=>`${start.replace('T',' ')} to ${end.replace('T',' ')} · ${zone}`;
 return <section className="space-y-2 border-t pt-3" aria-label="Create a Google Calendar event">
  <h3 ref={heading} tabIndex={-1} className="font-semibold">Create one event</h3>
  {state&&(state.phase==='empty'||state.phase==='verified'||state.phase==='rejected'||state.phase==='cancelled')&&!editing&&!moving&&!movingReview&&!cancellationReview&&<Button variant="outline" disabled={busy} onClick={edit}>New calendar event</Button>}
  {editing&&<form className="space-y-2" onSubmit={e=>{e.preventDefault();void action('review');}}>
   {(['title','start','end','zone','location'] as const).map(key=><label key={key} className="block">{({title:'Event title',start:'Local start',end:'Local end',zone:'Event time zone',location:'Location (optional)'})[key]} <input required={key!=='location'} disabled={busy} type={key==='start'||key==='end'?'datetime-local':'text'} value={fields[key]} onChange={e=>setFields({...fields,[key]:e.target.value})}/></label>)}
   <Button disabled={busy} type="submit">Review event details</Button>
   <Button disabled={busy} type="button" variant="outline" onClick={()=>setEditing(false)}>Close editor</Button>
  </form>}
  {moving&&state?.fields&&<form className="space-y-2" aria-label="Move Google Calendar event" onSubmit={e=>{e.preventDefault();void action('reviewMove');}}>
   <h4 ref={moveHeading} tabIndex={-1} className="font-medium">Move this event</h4>
   <p>Current time: {state.fields.start.replace('T',' ')} to {state.fields.end.replace('T',' ')} · {state.fields.zone}</p>
   <label className="block">New local start <input required disabled={busy} type="datetime-local" value={fields.start} onChange={e=>setFields({...fields,start:e.target.value})}/></label>
   <label className="block">New local end <input required disabled={busy} type="datetime-local" value={fields.end} onChange={e=>setFields({...fields,end:e.target.value})}/></label>
   <label className="block">Event time zone <input required disabled={busy} type="text" value={fields.zone} onChange={e=>setFields({...fields,zone:e.target.value})}/></label>
   <Button disabled={busy} type="submit">Review event move</Button>
   <Button disabled={busy} type="button" variant="outline" onClick={()=>setMoving(false)}>Cancel move</Button>
  </form>}
  {state?.fields&&!editing&&<div className="space-y-1"><p><strong>{state.fields.title}</strong></p>
   {state.fields.allDay?<p>{state.fields.start} through {state.fields.end} (end date exclusive) · All day</p>:state.source==='capture'?<p>{captureTime(state.fields.start,state.fields.zone)} to {captureTime(state.fields.end,state.fields.zone)} · {state.fields.zone}</p>:<p>{state.fields.start.replace('T',' ')} to {state.fields.end.replace('T',' ')} · {state.fields.zone}</p>}
   {state.fields.location&&<p>{state.fields.location}</p>}
   {fromGroup&&<p>Private copy of an agreed group plan</p>}
   <p>Primary calendar · Account ending in {account} · Private visibility · No guests or alerts</p></div>}
  {!moving&&state?.move&&<section className="space-y-1" aria-label="Google Calendar event move">
   <p><strong>Existing time</strong></p><p>{eventTime(state.move.previous.start,state.move.previous.end,state.move.previous.zone)}</p>
   <p><strong>{state.phase==='verified'?'Moved time':'Proposed time'}</strong></p><p>{state.fields&&localEventTime(state.fields.start,state.fields.end,state.fields.zone)}</p>
  </section>}
  {!moving&&!cancellationReview&&state?.phase==='verified'&&state.canMove&&<Button disabled={busy} variant="outline" onClick={beginMove}>Move this event</Button>}
  {!moving&&!cancellationReview&&state?.phase==='verified'&&state.canCancel&&<Button disabled={busy} variant="outline" onClick={beginCancellation}>Review event cancellation</Button>}
  {!editing&&state&&(state.phase==='review'||state.phase==='oauth')&&<>
   <p>Google will ask for permission to edit events on calendars you own. Oron uses this permission for the event shown here. No event is {cancellationReview?'cancelled':movingReview?'moved':'written'} during review or authorization; you’ll confirm again before it is {cancellationReview?'cancelled':movingReview?'moved':'created'}.</p>
   <Button disabled={busy} onClick={()=>void action('authorize')}>{cancellationReview?'Authorize this cancellation with Google':movingReview?'Authorize this move with Google':'Authorize this event with Google'}</Button>
   {!fromGroup&&state.source!=='capture'&&!state.move&&!cancellationReview&&<Button disabled={busy} variant="outline" onClick={edit}>Edit details</Button>}</>}
  {!editing&&state?.phase==='ready'&&<>
   <p>Google verified the connected account. {cancellationReview?'Cancel this event from your primary calendar?':movingReview?'Move this event to the proposed time?':'Create this event with the details shown above?'}</p>
   <Button disabled={busy} onClick={()=>void action(cancellationReview?'cancel':movingReview?'move':'create')}>{cancellationReview?'Confirm event cancellation':movingReview?'Confirm event move':'Confirm and create event'}</Button>
   {!fromGroup&&state.source!=='capture'&&!state.move&&!cancellationReview&&<Button disabled={busy} variant="outline" onClick={edit}>Edit details</Button>}</>}
  {!editing&&fromGroup&&(state.phase==='review'||state.phase==='oauth'||state.phase==='ready')&&
   <p>To change the details, cancel this review and update the plan on the group board.</p>}
  {!editing&&state?.source==='capture'&&(state.phase==='review'||state.phase==='oauth'||state.phase==='ready')&&
   <p>To change these details, cancel this Google review, then edit the original event in calendar capture.</p>}
  {state?.phase==='exchange'&&<p>Google authorization is being checked. Reload the calendar controls in a moment.</p>}
  {state?.phase==='checking'&&<><p>{cancellationReview?'Cancellation is unverified. The event may already have been removed from your calendar.':movingReview?'The move is unverified. The event may already be at the proposed time.':'Creation is unverified. The event may already be on your calendar.'} Checking looks up the original event without sending another {cancellationReview?'cancellation':movingReview?'move':'create'} request.</p>
   <Button disabled={busy} onClick={()=>void action('check')}>{cancellationReview?'Check cancelled event':movingReview?'Check moved event':'Check original event'}</Button>
   {closing?<><p>Check your Google calendar first. Closing this review only clears the local record. {cancellationReview?'A cancellation applied by the original request stays on Google.':movingReview?'A move applied by the original request stays on Google.':'An event created by the original request stays on Google.'}</p>
    <Button disabled={busy} variant="outline" onClick={()=>void action('closeUnverified')}>I checked Google, close this review</Button></>:
    <Button disabled={busy} variant="outline" onClick={()=>setClosing(true)}>Close unverified review</Button>}</>}
  {state?.phase==='rejected'&&!editing&&<>{cancellationReview?<><p role="status">Google did not cancel this event. The event may have changed since you reviewed it.</p><Button disabled={busy} variant="outline" onClick={()=>void action('discard')}>Discard cancellation review and restore event</Button></>:movingReview?<><p role="status">Google did not apply this move. The event may have changed since you reviewed it.</p><Button disabled={busy} variant="outline" onClick={()=>void action('discard')}>Discard move review and restore event</Button></>:<p role="status">{fromGroup?'This private copy could not be added. Return to your group to review the current plan.':'Google declined the creation request. Review the details and authorize a new request to try again.'}</p>}</>}
  {state?.phase==='verified'&&!editing&&<><p role="status">{state.move?'Moved and verified in your primary Google Calendar':'Created and verified in your primary Google Calendar'}</p>
   <details><summary>Google verification receipt</summary><p>Event ID <code>{state.eventId}</code></p>{state.verifiedAt&&<p>Checked {new Date(state.verifiedAt).toLocaleString()}</p>}</details></>}
  {state?.phase==='cancelled'&&!editing&&<><p role="status">Cancelled and verified in your primary Google Calendar</p><details><summary>Google verification receipt</summary><p>Event ID <code>{state.eventId}</code></p>{state.verifiedAt&&<p>Checked {new Date(state.verifiedAt).toLocaleString()}</p>}</details></>}
  {!editing&&!moving&&state&&!state.move&&!cancellationReview&&['review','oauth','exchange','ready'].includes(state.phase)&&<Button disabled={busy} variant="outline" onClick={()=>void action('discard')}>Cancel event review</Button>}
  {!editing&&!moving&&state&&state.move&&['review','oauth','exchange','ready'].includes(state.phase)&&<Button disabled={busy} variant="outline" onClick={()=>void action('discard')}>Discard move review and restore event</Button>}
  {!editing&&!moving&&cancellationReview&&['review','oauth','exchange','ready'].includes(state.phase)&&<Button disabled={busy} variant="outline" onClick={()=>void action('discard')}>Discard cancellation review and restore event</Button>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
