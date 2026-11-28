import {HttpError} from './auth';
import {readBounded} from './public-page-watch';
import {withStudentReadToken} from './student-google-calendar';
import type {StudentGrant} from './student-workspace';

const limit=10,warmupMs=3000;
const unavailable=()=>new HttpError(502,'Google Contacts could not verify this search. Try again.');
const cancelled=()=>new HttpError(409,'Contact search cancelled.');
const normalized=(name:string)=>name.trim().replace(/\s+/gu,' ').normalize('NFC').toLowerCase();
const plain=(value:unknown,max:number):value is string=>typeof value==='string'&&value.length<=max&&value.trim().length>0&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value);
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
export type StudentContactsResult={checkedAt:number;coverage:'bounded';atLimit:boolean;matches:{name:string;emails?:string[]}[]};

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

export async function searchStudentContacts(g:StudentGrant,version:unknown,name:unknown,includeEmail:unknown,signal:AbortSignal):Promise<StudentContactsResult>{
 if(!plain(name,100)||includeEmail!==undefined&&typeof includeEmail!=='boolean')throw new HttpError(400,'Enter a saved display name of up to 100 characters and choose whether to show email addresses.');
 const emails=includeEmail===true,term=name.trim(),match=normalized(term);
 return withStudentReadToken({...g,readService:'contacts'},version,async(access,stillConnected)=>{
  // Google uses a lazy search index. The warm-up carries no name or email request.
  await people(access,'',false,signal);
  await warm(signal);
  await stillConnected();
  const rows=await people(access,term,emails,signal),seen=new Set<string>();
  const matches:StudentContactsResult['matches']=[];
  for(const row of rows){
   if(!object(row)||!object(row.person))throw unavailable();
   const person=row.person,id=person.resourceName;
   if(typeof id!=='string'||!/^people\/[a-zA-Z0-9_-]{1,128}$/.test(id)||seen.has(id)||object(person.metadata)&&person.metadata.deleted===true)throw unavailable();
   seen.add(id);
   const names=fieldValues(person.names,'displayName');
   if(!names.length)throw unavailable();
   const savedEmails=emails&&person.emailAddresses!==undefined?fieldValues(person.emailAddresses,'value'):[];
   const exact=names.find(display=>normalized(display)===match);
   if(exact!==undefined)matches.push({name:exact,...(emails?{emails:[...new Set(savedEmails)]}:{})});
  }
  if(signal.aborted)throw cancelled();
  return {checkedAt:Date.now(),coverage:'bounded',atLimit:rows.length===limit,matches};
 });
}
