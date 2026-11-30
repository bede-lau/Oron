import {HttpError} from './auth';
import {seal,unseal} from './store';
import {readStudentTfL,studentTfLApi} from './student-tfl-read';
import {studentBusArrivalsEnabled,studentGrantCurrent,type StudentGrant} from './student-workspace';

type Row=Record<string,unknown>;
type Ticket={id:string;name:string;expires:number};
type Inventory={installed:boolean;locked:boolean;bikes:number;freeDocks:number;reportedAt:number};
const purpose=(g:StudentGrant)=>JSON.stringify(['student-cycle-hire-v1',g.scope,g.generation]);
const unavailable=()=>new HttpError(404,'Student cycle hire is unavailable.');
const stale=()=>new HttpError(409,'This cycle dock selection expired or changed. Search again.');
const upstream=()=>new HttpError(503,'TfL cycle hire is unavailable. Try again shortly.');

function object(value:unknown):value is Row{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function label(value:unknown,max=160){
 if(typeof value!=='string'||/[\u0000-\u001f\u007f]/u.test(value))return null;
 const text=value.trim().replace(/\s+/gu,' ');
 return text.length&&text.length<=max?text:null;
}
function dockId(value:unknown){return typeof value==='string'&&/^BikePoints_\d{1,6}$/.test(value)?value:null;}
function current(g:StudentGrant,signal?:AbortSignal){return !signal?.aborted&&studentBusArrivalsEnabled(g.actor)?studentGrantCurrent(g):false;}
async function ticket(g:StudentGrant,data:Omit<Ticket,'expires'>){return seal(JSON.stringify({...data,expires:Date.now()+5*60_000}),purpose(g));}
async function open(g:StudentGrant,value:unknown):Promise<Ticket>{
 try{
  if(typeof value!=='string'||value.length>3000)throw stale();
  const data=JSON.parse(await unseal(value,purpose(g))) as Ticket;
  if(!data||!dockId(data.id)||!label(data.name)||!Number.isFinite(data.expires)||data.expires<=Date.now())throw stale();
  return data;
 }catch{throw stale();}
}
function time(value:unknown){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value))return NaN;
 const stamp=Date.parse(value);
 return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===value.slice(0,10)?stamp:NaN;
}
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
 const reportedAt=time(modified[0]);
 if(!Number.isFinite(reportedAt)||reportedAt<checkedAt-24*60*60_000||reportedAt>checkedAt+30_000)return null;
 return {installed:installed.value==='true',locked:locked.value==='true',bikes:bikeCount,freeDocks:freeCount,reportedAt};
}

export async function studentCycleHire(g:StudentGrant,input:unknown,signal?:AbortSignal){
 if(!await current(g,signal))throw unavailable();
 if(!object(input))throw new HttpError(400,'Choose a cycle hire dock.');
 const allowed=()=>current(g,signal);
 if(input.operation==='search'){
  const query=label(input.query,80);
  if(!query||query.length<2||!/\p{L}|\p{N}/u.test(query)||!/^[-\p{L}\p{M}\p{N} .'’&()]+$/u.test(query)||Object.keys(input).some(key=>!['operation','query'].includes(key)))throw new HttpError(400,'Enter a London cycle dock name.');
  const data=await readStudentTfL({grant:g,allowed,unavailable,upstream,signal},'/BikePoint/Search?query='+encodeURIComponent(query));
  if(!Array.isArray(data))throw upstream();
  const found=new Map<string,string>();
  for(const row of data.slice(0,24)){
   if(!object(row))continue;
   const id=dockId(row.id),name=label(row.commonName);
   if(id&&name&&!found.has(id))found.set(id,name);
  }
  const docks=await Promise.all([...found].slice(0,8).map(async([id,name])=>({name,token:await ticket(g,{id,name})})));
  if(!await allowed())throw unavailable();
  return {docks,checkedAt:Date.now()};
 }
 if(input.operation!=='availability'||Object.keys(input).some(key=>!['operation','token'].includes(key)))throw new HttpError(400,'Choose a cycle hire dock.');
 const selected=await open(g,input.token);
 const path='/BikePoint/'+selected.id;
 const data=await readStudentTfL({grant:g,allowed,unavailable,upstream,signal},path);
 const checkedAt=Date.now();
 if(!object(data)||data.id!==selected.id||label(data.commonName)!==selected.name)throw upstream();
 const state=inventory(data,checkedAt);
 if(!state)throw upstream();
 if(!await allowed())throw unavailable();
 if(selected.expires<=Date.now())throw stale();
 const base={name:selected.name,reportedAt:state.reportedAt,checkedAt,source:studentTfLApi+path};
 return !state.installed||state.locked?{state:'closed' as const,...base}:{state:'reported' as const,...base,bikes:state.bikes,freeDocks:state.freeDocks};
}
