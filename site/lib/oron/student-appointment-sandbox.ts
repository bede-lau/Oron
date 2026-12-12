import {actionHash} from './actions-store';
import {verifiedAppointment} from './appointment-sandbox';
import {HttpError} from './auth';
import {db,get,seal,unseal,type Data,type RecordItem} from './store';
import {studentMutationGuard,type StudentGrant} from './student-workspace';
import {appointmentAfterCancellation,appointmentCancellationEnabled,appointmentChanged,appointmentContext,appointmentDelete,appointmentFingerprintForGeneration,appointmentRpc,appointmentUpdate,appointmentUnavailable,currentSettings,identify,permit,slotQuote,validDay,validTime,type AppointmentContext} from './student-appointment-provider';

type Quote=NonNullable<Awaited<ReturnType<typeof slotQuote>>['quote']>;
type State='draft'|'cancelled'|'executing'|'unknown'|'failed'|'confirmed';
type Reschedule={version:string;state:'draft'|'executing'|'unknown'|'verified'|'failed';expires:number;quote:Quote;previous:Quote};
type Cancellation={version:string;state:'draft'|'executing'|'unknown'|'verified'|'failed';expires:number;checkedAt?:number};
export type StudentAppointmentReview={id:string;revision:string;state:State;expires:number;quote:Quote;receipt:number|null;reschedule?:Reschedule;cancellation?:Cancellation};
const kind='student-test-appointment';
const aad=(g:StudentGrant,id:string,revision:string)=>g.scope+':appointment:'+id+':'+revision;
const invalid=()=>new HttpError(400,'Choose a supported test appointment action.');
const clock=(v:string)=>Date.parse(v.replace(' ','T')+'Z');
const pendingChange=(state:unknown)=>state==='draft'||state==='executing'||state==='unknown';
const providerRevision=(row:RecordItem)=>typeof row.providerRevision==='string'&&row.providerRevision.length<=100?row.providerRevision:row.revision;
type RecoveryCandidate=RecordItem&{sourceData:string};
async function recoveryCandidates(c:AppointmentContext):Promise<RecoveryCandidate[]>{
 const now=Date.now();
 const rows=await db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.state')='confirmed' AND json_extract(data,'$.start')>? AND json_extract(data,'$.generation') IS NOT ? ORDER BY updated_at DESC LIMIT 4")
  .bind(c.g.scope,kind,now,c.g.generation).all<{id:string;data:string;created_at:number;updated_at:number}>();
 const candidates=(rows.results??[]).flatMap(row=>{try{return [{...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at,sourceData:row.data} as RecoveryCandidate];}catch{return [];}});
 const eligible:RecoveryCandidate[]=[];
 for(const row of candidates){
  const terminalChange=(value:Data|undefined)=>value===undefined||value.state==='verified'||value.state==='failed';
  if(row.state!=='confirmed'||row.generation===c.g.generation||!Number.isSafeInteger(row.receipt)||row.receipt<=0||!Number.isSafeInteger(row.start)||row.start<=now||!Number.isSafeInteger(row.end)||row.end<=row.start||typeof row.revision!=='string'||!row.revision||row.revision.length>100||typeof row.sealed!=='string'||!row.sealed||!row.fingerprint||pendingChange(row.reschedule?.state)||pendingChange(row.cancellation?.state)||row.cancellation?.state==='verified'||!terminalChange(row.reschedule)||!terminalChange(row.cancellation)||row.reschedule&&typeof row.reschedule.sealed!=='string')continue;
  if(row.fingerprint!==await appointmentFingerprintForGeneration(c,row.generation))continue;
  eligible.push(row);
 }
 return eligible;
}
async function recoverConfirmed(c:AppointmentContext){
 const candidates=await recoveryCandidates(c);
 if(!candidates.length)return studentAppointmentStatus(c.g);
 await identify(c);
 for(const row of candidates){
  let quote:Quote;
  try{quote=JSON.parse(await unseal(row.sealed,aad(c.g,row.id,row.revision))) as Quote;}catch{continue;}
  const sourceRevision=providerRevision(row);
  if(!quote||typeof quote!=='object'||typeof quote.start!=='string'||typeof quote.end!=='string'||!Number.isFinite(clock(quote.start))||!Number.isFinite(clock(quote.end))||typeof sourceRevision!=='string'||!sourceRevision||quote.price!==0||quote.merchant!==c.settings.merchant||quote.terms!==c.settings.terms||clock(quote.start)!==row.start||clock(quote.end)!==row.end)continue;
  const exact={...quote,customerId:c.customerId,providerId:c.settings.providerId,serviceId:c.settings.serviceId};
  let receipt:unknown;
  try{receipt=await appointmentRpc(c,'appointments/'+row.receipt+'?fields='+fields);}catch{await permit(c);continue;}
  await permit(c);
  if(!receipt||typeof receipt!=='object'||Array.isArray(receipt)||!verifiedAppointment(receipt as Data,exact,sourceRevision,row.receipt))continue;
  const revision=crypto.randomUUID(),sealed=await seal(JSON.stringify(quote),aad(c.g,row.id,revision));
  const data:Data={...JSON.parse(row.sourceData),generation:c.g.generation,fingerprint:c.fingerprint,revision,providerRevision:sourceRevision,sealed};
  if(row.reschedule){
   let detail:string;
   try{detail=await unseal(row.reschedule.sealed,aad(c.g,row.id,row.revision)+':reschedule:'+row.reschedule.version);}catch{continue;}
   data.reschedule={...row.reschedule,sealed:await seal(detail,aad(c.g,row.id,revision)+':reschedule:'+row.reschedule.version)};
  }
  await permit(c);
  const guard=studentMutationGuard(c.g),now=Date.now();
  await db().prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND data=? AND json_extract(data,'$.start')>?"+guard.sql)
   .bind(JSON.stringify(data),now,c.g.scope,kind,row.id,row.sourceData,now,...guard.bindings).run();
  return studentAppointmentStatus(c.g);
 }
 throw new HttpError(409,'No previous appointment matched this provider and synthetic customer. The saved appointment was left unchanged.');
}
const noCancellation=" AND COALESCE(json_extract(data,'$.cancellation.state'),'') NOT IN ('draft','executing','unknown')";
const noReschedule=" AND COALESCE(json_extract(data,'$.reschedule.state'),'') NOT IN ('draft','executing','unknown')";
async function view(c:AppointmentContext,row:RecordItem):Promise<StudentAppointmentReview>{
 if(row.generation!==c.g.generation||row.fingerprint!==c.fingerprint)throw appointmentChanged();
 const quote:Quote=JSON.parse(await unseal(row.sealed,aad(c.g,row.id,row.revision)));
 const r=row.reschedule;let reschedule:Reschedule|undefined;
 if(r){const detail=JSON.parse(await unseal(r.sealed,aad(c.g,row.id,row.revision)+':reschedule:'+r.version));reschedule={version:r.version,state:r.state,expires:r.expires,...detail};}
 const candidate=row.cancellation;
 const cancellation:Cancellation|undefined=candidate?{version:candidate.version,state:candidate.state,expires:candidate.expires,...(Number.isFinite(candidate.checkedAt)?{checkedAt:candidate.checkedAt}:{})}:undefined;
 return {id:row.id,revision:row.revision,state:row.state,expires:row.expires,quote,receipt:row.state==='confirmed'||cancellation?.state==='verified'?row.receipt:null,...(reschedule?{reschedule}:{}),...(cancellation?{cancellation}:{})};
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
 const recoveryAvailable=(await recoveryCandidates(c)).length>0;
 await permit(c);return {configured:true,reviews,...(appointmentCancellationEnabled(c)?{cancellationEnabled:true as const}:{}),...(recoveryAvailable?{recoveryAvailable:true as const}:{})};
}
const historical=(row:RecordItem|null,quotedStart:number)=>!!row&&(row.cancellation?.state==='verified'||row.state==='confirmed'&&row.start!==quotedStart);
async function draft(c:AppointmentContext,date:string,time:string){
 const {quote}=await slotQuote(c,date,time);if(!quote)throw new HttpError(409,'This time is unavailable. Check times again.');
 const g=c.g;let id=await actionHash(['student-appointment',g.scope,g.generation,c.fingerprint,date,time]);
 let prior=await get(g.scope,kind,id);
 // Preserve the history when a booking moved or was cancelled, even if the same slot is booked again.
 const start=clock(quote.start);
 for(let n=0;prior&&historical(prior,start)&&n<30;n++){id=await actionHash(['student-appointment-successor',id,prior.revision]);prior=await get(g.scope,kind,id);}
 if(historical(prior,start))throw appointmentChanged();
 if(prior&&['executing','unknown','confirmed'].includes(prior.state))return response(c,id);
 const revision=crypto.randomUUID(),expires=Math.min(Date.now()+600000,clock(quote.start)),sealed=await seal(JSON.stringify(quote),aad(g,id,revision));
 const data={generation:g.generation,fingerprint:c.fingerprint,revision,providerRevision:revision,state:'draft',expires,sealed,staff:c.settings.providerId,start:clock(quote.start),end:clock(quote.end)};
 await permit(c);const guard=studentMutationGuard(g),now=Date.now();
 if(expires<=now)throw appointmentChanged();
 const write=prior
  ?db().prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.state') IN ('cancelled','failed','draft') AND COALESCE(json_extract(data,'$.cancellation.state'),'')<>'verified'"+guard.sql)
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
 const claimed=await db().prepare("UPDATE records SET data=json_set(data,'$.state','executing'),updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.state')='draft' AND json_extract(data,'$.expires')>? AND NOT EXISTS(SELECT 1 FROM records other WHERE other.kind=? AND json_extract(other.data,'$.staff')=? AND json_extract(other.data,'$.state') IN ('executing','unknown','confirmed') AND ((json_extract(other.data,'$.start')<? AND json_extract(other.data,'$.end')>?) OR (json_extract(other.data,'$.reschedule.state') IN ('executing','unknown') AND json_extract(other.data,'$.reschedule.start')<? AND json_extract(other.data,'$.reschedule.end')>?)))"+guard.sql)
  .bind(now,c.g.scope,kind,row.id,row.revision,now,kind,c.settings.providerId,row.end,row.start,row.end,row.start,...guard.bindings).run();
 if(!claimed.meta.changes){
  const current=await response(c,row.id);
  if(current.state!=='draft')return current;
  if(current.revision!==row.revision||Date.now()>=current.expires)throw appointmentChanged();
  return declineDraft(c,row);
 }
 const exact={...q,customerId:c.customerId,providerId:c.settings.providerId,serviceId:c.settings.serviceId};
 const sourceRevision=providerRevision(row),body={start:q.start,end:q.end,serviceId:exact.serviceId,providerId:exact.providerId,customerId:c.customerId,status:'Booked',notes:'Oron appointment '+sourceRevision};
 let dispatched=false;
 try{
  const created=await appointmentRpc(c,'appointments',body,async()=>{
   await permit(c);
   if(Date.now()>=review.expires||!currentSettings(c))throw appointmentChanged();
   dispatched=true;
  });
  if(!verifiedAppointment(created,exact,sourceRevision))throw appointmentUnavailable();
  const receipt=await appointmentRpc(c,'appointments/'+created.id+'?fields='+fields);
  if(!verifiedAppointment(receipt,exact,sourceRevision,created.id))throw appointmentUnavailable();
  await settle(c,row,'confirmed',created.id);
 }catch{await settle(c,row,dispatched?'unknown':'failed');}
 return response(c,row.id);
}
async function check(c:AppointmentContext,row:RecordItem,review:StudentAppointmentReview){
 if(!['unknown','executing'].includes(row.state))return response(c,row.id);
 const exact={...review.quote,serviceId:c.settings.serviceId,providerId:c.settings.providerId,customerId:c.customerId},sourceRevision=providerRevision(row);
 try{
  await identify(c);
  // Upstream ignores customer/date filters when its keyword search is used.
  const params=new URLSearchParams({date:exact.start.slice(0,10),providerId:String(exact.providerId),customerId:String(exact.customerId),serviceId:String(exact.serviceId),length:'51',fields});
  const rows=await appointmentRpc(c,'appointments?'+params);
  if(Array.isArray(rows)&&rows.length<=50&&rows.every(r=>r&&r.customerId===exact.customerId&&r.providerId===exact.providerId&&r.serviceId===exact.serviceId&&typeof r.start==='string'&&r.start.slice(0,10)===exact.start.slice(0,10))){
   const found=rows.filter(r=>r.notes==='Oron appointment '+sourceRevision);
   if(found.length===1&&verifiedAppointment(found[0],exact,sourceRevision)){
    const id=found[0].id;
    if(verifiedAppointment(await appointmentRpc(c,'appointments/'+id+'?fields='+fields),exact,sourceRevision,id))await settle(c,row,'confirmed',id);
   }
  }
 }catch{ /* An inconclusive read leaves the existing claim in place. */ }
 return response(c,row.id);
}
async function rescheduleReview(c:AppointmentContext,row:RecordItem,review:StudentAppointmentReview,date:string,time:string){
 if(row.state!=='confirmed'||!Number.isSafeInteger(row.receipt)||clock(review.quote.start)<=Date.now()||['executing','unknown'].includes(row.reschedule?.state)||pendingChange(row.cancellation?.state))throw appointmentChanged();
 await identify(c);const old={...review.quote,customerId:c.customerId,providerId:c.settings.providerId,serviceId:c.settings.serviceId};
 if(!verifiedAppointment(await appointmentRpc(c,'appointments/'+row.receipt+'?fields='+fields),old,providerRevision(row),row.receipt))throw appointmentChanged();
 const quote=(await slotQuote(c,date,time)).quote;if(!quote||clock(quote.start)<clock(review.quote.end)&&clock(quote.end)>clock(review.quote.start))throw appointmentChanged();
 if(['merchant','terms','customer','staff','service','price'].some(k=>quote[k as keyof Quote]!==review.quote[k as keyof Quote]))throw appointmentChanged();
 const version=crypto.randomUUID(),expires=Math.min(Date.now()+600000,clock(quote.start),clock(review.quote.start));
 const sealed=await seal(JSON.stringify({quote,previous:review.quote}),aad(c.g,row.id,row.revision)+':reschedule:'+version),guard=studentMutationGuard(c.g);
 await permit(c);const result=await db().prepare("UPDATE records SET data=json_set(data,'$.reschedule',json(?)),updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.state')='confirmed' AND json_extract(data,'$.receipt')=? AND json_extract(data,'$.sealed')=? AND json_extract(data,'$.start')=? AND json_extract(data,'$.end')=? AND COALESCE(json_extract(data,'$.reschedule.state'),'') NOT IN ('executing','unknown')"+noCancellation+guard.sql)
  .bind(JSON.stringify({version,state:'draft',expires,sealed,start:clock(quote.start),end:clock(quote.end)}),Date.now(),c.g.scope,kind,row.id,row.revision,row.receipt,row.sealed,row.start,row.end,...guard.bindings).run();
 if(!result.meta.changes)throw appointmentChanged();return response(c,row.id);
}
async function settleReschedule(c:AppointmentContext,row:RecordItem,r:Reschedule,state:'unknown'|'failed'|'verified'){
 const sealed=state==='verified'?await seal(JSON.stringify(r.quote),aad(c.g,row.id,row.revision)):row.sealed;
 await db().prepare("UPDATE records SET data=json_set(data,'$.reschedule.state',?,'$.sealed',?,'$.start',?,'$.end',?),updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.generation') IS ? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.reschedule.version')=? AND json_extract(data,'$.reschedule.state') IN ('executing','unknown')")
  .bind(state,sealed,state==='verified'?clock(r.quote.start):row.start,state==='verified'?clock(r.quote.end):row.end,Date.now(),c.g.scope,kind,row.id,c.g.generation,row.revision,r.version).run();
}
async function checkReschedule(c:AppointmentContext,row:RecordItem,review:StudentAppointmentReview){
 const r=review.reschedule!;if(!['executing','unknown'].includes(r.state))return response(c,row.id);
 try{await identify(c);const exact={...r.quote,customerId:c.customerId,providerId:c.settings.providerId,serviceId:c.settings.serviceId};
  if(verifiedAppointment(await appointmentRpc(c,'appointments/'+row.receipt+'?fields='+fields),exact,providerRevision(row),row.receipt))await settleReschedule(c,row,r,'verified');
 }catch{/* The original request may still complete: retain both interval claims. */}
 return response(c,row.id);
}
async function approveReschedule(c:AppointmentContext,row:RecordItem,review:StudentAppointmentReview){
 const r=review.reschedule!;if(r.state!=='draft')return response(c,row.id);
 if(Date.now()>=r.expires||pendingChange(row.cancellation?.state))throw appointmentChanged();
 await identify(c);const old={...r.previous,customerId:c.customerId,providerId:c.settings.providerId,serviceId:c.settings.serviceId};
 if(!verifiedAppointment(await appointmentRpc(c,'appointments/'+row.receipt+'?fields='+fields),old,providerRevision(row),row.receipt))throw appointmentChanged();
 const current=(await slotQuote(c,r.quote.start.slice(0,10),r.quote.start.slice(11,16))).quote;
 if(JSON.stringify(current)!==JSON.stringify(r.quote))throw appointmentChanged();
 await permit(c);const guard=studentMutationGuard(c.g),now=Date.now();
 const claim=await db().prepare("UPDATE records SET data=json_set(data,'$.reschedule.state','executing'),updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.state')='confirmed' AND json_extract(data,'$.receipt')=? AND json_extract(data,'$.reschedule.version')=? AND json_extract(data,'$.reschedule.state')='draft' AND json_extract(data,'$.reschedule.expires')>? AND NOT EXISTS(SELECT 1 FROM records other WHERE other.kind=? AND other.id<>? AND json_extract(other.data,'$.staff')=? AND json_extract(other.data,'$.state') IN ('executing','unknown','confirmed') AND ((json_extract(other.data,'$.start')<? AND json_extract(other.data,'$.end')>?) OR (json_extract(other.data,'$.reschedule.state') IN ('executing','unknown') AND json_extract(other.data,'$.reschedule.start')<? AND json_extract(other.data,'$.reschedule.end')>?)))"+noCancellation+guard.sql)
  .bind(now,c.g.scope,kind,row.id,row.revision,row.receipt,r.version,now,kind,row.id,c.settings.providerId,clock(r.quote.end),clock(r.quote.start),clock(r.quote.end),clock(r.quote.start),...guard.bindings).run();
 if(!claim.meta.changes){const latest=await response(c,row.id);if(latest.reschedule?.version===r.version&&latest.reschedule.state!=='draft')return latest;throw appointmentChanged();}
 const exact={...r.quote,customerId:c.customerId,providerId:c.settings.providerId,serviceId:c.settings.serviceId};
 const sourceRevision=providerRevision(row),body={start:r.quote.start,end:r.quote.end,serviceId:exact.serviceId,providerId:exact.providerId,customerId:c.customerId,status:'Booked',notes:'Oron appointment '+sourceRevision};let dispatched=false;
 try{const updated=await appointmentUpdate(c,row.receipt,body,async()=>{await permit(c);if(Date.now()>=r.expires||!currentSettings(c))throw appointmentChanged();dispatched=true;});
  if(!verifiedAppointment(updated,exact,sourceRevision,row.receipt))throw appointmentUnavailable();
  if(!verifiedAppointment(await appointmentRpc(c,'appointments/'+row.receipt+'?fields='+fields),exact,sourceRevision,row.receipt))throw appointmentUnavailable();
  await settleReschedule(c,row,r,'verified');
 }catch{await settleReschedule(c,row,r,dispatched?'unknown':'failed');}
 return response(c,row.id);
}

const confirmedBooking=" WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.generation') IS ? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.state')='confirmed' AND json_extract(data,'$.receipt')=? AND json_extract(data,'$.sealed')=? AND json_extract(data,'$.start')=? AND json_extract(data,'$.end')=?";
const bookingPins=(c:AppointmentContext,row:RecordItem)=>[c.g.scope,kind,row.id,c.g.generation,row.revision,row.receipt,row.sealed,row.start,row.end];
function exactBooking(c:AppointmentContext,row:RecordItem,review:StudentAppointmentReview,provider:unknown){
 const q={...review.quote,customerId:c.customerId,providerId:c.settings.providerId,serviceId:c.settings.serviceId};
 return provider!==null&&typeof provider==='object'&&!Array.isArray(provider)&&verifiedAppointment(provider as Data,q,providerRevision(row),row.receipt);
}
async function reviewCancellation(c:AppointmentContext,row:RecordItem,review:StudentAppointmentReview){
 if(!appointmentCancellationEnabled(c)||row.state!=='confirmed'||!Number.isSafeInteger(row.receipt)||row.start<=Date.now()||pendingChange(row.reschedule?.state)||['executing','unknown'].includes(row.cancellation?.state))throw appointmentChanged();
 await identify(c);
 if(!exactBooking(c,row,review,await appointmentRpc(c,'appointments/'+row.receipt+'?fields='+fields)))throw appointmentChanged();
 await permit(c);const now=Date.now(),guard=studentMutationGuard(c.g);
 const cancellation:Cancellation={state:'draft',version:crypto.randomUUID(),expires:Math.min(now+600_000,row.start)};
 if(cancellation.expires<=now||!appointmentCancellationEnabled(c))throw appointmentChanged();
 const saved=await db().prepare("UPDATE records SET data=json_set(data,'$.cancellation',json(?)),updated_at=?"+confirmedBooking+noReschedule+" AND COALESCE(json_extract(data,'$.cancellation.state'),'') NOT IN ('executing','unknown')"+guard.sql)
  .bind(JSON.stringify(cancellation),now,...bookingPins(c,row),...guard.bindings).run();
 if(!saved.meta.changes)throw appointmentChanged();return response(c,row.id);
}
async function settleCancellation(c:AppointmentContext,row:RecordItem,version:string,state:'verified'|'unknown'|'failed',checkedAt:number|null=null){
 const now=Date.now();
 await db().prepare("UPDATE records SET data=json_set(data,'$.state',?,'$.cancellation.state',?,'$.cancellation.checkedAt',?),updated_at=?"+confirmedBooking+" AND json_extract(data,'$.cancellation.version')=? AND json_extract(data,'$.cancellation.state') IN ('executing','unknown')")
  .bind(state==='verified'?'cancelled':'confirmed',state,checkedAt,now,...bookingPins(c,row),version).run();
}
async function checkCancellation(c:AppointmentContext,row:RecordItem,review:StudentAppointmentReview){
 const cancellation=review.cancellation!;
 if(!['executing','unknown'].includes(cancellation.state))return response(c,row.id);
 try{
  await identify(c);
  if((await appointmentAfterCancellation(c,row.receipt,fields)).kind==='absent')await settleCancellation(c,row,cancellation.version,'verified',Date.now());
 }catch{/* An inconclusive read retains the booking and its interval. */}
 return response(c,row.id);
}
async function approveCancellation(c:AppointmentContext,row:RecordItem,review:StudentAppointmentReview){
 const cancellation=review.cancellation!;
 if(cancellation.state!=='draft')return response(c,row.id);
 if(!appointmentCancellationEnabled(c)||cancellation.expires<=Date.now()||pendingChange(row.reschedule?.state))throw appointmentChanged();
 try{
  await identify(c);
  if(!exactBooking(c,row,review,await appointmentRpc(c,'appointments/'+row.receipt+'?fields='+fields)))throw appointmentChanged();
 }catch(error){
  const latest=await response(c,row.id);
  if(latest.cancellation?.version===cancellation.version&&latest.cancellation.state!=='draft')return latest;
  throw error;
 }
 await permit(c);const guard=studentMutationGuard(c.g),now=Date.now(),pins=bookingPins(c,row);
 const current=" AND json_extract(data,'$.cancellation.version')=? AND json_extract(data,'$.cancellation.expires')>?";
 const claimed=await db().prepare("UPDATE records SET data=json_set(data,'$.cancellation.state','executing'),updated_at=?"+confirmedBooking+noReschedule+current+" AND json_extract(data,'$.cancellation.state')='draft'"+guard.sql)
  .bind(now,...pins,cancellation.version,now,...guard.bindings).run();
 if(!claimed.meta.changes){const latest=await response(c,row.id);if(latest.cancellation?.version===cancellation.version&&latest.cancellation.state!=='draft')return latest;throw appointmentChanged();}
 let dispatched=false;
 try{
  const result=await appointmentDelete(c,row.receipt,async()=>{
   await permit(c);
   const eligible=await db().prepare('SELECT 1 AS ok FROM records'+confirmedBooking+noReschedule+current+" AND json_extract(data,'$.cancellation.state')='executing'"+guard.sql)
    .bind(...pins,cancellation.version,Date.now(),...guard.bindings).first();
   if(!eligible||!currentSettings(c)||!appointmentCancellationEnabled(c)||cancellation.expires<=Date.now())throw appointmentChanged();
   dispatched=true;
  });
  const proof=await appointmentAfterCancellation(c,row.receipt,fields);
  if(proof.kind==='absent')await settleCancellation(c,row,cancellation.version,'verified',Date.now());
  else if(result==='refused'&&exactBooking(c,row,review,proof.appointment))await settleCancellation(c,row,cancellation.version,'failed',Date.now());
  else await settleCancellation(c,row,cancellation.version,'unknown');
 }catch{await settleCancellation(c,row,cancellation.version,dispatched?'unknown':'failed');}
 return response(c,row.id);
}
export async function studentAppointmentAction(g:StudentGrant,input:Data){
 const c=await appointmentContext(g);if(!c)throw appointmentChanged();
 if(!input||typeof input!=='object'||Array.isArray(input))throw invalid();
 const op=input.operation;
 if(op==='recover-confirmed'){
  if(Object.keys(input).length!==1)throw invalid();
  return recoverConfirmed(c);
 }
 if(['review-cancellation','approve-cancellation','check-cancellation','discard-cancellation-review'].includes(op)){
  const isReview=op==='review-cancellation',allowed=['operation','id','revision',...(isReview?[]:['cancellationVersion'])];
  if(Object.keys(input).some(k=>!allowed.includes(k))||typeof input.id!=='string'||!/^[a-f0-9]{64}$/.test(input.id)||typeof input.revision!=='string'||input.revision.length>100||(!isReview&&(typeof input.cancellationVersion!=='string'||input.cancellationVersion.length>100)))throw invalid();
  const row=await reviewRow(c,input.id);if(row.revision!==input.revision)throw appointmentChanged();const review=await view(c,row);
  if(isReview)return reviewCancellation(c,row,review);
  const cancellation=review.cancellation;if(!cancellation||cancellation.version!==input.cancellationVersion)throw appointmentChanged();
  if(op==='approve-cancellation')return approveCancellation(c,row,review);
  if(op==='check-cancellation')return checkCancellation(c,row,review);
  if(cancellation.state!=='draft')throw appointmentChanged();
  await permit(c);const guard=studentMutationGuard(g);
  const result=await db().prepare("UPDATE records SET data=json_remove(data,'$.cancellation'),updated_at=?"+confirmedBooking+" AND json_extract(data,'$.cancellation.version')=? AND json_extract(data,'$.cancellation.state')='draft'"+guard.sql)
   .bind(Date.now(),...bookingPins(c,row),cancellation.version,...guard.bindings).run();
  if(!result.meta.changes)throw appointmentChanged();return response(c,row.id);
 }
 if(['review-reschedule','approve-reschedule','check-reschedule','discard-reschedule-review'].includes(op)){
  const isReview=op==='review-reschedule',allowed=['operation','id','revision',...(isReview?['date','time']:['rescheduleVersion'])];
  if(Object.keys(input).some(k=>!allowed.includes(k))||typeof input.id!=='string'||!/^[a-f0-9]{64}$/.test(input.id)||typeof input.revision!=='string'||(isReview?(!validDay(input.date)||!validTime(input.time)):typeof input.rescheduleVersion!=='string'))throw invalid();
  const row=await reviewRow(c,input.id);if(row.revision!==input.revision)throw appointmentChanged();const review=await view(c,row);
  if(isReview)return rescheduleReview(c,row,review,input.date,input.time);
  if(!review.reschedule||review.reschedule.version!==input.rescheduleVersion)throw appointmentChanged();
  if(op==='approve-reschedule')return approveReschedule(c,row,review);
  if(op==='check-reschedule')return checkReschedule(c,row,review);
  if(review.reschedule.state!=='draft')throw appointmentChanged();
  await permit(c);const guard=studentMutationGuard(g),result=await db().prepare("UPDATE records SET data=json_remove(data,'$.reschedule'),updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.reschedule.version')=? AND json_extract(data,'$.reschedule.state')='draft'"+guard.sql).bind(Date.now(),g.scope,kind,row.id,row.revision,input.rescheduleVersion,...guard.bindings).run();
  if(!result.meta.changes)throw appointmentChanged();return response(c,row.id);
 }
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
