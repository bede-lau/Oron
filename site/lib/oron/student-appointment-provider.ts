import {HttpError} from './auth';
import {actionHash} from './actions-store';
import {appointmentPersonName,appointmentStamp} from './appointment-sandbox';
import {readBounded} from './public-page-watch';
import {runtime} from './store';
import {studentAppointmentsEnabled,studentGrantCurrent,type StudentGrant} from './student-workspace';

type Binding={actor:string;generation:string|null;customerId:number};
type Settings={mode:'isolated-loopback-v1';origin:string;instance:string;authorization:string;merchant:string;terms:string;providerId:number;serviceId:number;bindings:Binding[];allowCancellation?:boolean};
export type AppointmentContext={g:StudentGrant;settings:Settings;raw:string;customerId:number;fingerprint:string};
export const appointmentChanged=()=>new HttpError(409,'The appointment connection or review changed. Refresh your appointments.');
export const appointmentDenied=()=>new HttpError(404,'Student test appointments unavailable.');
export const appointmentUnavailable=()=>new HttpError(503,'The test appointment provider could not verify this request.');
const positive=(n:unknown)=>Number.isSafeInteger(n)&&Number(n)>0;
const label=(s:unknown,max=180):s is string=>typeof s==='string'&&s.length<=max&&!!s.trim()&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);
// Two loopback ports can proxy the same upstream. The student fixture owns its
// instance exclusively; enabling the legacy owner adapter disables student writes.
const separate=()=>!runtime().APPOINTMENT_SANDBOX;
export async function appointmentContext(g:StudentGrant):Promise<AppointmentContext|null>{
 if(!studentAppointmentsEnabled(g.actor)||!await studentGrantCurrent(g))throw appointmentDenied();
 const raw=runtime().STUDENT_APPOINTMENT_SANDBOX;
 if(!raw||raw.length>24_000)return null;
 try{
  const c:Settings=JSON.parse(raw);
  if(c.mode!=='isolated-loopback-v1'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(c.origin)||new URL(c.origin).origin!==c.origin||!separate()||
   !/^[a-zA-Z0-9_-]{16,80}$/.test(c.instance)||!/^Bearer [a-zA-Z0-9._-]{16,300}$/.test(c.authorization)||
   !label(c.merchant)||!label(c.terms,300)||!positive(c.serviceId)||!positive(c.providerId)||c.allowCancellation!==undefined&&typeof c.allowCancellation!=='boolean'||!Array.isArray(c.bindings)||!c.bindings.length||c.bindings.length>64)return null;
  const actors=new Set(),customers=new Set();
  for(const b of c.bindings){
   if(!b||typeof b.actor!=='string'||!/^[a-zA-Z0-9_:.-]{1,160}$/.test(b.actor)||b.actor===g.owner||!positive(b.customerId)||actors.has(b.actor)||customers.has(b.customerId)||
    !(b.generation===null||typeof b.generation==='string'&&/^active:[a-f0-9-]{36}$/.test(b.generation)))return null;
   actors.add(b.actor);customers.add(b.customerId);
  }
  const own=c.bindings.find(b=>b.actor===g.actor&&b.generation===g.generation);
  if(!own)return null;
  return {g,settings:c,raw,customerId:own.customerId,fingerprint:await actionHash([c.origin,c.instance,c.authorization,c.providerId,c.serviceId,c.merchant,c.terms,own])};
 }catch{return null;}
}

export async function appointmentFingerprintForGeneration(c:AppointmentContext,generation:string|null){
 const own=c.settings.bindings.find(b=>b.actor===c.g.actor&&b.generation===c.g.generation);
 if(!own||!(generation===null||typeof generation==='string'&&/^active:[a-f0-9-]{36}$/.test(generation)))return null;
 return actionHash([c.settings.origin,c.settings.instance,c.settings.authorization,c.settings.providerId,c.settings.serviceId,c.settings.merchant,c.settings.terms,{...own,generation}]);
}

export function currentSettings(c:AppointmentContext){
 return studentAppointmentsEnabled(c.g.actor)&&runtime().STUDENT_APPOINTMENT_SANDBOX===c.raw&&separate();
}
export async function permit(c:AppointmentContext){
 if(!await studentGrantCurrent(c.g)||!studentAppointmentsEnabled(c.g.actor))throw appointmentDenied();
 if(!currentSettings(c))throw appointmentChanged();
}
// The isolated fixture bridge supplies its incarnation on the unauthenticated handshake
// and on every response. A bare merchant installation is never a supported student endpoint.
export async function identify(c:AppointmentContext){
 await permit(c);
 const r=await fetch(c.settings.origin+'/.well-known/oron-appointment-sandbox',{redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(4000)});
 if(r.status>=300&&r.status<400){await r.body?.cancel();throw appointmentUnavailable();}
 await r.body?.cancel();
 if(r.status!==204||r.headers.get('x-oron-isolated-instance')!==c.settings.instance)throw appointmentUnavailable();
 await permit(c);
}
export async function appointmentRpc(c:AppointmentContext,path:string,body?:object,beforePost?:()=>Promise<void>){
 await permit(c);
 if(beforePost)await beforePost();
 if(!currentSettings(c))throw appointmentChanged();
 const r=await fetch(c.settings.origin+'/index.php/api/v1/'+path,{method:body?'POST':'GET',redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(8000),
  headers:{Accept:'application/json',Authorization:c.settings.authorization,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(r.status>=300&&r.status<400){await r.body?.cancel();throw appointmentUnavailable();}
 if(r.status!==(body?201:200)||r.headers.get('x-oron-isolated-instance')!==c.settings.instance||!/^application\/json\b/i.test(r.headers.get('content-type')??'')){
  await r.body?.cancel();throw appointmentUnavailable();
 }
 const result=JSON.parse(await readBounded(r,96_000));
 await permit(c);return result;
}
export function validDay(value:unknown):value is string{
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))return false;
 const at=Date.parse(value+'T00:00:00Z'),today=Date.parse(appointmentStamp(Date.now()).slice(0,10)+'T00:00:00Z');
 return Number.isFinite(at)&&appointmentStamp(at).slice(0,10)===value&&at>=today&&at<=today+30*86400_000;
}
export const validTime=(x:unknown):x is string=>typeof x==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x);
export async function slotQuote(c:AppointmentContext,date:string,time?:string){
 await identify(c);
 const {serviceId,providerId,merchant,terms}=c.settings,customerId=c.customerId;
 const [service,staff,customer,slots]=await Promise.all([
  appointmentRpc(c,'services/'+serviceId+'?fields=id,name,price,duration,attendantsNumber'),
  appointmentRpc(c,'providers/'+providerId+'?fields=id,firstName,lastName,timezone,services'),
  appointmentRpc(c,'customers/'+customerId+'?fields=id,firstName,lastName'),
  appointmentRpc(c,'availabilities?'+new URLSearchParams({serviceId:String(serviceId),providerId:String(providerId),date})),
 ]);
 if(service?.id!==serviceId||service.price!==0||service.attendantsNumber!==1||!label(service.name)||!Number.isInteger(service.duration)||service.duration<1||service.duration>480||
  staff?.id!==providerId||staff.timezone!=='UTC'||!Array.isArray(staff.services)||!staff.services.includes(serviceId)||customer?.id!==customerId||
  !label(appointmentPersonName(customer))||!label(appointmentPersonName(staff))||!Array.isArray(slots)||slots.length>96||!slots.every(validTime))throw appointmentUnavailable();
 const available=[...new Set<string>(slots)].sort().filter(t=>Date.parse(date+'T'+t+':00Z')>Date.now());
 const start=date+' '+time+':00';
 const quote=time&&available.includes(time)?{merchant,terms,customer:appointmentPersonName(customer),staff:appointmentPersonName(staff),service:service.name as string,
  start,end:appointmentStamp(Date.parse(start.replace(' ','T')+'Z')+service.duration*60000),price:0 as const}:null;
 return {available,quote};
}

/** The only update permitted by this adapter targets an existing synthetic appointment. */
export async function appointmentUpdate(c:AppointmentContext,id:number,body:object,beforeWrite:()=>Promise<void>){
 if(!positive(id))throw appointmentChanged();
 await permit(c);await beforeWrite();if(!currentSettings(c))throw appointmentChanged();
 const r=await fetch(c.settings.origin+'/index.php/api/v1/appointments/'+id,{method:'PUT',redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json',Authorization:c.settings.authorization,'Content-Type':'application/json'},body:JSON.stringify(body)});
 if(r.status!==200||r.headers.get('x-oron-isolated-instance')!==c.settings.instance||!/^application\/json\b/i.test(r.headers.get('content-type')??'')){await r.body?.cancel();throw appointmentUnavailable();}
 const result=JSON.parse(await readBounded(r,96_000));await permit(c);return result;
}
export const appointmentCancellationEnabled=(c:AppointmentContext)=>c.settings.allowCancellation===true;
const cancellationRefused=(r:Response)=>[400,403,405,409,422].includes(r.status)&&r.headers.get('x-oron-isolated-instance')!==null&&/^application\/json\b/i.test(r.headers.get('content-type')??'');
const appointmentPath=(id:number)=>'appointments/'+id;
export async function appointmentDelete(c:AppointmentContext,id:number,beforeWrite:()=>Promise<void>):Promise<'accepted'|'refused'>{
 if(!appointmentCancellationEnabled(c)||!positive(id))throw appointmentChanged();
 await permit(c);await beforeWrite();if(!currentSettings(c))throw appointmentChanged();
 let r:Response;
 try{r=await fetch(c.settings.origin+'/index.php/api/v1/'+appointmentPath(id),{method:'DELETE',redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json',Authorization:c.settings.authorization}});}
 catch{throw appointmentUnavailable();}
 if(r.status>=300&&r.status<400){await r.body?.cancel();throw appointmentUnavailable();}
 const branded=r.headers.get('x-oron-isolated-instance')===c.settings.instance;
 if(r.status===204&&branded){await r.body?.cancel();await permit(c);return 'accepted';}
 if(cancellationRefused(r)&&branded){
  try{const body=JSON.parse(await readBounded(r,8_000));if(!body||typeof body!=='object'||Array.isArray(body)||(body as {success?:unknown}).success!==false)throw appointmentUnavailable();}
  catch(error){if(error instanceof HttpError)throw error;throw appointmentUnavailable();}
  await permit(c);return 'refused';
 }
 await r.body?.cancel();throw appointmentUnavailable();
}
export async function appointmentAfterCancellation(c:AppointmentContext,id:number,fields:string):Promise<{kind:'absent'}|{kind:'present';appointment:unknown}>{
 if(!positive(id)||!/^[-a-zA-Z0-9_,]{1,240}$/.test(fields))throw appointmentChanged();
 await permit(c);
 let r:Response;
 try{r=await fetch(c.settings.origin+'/index.php/api/v1/'+appointmentPath(id)+'?fields='+encodeURIComponent(fields),{method:'GET',redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json',Authorization:c.settings.authorization}});}
 catch{throw appointmentUnavailable();}
 if(r.status>=300&&r.status<400){await r.body?.cancel();throw appointmentUnavailable();}
 if(r.headers.get('x-oron-isolated-instance')!==c.settings.instance){await r.body?.cancel();throw appointmentUnavailable();}
 if(r.status===404){
  let body:string;
  try{body=r.body?await readBounded(r,128):'';}catch{throw appointmentUnavailable();}
  if(body!=='')throw appointmentUnavailable();
  await permit(c);return {kind:'absent'};
 }
 if(r.status!==200||!/^application\/json\b/i.test(r.headers.get('content-type')??'')){await r.body?.cancel();throw appointmentUnavailable();}
 let appointment:unknown;
 try{appointment=JSON.parse(await readBounded(r,96_000));}catch{throw appointmentUnavailable();}
 await permit(c);return {kind:'present',appointment};
}
