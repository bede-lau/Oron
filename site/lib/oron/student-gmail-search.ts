import {HttpError} from './auth';
import {studentReadBinding,withStudentReadToken} from './student-google-calendar';
import {projectGmailSearchHeader} from './student-gmail';
import {hash} from './student-google-provider';
import {seal,unseal} from './store';
import type {StudentGrant} from './student-workspace';

const unavailable=()=>new HttpError(502,'Google could not search the Inbox. Try again.');
const changed=()=>new HttpError(409,'The Inbox search or connection changed. Search again.');
const limit=12;
const validToken=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=1024&&!/[\u0000-\u001f\u007f-\u009f]/.test(value);
const idPattern=/^[-a-zA-Z0-9_]{1,128}$/;

async function pageJson(response:Response){
 if(!response.body)throw unavailable();
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536)throw unavailable();chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 try{const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(!value||typeof value!=='object'||Array.isArray(value))throw unavailable();return value as Record<string,unknown>;}catch{throw unavailable();}
}

export async function searchStudentGmail(g:StudentGrant,version:unknown,metadataVersion:unknown,query:unknown,consent:unknown,cursor:unknown,signal:AbortSignal){
 if(consent!=='search'||typeof query!=='string'||!query.trim()||query.length>500)throw new HttpError(400,'Enter a Gmail search of up to 500 characters.');
 const metadata={...g,readService:'gmail' as const},content={...g,readService:'gmail-content' as const};
 const identity=async()=>{const [a,b]=await Promise.all([studentReadBinding(metadata,metadataVersion),studentReadBinding(content,version)]);if(a.sub!==b.sub)throw changed();};
 await identity();
 const queryHash=await hash(query),context=g.scope+':gmail-search-cursor';let pageToken:string|undefined;
 if(cursor!==undefined){
  try{
   if(typeof cursor!=='string'||cursor.length>4000||!/^[A-Za-z0-9+/]+={0,2}\.[A-Za-z0-9+/]+={0,2}$/.test(cursor))throw changed();
   const pick=JSON.parse(await unseal(cursor,context));
   if(pick.generation!==g.generation||pick.version!==version||pick.metadataVersion!==metadataVersion||pick.queryHash!==queryHash||typeof pick.expires!=='number'||pick.expires<=Date.now()||!validToken(pick.token))throw changed();
   pageToken=pick.token;
  }catch{throw changed();}
 }
 return withStudentReadToken(content,version,async(access,contentConnected)=>withStudentReadToken(metadata,metadataVersion,async(metadataAccess,metadataConnected)=>{
  if(signal.aborted)throw unavailable();await identity();await contentConnected();await metadataConnected();
  const url=new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
  url.search=new URLSearchParams({q:query,labelIds:'INBOX',includeSpamTrash:'false',maxResults:String(limit),fields:'messages(id),nextPageToken',...(pageToken?{pageToken}:{})}).toString();
  let response:Response;try{response=await fetch(url,{headers:{Authorization:'Bearer '+access},cache:'no-store',redirect:'manual',signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])});}catch{throw unavailable();}
  if(response.status>=300&&response.status<400){await response.body?.cancel();throw unavailable();}
  if(response.status===401||response.status===403){await response.body?.cancel();throw changed();}
  if(!response.ok){await response.body?.cancel();throw unavailable();}
  const page=await pageJson(response);
  if(page.messages!==undefined&&!Array.isArray(page.messages))throw unavailable();
  const items=(page.messages??[]) as {id?:unknown}[];
  if(items.length>limit||page.nextPageToken!==undefined&&(!validToken(page.nextPageToken)||page.nextPageToken===pageToken))throw unavailable();
  const ids=new Set<string>();for(const item of items){if(typeof item?.id!=='string'||!idPattern.test(item.id))throw unavailable();ids.add(item.id);}
  const headers:NonNullable<Awaited<ReturnType<typeof projectGmailSearchHeader>>['header']>[]=[];let skipped=0;
  const list=[...ids];
  for(let i=0;i<list.length;i+=3){
   if(signal.aborted)throw unavailable();await identity();await contentConnected();await metadataConnected();
   for(const result of await Promise.all(list.slice(i,i+3).map(id=>projectGmailSearchHeader(g,metadataVersion,metadataAccess,id)))){
    if(result.header)headers.push(result.header);else skipped++;
   }
  }
  if(signal.aborted)throw unavailable();await contentConnected();await metadataConnected();await identity();if(signal.aborted)throw unavailable();
  const next=typeof page.nextPageToken==='string'?await seal(JSON.stringify({generation:g.generation,version,metadataVersion,queryHash,token:page.nextPageToken,expires:Date.now()+600000}),context):undefined;
  return {headers,checked:list.length-skipped,skipped,checkedAt:Date.now(),...(next?{cursor:next}:{})};
 }));
}
