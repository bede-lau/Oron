"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {StudentAppointmentReview} from '@/lib/oron/student-appointment-sandbox';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/appointments';
type AppointmentQuote=StudentAppointmentReview['quote'];
type RescheduleReview={version:string;state:'draft'|'executing'|'unknown'|'verified'|'failed';expires:number;quote:AppointmentQuote;previous:AppointmentQuote};
type CancellationReview={version:string;state:'draft'|'executing'|'unknown'|'verified'|'failed';expires:number;checkedAt?:number};
type AppointmentReview=StudentAppointmentReview&{reschedule?:RescheduleReview;cancellation?:CancellationReview};
type Snapshot={configured:boolean;reviews:AppointmentReview[];cancellationEnabled?:true;recoveryAvailable?:true};
type Availability={kind:'available'|'unavailable';date:string;slots:string[];checkedAt:number};
type Change='approve'|'check'|'cancel';
type CancellationAction='approve-cancellation'|'check-cancellation'|'discard-cancellation-review';
class AccessUnavailable extends Error {}
class ReviewChanged extends Error {}
async function post<T>(body:object):Promise<T>{
 const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 if([401,403,404].includes(res.status))throw new AccessUnavailable('Your test appointments are unavailable.');
 const data=await res.json();
 if(!res.ok){
  const reason=data&&typeof data==='object'&&'error' in data&&typeof data.error==='string'?data.error:'The appointment request could not be checked.';
  throw res.status===409?new ReviewChanged(reason):new Error(reason);
 }
 return data as T;
}
const utcDay=(time:number)=>new Date(time).toISOString().slice(0,10);
const utcTime=(time:number)=>new Date(time).toISOString().slice(0,16).replace('T',' ')+' UTC';
function message(error:unknown){return error instanceof Error?error.message:'The appointment request could not be checked.';}
function QuoteDetails({label,quote}:{label:string;quote:AppointmentQuote}){
 return <section aria-label={label} className="rounded-md border p-3"><h4 className="font-medium">{label}</h4><dl><dt>Sandbox provider</dt><dd>{quote.merchant}</dd><dt>Staff</dt><dd>{quote.staff}</dd><dt>Service</dt><dd>{quote.service}</dd><dt>Synthetic attendee</dt><dd>{quote.customer}</dd><dt>Starts</dt><dd>{quote.start} UTC</dd><dt>Ends</dt><dd>{quote.end} UTC</dd><dt>Total</dt><dd>Free</dd><dt>Terms</dt><dd>{quote.terms}</dd></dl></section>;
}

export default function StudentAppointments(){
 const [view,setView]=useState<Snapshot|null>(null),[error,setError]=useState('');
 const [date,setDate]=useState(''),[time,setTime]=useState(''),[availability,setAvailability]=useState<Availability|null>(null);
 const [reschedulingId,setReschedulingId]=useState<string|null>(null),[rescheduleUnacknowledged,setRescheduleUnacknowledged]=useState<string[]>([]);
 const [cancellationUnacknowledged,setCancellationUnacknowledged]=useState<string[]>([]);
 const [loading,setLoading]=useState(false),[working,setWorking]=useState(false);
 const [unacknowledged,setUnacknowledged]=useState<string[]>([]);
 const sequence=useRef(0),busy=useRef(false),mounted=useRef(false),rescheduleHeading=useRef<HTMLHeadingElement>(null);
 const [clock,setClock]=useState(Date.now);
 useEffect(()=>{
  mounted.current=true;
  const controller=new AbortController();
  request<Snapshot>(endpoint,{signal:controller.signal}).then(data=>{
   if(!controller.signal.aborted){setClock(Date.now());setView(data);}
  }).catch(e=>{if(!controller.signal.aborted)setError(message(e));});
  return ()=>{mounted.current=false;controller.abort();};
 },[]);
 useEffect(()=>{if(reschedulingId)rescheduleHeading.current?.focus();},[reschedulingId]);
 useEffect(()=>{
  const now=Date.now();
  const times=view?.reviews.flatMap(row=>[
   ...(row.state==='draft'&&row.expires>clock?[row.expires]:[]),
   ...(row.reschedule?.state==='draft'&&row.reschedule.expires>clock?[row.reschedule.expires]:[]),
   ...(row.cancellation?.state==='draft'&&row.cancellation.expires>clock?[row.cancellation.expires]:[]),
   ...(row.state==='confirmed'&&Date.parse(row.quote.start.replace(' ','T')+'Z')>clock?[Date.parse(row.quote.start.replace(' ','T')+'Z')]:[]),
  ])??[];
  const midnight=Date.parse(utcDay(clock)+'T00:00:00Z')+86400000;
  const timer=setTimeout(()=>setClock(Date.now()),Math.max(0,Math.min(midnight,...times)-now+1));
  return ()=>clearTimeout(timer);
 },[view,clock]);
 function selectDate(value:string){
  sequence.current++;setDate(value);setTime('');setAvailability(null);setError('');setLoading(false);
 }
 async function showError(error:unknown){
  setError(message(error));
  if(!(error instanceof AccessUnavailable)&&!(error instanceof ReviewChanged))return;
  const current=++sequence.current;
  setView(null);setAvailability(null);setDate('');setTime('');setLoading(false);setUnacknowledged([]);setRescheduleUnacknowledged([]);setReschedulingId(null);
  if(error instanceof ReviewChanged){
   try{
    const snapshot=await request<Snapshot>(endpoint);
    if(mounted.current&&sequence.current===current)setView(snapshot);
   }catch{/* Keep obsolete reviews hidden if access cannot be established. */}
  }
 }
 function retain(review:AppointmentReview){
  setView(previous=>previous&&({...previous,reviews:[review,...previous.reviews.filter(r=>r.id!==review.id)]}));
  setRescheduleUnacknowledged(ids=>ids.filter(id=>id!==review.id));setCancellationUnacknowledged(ids=>ids.filter(id=>id!==review.id));
 }
 async function lookup(){
  const current=++sequence.current;
  setTime('');setAvailability(null);setError('');setLoading(true);
  try{
   const data=await post<Availability>({operation:'slots',date});
   if(mounted.current&&sequence.current===current&&data.date===date)setAvailability(data);
  }catch(e){if(mounted.current&&sequence.current===current)await showError(e);}
  finally{if(mounted.current&&sequence.current===current)setLoading(false);}
 }
 async function recoverConfirmed(){
  if(busy.current||!view?.recoveryAvailable)return;
  busy.current=true;setWorking(true);setError('');const current=++sequence.current;
  try{
   const snapshot=await post<Snapshot>({operation:'recover-confirmed'});
   if(mounted.current&&sequence.current===current){setView(snapshot);setError('');}
  }catch(reason){if(mounted.current&&sequence.current===current)await showError(reason);}
  finally{busy.current=false;if(mounted.current)setWorking(false);}
 }
 async function reviewTime(){
  if(busy.current||availability?.kind!=='available'||availability.date!==date||!availability.slots.includes(time))return;
  const target=reschedulingId?view?.reviews.find(row=>row.id===reschedulingId):undefined;
  if(reschedulingId&&!target)return;
  busy.current=true;setWorking(true);setError('');
  try{
   const result=await post<AppointmentReview>(target?{operation:'review-reschedule',id:target.id,revision:target.revision,date,time}:{operation:'review',date,time});
   if(mounted.current){retain(result);setAvailability(null);setTime('');if(target){setDate('');setReschedulingId(null);}}
  }catch(e){if(mounted.current){await showError(e);setAvailability(null);setTime('');}}
  finally{busy.current=false;if(mounted.current)setWorking(false);}
 }
 function beginReschedule(row:AppointmentReview){
  if(row.state!=='confirmed'||Date.parse(row.quote.start.replace(' ','T')+'Z')<=clock||row.reschedule&& !['verified','failed'].includes(row.reschedule.state)||row.cancellation&&!['verified','failed'].includes(row.cancellation.state)||cancellationUnacknowledged.includes(row.id))return;
  sequence.current++;setReschedulingId(row.id);setDate('');setTime('');setAvailability(null);setError('');setLoading(false);
 }
 function closeReschedulePicker(){sequence.current++;setReschedulingId(null);setDate('');setTime('');setAvailability(null);setLoading(false);setError('');}
 function canReviewCancellation(row:AppointmentReview){
  return !!view?.cancellationEnabled&&row.state==='confirmed'&&Date.parse(row.quote.start.replace(' ','T')+'Z')>clock&&(!row.reschedule||['verified','failed'].includes(row.reschedule.state))&&(!row.cancellation||['verified','failed'].includes(row.cancellation.state))&&!cancellationUnacknowledged.includes(row.id);
 }
 async function reviewCancellation(row:AppointmentReview){
  if(busy.current||!canReviewCancellation(row))return;
  busy.current=true;setWorking(true);setError('');
  try{
   const result=await post<AppointmentReview>({operation:'review-cancellation',id:row.id,revision:row.revision});
   if(mounted.current)retain(result);
  }catch(e){if(mounted.current)await showError(e);}
  finally{busy.current=false;if(mounted.current)setWorking(false);}
 }
 async function cancellationAction(row:AppointmentReview,operation:CancellationAction){
  const current=row.cancellation;if(busy.current||!current)return;
  const uncertain=cancellationUnacknowledged.includes(row.id);
  if(operation==='approve-cancellation'&&(current.state!=='draft'||uncertain||clock>=current.expires)||operation==='check-cancellation'&&!['executing','unknown'].includes(current.state)&&!uncertain||operation==='discard-cancellation-review'&&(current.state!=='draft'||uncertain))return;
  busy.current=true;setWorking(true);setError('');
  try{
   const result=await post<AppointmentReview>({operation,id:row.id,revision:row.revision,cancellationVersion:current.version});
   if(mounted.current){retain(result);setCancellationUnacknowledged(ids=>ids.filter(id=>id!==row.id));}
  }catch(e){
   if(mounted.current){await showError(e);if(operation==='approve-cancellation'&&!(e instanceof AccessUnavailable)&&!(e instanceof ReviewChanged))setCancellationUnacknowledged(ids=>ids.includes(row.id)?ids:[...ids,row.id]);}
  }finally{busy.current=false;if(mounted.current)setWorking(false);}
 }
 async function rescheduleAction(row:AppointmentReview,operation:'approve-reschedule'|'check-reschedule'|'discard-reschedule-review'){
  const current=row.reschedule;if(busy.current||!current)return;
  if(operation==='approve-reschedule'&&current.state!=='draft'||operation==='check-reschedule'&&!['executing','unknown'].includes(current.state)&&!rescheduleUnacknowledged.includes(row.id)||operation==='discard-reschedule-review'&&current.state!=='draft')return;
  busy.current=true;setWorking(true);setError('');
  try{
   const result=await post<AppointmentReview>({operation,id:row.id,revision:row.revision,rescheduleVersion:current.version});
   if(mounted.current){retain(result);setRescheduleUnacknowledged(ids=>ids.filter(id=>id!==row.id));}
  }catch(e){
   if(mounted.current){await showError(e);if(operation==='approve-reschedule'&&!(e instanceof AccessUnavailable)&&!(e instanceof ReviewChanged))setRescheduleUnacknowledged(ids=>ids.includes(row.id)?ids:[...ids,row.id]);}
  }finally{busy.current=false;if(mounted.current)setWorking(false);}
 }
 async function change(row:StudentAppointmentReview,operation:Change){
  if(busy.current)return;
  busy.current=true;setWorking(true);setError('');
  try{
   const result=await post<StudentAppointmentReview>({operation,id:row.id,revision:row.revision});
   if(mounted.current){retain(result);setUnacknowledged(ids=>ids.filter(id=>id!==row.id));}
  }catch(e){
   if(mounted.current){
    await showError(e);
    if(operation==='approve'&&!(e instanceof AccessUnavailable)&&!(e instanceof ReviewChanged))setUnacknowledged(ids=>ids.includes(row.id)?ids:[...ids,row.id]);
   }
  }finally{busy.current=false;if(mounted.current)setWorking(false);}
 }
 const today=utcDay(clock);
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-appointments-heading">
  <h2 id="student-appointments-heading" className="text-lg font-semibold">Test appointments</h2>
  <p>Try a free appointment with a synthetic attendee in a private booking sandbox.</p>
  {error&&<p role="alert">{error}</p>}
  {view&&!view.configured&&<p role="status">The appointment sandbox is unavailable.</p>}
  {view?.configured&&view.recoveryAvailable&&<section aria-label="Previous confirmed test appointment" className="space-y-2">
   <p>A previously confirmed sandbox appointment can be recovered with its original receipt.</p>
   <Button type="button" variant="outline" disabled={working} onClick={()=>void recoverConfirmed()}>Recover previous test appointment</Button>
  </section>}
  {view?.configured&&reschedulingId===null&&<form className="grid gap-3" onSubmit={e=>{e.preventDefault();void lookup();}}>
   <label>Appointment date (UTC)<input type="date" required value={date} min={today} max={utcDay(clock+30*86400000)} disabled={working} onChange={e=>selectDate(e.target.value)}/></label>
   <Button type="submit" variant="outline" disabled={!date||loading||working}>{loading?'Checking availability…':'Check availability'}</Button>
  </form>}
  {availability&&reschedulingId===null&&<section aria-label="Appointment availability" className="space-y-2">
   {availability.kind==='unavailable'?<p role="status">The sandbox could not verify availability for {availability.date}. Try checking again.</p>:<>
    <p role="status">{availability.slots.length?'Available times':'No available times'} for {availability.date} UTC. Checked {utcTime(availability.checkedAt)}.</p>
    {!!availability.slots.length&&<form className="grid gap-2" onSubmit={e=>{e.preventDefault();void reviewTime();}}>
     <label>Available start time (UTC)<select required value={time} disabled={working} onChange={e=>setTime(e.target.value)}><option value="">Choose a time</option>{availability.slots.map(slot=><option key={slot} value={slot}>{slot}</option>)}</select></label>
     <Button type="submit" variant="outline" disabled={!time||working}>Review test appointment</Button>
    </form>}
   </>}
  </section>}
  {view?.reviews.map(row=>{
   const q=row.quote,uncertain=unacknowledged.includes(row.id)||row.state==='executing'||row.state==='unknown';
   const cancellation=row.cancellation,cancellationUncertain=cancellationUnacknowledged.includes(row.id)||cancellation?.state==='executing'||cancellation?.state==='unknown';
   const expired=row.state==='draft'&&clock>=row.expires;
   return <article key={row.id} aria-label={q.service+' · '+q.start+' UTC'} className="space-y-2">
    <h3 className="font-semibold">{q.service}</h3>
    <dl><dt>Sandbox provider</dt><dd>{q.merchant}</dd><dt>Staff</dt><dd>{q.staff}</dd><dt>Synthetic attendee</dt><dd>{q.customer}</dd>
     <dt>Starts</dt><dd><time dateTime={q.start.replace(' ','T')+'Z'}>{q.start} UTC</time></dd>
   <dt>Ends</dt><dd><time dateTime={q.end.replace(' ','T')+'Z'}>{q.end} UTC</time></dd>
     <dt>Total</dt><dd>Free</dd><dt>Terms</dt><dd>{q.terms}</dd></dl>
    <p role="status">{cancellation?.state==='verified'?'Cancellation verified · The booking was removed from the sandbox'+(row.receipt?' · Provider reference '+row.receipt:''):
     row.state==='confirmed'?'Verified sandbox booking · Reference '+row.receipt:
     uncertain?'Booking outcome pending. Check the existing booking for confirmation.':
     row.state==='cancelled'?'Review dismissed.':row.state==='failed'?'Test booking refused.':expired?'Review expired. Check availability for a fresh review.':
     'Awaiting your approval. Review expires '+utcTime(row.expires)+'.'}</p>
    {uncertain?<Button type="button" variant="outline" disabled={working} onClick={()=>void change(row,'check')}>Check existing booking</Button>:
     row.state==='draft'&&<div className="flex flex-wrap gap-2">
      {!expired&&view.configured&&<Button type="button" disabled={working} onClick={()=>void change(row,'approve')}>Approve and book test appointment</Button>}
      <Button type="button" variant="outline" disabled={working} onClick={()=>void change(row,'cancel')}>Dismiss review</Button>
     </div>}
    {row.reschedule&&<section aria-label="Appointment reschedule" className="space-y-2 border-t pt-3">
     <h4 className="font-semibold">{row.reschedule.state==='verified'?'Reschedule verified':row.reschedule.state==='failed'?'Reschedule not verified':'Review appointment reschedule'}</h4>
     <QuoteDetails label={row.reschedule.state==='verified'?'Previous appointment':'Current appointment'} quote={row.reschedule.previous}/>
     <QuoteDetails label={row.reschedule.state==='verified'?'Verified new appointment':'Proposed appointment'} quote={row.reschedule.quote}/>
     <p>The sandbox merchant, service and synthetic attendee stay the same. Review the terms and exact UTC times before confirming.</p>
     {row.reschedule.state==='draft'&&!rescheduleUnacknowledged.includes(row.id)&&<p role="status">Awaiting your reschedule approval. Review expires {utcTime(row.reschedule.expires)}.</p>}
     {row.reschedule.state==='executing'&&<p role="status">The reschedule is being checked. Do not submit it again.</p>}
     {row.reschedule.state==='unknown'&&<p role="status">The reschedule outcome is unknown. The original appointment remains shown until a receipt verifies the change. Check the original reschedule receipt; do not submit another change.</p>}
     {row.reschedule.state==='verified'&&<p role="status">The provider verified the new time on the existing booking.</p>}
     {row.reschedule.state==='failed'&&<p role="status">The new time was not verified. The original booking remains confirmed.</p>}
     {rescheduleUnacknowledged.includes(row.id)&&<p role="status">The approval response was interrupted. Check the original reschedule receipt before taking another action.</p>}
     {row.reschedule.state==='draft'&&!rescheduleUnacknowledged.includes(row.id)&&<div className="flex flex-wrap gap-2"><Button type="button" disabled={working||clock>=row.reschedule.expires} onClick={()=>void rescheduleAction(row,'approve-reschedule')}>Confirm reschedule</Button><Button type="button" variant="outline" disabled={working} onClick={()=>void rescheduleAction(row,'discard-reschedule-review')}>Discard reschedule review</Button></div>}
     {(row.reschedule.state==='unknown'||row.reschedule.state==='executing'||rescheduleUnacknowledged.includes(row.id))&&<Button type="button" variant="outline" disabled={working} onClick={()=>void rescheduleAction(row,'check-reschedule')}>Check reschedule receipt</Button>}
    </section>}
    {cancellation&&<section aria-label="Appointment cancellation" className="space-y-2 border-t pt-3">
     <h4 className="font-semibold">{cancellation.state==='verified'?'Cancellation verified':cancellation.state==='failed'?'Cancellation not verified':'Review appointment cancellation'}</h4>
     {cancellation.state==='draft'&&<>
      <QuoteDetails label="Appointment to cancel" quote={q}/>
      <p>This removes the existing appointment from the private test sandbox. The cancellation fee is £0.</p>
      <p role="status">Cancellation review expires {utcTime(cancellation.expires)}.</p>
      {cancellationUnacknowledged.includes(row.id)&&<p role="status">The response was interrupted. Check the existing cancellation receipt before taking another action.</p>}
      {cancellationUncertain&&<Button type="button" variant="outline" disabled={working} onClick={()=>void cancellationAction(row,'check-cancellation')}>Check cancellation receipt</Button>}
      {!cancellationUncertain&&<div className="flex flex-wrap gap-2"><Button type="button" disabled={working||!view.cancellationEnabled||clock>=cancellation.expires} onClick={()=>void cancellationAction(row,'approve-cancellation')}>Confirm appointment cancellation</Button><Button type="button" variant="outline" disabled={working} onClick={()=>void cancellationAction(row,'discard-cancellation-review')}>Discard cancellation review</Button></div>}
     </>}
     {(cancellation.state==='executing'||cancellation.state==='unknown')&&<><p role="status">Cancellation is awaiting verification. Check the provider receipt for a confirmed result.</p><Button type="button" variant="outline" disabled={working} onClick={()=>void cancellationAction(row,'check-cancellation')}>Check cancellation receipt</Button></>}
     {cancellation.state==='verified'&&<><QuoteDetails label="Cancelled appointment" quote={q}/>{cancellation.checkedAt&&<p>Cancellation checked {utcTime(cancellation.checkedAt)}.</p>}</>}
     {cancellation.state==='failed'&&<p role="status">The booking is still confirmed. You can review a fresh cancellation request.</p>}
    </section>}
    {view.configured&&row.state==='confirmed'&&Date.parse(q.start.replace(' ','T')+'Z')>clock&&(!row.reschedule||['failed','verified'].includes(row.reschedule.state))&&(!cancellation||['failed','verified'].includes(cancellation.state))&&!cancellationUnacknowledged.includes(row.id)&&<Button type="button" variant="outline" disabled={working} onClick={()=>beginReschedule(row)}>Reschedule test appointment</Button>}
    {canReviewCancellation(row)&&<Button type="button" variant="outline" disabled={working||reschedulingId===row.id} onClick={()=>void reviewCancellation(row)}>{cancellation?.state==='failed'?'Review cancellation again':'Cancel test appointment'}</Button>}
    {cancellation?.state==='failed'&&cancellation.checkedAt!=null&&<p>Last cancellation check {utcTime(cancellation.checkedAt)}.</p>}
    {reschedulingId===row.id&&<section aria-label="Reschedule test appointment" className="space-y-2 border-t pt-3">
     <h4 ref={rescheduleHeading} tabIndex={-1} className="font-semibold">Reschedule test appointment</h4>
     <p>Current appointment: {q.start} to {q.end} UTC · {q.merchant} · {q.terms} · {q.customer}</p>
     <form className="grid gap-3" onSubmit={e=>{e.preventDefault();void lookup();}}><label>New appointment date (UTC)<input type="date" required value={date} min={today} max={utcDay(clock+30*86400000)} disabled={working} onChange={e=>selectDate(e.target.value)}/></label><Button type="submit" variant="outline" disabled={!date||loading||working}>{loading?'Checking availability…':'Check new time availability'}</Button></form>
     {availability?.kind==='unavailable'&&<p role="status">The sandbox could not verify availability for {availability.date}. Try checking again.</p>}
     {availability?.kind==='available'&&<><p role="status">{availability.slots.length?'Available times':'No available times'} for {availability.date} UTC. Checked {utcTime(availability.checkedAt)}.</p>{!!availability.slots.length&&<form className="grid gap-2" onSubmit={e=>{e.preventDefault();void reviewTime();}}><label>New start time (UTC)<select required value={time} disabled={working} onChange={e=>setTime(e.target.value)}><option value="">Choose a time</option>{availability.slots.map(slot=><option key={slot} value={slot}>{slot}</option>)}</select></label><Button type="submit" variant="outline" disabled={!time||working}>Review proposed reschedule</Button></form>}</>}
     <Button type="button" variant="outline" disabled={working} onClick={closeReschedulePicker}>Close reschedule slot picker</Button>
    </section>}
   </article>;
  })}
 </Card>;
}
