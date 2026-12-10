import {HttpError} from './auth';
import {readStudentTfL} from './student-tfl-read';
import type {StudentGrant} from './student-workspace';
import {seal,unseal} from './store';

type Row=Record<string,unknown>;
type Station={kind:'station';id:string;name:string;expires:number};
type ReadContext=Parameters<typeof readStudentTfL>[0];

export function tflObject(value:unknown):value is Row{
 return !!value&&typeof value==='object'&&!Array.isArray(value);
}
export function tflLabel(value:unknown,max=160){
 if(typeof value!=='string'||/[\u0000-\u001f\u007f]/u.test(value))return null;
 const text=value.trim().replace(/\s+/gu,' ');
 return text&&text.length<=max?text:null;
}
function stationId(value:unknown){
 return typeof value==='string'&&/^940GZZLU[A-Z0-9]{3,8}$/.test(value)?value:null;
}
function context(grant:StudentGrant,purpose:string){
 return JSON.stringify([purpose,grant.scope,grant.generation]);
}

export async function searchTubeStations(read:ReadContext,purpose:string,queryValue:unknown){
 const query=tflLabel(queryValue,80);
 if(!query||query.length<2||!/^[\p{L}\p{M}\p{N} .’'&()-]+$/u.test(query)||!/[\p{L}\p{N}]/u.test(query))
  throw new HttpError(400,'Enter a Tube station name.');
 const data=await readStudentTfL(read,'/StopPoint/Search/'+encodeURIComponent(query)+'?modes=tube&maxResults=8&includeHubs=false');
 if(!tflObject(data)||!Array.isArray(data.matches))throw read.upstream();
 const unique=new Map<string,string>();
 for(const item of data.matches.slice(0,32)){
  if(!tflObject(item)||!Array.isArray(item.modes)||!item.modes.includes('tube'))continue;
  const id=stationId(item.id),name=tflLabel(item.name);
  if(id&&name&&!unique.has(id))unique.set(id,name);
 }
 const checkedAt=Date.now(),aad=context(read.grant,purpose);
 const stations=await Promise.all([...unique].slice(0,8).map(async([id,name])=>{
  const ticket:Station={kind:'station',id,name,expires:checkedAt+5*60_000};
  return {name,token:await seal(JSON.stringify(ticket),aad)};
 }));
 if(!await read.allowed())throw read.unavailable();
 return {stations,checkedAt};
}

export async function openTubeStation(grant:StudentGrant,purpose:string,value:unknown){
 const stale=()=>new HttpError(409,'This Tube station selection expired or changed. Search again.');
 try{
  if(typeof value!=='string'||value.length>3000)throw stale();
  const station=JSON.parse(await unseal(value,context(grant,purpose))) as Station;
  if(!station||station.kind!=='station'||!stationId(station.id)||!tflLabel(station.name)
   ||!Number.isSafeInteger(station.expires)||station.expires<=Date.now())throw stale();
  return station;
 }catch{throw stale();}
}
