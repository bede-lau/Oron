import {decodeMailHeader} from './mail-header';
import {HttpError} from './auth';
import {withStudentReadToken} from './student-google-calendar';
import {studentStudyEnabled,studentGmailContentEnabled,type StudentGrant} from './student-workspace';
import {hash} from './student-google-provider';
import {seal,unseal} from './store';

const collection='https://gmail.googleapis.com/gmail/v1/users/me/messages';
const limit=12;
const unavailable=()=>new HttpError(502,'Google could not return the Inbox headers. Try again.');
const normalize=(s:string)=>s.normalize('NFC').trim().toLowerCase();
const safeText=(s:string)=>s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').trim();

async function gmailGet(url:URL,access:string,mayDisappear=false){
 let r:Response;
 try{r=await fetch(url,{headers:{Authorization:'Bearer '+access},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(8000)});}catch{throw unavailable();}
 if(r.status>=300&&r.status<400){await r.body?.cancel();throw unavailable();}
 if(r.status===404&&mayDisappear)return null;
 if(r.status===401||r.status===403)throw new HttpError(409,'Google could not authorize this Inbox read. Check your Google permissions or reconnect.');
 if(!r.ok)throw unavailable();
 try{const value:unknown=await r.json();if(!value||typeof value!=='object'||Array.isArray(value))throw unavailable();return value as Record<string,unknown>;}catch{throw unavailable();}
}

export type MailHeader={subject:string;from:string;received:string};
type HeaderPick={id:string;version:string;generation:string|null;digest:string;expires:number};
const context=(g:StudentGrant,purpose:'study'|'draft'|'content'='study')=>g.scope+':gmail-header-pick'+(purpose==='study'?'':':'+purpose);
const stale=()=>new HttpError(409,'The selected Inbox message or connection changed. Read the Inbox again.');
async function message(access:string,id:string,exact:string|null):Promise<{header?:MailHeader;digest?:string;skipped?:boolean}>{
 const url=new URL(collection+'/'+id);
 url.search=new URLSearchParams([['format','metadata'],['metadataHeaders','Subject'],['metadataHeaders','From'],['fields','id,labelIds,internalDate,payload/headers']]).toString();
 const mail=await gmailGet(url,access,true);
 if(!mail)return {skipped:true};
 if(mail.id!==id||!Array.isArray(mail.labelIds))throw unavailable();
 if(!mail.labelIds.includes('INBOX')||mail.labelIds.includes('SPAM')||mail.labelIds.includes('TRASH'))return {skipped:true};
 return parseGmailHeader(mail,id,exact);
}

export async function parseGmailHeader(mail:Record<string,unknown>,id:string,exact:string|null=null):Promise<{header?:MailHeader;digest?:string;skipped?:boolean}>{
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
 const sender=field('from');
 return {header:{subject:safeText(subject).slice(0,500)||'(No subject)',from:safeText(sender).slice(0,320)||'(Sender unavailable)',received:when.toISOString()},digest:await hash(JSON.stringify([id,subject,sender,mail.internalDate]))};
}

// Projects a provider search candidate through the same metadata verifier and pick contexts.
export async function projectGmailSearchHeader(grant:StudentGrant,version:unknown,access:string,id:string){
 const result=await message(access,id,null);
 if(!result.header)return {skipped:true as const};
 const pick=JSON.stringify({id,version,generation:grant.generation,digest:result.digest,expires:Date.now()+600000});
 const selection=studentStudyEnabled(grant.actor)?await seal(pick,context(grant)):undefined;
 const draftSelection=await seal(pick,context(grant,'draft'));
 const contentSelection=studentGmailContentEnabled(grant.actor)?await seal(pick,context(grant,'content')):undefined;
 const resultKey=await hash(JSON.stringify([grant.scope,grant.generation,id]));
 return {header:{...result.header,resultKey,...(selection?{selection}:{}),draftSelection,...(contentSelection?{contentSelection}:{})}};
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
  const list=[...ids],headers:(MailHeader&{selection?:string;draftSelection?:string;contentSelection?:string})[]=[];let skipped=0;
  for(let i=0;i<list.length;i+=3){
   await stillConnected();
   const batch=list.slice(i,i+3);
   for(const [j,result] of (await Promise.all(batch.map(id=>message(access,id,exact)))).entries()){
    if(result.header){
     const selection=studentStudyEnabled(grant.actor)?await seal(JSON.stringify({id:batch[j],version,generation:grant.generation,digest:result.digest,expires:Date.now()+600000}),context(grant)):undefined;
     const draftSelection=await seal(JSON.stringify({id:batch[j],version,generation:grant.generation,digest:result.digest,expires:Date.now()+600000}),context(grant,'draft'));
     const contentSelection=studentGmailContentEnabled(grant.actor)?await seal(JSON.stringify({id:batch[j],version,generation:grant.generation,digest:result.digest,expires:Date.now()+600000}),context(grant,'content')):undefined;
     headers.push({...result.header,...(selection?{selection}:{}),draftSelection,...(contentSelection?{contentSelection}:{})});
    }
    if(result.skipped)skipped++;
   }
  }
  headers.sort((a,b)=>b.received.localeCompare(a.received));
  return {headers,checked:list.length-skipped,skipped,more:!!page.nextPageToken||items.length>limit};
 });
}

export async function originalGmailHeader(g:StudentGrant,selection:unknown,version:unknown,stored=false,purpose:'study'|'draft'='study'){
 let pick:HeaderPick;
 try{if(typeof selection!=='string'||selection.length>3000)throw stale();pick=JSON.parse(await unseal(selection,context(g,purpose)));}catch{throw stale();}
 if(pick.generation!==g.generation||(!stored&&(pick.version!==version||pick.expires<=Date.now())))throw stale();
 const header=await withStudentReadToken({...g,readService:'gmail'},pick.version,async access=>{
  const result=await message(access,pick.id,null);
  if(!result.header||result.digest!==pick.digest)throw stale();
  return result.header;
 });
 if(!stored&&pick.expires<=Date.now())throw stale();
 return {header,version:pick.version,expires:pick.expires,sourceKey:await hash(JSON.stringify([pick.id,pick.version,pick.generation,pick.digest]))};
}

export async function withSelectedGmailHeader<T>(g:StudentGrant,selection:unknown,version:unknown,read:(id:string,header:MailHeader,check:()=>Promise<MailHeader>,digest:string)=>Promise<T>){
 let pick:HeaderPick;
 try{if(typeof selection!=='string'||selection.length>3000)throw stale();pick=JSON.parse(await unseal(selection,context(g,'content')));}catch{throw stale();}
 if(pick.generation!==g.generation||pick.version!==version||pick.expires<=Date.now()||typeof pick.id!=='string'||!/^[-a-zA-Z0-9_]{1,128}$/.test(pick.id))throw stale();
 return withStudentReadToken({...g,readService:'gmail'},version,async(access,connected)=>{
  const check=async()=>{await connected();if(pick.expires<=Date.now())throw stale();const result=await message(access,pick.id,null);if(!result.header||result.digest!==pick.digest)throw stale();await connected();return result.header;};
  const header=await check();const result=await read(pick.id,header,check,pick.digest);await check();return result;
 });
}
