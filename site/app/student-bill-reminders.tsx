"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import type {LedgerEntry,SpendingLedger} from '@/lib/oron/spending-ledger';
import type {BillReview,BillView} from '@/lib/oron/student-bill-reminders';
import {request} from './oron-shared';

const path='/api/student-workspace/spending-ledger/bills';
const post=<T,>(body:object)=>request<T>(path,{method:'POST',body:JSON.stringify(body)});
const list=(signal?:AbortSignal)=>request<{reminders:BillView[];checkedAt:number}>(path,{signal});
function sourceText(e:LedgerEntry,ledger:SpendingLedger){
 const digits=ledger.currencies[e.currency];
 return [e.date,(e.amountMinor/10**digits).toFixed(digits)+' '+e.currency,e.basis+' expense',e.category].filter(Boolean).join(' · ');
}
export default function StudentBillReminders({ledger,telegram}:{ledger:SpendingLedger;telegram:boolean}){
 const [bills,setBills]=useState<BillView[]>([]),[selected,setSelected]=useState(''),[due,setDue]=useState(''),[remind,setRemind]=useState('');
 const [zone,setZone]=useState('Europe/London'),[notify,setNotify]=useState(false),[pendingReview,setReview]=useState<BillReview|null>(null);
 const review=pendingReview&&ledger.entries.some(e=>e.id===pendingReview.source.id&&e.version===pendingReview.source.version)?pendingReview:null;
 const reviewHeading=useRef<HTMLHeadingElement>(null),picker=useRef<HTMLSelectElement>(null);
 useEffect(()=>{if(review)reviewHeading.current?.focus();},[review]);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [asOf,setAsOf]=useState(0),requests=useRef(0),restoreFocus=useRef(false);
 const refresh=useCallback(async(signal?:AbortSignal)=>{
  const version=++requests.current;
  const result=await list(signal);
  if(!signal?.aborted&&version===requests.current){setBills(result.reminders);setAsOf(result.checkedAt);setError('');}
 },[]);
 useEffect(()=>{
  const controller=new AbortController();
  const reload=()=>void refresh(controller.signal).catch(()=>{if(!controller.signal.aborted)setError('Could not refresh your bill reminders.');});
  reload();const visible=()=>{if(document.visibilityState==='visible')reload();};document.addEventListener('visibilitychange',visible);
  return ()=>{controller.abort();document.removeEventListener('visibilitychange',visible);};
 },[ledger,refresh]);
 useEffect(()=>{
  const boundary=Math.min(...bills.flatMap(b=>b.times?[b.times.remindAt,b.times.dueAt]:[]).filter(at=>at>asOf));
  if(!Number.isFinite(boundary))return;
  const controller=new AbortController();
  const timer=window.setTimeout(()=>void refresh(controller.signal).catch(()=>{if(!controller.signal.aborted)setError('Could not refresh your bill reminders.');}),Math.min(2147483647,boundary-asOf));
  return ()=>{window.clearTimeout(timer);controller.abort();};
 },[asOf,bills,refresh]);
 useEffect(()=>{if(restoreFocus.current&&!busy&&!review){restoreFocus.current=false;picker.current?.focus();}},[busy,review]);
 const expense=ledger.entries.find(e=>e.id===selected&&e.kind==='expense');
 const saved=bills.find(b=>b.entryId===selected);
 function choose(id:string){
  setSelected(id);setReview(null);setNotice('');setError('');
  const current=bills.find(b=>b.entryId===id),times=current?.times;
  setDue(times?times.dueDate+'T'+times.dueTime:'');setRemind(times?times.remindDate+'T'+times.remindTime:'');
  setZone(times?.timeZone??Intl.DateTimeFormat().resolvedOptions().timeZone);setNotify(Boolean(current?.telegram)&&telegram);
 }
 async function run(fn:()=>Promise<void>){
  if(busy)return;setBusy(true);setError('');setNotice('');
  try{await fn();}catch(e){setError(e instanceof Error?e.message:'Could not update the bill reminder.');}finally{setBusy(false);}
 }
 async function prepare(action:'save'|'stop'){
  if(!expense)return;
  const [dueDate,dueTime]=due.split('T'),[remindDate,remindTime]=remind.split('T');
  await run(async()=>setReview(await post<BillReview>({operation:'review',entryId:expense.id,entryVersion:expense.version,expectedVersion:saved?.version??null,action,dueDate,dueTime,remindDate,remindTime,timeZone:zone,telegram:notify})));
 }
 async function confirm(){
  if(!review)return;
  await run(async()=>{
   await post({operation:'confirm',confirmed:true,token:review.token});
   await refresh();restoreFocus.current=true;setReview(null);setNotice(review.action==='stop'?'Reminder stopped.':'Bill reminder saved.');
  });
 }
 return <section aria-label="Bill reminders">
  <h4>Bill reminders</h4>
  <p>Choose an expense you entered and set a one-time reminder.</p>
  <label>Expense for this reminder <select ref={picker} disabled={busy} value={selected} onChange={e=>choose(e.target.value)}><option value="">Choose an expense</option>
   {ledger.entries.filter(e=>e.kind==='expense').map(e=><option key={e.id} value={e.id}>{sourceText(e,ledger)}</option>)}</select></label>
  {expense&&!review&&<form onSubmit={e=>{e.preventDefault();void prepare('save');}}>
   <label>Bill due <input type="datetime-local" required value={due} onChange={e=>setDue(e.target.value)}/></label>
   <label>Remind me at <input type="datetime-local" required value={remind} onChange={e=>setRemind(e.target.value)}/></label>
   <label>Bill time zone <input required value={zone} onChange={e=>setZone(e.target.value)}/></label>
   {telegram&&<label><input type="checkbox" checked={notify} onChange={e=>setNotify(e.target.checked)}/> Send a generic reminder to my linked private Telegram</label>}
   <button type="submit" disabled={busy}>Review bill reminder</button>{saved?.status==='active'&&<button type="button" disabled={busy} onClick={()=>void prepare('stop')}>Review stopping reminder</button>}
  </form>}
  {review&&<section aria-label="Review bill reminder"><h5 ref={reviewHeading} tabIndex={-1}>{review.action==='stop'?'Stop this reminder':'Review bill reminder'}</h5>
   <p>Your manual entry · {sourceText(review.source,ledger)}</p>
   {review.times&&<p>Bill due {review.times.dueDate} at {review.times.dueTime} · Reminder {review.times.remindDate} at {review.times.remindTime} · {review.times.timeZone}</p>}
   {review.action==='save'&&<p>{review.message?'Private Telegram ending in '+review.chatSuffix+' · “'+review.message+'”':'Workspace only'}</p>}
   <button type="button" disabled={busy} onClick={()=>void confirm()}>{review.action==='stop'?'Confirm stop':'Confirm bill reminder'}</button>
   <button type="button" disabled={busy} onClick={()=>{setReview(null);picker.current?.focus();}}>Back</button>
  </section>}
  {bills.length>0&&<button type="button" disabled={busy} onClick={()=>void run(()=>refresh())}>Refresh reminder status</button>}
  {bills.length>0&&<ul aria-label="Saved bill reminders">{bills.map(b=>{
   const entry=ledger.entries.find(e=>e.id===b.entryId);
   return <li key={b.entryId}>{b.status==='active'&&entry&&b.times?<><strong>{b.timing}</strong> · {sourceText(entry,ledger)} · Bill due {b.times.dueDate} at {b.times.dueTime} · Reminder {b.times.remindDate} at {b.times.remindTime} {b.times.timeZone} · {b.receipt?'Telegram '+b.receipt.status:b.telegram?'Telegram scheduled':'Workspace only'}</>:b.reason??'Reminder unavailable'}{b.previousReceipt&&<> · Previous Telegram delivery: {b.previousReceipt.status}{b.previousReceipt.messageId?' (message '+b.previousReceipt.messageId+')':''}</>}</li>;
  })}</ul>}
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 </section>;
}
