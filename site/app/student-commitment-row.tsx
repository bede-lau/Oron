"use client";

import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {GmailFollowupSource} from './student-gmail-followup';
import type {CommitmentChangeReview,CommitmentItem} from '@/lib/oron/student-commitment-lifecycle';
import StudentCommitmentFields from './student-commitment-fields';
import {request} from './oron-shared';

const endpoint='/api/student-workspace/day';
const post=<T,>(body:object)=>request<T>(endpoint,{method:'POST',body:JSON.stringify(body)});
const actionLabel={edit:'Save corrections',complete:'Mark completed',dismiss:'Dismiss commitment',forget:'Forget commitment'};
export default function StudentCommitmentRow({item,changed}:{item:CommitmentItem;changed:(id:string,notice:string)=>Promise<void>}){
 const [edit,setEdit]=useState(false),[fields,setFields]=useState(item.fields);
 const [review,setReview]=useState<CommitmentChangeReview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const row=useRef<HTMLLIElement>(null);
 const phase=review?'review':edit?'edit':'actions';
 const previousPhase=useRef(phase);
 useEffect(()=>{
  if(previousPhase.current===phase)return;
  previousPhase.current=phase;
  if(document.activeElement!==document.body)return;
  const target=phase==='review'?'h4':phase==='edit'?'input':'button';
  row.current?.querySelector<HTMLElement>(target)?.focus();
 },[phase]);
 async function run(work:()=>Promise<void>){
  if(busy)return;
  setBusy(true);setError('');
  try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not update this commitment.');}finally{setBusy(false);}
 }
 async function preview(action:CommitmentChangeReview['action']){
  await run(async()=>setReview(await post<CommitmentChangeReview>({operation:'review-commitment-change',id:item.id,version:item.version,action,...(action==='edit'?{fields}:{})})));
 }
 async function confirm(){
  if(!review)return;
  await run(async()=>{
   await post({operation:'confirm-commitment-change',id:review.id,version:review.version,review:review.review,token:review.token});
   await changed(item.id,{edit:'Commitment updated.',complete:'Commitment marked completed.',dismiss:'Commitment dismissed.',forget:'Commitment forgotten.'}[review.action]);
  });
 }
 const displayed=review?.fields??item.fields;
 return <li ref={row} id={'student-commitment-'+item.id+':'+item.version} tabIndex={-1} className="scroll-mt-6 space-y-2 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4">
  <p>{displayed.task} · {displayed.person||'No person'} · {item.status}</p>
  <p>Deadline: {displayed.date} at {displayed.time} {displayed.timeZone}{item.overdue?' · Overdue':''}</p>
  <p>{displayed.followUp===undefined?'Reminder at the deadline':displayed.followUp===null?'No follow-up reminder':'Follow-up reminder: '+displayed.followUp.date+' at '+displayed.followUp.time+' '+displayed.followUp.timeZone}</p>
  {item.noticeSource&&<details>
   <summary>Original notice</summary>
   <p className="break-words">{item.noticeSource.name}{item.noticeSource.sheet&&' · '+item.noticeSource.sheet+' · Row '+item.noticeSource.row}</p>
   <p className="break-all text-sm">File fingerprint (SHA-256) · {item.noticeSource.fingerprint}</p>
  </details>}
  {item.source&&<details>
   <summary>Published deadline evidence</summary>
   <blockquote className="break-words">{item.source.quote}</blockquote>
   <p>Checked {new Date(item.source.checkedAt).toLocaleString()}</p>
   <a href={item.source.url} target="_blank" rel="noopener noreferrer">Open original page</a>
  </details>}
  {item.gmailSource&&<GmailFollowupSource key={item.version} id={item.id} itemVersion={item.version}/>}
  {review?<section aria-label="Review commitment change">
   <h4 tabIndex={-1}>{actionLabel[review.action]}</h4>
   {review.action==='forget'&&<p>This removes the saved task, person and deadline from your workspace and day briefs.</p>}
   {review.action==='dismiss'&&<p>This closes the task without recording completion.</p>}
   <Button type="button" disabled={busy} onClick={()=>void confirm()}>Confirm {actionLabel[review.action].toLowerCase()}</Button>{' '}
   <Button type="button" variant="outline" disabled={busy} onClick={()=>setReview(null)}>Back</Button>
  </section>:edit?<form onSubmit={e=>{e.preventDefault();void preview('edit');}}>
   <StudentCommitmentFields fields={fields} source="" disabled={busy} change={setFields}/>
   <Button type="submit" disabled={busy}>Review corrections</Button>{' '}
   <Button type="button" variant="outline" disabled={busy} onClick={()=>{setFields(item.fields);setEdit(false);}}>Cancel edit</Button>
  </form>:<div className="flex flex-wrap gap-2">
   {item.status==='Unfinished'&&<>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>setEdit(true)}>Edit commitment</Button>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void preview('complete')}>Mark completed</Button>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void preview('dismiss')}>Dismiss commitment</Button>
   </>}
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void preview('forget')}>Forget commitment</Button>
  </div>}
  {error&&<p role="alert">{error}</p>}
 </li>;
}
