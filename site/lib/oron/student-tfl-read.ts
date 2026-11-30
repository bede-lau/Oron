import {HttpError} from './auth';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {readBounded} from './public-page-watch';
import type {StudentGrant} from './student-workspace';

export const studentTfLApi='https://api.tfl.gov.uk';
const leaseKey='provider:tfl';
type TfLReadContext={grant:StudentGrant;allowed:()=>boolean|Promise<boolean>;unavailable:()=>Error;upstream:()=>Error;signal?:AbortSignal};

/** One bounded, anonymous TfL read for a current student-scoped request. */
export async function readStudentTfL({grant,allowed,unavailable,upstream,signal}:TfLReadContext,path:string):Promise<unknown>{
 if(!await allowed())throw unavailable();
 const lease=await claimMonitorFetch(leaseKey,Date.now(),30_000);
 if(!lease){if(!await allowed())throw unavailable();throw upstream();}
 try{
  if(!await allowed())throw unavailable();
  if(!await reserveMonitorRead('tfl',Date.now(),grant.scope))throw new HttpError(429,'Too many TfL checks. Try again in a minute.');
  if(!await allowed())throw unavailable();
  try{
   const timeout=AbortSignal.timeout(7000);
   const response=await fetch(studentTfLApi+path,{method:'GET',credentials:'omit',redirect:'manual',cache:'no-store',
    headers:{Accept:'application/json'},signal:signal?AbortSignal.any([signal,timeout]):timeout});
   if(!response.ok||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')){
    await response.body?.cancel().catch(()=>{});
    throw upstream();
   }
   const data:unknown=JSON.parse(await readBounded(response,512_000));
   if(!await allowed())throw unavailable();
   return data;
  }catch{
   if(!await allowed())throw unavailable();
   throw upstream();
  }
 }finally{await releaseMonitorFetch(leaseKey,lease);}
}
