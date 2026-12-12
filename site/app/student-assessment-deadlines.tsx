"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';

const endpoint='/api/student-workspace/calendar-capture';
type Source={name:string;fingerprint:string};
type Row={sheet:string;row:number;title:string;due:string;token:string};
type Inspection={kind:'deadlines';source:Source;expires:number;token:string;rows:Row[]};
type Draft={title:string;date:string;time:string};
type ReviewRow={sheet:string;row:number;title:string;date:string;time:string;timeZone:string;dueAt:number};
type Review={kind:'deadlineReview';expires:number;token:string;rows:ReviewRow[]};
type Confirmation={status?:unknown;ids?:unknown[]};
class RequestError extends Error {constructor(readonly status:number,message:string){super(message);}}

function responseError(value:unknown){
 if(typeof value!=='object'||value===null||!('error'in value))return undefined;
 return typeof value.error==='string'?value.error:undefined;
}
async function post<T=unknown>(body:object|FormData,signal?:AbortSignal):Promise<T>{
 const form=body instanceof FormData,response=await fetch(endpoint,{method:'POST',cache:'no-store',signal,headers:form?undefined:{'Content-Type':'application/json'},body:form?body:JSON.stringify(body)});
 const data:unknown=await response.json().catch(()=>null);
 if(!response.ok)throw new RequestError(response.status,responseError(data)||'Could not complete the deadline review.');
 return data as T;
}
const rowKey=(row:Pick<Row,'sheet'|'row'>)=>row.sheet+'\u0000'+row.row;
function sourceDue(value:string):Pick<Draft,'date'|'time'>{
 const timed=/^(\d{4}-\d\d-\d\d)[T ]((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?$/.exec(value);
 if(timed)return {date:timed[1],time:timed[2]};
 return /^\d{4}-\d\d-\d\d$/.test(value)?{date:value,time:''}:{date:'',time:''};
}
function validZone(value:string){try{return !!value&&!!new Intl.DateTimeFormat('en',{timeZone:value}).resolvedOptions().timeZone;}catch{return false;}}
function browserZone(){return Intl.DateTimeFormat().resolvedOptions().timeZone||'Europe/London';}

export default function StudentAssessmentDeadlines({file,onBack,onComplete}:{file:File;onBack:()=>void;onComplete:()=>void}){
 const generation=useRef(0),controller=useRef<AbortController|null>(null);
 const [inspection,setInspection]=useState<Inspection|null>(null),[source,setSource]=useState<Source|null>(null),[selection,setSelection]=useState<string[]>([]),[drafts,setDrafts]=useState<Record<string,Draft>>({});
 const [review,setReview]=useState<Review|null>(null),[reviewSource,setReviewSource]=useState<Record<string,{title:string;due:string}>>({});
 const [timeZone,setTimeZone]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[uncertain,setUncertain]=useState(false),[savedCount,setSavedCount]=useState<number|null>(null);
 useEffect(()=>()=>{generation.current++;controller.current?.abort();},[]);
 const expires=review?.expires??inspection?.expires;
 useEffect(()=>{
  if(!expires)return;
  const timer=setTimeout(()=>{setInspection(null);setSource(null);setSelection([]);setDrafts({});setReview(null);setReviewSource({});setError('This review expired. Inspect the same workbook and review the batch again.');},Math.max(0,expires-Date.now()));
  return ()=>clearTimeout(timer);
 },[expires]);
 const chosen=inspection?.rows.filter(row=>selection.includes(rowKey(row)))??[];
 const complete=chosen.length>0&&chosen.length<=10&&validZone(timeZone)&&chosen.every(row=>!!drafts[rowKey(row)]?.title.trim()&&(drafts[rowKey(row)]?.title.trim().length??0)<=120&&/^\d{4}-\d\d-\d\d$/.test(drafts[rowKey(row)]?.date??'')&&/^\d\d:\d\d$/.test(drafts[rowKey(row)]?.time??''));
 async function inspect(preserve?:{selection:string[];drafts:Record<string,Draft>}){
  const current=++generation.current,requestController=new AbortController();controller.current?.abort();controller.current=requestController;setBusy(true);setError('');setNotice('');setUncertain(false);
  try{
   const body=new FormData();body.set('file',file);body.set('consent','inspect-deadlines');
   const next=await post<Inspection>(body,requestController.signal);
   if(current!==generation.current||requestController.signal.aborted)return;
   if(next?.kind!=='deadlines'||!Array.isArray(next.rows)||!next.source?.name||!next.token)throw new Error('The workbook returned an incomplete deadline list. Inspect it again.');
   setInspection(next);setSource(next.source);
   if(preserve){
    const matching=next.rows.filter(row=>preserve.selection.includes(rowKey(row)));
    setSelection(matching.map(rowKey));
    setDrafts(Object.fromEntries(matching.map(row=>[rowKey(row),preserve.drafts[rowKey(row)]??{title:row.title,...sourceDue(row.due)}])));
   }else{setSelection([]);setDrafts({});}
   setReview(null);setReviewSource({});
  }catch(e){if(current===generation.current&&!requestController.signal.aborted)handleError(e,'Workbook deadlines could not be inspected.');}
  finally{if(current===generation.current){controller.current=null;setBusy(false);}}
 }
 function handleError(e:unknown,fallback:string){
  if(e instanceof RequestError&&[401,403,404].includes(e.status)){setInspection(null);setSource(null);setSelection([]);setDrafts({});setReview(null);setReviewSource({});setError('Student access is unavailable. Reopen the student workspace before continuing.');return;}
  if(e instanceof RequestError&&e.status===409){const capacity=/100|limit|full/i.test(e.message);setInspection(null);setSource(null);setSelection([]);setDrafts({});setReview(null);setReviewSource({});setError(capacity?e.message:'This workbook review changed or expired. Inspect the same workbook again.');return;}
  setError(e instanceof Error?e.message:fallback);
 }
 function toggle(row:Row,checked:boolean){
  const key=rowKey(row);setReview(null);setReviewSource({});setError('');setUncertain(false);
  if(checked){if(selection.length>=10)return;setSelection(current=>current.includes(key)?current:[...current,key]);setDrafts(current=>({...current,[key]:current[key]??{title:row.title,...sourceDue(row.due)}}));}
  else{setSelection(current=>current.filter(value=>value!==key));setDrafts(current=>{const next={...current};delete next[key];return next;});}
 }
 function update(row:Row,change:Partial<Draft>){const key=rowKey(row);setReview(null);setReviewSource({});setUncertain(false);setDrafts(current=>({...current,[key]:{...current[key],...change}}));}
 async function reviewBatch(){
  if(!inspection||!complete||busy)return;
  setBusy(true);setError('');setNotice('');setUncertain(false);
  try{
   const rows=chosen.map(row=>({token:row.token,title:drafts[rowKey(row)].title.trim(),date:drafts[rowKey(row)].date,time:drafts[rowKey(row)].time,timeZone}));
   const next=await post<Review>({operation:'reviewDeadlines',token:inspection.token,rows});
   if(next?.kind!=='deadlineReview'||!Array.isArray(next.rows)||next.rows.length!==rows.length||!next.token)throw new Error('The full reminder batch could not be reviewed. Inspect the workbook again.');
   setReview(next);setReviewSource(Object.fromEntries(chosen.map(row=>[rowKey(row),{title:row.title,due:row.due}])));setInspection(null);
  }catch(e){handleError(e,'Could not review the selected deadlines.');}
  finally{setBusy(false);}
 }
 async function editBatch(){
  if(!review||busy)return;
  const preserved={selection:review.rows.map(rowKey),drafts:Object.fromEntries(review.rows.map(row=>[rowKey(row),{title:row.title,date:row.date,time:row.time}]))};
  setReview(null);setInspection(null);await inspect(preserved);
 }
 async function confirmBatch(){
  if(!review||busy)return;
  setBusy(true);setError('');setNotice('');
  try{
   const result=await post<Confirmation>({operation:'confirmDeadlines',token:review.token});
   if(result?.status!=='saved'||!Array.isArray(result.ids)||result.ids.length!==review.rows.length||!result.ids.every(id=>typeof id==='string'&&id.length>0))throw new Error('The save confirmation was incomplete. Retry this exact approval to check the receipt.');
   window.dispatchEvent(new Event('oron-student-goal-changed'));
   setSavedCount(result.ids.length);setReview(null);setReviewSource({});setInspection(null);setSource(null);setSelection([]);setDrafts({});setUncertain(false);
  }catch(e){
   if(e instanceof RequestError&&[401,403,404,409].includes(e.status)){handleError(e,'The deadline review is no longer available.');return;}
   setUncertain(true);setError('Save confirmation is uncertain. Retry this same reviewed batch; Oron will return the existing receipt if it already saved. No reminders are sent outside your private workspace.');
  }finally{setBusy(false);}
 }
 async function cancel(){
  if(busy)return;
  const token=review?.token??inspection?.token;
  if(token)try{await post({operation:'discardDeadlines',token});}catch{/* The local review is cleared either way. */}
  setInspection(null);setSource(null);setSelection([]);setDrafts({});setReview(null);setReviewSource({});setError('');setNotice('');setUncertain(false);setSavedCount(null);onBack();
 }
 function choosePurpose(){generation.current++;controller.current?.abort();controller.current=null;onBack();}
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby="deadline-heading">
  <h2 id="deadline-heading" className="text-lg font-semibold">Assessment deadline reminders</h2>
  <p>Choose assessment rows, set each reminder time in your local time zone, then review the whole batch. Saving adds private workspace reminders only; it sends no Telegram or calendar messages.</p>
  {savedCount!==null?<section aria-label="Saved deadline reminders"><p role="status">Saved all {savedCount} private deadline reminders to your workspace.</p><Button type="button" onClick={onComplete}>Choose another workbook</Button></section>
  :review?<section aria-label="Review all deadline reminders" className="space-y-3">
   <h3 className="font-medium">Review all {review.rows.length} reminders</h3>
   <p>Source {source?.name??file.name}</p>{source?.fingerprint&&<details><summary>Workbook identity</summary><p>Fingerprint {source.fingerprint}</p></details>}
   <ul className="space-y-3">{review.rows.map(row=>{const evidence=reviewSource[rowKey(row)];return <li key={rowKey(row)} className="rounded-md border border-border p-3">
    <strong>{row.title}</strong><p>{row.sheet} · Row {row.row}</p><p>Source title: {evidence?.title}</p><p>Source due: {evidence?.due||'No due value in this row'}</p>
    <p>Reminder: {row.date} at {row.time} · {row.timeZone}</p>
   </li>;})}</ul>
   <p>All {review.rows.length} will be saved together. If any row is no longer valid, none will be saved.</p>
   <p>Approval saves only to your private workspace. No Telegram or calendar messages will be sent.</p>
   <p>To change anything, Oron will inspect this same selected workbook again and you’ll review the whole batch again before saving.</p>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void editBatch()}>Edit selected reminders</Button>
   <Button type="button" disabled={busy} onClick={()=>void confirmBatch()}>{busy?'Saving all reminders…':uncertain?'Retry same approval':'Save all private reminders'}</Button>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void cancel()}>Cancel batch</Button>
  </section>:inspection?<section aria-label="Assessment deadline workbook rows" className="space-y-3">
   <h3>Select up to 10 assessment rows</h3><p>Source {inspection.source.name}</p><details><summary>Workbook identity</summary><p>Fingerprint {inspection.source.fingerprint}</p></details>
   <p>{selection.length} of 10 selected. No rows are selected automatically.</p>
   {inspection.rows.length?<ul className="space-y-2">{inspection.rows.map(row=>{const key=rowKey(row),checked=selection.includes(key),draft=drafts[key]??{title:row.title,date:'',time:''};return <li key={row.token} className="rounded-md border border-border p-3 space-y-2">
    <label className="flex items-start gap-2"><input type="checkbox" checked={checked} disabled={busy||(!checked&&selection.length>=10)} onChange={e=>toggle(row,e.currentTarget.checked)}/><span><strong>{row.title}</strong><br/>{row.sheet} · Row {row.row}<br/>Source due: {row.due||'No due value in this row'}</span></label>
    {checked&&<div className="grid gap-2 pl-6">
     <label>Reminder task<input required maxLength={120} disabled={busy} value={draft.title} onChange={e=>update(row,{title:e.currentTarget.value})}/></label>
     <label>Due date<input required type="date" disabled={busy} value={draft.date} onChange={e=>update(row,{date:e.currentTarget.value})}/></label>
     <label>Reminder time<input required type="time" disabled={busy} value={draft.time} onChange={e=>update(row,{time:e.currentTarget.value})}/></label>
    </div>}
   </li>;})}</ul>:<p role="status">No assessment rows could be read from this workbook.</p>}
   <label>Local time zone for these reminders<input required maxLength={80} disabled={busy} value={timeZone} onChange={e=>{setTimeZone(e.currentTarget.value);setReview(null);setUncertain(false);}} placeholder="Europe/London" aria-invalid={!!timeZone&&!validZone(timeZone)}/></label>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>setTimeZone(browserZone())}>Use my device’s time zone</Button>
   {timeZone&&!validZone(timeZone)&&<p role="alert">Enter a valid IANA time zone, such as Europe/London.</p>}
   <Button type="button" disabled={busy||!complete} onClick={()=>void reviewBatch()}>Review all selected reminders</Button>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void cancel()}>Cancel assessment review</Button>
  </section>:<section className="space-y-3">
   <p>The selected workbook is sent to Oron for in-memory row reading. OpenAI receives none of it. Choose this purpose only if you want private reminders from assessment deadlines.</p>
   <Button type="button" disabled={busy} onClick={()=>void inspect()}>Inspect workbook deadlines</Button>
   <Button type="button" variant="outline" onClick={choosePurpose}>{busy?'Cancel inspection':'Choose a different purpose'}</Button>
  </section>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </Card>;
}
