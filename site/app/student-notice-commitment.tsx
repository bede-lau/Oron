"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import type {CapturePreview} from '@/lib/oron/student-calendar-capture';
import type {CommitmentFields} from '@/lib/oron/student-commitment-capture';
import StudentCommitmentFields from './student-commitment-fields';

const endpoint='/api/student-workspace/calendar-capture';
type NoticeReview={phase:'review';token:string;source:{name:string;fingerprint:string;sheet?:string;row?:number};expires:number;fields:CommitmentFields};
type Saved={phase:'saved';id:string};
class NoticeCommitmentError extends Error {
 constructor(readonly status:number,message:string){super(message);}
}
function fieldsReady(fields:CommitmentFields){
 return !!fields.task.trim()&&!!fields.date&&!!fields.time&&!!fields.timeZone&&fields.personState!=='unresolved'
  &&(fields.personState!=='named'||!!fields.person.trim())&&(fields.followUp===undefined||fields.followUp===null||!!fields.followUp.date&&!!fields.followUp.time&&!!fields.followUp.timeZone);
}
function isReview(value:unknown):value is NoticeReview{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const item=value as Partial<NoticeReview>;
 return item.phase==='review'&&typeof item.token==='string'&&!!item.token&&!!item.source&&typeof item.source.name==='string'
  &&typeof item.source.fingerprint==='string'&&Number.isFinite(item.expires)&&!!item.fields;
}
function isSaved(value:unknown):value is Saved{
 return !!value&&typeof value==='object'&&!Array.isArray(value)&&(value as Partial<Saved>).phase==='saved'
  &&typeof (value as Partial<Saved>).id==='string'&&!!(value as Partial<Saved>).id;
}
function isPreview(value:unknown):value is CapturePreview{
 return !!value&&typeof value==='object'&&!Array.isArray(value)&&typeof (value as Partial<CapturePreview>).token==='string'
  &&typeof (value as Partial<CapturePreview>).expires==='number'&&!!(value as Partial<CapturePreview>).source;
}
async function post(body:object){
 const response=await fetch(endpoint,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const value=await response.json().catch(()=>null) as {error?:unknown}|null;
 if(!response.ok)throw new NoticeCommitmentError(response.status,typeof value?.error==='string'?value.error:'Could not update the private commitment review.');
 return value;
}

export default function StudentNoticeCommitment({preview,disabled,onPreview,onSaved,onSourceStale,onReviewChange}:{preview:CapturePreview;disabled:boolean;onPreview:(value:CapturePreview)=>void;onSaved:(id:string)=>void;onSourceStale:(message:string)=>void;onReviewChange:(active:boolean)=>void}){
 const draft=preview.commitmentDraft;
 const [fields,setFields]=useState<CommitmentFields|undefined>(draft),[review,setReview]=useState<NoticeReview>(),[saved,setSaved]=useState(false),[uncertain,setUncertain]=useState(false),[busy,setBusy]=useState(false),[open,setOpen]=useState(false),[error,setError]=useState('');
 const mounted=useRef(false),sequence=useRef(0),restoredFields=useRef<CommitmentFields|undefined>(undefined);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{const restored=restoredFields.current;restoredFields.current=undefined;sequence.current++;setFields(restored??preview.commitmentDraft);setReview(undefined);setSaved(false);setUncertain(false);setBusy(false);setOpen(!!restored);setError('');},[preview.token,preview.commitmentDraft]);
 useEffect(()=>{onReviewChange(open&&!saved);},[onReviewChange,open,saved]);
 if(!draft||!fields)return null;
 const current=(id:number)=>mounted.current&&id===sequence.current;
 const stale=(reason:unknown):reason is NoticeCommitmentError=>reason instanceof NoticeCommitmentError&&[401,403,404,409].includes(reason.status);
 async function run(work:(id:number)=>Promise<void>){
  if(disabled||busy)return;
  const request=++sequence.current;setBusy(true);setError('');
  try{await work(request);}
  catch(reason){
   if(!current(request))return;
   if(stale(reason)){onSourceStale(reason.message);return;}
   setError(reason instanceof Error?reason.message:'Could not update the private commitment review.');
  }finally{if(current(request))setBusy(false);}
 }
 async function reviewDraft(){
  if(!fields||!fieldsReady(fields))return;
  await run(async request=>{
   const value=await post({operation:'reviewNoticeCommitment',token:preview.token,fields});
   if(!isReview(value))throw new Error('The private commitment review was incomplete. Edit the details and try again.');
   if(!current(request))return;
   setReview(value);setUncertain(false);
  });
 }
 async function confirm(){
  if(!review)return;
  await run(async request=>{
   try{
    const value=await post({operation:'confirmNoticeCommitment',token:review.token,approved:true});
    if(!isSaved(value))throw new Error('The private commitment was not confirmed. Retry the same review to check its receipt.');
    if(!current(request))return;
    setSaved(true);setUncertain(false);onSaved(value.id);
   }catch(reason){
    if(reason instanceof NoticeCommitmentError&&reason.status>=500||!(reason instanceof NoticeCommitmentError)){
     if(current(request))setUncertain(true);
     return;
    }
    throw reason;
   }
  });
 }
 async function cancel(){
  if(!review)return;
  await run(async request=>{
   const value=await post({operation:'cancelNoticeCommitment',token:review.token});
   if(!isPreview(value))throw new Error('The commitment review could not be cancelled. Try again.');
   if(!current(request))return;
   restoredFields.current=review.fields;
   onPreview(value);
  });
 }
 const suggested=draft.date&&draft.time&&draft.timeZone?'The event starts '+draft.date+' at '+draft.time+' '+draft.timeZone+'.':'The notice does not give an exact event start.';
 return <section aria-label="Create private commitment from notice" className="space-y-2 rounded-md border p-3">
  <h4 className="font-medium">Create private commitment</h4>
  {saved?<p role="status">Private commitment saved in Your day.</p>:review?<>
   <p>Review the task before saving. The selected notice remains private evidence.</p>
   <p>{review.source.name} · fingerprint {review.source.fingerprint.slice(0,12)}{review.source.sheet&&<> · {review.source.sheet} · Row {review.source.row}</>}</p>
   <StudentCommitmentFields fields={review.fields} source="" disabled change={()=>{}}/>
   <p>Review ends {new Date(review.expires).toLocaleString()}.</p>
   {uncertain&&<p role="alert">The save could not be confirmed. Retry this exact review to check the receipt.</p>}
   <div className="flex flex-wrap gap-2"><Button type="button" disabled={disabled||busy} onClick={()=>void confirm()}>{uncertain?'Retry private commitment save':'Approve and save private commitment'}</Button><Button type="button" variant="outline" disabled={disabled||busy||uncertain} onClick={()=>void cancel()}>Return to editing</Button></div>
  </>:open?<>
   <p>{suggested} Choose when your task is due.</p>
   <StudentCommitmentFields fields={fields} source="" disabled={disabled||busy} change={setFields}/>
   <div className="flex flex-wrap gap-2"><Button type="button" disabled={disabled||busy||!fieldsReady(fields)} onClick={()=>void reviewDraft()}>Review private commitment</Button><Button type="button" variant="outline" disabled={disabled||busy} onClick={()=>setOpen(false)}>Close commitment editor</Button></div>
  </>:<>
   <p>{suggested} Choose when your task is due.</p>
   <Button type="button" disabled={disabled||busy} onClick={()=>setOpen(true)}>Create private commitment</Button>
  </>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
