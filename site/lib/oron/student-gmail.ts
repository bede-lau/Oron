import {decodeMailHeader} from './mail-header';
import {HttpError} from './auth';
import {studentGoogleStatus,withStudentReadToken} from './student-google-calendar';
import {studentStudyEnabled,studentGmailContentEnabled,studentGmailLabelWriteEnabled,studentGmailEnabled,type StudentGrant} from './student-workspace';
import {hash} from './student-google-provider';
import {seal,unseal} from './store';
import {singleGmailAddress,validGmailReplyTarget} from './student-gmail-draft-provider';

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
export type StudentGmailDayBrief={state:'not-enabled'}|{state:'disconnected'}|{state:'unavailable'}|{state:'checked';checkedAt:number;partial:boolean;headers:MailHeader[]};
type HeaderPick={id:string;version:string;generation:string|null;digest:string;expires:number};
const context=(g:StudentGrant,purpose:'study'|'draft'|'content'|'label'='study')=>g.scope+':gmail-header-pick'+(purpose==='study'?'':':'+purpose);
const stale=()=>new HttpError(409,'The selected Inbox message or connection changed. Read the Inbox again.');
async function message(access:string,id:string,exact:string|null):Promise<{header?:MailHeader;digest?:string;skipped?:boolean;labelIds?:string[]}>{
 const url=new URL(collection+'/'+id);
 url.search=new URLSearchParams([['format','metadata'],['metadataHeaders','Subject'],['metadataHeaders','From'],['fields','id,labelIds,internalDate,payload/headers']]).toString();
 const mail=await gmailGet(url,access,true);
 if(!mail)return {skipped:true};
 if(mail.id!==id||!Array.isArray(mail.labelIds))throw unavailable();
 if(!mail.labelIds.includes('INBOX')||mail.labelIds.includes('SPAM')||mail.labelIds.includes('TRASH'))return {skipped:true};
 return {...await parseGmailHeader(mail,id,exact),labelIds:mail.labelIds as string[]};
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
 const labelSelection=studentGmailLabelWriteEnabled(grant.actor)?await seal(pick,context(grant,'label')):undefined;
 const resultKey=await hash(JSON.stringify([grant.scope,grant.generation,id]));
 return {header:{...result.header,resultKey,...(selection?{selection}:{}),draftSelection,...(contentSelection?{contentSelection}:{}),...(labelSelection?{labelSelection}:{})}};
}

type InboxHeader={id:string;header:MailHeader;digest:string};
async function readInboxHeaders<T extends MailHeader>(grant:StudentGrant,version:unknown,exact:string|null,maximum:3|typeof limit,project:(row:InboxHeader)=>T|Promise<T>){
 return withStudentReadToken({...grant,readService:'gmail'},version,async(access,stillConnected)=>{
  const url=new URL(collection);url.search=new URLSearchParams({labelIds:'INBOX',includeSpamTrash:'false',maxResults:String(maximum),fields:'messages(id),nextPageToken'}).toString();
  const page=await gmailGet(url,access);
  if(!page||page.messages!==undefined&&!Array.isArray(page.messages))throw unavailable();
  const items=(page.messages??[]) as {id?:unknown}[],ids=new Set<string>();
  for(const item of items.slice(0,maximum)){
   if(typeof item?.id!=='string'||!/^[-a-zA-Z0-9_]{1,128}$/.test(item.id))throw unavailable();
   ids.add(item.id);
  }
  const list=[...ids],headers:T[]=[];let skipped=0;
  for(let i=0;i<list.length;i+=3){
   await stillConnected();
   const batch=list.slice(i,i+3);
   for(const [j,result] of (await Promise.all(batch.map(id=>message(access,id,exact)))).entries()){
    if(result.header&&result.digest)headers.push(await project({id:batch[j],header:result.header,digest:result.digest}));
    if(result.skipped)skipped++;
   }
  }
  headers.sort((a,b)=>b.received.localeCompare(a.received));
  return {headers,checked:list.length-skipped,skipped,more:!!page.nextPageToken||items.length>maximum};
 });
}

export async function studentGmailDayBrief(grant:StudentGrant,expectedVersion?:string):Promise<StudentGmailDayBrief>{
 if(!studentGmailEnabled(grant.actor))return {state:'not-enabled'};
 const gmail={...grant,readService:'gmail' as const};
 try{
  const status=await studentGoogleStatus(gmail);
  if(status.phase==='stale')return {state:'unavailable'};
  if(status.phase!=='connected')return {state:'disconnected'};
  if(expectedVersion!==undefined&&status.version!==expectedVersion)return {state:'unavailable'};
  const result=await readInboxHeaders(grant,status.version,null,3,row=>row.header);
  const current=await studentGoogleStatus(gmail);
  if(!studentGmailEnabled(grant.actor))return {state:'not-enabled'};
  if(current.phase!=='connected'||current.version!==status.version)return {state:'unavailable'};
  return {state:'checked',checkedAt:Date.now(),partial:result.more||result.skipped>0,headers:result.headers};
 }catch{return {state:'unavailable'};}
}

export async function studentInbox(grant:StudentGrant,version:unknown,mode:unknown,subject:unknown){
 if(mode!=='recent'&&mode!=='subject'||mode==='subject'&&(typeof subject!=='string'||!subject.trim()||subject.length>500)||mode==='recent'&&subject!==undefined)
  throw new HttpError(400,'Choose Inbox headers or enter an exact subject of up to 500 characters.');
 const exact=mode==='subject'?normalize(subject as string):null;
 return readInboxHeaders(grant,version,exact,limit,async row=>{
  const pick=JSON.stringify({id:row.id,version,generation:grant.generation,digest:row.digest,expires:Date.now()+600000});
  const selection=studentStudyEnabled(grant.actor)?await seal(pick,context(grant)):undefined;
  const draftSelection=await seal(pick,context(grant,'draft'));
  const contentSelection=studentGmailContentEnabled(grant.actor)?await seal(pick,context(grant,'content')):undefined;
  const labelSelection=studentGmailLabelWriteEnabled(grant.actor)?await seal(pick,context(grant,'label')):undefined;
  return {...row.header,...(selection?{selection}:{}),draftSelection,...(contentSelection?{contentSelection}:{}),...(labelSelection?{labelSelection}:{})};
 });
}

export async function originalGmailHeader(g:StudentGrant,selection:unknown,version:unknown,stored=false,purpose:'study'|'draft'|'label'='study'){
 let pick:HeaderPick;
 try{if(typeof selection!=='string'||selection.length>3000)throw stale();pick=JSON.parse(await unseal(selection,context(g,purpose)));}catch{throw stale();}
 if(pick.generation!==g.generation||(!stored&&(pick.version!==version||pick.expires<=Date.now())))throw stale();
 const verified=await withStudentReadToken({...g,readService:'gmail'},pick.version,async access=>{
  const result=await message(access,pick.id,null);
  if(!result.header||result.digest!==pick.digest)throw stale();
  return {header:result.header,labelIds:result.labelIds??[]};
 });
 if(!stored&&pick.expires<=Date.now())throw stale();
 return {header:verified.header,labelIds:verified.labelIds,id:pick.id,version:pick.version,expires:pick.expires,sourceKey:await hash(JSON.stringify([pick.id,pick.version,pick.generation,pick.digest]))};
}

export async function selectedGmailReplyTarget(g:StudentGrant,selection:unknown,version:unknown){
 let pick:HeaderPick;
 try{if(typeof selection!=='string'||selection.length>3000)throw stale();pick=JSON.parse(await unseal(selection,context(g,'draft')));}catch{throw stale();}
 if(pick.generation!==g.generation||pick.version!==version||pick.expires<=Date.now()||!/^[-a-zA-Z0-9_]{1,128}$/.test(pick.id))throw stale();
 return withStudentReadToken({...g,readService:'gmail'},version,async(access,connected)=>{
  const url=new URL(collection+'/'+pick.id),parameters=new URLSearchParams({format:'metadata',fields:'id,threadId,labelIds,internalDate,payload/headers'});
  for(const name of ['Subject','From','Reply-To','Message-ID'])parameters.append('metadataHeaders',name);
  url.search=parameters.toString();
  const mail=await gmailGet(url,access,true);
  if(!mail)throw stale();
  const selected=await parseGmailHeader(mail,pick.id);
  if(!selected.header||selected.digest!==pick.digest)throw stale();
  const headers=(mail.payload as {headers?:{name?:unknown;value?:unknown}[]})?.headers;
  const cannotReply=()=>new HttpError(422,'The selected message needs one reply address, a subject, and a verified Gmail thread.');
  function field(name:string){
   const matches=headers?.filter(header=>typeof header?.name==='string'&&header.name.toLowerCase()===name)??[];
   if(matches.length>1||matches.length===1&&typeof matches[0].value!=='string')throw cannotReply();
   return matches.length?matches[0].value as string:undefined;
  }
  const original=decodeMailHeader((field('subject')??'').replace(/(=\?[^?\s]+\?[bq]\?[^?]*\?=)\s+(?==\?[^?\s]+\?[bq]\?)/gi,'$1'));
  const recipient=singleGmailAddress(field('reply-to')??field('from'));
  const threadId=mail.threadId,originalMessageId=field('message-id')?.trim();
  if(!recipient||!original||selected.header.subject!==original||typeof threadId!=='string'||!originalMessageId)throw cannotReply();
  const target={recipient,subject:/^re:\s/i.test(original)?original:'Re: '+original,threadId,originalMessageId};
  if(!validGmailReplyTarget(target))throw cannotReply();
  await connected();if(pick.expires<=Date.now())throw stale();
  const [sourceKey,messageKey]=await Promise.all([
   hash(JSON.stringify([pick.id,pick.version,pick.generation,pick.digest])),
   hash(JSON.stringify(['gmail-provider-draft',pick.id])),
  ]);
  return {target,sourceSubject:selected.header.subject,expires:pick.expires,sourceKey,messageKey};
 });
}

export async function withSelectedGmailHeader<T>(g:StudentGrant,selection:unknown,version:unknown,read:(id:string,header:MailHeader,check:()=>Promise<MailHeader>,digest:string,studySelection:()=>Promise<string>)=>Promise<T>){
 let pick:HeaderPick;
 try{if(typeof selection!=='string'||selection.length>3000)throw stale();pick=JSON.parse(await unseal(selection,context(g,'content')));}catch{throw stale();}
 if(pick.generation!==g.generation||pick.version!==version||pick.expires<=Date.now()||typeof pick.id!=='string'||!/^[-a-zA-Z0-9_]{1,128}$/.test(pick.id))throw stale();
 return withStudentReadToken({...g,readService:'gmail'},version,async(access,connected)=>{
  const check=async()=>{await connected();if(pick.expires<=Date.now())throw stale();const result=await message(access,pick.id,null);if(!result.header||result.digest!==pick.digest)throw stale();await connected();return result.header;};
  const studySelection=async()=>{await connected();if(!studentStudyEnabled(g.actor)||pick.expires<=Date.now())throw stale();return seal(JSON.stringify(pick),context(g,'study'));};
  const header=await check();const result=await read(pick.id,header,check,pick.digest,studySelection);await check();return result;
 });
}
