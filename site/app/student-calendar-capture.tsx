"use client";

import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {CaptureFields,CapturePreview} from '@/lib/oron/student-calendar-capture';

const endpoint='/api/student-workspace/calendar-capture';
const empty:CaptureFields={title:'',start:'',end:'',timeZone:'',location:'',allDay:false};
function shown(value:string,fields:CaptureFields){
 return fields.allDay?value:new Intl.DateTimeFormat(undefined,{dateStyle:'long',timeStyle:'long',timeZone:fields.timeZone}).format(new Date(value));
}
class CaptureRequestError extends Error {
 constructor(readonly status:number,message:string){super(message);}
}
async function send(body:object|FormData){
 const form=body instanceof FormData;
 const res=await fetch(endpoint,{method:'POST',cache:'no-store',headers:form?undefined:{'Content-Type':'application/json'},body:form?body:JSON.stringify(body)});
 if(!res.ok){const error=await res.json().catch(()=>null) as {error?:string}|null;throw new CaptureRequestError(res.status,error?.error||'Could not complete the calendar review.');}
 return res;
}
export default function StudentCalendarCapture(){
 const [file,setFile]=useState<File|null>(null),[review,setReview]=useState<CapturePreview|null>(null),[draft,setDraft]=useState<CaptureFields>(empty);
 const [editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 useEffect(()=>{
  if(!review)return;
  const timer=setTimeout(()=>{setReview(null);setFile(null);setDraft(empty);setEditing(false);setNotice('Review expired. Select an attachment to start again.');},Math.max(0,review.expires-Date.now()));
  return ()=>clearTimeout(timer);
 },[review]);
 async function run(work:()=>Promise<void>){
  if(busy)return;
  setBusy(true);setError('');setNotice('');
  try{await work();}catch(e){setError(e instanceof Error?e.message:'Unable to complete the review.');}finally{setBusy(false);}
 }
 function display(next:CapturePreview){
  setReview(next);setDraft(next.fields??empty);setEditing(!next.fields&&next.canCorrect);
 }
 async function extract(){
  if(!file)return;
  const body=new FormData();body.append('file',file);body.append('consent','extract');
  display(await (await send(body)).json());
 }
 async function download(){
  if(!review)return;
  const res=await send({operation:'export',token:review.token,approved:true});
  if(!res.headers.get('Content-Type')?.startsWith('text/calendar'))throw new Error('The prepared calendar file is unavailable.');
  const blob=URL.createObjectURL(await res.blob()),a=document.createElement('a');a.href=blob;a.download='oron-event.ics';a.click();
  setTimeout(()=>URL.revokeObjectURL(blob),30_000);setNotice('Calendar file prepared. Open it in your calendar app to finish importing.');
 }
 async function discard(){
  try{if(review)await send({operation:'discard',token:review.token});}
  catch(e){if(!(e instanceof CaptureRequestError)||![404,409].includes(e.status))throw e;}
  setReview(null);setFile(null);setDraft(empty);setEditing(false);
 }
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby="capture-heading">
  <h2 id="capture-heading" className="text-lg font-semibold">Make a calendar file</h2>
  {!review?<><p>Choose one notice or invitation. Oron receives the file and its name. If you select Extract, OpenAI receives its contents under a generic filename to find one event. Corrections stay within Oron.</p>
   <label>Event attachment<input type="file" accept=".txt,.csv,.png,.jpg,.jpeg,.pdf" onChange={e=>setFile(e.target.files?.[0]??null)}/></label>
   <p>PDF, PNG, JPEG, text or CSV. Up to 4 MB, with a 24,000-character limit for text and CSV. Oron does not save the file or event details to its database or file storage. Your browser holds the review for up to 15 minutes. Oron records a random review ID and usage counter.</p>
   <Button type="button" disabled={!file||busy} onClick={()=>void run(extract)}>Extract event for review</Button>
  </>:<section aria-label="Review event file" className="space-y-3">
   <h3>Review the event</h3><p>Source {review.source.name} · fingerprint {review.source.fingerprint.slice(0,12)}</p>
   <p>Review expires at {new Date(review.expires).toLocaleTimeString()}. Import the file yourself after downloading.</p>
   {review.question&&<p>{review.question}</p>}
   {editing?<form className="grid gap-2" onSubmit={e=>{e.preventDefault();void run(async()=>display(await (await send({operation:'correct',token:review.token,fields:draft})).json()));}}>
    <label>Event title<input required maxLength={200} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></label>
    <label><input type="checkbox" checked={draft.allDay} onChange={e=>setDraft({...draft,allDay:e.target.checked,start:'',end:''})}/> All-day event</label>
    <label>{draft.allDay?'Start date':'Start with UTC offset'}<input required type={draft.allDay?'date':'text'} placeholder={draft.allDay?undefined:'2026-12-03T14:00:00+00:00'} value={draft.start} onChange={e=>setDraft({...draft,start:e.target.value})}/></label>
    <label>{draft.allDay?'End date (exclusive)':'End with UTC offset'}<input required type={draft.allDay?'date':'text'} placeholder={draft.allDay?undefined:'2026-12-03T15:00:00+00:00'} value={draft.end} onChange={e=>setDraft({...draft,end:e.target.value})}/></label>
    {!draft.allDay&&<label>Event time zone<input required placeholder="Europe/London" maxLength={80} value={draft.timeZone} onChange={e=>setDraft({...draft,timeZone:e.target.value})}/></label>}
    <label>Location<input maxLength={500} value={draft.location} onChange={e=>setDraft({...draft,location:e.target.value})}/></label>
    <Button type="submit" disabled={busy}>Review corrected event</Button>
   </form>:review.fields&&<><strong>{review.fields.title}</strong>
    <dl><dt>Start</dt><dd>{shown(review.fields.start,review.fields)}</dd><dt>{review.fields.allDay?'End date (exclusive)':'End'}</dt><dd>{shown(review.fields.end,review.fields)}</dd>
     {!review.fields.allDay&&<><dt>Time zone</dt><dd>{review.fields.timeZone}</dd></>}{review.fields.location&&<><dt>Location</dt><dd>{review.fields.location}</dd></>}</dl>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>setEditing(true)}>Edit event details</Button>
    <Button type="button" disabled={busy} onClick={()=>void run(download)}>Approve and download .ics</Button></>}
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void run(discard)}>Discard review</Button>
  </section>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </Card>;
}
