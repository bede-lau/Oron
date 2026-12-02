"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';

const endpoint='/api/student-workspace/merchant-requests';
type Time={date:string;time:string;timeZone:string};
type Review={phase:'review';token:string;task:Time&{title:string;nextDueAt:number}};
type Reminder={id:string;title:string;nextDueAt:number|null};
type Result=Review|{phase:'saved';reminder:Reminder}|{phase:'reviewable'|'changed'|'expired'};
type Operation='reviewFollowUp'|'confirmFollowUp'|'followUpStatus';

export default function StudentMerchantFollowUp({draft,disabled=false}:{draft:{id:string;version:string};disabled?:boolean}){
 const [open,setOpen]=useState(false),[time,setTime]=useState<Time>({date:'',time:'',timeZone:''});
 const [review,setReview]=useState<Review|null>(null),[saved,setSaved]=useState<Reminder|null>(null);
 const [error,setError]=useState(''),[uncertain,setUncertain]=useState(false);
 const [busy,setBusy]=useState(false);
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 function start(){
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone||'Europe/London';
  setTime(previous=>({...previous,timeZone:previous.timeZone||timeZone}));
  setOpen(true);setError('');
 }
 async function act(operation:Operation){
  if(request.current||disabled||(operation!=='reviewFollowUp'&&!review))return;
  const controller=new AbortController();
  request.current=controller;setBusy(true);setError('');
  const payload=operation==='reviewFollowUp'?{operation,...draft,...time,timeZone:time.timeZone.trim()}:
   {operation,token:review!.token,...(operation==='confirmFollowUp'?{approved:true}:{})};
  try{
   const response=await fetch(endpoint,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:controller.signal});
   const value=await response.json().catch(()=>null) as (Result&{error?:string})|null;
   if(controller.signal.aborted)return;
   if(!response.ok){
    if(response.status===409){setReview(null);setUncertain(false);}
    if(response.status<500&&response.status!==408){setError(value?.error||'This follow-up is unavailable.');return;}
    throw new Error();
   }
   if(value?.phase==='saved'&&value.reminder?.id){
    setSaved(value.reminder);setReview(null);setUncertain(false);
    window.dispatchEvent(new Event('oron-student-goal-changed'));
   }else if(value?.phase==='review'&&value.token&&value.task?.title){
    setReview(value);setUncertain(false);
   }else if(value?.phase==='reviewable'){
    setUncertain(false);
   }else if(value?.phase==='changed'||value?.phase==='expired'){
    setReview(null);setUncertain(false);
    setError(value.phase==='changed'?'The saved request changed. Refresh the draft and review again.':'The review expired. Choose a future time and review again.');
   }else throw new Error();
  }catch{
   if(controller.signal.aborted)return;
   if(operation==='confirmFollowUp')setUncertain(true);
   setError(operation==='confirmFollowUp'?'The save response was interrupted. Check the follow-up before trying again.':'Could not check this private follow-up. Try again.');
  }finally{
   if(request.current===controller){request.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
 }
 if(saved)return <p role="status">Follow-up saved in Your day. {saved.nextDueAt!==null&&<time dateTime={new Date(saved.nextDueAt).toISOString()}>{new Date(saved.nextDueAt).toLocaleString()}</time>}</p>;
 if(!open)return <Button type="button" variant="outline" disabled={disabled} onClick={start}>Plan a follow-up</Button>;
 const locked=busy||disabled;
 return <div className="mt-2 space-y-2" role="group" aria-label="Private merchant follow-up">
  {review?<div className="space-y-2">
   <p><strong>{review.task.title}</strong></p>
   <p>{review.task.date} · {review.task.time} · {review.task.timeZone} · Your day</p>
   {uncertain?<Button type="button" disabled={locked} onClick={()=>void act('followUpStatus')}>Check follow-up status</Button>:
    <Button type="button" disabled={locked} onClick={()=>void act('confirmFollowUp')}>Save private follow-up</Button>}
   {!uncertain&&<Button type="button" variant="outline" disabled={locked} onClick={()=>{setReview(null);setError('');}}>Edit follow-up time</Button>}
  </div>:<form className="grid gap-2" onSubmit={event=>{event.preventDefault();void act('reviewFollowUp');}}>
   <label>Follow-up date<input required type="date" value={time.date} disabled={locked} onChange={event=>setTime({...time,date:event.target.value})}/></label>
   <label>Follow-up time<input required type="time" value={time.time} disabled={locked} onChange={event=>setTime({...time,time:event.target.value})}/></label>
   <label>Follow-up time zone<input required maxLength={80} value={time.timeZone} disabled={locked} onChange={event=>setTime({...time,timeZone:event.target.value})}/></label>
   <Button type="submit" disabled={locked}>Review private follow-up</Button>
  </form>}
  {!uncertain&&<Button type="button" variant="ghost" disabled={locked} onClick={()=>{setOpen(false);setReview(null);setError('');}}>Close follow-up</Button>}
  {error&&<p role="alert">{error}</p>}
 </div>;
}
