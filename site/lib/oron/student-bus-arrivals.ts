import {HttpError} from './auth';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {readBounded} from './public-page-watch';
import {seal,unseal} from './store';
import {studentBusArrivalsEnabled,studentGrantCurrent,type StudentGrant} from './student-workspace';

type Row=Record<string,unknown>;
type Stop={name:string;indicator:string;towards:string};
type Ticket=({kind:'place';id:string}|{kind:'stop';id:string;stop:Stop})&{expires:number};
const api='https://api.tfl.gov.uk';
const leaseKey='provider:tfl';
const purpose=(g:StudentGrant)=>JSON.stringify(['student-bus-arrivals-v1',g.scope,g.generation]);
const unavailable=()=>new HttpError(404,'Student bus arrivals are unavailable.');
const stale=()=>new HttpError(409,'This bus selection expired or changed. Search again.');
const upstream=()=>new HttpError(503,'TfL bus predictions are unavailable. Try again shortly.');

function label(value:unknown,max=160){
 if(typeof value!=='string'||/[\u0000-\u001f\u007f]/u.test(value))return null;
 const trimmed=value.trim().replace(/\s+/gu,' ');
 return trimmed.length&&trimmed.length<=max?trimmed:null;
}
function stopId(value:unknown){
 return typeof value==='string'&&/^[A-Z0-9]{5,16}$/.test(value)?value:null;
}
function object(value:unknown):value is Row{
 return !!value&&typeof value==='object'&&!Array.isArray(value);
}
function busModes(value:unknown){
 return Array.isArray(value)&&value.includes('bus');
}
function current(g:StudentGrant,signal?:AbortSignal){
 return !signal?.aborted&&studentBusArrivalsEnabled(g.actor)?studentGrantCurrent(g):false;
}
async function ticket(g:StudentGrant,data:Omit<Extract<Ticket,{kind:'place'}>,'expires'>|Omit<Extract<Ticket,{kind:'stop'}>,'expires'>){
 return seal(JSON.stringify({...data,expires:Date.now()+5*60_000}),purpose(g));
}
async function open(g:StudentGrant,value:unknown):Promise<Ticket>{
 try{
  if(typeof value!=='string'||value.length>3000)throw stale();
  const data=JSON.parse(await unseal(value,purpose(g))) as Ticket;
  if(!data||!stopId(data.id)||!Number.isFinite(data.expires)||data.expires<=Date.now())throw stale();
  return data;
 }catch{throw stale();}
}

async function readTfL(g:StudentGrant,path:string,signal?:AbortSignal){
 const allowed=()=>current(g,signal);
 if(!await allowed())throw unavailable();
 const lease=await claimMonitorFetch(leaseKey,Date.now(),30_000);
 if(!lease){if(!await allowed())throw unavailable();throw upstream();}
 try{
  if(!await allowed())throw unavailable();
  if(!await reserveMonitorRead('tfl',Date.now(),g.scope))throw new HttpError(429,'Too many TfL checks. Try again in a minute.');
  if(!await allowed())throw unavailable();
  try{
   const timeout=AbortSignal.timeout(7000);
   const response=await fetch(api+path,{method:'GET',credentials:'omit',redirect:'manual',cache:'no-store',
    headers:{Accept:'application/json'},signal:signal?AbortSignal.any([signal,timeout]):timeout});
   if(!response.ok||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')){
    await response.body?.cancel().catch(()=>{});
    throw upstream();
   }
   const data:unknown=JSON.parse(await readBounded(response,512_000));
   if(!await allowed())throw unavailable();
   return data;
  }catch{
   if(!await allowed())throw unavailable();
   throw upstream();
  }
 }finally{await releaseMonitorFetch(leaseKey,lease);}
}
function stopTree(root:unknown):Row[]{
 const rows:Row[]=[];
 function walk(value:unknown,depth:number){
  if(!object(value)||depth>5||rows.length>=128)return;
  rows.push(value);
  if(Array.isArray(value.children))for(const child of value.children.slice(0,32))walk(child,depth+1);
 }
 walk(root,0);
 return rows;
}
function boardingPoint(row:Row){
 const id=stopId(row.id),name=label(row.commonName);
 if(!id||!name||row.stopType!=='NaptanPublicBusCoachTram'||!busModes(row.modes))return null;
 const letter=label(row.stopLetter,8);
 const indicator=label(row.indicator,50)??(letter?'Stop '+letter:'Stop '+id);
 const towards=Array.isArray(row.additionalProperties)?row.additionalProperties.find(entry=>object(entry)&&entry.key==='Towards'):undefined;
 return {id,stop:{name,indicator,towards:object(towards)?label(towards.value)??'':''}};
}
function timestamp(value:unknown){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value))return NaN;
 const time=Date.parse(value);
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value.slice(0,10)?time:NaN;
}

export async function studentBusArrivals(g:StudentGrant,input:unknown,signal?:AbortSignal){
 if(!await current(g,signal))throw unavailable();
 if(!object(input))throw new HttpError(400,'Choose a bus stop.');
 if(input.operation==='search'){
  const query=label(input.query,80);
  if(!query||query.length<2||!/[\p{L}\p{N}]/u.test(query)||!/^[-\p{L}\p{M}\p{N} .'’&()]+$/u.test(query)||Object.keys(input).some(key=>!['operation','query'].includes(key))){
   throw new HttpError(400,'Enter a London bus stop name.');
  }
  const data=await readTfL(g,'/StopPoint/Search/'+encodeURIComponent(query)+'?modes=bus&maxResults=8',signal);
  if(!object(data)||!Array.isArray(data.matches))throw upstream();
  const found=new Map<string,string>();
  for(const row of data.matches.slice(0,24)){
   if(!object(row)||!busModes(row.modes))continue;
   const id=stopId(row.id),name=label(row.name);
   if(id&&name&&!found.has(id))found.set(id,name);
  }
  const places=await Promise.all([...found].slice(0,8).map(async([id,name])=>({name,token:await ticket(g,{kind:'place',id})})));
  if(!await current(g,signal))throw unavailable();
  return {places,checkedAt:Date.now()};
 }
 if((input.operation!=='stopOptions'&&input.operation!=='arrivals')||Object.keys(input).some(key=>!['operation','token'].includes(key))){
  throw new HttpError(400,'Choose a bus stop.');
 }
 const selected=await open(g,input.token);
 if(input.operation==='stopOptions'){
  if(selected.kind!=='place')throw stale();
  const data=await readTfL(g,'/StopPoint/'+selected.id,signal);
  const root=stopTree(data).find(row=>row.id===selected.id);
  if(!root)throw upstream();
  const byId=new Map<string,Stop>();
  for(const row of stopTree(root)){
   const candidate=boardingPoint(row);
   if(candidate)byId.set(candidate.id,candidate.stop);
  }
  const stops=await Promise.all([...byId].slice(0,24).map(async([id,stop])=>({...stop,token:await ticket(g,{kind:'stop',id,stop})})));
  if(!await current(g,signal))throw unavailable();
  if(selected.expires<=Date.now())throw stale();
  return {stops,checkedAt:Date.now()};
 }
 if(selected.kind!=='stop')throw stale();
 const path='/StopPoint/'+selected.id+'/Arrivals';
 const data=await readTfL(g,path,signal),checkedAt=Date.now();
 if(!Array.isArray(data))throw upstream();
 const seen=new Set<string>();
 const arrivals=data.flatMap(row=>{
  if(!object(row)||row.naptanId!==selected.id||row.modeName!=='bus')return [];
  const route=label(row.lineName,20),destination=label(row.destinationName),expectedAt=timestamp(row.expectedArrival),updated=timestamp(row.timestamp);
  if(!route||!destination||!Number.isFinite(expectedAt)||!Number.isFinite(updated)||expectedAt<checkedAt||
   expectedAt>checkedAt+60*60_000||updated<checkedAt-5*60_000||updated>checkedAt+30_000||expectedAt<updated)return [];
  const key=JSON.stringify([route,destination,expectedAt,label(row.vehicleId,24)]);
  if(seen.has(key))return [];
  seen.add(key);
  return [{route,destination,expectedAt}];
 }).sort((a,b)=>a.expectedAt-b.expectedAt).slice(0,6);
 if(!await current(g,signal))throw unavailable();
 if(selected.expires<=Date.now())throw stale();
 return {stop:selected.stop,arrivals,checkedAt,source:api+path};
}
