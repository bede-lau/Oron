import {HttpError} from './auth';
import {readStudentTfL,studentTfLApi} from './student-tfl-read';
import {openTubeStation,searchTubeStations,tflLabel as label,tflObject as object} from './student-tube-stations';
import {studentGrantCurrent,studentTubeStatusEnabled,type StudentGrant} from './student-workspace';

const purpose='student-tube-arrivals-v1';
const unavailable=()=>new HttpError(404,'Student Tube arrivals are unavailable.');
const stale=()=>new HttpError(409,'This Tube station selection expired or changed. Search again.');
const upstream=()=>new HttpError(503,'TfL Tube arrivals are unavailable. Try again shortly.');

function meaningful(value:unknown,max=160){
 const text=label(value,max);
 return text&&!/^(?:null|unknown|n\/a|not known)$/iu.test(text)?text:null;
}
function timestamp(value:unknown){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value))return NaN;
 const result=Date.parse(value);
 return Number.isFinite(result)&&new Date(result).toISOString().slice(0,10)===value.slice(0,10)?result:NaN;
}
async function current(grant:StudentGrant,signal?:AbortSignal){
 return !signal?.aborted&&studentTubeStatusEnabled(grant.actor)&&await studentGrantCurrent(grant);
}

/** Explicit, ephemeral student search and read of the next live Tube arrivals at one station. */
export async function studentTubeArrivals(grant:StudentGrant,input:unknown,signal?:AbortSignal){
 if(!await current(grant,signal))throw unavailable();
 if(!object(input))throw new HttpError(400,'Choose a Tube station.');
 const read={grant,allowed:()=>current(grant,signal),unavailable,upstream,signal};
 if(input.operation==='search'){
  if(Object.keys(input).some(key=>!['operation','query'].includes(key)))throw new HttpError(400,'Enter a Tube station name.');
  return searchTubeStations(read,purpose,input.query);
 }
 if(input.operation!=='arrivals'||Object.keys(input).some(key=>!['operation','token'].includes(key)))throw new HttpError(400,'Choose a Tube station.');
 const selected=await openTubeStation(grant,purpose,input.token);
 const path='/StopPoint/'+selected.id+'/Arrivals';
 const data=await readStudentTfL(read,path),checkedAt=Date.now();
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
