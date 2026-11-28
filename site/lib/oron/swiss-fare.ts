import {readBounded} from './public-page-watch';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {keyGet,keySet,type Data} from './store';

const endpoint='https://transport.opendata.ch/v1/fare';
export const fareSource={title:'Swiss national fare service (NOVA) via Opendata.ch',url:'https://transport.opendata.ch/docs.html#fare'};
export const swissTickets={title:'Choose and buy a point-to-point ticket with SBB',url:'https://www.sbb.ch/en/offers/point-to-point-ticket'};
type Prices={second:number;secondHalf:number;first:number;firstHalf:number};
type Quote={prices:Prices;checkedAt:number};
type Outcome={quote:Quote}|{reason:string};
const leaseKey='swiss-rail-published-fare';
const busy='The fare service is busy. The timetable is still available.';
const station=(v:unknown)=>typeof v==='string'&&/^\d{7,10}$/.test(v);
const clock=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:?\d\d$/.test(v)&&Number.isFinite(Date.parse(v));
const label=(v:unknown)=>typeof v==='string'&&v.trim().length>0&&v.length<=200&&!/[\u0000-\u001f\u007f]/.test(v);

/** The raw timetable object is sent as supplied; this fingerprint identifies the exact service options shown to the owner. */
export async function swissConnectionKey(connection:Data):Promise<string|null>{
  if(!station(connection.from?.station?.id)||!station(connection.to?.station?.id)||!clock(connection.from.departure)||!clock(connection.to.arrival)||
    !Array.isArray(connection.sections)||!connection.sections.length||connection.sections.length>30)return null;
  const legs:string[][]=[];
  for(const section of connection.sections){
    const a=section?.departure,b=section?.arrival,j=section?.journey;
    if(!station(a?.station?.id)||!station(b?.station?.id)||!clock(a.departure)||!clock(b.arrival)||Date.parse(b.arrival)<Date.parse(a.departure))return null;
    if(j){
      if(!label(j.category)||!label(j.operator)||!label(j.trip?.id||j.number||j.name))return null;
      legs.push([a.station.id,b.station.id,a.departure,b.arrival,j.category,j.operator,j.trip?.id||j.number||j.name]);
    }else if(section.walk)legs.push([a.station.id,b.station.id,a.departure,b.arrival,'walk']);
    else return null;
  }
  if(legs[0][0]!==connection.from.station.id||legs[legs.length-1][1]!==connection.to.station.id||
    legs[0][2]!==connection.from.departure||legs[legs.length-1][3]!==connection.to.arrival||
    legs.some((leg,i)=>i>0&&(leg[0]!==legs[i-1][1]||Date.parse(leg[2])<Date.parse(legs[i-1][3]))))return null;
  const data=JSON.stringify(legs);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data))),b=>b.toString(16).padStart(2,'0')).join('');
}
function parse(raw:Data):Prices|null{
  if(raw?.currency!=='CHF'||raw.product!=='Streckenbillett')return null;
  const prices={second:raw.fares?.['2nd']?.full,secondHalf:raw.fares?.['2nd']?.halfFare,first:raw.fares?.['1st']?.full,firstHalf:raw.fares?.['1st']?.halfFare};
  return Object.values(prices).every(p=>typeof p==='number'&&Number.isFinite(p)&&p>0&&p<=10000&&Number(p.toFixed(2))===p)&&prices.secondHalf<=prices.second&&prices.firstHalf<=prices.first?prices:null;
}
function cooldown(value:string|null,now:number){
  const delay=value&&/^\d+$/.test(value)?Number(value)*1000:value?Date.parse(value)-now:0;
  return Number.isFinite(delay)?Math.max(60000,Math.min(delay,86400000)):60000;
}
export async function readSwissFare(connection:Data,fingerprint:string,owner:string):Promise<Outcome>{
  const now=Date.now(),cacheKey='swiss-rail-fare:cache:'+fingerprint.slice(0,2);
  const finish=async():Promise<Outcome>=>{
    const raw=await keyGet(cacheKey);
    if(raw){
      const cached=JSON.parse(raw);
      if(cached.id===fingerprint&&Number.isFinite(cached.checkedAt)&&cached.checkedAt<=now&&now-cached.checkedAt<10*60000){
        const prices=parse(cached.source);if(prices)return {quote:{prices,checkedAt:cached.checkedAt}};
      }
    }
    const nonce=await claimMonitorFetch(leaseKey,now,15000);
    if(!nonce)return {reason:busy};
    let wait=1000;
    try{
      if(!await reserveMonitorRead('publisher',now,owner))return {reason:busy};
      const body=JSON.stringify(connection);
      if(body.length>180000)return {reason:'This connection is too large for the fare service.'};
      const response=await fetch(endpoint,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json'},body,redirect:'manual',signal:AbortSignal.timeout(6500)});
      if(response.status===429||response.status===503){wait=cooldown(response.headers.get('retry-after'),now);await response.body?.cancel();return {reason:busy};}
      if(!response.ok||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();return {reason:'The fare service could not price this connection.'};}
      const data=JSON.parse(await readBounded(response,10000)),prices=parse(data);
      if(!prices)return {reason:'The fare service did not return a verifiable CHF adult point-to-point fare.'};
      const checkedAt=Date.now();
      await keySet(cacheKey,JSON.stringify({id:fingerprint,checkedAt,source:{currency:'CHF',product:'Streckenbillett',fares:{'2nd':{full:prices.second,halfFare:prices.secondHalf},'1st':{full:prices.first,halfFare:prices.firstHalf}}}}));
      return {quote:{checkedAt,prices}};
    }finally{await releaseMonitorFetch(leaseKey,nonce,wait);}
  };
  try{return await finish();}catch{return {reason:'The fare could not be verified. The timetable is still available.'};}
}
