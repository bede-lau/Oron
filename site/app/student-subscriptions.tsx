"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import type {LedgerEntry} from '@/lib/oron/spending-ledger';

const endpoint='/api/student-workspace/spending-ledger/subscriptions';
const currencies=['GBP','EUR','USD','JPY','KWD'] as const;
type Currency=typeof currencies[number];
type Cadence='monthly'|'yearly';
type Subscription={id:string;version:string;status:'active'|'stopped';name:string;amountMinor:number;currency:Currency;billingDate:string;cadence:Cadence};
type Occurrence={id:string;date:string;name:string;currency:Currency;amountMinor:number};
type RecordableOccurrence=Occurrence&{version:string;ledgerEntry:LedgerEntry|null;recordingBlocked:boolean};
type View={month:string;asOf:string;items:Subscription[];occurrences:Occurrence[];recordableOccurrences?:RecordableOccurrence[];totals:{currency:Currency;amountMinor:number}[];remindersEnabled?:boolean};
type Fields={name:string;amount:string;currency:Currency;billingDate:string;cadence:Cadence};
type Review={action:'add'|'edit'|'stop';item:Subscription;token:string};
type RenewalSource={name:string;amountMinor:number;currency:Currency;occurrenceDate:string};
type RenewalSchedule={title:string;date:string;time:string;timeZone:'Europe/London'};
type SavedRenewal={id:string;title:string;date:string;time:string;timeZone:'Europe/London';status:string};
type RenewalReview={phase:'review';token:string;source:RenewalSource;reminder:RenewalSchedule};
type RenewalResponse={phase:'saved';reminder:SavedRenewal};
type RenewalDraft={occurrence:Occurrence;version:string;date:string;time:string;review?:RenewalReview;uncertain?:boolean};
type ExpenseSource={name:string;amountMinor:number;currency:Currency;occurrenceDate:string};
type ExpenseReview={phase:'review';token:string;entryId:string;source:ExpenseSource;entry:{date:string;amountMinor:number;currency:Currency;category:string}};
type ExpenseDraft={occurrence:RecordableOccurrence;date:string;amount:string;category:string;review?:ExpenseReview;receipt?:LedgerEntry;uncertain?:boolean};
class SubscriptionError extends Error{constructor(readonly status:number,message:string){super(message);}}
async function api<T>(month:string,body?:object,signal?:AbortSignal):Promise<T>{
 const response=await fetch(endpoint+(body?'':'?month='+encodeURIComponent(month)),{method:body?'POST':'GET',cache:'no-store',headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal});
 const data=await response.json().catch(()=>null) as ({error?:string}|null);
 if(!response.ok)throw new SubscriptionError(response.status,data?.error??'Could not update subscriptions.');
 if(!data)throw new Error('The subscription response was incomplete.');
 return data as T;
}
function amount(minor:number,currency:Currency){
 const digits=digitsFor(currency);
 return (minor/10**digits).toFixed(digits)+' '+currency;
}
function digitsFor(currency:Currency){return currency==='JPY'?0:currency==='KWD'?3:2;}
function fieldsFrom(item:Subscription):Fields{
 const digits=item.currency==='JPY'?0:item.currency==='KWD'?3:2;
 return {name:item.name,amount:(item.amountMinor/10**digits).toFixed(digits),currency:item.currency,billingDate:item.billingDate,cadence:item.cadence};
}
const blank=():Fields=>({name:'',amount:'',currency:'GBP',billingDate:'',cadence:'monthly'});
const monthName=(month:string)=>new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(month+'-01T00:00:00Z'));

export default function StudentSubscriptions({month,onEntrySaved}:{month:string;onEntrySaved?:(entry:LedgerEntry)=>void}){
 const [view,setView]=useState<View|null>(null),[fields,setFields]=useState<Fields>(blank),[editing,setEditing]=useState<Subscription|null>(null);
 const [review,setReview]=useState<Review|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[uncertain,setUncertain]=useState(false);
 const [renewal,setRenewal]=useState<RenewalDraft|null>(null),[savedRenewal,setSavedRenewal]=useState<SavedRenewal|null>(null),[renewalBusy,setRenewalBusy]=useState(false),[renewalError,setRenewalError]=useState('');
 const [expense,setExpense]=useState<ExpenseDraft|null>(null),[expenseBusy,setExpenseBusy]=useState(false),[expenseError,setExpenseError]=useState('');
 const sequence=useRef(0),retryUsed=useRef(false),active=month!=='';
 const renewalLock=useRef(false);
 const expenseLock=useRef(false);
 const mounted=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
 const refresh=useCallback(async(signal?:AbortSignal)=>{
  if(!active)return;
  const current=++sequence.current;setBusy(true);setError('');
  try{const next=await api<View>(month,undefined,signal);if(!signal?.aborted&&sequence.current===current&&next.month===month)setView(next);}
  catch(failure){if(!signal?.aborted&&sequence.current===current)setError(failure instanceof Error?failure.message:'Could not load subscriptions.');}
  finally{if(!signal?.aborted&&sequence.current===current)setBusy(false);}
 },[active,month]);
 useEffect(()=>{
  if(!active)return;
  const controller=new AbortController();
  queueMicrotask(()=>{if(!controller.signal.aborted)void refresh(controller.signal);});
  return ()=>controller.abort();
 },[active,refresh]);
 const reset=()=>{setReview(null);setEditing(null);setFields(blank());setUncertain(false);retryUsed.current=false;};
 async function prepare(action:'add'|'edit'|'stop',target?:Subscription){
  if(busy||!view)return;
  setBusy(true);setError('');setNotice('');setUncertain(false);retryUsed.current=false;
  const id=target?.id??crypto.randomUUID();
  try{
   const draft=await api<Review>(month,{operation:'review',action,id,expectedVersion:target?.version??null,...(action==='stop'?{}:{fields})});
   setEditing(target??null);setReview(draft);
  }catch(failure){
   if(failure instanceof SubscriptionError&&failure.status===409){setReview(null);setEditing(null);setFields(blank());await refresh();setNotice('That subscription changed. Current details are refreshed, so review the change again.');}
   else setError(failure instanceof Error?failure.message:'Could not prepare this subscription review.');
  }finally{setBusy(false);}
 }
 async function confirm(){
  if(busy||!review||retryUsed.current)return;
  const pending=review;setBusy(true);setError('');setNotice('');
  const submit=()=>api<{saved:true}>(month,{operation:'confirm',confirmed:true,token:pending.token});
  try{
   try{await submit();}
   catch(failure){
    if(failure instanceof SubscriptionError&&failure.status<500)throw failure;
    retryUsed.current=true;
    await submit();
   }
   setReview(null);setEditing(null);setFields(blank());setUncertain(false);setNotice(pending.action==='stop'?'Subscription stopped in Oron.':'Subscription saved.');
   try{const next=await api<View>(month);if(next.month===month)setView(next);}
   catch{setError('Saved in Oron, but the forecast could not refresh. Use Refresh subscriptions to check the current view.');}
  }catch(failure){
   if(failure instanceof SubscriptionError&&failure.status===409){setReview(null);setEditing(null);setFields(blank());setUncertain(false);await refresh();setNotice('That subscription changed before it could be saved. Current details are refreshed. Review it again.');}
   else if(retryUsed.current){setUncertain(true);setError('The confirmation response is still unclear. Check the saved subscriptions before continuing.');}
   else setError(failure instanceof Error?failure.message:'Could not save this subscription.');
  }finally{setBusy(false);}
 }
 async function checkSaved(){
  if(!review||busy)return;
  setBusy(true);setError('');
  try{
   const next=await api<View>(month);setView(next);
   const saved=next.items.find(item=>item.id===review.item.id);
   const matches=review.action==='stop'?saved?.status==='stopped':!!saved&&saved.status==='active'&&saved.name===review.item.name&&saved.amountMinor===review.item.amountMinor&&saved.currency===review.item.currency&&saved.billingDate===review.item.billingDate&&saved.cadence===review.item.cadence;
   if(matches){setReview(null);setEditing(null);setFields(blank());setUncertain(false);setNotice(review.action==='stop'?'Subscription stopped in Oron.':'Subscription saved.');}
   else setError('The saved list does not show this change yet. Use Back to review the current details before continuing.');
  }catch(failure){setError(failure instanceof Error?failure.message:'Could not check saved subscriptions.');}
  finally{setBusy(false);}
 }
 function startRenewal(occurrence:Occurrence){
  if(busy||renewalBusy||expenseBusy||review||expense)return;
  const item=view?.items.find(candidate=>candidate.id===occurrence.id&&candidate.status==='active');
  if(!item)return;
  setSavedRenewal(null);setRenewalError('');setRenewal({occurrence,version:item.version,date:occurrence.date,time:''});
 }
 function startExpense(occurrence:RecordableOccurrence){
  if(busy||renewalBusy||expenseBusy||review||renewal||expense)return;
  setExpenseError('');setExpense({occurrence,date:occurrence.date,amount:(occurrence.amountMinor/10**digitsFor(occurrence.currency)).toFixed(digitsFor(occurrence.currency)),category:occurrence.name});
 }
 function showExpenseReceipt(draft:ExpenseDraft,entry:LedgerEntry){
  setExpense({...draft,receipt:entry,review:undefined,uncertain:false});
  setView(current=>current?{...current,recordableOccurrences:current.recordableOccurrences?.map(occurrence=>occurrence.id===draft.occurrence.id&&occurrence.date===draft.occurrence.date?{...occurrence,ledgerEntry:entry,recordingBlocked:false}:occurrence)}:current);
  onEntrySaved?.(entry);
 }
 async function readExpenseReceipt(entryId:string){
  const response=await fetch('/api/student-workspace/spending-ledger',{cache:'no-store'});
  const data=await response.json().catch(()=>null) as {entries?:LedgerEntry[]}|null;
  if(!response.ok||!data||!Array.isArray(data.entries))throw new Error('Could not check the ledger receipt.');
  return data.entries.find(entry=>entry.id===entryId);
 }
 async function prepareExpense(){
  if(!expense||expenseBusy||expenseLock.current)return;
  const requestSequence=sequence.current,draft=expense;expenseLock.current=true;setExpenseBusy(true);setExpenseError('');setError('');
  try{
   const result=await api<ExpenseReview>(month,{operation:'reviewExpense',id:draft.occurrence.id,version:draft.occurrence.version,occurrenceDate:draft.occurrence.date,date:draft.date,amount:draft.amount,category:draft.category});
   if(!mounted.current||sequence.current!==requestSequence)return;
   const existing=await readExpenseReceipt(result.entryId);
   if(!mounted.current||sequence.current!==requestSequence)return;
   if(existing)showExpenseReceipt(draft,existing);
   else setExpense({...draft,review:result,uncertain:false});
  }catch(failure){if(mounted.current&&sequence.current===requestSequence)setExpenseError(failure instanceof Error?failure.message:'Could not review this recorded expense.');}
  finally{expenseLock.current=false;if(mounted.current&&sequence.current===requestSequence)setExpenseBusy(false);}
 }
 async function checkExpenseStatus(){
  const draft=expense,review=draft?.review;
  if(!draft||!review||expenseBusy||expenseLock.current)return;
  const requestSequence=sequence.current;expenseLock.current=true;setExpenseBusy(true);setExpenseError('');
  try{
   const saved=await readExpenseReceipt(review.entryId);
   if(!mounted.current||sequence.current!==requestSequence)return;
   if(saved)showExpenseReceipt(draft,saved);
   else setExpenseError('The ledger does not show this expense yet. Review it again before saving.');
  }catch(failure){if(mounted.current&&sequence.current===requestSequence)setExpenseError(failure instanceof Error?failure.message:'Could not check the ledger receipt.');}
  finally{expenseLock.current=false;if(mounted.current&&sequence.current===requestSequence)setExpenseBusy(false);}
 }
 async function confirmExpense(){
  const draft=expense,review=draft?.review;
  if(!draft||!review||draft.uncertain||expenseBusy||expenseLock.current)return;
  const requestSequence=sequence.current;expenseLock.current=true;setExpenseBusy(true);setExpenseError('');
  try{
   const response=await api<{phase:'saved';entry:LedgerEntry}>(month,{operation:'confirmExpense',token:review.token});
   if(!mounted.current||sequence.current!==requestSequence)return;
   if(response.phase==='saved'&&response.entry?.id===review.entryId)showExpenseReceipt(draft,response.entry);
   else throw new Error('The save response could not be confirmed.');
  }catch{
   if(!mounted.current||sequence.current!==requestSequence)return;
   try{
    const saved=await readExpenseReceipt(review.entryId);
    if(!mounted.current||sequence.current!==requestSequence)return;
    if(saved){showExpenseReceipt(draft,saved);return;}
   }catch{}
   setExpense(current=>current?{...current,uncertain:true}:current);
   setExpenseError('The save response is unclear. Check the ledger status before continuing.');
  }finally{expenseLock.current=false;if(mounted.current&&sequence.current===requestSequence)setExpenseBusy(false);}
 }
 async function prepareRenewal(){
  if(!renewal||renewalBusy||renewalLock.current)return;
  const requestedMonth=month,requestSequence=sequence.current;
  renewalLock.current=true;setRenewalBusy(true);setRenewalError('');setError('');
  try{
   const result=await api<RenewalReview>(requestedMonth,{operation:'review-reminder',id:renewal.occurrence.id,version:renewal.version,occurrenceDate:renewal.occurrence.date,date:renewal.date,time:renewal.time});
   if(!mounted.current||sequence.current!==requestSequence)return;
   setRenewal({...renewal,review:result,uncertain:false});
  }catch(failure){
   if(!mounted.current||sequence.current!==requestSequence)return;
   if(failure instanceof SubscriptionError&&failure.status===409){setRenewal(null);await refresh();setNotice('That forecast changed. Current details are refreshed, so choose the occurrence again.');}
   else setRenewalError(failure instanceof Error?failure.message:'Could not prepare this private reminder. Check the date and time, then review it again.');
  }finally{renewalLock.current=false;if(mounted.current&&sequence.current===requestSequence)setRenewalBusy(false);}
 }
 async function confirmRenewal(){
  if(!renewal?.review||renewalBusy||renewalLock.current)return;
  const requestedMonth=month,requestSequence=sequence.current;
  renewalLock.current=true;setRenewalBusy(true);setRenewalError('');
  try{
   const result=await api<RenewalResponse>(requestedMonth,{operation:'confirm-reminder',token:renewal.review.token});
   if(!mounted.current||sequence.current!==requestSequence)return;
   if(result.phase!=='saved')throw new Error('The saved reminder response was incomplete. Retry the same confirmation to check its schedule.');
   setSavedRenewal(result.reminder);setRenewal(null);
   window.dispatchEvent(new Event('oron-student-goal-changed'));
  }catch(failure){
   if(!mounted.current||sequence.current!==requestSequence)return;
   if(failure instanceof SubscriptionError&&failure.status===409){setRenewal(null);await refresh();setNotice('The forecast changed before this reminder was saved. Current details are refreshed. Review a reminder again.');}
   else if(failure instanceof SubscriptionError&&failure.status<500)setRenewalError(failure.message);
   else{
    setRenewalError('The confirmation response is unclear. Retry the same confirmation to check the saved schedule.');
    setRenewal(current=>current?{...current,uncertain:true}:current);
   }
  }finally{renewalLock.current=false;if(mounted.current&&sequence.current===requestSequence)setRenewalBusy(false);}
 }
 const startEdit=(item:Subscription)=>{setEditing(item);setFields(fieldsFrom(item));setReview(null);setError('');setNotice('');setUncertain(false);retryUsed.current=false;};
 return <section aria-label="Student subscriptions">
  <h4>Recurring subscriptions</h4>
  <p>Manual forecasts for expected subscription bills. They stay separate from the income and expenses you entered in your ledger.</p>
  {!active?<p>Choose a ledger month to see its subscription forecast.</p>:<>
   <h5>Forecast for {monthName(month)}</h5>
   <p>Monthly charges keep their original billing day, clamped to the last day of shorter months. Yearly charges keep their original month and day, including leap year adjustments. Past due dates are not projected again.</p>
   {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
   <div><button type="button" disabled={busy||renewalBusy||expenseBusy} onClick={()=>{setRenewal(null);setRenewalError('');void refresh();}}>Refresh subscriptions</button></div>
   {view&&<>
    <section aria-label="Subscription forecast by currency"><h6>Expected bills by currency</h6>
     {view.totals.length===0?<p>No subscription bills are forecast for this month.</p>:<ul>{view.totals.map(total=><li key={total.currency}><strong>{total.currency}</strong> · {amount(total.amountMinor,total.currency)}</li>)}</ul>}
     {view.occurrences.length>0&&<ul aria-label="Expected subscription bills">{view.occurrences.map((item,index)=>{
      const subscription=view.items.find(candidate=>candidate.id===item.id&&candidate.status==='active');
      return <li key={item.id+'-'+item.date+'-'+index}>
       <time dateTime={item.date}>{item.date}</time> · {item.name} · {amount(item.amountMinor,item.currency)}
       {view.remindersEnabled===true&&subscription&&<button type="button" disabled={busy||renewalBusy||expenseBusy||!!review||!!renewal||!!expense} onClick={()=>startRenewal(item)}>Set private renewal reminder for {item.name} on {item.date}</button>}
      </li>;
     })}</ul>}
    </section>
    {!!view.recordableOccurrences?.length&&<section aria-label="Due and past subscriptions">
     <h6>Due and past subscriptions</h6><p>These forecast dates have arrived. Report a charge to add it to your manual ledger.</p>
     <ul>{view.recordableOccurrences.map(item=><li key={item.id+'-'+item.date}>
      <time dateTime={item.date}>{item.date}</time> · {item.name} · Forecast {amount(item.amountMinor,item.currency)}
      {item.ledgerEntry?<><p><strong>{item.ledgerEntry.kind==='expense'&&item.ledgerEntry.basis==='recorded'?'Student-reported expense':'Linked ledger entry'}</strong> · {item.ledgerEntry.date} · {amount(item.ledgerEntry.amountMinor,item.ledgerEntry.currency)} · {item.ledgerEntry.basis} {item.ledgerEntry.kind}{item.ledgerEntry.category&&' · '+item.ledgerEntry.category}</p>
       <p>{item.ledgerEntry.kind==='expense'&&item.ledgerEntry.basis==='recorded'?'From your manual ledger.':'This linked ledger entry has since been corrected. These are its current details.'}</p></>:item.recordingBlocked?<p>This occurrence was recently removed. Refresh subscriptions to check when it is available again.</p>:<button type="button" disabled={busy||renewalBusy||expenseBusy||!!review||!!renewal||!!expense} onClick={()=>startExpense(item)}>Record paid expense for {item.name} on {item.date}</button>}
     </li>)}</ul>
    </section>}
    {expense?.receipt?<section aria-label="Recorded subscription expense">
     <h6>{expense.receipt.basis==='recorded'&&expense.receipt.kind==='expense'?'Student-confirmed recorded expense':'Linked subscription ledger entry'}</h6>
     <p>Forecast · {expense.occurrence.name} · {amount(expense.occurrence.amountMinor,expense.occurrence.currency)} · {expense.occurrence.date}</p>
     <p>Ledger entry · {expense.receipt.date} · {amount(expense.receipt.amountMinor,expense.receipt.currency)} · {expense.receipt.basis} {expense.receipt.kind} · {expense.receipt.category}</p>
     <p>{expense.receipt.basis==='recorded'&&expense.receipt.kind==='expense'?'This is your report of the charge, not a bank-verified payment.':'This linked ledger entry has since been corrected. These are its current details.'}</p>
     <button type="button" disabled={expenseBusy} onClick={()=>setExpense(null)}>Done</button>
    </section>:expense?.review?<section aria-label="Review subscription expense">
     <h6>Review recorded expense</h6>
     <p>Forecast occurrence · {expense.review.source.name} · {amount(expense.review.source.amountMinor,expense.review.source.currency)} · {expense.review.source.occurrenceDate}</p>
     <p>Ledger entry · {expense.review.entry.date} · {amount(expense.review.entry.amountMinor,expense.review.entry.currency)} · recorded expense · {expense.review.entry.category}</p>
     <p>This saves the amount you report in your private ledger.</p>
     {expenseError&&<p role="alert">{expenseError}</p>}
     <button type="button" disabled={expenseBusy||expense.uncertain} onClick={()=>void confirmExpense()}>Confirm recorded expense</button>
     {expense.uncertain&&<button type="button" disabled={expenseBusy} onClick={()=>void checkExpenseStatus()}>Check ledger status</button>}
     <button type="button" disabled={expenseBusy} onClick={()=>{setExpense({...expense,review:undefined,uncertain:false});setExpenseError('');}}>Edit recorded details</button>
     <button type="button" disabled={expenseBusy} onClick={()=>{setExpense(null);setExpenseError('');}}>Cancel</button>
    </section>:expense?<form aria-label="Record subscription expense" onSubmit={event=>{event.preventDefault();void prepareExpense();}}>
     <h6>Record a subscription expense</h6>
     <p>Forecast occurrence · {expense.occurrence.name} · {amount(expense.occurrence.amountMinor,expense.occurrence.currency)} · {expense.occurrence.date}</p>
     <label>Recorded date <input required type="date" max={view.asOf} value={expense.date} disabled={expenseBusy} onChange={event=>setExpense({...expense,date:event.target.value,review:undefined,uncertain:false})}/></label>
     <label>Recorded amount ({expense.occurrence.currency}) <input required inputMode="decimal" value={expense.amount} disabled={expenseBusy} onChange={event=>setExpense({...expense,amount:event.target.value,review:undefined,uncertain:false})}/></label>
     <label>Category <input maxLength={60} value={expense.category} disabled={expenseBusy} onChange={event=>setExpense({...expense,category:event.target.value,review:undefined,uncertain:false})}/></label>
     <p>The ledger entry stays in {expense.occurrence.currency}. Adjust date or amount to match your reported charge.</p>
     {expenseError&&<p role="alert">{expenseError}</p>}
     <button type="submit" disabled={expenseBusy}>Review recorded expense</button>
     <button type="button" disabled={expenseBusy} onClick={()=>{setExpense(null);setExpenseError('');}}>Cancel</button>
    </form>:null}
    {savedRenewal&&<section aria-label="Saved private renewal reminder">
     <h6>Private renewal reminder saved</h6>
     <p><strong>{savedRenewal.title}</strong></p>
     <p><time dateTime={savedRenewal.date}>{savedRenewal.date}</time> at {savedRenewal.time} · {savedRenewal.timeZone} · Status: {savedRenewal.status}</p>
    </section>}
    {renewal?.review?<section aria-label="Review private renewal reminder">
     <h6>Review private renewal reminder</h6>
     <p>Expected listed bill · {renewal.review.source.name} · {amount(renewal.review.source.amountMinor,renewal.review.source.currency)} · {renewal.review.source.occurrenceDate}</p>
     <p>Reminder · {renewal.review.reminder.title} · <time dateTime={renewal.review.reminder.date}>{renewal.review.reminder.date}</time> at {renewal.review.reminder.time} · {renewal.review.reminder.timeZone}</p>
     <p>This saves a private reminder under Study goals. Changing the forecast later won’t change this reminder.</p>
     {renewalError&&<p role="alert">{renewalError}</p>}
     <button type="button" disabled={renewalBusy} onClick={()=>void confirmRenewal()}>{renewal.uncertain?'Retry same confirmation':'Save private reminder'}</button>
     <button type="button" disabled={renewalBusy} onClick={()=>{setRenewal(null);setRenewalError('');}}>Back</button>
    </section>:renewal?<form aria-label="Private renewal reminder details" onSubmit={event=>{event.preventDefault();void prepareRenewal();}}>
     <h6>Choose a private renewal reminder</h6>
     <p>Expected bill · {renewal.occurrence.name} · {amount(renewal.occurrence.amountMinor,renewal.occurrence.currency)} · {renewal.occurrence.date}</p>
     <label>Reminder date <input required type="date" max={renewal.occurrence.date} value={renewal.date} disabled={renewalBusy} onChange={event=>setRenewal({...renewal,date:event.target.value})}/></label>
     <label>Reminder time (London) <input required type="time" value={renewal.time} disabled={renewalBusy} onChange={event=>setRenewal({...renewal,time:event.target.value})}/></label>
     <p>Time zone: Europe/London. This reminder stays in your student workspace.</p>
     {renewalError&&<p role="alert">{renewalError}</p>}
     <button type="submit" disabled={renewalBusy||!renewal.time}>Review private reminder</button>
     <button type="button" disabled={renewalBusy} onClick={()=>{setRenewal(null);setRenewalError('');}}>Cancel</button>
    </form>:review?<section aria-label="Review subscription change">
     <h6>{review.action==='add'?'Review new subscription':review.action==='edit'?'Review subscription change':'Review stopping subscription'}</h6>
     <p>{review.action==='stop'?review.item.name+' · '+amount(review.item.amountMinor,review.item.currency)+' · '+review.item.cadence+' · first bill '+review.item.billingDate:review.item.name+' · '+amount(review.item.amountMinor,review.item.currency)+' · '+review.item.cadence+' · billing day '+review.item.billingDate}</p>
     {review.action==='stop'&&<p>Stopping this subscription changes only Oron&apos;s future forecasts. It does not cancel the subscription with the merchant, and past ledger entries stay as they are.</p>}
     <button type="button" disabled={busy||uncertain} onClick={()=>void confirm()}>{review.action==='stop'?'Confirm stop in Oron':'Save reviewed subscription'}</button>
     {uncertain&&<button type="button" disabled={busy} onClick={()=>void checkSaved()}>Check saved subscriptions</button>}
     <button type="button" disabled={busy} onClick={()=>{reset();setError('');}}>Back</button>
    </section>:<form aria-label="Subscription details" onSubmit={event=>{event.preventDefault();void prepare(editing?'edit':'add',editing??undefined);}}>
     <h6>{editing?'Edit subscription':'Add a subscription'}</h6>
     <label>Subscription name <input required maxLength={60} value={fields.name} onChange={event=>setFields({...fields,name:event.target.value})}/></label>
     <label>Amount per bill <input required inputMode="decimal" value={fields.amount} onChange={event=>setFields({...fields,amount:event.target.value})}/></label>
     <label>Billing currency <select value={fields.currency} onChange={event=>setFields({...fields,currency:event.target.value as Currency})}>{currencies.map(currency=><option key={currency}>{currency}</option>)}</select></label>
     <label>First billing date <input required type="date" value={fields.billingDate} onChange={event=>setFields({...fields,billingDate:event.target.value})}/></label>
     <label>Billing frequency <select value={fields.cadence} onChange={event=>setFields({...fields,cadence:event.target.value as Cadence})}><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></label>
     <button type="submit" disabled={busy}>{editing?'Review subscription change':'Review subscription'}</button>
     {editing&&<button type="button" disabled={busy} onClick={()=>{reset();setError('');}}>Cancel edit</button>}
    </form>}
    <section aria-label="Saved subscriptions"><h6>Saved subscriptions</h6>{view.items.length===0?<p>No subscriptions saved yet.</p>:<ul>{view.items.map(item=><li key={item.id}>
     <strong>{item.name}</strong> · {amount(item.amountMinor,item.currency)} · {item.cadence} · first bill {item.billingDate} · {item.status==='active'?'Active':'Stopped'}
     {item.status==='active'&&<><button type="button" disabled={busy||renewalBusy||!!review||!!renewal} onClick={()=>startEdit(item)}>Edit</button><button type="button" disabled={busy||renewalBusy||!!review||!!renewal} onClick={()=>void prepare('stop',item)}>Stop</button></>}
    </li>)}</ul>}</section>
   </>}
  </>}
 </section>;
}
