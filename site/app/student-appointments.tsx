"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {StudentAppointmentReview} from '@/lib/oron/student-appointment-sandbox';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/appointments';
type Snapshot={configured:boolean;reviews:StudentAppointmentReview[]};
type Availability={kind:'available'|'unavailable';date:string;slots:string[];checkedAt:number};
type Change='approve'|'check'|'cancel';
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

export default function StudentAppointments(){
 const [view,setView]=useState<Snapshot|null>(null),[error,setError]=useState('');
 const [date,setDate]=useState(''),[time,setTime]=useState(''),[availability,setAvailability]=useState<Availability|null>(null);
 const [loading,setLoading]=useState(false),[working,setWorking]=useState(false);
 const [unacknowledged,setUnacknowledged]=useState<string[]>([]);
 const sequence=useRef(0),busy=useRef(false),mounted=useRef(false);
 const [clock,setClock]=useState(Date.now);
 useEffect(()=>{
  mounted.current=true;
  const controller=new AbortController();
  request<Snapshot>(endpoint,{signal:controller.signal}).then(data=>{
   if(!controller.signal.aborted){setClock(Date.now());setView(data);}
  }).catch(e=>{if(!controller.signal.aborted)setError(message(e));});
  return ()=>{mounted.current=false;controller.abort();};
 },[]);
 useEffect(()=>{
  const now=Date.now();
  const times=view?.reviews.filter(row=>row.state==='draft'&&row.expires>clock).map(row=>row.expires)??[];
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
  setView(null);setAvailability(null);setDate('');setTime('');setLoading(false);setUnacknowledged([]);
  if(error instanceof ReviewChanged){
   try{
    const snapshot=await request<Snapshot>(endpoint);
    if(mounted.current&&sequence.current===current)setView(snapshot);
   }catch{/* Keep obsolete reviews hidden if access cannot be established. */}
  }
 }
 function retain(review:StudentAppointmentReview){
  setView(previous=>previous&&({...previous,reviews:[review,...previous.reviews.filter(r=>r.id!==review.id)]}));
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
 async function reviewTime(){
  if(busy.current||availability?.kind!=='available'||availability.date!==date||!availability.slots.includes(time))return;
  busy.current=true;setWorking(true);setError('');
  try{
   const result=await post<StudentAppointmentReview>({operation:'review',date,time});
   if(mounted.current){retain(result);setAvailability(null);setTime('');}
  }catch(e){if(mounted.current){await showError(e);setAvailability(null);setTime('');}}
  finally{busy.current=false;if(mounted.current)setWorking(false);}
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
  {view?.configured&&<form className="grid gap-3" onSubmit={e=>{e.preventDefault();void lookup();}}>
   <label>Appointment date (UTC)<input type="date" required value={date} min={today} max={utcDay(clock+30*86400000)} disabled={working} onChange={e=>selectDate(e.target.value)}/></label>
   <Button type="submit" variant="outline" disabled={!date||loading||working}>{loading?'Checking availability…':'Check availability'}</Button>
  </form>}
  {availability&&<section aria-label="Appointment availability" className="space-y-2">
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
   const expired=row.state==='draft'&&clock>=row.expires;
   return <article key={row.id} aria-label={q.service+' · '+q.start+' UTC'} className="space-y-2">
    <h3 className="font-semibold">{q.service}</h3>
    <dl><dt>Sandbox provider</dt><dd>{q.merchant}</dd><dt>Staff</dt><dd>{q.staff}</dd><dt>Synthetic attendee</dt><dd>{q.customer}</dd>
     <dt>Starts</dt><dd><time dateTime={q.start.replace(' ','T')+'Z'}>{q.start} UTC</time></dd>
     <dt>Ends</dt><dd><time dateTime={q.end.replace(' ','T')+'Z'}>{q.end} UTC</time></dd>
     <dt>Total</dt><dd>Free</dd><dt>Terms</dt><dd>{q.terms}</dd></dl>
    <p role="status">{row.state==='confirmed'?'Verified sandbox booking · Reference '+row.receipt:
     uncertain?'Booking outcome pending. Check the existing booking for confirmation.':
     row.state==='cancelled'?'Review dismissed.':row.state==='failed'?'Test booking refused.':expired?'Review expired. Check availability for a fresh review.':
     'Awaiting your approval. Review expires '+utcTime(row.expires)+'.'}</p>
    {uncertain?<Button type="button" variant="outline" disabled={working} onClick={()=>void change(row,'check')}>Check existing booking</Button>:
     row.state==='draft'&&<div className="flex flex-wrap gap-2">
      {!expired&&view.configured&&<Button type="button" disabled={working} onClick={()=>void change(row,'approve')}>Approve and book test appointment</Button>}
      <Button type="button" variant="outline" disabled={working} onClick={()=>void change(row,'cancel')}>Dismiss review</Button>
     </div>}
   </article>;
  })}
 </Card>;
}
