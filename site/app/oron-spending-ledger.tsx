"use client";

import {useEffect,useId,useRef,useState} from 'react';
import type {LedgerCurrency,LedgerEntry,LedgerReview,SpendingLedger} from '@/lib/oron/spending-ledger';
import {request} from './oron-shared';
import StudentBillReminders from './student-bill-reminders';
import StudentSubscriptions from './student-subscriptions';
import StudentMonthlyBudget from './student-monthly-budget';
import {ledgerCurrencyTotals,ledgerExpenseCategories,parseLedgerMinor,studentCsvBatchLimit,type CurrencyTotals} from '@/lib/oron/spending-ledger-summary';
import type {CsvExpenseDraft,CsvExpenseRow} from '@/lib/oron/spending-ledger-csv';

type Form={date:string;amount:string;currency:LedgerCurrency;kind:'expense'|'income';basis:'recorded'|'estimated';category:string};
type CsvReview={row:number;description:string};
type CsvBatchEntry={row:number;fields:{date:string;amountMinor:number;currency:LedgerCurrency;kind:'expense';basis:'recorded';category:string}};
type CsvBatchReview={entries:CsvBatchEntry[];token:string};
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
  const [csvBatchReview,setCsvBatchReview]=useState<CsvBatchReview|null>(null);
  const [csvImportEpoch,setCsvImportEpoch]=useState(0);
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const [exporting,setExporting]=useState(false);
  const exportController=useRef<AbortController|null>(null);
  const csvGeneration=useRef(0);
  useEffect(()=>()=>exportController.current?.abort(),[]);
  const actionsBusy=busy||exporting;
  const reset=()=>{csvGeneration.current++;setCsvImportEpoch(value=>value+1);setForm(newForm());setEditing(null);setEntryId('');setReview(null);setCsvReview(null);setCsvBatchReview(null);};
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
  const prepareCsvBatch=async(imported:CsvExpenseDraft,rows:CsvExpenseRow[],categories:Record<number,string>)=>{
    if(busy||exportController.current||!ledger)return;
    setBusy(true);setError('');setNotice('');
    const generation=csvGeneration.current;
    try{
      const selected=rows.map(row=>({row:row.row,fields:{date:row.date,amount:row.amount,currency:row.currency,category:(categories[row.row]??'').trim()}}));
      const draft=await request<CsvBatchReview>(endpoint+'/import-batch-review',{method:'POST',body:JSON.stringify({digest:imported.digest,rows:selected})});
      const valid=draft&&typeof draft.token==='string'&&Array.isArray(draft.entries)&&draft.entries.length===selected.length&&draft.entries.every((entry,index)=>{
        const submitted=selected[index];
        return entry.row===submitted.row&&entry.fields?.date===submitted.fields.date&&entry.fields?.amountMinor===parseLedgerMinor(submitted.fields.amount,ledger.currencies[submitted.fields.currency])&&entry.fields?.currency===submitted.fields.currency&&entry.fields?.kind==='expense'&&entry.fields?.basis==='recorded'&&entry.fields?.category===submitted.fields.category;
      });
      if(!valid)throw new Error('The reviewed CSV rows changed. Please review them again.');
      if(generation===csvGeneration.current)setCsvBatchReview(draft);
    }catch(e){if(generation===csvGeneration.current)setError(e instanceof Error?e.message:'These CSV rows could not be reviewed.');}
    finally{if(generation===csvGeneration.current)setBusy(false);}
  };
  const invalidateCsv=()=>{csvGeneration.current++;setCsvReview(null);setCsvBatchReview(null);};
  const confirmCsvBatch=()=>run(async()=>{
    if(!csvBatchReview)return;
    const updated=await request<SpendingLedger>(endpoint+'/import-batch-confirm',{method:'POST',body:JSON.stringify({confirmed:true,token:csvBatchReview.token})});
    if(!validLedger(updated))throw new Error('The ledger response changed. Refresh your ledger before continuing.');
    setLedger(updated);setNotice('Selected CSV expenses saved.');reset();
  });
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
    {!ledger && <><p>Review your own income and expenses in each currency. Only the figures you choose to save appear here. No bank account is connected through this ledger.</p><button type="button" disabled={busy} onClick={()=>void load()}>Open private ledger</button></>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {ledger && <>
      <p>These totals use the entries you saved. Recorded figures and estimates are shown separately. Any missing entries affect the totals.</p>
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
      </section> : <>
        {csvBatchReview&&<section aria-label="Review CSV batch"><h4>Review selected CSV expenses</h4><ul>{csvBatchReview.entries.map(entry=><li key={entry.row}>Row {entry.row} · {entry.fields.date} · {amount(entry.fields.amountMinor,entry.fields.currency,ledger)} · {entry.fields.category||'Uncategorized'}</li>)}</ul><p>These selected expenses will be saved together. Descriptions are not saved.</p><button type="button" disabled={actionsBusy} onClick={()=>void confirmCsvBatch()}>Save selected expenses</button><button type="button" disabled={busy} onClick={()=>{setCsvBatchReview(null);setError('');}}>Back and edit</button></section>}
        <form aria-label="Ledger entry" hidden={!!csvBatchReview} onSubmit={event=>{event.preventDefault();void prepare();}}>
        {endpoint==='/api/student-workspace/spending-ledger'&&!editing&&<CsvExpenseImport key={csvImportEpoch} disabled={actionsBusy||!!csvBatchReview} onInvalidate={invalidateCsv} onReview={prepareCsv} onBatchReview={prepareCsvBatch}/>}
        <h4>{editing?'Correct entry':'Add an entry'}</h4>
        <label>Date <input type="date" required value={form.date} onChange={e=>setForm({...form,date:e.target.value})}/></label>
        <label>Amount <input inputMode="decimal" required value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/></label>
        <label><span id={id+'-currency'}>Currency</span> <select aria-labelledby={id+'-currency'} value={form.currency} onChange={e=>setForm({...form,currency:e.target.value as LedgerCurrency})}>{Object.keys(ledger.currencies).map(c=><option key={c}>{c}</option>)}</select></label>
        <label><span id={id+'-type'}>Type</span> <select aria-labelledby={id+'-type'} value={form.kind} onChange={e=>setForm({...form,kind:e.target.value as Form['kind']})}><option value="expense">Expense</option><option value="income">Income</option></select></label>
        <label><span id={id+'-basis'}>Basis</span> <select aria-labelledby={id+'-basis'} value={form.basis} onChange={e=>setForm({...form,basis:e.target.value as Form['basis']})}><option value="recorded">Recorded</option><option value="estimated">Estimated</option></select></label>
        <label>Category (optional) <input maxLength={60} value={form.category} onChange={e=>setForm({...form,category:e.target.value})}/></label>
        <button type="submit" disabled={actionsBusy}>{editing?'Review correction':'Review entry'}</button>
        {editing && <button type="button" disabled={busy} onClick={reset}>Cancel edit</button>}
        </form>
      </>}
      {endpoint==='/api/student-workspace/spending-ledger'&&<StudentBillReminders ledger={ledger} telegram={telegram}/>}
      {endpoint==='/api/student-workspace/spending-ledger'&&<StudentSubscriptions key={'subscriptions-'+month} month={month} onEntrySaved={mergeSubscriptionExpense}/>}
      <section aria-label="Ledger entries"><h4>Entries</h4>{entries.length===0?<p>{month?"No entries for this month.":"No entries yet."}</p>:<ul>{entries.map(e=><li key={e.id}>
        {e.date} · {amount(e.amountMinor,e.currency,ledger)} · {e.basis} {e.kind}{e.category&&' · '+e.category}{e.source?.kind==='csv'&&' · CSV row '+e.source.row}
        <button type="button" disabled={busy||!!review||!!csvBatchReview} onClick={()=>choose(e)}>Edit</button>
        <button type="button" disabled={actionsBusy||!!review||!!csvBatchReview} onClick={()=>void prepare(e)}>Forget</button>
      </li>)}</ul>}</section>
    </>}
  </section>;
}

function CsvExpenseImport({disabled,onInvalidate,onReview,onBatchReview}:{disabled:boolean;onInvalidate:()=>void;onReview:(imported:CsvExpenseDraft,row:CsvExpenseRow,category:string)=>Promise<void>;onBatchReview:(imported:CsvExpenseDraft,rows:CsvExpenseRow[],categories:Record<number,string>)=>Promise<void>}){
 const [imported,setImported]=useState<CsvExpenseDraft|null>(null),[selected,setSelected]=useState<number[]>([]),[categories,setCategories]=useState<Record<number,string>>({}),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const generation=useRef(0);
 const rows=selected.map(row=>imported?.rows.find(item=>item.row===row)).filter((item):item is CsvExpenseRow=>!!item);
 const chooseFile=async(file:File|null)=>{
  const ticket=++generation.current;onInvalidate();setImported(null);setSelected([]);setCategories({});setError('');
  if(!file){setBusy(false);return;}
  setBusy(true);
  try{
   const {parseExpenseCsv}=await import('@/lib/oron/spending-ledger-csv');
   const next=await parseExpenseCsv(file);
   if(ticket===generation.current)setImported(next);
  }catch(e){if(ticket===generation.current)setError(e instanceof Error?e.message:'This CSV could not be read.');}
  finally{if(ticket===generation.current)setBusy(false);}
 };
 const toggle=(row:number,checked:boolean)=>{onInvalidate();setSelected(current=>checked?[...current,row].sort((a,b)=>a-b):current.filter(value=>value!==row));};
 const setCategory=(row:number,value:string)=>{onInvalidate();setCategories(current=>({...current,[row]:value}));};
 const review=async()=>{
  if(!imported||!rows.length||busy||disabled)return;
  const ticket=generation.current;setBusy(true);setError('');
  try{if(rows.length===1)await onReview(imported,rows[0],categories[rows[0].row]??'');else await onBatchReview(imported,rows,categories);}
  catch(e){if(ticket===generation.current)setError(e instanceof Error?e.message:'These CSV rows could not be reviewed.');}
  finally{if(ticket===generation.current)setBusy(false);}
 };
 const batch=rows.length>1;
 return <section aria-label={batch?'Add CSV expenses':'Add one CSV expense'}>
  <h4>{batch?'Add expenses from CSV':'Add one expense from CSV'}</h4>
  <p>Your browser reads this file only to let you select rows. Use Date, Debit and Currency headers. Description is optional. The file, filename, and descriptions stay on this device.</p>
  <label>CSV file <input type="file" accept=".csv,text/csv" disabled={disabled} onChange={event=>void chooseFile(event.target.files?.[0]??null)}/></label>
  {busy&&<p role="status">Reading the CSV rows…</p>}{error&&<p role="alert">{error}</p>}
  {imported&&<><p>{imported.rows.length} selectable {imported.rows.length===1?'row':'rows'}. {imported.skipped?`${imported.skipped} incomplete row${imported.skipped===1?' was':'s were'} skipped.`:''}</p>
   {imported.rows.length===0?<p role="status">No rows contain a valid date, positive debit, and supported currency.</p>:<fieldset><legend>Select up to {studentCsvBatchLimit} expense rows</legend>{imported.rows.map(item=><label key={item.row}><input type="checkbox" name="csv-expense-row" checked={selected.includes(item.row)} onChange={event=>toggle(item.row,event.target.checked)} disabled={disabled||busy||(!selected.includes(item.row)&&selected.length>=studentCsvBatchLimit)}/> Row {item.row} · {item.date} · {item.amount} {item.currency}{item.description?' · '+item.description:''}</label>)}</fieldset>}
   {batch&&<section aria-label="Selected CSV expenses"><h5>{rows.length} selected expenses</h5><ul>{rows.map(row=><li key={row.row}><p>Row {row.row} · {row.date} · {row.amount} {row.currency}{row.description?' · '+row.description:''}</p><label>Category for CSV row {row.row} <input maxLength={60} value={categories[row.row]??''} disabled={disabled||busy} onChange={event=>setCategory(row.row,event.target.value)}/></label></li>)}</ul><p>Descriptions help you check rows and are not saved to your ledger.</p></section>}
   {rows.length>0&&(batch?<button type="button" disabled={disabled||busy} onClick={()=>void review()}>Review selected CSV expenses</button>:<section aria-label="Selected CSV expense"><h5>Selected CSV row {rows[0].row}</h5><dl><dt>Date</dt><dd>{rows[0].date}</dd><dt>Debit</dt><dd>{rows[0].amount} {rows[0].currency}</dd>{rows[0].description&&<><dt>Description</dt><dd>{rows[0].description}</dd></>}</dl><p>{rows[0].description?'The description helps you check this row and is not saved to your ledger.':'This row has no description; it can still be recorded as your reported expense.'}</p><label>Category (optional) <input maxLength={60} value={categories[rows[0].row]??''} disabled={disabled||busy} onChange={event=>setCategory(rows[0].row,event.target.value)}/></label><button type="button" disabled={disabled||busy} onClick={()=>void review()}>Review selected CSV expense</button></section>)}
  </>}
 </section>;
}
