import {HttpError} from './auth';
import {localDateTime} from './schedule-time';
import {parseLedgerMinor} from './spending-ledger-summary';
import {db,keyGet,seal,unseal,type Data} from './store';
import {studentGrantCurrent,studentLedgerEnabled,studentMutationGuard,type StudentGrant} from './student-workspace';

const scales={GBP:2,EUR:2,USD:2,JPY:0,KWD:3} as const;
type Currency=keyof typeof scales;
type Fields={name:string;amountMinor:number;currency:Currency;billingDate:string;cadence:'monthly'|'yearly'};
type Item=Fields&{id:string;version:string;status:'active'|'stopped';lastReview:string};
type Draft={action:'add'|'edit'|'stop';id:string;expectedVersion:string|null;fields:Fields|null;review:string;expires:number};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const key=(g:StudentGrant)=>'student-subscriptions:v1:'+g.scope;
const context=(g:StudentGrant)=>'student-subscriptions/v1/'+g.scope;
const reviewContext=(g:StudentGrant)=>context(g)+'/review/'+(g.generation??'initial');
const conflict=()=>new HttpError(409,'Your subscription or access changed. Review it again.');
const invalid=()=>new HttpError(400,'Choose valid subscription details.');
const publicItem=(item:Item)=>({id:item.id,version:item.version,status:item.status,name:item.name,amountMinor:item.amountMinor,currency:item.currency,billingDate:item.billingDate,cadence:item.cadence});
async function access(g:StudentGrant){if(!studentLedgerEnabled(g.actor)||!await studentGrantCurrent(g))throw new HttpError(404,'Student spending ledger unavailable.');}
async function read(g:StudentGrant){await access(g);const raw=await keyGet(key(g));return {raw,items:raw?JSON.parse(await unseal(raw,context(g))) as Item[]:[]};}
function validDate(value:unknown):value is string{
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value)||value<'1900-01-01'||value>'9999-12-31')return false;
 const n=Date.parse(value+'T00:00:00Z');return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===value;
}
function fieldsOf(input:unknown):Fields{
 if(!input||typeof input!=='object'||Array.isArray(input))throw invalid();
 const f=input as Data;
 if(Object.keys(f).some(k=>!['name','amount','currency','billingDate','cadence'].includes(k))||typeof f.name!=='string'||!f.name.trim()||f.name.trim().length>60||/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(f.name)||typeof f.currency!=='string'||!Object.hasOwn(scales,f.currency)||!validDate(f.billingDate)||!['monthly','yearly'].includes(f.cadence))throw invalid();
 const currency=f.currency as Currency,amountMinor=parseLedgerMinor(f.amount,scales[currency]);if(amountMinor===null)throw invalid();
 return {name:f.name.trim(),amountMinor,currency,billingDate:f.billingDate,cadence:f.cadence};
}
export async function reviewSubscription(g:StudentGrant,input:Data,now=Date.now()){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['operation','action','id','expectedVersion','fields'].includes(k))||!uuid(input.id)||!['add','edit','stop'].includes(input.action)||(input.action==='add'?input.expectedVersion!==null:!uuid(input.expectedVersion))||(input.action==='stop'&&input.fields!==undefined))throw invalid();
 const fields=input.action==='stop'?null:fieldsOf(input.fields),{items}=await read(g),old=items.find(i=>i.id===input.id);
 if(input.action==='add'?!!old:!old||old.status!=='active'||old.version!==input.expectedVersion)throw conflict();
 if(input.action==='add'&&items.length>=100)throw new HttpError(400,'You can keep up to 100 subscriptions.');
 const draft:Draft={action:input.action,id:input.id,expectedVersion:input.expectedVersion,fields,review:crypto.randomUUID(),expires:now+900_000};
 const token=await seal(JSON.stringify(draft),reviewContext(g));await access(g);
 const item=input.action==='stop'?publicItem(old!):{id:input.id,...fields};
 return {action:draft.action,item,token};
}
export async function confirmSubscription(g:StudentGrant,input:Data,now=Date.now()){
 await access(g);if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['operation','confirmed','token'].includes(k))||input.confirmed!==true||typeof input.token!=='string'||input.token.length>5000)throw invalid();
 let draft:Draft;try{draft=JSON.parse(await unseal(input.token,reviewContext(g)));}catch{throw conflict();}
 if(!draft||!uuid(draft.id)||!uuid(draft.review)||!Number.isFinite(draft.expires)||draft.expires<=now)throw conflict();
 for(let n=0;n<4;n++){
  const {raw,items}=await read(g),index=items.findIndex(i=>i.id===draft.id),old=items[index];
  if(old?.lastReview===draft.review){await access(g);return {saved:true};}
  if(draft.action==='add'){
   if(old||!draft.fields||items.length>=100)throw conflict();
   items.push({...draft.fields,id:draft.id,version:crypto.randomUUID(),status:'active',lastReview:draft.review});
  }else{
   if(!old||old.status!=='active'||old.version!==draft.expectedVersion)throw conflict();
   if(draft.action==='stop')items[index]={...old,status:'stopped',version:crypto.randomUUID(),lastReview:draft.review};
   else if(draft.action==='edit'&&draft.fields)items[index]={...draft.fields,id:draft.id,status:'active',version:crypto.randomUUID(),lastReview:draft.review};
   else throw conflict();
  }
  const encrypted=await seal(JSON.stringify(items),context(g));await access(g);const guard=studentMutationGuard(g);
  const result=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1'+guard.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE keys.value IS ?')
   .bind(key(g),encrypted,now,...guard.bindings,raw).run();
  if(result.meta.changes){await access(g);return {saved:true};}
 }
 throw conflict();
}
export async function studentSubscriptions(g:StudentGrant,month:string|null,now=Date.now()){
 const asOf=localDateTime(now,'Europe/London').date,period=month??asOf.slice(0,7);
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)||period<'1900-01'||period>'9999-12')throw invalid();
 const {items}=await read(g),year=Number(period.slice(0,4)),mon=Number(period.slice(5)),totals=new Map<Currency,number>();
 const occurrences=items.flatMap(item=>{
  if(item.status!=='active'||period<item.billingDate.slice(0,7)||(item.cadence==='yearly'&&mon!==Number(item.billingDate.slice(5,7))))return [];
  const day=Math.min(Number(item.billingDate.slice(8,10)),new Date(Date.UTC(year,mon,0)).getUTCDate());
  const date=period+'-'+String(day).padStart(2,'0');if(date<asOf||date<item.billingDate)return [];
  totals.set(item.currency,(totals.get(item.currency)??0)+item.amountMinor);
  return [{id:item.id,date,name:item.name,currency:item.currency,amountMinor:item.amountMinor}];
 }).sort((a,b)=>a.date.localeCompare(b.date)||a.name.localeCompare(b.name));
 await access(g);
 return {month:period,asOf,items:items.map(publicItem),occurrences,totals:[...totals].sort(([a],[b])=>a.localeCompare(b)).map(([currency,amountMinor])=>({currency,amountMinor}))};
}
