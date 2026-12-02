import {HttpError} from './auth';
import {containsCredential} from './credential-guard';
import type {MerchantRequestKind} from './merchant-request-copy';
import {db,seal,unseal,type Data} from './store';
import {studentGrantCurrent,studentMutationGuard,studentStudyEnabled,type StudentGrant} from './student-workspace';

const KIND='student-merchant-draft',LIMIT=24,TTL=10*60_000;
type Fields={kind:MerchantRequestKind;merchant:string;recipient:string;subject:string;body:string};
type Target={id:string;version:string};
type Claim={id:string;reviewId:string;generation:string|null;fields:Fields;target:Target|null;expires:number};
type Envelope={version:string;generation:string|null;appliedReview:string;sealed:string};
export type MerchantDraft=Fields&{id:string;version:string;savedAt:number};
const context=(g:StudentGrant,purpose:string,id='')=>JSON.stringify([g.scope,'student-merchant-request',purpose,id,g.generation]);
const stale=()=>new HttpError(409,'This merchant request changed. Review the latest draft again.');
const unavailable=()=>new HttpError(404,'Private merchant requests are unavailable.');

async function requireAccess(g:StudentGrant){
 if(!studentStudyEnabled(g.actor)||!await studentGrantCurrent(g))throw unavailable();
}
function exactKeys(value:Record<string,unknown>,keys:string[]){return !Object.keys(value).some(key=>!keys.includes(key));}
function singleLine(value:unknown,max:number,label:string){
 if(typeof value!=='string'||!value.trim()||value.trim().length>max||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value))throw new HttpError(400,`Enter a safe ${label} of at most ${max} characters.`);
 return value.trim();
}
function recipient(value:unknown){
 if(typeof value!=='string'||value.length>254||/[\s\u0000-\u001f\u007f-\u009f<>(),;:"\[\]]/.test(value))throw new HttpError(400,'Enter one email address or leave the recipient blank.');
 const email=value.trim();
 if(!email)return '';
 const at=email.lastIndexOf('@'),local=email.slice(0,at),domain=email.slice(at+1);
 if(at<1||local.length>64||!domain||!domain.includes('.')||domain.split('.').some(label=>!label||label.length>63||! /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label))||! /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local))throw new HttpError(400,'Enter one email address or leave the recipient blank.');
 return email;
}
function fieldsOf(input:Record<string,unknown>):Fields{
 const kind=input.kind;
 if(kind!=='refund'&&kind!=='cancellation'&&kind!=='negotiation'&&kind!=='reschedule')throw new HttpError(400,'Choose a merchant request type.');
 const merchant=singleLine(input.merchant,100,'merchant name');
 const to=recipient(input.recipient);
 const subject=singleLine(input.subject,160,'subject');
 if(typeof input.body!=='string'||!input.body.trim()||input.body.length>3500||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(input.body))throw new HttpError(400,'Enter a plain-text request body of at most 3,500 characters.');
 const body=input.body.trim();
 if(containsCredential([merchant,to,subject,body].join('\n')))throw new HttpError(400,'Remove passwords, verification codes and account secrets before saving this request.');
 return {kind,merchant,recipient:to,subject,body};
}
function targetOf(value:unknown):Target|null{
 if(value===undefined)return null;
 if(!value||typeof value!=='object'||Array.isArray(value))throw new HttpError(400,'Choose a current merchant request to edit.');
 const target=value as Record<string,unknown>;
 if(!exactKeys(target,['id','version'])||typeof target.id!=='string'||typeof target.version!=='string'||!target.id||target.id.length>128||!target.version||target.version.length>128)throw new HttpError(400,'Choose a current merchant request to edit.');
 return {id:target.id,version:target.version};
}
async function readRaw(g:StudentGrant,id:string){
 return await db().prepare(`SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND id=?`).bind(g.scope,KIND,id).first<{id:string;data:string;created_at:number;updated_at:number}>();
}
async function unpack(g:StudentGrant,row:{id:string;data:string;created_at:number;updated_at:number}):Promise<MerchantDraft>{
 let envelope:Envelope;
 try{envelope=JSON.parse(row.data) as Envelope;}catch{throw stale();}
 if(envelope.generation!==g.generation||typeof envelope.version!=='string'||typeof envelope.appliedReview!=='string'||typeof envelope.sealed!=='string')throw stale();
 try{
  const fields=JSON.parse(await unseal(envelope.sealed,context(g,'draft',row.id))) as Fields;
  return {...fields,id:row.id,version:envelope.version,savedAt:row.updated_at};
 }catch{throw stale();}
}
async function openClaim(g:StudentGrant,token:unknown):Promise<Claim>{
 try{
  if(typeof token!=='string'||token.length>24000)throw stale();
  const claim=JSON.parse(await unseal(token,context(g,'review'))) as Claim;
  if(!claim||claim.generation!==g.generation||typeof claim.id!=='string'||!claim.id||claim.id.length>128||typeof claim.reviewId!=='string'||!claim.reviewId||claim.reviewId.length>128||!Number.isSafeInteger(claim.expires)||!claim.fields||typeof claim.fields!=='object')throw stale();
  return claim;
 }catch{throw stale();}
}
async function savedReceipt(g:StudentGrant,claim:Claim){
 const row=await readRaw(g,claim.id);if(!row)return null;
 let envelope:Envelope;try{envelope=JSON.parse(row.data) as Envelope;}catch{return null;}
 if(envelope.generation!==g.generation||envelope.appliedReview!==claim.reviewId)return null;
 return unpack(g,row);
}
async function review(g:StudentGrant,input:Data){
 if(!exactKeys(input,['operation','kind','merchant','recipient','subject','body','target']))throw new HttpError(400,'Use the merchant request review controls.');
 const fields=fieldsOf(input),target=targetOf(input.target);
 if(target){
  const row=await readRaw(g,target.id);
  if(!row)throw stale();
  const current=await unpack(g,row);if(current.version!==target.version)throw stale();
 }
 const claim:Claim={id:target?.id??crypto.randomUUID(),reviewId:crypto.randomUUID(),generation:g.generation,fields,target,expires:Date.now()+TTL};
 return {phase:'review' as const,fields:claim.fields,expires:claim.expires,token:await seal(JSON.stringify(claim),context(g,'review'))};
}
async function status(g:StudentGrant,input:Data){
 if(!exactKeys(input,['operation','token']))throw new HttpError(400,'Check the current merchant request review.');
 const claim=await openClaim(g,input.token);
 const saved=await savedReceipt(g,claim);if(saved)return {phase:'saved' as const,draft:saved};
 if(!claim.target&&await readRaw(g,claim.id))return {phase:'changed' as const};
 if(claim.expires<=Date.now())return {phase:'expired' as const};
 if(claim.target){const row=await readRaw(g,claim.target.id);if(!row)return {phase:'changed' as const};try{const current=await unpack(g,row);if(current.version!==claim.target.version)return {phase:'changed' as const};}catch{return {phase:'changed' as const};}}
 return {phase:'reviewable' as const};
}
async function confirm(g:StudentGrant,input:Data){
 if(!exactKeys(input,['operation','token','approved'])||input.approved!==true)throw new HttpError(400,'Confirm the exact merchant request review first.');
 const claim=await openClaim(g,input.token);
 const prior=await savedReceipt(g,claim);if(prior)return {phase:'saved' as const,draft:prior};
 if(claim.expires<=Date.now())throw new HttpError(409,'This merchant request review expired. Review it again.');
 const fields=fieldsOf(claim.fields as unknown as Record<string,unknown>),target=claim.target;
 if(target){
  const row=await readRaw(g,target.id);if(!row)throw stale();
  const current=await unpack(g,row);if(current.version!==target.version)throw stale();
 }
 const version=crypto.randomUUID(),sealed=await seal(JSON.stringify(fields),context(g,'draft',claim.id));
 await requireAccess(g);
 const now=Date.now();
 const data=JSON.stringify({version,generation:g.generation,appliedReview:claim.reviewId,sealed});
 const guard=studentMutationGuard(g);
 let result;
 if(target){
  result=await db().prepare('UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,\'$.version\')=? AND json_extract(data,\'$.generation\') IS ? AND ?<?'+guard.sql)
   .bind(data,now,g.scope,KIND,target.id,target.version,g.generation,now,claim.expires,...guard.bindings).run();
 }else{
  result=await db().prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
   SELECT ?,?,?,?,?,? WHERE ?<? AND (SELECT COUNT(*) FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.generation') IS ?)<?${guard.sql} ON CONFLICT(id) DO NOTHING`)
   .bind(claim.id,g.scope,KIND,data,now,now,now,claim.expires,g.scope,KIND,g.generation,LIMIT,...guard.bindings).run();
 }
 if(!result.meta.changes){const receipt=await savedReceipt(g,claim);if(receipt)return {phase:'saved' as const,draft:receipt};throw stale();}
 const stored=await readRaw(g,claim.id);
 if(!stored)return stale();
 const envelope=JSON.parse(stored.data) as Envelope;
 if(envelope.appliedReview!==claim.reviewId)throw stale();
 return {phase:'saved' as const,draft:await unpack(g,stored)};
}
export async function studentMerchantRequests(g:StudentGrant){
 await requireAccess(g);
 const rows=await db().prepare(`SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.generation') IS ? ORDER BY updated_at DESC LIMIT ?`).bind(g.scope,KIND,g.generation,LIMIT).all<{id:string;data:string;created_at:number;updated_at:number}>();
 const drafts=await Promise.all((rows.results||[]).map(row=>unpack(g,row)));
 await requireAccess(g);
 return {drafts};
}
export async function studentMerchantRequestAction(g:StudentGrant,input:Data){
 await requireAccess(g);
 if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.operation!=='string')throw new HttpError(400,'Choose a merchant request action.');
 let result:Data;
 if(input.operation==='review')result=await review(g,input);
 else if(input.operation==='confirm')result=await confirm(g,input);
 else if(input.operation==='status')result=await status(g,input);
 else throw new HttpError(400,'Choose a merchant request action.');
 await requireAccess(g);
 return result;
}
export async function studentMerchantDraft(g:StudentGrant,id:string,version:string):Promise<MerchantDraft>{
 await requireAccess(g);
 if(typeof id!=='string'||typeof version!=='string')throw stale();
 const row=await readRaw(g,id);if(!row)throw stale();
 const draft=await unpack(g,row);if(draft.version!==version)throw stale();
 await requireAccess(g);
 return draft;
}
export function studentMerchantDraftGuard(g:StudentGrant,id:string,version:string){
 if(typeof id!=='string'||typeof version!=='string'||!id||!version)throw stale();
 const grant=studentMutationGuard(g);
 return {sql:` AND EXISTS(SELECT 1 FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=? AND json_extract(data,'$.generation') IS ?)`+grant.sql,
  bindings:[g.scope,KIND,id,version,g.generation,...grant.bindings]};
}
