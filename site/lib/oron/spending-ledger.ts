import {HttpError} from './auth';
import {ledgerCurrencyTotals,parseLedgerMinor} from './spending-ledger-summary';
import {db,keyGet,seal,unseal} from './store';
import {studentGrantCurrent,studentLedgerEnabled,studentMutationGuard,type StudentGrant} from './student-workspace';

const currencies={GBP:2,EUR:2,USD:2,JPY:0,KWD:3} as const;
export type LedgerCurrency=keyof typeof currencies;
type Kind='expense'|'income';
type Basis='recorded'|'estimated';
type Operation='add'|'edit'|'forget';
type Fields={date:string;amountMinor:number;currency:LedgerCurrency;kind:Kind;basis:Basis;category:string};
export type LedgerEntry=Fields&{id:string;version:string};
type SubscriptionOccurrence={id:string;occurrenceDate:string};
type SubscriptionSource=SubscriptionOccurrence&{version:string};
type StoredEntry=LedgerEntry&{lastReview:string;subscriptionSource?:SubscriptionSource};
type Removed={id:string;review:string;until:number};
type Contents={entries:StoredEntry[];removed:Removed[]};
type Draft={operation:Operation;id:string;expectedVersion:string|null;fields:Fields|null};
type Approval=Draft&{reviewId:string;expires:number};
export type LedgerReview=Draft&{token:string};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const fail=(message:string)=>new HttpError(400,message);
const conflict=()=>new HttpError(409,'This entry changed. Refresh the ledger and review your changes again.');
const object=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const key=(owner:string)=>'private-manual-ledger:v1:'+owner;
const binding=(owner:string,section:string)=>'private-manual-ledger/v1/'+owner+'/'+section;
const currentOwner=async(owner:string)=>{if(await keyGet('owner')!==owner)throw new HttpError(403,'The private ledger belongs to another account.');};
async function currentLedger(owner:string,student?:StudentGrant){
  if(!student)return currentOwner(owner);
  if(student.scope!==owner||!studentLedgerEnabled(student.actor)||!await studentGrantCurrent(student)){
    throw new HttpError(404,'Your student spending ledger is unavailable.');
  }
}
function approvalScope(owner:string,student?:StudentGrant){
  return binding(owner,student?'review/'+(student.generation??'initial'):'review');
}
const maxEntries=500;
const reviewMs=15*60_000;

export function ledgerCategory(value:unknown):string{
  if(typeof value!=='string'||value.trim().length>60||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value))throw fail('Keep the optional category under 61 plain-text characters.');
  return value.trim();
}

function validated(body:unknown):Draft {
  const input=object(body);
  if(!uuid(input.id)||!['add','edit','forget'].includes(String(input.operation)))throw fail('Choose an entry to add, edit or forget.');
  const operation=input.operation as Operation;
  if(operation==='add'?input.expectedVersion!==null:!uuid(input.expectedVersion))throw fail('Refresh the entry before reviewing it.');
  const base={operation,id:input.id,expectedVersion:input.expectedVersion as string|null};
  if(operation==='forget')return {...base,fields:null};
  const {date,currency,amount,kind,basis,category=''}=object(input.fields);
  if(typeof date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(date)||date<'1900-01-01'||!Number.isFinite(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)throw fail('Choose a valid calendar date.');
  if(typeof currency!=='string'||!Object.hasOwn(currencies,currency))throw fail('Choose a supported currency.');
  const code=currency as LedgerCurrency,scale=currencies[code];
  const amountMinor=parseLedgerMinor(amount,scale);
  if(amountMinor===null)throw fail('Choose a positive amount with up to '+scale+' decimal places for '+code+'.');
  if(kind!=='expense'&&kind!=='income'||basis!=='recorded'&&basis!=='estimated')throw fail('Choose expense or income and recorded or estimated.');
  return {...base,fields:{date,currency:code,amountMinor,kind,basis,category:ledgerCategory(category)}};
}
async function read(owner:string,student?:StudentGrant) {
  await currentLedger(owner,student);
  const raw=await keyGet(key(owner));
  const value:Contents=raw?JSON.parse(await unseal(raw,binding(owner,'entries'))):{entries:[],removed:[]};
  return {raw,value};
}
export const studentBillKind='student-bill-reminder';
export const studentBillId=(scope:string,id:string)=>'student-bill:'+scope+':'+id;
// These expressions are internal SQL fragments. Keep receipt evidence independent
// of the source amount, reminder dates, transport binding and notification queue.
export function carryBillReceipts(next:'?'|'excluded.data',prior:'data'|'records.data'){
  const read=(key:string)=>`json_extract(${prior},'$.telegram.latest.${key}')`;
  return `json_set(${next},'$.previousReceipt',CASE WHEN json_type(${prior},'$.telegram.latest')='object' THEN json_object('attemptId',${read('attemptId')},'status',${read('status')},'messageId',${read('messageId')}) ELSE json_extract(${prior},'$.previousReceipt') END,'$.billSettlement',json_extract(${prior},'$.billSettlement'))`;
}
export async function studentBillSource(grant:StudentGrant,id:string,version:string){
  const {raw,value}=await read(grant.scope,grant);
  const entry=value.entries.find(e=>e.id===id&&e.version===version&&e.kind==='expense');
  if(!entry)throw conflict();
  const {date,amountMinor,currency,kind,basis,category}=entry;
  return {entry:{id,version,date,amountMinor,currency,kind,basis,category},guard:{sql:' AND (SELECT value FROM keys WHERE key=?) IS ?',bindings:[key(grant.scope),raw]}};
}
function publicEntry({id,version,date,amountMinor,currency,kind,basis,category}:StoredEntry):LedgerEntry {
  return {id,version,date,amountMinor,currency,kind,basis,category};
}
function view(contents:Contents) {
  const entries=contents.entries.map(publicEntry);
  entries.sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
  return {entries,totals:ledgerCurrencyTotals(entries),currencies};
}
export type SpendingLedger=ReturnType<typeof view>;
export async function spendingLedger(owner:string,student?:StudentGrant):Promise<SpendingLedger> {
  const {value}=await read(owner,student);await currentLedger(owner,student);return view(value);
}
function sameOccurrence(entry:StoredEntry,source:SubscriptionOccurrence){
  return entry.subscriptionSource?.id===source.id&&entry.subscriptionSource.occurrenceDate===source.occurrenceDate;
}
export async function subscriptionExpenseReceipt(grant:StudentGrant,id:string,source:SubscriptionOccurrence){
  const {value}=await read(grant.scope,grant);
  const entry=value.entries.find(item=>item.id===id&&sameOccurrence(item,source));
  await currentLedger(grant.scope,grant);
  return entry?publicEntry(entry):null;
}
export async function subscriptionOccurrenceLedgerStatus(grant:StudentGrant,occurrences:readonly (SubscriptionOccurrence&{entryId:string})[],now=Date.now()){
  if(!occurrences.length)return [];
  const {value}=await read(grant.scope,grant);
  const entriesById=new Map(value.entries.map(item=>[item.id,item]));
  const removedIds=new Set(value.removed.filter(item=>item.until>now).map(item=>item.id));
  const status=occurrences.map(source=>{
    const candidate=entriesById.get(source.entryId),entry=candidate&&sameOccurrence(candidate,source)?candidate:undefined;
    return {ledgerEntry:entry?publicEntry(entry):null,recordingBlocked:!entry&&removedIds.has(source.entryId)};
  });
  await currentLedger(grant.scope,grant);
  return status;
}
export async function recordSubscriptionExpense(grant:StudentGrant,input:{
  id:string;date:string;amountMinor:number;currency:LedgerCurrency;category:string;
  source:SubscriptionSource;expires:number;guard:{sql:string;bindings:(string|null)[]};
},now=Date.now()):Promise<LedgerEntry>{
  const scope=grant.scope,access=studentMutationGuard(grant);
  for(let attempt=0;attempt<4;attempt++){
    const {raw,value}=await read(scope,grant);
    const existing=value.entries.find(entry=>entry.id===input.id);
    if(existing){
      if(!sameOccurrence(existing,input.source))throw conflict();
      await currentLedger(scope,grant);
      return publicEntry(existing);
    }
    const at=Math.max(now,Date.now());
    if(at>=input.expires||value.removed.some(entry=>entry.id===input.id&&entry.until>at))throw conflict();
    if(value.entries.length>=maxEntries)throw fail('The ledger supports up to 500 entries.');
    const entry:StoredEntry={
      id:input.id,version:crypto.randomUUID(),lastReview:crypto.randomUUID(),
      date:input.date,amountMinor:input.amountMinor,currency:input.currency,
      kind:'expense',basis:'recorded',category:input.category,subscriptionSource:input.source,
    };
    value.entries.push(entry);
    const encrypted=await seal(JSON.stringify(value),binding(scope,'entries'));
    await currentLedger(scope,grant);
    if(Math.max(now,Date.now())>=input.expires)throw conflict();
    const result=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1'+access.sql+input.guard.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE keys.value IS ?')
     .bind(key(scope),encrypted,at,...access.bindings,...input.guard.bindings,raw).run();
    if(result.meta.changes){
      await currentLedger(scope,grant);
      return publicEntry(entry);
    }
  }
  throw conflict();
}
export async function reviewSpending(owner:string,body:unknown,now=Date.now(),student?:StudentGrant):Promise<LedgerReview> {
  const draft=validated(body),{value}=await read(owner,student);
  const entry=value.entries.find(e=>e.id===draft.id);
  if(draft.operation==='add'?entry||value.removed.some(r=>r.id===draft.id&&r.until>now):!entry||entry.version!==draft.expectedVersion)throw conflict();
  if(draft.operation==='add'&&value.entries.length>=maxEntries)throw fail('The ledger supports up to 500 entries.');
  const approval:Approval={...draft,reviewId:crypto.randomUUID(),expires:now+reviewMs};
  const token=await seal(JSON.stringify(approval),approvalScope(owner,student));
  await currentLedger(owner,student);
  return {...draft,fields:draft.operation==='forget'&&entry?{date:entry.date,amountMinor:entry.amountMinor,currency:entry.currency,kind:entry.kind,basis:entry.basis,category:entry.category}:draft.fields,token};
}
export async function confirmSpending(owner:string,body:unknown,now=Date.now(),student?:StudentGrant):Promise<SpendingLedger> {
  await currentLedger(owner,student);const input=object(body);
  if(input.confirmed!==true||typeof input.token!=='string'||input.token.length>5000)throw fail('Review this entry and confirm the displayed change.');
  let approval:Approval;
  try{approval=JSON.parse(await unseal(input.token,approvalScope(owner,student)));}
  catch{throw new HttpError(409,'The private ledger review is unavailable.');}
  if(!approval||!uuid(approval.id)||!uuid(approval.reviewId)||!Number.isFinite(approval.expires)||approval.expires<=now)throw new HttpError(409,'The review expired. Review this entry again.');
  for(let attempt=0;attempt<4;attempt++){
    const {raw,value}=await read(owner,student);
    value.removed=value.removed.filter(r=>r.until>now);
    const index=value.entries.findIndex(e=>e.id===approval.id),entry=value.entries[index];
    const removed=value.removed.find(r=>r.id===approval.id);
    if(entry?.lastReview===approval.reviewId||removed?.review===approval.reviewId){await currentLedger(owner,student);return view(value);}
    if(approval.operation==='add'){
      if(entry||removed||!approval.fields)throw conflict();
      if(value.entries.length>=maxEntries)throw fail('The ledger supports up to 500 entries.');
      value.entries.push({...approval.fields,id:approval.id,version:crypto.randomUUID(),lastReview:approval.reviewId});
    }else{
      if(!entry||entry.version!==approval.expectedVersion)throw conflict();
      if(approval.operation==='forget'){
        value.entries.splice(index,1);
        // Only the identifier survives while older approval tokens could still be replayed.
        value.removed.push({id:approval.id,review:approval.reviewId,until:now+reviewMs});
      }else if(approval.operation==='edit'&&approval.fields)value.entries[index]={...entry,...approval.fields,id:approval.id,version:crypto.randomUUID(),lastReview:approval.reviewId};
      else throw conflict();
    }
    const encrypted=await seal(JSON.stringify(value),binding(owner,'entries'));
    await currentLedger(owner,student);
    const access=student?studentMutationGuard(student):{sql:" AND (SELECT value FROM keys WHERE key='owner')=?",bindings:[owner]};
    const update=db().prepare("INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1"+access.sql+
      ' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE keys.value=?')
      .bind(key(owner),encrypted,now,...access.bindings,raw);
    // Fence the linked reminder in the same transaction as its exact source revision.
    let result;
    if(student&&approval.operation!=='add'){
      const reason=approval.operation==='forget'?'Source forgotten':'Source edited';
      const replace=JSON.stringify({version:crypto.randomUUID(),generation:student.generation,entryId:approval.id,status:'cancelled',reason});
      const invalidate=db().prepare("UPDATE records SET data=CASE WHEN json_extract(data,'$.generation') IS ? THEN "+carryBillReceipts('?','data')+" ELSE json_set(?,'$.generation',json_extract(data,'$.generation')) END,updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.entryVersion')=? AND (SELECT value FROM keys WHERE key=?)=?")
        .bind(student.generation,replace,replace,now,owner,studentBillKind,studentBillId(owner,approval.id),approval.expectedVersion,key(owner),encrypted);
      [result]=await db().batch([update,invalidate]);
    }else result=await update.run();
    if(result.meta.changes){await currentLedger(owner,student);return view(value);}
  }
  throw conflict();
}
