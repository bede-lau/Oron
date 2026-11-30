"use client";

import {useCallback,useEffect,useRef,useState} from 'react';

const endpoint='/api/student-workspace/spending-ledger/subscriptions';
const currencies=['GBP','EUR','USD','JPY','KWD'] as const;
type Currency=typeof currencies[number];
type Cadence='monthly'|'yearly';
type Subscription={id:string;version:string;status:'active'|'stopped';name:string;amountMinor:number;currency:Currency;billingDate:string;cadence:Cadence};
type Occurrence={id:string;date:string;name:string;currency:Currency;amountMinor:number};
type View={month:string;asOf:string;items:Subscription[];occurrences:Occurrence[];totals:{currency:Currency;amountMinor:number}[]};
type Fields={name:string;amount:string;currency:Currency;billingDate:string;cadence:Cadence};
type Review={action:'add'|'edit'|'stop';item:Subscription;token:string};
class SubscriptionError extends Error{constructor(readonly status:number,message:string){super(message);}}
async function api<T>(month:string,body?:object,signal?:AbortSignal):Promise<T>{
 const response=await fetch(endpoint+(body?'':'?month='+encodeURIComponent(month)),{method:body?'POST':'GET',cache:'no-store',headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal});
 const data=await response.json().catch(()=>null) as ({error?:string}|null);
 if(!response.ok)throw new SubscriptionError(response.status,data?.error??'Could not update subscriptions.');
 if(!data)throw new Error('The subscription response was incomplete.');
 return data as T;
}
function amount(minor:number,currency:Currency){
 const digits=currency==='JPY'?0:currency==='KWD'?3:2;
 return (minor/10**digits).toFixed(digits)+' '+currency;
}
function fieldsFrom(item:Subscription):Fields{
 const digits=item.currency==='JPY'?0:item.currency==='KWD'?3:2;
 return {name:item.name,amount:(item.amountMinor/10**digits).toFixed(digits),currency:item.currency,billingDate:item.billingDate,cadence:item.cadence};
}
const blank=():Fields=>({name:'',amount:'',currency:'GBP',billingDate:'',cadence:'monthly'});
const monthName=(month:string)=>new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(month+'-01T00:00:00Z'));

export default function StudentSubscriptions({month}:{month:string}){
 const [view,setView]=useState<View|null>(null),[fields,setFields]=useState<Fields>(blank),[editing,setEditing]=useState<Subscription|null>(null);
 const [review,setReview]=useState<Review|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[uncertain,setUncertain]=useState(false);
 const sequence=useRef(0),retryUsed=useRef(false),active=month!=='';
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
 const startEdit=(item:Subscription)=>{setEditing(item);setFields(fieldsFrom(item));setReview(null);setError('');setNotice('');setUncertain(false);retryUsed.current=false;};
 return <section aria-label="Student subscriptions">
  <h4>Recurring subscriptions</h4>
  <p>Manual forecasts for expected subscription bills. They stay separate from the income and expenses you entered in your ledger.</p>
  {!active?<p>Choose a ledger month to see its subscription forecast.</p>:<>
   <h5>Forecast for {monthName(month)}</h5>
   <p>Monthly charges keep their original billing day, clamped to the last day of shorter months. Yearly charges keep their original month and day, including leap year adjustments. Past due dates are not projected again.</p>
   {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
   <div><button type="button" disabled={busy} onClick={()=>void refresh()}>Refresh subscriptions</button></div>
   {view&&<>
    <section aria-label="Subscription forecast by currency"><h6>Expected bills by currency</h6>
     {view.totals.length===0?<p>No subscription bills are forecast for this month.</p>:<ul>{view.totals.map(total=><li key={total.currency}><strong>{total.currency}</strong> · {amount(total.amountMinor,total.currency)}</li>)}</ul>}
     {view.occurrences.length>0&&<ul aria-label="Expected subscription bills">{view.occurrences.map((item,index)=><li key={item.id+'-'+item.date+'-'+index}><time dateTime={item.date}>{item.date}</time> · {item.name} · {amount(item.amountMinor,item.currency)}</li>)}</ul>}
    </section>
    {review?<section aria-label="Review subscription change">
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
     {item.status==='active'&&<><button type="button" disabled={busy||!!review} onClick={()=>startEdit(item)}>Edit</button><button type="button" disabled={busy||!!review} onClick={()=>void prepare('stop',item)}>Stop</button></>}
    </li>)}</ul>}</section>
   </>}
  </>}
 </section>;
}
