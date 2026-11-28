import {HttpError} from './auth';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {readTubeStatus,tubeStatusLabel} from './student-tube-status';
import {tubeLines,tubeStatusPage,type TubeLine} from './tube-lines';
import {studentGrantCurrent,studentTubeStatusEnabled,type StudentGrant} from './student-workspace';

const unavailable=()=>new HttpError(404,'Student Tube status is unavailable.');
export async function studentTubeStatusNow(g:StudentGrant,input:unknown,signal?:AbortSignal){
 const allowed=async()=>!signal?.aborted&&studentTubeStatusEnabled(g.actor)&&await studentGrantCurrent(g);
 if(!await allowed())throw unavailable();
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).join(',')!=='line'||typeof (input as {line?:unknown}).line!=='string'||!Object.hasOwn(tubeLines,(input as {line:string}).line))throw new HttpError(400,'Choose one Tube line.');
 const line=(input as {line:TubeLine}).line;
 const lease=await claimMonitorFetch('provider:tfl',Date.now(),30_000);
 if(!await allowed()){if(lease)await releaseMonitorFetch('provider:tfl',lease);throw unavailable();}
 if(!lease)throw new HttpError(503,'TfL status is busy. Try again shortly.');
 try{
  if(!await reserveMonitorRead('tfl',Date.now(),g.scope))throw new HttpError(429,'TfL status is busy. Try again shortly.');
  if(!await allowed())throw unavailable();
  // Workerd rejects redirect:error; manual mode plus the parser's !ok check refuses every redirect.
  const reader:typeof fetch=async(url,init)=>{
   if(!await allowed())throw unavailable();
   return fetch(url,{...init,redirect:'manual',credentials:'omit',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(9000)]):AbortSignal.timeout(9000)});
  };
  let snapshot;
  try{snapshot=await readTubeStatus(line,Date.now(),reader);}catch{if(!await allowed())throw unavailable();throw new HttpError(503,'TfL status is unavailable. Try again shortly.');}
  if(!await allowed())throw unavailable();
  return {line,label:tubeLines[line]+' line · '+tubeStatusLabel(snapshot),observedAt:snapshot.observed,url:tubeStatusPage};
 }finally{await releaseMonitorFetch('provider:tfl',lease);}
}
