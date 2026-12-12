import {readBounded} from './public-page-watch';
import {vortexWords} from './vortex-events';

export const hopeAnchorListing='https://hopeandanchor.info/';
export const hopeAnchorFeed='https://hopeandanchor.info/api/v1/events?status=all&limit=100';
const maxFeedBytes=500_000;
const maxRememberedIds=500;
const maxAgeMs=5*60_000;
const unsafe=/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const london=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

export const hopeAnchorCoverage='Upcoming gigs from Hope & Anchor in Islington. An optional phrase matches consecutive words in the title. The first check is silent. Alerts show the venue’s listed doors time in London. Oron checks queued alerts against the current event list. Check the event page for ticket availability.';
export type HopeAnchorListing={kind:'Listed';id:string;title:string;url:string;listedStart:string;timeLabel:'doors'};
type PublicEvent={id:number;title:string;date:string;doors_time:string|null;status:'upcoming'|'cancelled';updated_at:string;web_url:string};
type Prior={asOf:number;seen:string[]};

function object(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function validDate(value:unknown):value is string{
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))return false;
 const parsed=Date.parse(value+'T00:00:00Z');return Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===value;
}
function validUpdated(value:unknown,now:number):value is string{
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value))return false;
 const date=value.slice(0,10),clock=value.slice(11,19),time=Date.parse(value);
 return validDate(date)&&/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(clock)&&Number.isFinite(time)&&time<=now+maxAgeMs;
}
function londonInstant(date:string,time:string):number|null{
 const [year,month,day]=date.split('-').map(Number),[hour,minute]=time.split(':').map(Number);
 const naive=Date.UTC(year,month-1,day,hour,minute),candidates=[naive,naive-60*60_000].filter(candidate=>{
  const parts=Object.fromEntries(london.formatToParts(candidate).map(part=>[part.type,part.value]));
  return parts.year===date.slice(0,4)&&parts.month===date.slice(5,7)&&parts.day===date.slice(8,10)&&parts.hour===time.slice(0,2)&&parts.minute===time.slice(3,5);
 });
 return candidates.length?Math.min(...candidates):null;
}
function matches(title:string,phrase:string|undefined){
 if(!phrase)return true;
 const normalized=vortexWords(phrase);return !!normalized&&(' '+vortexWords(title)+' ').includes(' '+normalized+' ');
}
function staleHeaders(headers:Headers,now:number){
 const date=Date.parse(headers.get('date')||''),rawAge=headers.get('age'),age=rawAge===null?0:Number(rawAge);
 const apparent=Math.max(0,now-date);
 return !Number.isFinite(date)||!Number.isFinite(age)||rawAge!==null&&!/^\d+$/.test(rawAge)||age<0||date>now+60_000||Math.max(apparent,age*1000)>maxAgeMs;
}
function eventRow(value:unknown,now:number):PublicEvent{
 if(!object(value)||!Number.isSafeInteger(value.id)||Number(value.id)<=0||typeof value.title!=='string'||!value.title.trim()||value.title.length>250||unsafe.test(value.title)
  ||!validDate(value.date)||!(value.doors_time===null||typeof value.doors_time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(value.doors_time))
  ||value.status!=='upcoming'&&value.status!=='cancelled'||!validUpdated(value.updated_at,now)||value.web_url!==`https://hopeandanchor.info/#event/${value.id}`)
  throw new Error('The Hope & Anchor event response contains an invalid listing.');
 return value as unknown as PublicEvent;
}
function parseEnvelope(value:unknown,now:number):PublicEvent[]{
 if(!object(value)||value.api_version!=='1.0'||!Array.isArray(value.data)||value.data.length>100||!object(value.pagination))
  throw new Error('The Hope & Anchor event response could not be verified.');
 const page=value.pagination;
 if(!Number.isSafeInteger(page.total)||page.total!==value.data.length||page.count!==value.data.length||page.limit!==100||page.offset!==0||page.next!==null)
  throw new Error('The Hope & Anchor event page is incomplete.');
 const rows=value.data.map(row=>eventRow(row,now)),ids=new Set<string>();
 for(const row of rows){const id=String(row.id);if(ids.has(id))throw new Error('The Hope & Anchor event response contains duplicate IDs.');ids.add(id);}
 return rows;
}
function prior(raw:string|null):Prior|null{
 if(raw===null)return null;
 if(raw.length>20_000)throw new Error('The Hope & Anchor watch baseline is invalid.');
 let value:unknown;try{value=JSON.parse(raw);}catch{throw new Error('The Hope & Anchor watch baseline is invalid.');}
 if(!object(value)||Object.keys(value).some(key=>key!=='asOf'&&key!=='seen')||!Number.isSafeInteger(value.asOf)||!Array.isArray(value.seen)||value.seen.length>maxRememberedIds
  ||value.seen.some(id=>typeof id!=='string'||! /^[1-9]\d{0,15}$/.test(id)||!Number.isSafeInteger(Number(id)))||new Set(value.seen).size!==value.seen.length)
  throw new Error('The Hope & Anchor watch baseline is invalid.');
 return value as unknown as Prior;
}

/** Read the venue's documented, public, read-only API and keep a complete ID baseline. */
export async function observeHopeAnchor(raw:string|null,now:number,phrase:string|undefined,fetcher:typeof fetch):Promise<{baseline:string;changes:HopeAnchorListing[];listings:HopeAnchorListing[]}>{
 const response=await fetcher(hopeAnchorFeed,{headers:{Accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(10_000)});
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw new Error('The Hope & Anchor event API returned a redirect.');}
 if(!response.ok||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();throw new Error('The Hope & Anchor event API is unavailable.');}
 if(staleHeaders(response.headers,now)){await response.body?.cancel();throw new Error('The Hope & Anchor event response is stale.');}
 let envelope:unknown;try{envelope=JSON.parse(await readBounded(response,maxFeedBytes));}catch(error){throw new Error(error instanceof Error?error.message:'The Hope & Anchor event response is invalid.');}
 const rows=parseEnvelope(envelope,now),previous=prior(raw),date=Date.parse(response.headers.get('date')||'');
 if(previous&&date<previous.asOf)throw new Error('The Hope & Anchor event snapshot moved backwards.');
 const seen=new Set(previous?.seen||[]),changes:HopeAnchorListing[]=[],listings:HopeAnchorListing[]=[];
 for(const row of rows){
  const id=String(row.id),isKnown=seen.has(id);seen.delete(id);seen.add(id);
  if(row.status!=='upcoming'||row.doors_time===null)continue;
  const instant=londonInstant(row.date,row.doors_time);if(instant===null)throw new Error('The Hope & Anchor event has an invalid London doors time.');
  if(instant<=now)continue;
  const listing:HopeAnchorListing={kind:'Listed',id,title:row.title.trim(),url:row.web_url,listedStart:row.date+' '+row.doors_time,timeLabel:'doors'};
  if(!matches(listing.title,phrase))continue;
  listings.push(listing);
  if(previous&&!isKnown)changes.push(listing);
 }
 const baseline=JSON.stringify({asOf:date,seen:[...seen].slice(-maxRememberedIds)});
 return {baseline,changes,listings};
}
