import {HttpError} from './auth';
import {secContactReady,secIssuerPage,verifiedStudentFilings,type SecIssuer} from './sec-filings';
import {runtime} from './store';
import {studentMutationGuard,studentSecFilingsEnabled,studentWatchGrantEnabled,type StudentGrant} from './student-workspace';

export const secWatchCoverage='Newly seen SEC Form 8-K, 10-Q and 10-K filings, including amendments, for this issuer. Checks cover the latest 50 matching filings by filed date. Alerts give the official filed day and index link. The watch remembers up to 200 accessions. Older or late-indexed filings below its retained cutoff can be missed. Same-day order does not indicate filing time.';
export type StudentFilingNotice={kind:'Filed';issuer:SecIssuer;id:string;form:string;title:string;filedDate:string;url:string};
export const secWatchIssuer=(value:unknown):SecIssuer|null=>{
  for(const issuer of ['AAPL','MSFT'] as const)if(value===issuer||value===secIssuerPage(issuer))return issuer;
  return null;
};
export const secWatchChanged='SEC watch access or operator contact changed. Stop this watch and review a new one.';
export async function secWatchPermission(g:StudentGrant,expected?:string){
  const allows=()=>studentWatchGrantEnabled(g)&&studentSecFilingsEnabled(g.actor);
  if(!allows())throw new HttpError(404,'SEC filing watches are unavailable for this student.');
  const contact=runtime().SEC_CONTACT_EMAIL;
  if(!secContactReady(contact))throw new HttpError(409,'SEC filing watches need a configured operator contact. Check the public EDGAR issuer page instead.');
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('sec-watch-contact-v1:'+contact));
  const binding=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  const current=()=>allows()&&runtime().SEC_CONTACT_EMAIL===contact;
  if(!current()||expected!==undefined&&expected!==binding)throw new HttpError(409,secWatchChanged);
  return {binding,contact,current};
}
export async function savedSecWatchPermission(g:StudentGrant,expected:unknown){
  if(typeof expected!=='string'||expected.length!==64)return null;
  try{return await secWatchPermission(g,expected);}catch{return null;}
}

type Baseline={floor:string;seen:[string,string][]};
const rank=(date:string,id:string)=>date+':'+id;
export async function observeSecWatch(g:StudentGrant,url:string,raw:string|null,binding:unknown){
  const issuer=secWatchIssuer(url),permission=await savedSecWatchPermission(g,binding);
  if(!issuer||url!==secIssuerPage(issuer)||!permission)throw new Error(secWatchChanged);
  const all=await verifiedStudentFilings(issuer,permission.contact,{...studentMutationGuard(g),stillEnrolled:permission.current});
  if(!permission.current())throw new Error(secWatchChanged);
  const window=all.slice(0,50);
  // The initial read is silent. Don't later announce history hidden below its initial cutoff.
  const previous:Baseline=raw?JSON.parse(raw):{floor:all[50]?rank(all[50].filedDate,all[50].accession):'',seen:[]};
  const seen=new Map(previous.seen),changes:StudentFilingNotice[]=[];
  for(const {accession,form,filedDate,url} of window){
    if(rank(filedDate,accession)<=previous.floor)continue;
    if(raw&&!seen.has(accession))changes.push({kind:'Filed',issuer,id:accession,form,title:issuer+' Form '+form,filedDate,url});
    seen.set(accession,filedDate);
  }
  // Keep old IDs across temporary removal. On eviction, advance a durable lower bound
  // so a returning unchanged old filing cannot trigger a second notification.
  const retained=[...seen].sort(([a,ad],[b,bd])=>rank(bd,b).localeCompare(rank(ad,a)));
  const removed=retained[200],floor=removed?rank(removed[1],removed[0]):previous.floor;
  return {baseline:JSON.stringify({floor,seen:retained.slice(0,200)}),changes};
}
