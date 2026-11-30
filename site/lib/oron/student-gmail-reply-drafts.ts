import {HttpError} from './auth';
import {originalGmailHeader,selectedGmailReplyTarget} from './student-gmail';
import {gmailDraftSuggestionEnabled} from './student-gmail-draft-suggestion';
import {studentReadBinding} from './student-google-calendar';
import {db,seal,unseal,type Data} from './store';
import {studentGmailDraftWriteEnabled,studentGmailEnabled,studentGrantCurrent,studentMutationGuard,type StudentGrant} from './student-workspace';

type State={active?:{id:string;body:string}};
type Ticket={key:string;id:string;version:string;generation:string|null;body:string;selection:string;expires:number;base:string|null};
const changed=()=>new HttpError(409,'The draft, message or connection changed. Read the Inbox and review again.');
const context=(g:StudentGrant)=>g.scope+':gmail-reply-draft';
const marker=(g:StudentGrant)=>context(g)+':review';
const kind='student-gmail-reply-draft',limit=200;
const rowKey=(g:StudentGrant,source:string)=>g.scope+':'+source;
async function snapshot(g:StudentGrant,id:string){return (await db().prepare('SELECT data FROM records WHERE owner=? AND kind=? AND id=?').bind(g.scope,kind,id).first<{data:string}>())?.data??null;}
async function decode(g:StudentGrant,raw:string|null):Promise<State>{return raw?JSON.parse(await unseal(JSON.parse(raw).sealed,context(g))):{};}
function keys(input:Data,allowed:string[]){if(Object.keys(input).some(k=>!allowed.includes(k)))throw new HttpError(400,'Use the private reply draft controls.');}
async function guard(g:StudentGrant,version:unknown){
 if(!studentGmailEnabled(g.actor)||!await studentGrantCurrent(g))throw changed();
 const connection=await studentReadBinding({...g,readService:'gmail'},version),grant=studentMutationGuard(g);
 return {sql:connection.sql+grant.sql,bindings:[...connection.bindings,...grant.bindings]};
}
async function visible(key:string,raw:string|null,g:StudentGrant,version:unknown){
 const check=await guard(g,version);
 const result=await db().prepare('SELECT 1 AS ok WHERE (SELECT data FROM records WHERE owner=? AND kind=? AND id=?) IS ?'+check.sql).bind(g.scope,kind,key,raw,...check.bindings).first();
 if(!result)throw changed();
}
async function acknowledge(g:StudentGrant,ticket:Ticket){
 const check=await guard(g,ticket.version);
 const row=await db().prepare('SELECT data FROM records WHERE owner=? AND kind=? AND id=?'+check.sql).bind(g.scope,kind,ticket.key,...check.bindings).first<{data:string}>();
 const state=await decode(g,row?.data??null);
 return state.active?.id===ticket.id?{saved:true,body:state.active.body}:null;
}
export async function selectSavedGmailReplyDraft(g:StudentGrant,selection:unknown,version:unknown){
 await guard(g,version);
 const source=await selectedGmailReplyTarget(g,selection,version),key=rowKey(g,source.sourceKey);
 const raw=await snapshot(g,key),state=await decode(g,raw);await visible(key,raw,g,version);
 if(!state.active)throw new HttpError(409,'Save the private reply draft before reviewing a copy to Gmail.');
 return {...source,key,revision:state.active.id,body:state.active.body};
}
export function savedGmailReplyDraftWitness(g:StudentGrant,key:string,revision:string){
 if(!key.startsWith(g.scope+':')||!/^[-0-9a-f]{36}$/.test(revision))throw changed();
 return {sql:" AND EXISTS(SELECT 1 FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=?)",bindings:[g.scope,kind,key,revision]};
}
export async function gmailReplyDraft(g:StudentGrant,input:Data){
 if(!input||typeof input!=='object'||Array.isArray(input))throw changed();
 await guard(g,input.version);
 if(input.operation==='openReplyDraft'||input.operation==='reviewReplyDraft'){
  const review=input.operation==='reviewReplyDraft';
  keys(input,review?['operation','version','selection','body']:['operation','version','selection']);
  if(review&&(typeof input.body!=='string'||input.body.length>4000||!input.body.trim()||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(input.body)))throw new HttpError(400,'Enter a reply of up to 4,000 characters.');
  const source=await originalGmailHeader(g,input.selection,input.version,false,'draft');
  const key=rowKey(g,source.sourceKey),raw=await snapshot(g,key);
  if(!review){const state=await decode(g,raw);await visible(key,raw,g,input.version);return {body:state.active?.body??null,...(gmailDraftSuggestionEnabled()?{suggestionEnabled:true}: {}),...(studentGmailDraftWriteEnabled(g.actor)?{providerDraftEnabled:true}: {})};}
  const id=crypto.randomUUID(),ticket:Ticket={key,id,version:source.version,generation:g.generation,body:input.body as string,selection:input.selection as string,expires:source.expires,base:raw?JSON.parse(raw).revision:null};
  const token=await seal(JSON.stringify(ticket),context(g)+':approval'),check=await guard(g,input.version),now=Date.now();
  const result=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT json_extract(data,\'$.revision\') FROM records WHERE owner=? AND kind=? AND id=?) IS ? AND ?>?'+check.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(marker(g),id,now,g.scope,kind,key,ticket.base,source.expires,now,...check.bindings).run();
  if(!result.meta.changes)throw changed();
  return {header:source.header,body:ticket.body,token};
 }
 const cancel=input.operation==='cancelReplyDraft';
 if(!cancel&&input.operation!=='confirmReplyDraft')throw new HttpError(400,'Review a reply draft first.');
 keys(input,cancel?['operation','version','token']:['operation','version','token','confirmed']);
 let ticket:Ticket;
 try{if(typeof input.token!=='string'||input.token.length>60000||(!cancel&&input.confirmed!==true))throw changed();ticket=JSON.parse(await unseal(input.token,context(g)+':approval'));}catch{throw changed();}
 if(ticket.version!==input.version||ticket.generation!==g.generation||typeof ticket.key!=='string'||!ticket.key.startsWith(g.scope+':')||typeof ticket.id!=='string')throw changed();
 const prior=await acknowledge(g,ticket);if(prior)return prior;
 if(cancel){
  const check=await guard(g,input.version);
  const result=await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value IN (?,?) AND (SELECT json_extract(data,\'$.revision\') FROM records WHERE owner=? AND kind=? AND id=?) IS ?'+check.sql).bind('cancelled:'+ticket.id,Date.now(),marker(g),ticket.id,'cancelled:'+ticket.id,g.scope,kind,ticket.key,ticket.base,...check.bindings).run();
  if(result.meta.changes)return {cancelled:true};
  return await acknowledge(g,ticket)??Promise.reject(changed());
 }
 try{
  if(ticket.expires<=Date.now())throw changed();
  const source=await originalGmailHeader(g,ticket.selection,input.version,false,'draft');
  if(rowKey(g,source.sourceKey)!==ticket.key||ticket.expires<=Date.now())throw changed();
  const encrypted=JSON.stringify({revision:ticket.id,sealed:await seal(JSON.stringify({active:{id:ticket.id,body:ticket.body}}),context(g))}),check=await guard(g,input.version),now=Date.now();
  const result=await db().prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE (SELECT json_extract(data,\'$.revision\') FROM records WHERE owner=? AND kind=? AND id=?) IS ? AND (SELECT value FROM keys WHERE key=?)=? AND ?>? AND (? IS NOT NULL OR (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?)<?)'+check.sql+' ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind=excluded.kind').bind(ticket.key,g.scope,kind,encrypted,now,now,g.scope,kind,ticket.key,ticket.base,marker(g),ticket.id,ticket.expires,now,ticket.base,g.scope,kind,limit,...check.bindings).run();
  if(result.meta.changes)return {saved:true,body:ticket.body};
 }catch(error){const ack=await acknowledge(g,ticket);if(ack)return ack;throw error;}
 return await acknowledge(g,ticket)??Promise.reject(changed());
}
