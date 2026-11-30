import {decodeMailHeader} from './mail-header';
import {readBounded} from './public-page-watch';
import {hash} from './student-google-provider';

export type GmailReplyTarget={recipient:string;subject:string;threadId:string;originalMessageId:string};
export type GmailDraftExpectation=GmailReplyTarget&{marker:string;bodyHash:string};
export type GmailDraftPayload={raw:string;threadId:string;expected:GmailDraftExpectation};
export type GmailDraftCreate={kind:'created';draftId:string}|{kind:'rejected';status:number}|{kind:'uncertain'};
const api='https://gmail.googleapis.com/gmail/v1/users/me/drafts';
const id=/^[-A-Za-z0-9_]{1,200}$/;
const address=/^[A-Za-z0-9_+'%!-]+(?:\.[A-Za-z0-9_+'%!-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
const messageId=/^<[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,180}@[A-Za-z0-9.-]{1,190}>$/;
const plain=(body:string)=>body.replace(/\r\n?/g,'\n');
const rfcLine=(value:string)=>value.replace(/\n/g,'\r\n');

export function singleGmailAddress(value:unknown){
 if(typeof value!=='string'||/[\u0000-\u001f\u007f-\u009f]/u.test(value))return null;
 const text=value.trim(),parts=/^[^<>,;:@]*<([^<>]+)>$/.exec(text);
 const out=parts?.[1]??text;
 return out.length<=254&&address.test(out)?out:null;
}
function cleanHeader(value:string,max:number){
 return value.length>0&&value.length<=max&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value);
}
export function validGmailReplyTarget(target:GmailReplyTarget){
 return singleGmailAddress(target.recipient)===target.recipient&&cleanHeader(target.subject,500)&&id.test(target.threadId)&&messageId.test(target.originalMessageId);
}
function encode(value:string){
 return btoa(Array.from(new TextEncoder().encode(value),byte=>String.fromCharCode(byte)).join(''));
}
function encodedSubject(value:string){
 if(/^[\x20-\x7e]+$/.test(value))return value;
 const words:string[]=[];
 let current='',size=0;
 for(const char of value){
  const bytes=new TextEncoder().encode(char).length;
  if(size+bytes>42){words.push('=?UTF-8?B?'+encode(current)+'?=');current='';size=0;}
  current+=char;size+=bytes;
 }
 return [...words,'=?UTF-8?B?'+encode(current)+'?='].join('\r\n ');
}
function decodeBody(value:unknown){
 if(typeof value!=='string'||value.length>24_000||!/^[A-Za-z0-9_-]*={0,2}$/.test(value))return null;
 try{return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)));}catch{return null;}
}
export async function buildGmailReplyDraft(target:GmailReplyTarget,body:string,marker:string):Promise<GmailDraftPayload>{
 if(!validGmailReplyTarget(target)||!messageId.test(marker)||!body.trim()||body.length>4000||
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(body))throw new TypeError('Invalid reviewed Gmail reply draft.');
 const canonical=plain(body), transfer=(encode(rfcLine(canonical)).match(/.{1,76}/g)??[]).join('\r\n');
 const mime=[
  'To: '+target.recipient,'Subject: '+encodedSubject(target.subject),'In-Reply-To: '+target.originalMessageId,
  'References: '+target.originalMessageId,'Message-ID: '+marker,'MIME-Version: 1.0',
  'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',transfer,
 ].join('\r\n');
 return {raw:encode(mime).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''),threadId:target.threadId,
  expected:{...target,marker,bodyHash:await hash(canonical)}};
}
type ObjectRow=Record<string,unknown>;
function object(value:unknown):ObjectRow|null{
 return value&&typeof value==='object'&&!Array.isArray(value)?value as ObjectRow:null;
}
function usableAccess(value:string){
 return typeof value==='string'&&/^[!-~]{1,5000}$/.test(value);
}
async function responseJson(response:Response):Promise<ObjectRow|null>{
 if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')){
  await response.body?.cancel().catch(()=>{});
  return null;
 }
 try{return object(JSON.parse(await readBounded(response,128_000)));}catch{return null;}
}
async function call(path:string,access:string,init:RequestInit,signal?:AbortSignal){
 try{
  const timeout=AbortSignal.timeout(9000);
  return await fetch(api+path,{...init,redirect:'manual',cache:'no-store',credentials:'omit',
   headers:{Authorization:'Bearer '+access,Accept:'application/json','Content-Type':'application/json'},
   signal:signal?AbortSignal.any([signal,timeout]):timeout});
 }catch{return null;}
}
export async function createStudentGmailDraft(access:string,payload:GmailDraftPayload,signal?:AbortSignal):Promise<GmailDraftCreate>{
 if(!usableAccess(access)||!id.test(payload.threadId)||payload.raw.length>60_000||!/^[-A-Za-z0-9_]+$/.test(payload.raw))throw new TypeError('Invalid Gmail draft request.');
 const response=await call('',access,{method:'POST',body:JSON.stringify({message:{raw:payload.raw,threadId:payload.threadId}})},signal);
 if(!response)return {kind:'uncertain'};
 if(!response.ok){
  if([400,401,403,404,422,429].includes(response.status)){
   const error=object((await responseJson(response))?.error);
   if(error?.code===response.status)return {kind:'rejected',status:response.status};
  }else await response.body?.cancel().catch(()=>{});
  return {kind:'uncertain'};
 }
 const result=await responseJson(response),draftId=result?.id;
 return typeof draftId==='string'&&id.test(draftId)?{kind:'created',draftId}:{kind:'uncertain'};
}

export async function verifyStudentGmailDraft(access:string,draftId:string,expected:GmailDraftExpectation,signal?:AbortSignal):Promise<boolean>{
 if(!usableAccess(access)||!id.test(draftId)||!validGmailReplyTarget(expected))return false;
 const response=await call('/'+draftId+'?format=full',access,{method:'GET'},signal);
 if(!response?.ok){await response?.body?.cancel().catch(()=>{});return false;}
 const result=await responseJson(response),message=object(result?.message),part=object(message?.payload);
 if(result?.id!==draftId||message?.threadId!==expected.threadId||!Array.isArray(message.labelIds)||!message.labelIds.includes('DRAFT')||
  message.labelIds.includes('SENT')||part?.mimeType!=='text/plain'||!Array.isArray(part.headers)||part.headers.length>100||
  (Array.isArray(part.parts)&&part.parts.length))return false;
 const headers=new Map<string,string>();
 for(const value of part.headers){
  const header=object(value);
  if(typeof header?.name!=='string'||typeof header.value!=='string')return false;
  const name=header.name.toLowerCase();
  if(!['to','cc','bcc','subject','in-reply-to','references','message-id'].includes(name))continue;
  if(headers.has(name))return false;
  headers.set(name,header.value);
 }
 const subject=headers.get('subject')??'',partBody=object(part.body);
 const body=partBody?.attachmentId?null:decodeBody(partBody?.data);
 return !headers.has('cc')&&!headers.has('bcc')&&singleGmailAddress(headers.get('to'))===expected.recipient&&
  decodeMailHeader(subject.replace(/(=\?[^?\s]+\?[bq]\?[^?]*\?=)\s+(?==\?[^?\s]+\?[bq]\?)/gi,'$1'))===expected.subject&&
  headers.get('in-reply-to')?.trim()===expected.originalMessageId&&headers.get('references')?.trim()===expected.originalMessageId&&
  headers.get('message-id')?.trim()===expected.marker&&body!==null&&await hash(plain(body))===expected.bodyHash;
}
