import {decodeMailHeader} from './mail-header';
import {HttpError} from './auth';
import {withStudentReadToken} from './student-google-calendar';
import type {StudentGrant} from './student-workspace';

const collection='https://gmail.googleapis.com/gmail/v1/users/me/messages';
const limit=12;
const unavailable=()=>new HttpError(502,'Google could not return the Inbox headers. Try again.');
const normalize=(s:string)=>s.normalize('NFC').trim().toLowerCase();
const safeText=(s:string)=>s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').trim();

async function gmailGet(url:URL,access:string,mayDisappear=false){
 let r:Response;
 try{r=await fetch(url,{headers:{Authorization:'Bearer '+access},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)});}catch{throw unavailable();}
 if(r.status===404&&mayDisappear)return null;
 if(r.status===401||r.status===403)throw new HttpError(409,'Google could not authorize this Inbox read. Check your Google permissions or reconnect.');
 if(!r.ok)throw unavailable();
 try{const value:unknown=await r.json();if(!value||typeof value!=='object'||Array.isArray(value))throw unavailable();return value as Record<string,unknown>;}catch{throw unavailable();}
}

type Header={subject:string;from:string;received:string};
async function message(access:string,id:string,exact:string|null):Promise<{header?:Header;skipped?:boolean}>{
 const url=new URL(collection+'/'+id);
 url.search=new URLSearchParams([['format','metadata'],['metadataHeaders','Subject'],['metadataHeaders','From'],['fields','id,labelIds,internalDate,payload/headers']]).toString();
 const mail=await gmailGet(url,access,true);
 if(!mail)return {skipped:true};
 if(mail.id!==id||!Array.isArray(mail.labelIds))throw unavailable();
 if(!mail.labelIds.includes('INBOX')||mail.labelIds.includes('SPAM')||mail.labelIds.includes('TRASH'))return {skipped:true};
 const headers=(mail.payload as {headers?:unknown}|undefined)?.headers??[];
 if(!Array.isArray(headers))throw unavailable();
 const values=headers as {name?:unknown;value?:unknown}[];
 function field(name:string){
  const selected=values.filter(h=>h&&typeof h.name==='string'&&h.name.toLowerCase()===name);
  if(selected.length>1||selected.some(h=>typeof h.value!=='string'))throw unavailable();
  const value=(selected[0]?.value??'') as string;
  return decodeMailHeader(value.replace(/(=\?[^?\s]+\?[bq]\?[^?]*\?=)\s+(?==\?[^?\s]+\?[bq]\?)/gi,'$1'));
 }
 const subject=field('subject');
 if(exact!==null&&normalize(subject)!==exact)return {};
 const when=new Date(Number(mail.internalDate));
 if(typeof mail.internalDate!=='string'||!/^\d{1,15}$/.test(mail.internalDate)||!Number.isFinite(when.getTime()))throw unavailable();
 return {header:{subject:safeText(subject).slice(0,500)||'(No subject)',from:safeText(field('from')).slice(0,320)||'(Sender unavailable)',received:when.toISOString()}};
}

export async function studentInbox(grant:StudentGrant,version:unknown,mode:unknown,subject:unknown){
 if(mode!=='recent'&&mode!=='subject'||mode==='subject'&&(typeof subject!=='string'||!subject.trim()||subject.length>500)||mode==='recent'&&subject!==undefined)
  throw new HttpError(400,'Choose Inbox headers or enter an exact subject of up to 500 characters.');
 const exact=mode==='subject'?normalize(subject as string):null;
 return withStudentReadToken({...grant,readService:'gmail'},version,async(access,stillConnected)=>{
  const url=new URL(collection);url.search=new URLSearchParams({labelIds:'INBOX',includeSpamTrash:'false',maxResults:String(limit),fields:'messages(id),nextPageToken'}).toString();
  const page=await gmailGet(url,access);
  if(!page||page.messages!==undefined&&!Array.isArray(page.messages))throw unavailable();
  const items=(page.messages??[]) as {id?:unknown}[],ids=new Set<string>();
  for(const item of items.slice(0,limit)){
   if(typeof item?.id!=='string'||!/^[-a-zA-Z0-9_]{1,128}$/.test(item.id))throw unavailable();
   ids.add(item.id);
  }
  const list=[...ids],headers:Header[]=[];let skipped=0;
  for(let i=0;i<list.length;i+=3){
   await stillConnected();
   for(const result of await Promise.all(list.slice(i,i+3).map(id=>message(access,id,exact)))){
    if(result.header)headers.push(result.header);
    if(result.skipped)skipped++;
   }
  }
  headers.sort((a,b)=>b.received.localeCompare(a.received));
  return {headers,checked:list.length-skipped,skipped,more:!!page.nextPageToken||items.length>limit};
 });
}
