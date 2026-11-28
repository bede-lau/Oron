import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {readBounded} from './public-page-watch';
import {exactTubeLine,tubeApiUrl,tubeLines,tubeStatusPage,type TubeLine} from './tube-lines';

// TfL /Line/Meta/Severity for "tube". Code 20 is scheduled service closure.
const severity=['Special Service','Closed','Suspended','Part Suspended','Planned Closure','Part Closure','Severe Delays','Reduced Service','Bus Service','Minor Delays','Good Service','Part Closed','Exit Only','No Step Free Access','Change of frequency','Diverted','Not Running','Issues Reported','No Issues','Information','Service Closed'];
export type TubeObservation={kind:'Observed';id:string;url:string;title:string;observed:number;published?:undefined};
type Snapshot={codes:number[];observed:number};
export const tubeStatusLabel=(snapshot:Snapshot)=>snapshot.codes.map(code=>severity[code]).join(', ');
const invalid=()=>new Error('TfL could not verify a fresh current state for that Tube line.');
function periodTime(value:unknown){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(value))throw invalid();
 const at=Date.parse(value);if(!Number.isFinite(at)||new Date(at).toISOString().slice(0,19)!==value.slice(0,19))throw invalid();
 return at;
}
export async function readTubeStatus(line:TubeLine,now:number,reader:typeof fetch=fetch):Promise<Snapshot>{
 const response=await reader(tubeApiUrl(line),{headers:{Accept:'application/json','User-Agent':'Oron public status monitor'},redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(9000)});
 const date=Date.parse(response.headers.get('date')||''),age=response.headers.get('age')??'0';
 if(!response.ok||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')||!Number.isFinite(date)||
    date>now+60_000||!/^\d{1,6}$/.test(age)||Math.max(now-date,Number(age)*1000)>300_000){
  await response.body?.cancel();throw invalid();
 }
 const observed=Math.min(date,now-Number(age)*1000),data=JSON.parse(await readBounded(response,96_000));
 if(!Array.isArray(data)||data.length!==1)throw invalid();
 const row=data[0];if(row?.id!==line||row.name!==tubeLines[line]||row.modeName!=='tube'||!Array.isArray(row.lineStatuses)||row.lineStatuses.length>40)throw invalid();
 const codes=new Set<number>();
 for(const item of row.lineStatuses){
  const code=item?.statusSeverity;
  if(!Number.isInteger(code)||code<0||code>=severity.length||item.statusSeverityDescription!==severity[code]||
     (item.lineId!==undefined&&item.lineId!==line)||!Array.isArray(item.validityPeriods)||item.validityPeriods.length>60)throw invalid();
  let active=item.validityPeriods.length===0;
  for(const period of item.validityPeriods){
   const from=periodTime(period?.fromDate),to=periodTime(period?.toDate);if(to<=from)throw invalid();
   // "isNow" is a provider category flag. Check the dated validity interval for the observation.
   if(from<=observed && now<to)active=true;
  }
  if(active)codes.add(code);
 }
 if(!codes.size||(codes.size>1&&codes.has(10)))throw invalid();
 return {codes:[...codes].sort((a,b)=>a-b),observed};
}
export async function observeStudentTube(scope:string,url:string,raw:string|null,now:number) {
 const line=exactTubeLine(url);if(!line||tubeApiUrl(line)!==url)throw invalid();
 const lease=await claimMonitorFetch('provider:tfl',Date.now(),30_000);if(!lease)throw invalid();
 let current:Snapshot;
 try{
  if(!await reserveMonitorRead('tfl',Date.now(),scope))throw invalid();
  current=await readTubeStatus(line,now);
 }finally{await releaseMonitorFetch('provider:tfl',lease);}
 const previous:Snapshot|null=raw?JSON.parse(raw):null;
 if(previous&&current.observed<previous.observed)throw invalid();
 const name=tubeLines[line]+' line';
 const latest:TubeObservation={kind:'Observed',id:line,url:tubeStatusPage,title:name+' · '+tubeStatusLabel(current),observed:current.observed};
 const different=previous&&previous.codes.join(',')!==current.codes.join(',');
 if(different&&previous.observed===current.observed)throw invalid();
 const changes=different?[{...latest,id:line+'-'+current.observed,title:name+' · '+tubeStatusLabel(previous)+' → '+tubeStatusLabel(current)}]:[];
 return {baseline:JSON.stringify(current),changes,latest:[latest]};
}
