import {HttpError} from './auth';
import {exactReminderTime} from './commitment-conversation';
import {validClockTime,validTimeZone} from './schedule-time';
import {carryBillReceipts,studentBillId,studentBillKind,studentBillSource,type LedgerEntry} from './spending-ledger';
import {db,get,seal,unseal,type Data,type RecordItem} from './store';
import {studentDeliveryBinding,studentDeliveryGuard} from './student-telegram';
import {studentGrantCurrent,studentLedgerGrantEnabled,studentLedgerReviewContext,studentMutationGuard,type StudentGrant} from './student-workspace';

export const billMessage='You have a private bill reminder in Oron.';
type Times={dueDate:string;dueTime:string;remindDate:string;remindTime:string;timeZone:string;remindAt:number;dueAt:number};
type Proposal={action:'save'|'stop';entryId:string;entryVersion:string;previous:string|null;generation:string|null;review:string;expires:number;times:Times|null;channel:string|null};
export type BillReview={action:Proposal['action'];source:LedgerEntry;times:Times|null;chatSuffix:string|null;message:string|null;token:string};
export type BillView={entryId:string;version:string;status:string;reason?:string;timing?:'Upcoming'|'Reminder due'|'Bill due time reached';previousReceipt?:{status:string;messageId?:number};times?:Times;telegram?:boolean;receipt?:{status:string;messageId?:number};readyAt?:number|null};
const stale=()=>new HttpError(409,'The entry, reminder, or private chat changed. Open the ledger and review it again.');
const aad=(g:StudentGrant)=>g.scope+':bill-reminder:';
async function allowed(g:StudentGrant){
 if(!studentLedgerGrantEnabled(g)||!await studentGrantCurrent(g))throw new HttpError(404,'Student bill reminders unavailable.');
}
function instant(date:unknown,time:unknown,zone:string,now:number){
 if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!validClockTime(time))throw new HttpError(400,'Choose an exact local date and time.');
 const at=exactReminderTime(date,time,zone,now);if(typeof at==='string')throw new HttpError(400,at);
 return at;
}
export async function billTimes(g:StudentGrant,row:RecordItem):Promise<Times>{
 return JSON.parse(await unseal(row.payload,aad(g)+row.id));
}
export async function studentBills(g:StudentGrant,now=Date.now()):Promise<BillView[]>{
 await allowed(g);
 const rows=await db().prepare("SELECT id,data FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.generation') IS ? ORDER BY (json_extract(data,'$.status')='active') DESC,updated_at DESC LIMIT 520")
  .bind(g.scope,studentBillKind,g.generation).all<{id:string;data:string}>();
 return Promise.all(rows.results.map(async r=>{
  const row=JSON.parse(r.data);
  const prior=row.previousReceipt,settled=row.billSettlement;
  const previous=settled&&settled.attemptId!==row.telegram?.latest?.attemptId?settled:prior;
  const base={entryId:row.entryId,version:row.version,status:row.status,...(previous?{previousReceipt:{status:previous.status,...(previous.messageId?{messageId:previous.messageId}:{})}}:{})};
  if(row.status!=='active')return {...base,reason:row.reason};
  const latest=row.telegram?.latest;
  const times=await billTimes(g,{...row,id:r.id});
  const timing=now>=times.dueAt?'Bill due time reached':now>=times.remindAt?'Reminder due':'Upcoming';
  return {...base,times,timing,telegram:!!row.telegram?.enabled,readyAt:row.telegram?.readyAt??null,
   ...(latest?{receipt:{status:latest.status,...(latest.messageId?{messageId:latest.messageId}:{})}}:{})};
 }));
}
export async function reviewStudentBill(g:StudentGrant,input:Data,now=Date.now()):Promise<BillReview>{
 await allowed(g);
 const {entryId,entryVersion,action,expectedVersion}=input;
 if(typeof entryId!=='string'||typeof entryVersion!=='string'||!['save','stop'].includes(action)||
  !(expectedVersion===null||typeof expectedVersion==='string'))throw new HttpError(400,'Choose one of your saved expenses.');
 const source=await studentBillSource(g,entryId,entryVersion),id=studentBillId(g.scope,entryId),old=await get(g.scope,studentBillKind,id);
 const visible=old&&old.generation===g.generation?old:null;
 if((visible?.version??null)!==expectedVersion||action==='stop'&&visible?.status!=='active')throw stale();
 let times:Times|null=null;
 if(action==='save'){
  const {dueDate,dueTime,remindDate,remindTime,timeZone,telegram}=input;
  if(!validTimeZone(timeZone)||typeof telegram!=='boolean')throw new HttpError(400,'Choose a time zone and reminder destination.');
  const dueAt=instant(dueDate,dueTime,timeZone,now),remindAt=instant(remindDate,remindTime,timeZone,now);
  if(remindAt>dueAt)throw new HttpError(400,'Choose a reminder time on or before the bill is due.');
  times={dueDate,dueTime,remindDate,remindTime,timeZone,dueAt,remindAt};
 }else times=await billTimes(g,visible!);
 const chat=action==='save'&&input.telegram?await studentDeliveryBinding(g):null;
 if(action==='save'&&input.telegram&&!chat)throw new HttpError(409,'Connect your own private Telegram first or choose workspace only.');
 const review=crypto.randomUUID(),previous=old?.version??null,guard=studentMutationGuard(g);
 const draft:Proposal={action,entryId,entryVersion,previous,generation:g.generation,review,expires:now+600000,times,channel:chat?.version??null};
 const saved=await db().prepare("INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT json_extract(data,'$.version') FROM records WHERE owner=? AND kind=? AND id=?) IS ?"+source.guard.sql+guard.sql+" ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
  .bind(aad(g)+entryId,review,now,g.scope,studentBillKind,id,previous,...source.guard.bindings,...guard.bindings).run();
 if(!saved.meta.changes)throw stale();
 return {action,source:source.entry,times,chatSuffix:chat?.chatId.slice(-4)??null,message:chat?billMessage:null,token:await seal(JSON.stringify(draft),studentLedgerReviewContext(g,aad(g)+'review'))};
}
export async function confirmStudentBill(g:StudentGrant,input:Data,now=Date.now()){
 await allowed(g);let p:Proposal;
 try{if(input.confirmed!==true||typeof input.token!=='string'||input.token.length>8000)throw stale();p=JSON.parse(await unseal(input.token,studentLedgerReviewContext(g,aad(g)+'review')));}catch{throw stale();}
 if(p.generation!==g.generation)throw stale();
 const id=studentBillId(g.scope,p.entryId);
 for(let tries=0;tries<3;tries++){
  const old=await get(g.scope,studentBillKind,id);
  if(old?.lastReview===p.review&&old.generation===g.generation)return {saved:true};
  if(p.expires<=now||(old?.version??null)!==p.previous||p.action==='save'&&(!p.times||p.times.remindAt<=now))throw stale();
  const source=await studentBillSource(g,p.entryId,p.entryVersion);
  const binding=p.channel?await studentDeliveryBinding(g):null;
  if(p.channel&&binding?.version!==p.channel)throw stale();
  const guard=binding?studentDeliveryGuard(g,binding):studentMutationGuard(g),version=crypto.randomUUID();
  const data={entryId:p.entryId,entryVersion:p.entryVersion,version,lastReview:p.review,generation:g.generation,...(p.action==='stop'?{status:'stopped',reason:'Stopped by you'}:
   {status:'active',payload:await seal(JSON.stringify(p.times),aad(g)+id),telegram:binding?{enabled:true,bindingVersion:binding.version,dueAt:p.times!.remindAt,readyAt:p.times!.remindAt,attempts:0}:null})};
  const writeAt=Math.max(now,Date.now());
  if(p.expires<=writeAt||p.action==='save'&&p.times!.remindAt<=writeAt)throw stale();
  const updated=await db().prepare("INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE ?>round(unixepoch('subsec')*1000) AND (SELECT value FROM keys WHERE key=?)=? AND (SELECT json_extract(data,'$.version') FROM records WHERE owner=? AND kind=? AND id=?) IS ?"+source.guard.sql+guard.sql+" ON CONFLICT(id) DO UPDATE SET data=CASE WHEN json_extract(records.data,'$.generation') IS json_extract(excluded.data,'$.generation') THEN "+carryBillReceipts('excluded.data','records.data')+" ELSE excluded.data END,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind=excluded.kind")
   .bind(id,g.scope,studentBillKind,JSON.stringify(data),now,now,Math.min(p.expires,p.action==='save'?p.times!.remindAt:p.expires),aad(g)+p.entryId,p.review,g.scope,studentBillKind,id,p.previous,...source.guard.bindings,...guard.bindings).run();
  if(updated.meta.changes)return {saved:true};
 }
 throw stale();
}
