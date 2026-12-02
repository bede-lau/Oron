import {HttpError} from './auth';

const origin='https://cheekytable.com';
const listPath='/api/agents/restaurants';
const bodyLimit=128_000;
const maxVenues=12;
const maxSlots=100;
const maxAvailabilityAgeMs=120_000;
const futureClockToleranceMs=30_000;
const slugPattern=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const localTimePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const utcInstantPattern=/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?Z$/;
const isoInstantPattern=/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/;
const bidiControls=/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

export type CheekyVenue={
 id:string;
 name:string;
 city:string;
 address:string;
 timeZone:string;
 sourceUrl:string;
 bookingUrl:string;
 maxPartySize:number;
 maxAdvanceDays:number;
 bookingLeadMinutes:number;
 notice:string|null;
};
export type CheekySlot={time:string;startTime:string;service:string|null};
const obj=(value:unknown):Record<string,unknown>|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const cleanText=(value:unknown,max:number)=>typeof value==='string'?value.replace(bidiControls,'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max):'';
const validTimeZone=(value:unknown):value is string=>{
 if(typeof value!=='string'||value.length<1||value.length>100||/[\u0000-\u001f\u007f]/.test(value))return false;
 try{new Intl.DateTimeFormat('en-GB',{timeZone:value}).format(0);return true;}catch{return false;}
};
const validIsoDate=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const canonicalSlug=(value:unknown):value is string=>typeof value==='string'&&value.length<=100&&slugPattern.test(value);
const canonicalVenueUrl=(slug:string)=>`${origin}/${slug}`;
const canonicalBookingUrl=(slug:string)=>`${origin}/${slug}/book`;

function venueFrom(raw:unknown):CheekyVenue|null{
 const v=obj(raw);if(!v||!canonicalSlug(v.slug))return null;
 const id=v.slug,name=cleanText(v.name,120),city=cleanText(v.city,100),address=cleanText(v.address,220);
 if(!name||!city||!address||v.url!==canonicalVenueUrl(id)||v.bookingUrl!==canonicalBookingUrl(id)||!validTimeZone(v.timezone))return null;
 if(!Number.isInteger(v.maxPartySize)||Number(v.maxPartySize)<1||Number(v.maxPartySize)>100||
   !Number.isInteger(v.maxAdvanceDays)||Number(v.maxAdvanceDays)<0||Number(v.maxAdvanceDays)>366||
   !Number.isInteger(v.bookingLeadMinutes)||Number(v.bookingLeadMinutes)<0||Number(v.bookingLeadMinutes)>10_080)return null;
 return {id,name,city,address,timeZone:v.timezone,sourceUrl:canonicalVenueUrl(id),bookingUrl:canonicalBookingUrl(id),
  maxPartySize:Number(v.maxPartySize),maxAdvanceDays:Number(v.maxAdvanceDays),bookingLeadMinutes:Number(v.bookingLeadMinutes),
  notice:v.bookingNotice===null?null:cleanText(v.bookingNotice,500)||null};
}

function providerError(status:number):HttpError{
 if(status===400)return new HttpError(400,'Check the restaurant search details and try again.');
 if(status===404)return new HttpError(404,'This restaurant is not available through Cheeky Table.');
 if(status===429)return new HttpError(429,'Cheeky Table is receiving too many availability checks. Try again later.');
 return new HttpError(502,'Cheeky Table could not verify this restaurant right now.');
}
async function readBoundedJson(response:Response):Promise<unknown>{
 const length=response.headers.get('content-length');
 if(length!==null&&(!/^\d+$/.test(length)||Number(length)>bodyLimit)){await response.body?.cancel();throw providerError(502);}
 const contentType=(response.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase();
 if(contentType!=='application/json'){await response.body?.cancel();throw providerError(502);}
 if(!response.body)throw providerError(502);
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 try{
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>bodyLimit){await reader.cancel();throw providerError(502);}chunks.push(value);}
 }catch(error){if(error instanceof HttpError)throw error;throw providerError(502);}finally{reader.releaseLock();}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as unknown;}catch{throw providerError(502);}
}
async function getJson(url:URL,fetcher:typeof fetch):Promise<unknown>{
 if(url.origin!==origin||url.protocol!=='https:'||url.username||url.password||url.port)throw providerError(502);
 let response:Response;
 try{response=await fetcher(url,{method:'GET',headers:{Accept:'application/json'},credentials:'omit',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(8_000)});}
 catch(error){if(error instanceof HttpError)throw error;throw providerError(502);}
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw providerError(502);}
 if(response.status===400||response.status===404||response.status===429){await response.body?.cancel();throw providerError(response.status);}
 if(!response.ok){await response.body?.cancel();throw providerError(502);}
 return readBoundedJson(response);
}

export async function listCheekyVenues(city:string,fetcher:typeof fetch=fetch):Promise<{venues:CheekyVenue[];partial:boolean}>{
 const place=typeof city==='string'?city.trim():'';
 if(!place||place.length>100||/[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(place))throw new HttpError(400,'Choose a city to search.');
 const url=new URL(listPath,origin);url.searchParams.set('city',place);url.searchParams.set('limit',String(maxVenues));
 const payload=obj(await getJson(url,fetcher)),data=obj(payload?.data);
 if(!data||!Array.isArray(data.restaurants)||!(data.nextCursor===null||typeof data.nextCursor==='string'))throw providerError(502);
 const venues:CheekyVenue[]=[];let partial=data.nextCursor!==null||data.restaurants.length>maxVenues;
 for(const item of data.restaurants.slice(0,maxVenues)){
  const venue=venueFrom(item);
  if(!venue||venue.city.toLocaleLowerCase('en-GB')!==place.toLocaleLowerCase('en-GB')){partial=true;continue;}
  venues.push(venue);
 }
 return {venues,partial};
}

export async function readCheekyVenue(id:string,fetcher:typeof fetch=fetch):Promise<CheekyVenue>{
 if(!canonicalSlug(id))throw new HttpError(404,'This restaurant is not available through Cheeky Table.');
 const payload=obj(await getJson(new URL(`${listPath}/${id}`,origin),fetcher)),venue=venueFrom(payload?.data);
 if(!venue||venue.id!==id)throw providerError(502);
 return venue;
}

function localDateTime(instant:number,zone:string):{date:string;time:string}{
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(instant));
 const read=(name:string)=>parts.find(part=>part.type===name)?.value??'';
 return {date:`${read('year')}-${read('month')}-${read('day')}`,time:`${read('hour')}:${read('minute')}`};
}
function todayInZone(now:number,zone:string){return localDateTime(now,zone).date;}
function addDate(date:string,days:number){const at=Date.parse(`${date}T00:00:00Z`)+days*86_400_000;return new Date(at).toISOString().slice(0,10);}
function isoTimestamp(value:unknown,utcOnly=false):number|null{
 if(typeof value!=='string'||!(utcOnly?utcInstantPattern:isoInstantPattern).test(value))return null;
 const at=Date.parse(value);return Number.isFinite(at)?at:null;
}

export async function readCheekyAvailability(venue:CheekyVenue,date:string,partySize:number,fetcher:typeof fetch=fetch,now=Date.now()):Promise<{slots:CheekySlot[];checkedAt:number;notice:string|null}>{
 if(!venue||!canonicalSlug(venue.id)||venue.sourceUrl!==canonicalVenueUrl(venue.id)||venue.bookingUrl!==canonicalBookingUrl(venue.id)||!validTimeZone(venue.timeZone))throw providerError(502);
 if(!validIsoDate(date)||!Number.isInteger(partySize)||partySize<1||partySize>venue.maxPartySize)throw new HttpError(400,'Choose a valid date and party size for this restaurant.');
 const today=todayInZone(now,venue.timeZone);
 if(date<today||date>addDate(today,venue.maxAdvanceDays))throw new HttpError(400,'Choose a date within this restaurant’s booking window.');
 const url=new URL(`${listPath}/${venue.id}/availability`,origin);url.searchParams.set('date',date);url.searchParams.set('partySize',String(partySize));
 const payload=obj(await getJson(url,fetcher)),data=obj(payload?.data);
 if(!data||(data.restaurant!==venue.name&&data.restaurant!==venue.id)||data.timezone!==venue.timeZone||data.partySize!==partySize||data.date!==date||
   data.bookingUrl!==venue.bookingUrl||data.bookingMode!=='human_confirmation_required'||typeof data.isOpen!=='boolean'||
   !Array.isArray(data.slots)||data.slots.length>maxSlots)throw providerError(502);
 const checkedAt=isoTimestamp(data.checkedAt);
 if(checkedAt===null||checkedAt>now+futureClockToleranceMs||now-checkedAt>maxAvailabilityAgeMs)throw providerError(502);
 if(!data.isOpen&&data.slots.length)throw providerError(502);
 const slots:CheekySlot[]=[],seen=new Set<string>(),minimum=now+venue.bookingLeadMinutes*60_000;
 for(const raw of data.slots){
  const row=obj(raw),time=row?.time,startTime=row?.startTime,service=row?.service;
  const start=isoTimestamp(startTime,true);
  if(typeof time!=='string'||!localTimePattern.test(time)||start===null||!(service===null||typeof service==='string'&&service.length<=60&& !/[\u0000-\u001f\u007f]/.test(service)))throw providerError(502);
  const local=localDateTime(start,venue.timeZone);
  if(local.date!==date||local.time!==time)throw providerError(502);
  if(start<minimum||seen.has(startTime as string))continue;
  seen.add(startTime as string);slots.push({time,startTime:startTime as string,service:service===null?null:cleanText(service,60)||null});
 }
 slots.sort((left,right)=>Date.parse(left.startTime)-Date.parse(right.startTime));
 const notice=data.notice===null?null:typeof data.notice==='string'?cleanText(data.notice,500)||null:null;
 if(data.notice!==null&&typeof data.notice!=='string')throw providerError(502);
 return {slots,checkedAt,notice};
}
