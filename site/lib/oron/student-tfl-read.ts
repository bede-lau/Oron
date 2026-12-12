import {HttpError} from './auth';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {readBounded} from './public-page-watch';
import {seal,unseal} from './store';
import {studentGrantCurrent,type StudentGrant} from './student-workspace';

export const studentTfLApi='https://api.tfl.gov.uk';
const leaseKey='provider:tfl';
type TfLReadContext={grant:StudentGrant;allowed:()=>boolean|Promise<boolean>;unavailable:()=>Error;upstream:()=>Error;signal?:AbortSignal};
type Row=Record<string,unknown>;
type Selection={expires:number};
type UnsealedFields<T extends Selection>=T extends Selection?Omit<T,'expires'>:never;

export function createTfLTickets<T extends Selection>(purpose:string,valid:(ticket:T)=>boolean,stale:()=>Error){
 const scope=(grant:StudentGrant)=>JSON.stringify([purpose,grant.scope,grant.generation]);
 async function issue(grant:StudentGrant,fields:UnsealedFields<T>){
  return seal(JSON.stringify({...fields,expires:Date.now()+5*60_000}),scope(grant));
 }
 async function open(grant:StudentGrant,value:unknown):Promise<T>{
  try{
   if(typeof value!=='string'||value.length>3000)throw stale();
   const ticket=JSON.parse(await unseal(value,scope(grant))) as T;
   if(!ticket||!valid(ticket)||ticket.expires<=Date.now())throw stale();
   return ticket;
  }catch{throw stale();}
 }
 return {issue,open};
}

export function isTfLRow(value:unknown):value is Row{return !!value&&typeof value==='object'&&!Array.isArray(value);}
export function tflLabel(value:unknown,max=160){
 if(typeof value!=='string'||/[\u0000-\u001f\u007f]/u.test(value))return null;
 const text=value.trim().replace(/\s+/gu,' ');
 return text&&text.length<=max?text:null;
}
function tflSearchQuery(input:Row){
 const query=tflLabel(input.query,80);
 return query&&query.length>=2&&/[\p{L}\p{N}]/u.test(query)&&/^[-\p{L}\p{M}\p{N} .'’&()]+$/u.test(query)
  &&Object.keys(input).every(key=>key==='operation'||key==='query')?query:null;
}
function tflNamedMatches(rows:unknown[],limit:number,identify:(value:unknown)=>string|null,nameKey:'name'|'commonName',matches?:(row:Row)=>boolean){
 const found=new Map<string,string>();
 for(const row of rows.slice(0,limit)){
  if(!isTfLRow(row)||(matches&&!matches(row)))continue;
  const id=identify(row.id),name=tflLabel(row[nameKey]);
  if(id&&name&&!found.has(id))found.set(id,name);
 }
 return [...found].slice(0,8);
}
export async function tflSelectionScope(grant:StudentGrant,signal:AbortSignal|undefined,enabled:(actor:string)=>boolean,unavailable:()=>Error,upstream:()=>Error,stale:()=>Error){
 const allowed=()=>!signal?.aborted&&enabled(grant.actor)&&studentGrantCurrent(grant);
 const read=(path:string)=>readStudentTfL({grant,allowed,unavailable,upstream,signal},path);
 const check=async(selected?:Selection)=>{
  if(!await allowed())throw unavailable();
  if(selected&&selected.expires<=Date.now())throw stale();
 };
 await check();
 return {read,check,upstream};
}

type Read=(path:string)=>Promise<unknown>;
const namedSearch={
 tube:{error:'Enter a Tube station name.',mode:'tube',limit:32,path:(query:string)=>'/StopPoint/Search/'+query+'?modes=tube&maxResults=8&includeHubs=false'},
 bus:{error:'Enter a London bus stop name.',mode:'bus',limit:24,path:(query:string)=>'/StopPoint/Search/'+query+'?modes=bus&maxResults=8'},
 cycle:{error:'Enter a London cycle dock name.',mode:null,limit:24,path:(query:string)=>'/BikePoint/Search?query='+query},
} as const;
export async function readTfLChoices(scope:Awaited<ReturnType<typeof tflSelectionScope>>,input:Row,kind:keyof typeof namedSearch,identify:(id:unknown)=>string|null,issue:(id:string,name:string)=>Promise<string>){
 const policy=namedSearch[kind],query=tflSearchQuery(input);
 if(!query)throw new HttpError(400,policy.error);
 const raw=await scope.read(policy.path(encodeURIComponent(query)));
 const rows=policy.mode?(isTfLRow(raw)?raw.matches:null):raw;
 if(!Array.isArray(rows))throw scope.upstream();
 const choices=tflNamedMatches(rows,policy.limit,identify,policy.mode?'name':'commonName',policy.mode?
  item=>Array.isArray(item.modes)&&item.modes.includes(policy.mode):undefined);
 const options=await Promise.all(choices.map(async([id,name])=>({name,token:await issue(id,name)})));
 await scope.check();
 return {options,checkedAt:Date.now()};
}

export async function readTfLArrivals<Arrival extends {expectedAt:number}>(
 read:Read,id:string,mode:'tube'|'bus',upstream:()=>Error,
 project:(row:Row,checkedAt:number)=>{key:string;value:Arrival}|null,
){
 const path='/StopPoint/'+id+'/Arrivals';
 const data=await read(path),checkedAt=Date.now();
 if(!Array.isArray(data))throw upstream();
 const seen=new Set<string>();
 const arrivals=data.flatMap(row=>{
  if(!isTfLRow(row)||row.naptanId!==id||row.modeName!==mode)return [];
  const detail=project(row,checkedAt);
  if(!detail||seen.has(detail.key))return [];
  seen.add(detail.key);
  return [detail.value];
 }).sort((a,b)=>a.expectedAt-b.expectedAt).slice(0,6);
 return {arrivals,checkedAt,source:studentTfLApi+path};
}

export function tflTimestamp(value:unknown){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value))return NaN;
 const time=Date.parse(value);
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value.slice(0,10)?time:NaN;
}
export function tflArrivalTimes(row:Row,checkedAt:number){
 const expectedAt=tflTimestamp(row.expectedArrival),reportedAt=tflTimestamp(row.timestamp);
 if(!Number.isFinite(expectedAt)||!Number.isFinite(reportedAt)||expectedAt<checkedAt||
  expectedAt>checkedAt+60*60_000||reportedAt<checkedAt-5*60_000||reportedAt>checkedAt+30_000||expectedAt<reportedAt)return null;
 return {expectedAt,reportedAt};
}

/** One bounded, anonymous TfL read for a current student-scoped request. */
export async function readStudentTfL({grant,allowed,unavailable,upstream,signal}:TfLReadContext,path:string):Promise<unknown>{
 if(!await allowed())throw unavailable();
 const lease=await claimMonitorFetch(leaseKey,Date.now(),30_000);
 if(!lease){if(!await allowed())throw unavailable();throw upstream();}
 try{
  if(!await allowed())throw unavailable();
  if(!await reserveMonitorRead('tfl',Date.now(),grant.scope))throw new HttpError(429,'Too many TfL checks. Try again in a minute.');
  if(!await allowed())throw unavailable();
  try{
   const timeout=AbortSignal.timeout(7000);
   const response=await fetch(studentTfLApi+path,{method:'GET',credentials:'omit',redirect:'manual',cache:'no-store',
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
