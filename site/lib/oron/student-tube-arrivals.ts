import {HttpError} from './auth';
import {seal,unseal} from './store';
import {readStudentTfL,studentTfLApi} from './student-tfl-read';
import {studentGrantCurrent,studentTubeStatusEnabled,type StudentGrant} from './student-workspace';

type Row=Record<string,unknown>;
type Station={kind:'station';id:string;name:string;expires:number};
const purpose=(grant:StudentGrant)=>JSON.stringify(['student-tube-arrivals-v1',grant.scope,grant.generation]);
const unavailable=()=>new HttpError(404,'Student Tube arrivals are unavailable.');
const stale=()=>new HttpError(409,'This Tube station selection expired or changed. Search again.');
const upstream=()=>new HttpError(503,'TfL Tube arrivals are unavailable. Try again shortly.');

function object(value:unknown):value is Row{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function label(value:unknown,max=160){
 if(typeof value!=='string'||/[\u0000-\u001f\u007f]/u.test(value))return null;
 const text=value.trim().replace(/\s+/gu,' ');
 return text&&text.length<=max?text:null;
}
function meaningful(value:unknown,max=160){
 const text=label(value,max);
 return text&&!/^(?:null|unknown|n\/a|not known)$/iu.test(text)?text:null;
}
function stationId(value:unknown){return typeof value==='string'&&/^940GZZLU[A-Z0-9]{3,8}$/.test(value)?value:null;}
function timestamp(value:unknown){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value))return NaN;
 const result=Date.parse(value);
 return Number.isFinite(result)&&new Date(result).toISOString().slice(0,10)===value.slice(0,10)?result:NaN;
}
async function current(grant:StudentGrant,signal?:AbortSignal){
 return !signal?.aborted&&studentTubeStatusEnabled(grant.actor)&&await studentGrantCurrent(grant);
}
async function issue(grant:StudentGrant,id:string,name:string):Promise<string>{
 const ticket:Station={kind:'station',id,name,expires:Date.now()+5*60_000};
 return seal(JSON.stringify(ticket),purpose(grant));
}
async function open(grant:StudentGrant,value:unknown):Promise<Station>{
 try{
  if(typeof value!=='string'||value.length>3000)throw stale();
  const ticket=JSON.parse(await unseal(value,purpose(grant))) as Station;
  if(!ticket||ticket.kind!=='station'||!stationId(ticket.id)||!label(ticket.name)||!Number.isSafeInteger(ticket.expires)||ticket.expires<=Date.now())throw stale();
  return ticket;
 }catch{throw stale();}
}
async function read(grant:StudentGrant,path:string,signal?:AbortSignal){
 const allowed=()=>current(grant,signal);
 return readStudentTfL({grant,allowed,unavailable,upstream,signal},path);
}

/** Explicit, ephemeral student search and read of the next live Tube arrivals at one station. */
export async function studentTubeArrivals(grant:StudentGrant,input:unknown,signal?:AbortSignal){
 if(!await current(grant,signal))throw unavailable();
 if(!object(input))throw new HttpError(400,'Choose a Tube station.');
 if(input.operation==='search'){
  const query=label(input.query,80);
  if(!query||query.length<2||!/^[\p{L}\p{M}\p{N} .’'&()-]+$/u.test(query)||!/[\p{L}\p{N}]/u.test(query)||Object.keys(input).some(key=>!['operation','query'].includes(key)))
   throw new HttpError(400,'Enter a Tube station name.');
  const data=await read(grant,'/StopPoint/Search/'+encodeURIComponent(query)+'?modes=tube&maxResults=8&includeHubs=false',signal);
  if(!object(data)||!Array.isArray(data.matches))throw upstream();
  const unique=new Map<string,string>();
  for(const item of data.matches.slice(0,32)){
   if(!object(item)||!Array.isArray(item.modes)||!item.modes.includes('tube'))continue;
   const id=stationId(item.id),name=label(item.name);
   if(id&&name&&!unique.has(id))unique.set(id,name);
  }
  const stations=await Promise.all([...unique].slice(0,8).map(async([id,name])=>({name,token:await issue(grant,id,name)})));
  if(!await current(grant,signal))throw unavailable();
  return {stations,checkedAt:Date.now()};
 }
 if(input.operation!=='arrivals'||Object.keys(input).some(key=>!['operation','token'].includes(key)))throw new HttpError(400,'Choose a Tube station.');
 const selected=await open(grant,input.token);
 const path='/StopPoint/'+selected.id+'/Arrivals';
 const data=await read(grant,path,signal),checkedAt=Date.now();
 if(!Array.isArray(data))throw upstream();
 const seen=new Set<string>();
 const arrivals=data.flatMap(item=>{
  if(!object(item)||item.naptanId!==selected.id||item.modeName!=='tube')return [];
  const line=meaningful(item.lineName,32),destination=meaningful(item.destinationName)??meaningful(item.towards);
  const expectedAt=timestamp(item.expectedArrival),reportedAt=timestamp(item.timestamp);
  const ttl=item.timeToLive===undefined||item.timeToLive===null?Infinity:timestamp(item.timeToLive);
  if(!line||!destination||!Number.isFinite(expectedAt)||!Number.isFinite(reportedAt)||Number.isNaN(ttl)||ttl<checkedAt||
   expectedAt<checkedAt||expectedAt>checkedAt+60*60_000||reportedAt<checkedAt-5*60_000||reportedAt>checkedAt+30_000||expectedAt<reportedAt)return [];
  const platformValue=meaningful(item.platformName,80);
  const platform=platformValue&&!/^platform\s+(?:unknown|n\/a|not known)$/iu.test(platformValue)?platformValue:null;
  const key=JSON.stringify([line,destination,platform,expectedAt,label(item.vehicleId,32)]);
  if(seen.has(key))return [];
  seen.add(key);
  return [{line,destination,platform,expectedAt,reportedAt}];
 }).sort((a,b)=>a.expectedAt-b.expectedAt).slice(0,6);
 if(!await current(grant,signal))throw unavailable();
 if(selected.expires<=Date.now())throw stale();
 return {station:{name:selected.name},arrivals,checkedAt,source:studentTfLApi+path};
}
