"use client";

import {useEffect,useId,useRef,useState} from 'react';
import type {LedgerCurrency,LedgerEntry,LedgerReview,SpendingLedger} from '@/lib/oron/spending-ledger';
import {request} from './oron-shared';
import StudentBillReminders from './student-bill-reminders';
import StudentSubscriptions from './student-subscriptions';
import StudentMonthlyBudget from './student-monthly-budget';
import {ledgerCurrencyTotals,ledgerExpenseCategories,parseLedgerMinor,type CurrencyTotals} from '@/lib/oron/spending-ledger-summary';
import type {CsvExpenseDraft,CsvExpenseRow} from '@/lib/oron/spending-ledger-csv';

type Form={date:string;amount:string;currency:LedgerCurrency;kind:'expense'|'income';basis:'recorded'|'estimated';category:string};
type CsvReview={row:number;description:string};
function localToday(){const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');}
function validPeriod(value:string){return /^\d{4}-(0[1-9]|1[0-2])$/.test(value)&&Number(value.slice(0,4))>0;}
function validLedger(value:unknown):value is SpendingLedger{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const row=value as Record<string,unknown>,currencies=row.currencies;
 if(!currencies||typeof currencies!=='object'||Array.isArray(currencies)||!Array.isArray(row.entries))return false;
 return row.entries.every(entry=>{
  if(!entry||typeof entry!=='object'||Array.isArray(entry))return false;
  const item=entry as Record<string,unknown>,currency=item.currency;
  return typeof item.date==='string'&&/^\d{4}-\d\d-\d\d$/.test(item.date)&&typeof item.amountMinor==='number'&&Number.isSafeInteger(item.amountMinor)&&item.amountMinor>0&&
   typeof currency==='string'&&Object.hasOwn(currencies,currency)&&Number.isSafeInteger((currencies as Record<string,unknown>)[currency])&&['expense','income'].includes(String(item.kind))&&['recorded','estimated'].includes(String(item.basis))&&typeof item.category==='string';
 });
}
const newForm=():Form=>({date:localToday(),amount:'',currency:'GBP',kind:'expense',basis:'recorded',category:''});
const number=(minor:number,code:LedgerCurrency,model:SpendingLedger)=>(minor/10**model.currencies[code]).toFixed(model.currencies[code]);
const amount=(minor:number,code:LedgerCurrency,model:SpendingLedger)=>number(minor,code,model)+' '+code;
function MonthlyExpenseLimit({ledger,totals}:{ledger:SpendingLedger;totals:CurrencyTotals[]}){
  const [currency,setCurrency]=useState<LedgerCurrency>(totals[0]?.currency??'GBP');
  const [input,setInput]=useState('');
  const [asideInput,setAsideInput]=useState('');
  const digits=ledger.currencies[currency];
  const limit=parseLedgerMinor(input,digits);
  const aside=asideInput.trim()?parseLedgerMinor(asideInput,digits):0;
  const expense=totals.find(total=>total.currency===currency);
  const recorded=expense?.recordedExpense??0;
  const estimated=expense?.estimatedExpense??0;
  const describe=(difference:number)=>{
    if(difference===0)return 'At your limit';
    return amount(Math.abs(difference),currency,ledger)+(difference>0?' below your limit':' above your limit');
  };
  return <section aria-label="Monthly expense limit">
    <h4>Compare a spending limit</h4>
    <p>Use your own limit for this month. This comparison uses the expenses you entered and stays on this screen.</p>
    <label>Limit currency <select value={currency} onChange={event=>{setCurrency(event.target.value as LedgerCurrency);setInput('');setAsideInput('');}}>
      {Object.keys(ledger.currencies).map(code=><option key={code}>{code}</option>)}
    </select></label>
    <label>Monthly expense limit <input type="text" inputMode="decimal" value={input} onChange={event=>setInput(event.target.value)}/></label>
    {input&&limit===null&&<p role="alert">Enter a positive amount with the decimal places for {currency}.</p>}
    {limit!==null&&<>
      <div aria-live="polite">
        {recorded>0?<p>Recorded expenses · {describe(limit-recorded)}</p>:<p>There are no recorded expenses in this currency for this month.</p>}
        {estimated>0&&<p>Including estimated expenses · {describe(limit-recorded-estimated)}</p>}
      </div>
      <label>Set aside for other costs <input type="text" inputMode="decimal" value={asideInput} onChange={event=>setAsideInput(event.target.value)}/></label>
      <p>Use this for costs outside your recorded and estimated expenses.</p>
      {aside===null&&<p role="alert">Enter a positive amount with the decimal places for {currency}.</p>}
      {aside!==null&&aside>0&&<p aria-live="polite">Including the amount set aside · {describe(limit-recorded-estimated-aside)}</p>}
    </>}
  </section>;
}

type LedgerEndpoint='/api/spending-ledger'|'/api/student-workspace/spending-ledger';

export default function SpendingLedgerPanel({endpoint='/api/spending-ledger',telegram=false}:{telegram?:boolean;endpoint?:LedgerEndpoint}={}){
  return <LedgerPanel key={endpoint} endpoint={endpoint} telegram={telegram}/>;
}

function LedgerPanel({endpoint,telegram}:{endpoint:LedgerEndpoint;telegram:boolean}){
  const id=useId();
  const [ledger,setLedger]=useState<SpendingLedger|null>(null),[form,setForm]=useState<Form>(newForm);
  const [month,setMonth]=useState('');
  const [monthChoice,setMonthChoice]=useState(''),[monthChoiceError,setMonthChoiceError]=useState('');
  const [editing,setEditing]=useState<LedgerEntry|null>(null),[entryId,setEntryId]=useState(''),[review,setReview]=useState<LedgerReview|null>(null);
  const [csvReview,setCsvReview]=useState<CsvReview|null>(null);
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const [exporting,setExporting]=useState(false);
  const exportController=useRef<AbortController|null>(null);
  const csvGeneration=useRef(0);
  useEffect(()=>()=>exportController.current?.abort(),[]);
  const actionsBusy=busy||exporting;
  const reset=()=>{csvGeneration.current++;setForm(newForm());setEditing(null);setEntryId('');setReview(null);setCsvReview(null);};
  const run=async(work:()=>Promise<void>)=>{
    if(busy||exportController.current)return;setBusy(true);setError('');setNotice('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'The ledger could not be reached.');}finally{setBusy(false);}
  };
  const load=()=>run(async()=>{setLedger(await request<SpendingLedger>(endpoint));reset();});
  const choose=(e:LedgerEntry)=>{if(!ledger)return;setForm({date:e.date,amount:number(e.amountMinor,e.currency,ledger),currency:e.currency,kind:e.kind,basis:e.basis,category:e.category});setEditing(e);setReview(null);setNotice('');setError('');};
  const prepare=(forget?:LedgerEntry)=>run(async()=>{
    const target=forget||editing;const id=target?.id||entryId||crypto.randomUUID();setEntryId(id);
    const draft=await request<LedgerReview>(endpoint+'/review',{method:'POST',body:JSON.stringify({operation:forget?'forget':editing?'edit':'add',id,expectedVersion:target?.version||null,...(!forget?{fields:form}:{})})});
    setReview(draft);
  });
  const prepareCsv=async(imported:CsvExpenseDraft,row:CsvExpenseRow,category:string)=>{
    if(busy||exportController.current)return;
    setBusy(true);setError('');setNotice('');
    const generation=csvGeneration.current;
    try{
      const draft=await request<LedgerReview>(endpoint+'/import-review',{method:'POST',body:JSON.stringify({digest:imported.digest,row:row.row,fields:{date:row.date,amount:row.amount,currency:row.currency,category}})});
      if(generation===csvGeneration.current){setCsvReview({row:row.row,description:row.description});setReview(draft);}
    }catch(e){if(generation===csvGeneration.current)setError(e instanceof Error?e.message:'This CSV row could not be reviewed.');}
    finally{if(generation===csvGeneration.current)setBusy(false);}
  };
  const invalidateCsv=()=>{csvGeneration.current++;setCsvReview(null);};
  const confirm=()=>run(async()=>{
    if(!review)return;
    // Keep the same signed token after a network failure so a retry can reconcile the committed change.
    const updated=await request<SpendingLedger>(endpoint+'/confirm',{method:'POST',body:JSON.stringify({confirmed:true,token:review.token})});
    setLedger(updated);setNotice(review.operation==='forget'?'Entry forgotten.':review.operation==='edit'?'Correction saved.':'Entry saved.');reset();
  });
  const allEntries=ledger?.entries??[];
  const months=Array.from(new Set(allEntries.map(entry=>entry.date.slice(0,7)))).sort().reverse();
  if(month&&!months.includes(month))months.unshift(month);
  const entries=month?allEntries.filter(entry=>entry.date.slice(0,7)===month):allEntries;
  const totals=month?ledgerCurrencyTotals(entries):ledger?.totals??[];
  const categories=month?ledgerExpenseCategories(entries):[];
  const choosePeriod=(value:string)=>{setMonth(value);setMonthChoice(value);setMonthChoiceError('');};
  const mergeSubscriptionExpense=(entry:LedgerEntry)=>setLedger(current=>{
    if(!current)return current;
    const existing=current.entries.find(item=>item.id===entry.id);
    if(existing&&existing.version!==entry.version)return current;
    const entries=[...current.entries.filter(item=>item.id!==entry.id),entry].sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
    return {...current,entries,totals:ledgerCurrencyTotals(entries)};
  });
  const applyMonthChoice=()=>{
    const value=monthChoice.trim();
    if(!value){choosePeriod('');return;}
    if(!validPeriod(value)){setMonthChoiceError('Enter a month as YYYY-MM.');return;}
    choosePeriod(value);
  };
  const close=()=>{exportController.current?.abort();exportController.current=null;setExporting(false);setLedger(null);choosePeriod('');reset();setError('');setNotice('');};
  const exportLedger=async()=>{
    if(!ledger||busy||exportController.current)return;
    const selectedMonth=month,controller=new AbortController();
    exportController.current=controller;setExporting(true);setError('');setNotice('');
    try{
      const fresh=await request<SpendingLedger>(endpoint,{signal:controller.signal,cache:'no-store'});
      if(controller.signal.aborted)return;
      if(!validLedger(fresh))throw Error('Ledger response changed.');
      const entries=(selectedMonth?fresh.entries.filter(entry=>entry.date.slice(0,7)===selectedMonth):fresh.entries).map(({date,amountMinor,currency,kind,basis,category})=>({date,amountMinor,currency,kind,basis,category}));
      const link=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify({source:'manual-ledger',month:selectedMonth||null,entries},null,2)],{type:'application/json'}));
      link.href=url;link.download=selectedMonth?'oron-manual-ledger-'+selectedMonth+'.json':'oron-manual-ledger.json';link.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);setNotice('Current ledger exported.');
    }catch{
      if(!controller.signal.aborted)setError('I couldn’t refresh your ledger. Nothing was exported.');
    }finally{
      if(exportController.current===controller){
        exportController.current=null;
        if(!controller.signal.aborted)setExporting(false);
      }
    }
  };
  return <section aria-label="Spending ledger" className="settings-card">
    <h3>Spending ledger</h3>
    {!ledger && <><p>Review your own income and expenses in each currency.</p><button type="button" disabled={busy} onClick={()=>void load()}>Open private ledger</button></>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {ledger && <>
      <p>Source: your manual entries. Recorded figures and estimates are totalled separately.</p>
      <div><button type="button" disabled={actionsBusy} onClick={()=>void load()}>Refresh ledger</button> <button type="button" disabled={busy} onClick={close}>Close private ledger</button></div>
      <label>Ledger period <select value={month} onChange={event=>choosePeriod(event.target.value)}>
        <option value="">All entries</option>
        {months.map(period=><option key={period} value={period}>{new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(period+'-01T00:00:00Z'))}</option>)}
      </select></label>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event=>{event.preventDefault();applyMonthChoice();}}>
        <label>Choose any month <input type="month" value={monthChoice} aria-invalid={!!monthChoiceError} aria-describedby={monthChoiceError?id+'-month-help '+id+'-month-error':id+'-month-help'} onChange={event=>{setMonthChoice(event.target.value);setMonthChoiceError('');}}/></label>
        <button type="submit">Choose month</button>
        <p id={id+'-month-help'} className="text-sm">Choose an empty or future month too. If this appears as a text field, enter YYYY-MM.</p>
        {monthChoiceError&&<p id={id+'-month-error'} role="alert">{monthChoiceError}</p>}
      </form>
      {endpoint==='/api/student-workspace/spending-ledger'&&<button type="button" disabled={actionsBusy} onClick={()=>void exportLedger()}>Export {month?'selected month':'all entries'} as JSON</button>}
      {totals.length>0 && <section aria-label="Currency totals"><h4>Totals by currency</h4><ul>{totals.map(t=><li key={t.currency}>
        <strong>{t.currency}</strong> · Recorded expenses {amount(t.recordedExpense,t.currency,ledger)}, income {amount(t.recordedIncome,t.currency,ledger)}. Estimated expenses {amount(t.estimatedExpense,t.currency,ledger)}, income {amount(t.estimatedIncome,t.currency,ledger)}.
      </li>)}</ul></section>}
      {month&&<MonthlyExpenseLimit key={month} ledger={ledger} totals={totals}/>}
      {endpoint==='/api/student-workspace/spending-ledger'&&month&&<StudentMonthlyBudget key={'monthly-budget-'+month} month={month} currencies={ledger.currencies} entries={allEntries}/>}
      {categories.length>0 && <section aria-label="Expenses by category"><h4>Expenses by category</h4>
        <ul>{categories.map(total=><li key={JSON.stringify([total.currency,total.category])}>
          <strong>{total.category||'Uncategorized'}</strong> · Recorded {amount(total.recordedExpense,total.currency,ledger)}, estimated {amount(total.estimatedExpense,total.currency,ledger)}.
        </li>)}</ul>
      </section>}
      {review?.fields ? <section aria-label="Review ledger change"><h4>{review.operation==='forget'?'Review removal':review.operation==='edit'?'Review correction':'Review new entry'}</h4>
        <p>{review.fields.date} · {amount(review.fields.amountMinor,review.fields.currency,ledger)} · {review.fields.basis} {review.fields.kind}{review.fields.category&&' · '+review.fields.category}</p>
        {csvReview&&<p>Selected CSV row {csvReview.row}{csvReview.description?' · '+csvReview.description:''}. This expense is based on your selected CSV row.</p>}
        {review.operation==='forget' && <p>Forgetting this entry removes its amount from the totals.</p>}
        <button type="button" disabled={actionsBusy} onClick={()=>void confirm()}>{review.operation==='forget'?'Confirm forget':review.operation==='edit'?'Save reviewed correction':'Save reviewed entry'}</button>
        <button type="button" disabled={busy} onClick={()=>{setReview(null);setCsvReview(null);setError('');}}>Back</button>
      </section> : <form aria-label="Ledger entry" onSubmit={event=>{event.preventDefault();void prepare();}}>
        {endpoint==='/api/student-workspace/spending-ledger'&&!editing&&<CsvExpenseImport disabled={actionsBusy} onInvalidate={invalidateCsv} onReview={prepareCsv}/>}
        <h4>{editing?'Correct entry':'Add an entry'}</h4>
        <label>Date <input type="date" required value={form.date} onChange={e=>setForm({...form,date:e.target.value})}/></label>
        <label>Amount <input inputMode="decimal" required value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/></label>
        <label><span id={id+'-currency'}>Currency</span> <select aria-labelledby={id+'-currency'} value={form.currency} onChange={e=>setForm({...form,currency:e.target.value as LedgerCurrency})}>{Object.keys(ledger.currencies).map(c=><option key={c}>{c}</option>)}</select></label>
        <label><span id={id+'-type'}>Type</span> <select aria-labelledby={id+'-type'} value={form.kind} onChange={e=>setForm({...form,kind:e.target.value as Form['kind']})}><option value="expense">Expense</option><option value="income">Income</option></select></label>
        <label><span id={id+'-basis'}>Basis</span> <select aria-labelledby={id+'-basis'} value={form.basis} onChange={e=>setForm({...form,basis:e.target.value as Form['basis']})}><option value="recorded">Recorded</option><option value="estimated">Estimated</option></select></label>
        <label>Category (optional) <input maxLength={60} value={form.category} onChange={e=>setForm({...form,category:e.target.value})}/></label>
        <button type="submit" disabled={actionsBusy}>{editing?'Review correction':'Review entry'}</button>
        {editing && <button type="button" disabled={busy} onClick={reset}>Cancel edit</button>}
      </form>}
      {endpoint==='/api/student-workspace/spending-ledger'&&<StudentBillReminders ledger={ledger} telegram={telegram}/>}
      {endpoint==='/api/student-workspace/spending-ledger'&&<StudentSubscriptions key={'subscriptions-'+month} month={month} onEntrySaved={mergeSubscriptionExpense}/>}
      <section aria-label="Ledger entries"><h4>Entries</h4>{entries.length===0?<p>{month?"No entries for this month.":"No entries yet."}</p>:<ul>{entries.map(e=><li key={e.id}>
        {e.date} · {amount(e.amountMinor,e.currency,ledger)} · {e.basis} {e.kind}{e.category&&' · '+e.category}{e.source?.kind==='csv'&&' · CSV row '+e.source.row}
        <button type="button" disabled={busy||!!review} onClick={()=>choose(e)}>Edit</button>
        <button type="button" disabled={actionsBusy||!!review} onClick={()=>void prepare(e)}>Forget</button>
      </li>)}</ul>}</section>
    </>}
  </section>;
}

function CsvExpenseImport({disabled,onInvalidate,onReview}:{disabled:boolean;onInvalidate:()=>void;onReview:(imported:CsvExpenseDraft,row:CsvExpenseRow,category:string)=>Promise<void>}){
 const [imported,setImported]=useState<CsvExpenseDraft|null>(null),[selected,setSelected]=useState<number|null>(null),[category,setCategory]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const generation=useRef(0);
 const current=selected===null?null:imported?.rows.find(item=>item.row===selected)??null;
 const chooseFile=async(file:File|null)=>{
  const ticket=++generation.current;onInvalidate();setImported(null);setSelected(null);setCategory('');setError('');
  if(!file){setBusy(false);return;}
  setBusy(true);
  try{
   const {parseExpenseCsv}=await import('@/lib/oron/spending-ledger-csv');
   const next=await parseExpenseCsv(file);
   if(ticket===generation.current)setImported(next);
  }catch(e){if(ticket===generation.current)setError(e instanceof Error?e.message:'This CSV could not be read.');}
  finally{if(ticket===generation.current)setBusy(false);}
 };
 const review=async()=>{
  if(!imported||!current||busy||disabled)return;
  const ticket=generation.current;setBusy(true);setError('');
  try{await onReview(imported,current,category);}
  catch(e){if(ticket===generation.current)setError(e instanceof Error?e.message:'This CSV row could not be reviewed.');}
  finally{if(ticket===generation.current)setBusy(false);}
 };
 return <section aria-label="Add one CSV expense">
  <h4>Add one expense from CSV</h4>
  <p>Your browser reads this file only to let you select one row. Use Date, Debit and Currency headers. Description is optional. The file, filename, and descriptions stay on this device.</p>
  <label>CSV file <input type="file" accept=".csv,text/csv" disabled={disabled} onChange={event=>void chooseFile(event.target.files?.[0]??null)}/></label>
  {busy&&<p role="status">Reading the CSV row…</p>}{error&&<p role="alert">{error}</p>}
  {imported&&<><p>{imported.rows.length} selectable {imported.rows.length===1?'row':'rows'}. {imported.skipped?`${imported.skipped} incomplete row${imported.skipped===1?' was':'s were'} skipped.`:''}</p>
   {imported.rows.length===0?<p role="status">No rows contain a valid date, positive debit, and supported currency.</p>:<fieldset><legend>Select one expense row</legend>{imported.rows.map(item=><label key={item.row}><input type="radio" name="csv-expense-row" checked={selected===item.row} onChange={()=>setSelected(item.row)} disabled={disabled||busy}/> Row {item.row} · {item.date} · {item.amount} {item.currency}{item.description?' · '+item.description:''}</label>)}</fieldset>}
   {current&&<section aria-label="Selected CSV expense"><h5>Selected CSV row {current.row}</h5><dl><dt>Date</dt><dd>{current.date}</dd><dt>Debit</dt><dd>{current.amount} {current.currency}</dd>{current.description&&<><dt>Description</dt><dd>{current.description}</dd></>}</dl><p>{current.description?'The description helps you check this row and is not saved to your ledger.':'This row has no description; it can still be recorded as your reported expense.'}</p><label>Category (optional) <input maxLength={60} value={category} disabled={disabled||busy} onChange={event=>setCategory(event.target.value)}/></label><button type="button" disabled={disabled||busy} onClick={()=>void review()}>Review selected CSV expense</button></section>}
  </>}
 </section>;
}
