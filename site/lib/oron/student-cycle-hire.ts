import {HttpError} from './auth';
import {createTfLTickets,isTfLRow as object,readTfLChoices,studentTfLApi,tflLabel as label,tflSelectionScope,tflTimestamp} from './student-tfl-read';
import {studentBusArrivalsEnabled,type StudentGrant} from './student-workspace';

type Row=Record<string,unknown>;
type Ticket={id:string;name:string;expires:number};
type Inventory={installed:boolean;locked:boolean;bikes:number;freeDocks:number;reportedAt:number};
const unavailable=()=>new HttpError(404,'Student cycle hire is unavailable.');
const stale=()=>new HttpError(409,'This cycle dock selection expired or changed. Search again.');
const upstream=()=>new HttpError(503,'TfL cycle hire is unavailable. Try again shortly.');
const tickets=createTfLTickets<Ticket>('student-cycle-hire-v1',value=>!!dockId(value.id)&&!!label(value.name)&&Number.isFinite(value.expires),stale);

function dockId(value:unknown){return typeof value==='string'&&/^BikePoints_\d{1,6}$/.test(value)?value:null;}
function inventory(row:Row,checkedAt:number):Inventory|null{
 const properties=Array.isArray(row.additionalProperties)?row.additionalProperties.filter(object):[];
 const values=new Map<string,Row>();
 const relevant=new Set(['Installed','Locked','NbBikes','NbEmptyDocks','NbDocks']);
 for(const property of properties){
  const key=property.key;
  if(typeof key==='string'&&relevant.has(key)){
   if(values.has(key))return null;
   values.set(key,property);
  }
 }
 const read=(key:string)=>values.get(key),installed=read('Installed'),locked=read('Locked'),bikes=read('NbBikes'),freeDocks=read('NbEmptyDocks'),docks=read('NbDocks');
 if(!installed||!locked||!bikes||!freeDocks||!docks||installed.value!=='true'&&installed.value!=='false'||locked.value!=='true'&&locked.value!=='false')return null;
 const count=(property:Row|undefined)=>typeof property?.value==='string'&&/^(?:0|[1-9]\d{0,3})$/.test(property.value)?Number(property.value):NaN;
 const bikeCount=count(bikes),freeCount=count(freeDocks),dockCount=count(docks);
 const modified=[installed,locked,bikes,freeDocks,docks].map(property=>property.modified);
 if(!Number.isSafeInteger(bikeCount)||!Number.isSafeInteger(freeCount)||!Number.isSafeInteger(dockCount)||bikeCount+freeCount>dockCount||
  !modified.every(value=>typeof value==='string'&&value===modified[0]))return null;
 const reportedAt=tflTimestamp(modified[0]);
 if(!Number.isFinite(reportedAt)||reportedAt<checkedAt-24*60*60_000||reportedAt>checkedAt+30_000)return null;
 return {installed:installed.value==='true',locked:locked.value==='true',bikes:bikeCount,freeDocks:freeCount,reportedAt};
}

export async function studentCycleHire(grant:StudentGrant,input:unknown,signal?:AbortSignal){
 const scope=await tflSelectionScope(grant,signal,studentBusArrivalsEnabled,unavailable,upstream,stale);
 if(!object(input))throw new HttpError(400,'Choose a cycle hire dock.');
 if(input.operation==='search'){
  const {options:docks,checkedAt}=await readTfLChoices(scope,input,'cycle',dockId,(id,name)=>tickets.issue(grant,{id,name}));
  return {docks,checkedAt};
 }
 if(input.operation!=='availability'||Object.keys(input).some(key=>!['operation','token'].includes(key)))throw new HttpError(400,'Choose a cycle hire dock.');
 const selected=await tickets.open(grant,input.token);
 const path='/BikePoint/'+selected.id;
 const data=await scope.read(path);
 const checkedAt=Date.now();
 if(!object(data)||data.id!==selected.id||label(data.commonName)!==selected.name)throw upstream();
 const state=inventory(data,checkedAt);
 if(!state)throw upstream();
 await scope.check(selected);
 const base={name:selected.name,reportedAt:state.reportedAt,checkedAt,source:studentTfLApi+path};
 return !state.installed||state.locked?{state:'closed' as const,...base}:{state:'reported' as const,...base,bikes:state.bikes,freeDocks:state.freeDocks};
}
