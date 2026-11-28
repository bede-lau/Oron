import {HttpError} from './auth';
import {originalGmailHeader} from './student-gmail';
import {studentReadBinding} from './student-google-calendar';
import {db,seal,unseal,type Data} from './store';
import {studentGmailEnabled,studentGrantCurrent,studentMutationGuard,type StudentGrant} from './student-workspace';

type State={active?:{id:string;body:string};pending?:{id:string;body:string;selection:string;expires:number}};
type Ticket={key:string;id:string;version:string;generation:string|null};
const changed=()=>new HttpError(409,'The draft, message or connection changed. Read the Inbox and review again.');
const context=(g:StudentGrant)=>g.scope+':gmail-reply-draft';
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
async function replace(key:string,raw:string|null,next:State,g:StudentGrant,version:unknown){
 const encrypted=JSON.stringify({sealed:await seal(JSON.stringify(next),context(g))}),check=await guard(g,version);
 const now=Date.now();
 const result=await db().prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE (SELECT data FROM records WHERE owner=? AND kind=? AND id=?) IS ? AND (? IS NOT NULL OR (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?)<?)'+check.sql+' ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind=excluded.kind').bind(key,g.scope,kind,encrypted,now,now,g.scope,kind,key,raw,raw,g.scope,kind,limit,...check.bindings).run();
 return !!result.meta.changes;
}
export async function gmailReplyDraft(g:StudentGrant,input:Data){
 if(!input||typeof input!=='object'||Array.isArray(input))throw changed();
 await guard(g,input.version);
 if(input.operation==='openReplyDraft'||input.operation==='reviewReplyDraft'){
  const review=input.operation==='reviewReplyDraft';
  keys(input,review?['operation','version','selection','body']:['operation','version','selection']);
  if(review&&(typeof input.body!=='string'||input.body.length>4000||!input.body.trim()||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(input.body)))throw new HttpError(400,'Enter a reply of up to 4,000 characters.');
  const source=await originalGmailHeader(g,input.selection,input.version,false,'draft');
  const key=rowKey(g,source.sourceKey),raw=await snapshot(g,key),state=await decode(g,raw);
  if(!review){await visible(key,raw,g,input.version);return {body:state.active?.body??null};}
  const id=crypto.randomUUID(),ticket:Ticket={key,id,version:source.version,generation:g.generation};
  const pending={id,body:input.body as string,selection:input.selection as string,expires:source.expires};
  const token=await seal(JSON.stringify(ticket),context(g)+':review');
  if(source.expires<=Date.now()||!await replace(key,raw,{...state,pending},g,input.version))throw changed();
  return {header:source.header,body:pending.body,token};
 }
 const cancel=input.operation==='cancelReplyDraft';
 if(!cancel&&input.operation!=='confirmReplyDraft')throw new HttpError(400,'Review a reply draft first.');
 keys(input,cancel?['operation','version','token']:['operation','version','token','confirmed']);
 let ticket:Ticket;
 try{if(typeof input.token!=='string'||input.token.length>12000||(!cancel&&input.confirmed!==true))throw changed();ticket=JSON.parse(await unseal(input.token,context(g)+':review'));}catch{throw changed();}
 if(ticket.version!==input.version||ticket.generation!==g.generation||typeof ticket.key!=='string'||!ticket.key.startsWith(g.scope+':')||typeof ticket.id!=='string')throw changed();
 for(let attempt=0;attempt<2;attempt++){
  const raw=await snapshot(g,ticket.key),state=await decode(g,raw);
  await visible(ticket.key,raw,g,input.version);
  if(state.active?.id===ticket.id)return {saved:true,body:state.active.body};
  const pending=state.pending;if(!pending||pending.id!==ticket.id)throw changed();
  if(cancel){if(await replace(ticket.key,raw,{active:state.active},g,input.version))return {cancelled:true};continue;}
  if(pending.expires<=Date.now())throw changed();
  const source=await originalGmailHeader(g,pending.selection,input.version,false,'draft');
  if(rowKey(g,source.sourceKey)!==ticket.key||pending.expires<=Date.now())throw changed();
  if(await replace(ticket.key,raw,{active:{id:ticket.id,body:pending.body}},g,input.version))return {saved:true,body:pending.body};
 }
 throw changed();
}
