import { actionHash } from './actions-store';
import { HttpError } from './auth';
import { readBounded } from './public-page-watch';
import { db, keyGet, runtime } from './store';
import type { AssistantReply } from './format';

type Config = { origin:string; authorization:string; merchant:string; terms:string; customerId:number; providerId:number; serviceId:number };
type Quote = { merchant:string; terms:string; customer:string; staff:string; service:string; start:string; end:string; price:0; customerId:number; providerId:number; serviceId:number };
type Review = { id:string; revision:string; fingerprint:string; quote:Quote; expires:number; state:'draft'|'cancelled'|'executing'|'unknown'|'failed'|'confirmed'; providerId?:number };
const detail = (message:string) => new HttpError(409,message);

function config(): Config | null {
  const raw = (runtime() as {APPOINTMENT_SANDBOX?:string}).APPOINTMENT_SANDBOX;
  if (!raw) return null;
  try {
    const c = JSON.parse(raw);
    const u = new URL(c.origin);
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(c.origin) || u.origin !== c.origin ||
        !/^(Basic|Bearer) [a-zA-Z0-9+/=._-]+$/.test(c.authorization) ||
        ![c.merchant,c.terms].every(s=>typeof s === 'string' && s.trim().length && s.length <= 300) ||
        ![c.customerId,c.providerId,c.serviceId].every(v=>Number.isSafeInteger(v) && v>0)) return null;
    return {origin:c.origin, authorization:c.authorization, merchant:c.merchant, terms:c.terms, customerId:c.customerId, providerId:c.providerId, serviceId:c.serviceId};
  } catch { return null; }
}

async function api(c:Config, path:string, body?:object) {
  const response = await fetch(c.origin + '/index.php/api/v1/' + path, {
    method: body ? 'POST' : 'GET', headers: { Authorization:c.authorization, Accept:'application/json', ...(body ? {'Content-Type':'application/json'} : {}) },
    redirect:'manual', signal:AbortSignal.timeout(12_000), ...(body ? {body:JSON.stringify(body)} : {}),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw detail('The appointment provider could not verify this request.');
  }
  return JSON.parse(await readBounded(response, 96_000));
}

const name = (person:{firstName?:unknown; lastName?:unknown}) => [person.firstName,person.lastName].filter(value=>typeof value==='string'&&value.trim()).join(' ');
const stamp = (ms:number) => new Date(ms).toISOString().slice(0,19).replace('T',' ');

async function quote(c:Config, start:string): Promise<Quote> {
  const [service,provider,customer,slots] = await Promise.all([
    api(c,'services/'+c.serviceId), api(c,'providers/'+c.providerId), api(c,'customers/'+c.customerId),
    api(c,'availabilities?'+new URLSearchParams({serviceId:String(c.serviceId),providerId:String(c.providerId),date:start.slice(0,10)})),
  ]);
  const timestamp = Date.parse(start.replace(' ','T')+'Z');
  if (!Number.isFinite(timestamp) || stamp(timestamp)!==start || timestamp <= Date.now()) throw detail('Choose a future UTC time.');
  if (service.id!==c.serviceId || provider.id!==c.providerId || customer.id!==c.customerId || service.price!==0 ||
      !Number.isInteger(service.duration) || service.duration < 1 || service.duration > 1440 ||
      !service.name || !name(customer) || !name(provider) || !provider.services?.includes(c.serviceId) || provider.timezone !== 'UTC')
    throw detail('Use the provider booking page. The configured free appointment could not be verified.');
  if (!Array.isArray(slots) || !slots.includes(start.slice(11,16))) throw detail('That time is unavailable. Choose another time.');
  return {merchant:c.merchant,terms:c.terms,customer:name(customer),staff:name(provider),service:service.name,start,end:stamp(timestamp+service.duration*60_000),price:0,customerId:c.customerId,providerId:c.providerId,serviceId:c.serviceId};
}

const key = (owner:string,id:string) => 'appointment-sandbox:'+owner+':'+id;
async function save(owner:string, expected:string|null, next:Review) {
  const id = key(owner,next.id), data=JSON.stringify(next), now=Date.now();
  const statement = expected === null
    ? db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(id,data,now)
    : db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(data,now,id,expected);
  return Number((await statement.run()).meta.changes) === 1;
}
async function read(owner:string,id:string) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new HttpError(404,'Appointment review unavailable.');
  const raw = await keyGet(key(owner,id));
  if (!raw) throw new HttpError(404,'Appointment review unavailable.');
  return {raw,record:JSON.parse(raw) as Review};
}
export async function appointmentReview(owner:string,id:string) {
  const {record} = await read(owner,id);
  return {id:record.id, revision:record.revision, quote:record.quote, state:record.state, expires:record.expires, providerId:record.providerId};
}

const appointmentPrefix=/^(?:please )?(?:book|reserve|schedule) (?:a |an )?(?:test |sandbox )?appointment\b/i;
const testAppointment=/\b(?:test|sandbox) appointment\b/i;
const appointmentLinks=/https?:\/\/[^\s<>"']+/ig;
export function isAppointmentHandoffTurn(message:string){
  const text=message.trim();
  return appointmentPrefix.test(text)&&(testAppointment.test(text)||!!text.match(appointmentLinks));
}

export async function appointmentTurn(owner:string, message:string):Promise<AssistantReply|null> {
  const text=message.trim();
  const reply=(summary:string,sources:AssistantReply['sources']=[]):AssistantReply=>({summary,sections:[],sources,followUp:null});
  if (!appointmentPrefix.test(text)) return null;
  const links=text.match(appointmentLinks) ?? [];
  const [firstLink] = links;
  if (firstLink) {
    try {
      const url=new URL(firstLink.replace(/[.!?,)]$/,''));
      if (links.length===1 && url.protocol==='https:' && !url.username && !url.password && !url.search && !url.hash) {
        return reply('Open the booking page to choose a time and complete this booking.',[{title:'Provided booking page',url:url.href}]);
      }
    } catch { /* The supplied text could not be parsed as a booking link. */ }
    return reply('Open your provider’s booking page to complete this reservation.');
  }
  if (!testAppointment.test(text)) return null;
  const c=config();
  if (!c) return reply('The test appointment provider is unavailable. Use the provider’s own booking page.');
  const match=/^(?:please )?(?:book|reserve|schedule) (?:a |an )?(?:test|sandbox) appointment (?:on )?(\d{4}-\d\d-\d\d) (?:at )?(\d\d:\d\d) UTC[.!]?$/i.exec(text);
  if (!match) return reply('Which UTC date and time? For example, “Book a test appointment on 2030-03-04 at 10:00 UTC”.');
  try {
    const start=match[1]+' '+match[2]+':00';
    const id=await actionHash([owner,c.origin,c.providerId,c.serviceId,c.customerId,start]);
    const k=key(owner,id), prior=await keyGet(k), existing=prior ? JSON.parse(prior) as Review : null;
    if (!existing || existing.state==='cancelled' || existing.state==='failed' || existing.state==='draft') {
      const proposed=await quote(c,start), fingerprint=await actionHash(c);
      if (!existing || existing.state!=='draft' || existing.expires<=Date.now() || existing.fingerprint!==fingerprint || JSON.stringify(proposed)!==JSON.stringify(existing.quote)) {
        const next:Review={id,revision:crypto.randomUUID(),fingerprint,quote:proposed,expires:Date.now()+600_000,state:'draft'};
        if (!await save(owner,prior,next)) return reply('The appointment review changed. Request it again to see its current status.');
      }
    }
    const origin=runtime().SITE_ORIGIN;
    const reviewPath='/appointment-review/'+id;
    return reply('Open your appointment review to check the details and booking status.',[{title:'Review appointment',url:origin ? new URL(reviewPath,origin).href : reviewPath}]);
  } catch(error) {return reply(error instanceof HttpError ? error.message : 'The provider could not verify this free appointment. Try its booking page.');}
}

export {name as appointmentPersonName,stamp as appointmentStamp};
export function verifiedAppointment(item:Record<string,unknown>,q:Pick<Quote,'start'|'end'|'serviceId'|'providerId'|'customerId'>,revision:string,expectedId?:number) {
  return item && Number.isSafeInteger(item.id) && Number(item.id)>0 && (expectedId===undefined || item.id===expectedId) && item.start===q.start && item.end===q.end &&
    item.serviceId===q.serviceId && item.customerId===q.customerId && item.providerId===q.providerId &&
    item.notes===('Oron appointment '+revision) && item.status==='Booked';
}

function matches(item:Record<string,unknown>,review:Review,expectedId?:number){return verifiedAppointment(item,review.quote,review.revision,expectedId);}

export async function changeAppointment(owner:string,id:string,input:{operation?:unknown;revision?:unknown}) {
  const {raw,record}=await read(owner,id);
  if (!input || typeof input!=='object') throw new HttpError(400,'Choose a supported review action.');
  const {operation,revision}=input;
  if (revision!==record.revision) throw detail('The appointment details changed. Refresh the review.');
  if (operation==='cancel' && record.state==='draft') {
    if (!await save(owner,raw,{...record,state:'cancelled'})) throw detail('The appointment changed. Refresh the review.');
    return appointmentReview(owner,id);
  }
  if (operation!=='approve' && operation!=='check') throw new HttpError(400,'Choose a supported review action.');
  const c=config();
  if (!c || await actionHash(c)!==record.fingerprint) throw detail('The appointment connection changed. Check the provider directly.');
  if (operation==='check' && (record.state==='executing' || record.state==='unknown')) {
    const rows=await api(c,'appointments?'+new URLSearchParams({date:record.quote.start.slice(0,10),q:'Oron appointment '+record.revision,length:'50'}));
    const found=Array.isArray(rows) ? rows.filter(item=>matches(item,record)) : [];
    if (found.length===1 && matches(await api(c,'appointments/'+found[0].id),record,found[0].id)) await save(owner,raw,{...record,state:'confirmed',providerId:found[0].id});
    return appointmentReview(owner,id);
  }
  if (operation!=='approve' || record.state!=='draft') return appointmentReview(owner,id);
  if (record.expires<=Date.now()) throw detail('This review expired. Request a fresh appointment review in chat.');
  const current=await quote(c,record.quote.start);
  if (JSON.stringify(current)!==JSON.stringify(record.quote)) throw detail('The appointment terms changed. Request a fresh review in chat.');
  if (record.expires<=Date.now()) throw detail('This review expired. Request a fresh appointment review in chat.');
  const claimed:Review={...record,state:'executing'};
  if (!await save(owner,raw,claimed)) return appointmentReview(owner,id);
  let result:Review={...record,state:'unknown'};
  try {
    const q=record.quote;
    const created=await api(c,'appointments',{start:q.start,end:q.end,serviceId:q.serviceId,providerId:q.providerId,customerId:q.customerId,notes:'Oron appointment '+record.revision,status:'Booked'});
    if (matches(created,record) && matches(await api(c,'appointments/'+created.id),record,created.id)) result={...record,state:'confirmed',providerId:created.id};
  } catch { /* A transport failure can occur after the provider commits. Only a read can settle it. */ }
  await save(owner,JSON.stringify(claimed),result);
  return appointmentReview(owner,id);
}
