import {actionHash} from './actions-store';
import {verifiedAppointment} from './appointment-sandbox';
import {HttpError} from './auth';
import {db,get,seal,unseal,type Data,type RecordItem} from './store';
import {studentMutationGuard,type StudentGrant} from './student-workspace';
import {appointmentChanged,appointmentContext,appointmentRpc,appointmentUnavailable,currentSettings,identify,permit,slotQuote,validDay,validTime,type AppointmentContext} from './student-appointment-provider';

type Quote=NonNullable<Awaited<ReturnType<typeof slotQuote>>['quote']>;
type State='draft'|'cancelled'|'executing'|'unknown'|'failed'|'confirmed';
export type StudentAppointmentReview={id:string;revision:string;state:State;expires:number;quote:Quote;receipt:number|null};
const kind='student-test-appointment';
const aad=(g:StudentGrant,id:string,revision:string)=>g.scope+':appointment:'+id+':'+revision;
const invalid=()=>new HttpError(400,'Choose a supported test appointment action.');
const clock=(v:string)=>Date.parse(v.replace(' ','T')+'Z');
async function view(c:AppointmentContext,row:RecordItem):Promise<StudentAppointmentReview>{
 if(row.generation!==c.g.generation||row.fingerprint!==c.fingerprint)throw appointmentChanged();
 const quote:Quote=JSON.parse(await unseal(row.sealed,aad(c.g,row.id,row.revision)));
 return {id:row.id,revision:row.revision,state:row.state,expires:row.expires,quote,receipt:row.state==='confirmed'?row.receipt:null};
}
async function reviewRow(c:AppointmentContext,id:string){
 const row=await get(c.g.scope,kind,id);
 if(!row||row.generation!==c.g.generation||row.fingerprint!==c.fingerprint)throw appointmentChanged();
 return row;
}
async function response(c:AppointmentContext,id:string){
 const row=await view(c,await reviewRow(c,id));await permit(c);return row;
}
export async function studentAppointmentStatus(g:StudentGrant){
 const c=await appointmentContext(g);if(!c)return {configured:false,reviews:[]};
 const rows=await db().prepare("SELECT id,data FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.generation') IS ? AND json_extract(data,'$.fingerprint')=? ORDER BY updated_at DESC LIMIT 40")
  .bind(g.scope,kind,g.generation,c.fingerprint).all<{id:string;data:string}>();
 const reviews=await Promise.all(rows.results.map(r=>view(c,{...JSON.parse(r.data),id:r.id})));
 await permit(c);return {configured:true,reviews};
}
async function draft(c:AppointmentContext,date:string,time:string){
 const {quote}=await slotQuote(c,date,time);if(!quote)throw new HttpError(409,'This time is unavailable. Check times again.');
 const g=c.g,id=await actionHash(['student-appointment',g.scope,g.generation,c.fingerprint,date,time]);
 const prior=await get(g.scope,kind,id);
 if(prior&&['executing','unknown','confirmed'].includes(prior.state))return response(c,id);
 const revision=crypto.randomUUID(),expires=Math.min(Date.now()+600000,clock(quote.start)),sealed=await seal(JSON.stringify(quote),aad(g,id,revision));
 const data={generation:g.generation,fingerprint:c.fingerprint,revision,state:'draft',expires,sealed,staff:c.settings.providerId,start:clock(quote.start),end:clock(quote.end)};
 await permit(c);const guard=studentMutationGuard(g),now=Date.now();
 if(expires<=now)throw appointmentChanged();
 const write=prior
  ?db().prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.state') IN ('cancelled','failed','draft')"+guard.sql)
   .bind(JSON.stringify(data),now,g.scope,kind,id,prior.revision,...guard.bindings)
  :db().prepare("INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM records WHERE owner=? AND kind=? AND created_at>?)<30"+guard.sql)
   .bind(id,g.scope,kind,JSON.stringify(data),now,now,g.scope,kind,now-3600000,...guard.bindings);
 if(!(await write.run()).meta.changes)throw appointmentChanged();
 return response(c,id);
}
const fields='id,start,end,serviceId,providerId,customerId,notes,status';
async function settle(c:AppointmentContext,row:RecordItem,state:State,receipt:number|null=null){
 // Only settle the already claimed attempt; a revoked actor cannot read it in a later grant.
 await db().prepare("UPDATE records SET data=json_set(data,'$.state',?,'$.receipt',?),updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.generation') IS ? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.state') IN ('unknown','executing')")
  .bind(state,receipt,Date.now(),c.g.scope,kind,row.id,c.g.generation,row.revision).run();
}
async function declineDraft(c:AppointmentContext,row:RecordItem){
 await permit(c);const guard=studentMutationGuard(c.g);
 await db().prepare("UPDATE records SET data=json_set(data,'$.state','failed'),updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.state')='draft' AND json_extract(data,'$.revision')=?"+guard.sql)
  .bind(Date.now(),c.g.scope,kind,row.id,row.revision,...guard.bindings).run();
 return response(c,row.id);
}
async function confirm(c:AppointmentContext,row:RecordItem,review:StudentAppointmentReview){
 if(row.state!=='draft')return response(c,row.id);
 if(Date.now()>=review.expires)throw appointmentChanged();
 const q=review.quote,quote=(await slotQuote(c,q.start.slice(0,10),q.start.slice(11,16))).quote;
 if(JSON.stringify(q)!==JSON.stringify(quote))return declineDraft(c,row);
 // Single atomic interval admission across every student and service of the dedicated provider.
 // Staff identity deliberately excludes the bearer token, roster, incarnation and customer.
 // Unknown attempts retain the interval even after a restart, timeout or grant revocation.
 await permit(c);
 const guard=studentMutationGuard(c.g),now=Date.now();
 const claimed=await db().prepare("UPDATE records SET data=json_set(data,'$.state','executing'),updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.state')='draft' AND json_extract(data,'$.expires')>? AND NOT EXISTS(SELECT 1 FROM records other WHERE other.kind=? AND json_extract(other.data,'$.staff')=? AND json_extract(other.data,'$.state') IN ('executing','unknown','confirmed') AND json_extract(other.data,'$.start')<? AND json_extract(other.data,'$.end')>?)"+guard.sql)
  .bind(now,c.g.scope,kind,row.id,row.revision,now,kind,c.settings.providerId,row.end,row.start,...guard.bindings).run();
 if(!claimed.meta.changes){
  const current=await response(c,row.id);
  if(current.state!=='draft')return current;
  if(current.revision!==row.revision||Date.now()>=current.expires)throw appointmentChanged();
  return declineDraft(c,row);
 }
 const exact={...q,customerId:c.customerId,providerId:c.settings.providerId,serviceId:c.settings.serviceId};
 const body={start:q.start,end:q.end,serviceId:exact.serviceId,providerId:exact.providerId,customerId:c.customerId,status:'Booked',notes:'Oron appointment '+row.revision};
 let dispatched=false;
 try{
  const created=await appointmentRpc(c,'appointments',body,async()=>{
   await permit(c);
   if(Date.now()>=review.expires||!currentSettings(c))throw appointmentChanged();
   dispatched=true;
  });
  if(!verifiedAppointment(created,exact,row.revision))throw appointmentUnavailable();
  const receipt=await appointmentRpc(c,'appointments/'+created.id+'?fields='+fields);
  if(!verifiedAppointment(receipt,exact,row.revision,created.id))throw appointmentUnavailable();
  await settle(c,row,'confirmed',created.id);
 }catch{await settle(c,row,dispatched?'unknown':'failed');}
 return response(c,row.id);
}
async function check(c:AppointmentContext,row:RecordItem,review:StudentAppointmentReview){
 if(!['unknown','executing'].includes(row.state))return response(c,row.id);
 const exact={...review.quote,serviceId:c.settings.serviceId,providerId:c.settings.providerId,customerId:c.customerId};
 try{
  await identify(c);
  // Upstream ignores customer/date filters when its keyword search is used.
  const params=new URLSearchParams({date:exact.start.slice(0,10),providerId:String(exact.providerId),customerId:String(exact.customerId),serviceId:String(exact.serviceId),length:'51',fields});
  const rows=await appointmentRpc(c,'appointments?'+params);
  if(Array.isArray(rows)&&rows.length<=50&&rows.every(r=>r&&r.customerId===exact.customerId&&r.providerId===exact.providerId&&r.serviceId===exact.serviceId&&typeof r.start==='string'&&r.start.slice(0,10)===exact.start.slice(0,10))){
   const found=rows.filter(r=>r.notes==='Oron appointment '+row.revision);
   if(found.length===1&&verifiedAppointment(found[0],exact,row.revision)){
    const id=found[0].id;
    if(verifiedAppointment(await appointmentRpc(c,'appointments/'+id+'?fields='+fields),exact,row.revision,id))await settle(c,row,'confirmed',id);
   }
  }
 }catch{ /* An inconclusive read leaves the existing claim in place. */ }
 return response(c,row.id);
}
export async function studentAppointmentAction(g:StudentGrant,input:Data){
 const c=await appointmentContext(g);if(!c)throw appointmentChanged();
 if(!input||typeof input!=='object'||Array.isArray(input))throw invalid();
 const op=input.operation;
 if(op==='slots'||op==='review'){
  if(Object.keys(input).some(k=>!['operation','date',...(op==='review'?['time']:[])].includes(k))||!validDay(input.date)||op==='review'&&!validTime(input.time))throw invalid();
  if(op==='review')return draft(c,input.date,input.time);
  try{const result=await slotQuote(c,input.date);await permit(c);return {kind:'available',date:input.date,checkedAt:Date.now(),slots:result.available};}
  catch{await permit(c);return {kind:'unavailable',date:input.date,checkedAt:Date.now(),slots:[]};}
 }
 if(!['cancel','approve','check'].includes(op)||Object.keys(input).some(k=>!['operation','id','revision'].includes(k))||typeof input.id!=='string'||!/^[a-f0-9]{64}$/.test(input.id)||typeof input.revision!=='string')throw invalid();
 const row=await reviewRow(c,input.id);if(row.revision!==input.revision)throw appointmentChanged();
 const review=await view(c,row);
 if(op==='approve')return confirm(c,row,review);
 if(op==='check')return check(c,row,review);
 if(row.state==='draft'){
  await permit(c);const guard=studentMutationGuard(g);
  await db().prepare("UPDATE records SET data=json_set(data,'$.state','cancelled'),updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.state')='draft' AND json_extract(data,'$.revision')=?"+guard.sql)
   .bind(Date.now(),g.scope,kind,row.id,row.revision,...guard.bindings).run();
 }
 return response(c,row.id);
}
