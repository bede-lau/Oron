import {HttpError} from './auth';
import {db,keyGet,seal,unseal} from './store';
import {studentGrantCurrent,studentLedgerEnabled,studentMutationGuard,type StudentGrant} from './student-workspace';

const currencies={GBP:2,EUR:2,USD:2,JPY:0,KWD:3} as const;
export type LedgerCurrency=keyof typeof currencies;
type Kind='expense'|'income';
type Basis='recorded'|'estimated';
type Operation='add'|'edit'|'forget';
type Fields={date:string;amountMinor:number;currency:LedgerCurrency;kind:Kind;basis:Basis;category:string};
export type LedgerEntry=Fields&{id:string;version:string};
type StoredEntry=LedgerEntry&{lastReview:string};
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
  if(typeof amount!=='string'||!/^\d{1,8}(?:\.\d{1,3})?$/.test(amount))throw fail('Enter a positive amount with the currency’s permitted decimal places.');
  const [whole,fraction='']=amount.split('.');
  const amountMinor=Number(whole)*10**scale+Number(fraction.padEnd(scale,'0'));
  if(fraction.length>scale||amountMinor<=0||!Number.isSafeInteger(amountMinor))throw fail('Choose a positive amount with up to '+scale+' decimal places for '+code+'.');
  if(kind!=='expense'&&kind!=='income'||basis!=='recorded'&&basis!=='estimated')throw fail('Choose expense or income and recorded or estimated.');
  if(typeof category!=='string'||category.trim().length>60||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(category))throw fail('Keep the optional category under 61 plain-text characters.');
  return {...base,fields:{date,currency:code,amountMinor,kind,basis,category:category.trim()}};
}
async function read(owner:string,student?:StudentGrant) {
  await currentLedger(owner,student);
  const raw=await keyGet(key(owner));
  const value:Contents=raw?JSON.parse(await unseal(raw,binding(owner,'entries'))):{entries:[],removed:[]};
  return {raw,value};
}
function view(contents:Contents) {
  const totals=new Map<LedgerCurrency,{currency:LedgerCurrency;recordedExpense:number;recordedIncome:number;estimatedExpense:number;estimatedIncome:number}>();
  const entries:LedgerEntry[]=contents.entries.map(entry=>{
    const total=totals.get(entry.currency)||{currency:entry.currency,recordedExpense:0,recordedIncome:0,estimatedExpense:0,estimatedIncome:0};
    const field=entry.basis==='recorded'?(entry.kind==='expense'?'recordedExpense':'recordedIncome'):(entry.kind==='expense'?'estimatedExpense':'estimatedIncome');
    total[field]+=entry.amountMinor;totals.set(entry.currency,total);
    return {id:entry.id,version:entry.version,date:entry.date,amountMinor:entry.amountMinor,currency:entry.currency,kind:entry.kind,basis:entry.basis,category:entry.category};
  });
  return {entries:entries.sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id)),totals:[...totals.values()].sort((a,b)=>a.currency.localeCompare(b.currency)),currencies};
}
export type SpendingLedger=ReturnType<typeof view>;
export async function spendingLedger(owner:string,student?:StudentGrant):Promise<SpendingLedger> {
  const {value}=await read(owner,student);await currentLedger(owner,student);return view(value);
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
      }else if(approval.operation==='edit'&&approval.fields)value.entries[index]={...approval.fields,id:approval.id,version:crypto.randomUUID(),lastReview:approval.reviewId};
      else throw conflict();
    }
    const encrypted=await seal(JSON.stringify(value),binding(owner,'entries'));
    await currentLedger(owner,student);
    const access=student?studentMutationGuard(student):{sql:" AND (SELECT value FROM keys WHERE key='owner')=?",bindings:[owner]};
    const result=await db().prepare("INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1"+access.sql+
      ' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE keys.value=?')
      .bind(key(owner),encrypted,now,...access.bindings,raw).run();
    if(result.meta.changes){await currentLedger(owner,student);return view(value);}
  }
  throw conflict();
}
