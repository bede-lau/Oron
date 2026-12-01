import {HttpError} from './auth';
import {readBounded} from './public-page-watch';
import {seal,unseal} from './store';
import {withStudentReadToken} from './student-google-calendar';
import type {StudentGrant} from './student-workspace';

const limit=10,warmupMs=3000;
const unavailable=()=>new HttpError(502,'Google Contacts could not verify this search. Try again.');
const cancelled=()=>new HttpError(409,'Contact search cancelled.');
const normalized=(name:string)=>name.trim().replace(/\s+/gu,' ').normalize('NFC').toLowerCase();
const plain=(value:unknown,max:number):value is string=>typeof value==='string'&&value.length<=max&&value.trim().length>0&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value);
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
export type StudentContactMatch={name:string;emails?:string[]};
export type StudentContactsResult={checkedAt:number;coverage:'bounded';atLimit:boolean;matches:(StudentContactMatch&{selection?:string})[]};
type ContactCandidate=StudentContactMatch&{resourceName:string};
type SelectionProof={version:string;resourceName:string;name:string;emailDigest:string|null;expires:number};

async function warm(signal:AbortSignal){
 if(signal.aborted)throw cancelled();
 await new Promise<void>((resolve,reject)=>{
  const abort=()=>{clearTimeout(timer);reject(cancelled());};
  const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},warmupMs);
  signal.addEventListener('abort',abort,{once:true});
 });
}
async function people(access:string,query:string,emails:boolean,signal:AbortSignal){
 if(signal.aborted)throw cancelled();
 const url=new URL('https://people.googleapis.com/v1/people:searchContacts');
 const fields='resourceName,names(displayName,metadata/source/type)'+(emails?',emailAddresses(value,metadata/source/type)':'');
 url.search=new URLSearchParams({query,readMask:emails?'names,emailAddresses':'names',fields:'results/person('+fields+')',sources:'READ_SOURCE_TYPE_CONTACT',pageSize:String(limit)}).toString();
 let response:Response;
 try{response=await fetch(url,{method:'GET',credentials:'omit',cache:'no-store',redirect:'manual',headers:{Authorization:'Bearer '+access,Accept:'application/json'},signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});}
 catch{throw signal.aborted?cancelled():unavailable();}
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw unavailable();}
 if(!response.ok){
  await response.body?.cancel();
  if(response.status===401||response.status===403)throw new HttpError(409,'Google did not authorize this Contacts request. Check the connection.');
  if(response.status===429)throw new HttpError(429,'Google Contacts is busy. Try again later.');
  throw unavailable();
 }
 if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')){await response.body?.cancel();throw unavailable();}
 let data:unknown;
 try{data=JSON.parse(await readBounded(response,100_000));}catch{throw unavailable();}
 if(!object(data)||Object.keys(data).some(k=>k!=='results'))throw unavailable();
 // Protobuf JSON omits the empty repeated results field.
 const rows=data.results===undefined?[]:data.results;
 if(!Array.isArray(rows)||rows.length>limit)throw unavailable();
 return rows as unknown[];
}
function fieldValues(values:unknown,field:'displayName'|'value'):string[]{
 if(!Array.isArray(values)||values.length>50)throw unavailable();
 return values.map(entry=>{
  if(!object(entry)||!plain(entry[field],field==='displayName'?160:254))throw unavailable();
  if(entry.metadata!==undefined&&(!object(entry.metadata)||!object(entry.metadata.source)||entry.metadata.source.type!=='CONTACT'))throw unavailable();
  const value=entry[field] as string;
  if(field==='value'&&!/^[^\s<>@]+@[^\s<>@]+$/u.test(value))throw unavailable();
  return value;
 });
}

const proofContext=(g:StudentGrant,version:string)=>JSON.stringify(['student-contact-match-v1',g.scope,g.generation,version]);
async function emailDigest(values:string[]){
 const stable=JSON.stringify([...new Set(values)].sort((a,b)=>a.localeCompare(b)));
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(stable));
 return Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
}
async function selectionToken(g:StudentGrant,version:string,candidate:ContactCandidate):Promise<string>{
 const proof:SelectionProof={version,resourceName:candidate.resourceName,name:candidate.name,emailDigest:candidate.emails===undefined?null:await emailDigest(candidate.emails),expires:Date.now()+5*60_000};
 const token=await seal(JSON.stringify(proof),proofContext(g,version));
 if(token.length>3000)throw unavailable();
 return token;
}
function candidateHasUniqueAddress(candidate:ContactCandidate,all:ContactCandidate[]){
 const own=candidate.emails??[];
 return own.some(email=>!all.some(other=>other!==candidate&&(other.emails??[]).some(value=>value.toLowerCase()===email.toLowerCase())));
}

export async function searchStudentContacts(g:StudentGrant,version:unknown,name:unknown,includeEmail:unknown,includeSelection:unknown,signal:AbortSignal):Promise<StudentContactsResult>{
 if(!plain(name,100)||includeEmail!==undefined&&typeof includeEmail!=='boolean'||includeSelection!==undefined&&typeof includeSelection!=='boolean'||typeof version!=='string')throw new HttpError(400,'Enter a saved display name of up to 100 characters and choose whether to show email addresses.');
 const emails=includeEmail===true,term=name.trim(),match=normalized(term);
 return withStudentReadToken({...g,readService:'contacts'},version,async(access,stillConnected)=>{
  // Google uses a lazy search index. The warm-up carries no name or email request.
  await people(access,'',false,signal);
  await warm(signal);
  await stillConnected();
  const rows=await people(access,term,emails,signal),seen=new Set<string>();
  const candidates:ContactCandidate[]=[];
  for(const row of rows){
   if(!object(row)||!object(row.person))throw unavailable();
   const person=row.person,id=person.resourceName;
   if(typeof id!=='string'||!/^people\/[a-zA-Z0-9_-]{1,128}$/.test(id)||seen.has(id)||object(person.metadata)&&person.metadata.deleted===true)throw unavailable();
   seen.add(id);
   const names=fieldValues(person.names,'displayName');
   if(!names.length)throw unavailable();
   const savedEmails=emails&&person.emailAddresses!==undefined?fieldValues(person.emailAddresses,'value'):[];
   const exact=names.find(display=>normalized(display)===match);
   if(exact!==undefined)candidates.push({resourceName:id,name:exact,...(emails?{emails:[...new Set(savedEmails)]}:{})});
  }
  if(signal.aborted)throw cancelled();
  const atLimit=rows.length===limit;
  const matches:StudentContactsResult['matches']=candidates.map(({name:display,emails:savedEmails})=>({name:display,...(emails?{emails:savedEmails}:{} )}));
  if(includeSelection===true&&!atLimit){
   for(let i=0;i<candidates.length;i++){
    const candidate=candidates[i];
    if(candidates.length===1||emails&&candidateHasUniqueAddress(candidate,candidates))matches[i].selection=await selectionToken(g,version,candidate);
   }
  }
  return {checkedAt:Date.now(),coverage:'bounded',atLimit,matches};
 },signal);
}

async function selectedContact(access:string,proof:SelectionProof,includeEmail:boolean,signal?:AbortSignal){
 const id=proof.resourceName.slice('people/'.length);
 const url=new URL('https://people.googleapis.com/v1/people/'+encodeURIComponent(id));
 const personFields=includeEmail?'names,emailAddresses,metadata':'names,metadata';
 const fields=includeEmail?'resourceName,names(displayName,metadata/source/type),emailAddresses(value,metadata/source/type),metadata(sources(type,id))':'resourceName,names(displayName,metadata/source/type),metadata(sources(type,id))';
 url.search=new URLSearchParams({personFields,fields,sources:'READ_SOURCE_TYPE_CONTACT'}).toString();
 let response:Response;
 try{response=await fetch(url,{method:'GET',credentials:'omit',cache:'no-store',redirect:'manual',headers:{Authorization:'Bearer '+access,Accept:'application/json'},signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000)});}
 catch{throw signal?.aborted?cancelled():unavailable();}
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw unavailable();}
 if(response.status===404){await response.body?.cancel();throw new HttpError(409,'This contact changed or is no longer available. Search again.');}
 if(!response.ok){await response.body?.cancel();if(response.status===401||response.status===403)throw new HttpError(409,'Google did not authorize this Contacts request. Check the connection.');if(response.status===429)throw new HttpError(429,'Google Contacts is busy. Try again later.');throw unavailable();}
 if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')){await response.body?.cancel();throw unavailable();}
 let data:unknown;
 try{data=JSON.parse(await readBounded(response,100_000));}catch{throw unavailable();}
 if(!object(data)||Object.keys(data).some(key=>!['resourceName','names','emailAddresses','metadata'].includes(key))||data.resourceName!==proof.resourceName)throw new HttpError(409,'This contact changed. Search again.');
 const metadata=data.metadata;
 if(!object(metadata)||metadata.deleted===true||!Array.isArray(metadata.sources)||!metadata.sources.some(source=>object(source)&&source.type==='CONTACT'))throw new HttpError(409,'This contact source changed. Search again.');
 const names=fieldValues(data.names,'displayName');
 if(!names.includes(proof.name))throw new HttpError(409,'This contact name changed. Search again.');
 if(includeEmail){
  const fresh=data.emailAddresses===undefined?[]:[...new Set(fieldValues(data.emailAddresses,'value'))];
  if(typeof proof.emailDigest!=='string'||await emailDigest(fresh)!==proof.emailDigest)throw new HttpError(409,'This contact’s saved email details changed. Search again.');
  return {name:proof.name,emails:fresh};
 }
 return {name:proof.name};
}

export async function confirmStudentContactMatch(g:StudentGrant,version:unknown,selection:unknown,signal?:AbortSignal){
 if(typeof version!=='string'||typeof selection!=='string'||selection.length>3000)throw new HttpError(400,'Choose a contact search result to confirm.');
 let proof:SelectionProof;
 try{proof=JSON.parse(await unseal(selection,proofContext(g,version))) as SelectionProof;}catch{throw new HttpError(409,'This contact selection expired or changed. Search again.');}
 if(!proof||proof.version!==version||typeof proof.resourceName!=='string'||!/^people\/[a-zA-Z0-9_-]{1,128}$/.test(proof.resourceName)||!plain(proof.name,160)||!Number.isSafeInteger(proof.expires)||proof.expires<=Date.now()||proof.emailDigest!==null&&(typeof proof.emailDigest!=='string'||!/^[0-9a-f]{64}$/.test(proof.emailDigest)))throw new HttpError(409,'This contact selection expired or changed. Search again.');
 const includeEmail=proof.emailDigest!==null;
 const match=await withStudentReadToken({...g,readService:'contacts'},version,async(access,stillConnected)=>{
  const value=await selectedContact(access,proof,includeEmail,signal);
  await stillConnected();
  if(proof.expires<=Date.now())throw new HttpError(409,'This contact selection expired. Search again.');
  return value;
 },signal);
 if(signal?.aborted)throw cancelled();
 return {checkedAt:Date.now(),match};
}
