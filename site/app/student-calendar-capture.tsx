"use client";

import {useEffect,useId,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {CaptureFields,CapturePreview,WorkbookInspection} from '@/lib/oron/student-calendar-capture';
import {studentPublicEventUrl,type StudentPublicEventProvider} from '@/lib/oron/student-public-event-url';
import StudentAssessmentDeadlines from './student-assessment-deadlines';
import StudentNoticeCommitment from './student-notice-commitment';

const endpoint='/api/student-workspace/calendar-capture';
const workbookMime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const empty:CaptureFields={title:'',start:'',end:'',timeZone:'',location:'',allDay:false};
function classifiedPublicEventUrl(value:unknown){
 try{return studentPublicEventUrl(value);}catch{return null;}
}
function publicEventPlatform(provider:StudentPublicEventProvider){
 return provider==='luma'?'Luma':'Eventbrite';
}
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
export default function StudentCalendarCapture({googleEvent=false,privateReminder=false,initialGmailReview,onCloseGmailReview}:{googleEvent?:boolean;privateReminder?:boolean;initialGmailReview?:CapturePreview;onCloseGmailReview?:()=>void}){
 const headingId=useId();
 const [reminderState,setReminderState]=useState<'idle'|'uncertain'|'saved'>('idle');
 const [mode,setMode]=useState<'file'|'paste'|'link'>('file'),[paste,setPaste]=useState(''),[pastedSource,setPastedSource]=useState<string|null>(null),[publicEventUrl,setPublicEventUrl]=useState(''),[publicTimeZone,setPublicTimeZone]=useState('UTC');
 const selectedPublicEvent=classifiedPublicEventUrl(publicEventUrl.trim()),selectedProvider=selectedPublicEvent?.provider??'eventbrite',selectedPlatform=publicEventPlatform(selectedProvider);
 const [file,setFile]=useState<File|null>(null),[review,setReview]=useState<CapturePreview|null>(initialGmailReview??null),[draft,setDraft]=useState<CaptureFields>(initialGmailReview?.fields??{...empty,...initialGmailReview?.draft});
 const [inspection,setInspection]=useState<WorkbookInspection|null>(null),[selection,setSelection]=useState('');
 const [deadlineMode,setDeadlineMode]=useState(false);
 const [noticeCommitmentReview,setNoticeCommitmentReview]=useState(false);
 const [sourceTimes,setSourceTimes]=useState<{start:string;end:string}|null>(null);
 const generation=useRef(0),locked=useRef(false),mounted=useRef(false),fileInput=useRef<HTMLInputElement>(null);
 const rowInput=useRef<HTMLSelectElement>(null),eventHeading=useRef<HTMLHeadingElement>(null);
 const focusAfter=useRef<{origin:Element|null;stage:'rows'|'event'}|null>(null);
 const workbook=file&&(/\.xlsx$/i.test(file.name)||file.type===workbookMime);
 const expires=review?.expires??inspection?.expires;
 const [editing,setEditing]=useState(!!initialGmailReview&&!initialGmailReview.fields&&initialGmailReview.canCorrect),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
 const stillCurrent=(current:number)=>mounted.current&&current===generation.current;
 useEffect(()=>{
  const target=focusAfter.current;focusAfter.current=null;
  if(target&&(document.activeElement===document.body||document.activeElement===target.origin)){
   (target.stage==='rows'?rowInput.current:eventHeading.current)?.focus();
  }
 },[inspection,review]);
 useEffect(()=>{
  if(!expires)return;
  const timer=setTimeout(()=>{chooseFile(null);setReview(null);setDraft(empty);setEditing(false);setNotice('Review expired. Choose a source to start again.');},Math.max(0,expires-Date.now()));
  return ()=>clearTimeout(timer);
 },[expires]);
 useEffect(()=>{if(initialGmailReview)eventHeading.current?.focus();},[initialGmailReview]);
 async function run(work:()=>Promise<void>){
  if(locked.current)return;
  const current=generation.current;locked.current=true;setBusy(true);setError('');setNotice('');
  try{await work();}catch(e){if(stillCurrent(current)){if(e instanceof CaptureRequestError&&[401,403,404,409].includes(e.status)){chooseFile(null);if(e.status!==409)setPaste('');}setError(e instanceof Error?e.message:'Unable to complete the review.');}}
  finally{if(stillCurrent(current)){locked.current=false;setBusy(false);}}
 }
 function chooseFile(next:File|null){
  if(!next&&fileInput.current)fileInput.current.value='';
  focusAfter.current=null;generation.current++;locked.current=false;setBusy(false);setFile(next);setReminderState('idle');setSelection('');setInspection(null);setReview(null);setDraft(empty);setEditing(false);setPastedSource(null);setSourceTimes(null);setDeadlineMode(false);setNoticeCommitmentReview(false);setError('');setNotice('');
 }
 function switchSourceMode(next:'file'|'paste'|'link'){chooseFile(null);setPaste('');setMode(next);}
 function changePaste(value:string){chooseFile(null);setPaste(value);}
 function changePublicUrl(value:string){chooseFile(null);setPublicEventUrl(value);}
 function changePublicTimeZone(value:string){chooseFile(null);setPublicTimeZone(value);}
 function display(next:CapturePreview){
  setReview(next);setDraft(next.fields??{...empty,...next.draft});setEditing(!next.fields&&next.canCorrect);setNoticeCommitmentReview(false);
 }
 function noticeCommitmentSaved(){
  chooseFile(null);setPaste('');setNotice('Private commitment saved in Your day.');
  window.dispatchEvent(new Event('oron-student-goal-changed'));window.dispatchEvent(new Event('oron-day-commitment-changed'));
 }
 function noticeCommitmentStale(message:string){chooseFile(null);setNoticeCommitmentReview(false);setError(message);}
 async function extract(){
  const text=mode==='paste'?paste:null;
  const selected=mode==='paste'?(text?.trim()?new File([text],'pasted-notice.txt',{type:'text/plain'}):null):file;
  if(!selected)return;
  const origin=document.activeElement,current=generation.current,body=new FormData();body.append('file',selected);body.append('consent',workbook?'inspect-workbook':'extract');
  const result=await (await send(body)).json();
  if(!stillCurrent(current))return;
  if(workbook){focusAfter.current={origin,stage:'rows'};setInspection(result as WorkbookInspection);setSelection('');}
  else {focusAfter.current={origin,stage:'event'};setPastedSource(text);display(result as CapturePreview);}
 }
 async function readPublicEvent(){
  const url=publicEventUrl.trim(),timeZone=publicTimeZone.trim();
  if(!url)return;
  try{new Intl.DateTimeFormat(undefined,{timeZone});}catch{throw new Error('Enter a valid time zone such as UTC or Europe/London.');}
  const origin=document.activeElement,current=generation.current;
  let next:CapturePreview;
  try{next=await (await send({operation:'readPublicEvent',url,consent:true,timeZone})).json() as CapturePreview;}
  catch(e){if(e instanceof CaptureRequestError&&e.status===400)throw new Error('Use the public '+selectedPlatform+' event listing link without tracking or ticket information.');if(e instanceof CaptureRequestError&&[404,502].includes(e.status))throw new Error('Could not read that public listing. Check the '+selectedPlatform+' link and try again.');throw e;}
  if(!stillCurrent(current))return;
  focusAfter.current={origin,stage:'event'};setFile(null);setInspection(null);setSelection('');setPastedSource(null);setSourceTimes(null);display(next);
 }
 async function selectRow(){
  const item=selection===''?undefined:inspection?.rows[Number(selection)];
  if(!item)return;
  const origin=document.activeElement,current=generation.current;
  let next:CapturePreview;
  try{next=await (await send({operation:'selectRow',token:item.token})).json() as CapturePreview;}
  catch(e){
   if(stillCurrent(current)&&e instanceof CaptureRequestError&&[404,409].includes(e.status)){setInspection(null);setSelection('');}
   if(!(e instanceof CaptureRequestError))throw new Error('Selection could not be confirmed. Review the same row again.');
   throw e;
  }
  if(!stillCurrent(current))return;
  focusAfter.current={origin,stage:'event'};setSourceTimes({start:item.start,end:item.end});setInspection(null);setSelection('');setFile(null);display(next);
 }
 async function correct(){
  if(!review)return;
  const current=generation.current,next=await (await send({operation:'correct',token:review.token,fields:draft})).json() as CapturePreview;
  if(stillCurrent(current))display(next);
 }
 async function saveReminder(){
  if(!review?.fields||review.fields.allDay||!privateReminder)return;
  const current=generation.current;
  try{
   const result=await (await send({operation:'saveEventReminder',token:review.token,approved:true})).json() as {status?:unknown;ids?:unknown};
   if(!stillCurrent(current))return;
   if(result?.status!=='saved'||!Array.isArray(result.ids)||result.ids.length!==1||typeof result.ids[0]!=='string'||!result.ids[0])throw new Error();
   setReminderState('saved');
   window.dispatchEvent(new Event('oron-student-goal-changed'));
  }catch(reason){
   if(reason instanceof CaptureRequestError&&reason.status<500)throw reason;
   if(stillCurrent(current))setReminderState('uncertain');
  }
 }
 async function download(){
  if(!review)return;
  const current=generation.current,res=await send({operation:'export',token:review.token,approved:true});
  if(!res.headers.get('Content-Type')?.startsWith('text/calendar'))throw new Error('The prepared calendar file is unavailable.');
  const bytes=await res.blob();if(!stillCurrent(current)||Date.now()>=review.expires)return;
  const blob=URL.createObjectURL(bytes),a=document.createElement('a');a.href=blob;a.download='oron-event.ics';a.click();
  setTimeout(()=>URL.revokeObjectURL(blob),30_000);setNotice('Calendar file prepared. Open it in your calendar app to finish importing.');
 }
 async function reviewForGoogle(){
  if(!review||!review.fields||!googleEvent||locked.current)return;
  const current=generation.current;locked.current=true;setBusy(true);setError('');setNotice('');
  try{
   const [linkResponse,eventResponse]=await Promise.all([
    fetch('/api/student-workspace/google-calendar',{cache:'no-store'}),
    fetch('/api/student-workspace/google-event',{cache:'no-store'}),
   ]);
   if(!linkResponse.ok||!eventResponse.ok)throw new Error('Refresh your Google Calendar connection and event review, then try again.');
   const link=await linkResponse.json() as {phase?:string;version?:string};
   const event=await eventResponse.json() as {phase?:string;version?:string};
   if(!stillCurrent(current))return;
   if(link.phase!=='connected'||!link.version)throw new Error('Connect Google Calendar in your student workspace before reviewing this event. You can still download the .ics file.');
   if(event.phase==='checking'||['review','oauth','exchange','ready'].includes(event.phase??''))throw new Error('Finish or close the existing Google event review before reviewing a captured event.');
   const response=await fetch('/api/student-workspace/google-event',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:'review-capture',token:review.token,readVersion:link.version,version:event.version??null})});
   if(!response.ok){const data=await response.json().catch(()=>null) as {error?:string}|null;throw new Error(data?.error||'The capture could not be sent for review. Your .ics download remains available.');}
   const result=await response.json() as {phase?:string;source?:string};
   if(!stillCurrent(current))return;
   if(result.phase!=='review'||result.source!=='capture')throw new Error('Google returned an unexpected event review. Your .ics download remains available.');
   window.dispatchEvent(new Event('oron-student-google-event-capture-reviewed'));
   setNotice('Event details are ready in your Google Calendar review. Google will ask for permission only if you choose to authorize it.');
  }catch(e){if(stillCurrent(current))setError(e instanceof Error?e.message:'Could not review this capture for Google Calendar.');}
  finally{if(stillCurrent(current)){locked.current=false;setBusy(false);}}
 }
 async function discard(){
  const current=generation.current,token=review?.token??inspection?.token;
  try{if(token)await send({operation:'discard',token});}
  catch(e){if(!(e instanceof CaptureRequestError)||e.status!==409)throw e;}
  if(stillCurrent(current)){chooseFile(null);setReview(null);setDraft(empty);setEditing(false);onCloseGmailReview?.();}
 }
 const publicSource=review?.source,publicSourceUrl=classifiedPublicEventUrl(publicSource?.url);
 const publicSourcePlatform=publicSourceUrl?publicEventPlatform(publicSourceUrl.provider):'Eventbrite';
 const publicCheckedAt=typeof publicSource?.checkedAt==='number'&&Number.isFinite(publicSource.checkedAt)?publicSource.checkedAt:null;
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby={headingId}>
  <h2 id={headingId} className="text-lg font-semibold">{initialGmailReview?'Calendar event from Gmail':'Make a calendar file'}</h2>
  {deadlineMode&&file?<StudentAssessmentDeadlines file={file} onBack={()=>setDeadlineMode(false)} onComplete={()=>chooseFile(null)}/>:!review&&initialGmailReview?<Button type="button" variant="outline" onClick={onCloseGmailReview}>Close calendar review</Button>:!review?<><fieldset><legend>Event source</legend><label><input type="radio" name="calendar-source" checked={mode==='file'} onChange={()=>switchSourceMode('file')}/> Choose file</label> <label><input type="radio" name="calendar-source" checked={mode==='paste'} onChange={()=>switchSourceMode('paste')}/> Paste notice</label> <label><input type="radio" name="calendar-source" checked={mode==='link'} onChange={()=>switchSourceMode('link')}/> Public event link</label></fieldset>
  {mode==='link'?<section aria-label={'Public '+selectedPlatform+' event link'} className="space-y-2"><label>Public {selectedPlatform} event URL<input type="url" maxLength={2048} value={publicEventUrl} disabled={busy} onChange={e=>changePublicUrl(e.target.value)} placeholder={selectedProvider==='luma'?'https://lu.ma/event-slug':'https://www.eventbrite.co.uk/e/event-name-tickets-123456'}/></label><label>Time zone for display<input required maxLength={80} value={publicTimeZone} disabled={busy} onChange={e=>changePublicTimeZone(e.target.value)}/></label><p>Check a public {selectedPlatform} listing to review the details available at that time. Oron uses a listing snapshot for this review. Choose the time zone for the preview. Use the listing link without tracking or ticket information. This reads the public listing; it does not open ticket or checkout pages or guess the venue time zone.</p><Button type="button" disabled={!selectedPublicEvent||busy} onClick={()=>void run(readPublicEvent)}>Check public {selectedPlatform} listing</Button></section>:mode==='paste'?<><label>Class notice or chat excerpt<textarea className="block min-h-32 w-full min-w-0 rounded-md border border-input bg-background p-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" value={paste} maxLength={24000} onChange={e=>changePaste(e.target.value)}/></label><p>Extracting sends this pasted text to OpenAI to find one event. Review the proposed details against the text before downloading. Oron does not save the pasted text.{googleEvent?' If you choose Google review, Oron temporarily stores the reviewed event details in encrypted form to complete the review.':''}</p><p>Up to 24,000 characters. Your browser holds the review for up to 15 minutes.</p><Button type="button" disabled={!paste.trim()||busy} onClick={()=>void run(extract)}>Extract event for review</Button></>:<><label>Event attachment<input ref={fileInput} type="file" accept=".txt,.csv,.png,.jpg,.jpeg,.pdf,.xlsx" onChange={e=>chooseFile(e.target.files?.[0]??null)}/></label>
   {workbook?<><p>Inspecting sends this workbook and its filename to Oron. Oron reads visible event rows on its server to prepare your selection. OpenAI receives none of the workbook.</p>
    <p>Use Title, Start and End headers in row 1, with optional TimeZone and Location. Use visible, unmerged cells. In Excel, format Start and End as Text before entering ISO values such as 2027-06-18 or 2027-06-18T14:00. Timed events need a UTC offset or a time zone such as Europe/London. For all-day events, End is the first day after the event.</p>
     {!inspection?<div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void run(extract)}>Inspect workbook</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setDeadlineMode(true)}>Make private assessment reminders</Button></div>:<section aria-label="Workbook rows" className="space-y-2">
     <h3>Select one event row</h3><p>{inspection.source.name} · fingerprint {inspection.source.fingerprint.slice(0,12)}</p>
     {inspection.rows.length?<label>Worksheet and row<select ref={rowInput} value={selection} disabled={busy} onChange={e=>setSelection(e.target.value)}>
      <option value="">Choose a row</option>{inspection.rows.map((r,index)=><option key={r.token} value={String(index)}>{r.sheet} · Row {r.row} · {r.title} · {r.start||'Start missing'} – {r.end||'End missing'}</option>)}
     </select></label>:<p role="status">No visible event rows could be selected. Check the headers and the Text format for Start and End. You can also save the intended row as CSV and choose the separate OpenAI extraction option.</p>}
     <Button type="button" disabled={busy||selection===''} onClick={()=>void run(selectRow)}>Review selected row</Button>
     <Button type="button" variant="outline" disabled={busy} onClick={()=>void run(discard)}>Discard workbook review</Button>
    </section>}
    <p>Up to 1 MiB, 8 sheets, 200 rows per sheet and 32 event rows. Oron processes the workbook in memory and keeps a random review ID and usage counter. Your browser holds the review for up to 15 minutes.</p>
   </>:<><p>Choose one notice or invitation. For PDF, PNG, JPEG, text or CSV, selecting Extract sends its contents to OpenAI under a generic filename to find one event. Oron receives the original filename. Corrections stay within Oron. For an Excel workbook, select an .xlsx file to inspect its event rows within Oron.</p>
    <p>PDF, PNG, JPEG, text or CSV. Up to 4 MB, with a 24,000-character limit for text and CSV. Oron does not save the source file. {googleEvent?'If you choose Google review, Oron temporarily stores the reviewed event details in encrypted form to complete the review. ':privateReminder?'Only a reminder you approve is saved in your workspace. ':'Oron does not save event details to its database or file storage. '}Your browser holds the review for up to 15 minutes. Oron records a random review ID and usage counter.</p>
    <Button type="button" disabled={!file||busy} onClick={()=>void run(extract)}>Extract event for review</Button>
   </>}</>}
  </>:<section aria-label="Review event file" className="space-y-3">
   <h3 ref={eventHeading} tabIndex={-1}>{noticeCommitmentReview?'Review your commitment':'Review the event'}</h3><p>Source {review.source.name} · fingerprint {review.source.fingerprint.slice(0,12)}{review.source.sheet&&<> · {review.source.sheet} · Row {review.source.row}</>}</p>
   {publicSourceUrl&&publicCheckedAt!==null&&<section aria-label="Public source snapshot"><p>Public {publicSourcePlatform} snapshot checked {new Date(publicCheckedAt).toLocaleString()}</p><a href={publicSourceUrl.url.href} target="_blank" rel="noopener noreferrer">Open public {publicSourcePlatform} listing</a></section>}
   {pastedSource!==null&&<section aria-label="Pasted notice"><h4 className="font-semibold">Pasted notice</h4><pre className="whitespace-pre-wrap break-words">{pastedSource}</pre><Button type="button" variant="outline" disabled={busy||noticeCommitmentReview} onClick={()=>void run(discard)}>Edit pasted notice</Button></section>}
   {sourceTimes&&<p>Source start {sourceTimes.start||'missing'} · Source end {sourceTimes.end||'missing'}</p>}
   {!noticeCommitmentReview&&<p>Review expires at {new Date(review.expires).toLocaleTimeString()}. Import the file yourself after downloading.</p>}
   {review.question&&<p>{review.question}</p>}
   {editing&&!noticeCommitmentReview?<form className="grid gap-2" onSubmit={e=>{e.preventDefault();void run(correct);}}>
    <label>Event title<input required maxLength={200} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></label>
    <label><input type="checkbox" checked={draft.allDay} onChange={e=>setDraft({...draft,allDay:e.target.checked,start:'',end:''})}/> All-day event</label>
    <label>{draft.allDay?'Start date':'Start with UTC offset'}<input required type={draft.allDay?'date':'text'} placeholder={draft.allDay?undefined:'2026-12-03T14:00:00+00:00'} value={draft.start} onChange={e=>setDraft({...draft,start:e.target.value})}/></label>
    <label>{draft.allDay?'End date (exclusive)':'End with UTC offset'}<input required type={draft.allDay?'date':'text'} placeholder={draft.allDay?undefined:'2026-12-03T15:00:00+00:00'} value={draft.end} onChange={e=>setDraft({...draft,end:e.target.value})}/></label>
    {!draft.allDay&&<label>Event time zone<input required placeholder="Europe/London" maxLength={80} value={draft.timeZone} onChange={e=>setDraft({...draft,timeZone:e.target.value})}/></label>}
    <label>Location<input maxLength={500} value={draft.location} onChange={e=>setDraft({...draft,location:e.target.value})}/></label>
    <Button type="submit" disabled={busy}>Review corrected event</Button>
   </form>:review.fields&&!noticeCommitmentReview&&<><strong>{review.fields.title}</strong>
    <dl><dt>Start</dt><dd>{shown(review.fields.start,review.fields)}</dd><dt>{review.fields.allDay?'End date (exclusive)':'End'}</dt><dd>{shown(review.fields.end,review.fields)}</dd>
     {!review.fields.allDay&&<><dt>Time zone</dt><dd>{review.fields.timeZone}</dd></>}{review.fields.location&&<><dt>Location</dt><dd>{review.fields.location}</dd></>}</dl>
    {reminderState==='idle'&&<Button type="button" variant="outline" disabled={busy} onClick={()=>setEditing(true)}>Edit event details</Button>}
    {privateReminder&&!review.fields.allDay&&!review.question&&review.canCorrect&&<section aria-label="Private reminder" className="space-y-2">
     {reminderState==='saved'?<p role="status">Saved a private reminder for the event start. You can find it under Study goals.</p>:<>
      <p>Save this title and start time in your workspace with the source name and fingerprint. No Telegram alert or calendar change.</p>
      {reminderState==='uncertain'&&<p role="alert">The save could not be confirmed. Retry this review to check the same reminder.</p>}
      <Button type="button" variant="outline" disabled={busy} onClick={()=>void run(saveReminder)}>{reminderState==='uncertain'?'Retry reminder save':'Save private reminder at start'}</Button>
     </>}
    </section>}
    {googleEvent&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void reviewForGoogle()}>Review for Google Calendar</Button>}
    <Button type="button" disabled={busy} onClick={()=>void run(download)}>Approve and download .ics</Button></>}
   {privateReminder&&reminderState==='idle'&&review.commitmentDraft&&<StudentNoticeCommitment preview={review} disabled={busy} onPreview={display} onSaved={noticeCommitmentSaved} onSourceStale={noticeCommitmentStale} onReviewChange={setNoticeCommitmentReview}/>}
   {!noticeCommitmentReview&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void run(discard)}>{reminderState==='idle'?'Discard review':'Close event review'}</Button>}
  </section>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </Card>;
}
