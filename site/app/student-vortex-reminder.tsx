"use client";

import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';

const endpoint='/api/student-workspace/vortex-reminders';
const planner='https://tfl.gov.uk/plan-a-journey/';
type VortexEvent={id:string;title:string;url:string;listedStart:string};
type VortexList={events:VortexEvent[];checkedAt:number;partial:boolean};
type VortexReview={event:VortexEvent;date:string;time:string;token:string};
type VortexSaved={event:VortexEvent;date:string;time:string;saved:true};
function validEvent(value:unknown):value is VortexEvent{
 if(!value||typeof value!=='object')return false;
 const item=value as Partial<VortexEvent>;
 return typeof item.id==='string'&&typeof item.title==='string'&&typeof item.url==='string'&&typeof item.listedStart==='string'&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(item.listedStart)&&/^https:\/\/(?:www\.)?vortexjazz\.co\.uk\//.test(item.url);
}
async function post<T>(body:object,signal?:AbortSignal):Promise<T>{
 const timeoutController=new AbortController();let timedOut=false;
 const timeout=window.setTimeout(()=>{timedOut=true;timeoutController.abort();},30_000);
 const forwardAbort=()=>timeoutController.abort();signal?.addEventListener('abort',forwardAbort,{once:true});
 let response:Response;
 try{response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:timeoutController.signal});}
 catch(error){if(timedOut)throw new Error('This request timed out. Try again.');throw error;}
 finally{window.clearTimeout(timeout);signal?.removeEventListener('abort',forwardAbort);}
 const value=await response.json().catch(()=>null) as (T&{error?:string})|null;
 if(!response.ok)throw Object.assign(new Error(value&&typeof value.error==='string'?value.error:'The Vortex reminder service is unavailable. Try again.'),{status:response.status});
 if(!value)throw new Error('The Vortex reminder service returned an incomplete response. Try again.');
 return value;
}
function londonNow(){
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
 const value=Object.fromEntries(parts.map(part=>[part.type,part.value]));
 return `${value.year}-${value.month}-${value.day} ${value.hour}:${value.minute}`;
}
function londonStamp(value:string){
 const [date,time='']=value.split(' ');return `${date}T${time}`;
}
function displayLondon(value:string){
 const stamp=londonStamp(value);
 const parsed=new Date(`${stamp.slice(0,10)}T12:00:00Z`);
 return `${new Intl.DateTimeFormat('en-GB',{dateStyle:'full',timeZone:'UTC'}).format(parsed)} at ${stamp.slice(11)} London time`;
}
function ReminderSession({onClose}:{onClose:()=>void}){
 const [events,setEvents]=useState<VortexEvent[]|null>(null),[checkedAt,setCheckedAt]=useState(''),[partial,setPartial]=useState(false);
 const [selectedId,setSelectedId]=useState(''),[date,setDate]=useState(''),[time,setTime]=useState('');
 const [review,setReview]=useState<VortexReview|null>(null),[saved,setSaved]=useState<VortexSaved|null>(null);
 const [loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[retryConfirm,setRetryConfirm]=useState(false),[error,setError]=useState('');
 const controller=useRef<AbortController|null>(null),sequence=useRef(0);
 const selected=events?.find(event=>event.id===selectedId)??null;
 const loadEvents=useCallback(async()=>{
  controller.current?.abort();const current=new AbortController();controller.current=current;
  const run=++sequence.current;let timedOut=false;const timeout=window.setTimeout(()=>{timedOut=true;current.abort();},30_000);
  setLoading(true);setError('');setEvents(null);setPartial(false);setSelectedId('');setDate('');setTime('');setReview(null);setSaved(null);setRetryConfirm(false);
  try{
   const value=await post<VortexList>({operation:'list'},current.signal);
   if(!Array.isArray(value.events)||!value.events.every(validEvent)||typeof value.checkedAt!=='number'||typeof value.partial!=='boolean')throw new Error('The Vortex listing was incomplete. Try again.');
   if(sequence.current===run&&!current.signal.aborted){setEvents(value.events);setCheckedAt(new Date(value.checkedAt).toISOString());setPartial(value.partial);}
  }catch(reason){
   if(sequence.current===run&&(timedOut||!current.signal.aborted))setError(timedOut?'Vortex listings timed out. Try again.':reason instanceof Error?reason.message:'Vortex listings are unavailable. Try again.');
  }finally{window.clearTimeout(timeout);if(sequence.current===run){setLoading(false);if(controller.current===current)controller.current=null;}}
 },[]);
 useEffect(()=>{
  let closed=false;
  queueMicrotask(()=>{if(!closed)void loadEvents();});
  return()=>{closed=true;controller.current?.abort();};
 },[loadEvents]);
 const selectEvent=(id:string)=>{
  const event=events?.find(item=>item.id===id);setSelectedId(id);setReview(null);setSaved(null);setError('');
  setDate(event?.listedStart.slice(0,10)??'');setTime(event?.listedStart.slice(11)??'');
 };
 const reviewReminder=async(event:FormEvent<HTMLFormElement>)=>{
  event.preventDefault();if(busy||!selected)return;
  setError('');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)){setError('Choose a valid London date and time.');return;}
  const at=`${date} ${time}`;
  if(at<=londonNow()){setError('Choose a reminder time in the future (London time).');return;}
  if(at>selected.listedStart){setError('Choose a reminder no later than the listed Vortex time.');return;}
  setBusy(true);setReview(null);const requestController=new AbortController();controller.current=requestController;
  try{
   const value=await post<VortexReview>({operation:'review',id:selected.id,date,time},requestController.signal);
   if(!validEvent(value.event)||value.event.id!==selected.id||value.date!==date||value.time!==time||typeof value.token!=='string')throw new Error('The reminder review did not match your selection. Review it again.');
   setReview(value);setRetryConfirm(false);
  }catch(reason){
   if(requestController.signal.aborted)return;
   if((reason as {status?:number}).status===409){setEvents(null);setSelectedId('');setDate('');setTime('');setError('This Vortex event changed. Reload current listings, then review the reminder again.');}
   else setError(reason instanceof Error?reason.message:'Could not review this reminder. Try again.');
  }
  finally{if(controller.current===requestController)controller.current=null;if(!requestController.signal.aborted)setBusy(false);}
 };
 const saveReminder=async()=>{
  if(busy||!review)return;setBusy(true);setError('');const requestController=new AbortController();controller.current=requestController;
  try{
   const value=await post<VortexSaved>({operation:'confirm',token:review.token},requestController.signal);
   if(value.saved!==true||!validEvent(value.event)||value.event.id!==review.event.id||value.date!==review.date||value.time!==review.time)throw new Error('The save response did not match this reminder. Retry the same confirmation.');
   setSaved(value);setReview(null);setRetryConfirm(false);
  }catch(reason){
   if(requestController.signal.aborted)return;
   const status=(reason as {status?:number}).status;
   if(status===409){setReview(null);setEvents(null);setError('The Vortex event or reminder time is out of date. Reload listings, then review the reminder again.');}
   else {setRetryConfirm(true);setError('This confirmation was not acknowledged. Retry the same confirmation; the reviewed reminder is unchanged.');}
  }finally{if(controller.current===requestController)controller.current=null;if(!requestController.signal.aborted)setBusy(false);}
 };
 const changeReview=()=>{setReview(null);setSaved(null);setRetryConfirm(false);setError('');};
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby="vortex-reminder-title">
  <h3 id="vortex-reminder-title" className="text-base font-semibold">Vortex event reminder</h3>
  <p>Choose a future reminder in London time, no later than the time published by Vortex. The listed time may be doors.</p>
  <p>Oron checks the official Vortex listing when you ask. Saving a reminder does not reserve a ticket.</p>
  {loading&&<p role="status">Checking official Vortex listings…</p>}
  {error&&<p role="alert">{error}</p>}
  {events&&<>
   <p>Official listings checked {new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(checkedAt))} London time.</p>
   {partial&&<p role="status">Showing the first 50 eligible upcoming Vortex listings.</p>}
   {events.length===0?<p>No upcoming listings were returned by Vortex.</p>:<>
    <label className="block">Vortex event<select className="mt-1 block w-full" value={selectedId} onChange={event=>selectEvent(event.target.value)} disabled={busy||!!saved}>
     <option value="">Choose an event</option>{events.map(item=><option key={item.id} value={item.id}>{item.title} · Listed {item.listedStart} London time</option>)}
    </select></label>
    {selected&&<>
     <p><a href={selected.url} target="_blank" rel="noreferrer">Check this event on Vortex</a> · Vortex-listed time {displayLondon(selected.listedStart)} (may be doors).</p>
     {!review&&!saved&&<form className="space-y-3" onSubmit={event=>void reviewReminder(event)}>
      <label className="block">Reminder date (London)<input className="mt-1 block w-full" type="date" required disabled={busy} value={date} onChange={event=>{setDate(event.target.value);setReview(null);setRetryConfirm(false);setError('');}}/></label>
      <label className="block">Reminder time (London)<input className="mt-1 block w-full" type="time" required disabled={busy} value={time} onChange={event=>{setTime(event.target.value);setReview(null);setRetryConfirm(false);setError('');}}/></label>
      <Button type="submit" disabled={busy}>{busy?'Reviewing…':'Review reminder'}</Button>
     </form>}
     {review&&<section aria-label="Reminder review" className="space-y-2 rounded-md border p-3">
      <h4 className="font-medium">Review this private reminder</h4>
      <p>{review.event.title}</p><p>{displayLondon(`${review.date} ${review.time}`)}</p>
      <p>This reminder stays in your private workspace.</p>
      <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void saveReminder()}>{busy?'Saving…':retryConfirm?'Retry same confirmation':'Confirm and save reminder'}</Button>
       <Button type="button" variant="outline" disabled={busy} onClick={changeReview}>Change reminder time</Button>
       <Button type="button" variant="outline" disabled={busy} onClick={()=>{setReview(null);setSelectedId('');setDate('');setTime('');setError('');}}>Cancel reminder</Button></div>
     </section>}
     {saved&&<section aria-label="Saved reminder" role="status" className="rounded-md border p-3">
      <h4 className="font-medium">Reminder saved</h4><p>{saved.event.title} · {displayLondon(`${saved.date} ${saved.time}`)}</p>
      <Button type="button" variant="outline" onClick={()=>{setSaved(null);setSelectedId('');setDate('');setTime('');}}>Choose another event</Button>
     </section>}
    </>}
   </>}
   <p><a href={planner} target="_blank" rel="noreferrer">Open official TfL Journey Planner</a></p>
  </>}
  {error&&events===null&&!loading&&<Button type="button" variant="outline" onClick={()=>void loadEvents()}>Reload Vortex listings</Button>}
  <Button type="button" variant="outline" onClick={onClose}>Close event reminders</Button>
 </Card>;
}
export default function StudentVortexReminder({enabled=false}:{enabled?:boolean}){
 const [open,setOpen]=useState(false);
 if(!enabled)return null;
 return <section aria-label="Vortex reminders" className="space-y-3">
  {!open?<Button type="button" variant="outline" onClick={()=>setOpen(true)}>Find a Vortex event reminder</Button>:<ReminderSession onClose={()=>setOpen(false)}/>}
 </section>;
}
