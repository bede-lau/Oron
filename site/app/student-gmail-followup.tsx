"use client";
import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {request} from './oron-shared';
import type {MailHeader} from '@/lib/oron/student-gmail';
import type {GmailFollowupReview} from '@/lib/oron/student-gmail-followup';

const path='/api/student-workspace/gmail';
const post=<T,>(body:object)=>request<T>(path,{method:'POST',body:JSON.stringify(body)});
function Header({value}:{value:MailHeader}){
 return <p><bdi>{value.subject}</bdi> · <bdi>{value.from}</bdi> · <time dateTime={value.received}>{new Date(value.received).toLocaleString()}</time></p>;
}
export function GmailFollowup({selection,version}:{selection:string;version:string}){
 const [open,setOpen]=useState(false),[task,setTask]=useState('Follow up on this email'),[due,setDue]=useState(''),[zone,setZone]=useState('Europe/London');
 const [review,setReview]=useState<GmailFollowupReview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
 async function submit(){
  if(busy)return;setBusy(true);setError('');
  try{
   if(!review){const [date,time]=due.split('T');setReview(await post<GmailFollowupReview>({operation:'reviewFollowup',selection,version,task,date,time,timeZone:zone}));}
   else{await post({operation:'confirmFollowup',version,token:review.token,confirmed:true});setSaved(true);window.dispatchEvent(new Event('oron-student-goal-changed'));}
  }catch(e){setError(e instanceof Error?e.message:'Could not save the follow-up.');}finally{setBusy(false);}
 }
 async function back(close:boolean){
  setBusy(true);setError('');
  try{
   if(review){
    const state=await post<{saved?:boolean}>({operation:'cancelFollowup',version,token:review.token});
    if(state.saved){setSaved(true);window.dispatchEvent(new Event('oron-student-goal-changed'));return;}
   }
   setReview(null);if(close)setOpen(false);
  }catch(e){setError(e instanceof Error?e.message:'Could not close this review.');}finally{setBusy(false);}
 }
 if(saved)return <p role="status">Follow-up saved in Your day.</p>;
 if(!open)return <Button type="button" variant="outline" onClick={()=>setOpen(true)}>Follow up in my workspace</Button>;
 return <form aria-label="Private email follow-up" className="grid gap-2" onSubmit={e=>{e.preventDefault();void submit();}}>
  {review?<><h4>Review private follow-up</h4><Header value={review.header}/><p>{review.task} · {review.date} at {review.time} {review.timeZone}</p>
   <p>Your day will save this task, time and an encrypted reference to the selected Inbox message. You can verify the header while the original message stays in this connected Inbox. You can edit or forget the task in Your day.</p>
   <Button disabled={busy} type="button" variant="outline" onClick={()=>void back(false)}>Edit follow-up</Button></>:<>
   <label>Follow-up task<input required maxLength={120} value={task} onChange={e=>setTask(e.target.value)}/></label>
   <label>Follow-up due<input required type="datetime-local" value={due} onChange={e=>setDue(e.target.value)}/></label>
   <label>Follow-up time zone<input required value={zone} onChange={e=>setZone(e.target.value)}/></label></>}
  <Button type="submit" disabled={busy}>{review?'Save private follow-up':'Review follow-up'}</Button>
  <Button type="button" variant="outline" disabled={busy} onClick={()=>void back(true)}>Cancel follow-up</Button>
  {error&&<p role="alert">{error}</p>}
 </form>;
}
export function GmailFollowupSource({id,itemVersion}:{id:string;itemVersion:string}){
 const [header,setHeader]=useState<MailHeader|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const serial=useRef(0);
 useEffect(()=>{
  const invalidate=()=>{serial.current++;};
  const clear=()=>{invalidate();setHeader(null);setBusy(false);setError('');};
  const updates=typeof BroadcastChannel==='function'?new BroadcastChannel('oron-student-google-changed:'+path):null;
  if(updates)updates.onmessage=clear;
  document.addEventListener('visibilitychange',clear);window.addEventListener('oron-student-gmail-changed',clear);
  return ()=>{invalidate();updates?.close();document.removeEventListener('visibilitychange',clear);window.removeEventListener('oron-student-gmail-changed',clear);};
 },[id,itemVersion]);
 async function show(){
  const requestId=++serial.current;setBusy(true);setHeader(null);setError('');
  try{const result=await post<{header:MailHeader}>({operation:'followupSource',id,itemVersion});if(serial.current===requestId)setHeader(result.header);}
  catch(e){if(serial.current===requestId)setError(e instanceof Error?e.message:'The saved Inbox source could not be verified.');}
  finally{if(serial.current===requestId)setBusy(false);}
 }
 return <div><Button type="button" variant="outline" disabled={busy} onClick={()=>void show()}>Verify original Inbox header</Button>
  {header&&<Header value={header}/>} {error&&<p role="alert">{error}</p>}</div>;
}
