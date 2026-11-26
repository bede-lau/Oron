"use client";

import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';

type Event={index:number;title:string;cancelled:boolean;start:number|null;end:number|null;date:string|null;endDate:string|null};
type Review={token:string;file:string;zone:string;skipped:number;events:Event[]};
const post=<T,>(body:object)=>request<T>('/api/student-workspace/calendar-import',{method:'POST',body:JSON.stringify(body)});
function when(event:Event,zone:string){
 if(event.date)return event.date+(event.endDate?' until '+event.endDate+' (exclusive)':'')+' · all day';
 const fmt=(n:number)=>new Date(n).toLocaleString(undefined,{timeZone:zone});
 return event.start===null?'':fmt(event.start)+(event.end?' – '+fmt(event.end):'')+' · '+zone;
}
export default function StudentCalendarImport({zone,onSaved}:{zone:string;onSaved:()=>Promise<void>}){
 const [review,setReview]=useState<Review>(),[selected,setSelected]=useState<number[]>([]),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 async function inspect(file:File){
  setBusy(true);setMessage('');setReview(undefined);setSelected([]);
  try{
   if(file.size>64_000)throw new Error('Choose an .ics file up to 64 KB.');
   const result=await post<Review>({operation:'review',file:file.name,ics:await file.text(),timeZone:zone});setReview(result);
  }catch(e){setMessage(e instanceof Error?e.message:'Could not read this file.');}finally{setBusy(false);}
 }
 async function finish(save:boolean){
  if(!review)return;setBusy(true);
  try{
   await post({operation:save?'confirm':'cancel',token:review.token,selected});
   setReview(undefined);setSelected([]);setMessage(save?'Selected calendar changes saved.':'Import cancelled.');
   if(save)await onSaved();
  }catch(e){setMessage(e instanceof Error?e.message:'Could not complete the calendar review.');}finally{setBusy(false);}
 }
 return <section className="space-y-2" aria-label="Import a calendar file">
  <label>Calendar file (.ics)<input type="file" accept=".ics,text/calendar" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void inspect(file);}}/></label>
  {review&&<div className="space-y-2"><h3>Review {review.file}</h3>
   <p>Choose the events or cancellations to include in your private day brief. Local times in this file use {review.zone}.</p>
   {review.skipped>0&&<p>{review.skipped} unsupported, duplicate or outdated event{review.skipped===1?' was':'s were'} skipped. Recurring series need individual dated events.</p>}
   {review.events.map(event=><label key={event.index} className="block"><input type="checkbox" checked={selected.includes(event.index)} disabled={busy} onChange={e=>setSelected(old=>e.target.checked?[...old,event.index]:old.filter(i=>i!==event.index))}/> {event.cancelled?'Cancel imported event: ':''}{event.title} · {when(event,review.zone)}</label>)}
   {!review.events.length&&<p>No new calendar changes are available in this file.</p>}
   <Button type="button" disabled={busy||!selected.length} onClick={()=>void finish(true)}>Save selected events</Button>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void finish(false)}>Cancel import</Button>
  </div>}
  {message&&<p role="status">{message}</p>}
 </section>;
}
