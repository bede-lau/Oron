import {HttpError} from './auth';
import {db,keyGet,seal,unseal,type Data} from './store';
import {studentGmailDraftWriteEnabled,studentGrantCurrent,studentMutationGuard,type StudentGrant} from './student-workspace';
import {studentGoogleStatus,studentReadBinding,withStudentReadToken} from './student-google-calendar';
import {authorizeCode,authorizeUrl,hash,randomSecret,studentGmailDraftWriteConfiguration} from './student-google-provider';
import {savedGmailReplyDraftWitness,selectSavedGmailReplyDraft} from './student-gmail-reply-drafts';
import {buildGmailReplyDraft,createStudentGmailDraft,verifyStudentGmailDraft,type GmailDraftExpectation} from './student-gmail-draft-provider';

type Phase='review'|'oauth'|'exchange'|'ready'|'checking'|'verified'|'uncertain'|'rejected'|'cancelled';
type Binding={metadataVersion:string;contentVersion:string};
type Proof={state:string;nonce:string;verifier:string};
type Draft={expected:GmailDraftExpectation;sourceKey:string;sourceRevision:string;account:string;proof?:Proof;
 access?:string;accessUntil?:number;configuration?:string;draftId?:string;started?:number};
type Envelope=Binding&{phase:Phase;revision:string;generation:string|null;expires:number;sealed:string};
type Snapshot={raw:string|null;entry:Envelope|null};
type Witness={sql:string;bindings:unknown[]};
type Source=Awaited<ReturnType<typeof selectSavedGmailReplyDraft>>;

const prefix=(g:StudentGrant)=>'student-gmail-provider-draft:'+g.scope+':';
const oauthContext=(g:StudentGrant)=>JSON.stringify(['student-gmail-draft-oauth-v1',g.scope,g.generation]);
const unavailable=()=>new HttpError(404,'Student Gmail draft creation is unavailable.');
const changed=()=>new HttpError(409,'The draft or Google connection changed. Reopen the original message and review again.');
const wasAttempted=(phase:Phase)=>['checking','uncertain','verified'].includes(phase);

async function permitted(g:StudentGrant){
 if(!studentGmailDraftWriteEnabled(g.actor)||!await studentGrantCurrent(g))throw unavailable();
}
async function load(key:string):Promise<Snapshot>{
 const raw=await keyGet(key);
 return {raw,entry:raw?JSON.parse(raw) as Envelope:null};
}
async function open(key:string,entry:Envelope){
 return JSON.parse(await unseal(entry.sealed,key)) as Draft;
}
async function connections(g:StudentGrant,metadataVersion:string,contentVersion?:string){
 await permitted(g);
 const content={...g,readService:'gmail-content' as const},metadata={...g,readService:'gmail' as const};
 const contentStatus=contentVersion?null:await studentGoogleStatus(content);
 const version=contentVersion??(contentStatus?.phase==='connected'?contentStatus.version:undefined);
 if(!version)throw new HttpError(409,'Connect Gmail message access to verify the draft after Gmail creates it.');
 const [left,right]=await Promise.all([studentReadBinding(metadata,metadataVersion),studentReadBinding(content,version)]);
 if(left.sub!==right.sub)throw changed();
 return {subject:left.sub,contentVersion:version,sql:left.sql+right.sql,bindings:[...left.bindings,...right.bindings]};
}
async function projectWitness(){
 const c=studentGmailDraftWriteConfiguration();
 return hash(JSON.stringify([c.client,c.secret,c.project,c.ownerProject,c.scope,c.redirect]));
}
async function persist(g:StudentGrant,key:string,s:Snapshot,phase:Phase,draft:Draft,binding:Binding,expires:number,...witnesses:Witness[]){
 await permitted(g);
 const entry:Envelope={phase,revision:crypto.randomUUID(),generation:g.generation,expires,sealed:await seal(JSON.stringify(draft),key),...binding};
 const raw=JSON.stringify(entry),grant=studentMutationGuard(g);
 const sql='INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?'+grant.sql+witnesses.map(w=>w.sql).join('')+
 ' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at';
 const result=await db().prepare(sql).bind(key,raw,Date.now(),key,s.raw,...grant.bindings,...witnesses.flatMap(w=>w.bindings)).run();
 if(!result.meta.changes)throw changed();
 return {entry,raw};
}
function show(entry:Envelope,d:Draft,source?:Source){
 const phase=entry.phase==='exchange'?'oauth':entry.phase==='checking'&&!d.draftId&&Date.now()-(d.started??0)>25_000?'uncertain':entry.phase;
 return {phase,revision:entry.revision,
  ...(source&&['review','oauth','ready'].includes(phase)?{review:{recipient:d.expected.recipient,subject:d.expected.subject,sourceSubject:source.sourceSubject,
   threadId:d.expected.threadId,body:source.body,account:d.account.slice(-6)}}:{}),
  ...(phase==='verified'&&d.draftId?{draftId:d.draftId}:{}),
  ...(['checking','uncertain'].includes(phase)?{canCheck:!!d.draftId}:{}),
 };
}
function bound(entry:Envelope,draft:Draft,g:StudentGrant,source:Source,identity:Awaited<ReturnType<typeof connections>>,metadataVersion:string){
 return entry.generation===g.generation&&entry.expires>Date.now()&&entry.metadataVersion===metadataVersion&&entry.contentVersion===identity.contentVersion&&
  draft.sourceKey===source.key&&draft.sourceRevision===source.revision&&draft.account===identity.subject&&
  draft.expected.recipient===source.target.recipient&&draft.expected.subject===source.target.subject&&
  draft.expected.threadId===source.target.threadId&&draft.expected.originalMessageId===source.target.originalMessageId;
}
async function exact(g:StudentGrant,s:Snapshot,key:string,witness:Witness){
 await permitted(g);
 const match=await db().prepare('SELECT 1 AS ok WHERE (SELECT value FROM keys WHERE key=?) IS ?'+witness.sql).bind(key,s.raw,...witness.bindings).first();
 if(!match)throw changed();
}
async function readBack(g:StudentGrant,key:string,s:Snapshot,d:Draft,identity:Awaited<ReturnType<typeof connections>>,binding:Binding){
 const content={...g,readService:'gmail-content' as const};
 let verified=false;
 if(d.draftId)try{
  verified=await withStudentReadToken(content,binding.contentVersion,async(access,connected)=>{
   await connected();await exact(g,s,key,identity);
   const match=await verifyStudentGmailDraft(access,d.draftId!,d.expected);
   await connected();return match;
  });
 }catch{/* Leave an acknowledged draft available for a later readback. */}
 const next=await persist(g,key,s,verified?'verified':'uncertain',d,binding,s.entry?.expires??Date.now(),identity);
 return show(next.entry,d);
}

export async function studentGmailProviderDraft(g:StudentGrant,input:Data){
 await permitted(g);
 const op=input?.operation,canStart=op==='status'||op==='review';
 if(!input||!['status','review','authorize','create','check','cancel'].includes(op)||typeof input.version!=='string'||
  Object.keys(input).some(name=>!['operation','version','selection',...(canStart?[]:['revision'])].includes(name))||
  (!canStart&&typeof input.revision!=='string'))throw new HttpError(400,'Use the reviewed Gmail draft controls.');
 const identity=await connections(g,input.version),binding={metadataVersion:input.version,contentVersion:identity.contentVersion};
 const source=await selectSavedGmailReplyDraft(g,input.selection,input.version);
 const key=prefix(g)+await hash(JSON.stringify([identity.subject,source.messageKey]));
 const snapshot=await load(key),record=snapshot.entry,draft=record?await open(key,record):null;
 const attempted=record&&draft&&wasAttempted(record.phase);
 if(attempted&&(op==='status'||op==='review'||op==='create'))return show(record,draft);
 if(op==='check'){
  if(!attempted||record.revision!==input.revision||record.phase==='verified'||!draft.draftId)throw changed();
  return readBack(g,key,snapshot,draft,identity,binding);
 }
 const active=record&&draft&&record.phase!=='cancelled'&&bound(record,draft,g,source,identity,input.version);
 const sourceGuard=savedGmailReplyDraftWitness(g,source.key,source.revision);
 if(op==='status'||op==='review'&&active&&record.phase!=='rejected'){
  return active?show(record,draft,source):{phase:'empty'};
 }
 if(op==='review'){
  const marker='<oron-'+crypto.randomUUID()+'@drafts.invalid>';
  const {expected}=await buildGmailReplyDraft(source.target,source.body,marker);
  const data:Draft={expected,sourceKey:source.key,sourceRevision:source.revision,account:identity.subject};
  const next=await persist(g,key,snapshot,'review',data,binding,Math.min(source.expires,Date.now()+600_000),identity,sourceGuard);
  return show(next.entry,data,source);
 }
 if(!active||record.revision!==input.revision)throw changed();
 const wire=await buildGmailReplyDraft(source.target,source.body,draft.expected.marker);
 if(JSON.stringify(wire.expected)!==JSON.stringify(draft.expected))throw changed();
 if(op==='cancel'){
  if(!['review','oauth','exchange','ready'].includes(record.phase))throw changed();
  const cleared={expected:draft.expected,sourceKey:draft.sourceKey,sourceRevision:draft.sourceRevision,account:draft.account};
  await persist(g,key,snapshot,'cancelled',cleared,binding,Date.now(),identity);
  return {phase:'empty'};
 }
 if(op==='authorize'){
  if(record.phase!=='review')throw changed();
  const configuration=await projectWitness(),c=studentGmailDraftWriteConfiguration();
  const state=await seal(JSON.stringify({key,revision:record.revision,expires:record.expires}),oauthContext(g));
  const proof={state,nonce:randomSecret(),verifier:randomSecret()},data={...draft,proof,configuration};
  await persist(g,key,snapshot,'oauth',data,binding,record.expires,identity,sourceGuard);
  return {url:await authorizeUrl(c,state,proof.nonce,proof.verifier)};
 }
 if(op!=='create'||record.phase!=='ready'||!draft.access||!draft.accessUntil||draft.accessUntil<=Date.now()||draft.configuration!==await projectWitness())throw changed();
 const checkBeforeWrite={expected:draft.expected,sourceKey:draft.sourceKey,sourceRevision:draft.sourceRevision,account:draft.account,started:Date.now()};
 const claimed=await persist(g,key,snapshot,'checking',checkBeforeWrite,binding,record.expires,identity,sourceGuard);
 // Once checking is committed, no retry can issue a second POST for this mailbox message.
 try{
  const current=await connections(g,binding.metadataVersion,binding.contentVersion);
  await exact(g,claimed,key,{sql:current.sql+sourceGuard.sql,bindings:[...current.bindings,...sourceGuard.bindings]});
  if(draft.configuration!==await projectWitness()||draft.accessUntil<=Date.now())throw changed();
 }catch(error){
  await persist(g,key,claimed,'rejected',checkBeforeWrite,binding,record.expires);
  throw error;
 }
 const post=await createStudentGmailDraft(draft.access,wire);
 if(post.kind!=='created'){
  const next=await persist(g,key,claimed,post.kind==='rejected'?'rejected':'uncertain',checkBeforeWrite,binding,record.expires,identity);
  return show(next.entry,checkBeforeWrite,source);
 }
 const acknowledged={...checkBeforeWrite,draftId:post.draftId};
 const pending=await persist(g,key,claimed,'checking',acknowledged,binding,record.expires);
 return readBack(g,key,pending,acknowledged,identity,binding);
}

export async function studentGmailProviderDraftCallback(g:StudentGrant,url:URL){
 await permitted(g);
 const state=url.searchParams.get('state'),code=url.searchParams.get('code');
 let key:string;
 try{
  if(!state||state.length>3000||url.searchParams.getAll('state').length!==1||!code||code.length>4096||url.searchParams.getAll('code').length!==1)throw changed();
  const proof=JSON.parse(await unseal(state,oauthContext(g)));
  if(typeof proof.key!=='string'||!proof.key.startsWith(prefix(g))||proof.expires<=Date.now())throw changed();
  key=proof.key;
 }catch{throw changed();}
 const snapshot=await load(key),entry=snapshot.entry;
 if(!entry||entry.phase!=='oauth'||entry.generation!==g.generation||entry.expires<=Date.now())throw changed();
 const draft=await open(key,entry),proof=draft.proof;
 if(!proof||proof.state!==state||draft.configuration!==await projectWitness())throw changed();
 const binding={metadataVersion:entry.metadataVersion,contentVersion:entry.contentVersion};
 const identity=await connections(g,binding.metadataVersion,binding.contentVersion);
 if(identity.subject!==draft.account)throw changed();
 const sourceGuard=savedGmailReplyDraftWitness(g,draft.sourceKey,draft.sourceRevision);
 const clean:Draft={...draft};delete clean.proof;
 const claimed=await persist(g,key,snapshot,'exchange',clean,binding,entry.expires,identity,sourceGuard);
 const credentials=await authorizeCode(studentGmailDraftWriteConfiguration(),code!,proof.verifier,proof.nonce);
 if(credentials.sub!==identity.subject||draft.configuration!==await projectWitness()||Date.now()>=entry.expires)throw changed();
 await persist(g,key,claimed,'ready',{...clean,access:credentials.access,accessUntil:credentials.expires},binding,entry.expires,identity,sourceGuard);
}

export const purgeStudentGmailDraftReviews=(now:number)=>db().prepare(
 "DELETE FROM keys WHERE key GLOB 'student-gmail-provider-draft:*' AND json_extract(value,'$.expires')<=? AND json_extract(value,'$.phase') IN ('review','oauth','exchange','ready','cancelled','rejected')",
).bind(now).run();
