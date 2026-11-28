import {HttpError} from './auth';
import {readBounded} from './public-page-watch';
import {addLocalDays,localDateTime,validClockTime} from './schedule-time';
import {directionFor,timetableStations,type TimetableLine,type TimetableResult} from './tube-timetable-menu';

const zone='Europe/London';
const holidays='https://www.gov.uk/bank-holidays.json';
type ObjectRow=Record<string,unknown>;
const obj=(x:unknown):ObjectRow=>x&&typeof x==='object'&&!Array.isArray(x)?x as ObjectRow:{};
const rows=(x:unknown)=>Array.isArray(x)?x.map(obj):[];
const asClock=(minutes:number)=>String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');
const weekdays:Record<string,number[]>={'Monday - Friday':[1,2,3,4,5],'Monday - Thursday':[1,2,3,4],Friday:[5],Sunday:[0],'Saturdays and Public Holidays':[6],'Saturday (also Good Friday)':[6]};
function calendarDate(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))return false;
  const stamp=Date.parse(value+'T12:00:00Z');
  return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===value;
}
async function publicJson(url:string,limit:number,signal:AbortSignal){
  const response=await fetch(url,{method:'GET',credentials:'omit',redirect:'manual',headers:{Accept:'application/json','User-Agent':'Oron public transport research'},signal});
  if(!response.ok){await response.body?.cancel();throw Error('Public source unavailable');}
  return obj(JSON.parse(await readBounded(response,limit)));
}
function ordinaryDay(calendar:ObjectRow,date:string){
  const division=obj(calendar['england-and-wales']),events=rows(division.events),dates=events.map(e=>e.date);
  if(division.division!=='england-and-wales'||!dates.length||!dates.every(calendarDate))return false;
  const sorted=[...dates].sort();
  const year=date.slice(0,4);
  return sorted[0]<=date&&date<=sorted[sorted.length-1]&&dates.some(event=>event.slice(0,4)===year)&&!dates.includes(date);
}
function timetableRows(data:ObjectRow,line:TimetableLine,from:string,to:string,date:string,time:string,arriveBy:boolean,earliest:string){
  const table=obj(data.timetable);
  if(data.lineId!==line||data.direction!==directionFor(line,from,to)||table.departureStopId!==from)return null;
  if(![from,to].every(id=>rows(data.stops).some(stop=>stop.id===id&&stop.name===timetableStations[id]+' Underground Station')))return null;
  const routes=rows(table.routes);
  if(routes.length!==1)return null;
  const route=routes[0],schedules=rows(route.schedules),day=new Date(date+'T12:00:00Z').getUTCDay();
  if(schedules.some(s=>typeof s.name!=='string'||!Object.hasOwn(weekdays,s.name)))return null;
  const matches=schedules.filter(s=>weekdays[String(s.name)].includes(day));
  if(matches.length!==1||!Array.isArray(matches[0].knownJourneys))return null;
  const offsets=new Map<string,number>(),seen=new Set<string>();
  for(const interval of rows(route.stationIntervals)){
    const id=interval.id;
    if(typeof id!=='string'||!/^\d+$/.test(id)||seen.has(id))return null;
    seen.add(id);
    const stops=rows(interval.intervals).filter(s=>s.stopId===to);
    if(!stops.length)continue;
    const offset=stops[0].timeToArrival;
    if(stops.length!==1||typeof offset!=='number'||!Number.isSafeInteger(offset)||offset<1||offset>120)return null;
    offsets.set(id,offset);
  }
  const [hour,minute]=time.split(':').map(Number),target=hour*60+minute;
  const found=new Map<string,{depart:string;arrive:string}>();
  for(const trip of rows(matches[0].knownJourneys)){
    if(typeof trip.hour!=='string'||!/^\d{1,2}$/.test(trip.hour)||typeof trip.minute!=='string'||!/^\d{1,2}$/.test(trip.minute)||!Number.isSafeInteger(trip.intervalId))continue;
    const h=Number(trip.hour),m=Number(trip.minute),offset=offsets.get(String(trip.intervalId));
    if(h<5||h>23||m>59||offset===undefined)continue;
    const depart=h*60+m,arrive=depart+offset,delta=arriveBy?target-arrive:depart-target;
    if(arrive>=24*60||delta<0||delta>120||asClock(depart)<earliest)continue;
    const row={depart:asClock(depart),arrive:asClock(arrive)};
    found.set(row.depart+' '+row.arrive,row);
  }
  const ordered=[...found.values()].sort((a,b)=>arriveBy?b.arrive.localeCompare(a.arrive)||b.depart.localeCompare(a.depart):a.depart.localeCompare(b.depart)||a.arrive.localeCompare(b.arrive));
  return {pattern:String(matches[0].name),rows:ordered.slice(0,3)};
}
export async function studentTubeTimetable(input:unknown,allowed:()=>Promise<boolean>):Promise<TimetableResult>{
  const body=obj(input),{line,from,to,date,time,when}=body;
  if(body.consent!==true||Object.keys(body).some(k=>!['line','from','to','date','time','when','consent'].includes(k))||
    (line!=='bakerloo'&&line!=='jubilee')||typeof from!=='string'||typeof to!=='string'||!directionFor(line,from,to)||
    !calendarDate(date)||!validClockTime(time)||(when!=='depart'&&when!=='arrive'))throw new HttpError(400,'Choose two different stations on one listed line, a London date and a time.');
  const today=localDateTime(Date.now(),zone);
  if(date<today.date||date>addLocalDays(today.date,7)||time<'05:00'||time>'23:00'||(date===today.date&&time<today.time))throw new HttpError(400,'Choose a future time from 05:00 to 23:00 London time, today or within the next seven days.');
  const base={date,from,to,line:line as TimetableLine,rows:[]};
  const result=(message:string):TimetableResult=>({...base,checkedAt:Date.now(),message});
  if(date.slice(5)>='12-24'||date.slice(5)<='01-02')return result('Holiday service can differ. Check your date in the TfL Journey Planner.');
  const source='https://api.tfl.gov.uk/Line/'+line+'/Timetable/'+from+'/to/'+to;
  const signal=AbortSignal.timeout(6500);
  let data:ObjectRow;
  try{
    if(!ordinaryDay(await publicJson(holidays,100_000,signal),date))return result('The ordinary service pattern could not be confirmed for this date. Check the TfL Journey Planner.');
  }catch{return result('The public holiday calendar is unavailable. Check the TfL Journey Planner for your date.');}
  if(!await allowed())throw new HttpError(404,'Student Tube timetables are unavailable.');
  try{data=await publicJson(source,500_000,signal);}catch{return result('TfL’s timetable is unavailable. Try again or open the TfL Journey Planner.');}
  const checked=localDateTime(Date.now(),zone);
  if(checked.date>date)return result('This travel date has passed.');
  const schedule=timetableRows(data,line,from,to,date,time,when==='arrive',checked.date===date?checked.time:'00:00');
  if(!schedule)return {...result('TfL did not verify a direct timetable for this selection.'),source};
  return {...result(schedule.rows.length?'Published Tube timetable. Check live service before travelling.':'No matching published train within two hours of your selected time. Check the TfL Journey Planner.'),...schedule,source};
}
