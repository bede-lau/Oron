"use client";

import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {LedgerCurrency,LedgerEntry} from '@/lib/oron/spending-ledger';
import {ledgerCurrencies,parseLedgerMinor} from '@/lib/oron/spending-ledger-summary';
import {studentBudgetGuidance} from '@/lib/oron/student-budget-guidance';
import {budgetCategoryKey,parseBudgetSetAside,studentBudgetComparison,type StudentBudgetTarget} from '@/lib/oron/student-budget-math';

type Target=StudentBudgetTarget&{id:string;version:string;updatedAt:number};
type Review={kind:'review';target:Target;action:'save'|'remove';token:string;expires:number};
type Status={kind:'saved';target:Target}|{kind:'removed';id:string;month:string}|{kind:'reviewable'}|{kind:'changed'};
type BudgetView={month:string;targets:Target[]};
type Draft={currency:LedgerCurrency;category:string;limit:string;buffer:string};
const endpoint='/api/student-workspace/spending-ledger/budgets';

const money=(minor:number,currency:LedgerCurrency,currencies:Record<LedgerCurrency,number>)=>(minor/10**currencies[currency]).toFixed(currencies[currency])+' '+currency;
type Selection=Pick<Draft,'currency'|'category'>;
const targetKey=(target:Selection)=>target.currency+'\u0000'+budgetCategoryKey(target.category);
function selectedDraft(selection:Selection,targets:readonly Target[]):Draft{
 const saved=targets.find(item=>targetKey(item)===targetKey(selection));
 if(!saved)return {currency:selection.currency,category:selection.category,limit:'',buffer:''};
 const digits=ledgerCurrencies[saved.currency],scale=10**digits;
 return {currency:saved.currency,category:saved.category,limit:(saved.limitMinor/scale).toFixed(digits),buffer:saved.bufferMinor?(saved.bufferMinor/scale).toFixed(digits):''};
}
function validTarget(value:unknown):value is Target{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const row=value as Record<string,unknown>;
 return typeof row.id==='string'&&typeof row.version==='string'&&typeof row.month==='string'&&typeof row.currency==='string'&&Object.hasOwn(ledgerCurrencies,row.currency)&&typeof row.category==='string'&&Number.isSafeInteger(row.limitMinor)&&Number.isSafeInteger(row.bufferMinor)&&Number.isSafeInteger(row.updatedAt);
}
function validView(value:unknown,month:string):value is BudgetView{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const row=value as Record<string,unknown>;
 return row.month===month&&Array.isArray(row.targets)&&row.targets.every(target=>validTarget(target)&&target.month===month);
}
async function call<T>(path:string,init?:RequestInit):Promise<T>{
 const headers=new Headers(init?.headers);headers.set('Content-Type','application/json');
 const response=await fetch(path,{...init,headers,cache:'no-store'});
 const body=await response.json().catch(()=>null) as Record<string,unknown>|null;
 if(!response.ok){const error=new Error(typeof body?.error==='string'?body.error:'That budget request could not be completed.') as Error&{status?:number};error.status=response.status;throw error;}
 return body as T;
}

export default function StudentMonthlyBudget({month,currencies,entries}:{month:string;currencies:Record<LedgerCurrency,number>;entries:readonly LedgerEntry[]}){
 const codes=Object.keys(currencies) as LedgerCurrency[];
 const [view,setView]=useState<BudgetView|null>(null),[draft,setDraft]=useState<Draft>(()=>selectedDraft({currency:codes[0]??'GBP',category:''},[]));
 const [review,setReview]=useState<Review|null>(null),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[checking,setChecking]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const mounted=useRef(false),serial=useRef(0),controller=useRef<AbortController|null>(null);
 const load=useCallback(async(afterChange=false)=>{
  const ticket=++serial.current;controller.current?.abort();const next=new AbortController();controller.current=next;
  setLoading(true);setError(afterChange?'This budget changed. Review the refreshed target again.':'');setNotice('');
  try{
   const result=await call<unknown>(endpoint+'?month='+encodeURIComponent(month),{signal:next.signal});
   if(!validView(result,month))throw Error('The monthly budget response changed.');
   if(next.signal.aborted||!mounted.current||ticket!==serial.current)return;
   setView(result);setDraft(current=>selectedDraft(current,result.targets));
  }catch(cause){if(next.signal.aborted||!mounted.current||ticket!==serial.current)return;setError(cause instanceof Error?cause.message:'The private budget could not be refreshed.');}
  finally{if(!next.signal.aborted&&mounted.current&&ticket===serial.current)setLoading(false);}
 },[month]);
 const refreshChanged=()=>{setReview(null);setUncertain(false);setView(null);void load(true);};
 useEffect(()=>{
  mounted.current=true;
  const timer=window.setTimeout(()=>void load(),0);
  return ()=>{mounted.current=false;controller.current?.abort();window.clearTimeout(timer);};
 },[load]);
 const target=view?.targets.find(target=>targetKey(target)===targetKey(draft))??null;
 const categories=useMemo(()=>Array.from(new Set(entries.filter(entry=>entry.kind==='expense'&&entry.currency===draft.currency).map(entry=>entry.category).filter(Boolean))).sort((a,b)=>a.localeCompare(b)),[entries,draft.currency]);
 const comparison=target&&target.month===month?studentBudgetComparison(entries,target):null;
 const guidance=comparison?studentBudgetGuidance(comparison):null;
 const change=(next:Partial<Draft>)=>{
  setDraft(current=>{
   if(next.currency!==undefined)return selectedDraft({currency:next.currency,category:''},view?.targets??[]);
   if(next.category!==undefined)return selectedDraft({currency:current.currency,category:next.category},view?.targets??[]);
   return {...current,...next};
  });
  setReview(null);setError('');setNotice('');
 };
 const prepare=async(remove=false)=>{
  if(busy||loading||checking)return;
  const existing=view?.targets.find(item=>targetKey(item)===targetKey(draft))??null;
  const expectedVersion=existing?.version??null;
  if(remove&&!existing)return;
  const digits=currencies[draft.currency];
  const parsedBuffer=parseBudgetSetAside(draft.buffer.trim(),digits);
  if(!remove&&(parseLedgerMinor(draft.limit,digits)===null||parsedBuffer===null)){setError('Enter a positive target and an optional non-negative set-aside in '+draft.currency+'.');return;}
  setBusy(true);setError('');setNotice('');
  try{
   const body=remove?{operation:'reviewRemove',month,currency:draft.currency,category:draft.category,expectedVersion}:{operation:'review',month,currency:draft.currency,category:draft.category,limit:draft.limit,buffer:draft.buffer.trim(),expectedVersion};
   const result=await call<unknown>(endpoint,{method:'POST',body:JSON.stringify(body)});
   if(!result||typeof result!=='object'||(result as Record<string,unknown>).kind!=='review'||!validTarget((result as Record<string,unknown>).target)||!['save','remove'].includes(String((result as Record<string,unknown>).action))||typeof (result as Record<string,unknown>).token!=='string')throw Error('The budget review changed.');
   if(!mounted.current)return;setUncertain(false);setReview(result as Review);
  }catch(cause){if(!mounted.current)return;setError(cause instanceof Error?cause.message:'The target could not be reviewed.');if((cause as Error&{status?:number}).status===409){setReview(null);refreshChanged();}}
  finally{if(mounted.current)setBusy(false);}
 };
 const reconcile=async()=>{
  if(!review||busy||checking)return;setChecking(true);setError('');
  try{
   const result=await call<unknown>(endpoint,{method:'POST',body:JSON.stringify({operation:'status',token:review.token})});
   if(!result||typeof result!=='object'||typeof (result as Record<string,unknown>).kind!=='string')throw Error('The budget status changed.');
   const status=result as Status;if(!mounted.current)return;
   if(status.kind==='reviewable'){setUncertain(false);setNotice('This exact review is still ready to confirm.');return;}
   setUncertain(false);setReview(null);if(status.kind==='saved'){setView(current=>current?{...current,targets:[...current.targets.filter(item=>item.id!==status.target.id),status.target]}:current);setNotice('Private budget target saved.');}
   else if(status.kind==='removed'){setView(current=>current?{...current,targets:current.targets.filter(item=>item.id!==status.id)}:current);setNotice('Private budget target removed.');}
   else {refreshChanged();}
  }catch(cause){if(mounted.current)setError(cause instanceof Error?cause.message:'The save outcome is still unclear. Check it again.');}
  finally{if(mounted.current)setChecking(false);}
 };
 const confirm=async()=>{
  if(!review||busy||checking||uncertain)return;setBusy(true);setError('');setNotice('');
  try{
   const result=await call<unknown>(endpoint,{method:'POST',body:JSON.stringify({operation:'confirm',token:review.token,approved:true})});
   if(!result||typeof result!=='object'||typeof (result as Record<string,unknown>).kind!=='string')throw Error('The saved target changed.');
   const status=result as Status;if(!mounted.current)return;
   if(status.kind==='saved'){setReview(null);setView(current=>current?{...current,targets:[...current.targets.filter(item=>item.id!==status.target.id),status.target]}:current);setNotice('Private budget target saved.');}
   else if(status.kind==='removed'){setReview(null);setView(current=>current?{...current,targets:current.targets.filter(item=>item.id!==status.id)}:current);setNotice('Private budget target removed.');}
   else if(status.kind==='reviewable'){setUncertain(true);setError('The change outcome is unclear. Check the target before trying again.');}
   else {setReview(null);refreshChanged();}
  }catch(cause){if(!mounted.current)return;const status=(cause as Error&{status?:number}).status;if(status===409){setReview(null);refreshChanged();}else {setUncertain(true);setError('The change outcome is unclear. Check the target before trying again.');}}
  finally{if(mounted.current)setBusy(false);}
 };
 if(!codes.length)return null;
 return <section aria-label="Private monthly budget target">
  <h4>Private monthly budget target</h4>
  <p>Set a target for {month}. It compares only your manual ledger expenses. Subscription forecasts stay in their separate panel.</p>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {view===null?<>{!error&&<p role="status">Loading private targets…</p>}<button type="button" disabled={loading} onClick={()=>void load()}>Refresh private targets</button></>:review?<section aria-label="Review private budget target"><h5>{review.action==='remove'?'Remove private target':'Review private target'}</h5>
    <p>{review.target.category||'All expense categories'} · {money(review.target.limitMinor,review.target.currency,currencies)} target{review.target.bufferMinor?` · ${money(review.target.bufferMinor,review.target.currency,currencies)} set aside`:''}.</p>
    <p>{review.action==='remove'?'Removing this target does not remove ledger entries.':'Save keeps this target private to your student workspace.'}</p>
    <button type="button" disabled={busy||checking||uncertain} onClick={()=>void confirm()}>{review.action==='remove'?'Remove private target':'Save private target'}</button>
    <button type="button" disabled={busy||checking} onClick={()=>{setReview(null);setError('');if(uncertain){setUncertain(false);void load();}}}>Back</button>
    {uncertain&&<button type="button" disabled={busy||checking} onClick={()=>void reconcile()}>Check saved target</button>}
   </section>:<>
    <fieldset disabled={busy||loading||checking}><legend>{target?'Edit private target':'Set private target'}</legend>
     <label>Target currency <select value={draft.currency} onChange={event=>change({currency:event.target.value as LedgerCurrency})}>{codes.map(code=><option key={code}>{code}</option>)}</select></label>
     <label>Expense category <select value={draft.category} onChange={event=>change({category:event.target.value})}><option value="">All expense categories</option>{[...new Set([...(target?.category?[target.category]:[]),...categories])].map(category=><option key={category} value={category}>{category}</option>)}</select></label>
     <label>Monthly target <input inputMode="decimal" value={draft.limit} onChange={event=>change({limit:event.target.value})}/></label>
     <label>Set aside (optional) <input inputMode="decimal" value={draft.buffer} onChange={event=>change({buffer:event.target.value})}/></label>
     <button type="button" onClick={()=>void prepare()}>Review private target</button>
     {target&&<button type="button" onClick={()=>void prepare(true)}>Review removal</button>}
    </fieldset>
    {target&&comparison&&guidance&&<section aria-label="Current private budget comparison">
     <h5>Current comparison</h5>
     <p>Saved target · {target.month} · {target.category||'All expense categories'} · {money(target.limitMinor,target.currency,currencies)}</p>
     <p>Recorded expenses · {money(comparison.recordedMinor,target.currency,currencies)}.</p>
     <p>Including estimated manual expenses · {money(comparison.recordedMinor+comparison.estimatedMinor,target.currency,currencies)}.</p>
     {target.bufferMinor>0&&<p>Set aside · {money(target.bufferMinor,target.currency,currencies)}.</p>}
     <p>{comparison.remainingIncludingBufferMinor<0?money(Math.abs(comparison.remainingIncludingBufferMinor),target.currency,currencies)+' above your target including estimates and set-aside.':money(comparison.remainingIncludingBufferMinor,target.currency,currencies)+' remaining including estimates and set-aside.'}</p>
     <details key={target.version}>
      <summary>How to read this budget</summary>
      <p><strong>{guidance.title}</strong></p>
      <p>{guidance.tip}</p>
      <p>Based only on your manual entries. Oron hasn’t checked your bank balance.</p>
     </details>
    </section>}
    {view.targets.length>0&&<section aria-label="Saved private budget targets"><h5>Saved targets for {month}</h5><ul>{view.targets.map(item=><li key={item.id}>{item.category||'All expense categories'} · {money(item.limitMinor,item.currency,currencies)}{item.bufferMinor?` · ${money(item.bufferMinor,item.currency,currencies)} set aside`:''}<button type="button" disabled={busy||loading||checking} onClick={()=>{setDraft(selectedDraft(item,view.targets));setReview(null);setError('');setNotice('');}}>Edit target</button></li>)}</ul></section>}
   </>}
 </section>;
}
