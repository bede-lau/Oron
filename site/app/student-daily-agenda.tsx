'use client';

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import type {AgendaReview,AgendaView} from '@/lib/oron/student-daily-agenda';

const endpoint='/api/student-workspace/daily-agenda';
type Day='today'|'tomorrow';
type Approval={operation:'confirm';token:string}|{operation:'stop';version:string|null};
type Pending={action:Approval;expected:AgendaReview|null};
function matchesSaved(pending:Pending,view:AgendaView){
 if(pending.action.operation==='stop')return !view.enabled;
 const expected=pending.expected;
 return !!expected&&view.enabled&&view.version===expected.version&&view.day===expected.day&&view.time===expected.time&&view.timeZone===expected.timeZone&&view.chatSuffix===expected.chatSuffix&&view.includeCalendar===expected.includeCalendar&&view.includeCommitments===expected.includeCommitments;
}
class AgendaError extends Error{constructor(readonly status:number,text:string){super(text);}}
async function api<T>(body?:object):Promise<T>{
 const response=await fetch(endpoint,body?{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});
 const data=await response.json().catch(()=>null) as {error?:string}|null;
 if(!response.ok)throw new AgendaError(response.status,data?.error??'Could not read the daily agenda setting.');
 if(!data)throw new Error('The agenda response was incomplete.');
 return data as T;
}
const dayName=(day:Day)=>day==='today'?'Today':'Tomorrow';
function at(ms:number,zone:string){
 const date=new Date(ms);
 return <time dateTime={date.toISOString()}>{new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:zone}).format(date)} ({zone})</time>;
}
const receiptNames:Record<NonNullable<AgendaView['latest']>['status'],string>={
 sent:'Sent to your private chat',empty:'Skipped · no eligible items',missed:'Scheduled time missed',failed:'Delivery failed',uncertain:'Delivery unconfirmed',stopped:'Stopped before delivery',
};
export default function StudentDailyAgenda({timeZone,googleCalendar=false}:{timeZone:string;googleCalendar?:boolean}){
 const [view,setView]=useState<AgendaView|null>(null),[review,setReview]=useState<AgendaReview|null>(null);
 const [day,setDay]=useState<Day>('today'),[time,setTime]=useState('08:00'),[zone,setZone]=useState<string|null>(null);
 const [includeCalendar,setIncludeCalendar]=useState(false),[includeCommitments,setIncludeCommitments]=useState(false);
 const [editing,setEditing]=useState(false),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [unacknowledged,setUnacknowledged]=useState<Pending|null>(null);
 const seq=useRef(0),mounted=useRef(false),write=useRef(false);
 const origin=useRef<Element|null>(null),target=useRef<'review'|'heading'|null>(null);
 const heading=useRef<HTMLHeadingElement>(null),reviewHeading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{
  mounted.current=true;let current=true;const n=++seq.current;
  api<AgendaView>().then(next=>{if(current&&seq.current===n)setView(next);}).catch(e=>{if(current&&seq.current===n)setError(e.message);});
  return ()=>{current=false;mounted.current=false;};
 },[]);
 useEffect(()=>{
  const aim=target.current;if(!aim)return;
  target.current=null;
  if(document.activeElement===origin.current||document.activeElement===document.body){
   (aim==='review'?reviewHeading.current:heading.current)?.focus();
  }
 },[review,view,notice]);
 function resetDraft(next:AgendaView){
  setDay(next.day??'today');setTime(next.time??'08:00');setZone(next.timeZone??timeZone);setIncludeCalendar(next.includeCalendar===true);setIncludeCommitments(next.includeCommitments===true);setEditing(true);setReview(null);setError('');setNotice('');
 }
 async function refresh(){
  if(write.current)return;
  const n=++seq.current;setBusy('status');setError('');
  try{
   const next=await api<AgendaView>();
   if(mounted.current&&seq.current===n){
    setView(next);setReview(null);setEditing(false);setNotice('Showing the current saved setting.');
    if(unacknowledged&&matchesSaved(unacknowledged,next)){
     origin.current=document.activeElement;target.current='heading';setUnacknowledged(null);
    }
   }
  }catch(e){
   if(mounted.current&&seq.current===n){
    setView(null);setReview(null);setNotice('');setError(e instanceof Error?e.message:'Status unavailable.');
    if(e instanceof AgendaError&&[401,403,404].includes(e.status))setUnacknowledged(null);
   }
  }finally{if(mounted.current&&seq.current===n)setBusy('');}
 }
 async function preview(){
  if(!view||write.current)return;
  const n=++seq.current,start=document.activeElement;setBusy('review');setError('');setNotice('');
  try{
   const proposal=await api<AgendaReview>({operation:'review',version:view.version,day,time,timeZone:zone??timeZone,...(includeCalendar?{includeCalendar:true}:{}),...(includeCommitments?{includeCommitments:true}:{})});
   if(mounted.current&&seq.current===n){origin.current=start;target.current='review';setReview(proposal);}
  }catch(e){if(mounted.current&&seq.current===n){setError(e instanceof Error?e.message:'Could not review the schedule.');if(e instanceof AgendaError&&[401,403,404].includes(e.status)){setReview(null);setView(null);}}}
  finally{if(mounted.current&&seq.current===n)setBusy('');}
 }
 async function apply(action:Approval,expected:AgendaReview|null=review){
  if(write.current)return;
  const start=document.activeElement,n=++seq.current;write.current=true;setBusy(action.operation);setError('');setNotice('');
  try{
   const next=await api<AgendaView>(action);
   if(!mounted.current||seq.current!==n)return;
   origin.current=start;target.current='heading';setView(next);setReview(null);setEditing(false);setUnacknowledged(null);
   setNotice(next.enabled?'Your daily agenda is on.':'Your daily agenda is off.');
  }catch(e){
   if(!mounted.current||seq.current!==n)return;
   if(e instanceof AgendaError&&e.status<500){
    setUnacknowledged(null);setReview(null);setView(null);setEditing(false);setError(e.message);
    try{const next=await api<AgendaView>();if(mounted.current&&seq.current===n)setView(next);}catch{/* Access could be gone. */}
   }else{
    setUnacknowledged({action,expected});
    setError('The response was lost. Retry this exact '+(action.operation==='stop'?'stop request':'approval')+' or refresh the saved setting.');
   }
  }finally{write.current=false;if(mounted.current&&seq.current===n)setBusy('');}
 }
 return <section className="grid gap-2" aria-labelledby="daily-agenda-heading">
  <h3 ref={heading} tabIndex={-1} id="daily-agenda-heading" className="font-semibold">Daily agenda</h3>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {view&&!review&&<>
    <p>{view.enabled&&view.day&&view.time&&view.timeZone?dayName(view.day)+'’s agenda · Daily at '+view.time+' ('+view.timeZone+') · Private chat ending in '+view.chatSuffix:'Daily agenda is off.'}</p>
    {view.enabled&&view.includeCalendar&&<p>Includes an event count from your reviewed Google Calendar connection.</p>}
    {view.enabled&&view.includeCommitments&&<p>Includes counts only for unfinished commitments due by the agenda date (including overdue) or follow-ups scheduled that day. Titles and people stay in Your day.</p>}
    {view.enabled&&view.nextAt!=null&&view.timeZone&&<p>Next scheduled check {at(view.nextAt,view.timeZone)}</p>}</>}
  {unacknowledged?<Button type="button" disabled={!!busy} onClick={()=>void apply(unacknowledged.action,unacknowledged.expected)}>{unacknowledged.action.operation==='stop'?'Retry same stop request':'Retry same approval'}</Button>:
   review?<section aria-label="Review daily agenda" className="grid gap-2">
    <h4 ref={reviewHeading} tabIndex={-1}>Review daily agenda</h4>
    <p>{dayName(review.day)}’s agenda · Daily at {review.time} ({review.timeZone}) · Private Telegram chat ending in {review.chatSuffix}</p>
    {review.includeCalendar&&<p>Google Calendar{review.calendarAccount?' account ending in '+review.calendarAccount:''} will be checked at scheduled delivery. The message shows the event count or tells you if Calendar is unavailable.</p>}
    {review.includeCommitments&&<p>Telegram shows one open-commitment count for deadlines due by the end of the selected day, including overdue items, and follow-ups scheduled that day. Titles and people stay in Your day.</p>}
    <p>Next scheduled check {at(review.nextAt,review.timeZone)}. Quiet hours apply.</p>
    <p>Review expires {at(review.expires,review.timeZone)}.</p>
    <p>Sample for that agenda</p><p className="whitespace-pre-line">{review.sample}</p>
    <p>The message counts study goals and plain reminders already enabled for this chat. Details stay in Your day. Empty agendas are skipped.</p>
    <Button type="button" disabled={!!busy} onClick={()=>void apply({operation:'confirm',token:review.token})}>Confirm daily agenda</Button>
    <Button type="button" variant="outline" disabled={!!busy} onClick={()=>{setReview(null);setEditing(true);}}>Edit agenda review</Button>
   </section>:view&&<>
    {view.chatSuffix&&(!view.enabled||editing)?<form className="grid gap-2" onSubmit={e=>{e.preventDefault();void preview();}}>
     <fieldset disabled={!!busy} className="grid gap-2">
      <label>Agenda covers<select value={day} onChange={e=>setDay(e.target.value as Day)}><option value="today">Today</option><option value="tomorrow">Tomorrow</option></select></label>
      <label>Daily delivery time<input type="time" required value={time} onChange={e=>setTime(e.target.value)}/></label>
      <label>Agenda time zone<input required maxLength={80} value={zone??timeZone} onChange={e=>setZone(e.target.value)}/></label>
      {(googleCalendar||view.includeCalendar)&&<label><input type="checkbox" checked={includeCalendar} onChange={e=>setIncludeCalendar(e.target.checked)}/> Include a Google Calendar event count</label>}
      <label><input type="checkbox" aria-describedby="daily-agenda-commitment-scope" checked={includeCommitments} onChange={e=>setIncludeCommitments(e.target.checked)}/> Include counts-only open commitments</label>
      <p id="daily-agenda-commitment-scope">Counts cover unfinished commitments due by the end of the selected day, including overdue items, and follow-ups scheduled that day.</p>
      <Button type="submit" variant="outline">Review daily agenda</Button>
     </fieldset>
    </form>:view.enabled?<Button type="button" variant="outline" disabled={!!busy} onClick={()=>resetDraft(view)}>Change daily agenda</Button>:<p>Link your private Telegram chat to schedule an agenda.</p>}
   </>}
  {view?.enabled&&unacknowledged?.action.operation!=='stop'&&<Button type="button" variant="outline" disabled={busy==='stop'||busy==='confirm'} onClick={()=>void apply({operation:'stop',version:view.version})}>Stop daily agenda</Button>}
  {view?.latest&&<p>Last delivery day <time dateTime={view.latest.date}>{view.latest.date}</time> · {receiptNames[view.latest.status]} · {at(view.latest.at,view.timeZone??'UTC')}{view.latest.calendarStatus==='checked'?' · Calendar count checked':view.latest.calendarStatus==='partial'?' · Calendar count may be incomplete':view.latest.calendarStatus==='unavailable'?' · Calendar count unavailable':''}{view.latest.calendarCheckedAt!=null&&<>{' · Calendar checked '}{at(view.latest.calendarCheckedAt,view.timeZone??'UTC')}</>}{view.latest.commitmentStatus==='checked'?' · Open commitments checked':view.latest.commitmentStatus==='unavailable'?' · Open commitments unavailable':''}{view.latest.commitmentCheckedAt!=null&&<>{' · Commitments checked '}{at(view.latest.commitmentCheckedAt,view.timeZone??'UTC')}</>}{view.latest.messageId?' · Telegram message '+view.latest.messageId:''}</p>}
  <Button type="button" variant="outline" disabled={busy==='stop'||busy==='confirm'} onClick={()=>void refresh()}>Refresh agenda status</Button>
 </section>;
}
