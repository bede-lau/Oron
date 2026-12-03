"use client";

import {useState} from 'react';
import {Button} from '@/components/ui/button';
import StudentCommitmentFields from './student-commitment-fields';
import type {CommitmentFields} from '@/lib/oron/student-commitment-capture';

const endpoint='/api/student-workspace/day';
type Candidate={quote:string;date:string;time:string;timeZone:string};
type DeadlineRead={url:string;checkedAt:number;candidates:Candidate[];token:string};
type DeadlineSource={url:string;quote:string;checkedAt:number};
type DeadlineReview={fields:CommitmentFields;source:DeadlineSource;token:string;expires:number};
const blankFields=(candidate:Candidate):CommitmentFields=>({task:'',person:'',personState:'none',date:candidate.date,time:candidate.time,timeZone:candidate.timeZone,followUp:null});
const fieldsReady=(fields:CommitmentFields)=>!!fields.task.trim()&&!!fields.date&&!!fields.time&&!!fields.timeZone&&fields.personState!=='unresolved'&&(fields.personState!=='named'||!!fields.person.trim())&&(fields.followUp===undefined||fields.followUp===null||!!fields.followUp.date&&!!fields.followUp.time&&!!fields.followUp.timeZone);
class DeadlineActionError extends Error{constructor(readonly status:number,message:string){super(message);}}
function safeSourceUrl(value:unknown):string|null{
 if(typeof value!=='string'||value.length>2048)return null;
 try{const url=new URL(value);if(url.protocol!=='https:'||!url.hostname||url.username||url.password||url.port||url.search||url.hash)return null;return url.href;}catch{return null;}
}

export default function StudentPublicDeadline({onSaved}:{onSaved:()=>void}){
 const [url,setUrl]=useState(''),[consent,setConsent]=useState(false),[read,setRead]=useState<DeadlineRead>(),[selected,setSelected]=useState<number>(),[fields,setFields]=useState<CommitmentFields>(),[review,setReview]=useState<DeadlineReview>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const sourceUrl=safeSourceUrl(review?.source.url??read?.url);
 async function post<T>(body:object){
  const response=await fetch(endpoint,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const value=await response.json().catch(()=>({})) as {error?:unknown;message?:unknown};
  if(!response.ok)throw new DeadlineActionError(response.status,typeof value.error==='string'?value.error:typeof value.message==='string'?value.message:'Could not update the public deadline review.');
  return value as T;
 }
 function clear(){setRead(undefined);setSelected(undefined);setFields(undefined);setReview(undefined);setConsent(false);setError('');}
 async function check(){
  if(busy||!consent||!url.trim())return;
  setBusy(true);setError('');setNotice('');clear();
  try{
   const value=await post<DeadlineRead>({operation:'read-public-deadlines',url:url.trim(),consent:true});
   if(!value||typeof value.token!=='string'||typeof value.url!=='string'||!Number.isFinite(value.checkedAt)||!Array.isArray(value.candidates))throw new Error('The public deadline check was incomplete. Try again.');
   setRead(value);
  }catch(reason){setError(reason instanceof Error?reason.message:'Could not read the public deadline page.');}
  finally{setBusy(false);}
 }
 function choose(index:number){
  if(!read||!Number.isInteger(index)||index<0||index>=read.candidates.length)return;
  setSelected(index);setFields(blankFields(read.candidates[index]));setReview(undefined);setError('');
 }
 async function reviewSelected(){
  if(busy||!read||selected===undefined||!fields||!fields.task.trim())return;
  setBusy(true);setError('');setNotice('');
  try{
   const value=await post<DeadlineReview>({operation:'review-public-deadline',token:read.token,selection:selected,fields});
   if(!value||!value.token||!value.fields||!value.source||!Number.isFinite(value.expires))throw new Error('The deadline review was incomplete. Select the source excerpt again.');
   setReview(value);
  }catch(reason){setError(reason instanceof Error?reason.message:'Could not prepare the private deadline review.');}
  finally{setBusy(false);}
 }
 async function confirm(){
  if(busy||!review)return;
  setBusy(true);setError('');setNotice('');
  try{
   const value=await post<{saved:boolean}>({operation:'confirm-public-deadline',token:review.token,approved:true});
   if(value?.saved!==true)throw new Error('The deadline was not confirmed. Check Your day before trying again.');
   clear();setUrl('');setNotice('Private deadline saved in Your day.');onSaved();
  }catch(reason){setError(reason instanceof Error?reason.message:'Could not save the private deadline.');}
  finally{setBusy(false);}
 }
 async function discard(){
  if(busy)return;
  const token=review?.token??read?.token;
  setBusy(true);setError('');setNotice('');
  try{
   if(token)await post({operation:'discard-public-deadline',token});
   clear();setNotice('Public deadline review discarded.');
  }catch(reason){
   if(reason instanceof DeadlineActionError&&reason.status===409){clear();setNotice('That deadline review changed or expired. Check the public page again.');}
   else setError(reason instanceof Error?reason.message:'Could not discard the public deadline review.');
  }
  finally{setBusy(false);}
 }
 return <section aria-label="Public education deadlines" className="grid gap-3">
  <h3 className="font-medium">Review a public education deadline</h3>
  <p>Oron checks an approved public education page for exact deadline excerpts. Choose one excerpt, enter the task yourself, then review and approve before it is saved privately.</p>
  {!read&&!review&&<div className="grid gap-2">
   <label>Public education deadline page URL<input type="url" required maxLength={2048} value={url} disabled={busy} onChange={event=>setUrl(event.target.value)} placeholder="https://discoveruni.gov.uk/..."/></label>
   <label className="flex items-start gap-2"><input type="checkbox" checked={consent} disabled={busy} onChange={event=>setConsent(event.target.checked)}/><span>I want Oron to read this public page now.</span></label>
   <Button type="button" disabled={busy||!consent||!url.trim()} onClick={()=>void check()}>{busy?'Checking public page…':'Check public deadline page'}</Button>
  </div>}
  {read&&!review&&<div className="grid gap-3">
   {sourceUrl&&<section aria-label="Checked public deadline source"><p>Source checked <time dateTime={new Date(read.checkedAt).toISOString()}>{new Date(read.checkedAt).toLocaleString()}</time></p><a href={sourceUrl} target="_blank" rel="noopener noreferrer">Open checked public page</a></section>}
   {read.candidates.length===0?<p>No verifiable deadline excerpts were found on this page.</p>:<fieldset disabled={busy} className="grid gap-2"><legend>Choose one exact deadline excerpt</legend>
    {read.candidates.map((candidate,index)=><label key={index} className="flex items-start gap-2"><input type="radio" name="public-deadline-selection" checked={selected===index} onChange={()=>choose(index)}/><span><bdi>{candidate.quote}</bdi></span></label>)}
   </fieldset>}
   {selected!==undefined&&fields&&<div className="grid gap-2"><StudentCommitmentFields fields={fields} source={read.candidates[selected].quote} disabled={busy} change={setFields}/><Button type="button" disabled={busy||!fieldsReady(fields)} onClick={()=>void reviewSelected()}>{busy?'Preparing review…':'Review private deadline'}</Button></div>}
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void discard()}>Discard source check</Button>
  </div>}
  {review&&<section aria-label="Review private public deadline" className="grid gap-2">
   <h4>Review private deadline</h4>
   {sourceUrl&&<p>Source: <a href={sourceUrl} target="_blank" rel="noopener noreferrer">Open checked public page</a> · checked {new Date(review.source.checkedAt).toLocaleString()}</p>}
   <blockquote aria-label="Exact source excerpt" className="whitespace-pre-line"><bdi>{review.source.quote}</bdi></blockquote>
   <StudentCommitmentFields fields={review.fields} source="" disabled change={()=>{}}/>
   <p>Nothing is saved until you approve this task. The source excerpt is retained as private evidence with the commitment.</p>
   <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void confirm()}>{busy?'Saving private deadline…':'Approve and save private deadline'}</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>void discard()}>Discard deadline review</Button></div>
   <p>Review expires {new Date(review.expires).toLocaleString()}.</p>
  </section>}
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 </section>;
}
