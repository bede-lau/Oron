import {HttpError} from './auth';
import {createTfLTickets,isTfLRow as object,readTfLArrivals,readTfLChoices,tflArrivalTimes,tflLabel as label,tflSelectionScope,tflTimestamp} from './student-tfl-read';
import {studentTubeStatusEnabled,type StudentGrant} from './student-workspace';

type Station={kind:'station';id:string;name:string;expires:number};
const unavailable=()=>new HttpError(404,'Student Tube arrivals are unavailable.');
const stale=()=>new HttpError(409,'This Tube station selection expired or changed. Search again.');
const upstream=()=>new HttpError(503,'TfL Tube arrivals are unavailable. Try again shortly.');
const tickets=createTfLTickets<Station>('student-tube-arrivals-v1',value=>value.kind==='station'&&!!stationId(value.id)&&!!label(value.name)&&Number.isSafeInteger(value.expires),stale);

function meaningful(value:unknown,max=160){
 const text=label(value,max);
 return text&&!/^(?:null|unknown|n\/a|not known)$/iu.test(text)?text:null;
}
function stationId(value:unknown){return typeof value==='string'&&/^940GZZLU[A-Z0-9]{3,8}$/.test(value)?value:null;}

/** Explicit, ephemeral student search and read of the next live Tube arrivals at one station. */
export async function studentTubeArrivals(grant:StudentGrant,input:unknown,signal?:AbortSignal){
 const scope=await tflSelectionScope(grant,signal,studentTubeStatusEnabled,unavailable,upstream,stale);
 if(!object(input))throw new HttpError(400,'Choose a Tube station.');
 if(input.operation==='search'){
  const {options:stations,checkedAt}=await readTfLChoices(scope,input,'tube',stationId,(id,name)=>tickets.issue(grant,{kind:'station',id,name}));
  return {stations,checkedAt};
 }
 if(input.operation!=='arrivals'||Object.keys(input).some(key=>!['operation','token'].includes(key)))throw new HttpError(400,'Choose a Tube station.');
 const selected=await tickets.open(grant,input.token);
 const result=await readTfLArrivals(scope.read,selected.id,'tube',upstream,(item,checkedAt)=>{
  const line=meaningful(item.lineName,32),destination=meaningful(item.destinationName)??meaningful(item.towards);
  const times=tflArrivalTimes(item,checkedAt);
  const ttl=item.timeToLive===undefined||item.timeToLive===null?Infinity:tflTimestamp(item.timeToLive);
  if(!line||!destination||!times||Number.isNaN(ttl)||ttl<checkedAt)return null;
  const {expectedAt,reportedAt}=times;
  const platformValue=meaningful(item.platformName,80);
  const platform=platformValue&&!/^platform\s+(?:unknown|n\/a|not known)$/iu.test(platformValue)?platformValue:null;
  return {key:JSON.stringify([line,destination,platform,expectedAt,label(item.vehicleId,32)]),
   value:{line,destination,platform,expectedAt,reportedAt}};
 });
 await scope.check(selected);
 return {station:{name:selected.name},...result};
}
