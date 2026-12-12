import {HttpError} from './auth';
import {localDateTime} from './schedule-time';
import {readStudentTfL,studentTfLApi} from './student-tfl-read';
import {openTubeStation,searchTubeStations,tflLabel,tflObject} from './student-tube-stations';
import {studentGrantCurrent,studentTubeEnabled,type StudentGrant} from './student-workspace';

const purpose='student-tube-fares-v1';
const unavailable=()=>new HttpError(404,'Student Tube fares are unavailable.');
const upstream=()=>new HttpError(503,'TfL fares are temporarily unavailable. Try again shortly.');
const stale=()=>new HttpError(409,'This Tube station selection expired or changed. Search again.');
const periods=new Map([['Peak','peak'],['Off Peak','off-peak'],['Anytime','anytime']] as const);

function dateOnly(value:unknown){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
 const epoch=Date.parse(value+'T12:00:00Z');
 return Number.isFinite(epoch)&&new Date(epoch).toISOString().slice(0,10)===value?value:null;
}

function boundary(value:unknown){
 // TfL publishes the fare-table boundaries at midnight UTC.
 return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.0+)?Z$/.test(value)?dateOnly(value.slice(0,10)):null;
}

function notes(value:unknown){
 if(!Array.isArray(value))return [];
 return [...new Set(value.slice(0,12).flatMap(note=>{
  const label=tflObject(note)?tflLabel(note.messageText,420):null;
  return label?[label]:[];
 }))].slice(0,6);
}

function ticket(value:unknown){
 if(!tflObject(value)||value.passengerType!=='Adult'||value.mode!=='tube'
  ||!tflObject(value.ticketType)||value.ticketType.type!=='Pay as you go'||!tflObject(value.ticketTime))return null;
 const period=periods.get(value.ticketTime.type as 'Peak'|'Off Peak'|'Anytime');
 const description=tflLabel(value.ticketTime.description,420);
 if(!period||!description||typeof value.cost!=='string'||!/^\d{1,4}\.\d{2}$/.test(value.cost))return null;
 const [pounds,pence]=value.cost.split('.');
 return {period,description,pricePence:Number(pounds)*100+Number(pence),notes:notes(value.messages)};
}

function quoteRoutes(payload:unknown,from:string,to:string,date:string){
 if(!Array.isArray(payload)||payload.length>8)throw upstream();
 const routes=[];
 const seen=new Set<string>();
 for(const group of payload){
  if(!tflObject(group)||!tflObject(group.journey)||!tflObject(group.journey.fromStation)
   ||!tflObject(group.journey.toStation)||group.journey.fromStation.atcoCode!==from
   ||group.journey.toStation.atcoCode!==to||!Array.isArray(group.rows))throw upstream();
  for(const row of group.rows.slice(0,48)){
   if(!tflObject(row)||row.fromStation!==from||row.toStation!==to||row.passengerType!=='Adult'
    ||typeof row.contactlessPAYGOnlyFare!=='boolean'||!Array.isArray(row.ticketsAvailable))continue;
   const validFrom=boundary(row.startDate),validUntil=boundary(row.endDate);
   const name=tflLabel(row.displayName,90),description=tflLabel(row.routeDescription,360);
   if(!name||!description||!validFrom||!validUntil||validFrom>date||date>=validUntil)continue;
   const fares=row.ticketsAvailable.slice(0,32).flatMap(value=>{
    const fare=ticket(value);
    return fare?[fare]:[];
   }).slice(0,8);
   if(!fares.length)continue;
   const route={name,description,validFrom,validUntil,contactlessOnly:row.contactlessPAYGOnlyFare,notes:notes(row.messages),fares};
   const key=JSON.stringify(route);
   if(seen.has(key))continue;
   seen.add(key);
   routes.push(route);
  }
 }
 return routes.slice(0,12);
}

export async function studentTubeFares(grant:StudentGrant,input:unknown,signal?:AbortSignal){
 const allowed=async()=>!signal?.aborted&&studentTubeEnabled(grant.actor)&&await studentGrantCurrent(grant);
 const read={grant,allowed,unavailable,upstream,signal};
 if(!await allowed())throw unavailable();
 if(!tflObject(input))throw new HttpError(400,'Choose two Tube stations.');
 if(input.operation==='search'){
  if(Object.keys(input).some(key=>!['operation','query'].includes(key)))throw new HttpError(400,'Enter a Tube station name.');
  return searchTubeStations(read,purpose,input.query);
 }
 if(input.operation!=='quote'||Object.keys(input).some(key=>!['operation','fromToken','toToken','travelDate'].includes(key)))
  throw new HttpError(400,'Choose two exact Tube stations and a travel date.');
 const travelDate=dateOnly(input.travelDate);
 if(!travelDate||travelDate<localDateTime(Date.now(),'Europe/London').date)throw new HttpError(400,'Choose today or a future travel date.');
 const [from,to]=await Promise.all([openTubeStation(grant,purpose,input.fromToken),openTubeStation(grant,purpose,input.toToken)]);
 if(from.id===to.id)throw new HttpError(400,'Choose two different Tube stations.');
 const path='/StopPoint/'+from.id+'/FareTo/'+to.id;
 const payload=await readStudentTfL(read,path),checkedAt=Date.now();
 const routes=quoteRoutes(payload,from.id,to.id,travelDate);
 if(!await allowed())throw unavailable();
 if(Math.min(from.expires,to.expires)<=Date.now())throw stale();
 return {from:{name:from.name},to:{name:to.name},travelDate,checkedAt,source:studentTfLApi+path,routes};
}
