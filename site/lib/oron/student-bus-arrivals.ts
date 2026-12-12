import {HttpError} from './auth';
import {createTfLTickets,isTfLRow as object,readTfLArrivals,readTfLChoices,tflArrivalTimes,tflLabel as label,tflSelectionScope} from './student-tfl-read';
import {studentBusArrivalsEnabled,type StudentGrant} from './student-workspace';

type Row=Record<string,unknown>;
type Stop={name:string;indicator:string;towards:string};
type Ticket=({kind:'place';id:string}|{kind:'stop';id:string;stop:Stop})&{expires:number};
const unavailable=()=>new HttpError(404,'Student bus arrivals are unavailable.');
const stale=()=>new HttpError(409,'This bus selection expired or changed. Search again.');
const upstream=()=>new HttpError(503,'TfL bus predictions are unavailable. Try again shortly.');
const tickets=createTfLTickets<Ticket>('student-bus-arrivals-v1',value=>!!stopId(value.id)&&Number.isFinite(value.expires),stale);

function stopId(value:unknown){
 return typeof value==='string'&&/^[A-Z0-9]{5,16}$/.test(value)?value:null;
}
function busModes(value:unknown){
 return Array.isArray(value)&&value.includes('bus');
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
export async function studentBusArrivals(grant:StudentGrant,input:unknown,signal?:AbortSignal){
 const scope=await tflSelectionScope(grant,signal,studentBusArrivalsEnabled,unavailable,upstream,stale);
 if(!object(input))throw new HttpError(400,'Choose a bus stop.');
 if(input.operation==='search'){
  const {options:places,checkedAt}=await readTfLChoices(scope,input,'bus',stopId,id=>tickets.issue(grant,{kind:'place',id}));
  return {places,checkedAt};
 }
 const {operation}=input;
 if((operation!=='stopOptions'&&operation!=='arrivals')||Object.keys(input).some(key=>!['operation','token'].includes(key)))throw new HttpError(400,'Choose a bus stop.');
 const selected=await tickets.open(grant,input.token);
 if(operation==='stopOptions'){
  if(selected.kind!=='place')throw stale();
  const data=await scope.read('/StopPoint/'+selected.id);
  const root=stopTree(data).find(row=>row.id===selected.id);
  if(!root)throw upstream();
  const byId=new Map<string,Stop>();
  for(const row of stopTree(root)){
   const candidate=boardingPoint(row);
   if(candidate)byId.set(candidate.id,candidate.stop);
  }
  const stops=await Promise.all([...byId].slice(0,24).map(async([id,stop])=>({...stop,token:await tickets.issue(grant,{kind:'stop',id,stop})})));
  await scope.check(selected);
  return {stops,checkedAt:Date.now()};
 }
 if(selected.kind!=='stop')throw stale();
 const result=await readTfLArrivals(scope.read,selected.id,'bus',upstream,(row,checkedAt)=>{
  const route=label(row.lineName,20),destination=label(row.destinationName),times=tflArrivalTimes(row,checkedAt);
  if(!route||!destination||!times)return null;
  const {expectedAt}=times;
  return {key:JSON.stringify([route,destination,expectedAt,label(row.vehicleId,24)]),value:{route,destination,expectedAt}};
 });
 await scope.check(selected);
 return {stop:selected.stop,...result};
}
