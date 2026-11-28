import {HttpError} from './auth';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {discoverSwishShoes,readSwishVariant,ukShoeSize} from './retail-variants';
import {studentGrantCurrent,studentShoeComparisonEnabled,type StudentGrant} from './student-workspace';

const endpoint='https://swishbasketball.co.uk/api/2026-10/graphql.json';
const scope='First 32 products in SwiSh’s UK men’s basketball-performance collection, up to 40 variants per product; up to two matching variants rechecked.';
const unavailable=()=>new HttpError(404,'Student shoe comparison is unavailable.');
type Offer={title:string;size:string;pence:number;url:string;observedAt:number;availability:'in_stock'};
export async function studentShoeComparison(g:StudentGrant,input:unknown,signal?:AbortSignal){
 if(!studentShoeComparisonEnabled(g.actor)||!await studentGrantCurrent(g))throw unavailable();
 if(!input||typeof input!=='object'||Array.isArray(input))throw new HttpError(400,'Choose a UK shoe size and GBP item budget.');
 const {size,capPence,inclusive}=input as Record<string,unknown>;
 if(!ukShoeSize(size)||typeof capPence!=='number'||!Number.isSafeInteger(capPence)||capPence<1||capPence>9999999||typeof inclusive!=='boolean')throw new HttpError(400,'Choose a valid UK shoe size and GBP item budget.');
 const allowed=async()=>!signal?.aborted&&studentShoeComparisonEnabled(g.actor)&&await studentGrantCurrent(g);
 const result=(offers:Offer[],status:'complete'|'incomplete',message:string)=>({status,offers,message,scope,checkedAt:Date.now()});
 const lease=await claimMonitorFetch('provider:swish',Date.now(),60_000);
 if(!lease)return result([],'incomplete','The retailer is busy. Try again shortly. Delivery and the final total are unverified.');
 try{
  const reader:typeof fetch=async(input,init)=>{
   if(String(input)!==endpoint||!await allowed())throw Error('Read unavailable.');
   if(!await reserveMonitorRead('publisher',Date.now(),g.scope)||!await allowed())throw Error('Read allowance reached.');
   const response=await fetch(endpoint,{...init,redirect:'manual',credentials:'omit',cache:'no-store',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(8500)]):AbortSignal.timeout(8500)});
   const now=Date.now(),date=Date.parse(response.headers.get('date')||''),age=response.headers.get('age')??'0';
   if(response.status>=300&&response.status<400||!Number.isFinite(date)||date>now+60000||!/^\d{1,5}$/.test(age)||Math.max(now-date,Number(age)*1000)>300000){await response.body?.cancel();throw Error('Retailer evidence is unavailable or stale.');}
   return response;
  };
  const candidates=await discoverSwishShoes(size,capPence,inclusive,reader),offers:Offer[]=[];let failed=false;
  for(const candidate of candidates){
   if(!await allowed())throw unavailable();
   try{
    const v=await readSwishVariant(candidate.link,size,reader,Date.now());
    if(!v.available||v.title!==candidate.title||v.pence!==candidate.pence||/https?:\/\/|www\.|@|\b[a-z\d-]+\.[a-z]{2,}\b/i.test(v.title)){failed=true;continue;}
    offers.push({title:v.title,size:'UK '+size,pence:v.pence,url:candidate.link,observedAt:v.observed,availability:'in_stock'});
   }catch{failed=true;}
  }
  if(!await allowed())throw unavailable();
  if(!candidates.length)return result([],'complete','No matching in-stock variants were found in the checked page. Delivery and the final total are unverified.');
  if(failed)return result(offers,'incomplete','Some variants could not be verified. Delivery and the final total are unverified.');
  return result(offers,'complete','These variants matched the item-price limit when checked. Delivery and the final total are unverified.');
 }catch(error){
  if(!await allowed())throw unavailable();
  if(error instanceof HttpError)throw error;
  return result([],'incomplete','The retailer could not verify this comparison. Try again later. Delivery and the final total are unverified.');
 }finally{await releaseMonitorFetch('provider:swish',lease);}
}
