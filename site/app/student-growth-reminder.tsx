"use client";

import {useState,type FormEvent} from 'react';
import {Button} from '@/components/ui/button';
import type {JournalEntry} from '@/lib/oron/wellbeing-journal';

const endpoint='/api/student-workspace/journal/growth-reminder';
type Review={title:string;date:string;time:string;timeZone:string;token:string};
class ReminderRequestError extends Error { constructor(message:string,readonly status:number){super(message);} }
async function reminderRequest<T>(body:Record<string,string>):Promise<T>{
 const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const result=await response.json().catch(()=>({})) as {error?:string;message?:string};
 if(!response.ok)throw new ReminderRequestError(result.error||result.message||'That request could not be completed.',response.status);
 return result as T;
}
function reminderTitle(value:string){
 if(value.length<=120)return value;
 let result='';for(const char of value){if(result.length+char.length>119)break;result+=char;}return result+'…';
}
export default function StudentGrowthReminder({entry,onSaved,onStale,onCancel}:{entry:JournalEntry;onSaved:()=>void;onStale:(message:string)=>void;onCancel:()=>void}){
 const [title,setTitle]=useState(()=>reminderTitle(entry.nextStep??''));
 const [date,setDate]=useState(''),[time,setTime]=useState(''),[timeZone,setTimeZone]=useState('Europe/London');
 const [review,setReview]=useState<Review|null>(null),[busy,setBusy]=useState(false),[retryConfirm,setRetryConfirm]=useState(false),[error,setError]=useState('');
 const close=()=>{
  if(busy)return;setReview(null);setRetryConfirm(false);setError('');onCancel();
 };
 const stale=(message:string)=>{setReview(null);setRetryConfirm(false);onStale(message);};
 async function reviewReminder(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(busy)return;setError('');setBusy(true);setReview(null);
  try{
   const value=await reminderRequest<Review>({operation:'review',id:entry.id,revision:entry.revision,title:title.trim(),date,time,timeZone});
   if(value.title!==title.trim()||value.date!==date||value.time!==time||value.timeZone!==timeZone||typeof value.token!=='string')throw new Error('The reminder review did not match your choices. Review it again.');
   setReview(value);setRetryConfirm(false);
  }catch(reason){
   const message=reason instanceof Error?reason.message:'Could not review this reminder. Try again.';
   if(reason instanceof ReminderRequestError&&(reason.status===409||reason.status===404))stale('Your saved entry or journal consent changed. Refresh your journal before reviewing a reminder.');
   else setError(message);
  }finally{setBusy(false);}
 }
 async function confirm(){
  if(busy||!review)return;setBusy(true);setError('');
  try{
   const result=await reminderRequest<{saved:boolean}>({operation:'confirm',token:review.token});
   if(result.saved!==true)throw new Error('The reminder save was not confirmed. Retry the same confirmation.');
   onSaved();
  }catch(reason){
   if(reason instanceof ReminderRequestError&&(reason.status===409||reason.status===404))stale('Your saved entry or journal consent changed. Refresh your journal before reviewing a reminder.');
   else {setRetryConfirm(true);setError('This confirmation was not acknowledged. Retry the same confirmation.');}
  }finally{setBusy(false);}
 }
 return <div className="space-y-2">
  <section aria-label="Private next-step reminder" className="space-y-3 rounded-md border p-3">
   <h5 className="font-medium">Set a private reminder</h5>
   <p>Only this entry’s saved next step is copied into the title. The reminder is a separate copy in Your day. It stays in your workspace.</p>
   {error&&<p role="alert">{error}</p>}
   {!review?<form className="space-y-3" onSubmit={event=>void reviewReminder(event)}>
    <label className="block">Reminder title<input className="mt-1 block w-full" maxLength={120} required value={title} disabled={busy} onChange={event=>{setTitle(event.target.value);setReview(null);setRetryConfirm(false);setError('');}}/></label>
    {entry.nextStep&&entry.nextStep.length>120&&<p>The title is safely shortened to 120 characters.</p>}
    <label className="block">Reminder date<input className="mt-1 block w-full" type="date" required value={date} disabled={busy} onChange={event=>{setDate(event.target.value);setReview(null);setRetryConfirm(false);setError('');}}/></label>
    <label className="block">Reminder time<input className="mt-1 block w-full" type="time" required value={time} disabled={busy} onChange={event=>{setTime(event.target.value);setReview(null);setRetryConfirm(false);setError('');}}/></label>
    <label className="block">Reminder time zone<input className="mt-1 block w-full" required maxLength={80} value={timeZone} disabled={busy} onChange={event=>{setTimeZone(event.target.value);setReview(null);setRetryConfirm(false);setError('');}}/></label>
    <p>Enter an IANA time zone such as Europe/London. London is selected by default.</p>
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy}>{busy?'Reviewing…':'Review reminder'}</Button><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel reminder</Button></div>
   </form>:<section aria-label="Reminder review" className="space-y-2">
    <h6 className="font-medium">Review your private reminder</h6>
    <p><strong>{review.title}</strong></p>
    <p>{review.date} · {review.time} · {review.timeZone}</p>
    <p>This is a separate workspace-only copy. Changes to the journal entry won’t change it.</p>
    <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void confirm()}>{busy?'Saving…':retryConfirm?'Retry same confirmation':'Confirm and save reminder'}</Button>
     <Button type="button" variant="outline" disabled={busy} onClick={()=>{setReview(null);setRetryConfirm(false);setError('');}}>Edit reminder</Button>
     <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel reminder</Button></div>
   </section>}
  </section>
 </div>;
}
