import { actionHash } from './actions-store';
import type { AssistantReply } from './format';
import { readBounded } from './public-page-watch';
import { db, keyGet, runtime, type Data } from './store';

type Trip = {origin:string;destination:string;date:string};
type Flight = {carrier:string;number:string;depart:string;arrive:string};
type Quote = {offer:string;passenger:string;flight:Flight;amount:string;currency:string;expires:string;due:string|null;guarantee:string|null;refund:string;change:string};
type Review = {trip:Trip;quote:Quote;code:string;connection:string;state:'draft'|'declined'|'checking'|'held'|'cancelled'|'expired';orderId?:string;reference?:string;requiredBy?:string};
const samplePassenger={given_name:'Oron',family_name:'Sample',title:'mr',gender:'m',born_on:'1990-01-01',email:'oron-flight@example.invalid',phone_number:'+12025550123'};
const answer=(summary:string,items:string[]=[],followUp:string|null=null):AssistantReply=>({summary,sections:items.length?[{title:'Sandbox itinerary',items}]:[],sources:[{title:'Duffel flight sandbox',url:'https://duffel.com/docs/api/overview/test-your-integration'}],followUp});
const future=(value:unknown):value is string=>typeof value==='string' && Number.isFinite(Date.parse(value)) && Date.parse(value)>Date.now();
const str=(value:unknown,pattern:RegExp):value is string=>typeof value==='string' && pattern.test(value);
function itinerary(item:Data,trip:Trip):Flight|null {
  if(item.live_mode!==false || item.owner?.iata_code!=='ZZ' || item.owner?.name!=='Duffel Airways' || item.slices?.length!==1)return null;
  const slice=item.slices[0],leg=slice.segments?.[0];
  if(slice.segments?.length!==1 || slice.origin?.iata_code!==trip.origin || slice.destination?.iata_code!==trip.destination ||
     leg.origin?.iata_code!==trip.origin || leg.destination?.iata_code!==trip.destination ||
     leg.operating_carrier?.iata_code!=='ZZ' || leg.operating_carrier?.name!=='Duffel Airways' ||
     !str(leg.operating_carrier_flight_number,/^[A-Za-z0-9]{1,8}$/) ||
     !str(leg.departing_at,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/) || !leg.departing_at.startsWith(trip.date+'T') ||
     !str(leg.arriving_at,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/))return null;
  return {carrier:leg.operating_carrier.name,number:'ZZ'+leg.operating_carrier_flight_number,depart:leg.departing_at,arrive:leg.arriving_at};
}
function condition(value:Data|null|undefined):string{
  if(!value || typeof value.allowed!=='boolean')return 'unspecified';
  if(!value.allowed)return 'unavailable';
  if(str(value.penalty_amount,/^\d{1,10}(\.\d{1,3})?$/) && str(value.penalty_currency,/^[A-Z]{3}$/))return 'allowed with penalty '+value.penalty_currency+' '+value.penalty_amount;
  return 'allowed, penalty unspecified';
}
function quote(item:Data,trip:Trip):Quote|null {
  const flight=itinerary(item,trip),terms=item.payment_requirements,passenger=item.passengers?.[0];
  if(!flight || !str(item.id,/^off_[A-Za-z0-9]+$/) || item.passengers?.length!==1 || !str(passenger?.id,/^pas_[A-Za-z0-9]+$/) ||
    passenger.type!=='adult' || !str(item.total_amount,/^\d{1,10}(\.\d{1,3})?$/) || !str(item.total_currency,/^[A-Z]{3}$/) ||
    item.partial===true || item.passenger_identity_documents_required===true || !future(item.expires_at) || terms?.requires_instant_payment!==false ||
    (terms.payment_required_by!=null && !future(terms.payment_required_by)) || (terms.price_guarantee_expires_at!=null && !future(terms.price_guarantee_expires_at)))return null;
  return {offer:item.id,passenger:passenger.id,flight,amount:item.total_amount,currency:item.total_currency,expires:item.expires_at,
    due:terms.payment_required_by??null,guarantee:terms.price_guarantee_expires_at??null,refund:condition(item.conditions?.refund_before_departure),change:condition(item.conditions?.change_before_departure)};
}
async function api(token:string,path:string,body?:object):Promise<{status:number;data:Data|Data[]}>{
  const res=await fetch('https://api.duffel.com/air/'+path,{method:body?'POST':'GET',redirect:'manual',
    headers:{Authorization:'Bearer '+token,'Duffel-Version':'v2',Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},
    signal:AbortSignal.timeout(path==='orders' && body?130000:18000),...(body?{body:JSON.stringify({data:body})}:{})});
  if(!res.ok){await res.body?.cancel();throw new Error('Flight provider unavailable');}
  const json=JSON.parse(await readBounded(res,1100000));
  if(!json.data || typeof json.data!=='object')throw new Error('Unreadable flight provider response');
  return {status:res.status,data:json.data};
}
async function save(key:string,current:string|null,record:Review){
  const value=JSON.stringify(record),now=Date.now();
  const query=current===null
    ?db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(key,value,now)
    :db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(value,now,key,current);
  return Number((await query.run()).meta.changes)===1;
}
function show(record:Review):AssistantReply{
  const q=record.quote,t=record.trip,check='Check test flight '+record.code;
  const itinerary=[q.flight.carrier+' '+q.flight.number,t.origin+' '+q.flight.depart+' → '+t.destination+' '+q.flight.arrive+' (airport local times)',
    'One adult fixture passenger: Oron Sample (Mr, born 1990-01-01), oron-flight@example.invalid, +12025550123','Simulated fare: '+q.currency+' '+q.amount,'This sandbox hold request submits no payment and does not issue a travel ticket.'];
  if(record.state==='cancelled')return answer('Duffel reports the sandbox hold under '+record.reference+' was cancelled.',itinerary);
  if(record.state==='expired' || (record.state==='held' && !future(record.requiredBy)))return answer('The sandbox hold payment deadline has passed. The last verified reference was '+record.reference+'.',itinerary);
  if(record.state==='held')return answer('Duffel confirmed the sandbox hold under '+record.reference+'.',itinerary.concat('Payment deadline reported by Duffel: '+record.requiredBy));
  if(record.state==='checking')return answer('The sandbox hold outcome is unverified. Check the existing request before making any further plans.',itinerary,check);
  if(record.state==='declined')return answer('The sandbox flight review is closed.');
  return answer('Review this direct sandbox flight before placing an unpaid hold.',itinerary.concat('Offer expires: '+q.expires,'Refund before departure: '+q.refund,'Changes before departure: '+q.change,
    'Hold payment deadline: '+(q.due??'available after reservation'),'Price guarantee: '+(q.guarantee??'unspecified')),
    'Confirm test flight '+record.code+' or decline test flight '+record.code+'.');
}
async function recover(token:string,key:string,raw:string,record:Review,knownId?:string){
  const unverified=()=>answer('The sandbox hold outcome is unverified. Check the existing request before making any further plans.',[], 'Check test flight '+record.code);
  let orderId=knownId ?? record.orderId;
  if(!orderId){
    const {data}=await api(token,'orders?'+new URLSearchParams({offer_id:record.quote.offer,limit:'2'}));
    if(!Array.isArray(data) || data.length!==1)return unverified();
    orderId=data[0]?.id;
  }
  if(!str(orderId,/^ord_[A-Za-z0-9]+$/))return unverified();
  const {data}=await api(token,'orders/'+orderId);
  if(Array.isArray(data))return unverified();
  const q=record.quote,p=data.passengers?.[0],status=data.payment_status;
  if(data.id!==orderId || data.offer_id!==q.offer || data.type!=='hold' || data.metadata?.oron_review!==record.code ||
    data.total_amount!==q.amount || data.total_currency!==q.currency || !str(data.booking_reference,/^[A-Za-z0-9-]{3,24}$/) ||
    data.passengers?.length!==1 ||
    String(p?.given_name).toUpperCase()!==samplePassenger.given_name.toUpperCase() || String(p?.family_name).toUpperCase()!==samplePassenger.family_name.toUpperCase() ||
    JSON.stringify(itinerary(data,record.trip))!==JSON.stringify(q.flight))return unverified();
  let state:Review['state'];
  if(data.cancelled_at != null || data.cancellation != null) {
    const cancelledAt=data.cancelled_at ?? data.cancellation?.confirmed_at;
    if(typeof cancelledAt !== 'string' || !Number.isFinite(Date.parse(cancelledAt)) || Date.parse(cancelledAt)>Date.now())return unverified();
    state='cancelled';
  } else {
    if(status?.awaiting_payment!==true || status.paid_at!=null || typeof status.payment_required_by!=='string' || !Number.isFinite(Date.parse(status.payment_required_by)))return unverified();
    state=future(status.payment_required_by)?'held':'expired';
  }
  if(record.reference && record.reference!==data.booking_reference)return unverified();
  if((runtime() as {DUFFEL_TEST_TOKEN?:string}).DUFFEL_TEST_TOKEN!==token)return unverified();
  const next:Review={...record,state,orderId,reference:data.booking_reference,requiredBy:status?.payment_required_by};
  if(!await save(key,raw,next))return unverified();
  return show(next);
}
const flightSearch=/^(?:find|search|book|reserve) (?:a )?(?:sandbox|test) flight\b/i;
const flightControl=/^(confirm|decline|check) test flight ([a-f0-9]{16}-[a-f0-9]{12})[.!]?$/i;
export function isFlightHoldTurn(message:string){
  const text=message.trim();
  return flightSearch.test(text)||flightControl.test(text);
}

export async function flightHoldTurn(owner:string,message:string):Promise<AssistantReply|null>{
  const text=message.trim();
  const search=flightSearch.test(text);
  const control=flightControl.exec(text);
  if(!search && !control)return null;
  const token=(runtime() as {DUFFEL_TEST_TOKEN?:string}).DUFFEL_TEST_TOKEN;
  if(!token || !/^duffel_test_[a-zA-Z0-9_-]+$/.test(token))return answer('The Duffel flight sandbox needs a testing access token before it can quote or hold a flight.');
  const connection=await actionHash(token);
  try{
    if(search){
      const m=/^(?:find|search|book|reserve) (?:a )?(?:sandbox|test) flight (?:from )?([A-Z]{3}) to ([A-Z]{3}) on (\d{4}-\d\d-\d\d)[.!]?$/i.exec(text);
      if(!m)return answer('Which airports and date? Try “Find a test flight from JFK to EWR on YYYY-MM-DD”.');
      const trip:Trip={origin:m[1].toUpperCase(),destination:m[2].toUpperCase(),date:m[3]};
      const day=Date.parse(trip.date+'T00:00:00Z');
      if(trip.origin===trip.destination || !Number.isFinite(day) || new Date(day).toISOString().slice(0,10)!==trip.date || trip.date<=new Date(Date.now()).toISOString().slice(0,10))return answer('Choose two different airport codes and a future date.');
      const id=(await actionHash([owner,trip])).slice(0,16),key='duffel-hold:'+owner+':'+id,prior=await keyGet(key),previous:Review|null=prior?JSON.parse(prior):null;
      if(previous && (previous.state==='checking' || previous.state==='held')) {
        if(previous.connection!==connection)return answer('This route has an existing review under a different sandbox connection. Check the original provider account.');
        return await recover(token,key,prior!,previous);
      }
      if(previous?.state==='draft' && previous.connection===connection && future(previous.quote.expires))return show(previous);
      const {data}=await api(token,'offer_requests?return_offers=true',{slices:[{origin:trip.origin,destination:trip.destination,departure_date:trip.date}],passengers:[{type:'adult'}],cabin_class:'economy',max_connections:0});
      const offer=!Array.isArray(data) && Array.isArray(data.offers)?data.offers.map((o:Data)=>quote(o,trip)).find(Boolean):null;
      if(!offer)return answer('Duffel returned no eligible direct test flight with an unpaid hold for this route and date.');
      const record:Review={trip,quote:offer,code:id+'-'+crypto.randomUUID().replaceAll('-','').slice(0,12),connection,state:'draft'};
      if(!await save(key,prior,record))return answer('The flight review changed. Search for this route and date again.');
      return show(record);
    }
    const [,action,code]=control!,key='duffel-hold:'+owner+':'+code!.split('-')[0],raw=await keyGet(key);
    if(!raw)return answer('This flight review is unavailable.');
    const record:Review=JSON.parse(raw);
    if(record.code!==code || record.connection!==connection)return answer('This flight review changed. Check the current review or the provider dashboard.');
    if(record.state==='held' || (record.state==='checking' && action!.toLowerCase()==='check'))return await recover(token,key,raw,record);
    if(record.state!=='draft' || action!.toLowerCase()==='check')return show(record);
    if(action!.toLowerCase()==='decline'){
      const declined:Review={...record,state:'declined'};
      return await save(key,raw,declined) ? show(declined) : answer('The review changed before it could be closed. Check the current flight review.');
    }
    if(!future(record.quote.expires))return answer('The flight review expired. Search again for a fresh quote.');
    const current=quote((await api(token,'offers/'+record.quote.offer)).data as Data,record.trip);
    if(!current || JSON.stringify(current)!==JSON.stringify(record.quote) || !future(record.quote.expires)){
      await save(key,raw,{...record,state:'declined'});return answer('The flight offer changed or expired. Search again to review the current terms.');
    }
    if((runtime() as {DUFFEL_TEST_TOKEN?:string}).DUFFEL_TEST_TOKEN!==token)return answer('The flight sandbox connection changed. Review the flight again.');
    const claim:Review={...record,state:'checking'};
    if(!await save(key,raw,claim))return answer('The flight review changed while confirming. Check the existing request before taking further action.');
    try {
      const created=await api(token,'orders',{type:'hold',selected_offers:[record.quote.offer],passengers:[{...samplePassenger,id:record.quote.passenger}],metadata:{oron_review:record.code}});
      if(created.status===201 && !Array.isArray(created.data) && str(created.data.id,/^ord_[A-Za-z0-9]+$/))return await recover(token,key,JSON.stringify(claim),claim,created.data.id);
    }catch{/* A connection failure can follow a successful hold. Check by offer ID without submitting again. */}
    return show(claim);
  }catch{return answer('Duffel could not verify this request. Check the existing test flight review for its current status.');}
}
