import {HttpError} from './auth';

const endpoint='https://www.googleapis.com/calendar/v3/calendars/primary/events';
const bodyLimit=64_000;
const eventId=(value:string)=>/^[A-Za-z0-9]{1,1024}$/.test(value);
const strongEtag=(value:string|null):value is string=>typeof value==='string'&&/^"[!#-~]{1,490}"$/.test(value);
const isoInstant=(value:string)=>/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)&&Number.isFinite(Date.parse(value));
const eventUrl=(id:string)=>new URL(`${endpoint}/${id}`);
const eventChanged=()=>new HttpError(409,'This Google Calendar event changed or could not be verified.');
const providerUnavailable=()=>new HttpError(502,'Google Calendar is temporarily unavailable.');
const safeId=(id:string)=>{if(!eventId(id))throw new HttpError(400,'This Google Calendar event cannot be verified.');};

export type StudentEventMove={etag:string;previous:{start:string;end:string;zone:string}};
export type StudentEventMoveTimes={start:string;end:string;zone:string};

async function readJsonBounded(response:Response):Promise<unknown>{
 const size=response.headers.get('content-length');
 if(size!==null&&(!/^\d+$/.test(size)||Number(size)>bodyLimit))throw eventChanged();
 if(!response.body)throw eventChanged();
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let total=0;
 try{
  while(true){
   const {done,value}=await reader.read();if(done)break;
   total+=value.byteLength;if(total>bodyLimit){await reader.cancel();throw eventChanged();}
   chunks.push(value);
  }
 }finally{reader.releaseLock();}
 const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as unknown;}
 catch{throw eventChanged();}
}

function requestSignal(){return AbortSignal.timeout(10_000);}
function eventProjectionUrl(id:string,forCancellation:boolean){
 const url=eventUrl(id);
 const fields='id,etag,eventType,status,summary,location,start,end,visibility,reminders,extendedProperties/private,attendees,recurrence,attachments,conferenceData';
 url.searchParams.set('fields',forCancellation?fields+',organizer(self),attendeesOmitted,recurringEventId,originalStartTime':fields);
 return url;
}

export async function readStudentEventMove(access:string,id:string,verify:(raw:unknown)=>boolean,forCancellation=false):Promise<string>{
 safeId(id);
 let response:Response;
 try{
  response=await fetch(eventProjectionUrl(id,forCancellation),{method:'GET',headers:{Authorization:`Bearer ${access}`},cache:'no-store',redirect:'manual',signal:requestSignal()});
 }catch{throw providerUnavailable();}
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw providerUnavailable();}
 if(response.status===404||response.status===410){await response.body?.cancel();throw eventChanged();}
 if(!response.ok){await response.body?.cancel();throw providerUnavailable();}
 const raw=await readJsonBounded(response);
 const rawEtag=raw&&typeof raw==='object'&&!Array.isArray(raw)?(raw as {etag?:unknown}).etag:null;
 const headerEtag=response.headers.get('etag');
 if(typeof rawEtag!=='string'||!strongEtag(rawEtag)||(headerEtag!==null&&(!strongEtag(headerEtag)||headerEtag!==rawEtag))||
   (raw as {id?:unknown})?.id!==id||!verify(raw))throw eventChanged();
 return rawEtag;
}

export async function patchStudentEventMove(access:string,id:string,move:StudentEventMove,newTimes:StudentEventMoveTimes):Promise<'accepted'|'refused'|'uncertain'>{
 try{safeId(id);}catch{return 'refused';}
 if(!strongEtag(move?.etag)||!newTimes||!isoInstant(newTimes.start)||!isoInstant(newTimes.end)||Date.parse(newTimes.end)<=Date.parse(newTimes.start)||
   typeof newTimes.zone!=='string'||newTimes.zone.length<1||newTimes.zone.length>100||/[\u0000-\u001f\u007f]/.test(newTimes.zone))return 'refused';
 let response:Response;
 try{
  const url=eventUrl(id);url.searchParams.set('sendUpdates','none');url.searchParams.set('fields','id,etag,start,end');
  response=await fetch(url,{method:'PATCH',headers:{Authorization:`Bearer ${access}`,'Content-Type':'application/json','If-Match':move.etag},body:JSON.stringify({
   start:{dateTime:newTimes.start,timeZone:newTimes.zone},end:{dateTime:newTimes.end,timeZone:newTimes.zone},
  }),cache:'no-store',redirect:'manual',signal:requestSignal()});
 }catch{return 'uncertain';}
 if(response.status===412){await response.body?.cancel();return 'refused';}
 if(response.status>=300&&response.status<400){await response.body?.cancel();return 'uncertain';}
 if(response.status>=200&&response.status<300){await response.body?.cancel();return 'accepted';}
 if([400,401,403,404,422,429].includes(response.status)){
  try{
   const raw=await readJsonBounded(response),error=raw&&typeof raw==='object'&&!Array.isArray(raw)?(raw as {error?:unknown}).error:null;
   if(error&&typeof error==='object'&&!Array.isArray(error)&&(error as {code?:unknown}).code===response.status)return 'refused';
  }catch{/* An untrusted or malformed error body is not a definitive refusal. */}
  return 'uncertain';
 }
 await response.body?.cancel();
 return 'uncertain';
}

export async function deleteStudentEvent(access:string,id:string,etag:string):Promise<'refused'|'check'>{
 safeId(id);
 if(!strongEtag(etag))return 'refused';
 const url=eventUrl(id);
 url.searchParams.set('sendUpdates','none');
 const response=await fetch(url,{method:'DELETE',headers:{Authorization:`Bearer ${access}`,'If-Match':etag},cache:'no-store',redirect:'manual',signal:requestSignal()});
 await response.body?.cancel();
 return response.status===412?'refused':'check';
}

export async function readStudentEventCancellation(access:string,id:string):Promise<boolean>{
 safeId(id);
 const url=eventUrl(id);
 url.searchParams.set('fields','id,status');
 const response=await fetch(url,{method:'GET',headers:{Authorization:`Bearer ${access}`},cache:'no-store',redirect:'manual',signal:requestSignal()});
 if(!response.ok){await response.body?.cancel();return false;}
 const data=await readJsonBounded(response);
 return !!data&&typeof data==='object'&&!Array.isArray(data)&&(data as {id?:unknown}).id===id&&(data as {status?:unknown}).status==='cancelled';
}
