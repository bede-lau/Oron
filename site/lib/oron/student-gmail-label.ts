import {HttpError} from './auth';
import {db,keyGet,seal,unseal,type Data} from './store';
import {studentGmailLabelWriteEnabled,studentGrantCurrent,studentMutationGuard,type StudentGrant} from './student-workspace';
import {studentReadBinding,withStudentReadToken} from './student-google-calendar';
import {authorizeCode,authorizeUrl,hash,randomSecret,studentGmailLabelWriteConfiguration} from './student-google-provider';
import {originalGmailHeader} from './student-gmail';
import {applyGmailUserLabel,getGmailSelectedMessage,getGmailUserLabel,listGmailUserLabels} from './student-gmail-label-provider';

type Phase='review'|'oauth'|'exchange'|'ready'|'checking'|'uncertain'|'applied'|'failed'|'cancelled'|'closed';
type Proof={state:string;nonce:string;verifier:string};
type Draft={selection:string;sourceKey:string;sourceId:string;header:{subject:string;from:string;received:string};labelId:string;labelName:string;account:string;proof?:Proof;access?:string;accessUntil?:number;configuration?:string;attemptedAt?:number};
type Envelope={phase:Phase;revision:string;generation:string|null;metadataVersion:string;expires:number;sealed:string;minimized?:boolean};
type Snapshot={raw:string|null;entry:Envelope|null};
const stale=()=>new HttpError(409,'The selected message or Gmail label changed. Read the Inbox and review again.');
const unavailable=()=>new HttpError(404,'Student Gmail label application is unavailable.');
const prefix=(g:StudentGrant)=>'student-gmail-label:'+g.scope+':';
const stateContext=(g:StudentGrant)=>JSON.stringify(['student-gmail-label-oauth-v1',g.scope,g.generation]);
const labelContext=(g:StudentGrant)=>JSON.stringify(['student-gmail-label-choice-v1',g.scope,g.generation]);
const allowed=async(g:StudentGrant)=>{if(!studentGmailLabelWriteEnabled(g.actor)||!await studentGrantCurrent(g))throw unavailable();};
async function snapshot(key:string):Promise<Snapshot>{const raw=await keyGet(key);return {raw,entry:raw?JSON.parse(raw) as Envelope:null};}
async function readDraft(entry:Envelope,key:string){return JSON.parse(await unseal(entry.sealed,key)) as Draft;}
async function configurationWitness(){const c=studentGmailLabelWriteConfiguration();return hash(JSON.stringify([c.client,c.secret,c.project,c.ownerProject,c.scope,c.redirect]));}
async function source(g:StudentGrant,selection:unknown,version:unknown){
 const pick=await originalGmailHeader(g,selection,version,false,'label');
 if(!pick.labelIds.includes('INBOX'))throw stale();
 const binding=await studentReadBinding({...g,readService:'gmail'},version);
 return {pick,binding};
}
async function labelChoice(g:StudentGrant,token:unknown,version:unknown,pick:Awaited<ReturnType<typeof originalGmailHeader>>){
 let choice:{id:string;name:string;sourceKey:string;sourceId:string;version:string;generation:string|null;expires:number};
 try{
  if(typeof token!=='string'||token.length>3000)throw stale();
  choice=JSON.parse(await unseal(token,labelContext(g)));
 }catch{throw stale();}
 if(choice.id===''||choice.sourceKey!==pick.sourceKey||choice.sourceId!==pick.id||choice.version!==version||choice.generation!==g.generation||choice.expires<=Date.now()||typeof choice.name!=='string')throw stale();
 return choice;
}
async function persist(g:StudentGrant,key:string,current:Snapshot,phase:Phase,draft:Draft,version:string,expires:number,binding:{sql:string;bindings:unknown[]}={sql:'',bindings:[]}){
 await allowed(g);
 const metadata=await studentReadBinding({...g,readService:'gmail'},version);
 if(binding.sql&&JSON.stringify(binding.bindings)!==JSON.stringify(metadata.bindings))throw stale();
 const entry:Envelope={phase,revision:crypto.randomUUID(),generation:g.generation,metadataVersion:version,expires,sealed:await seal(JSON.stringify(draft),key)};
 const raw=JSON.stringify(entry),guard=studentMutationGuard(g);
 const result=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?'+guard.sql+metadata.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
  .bind(key,raw,Date.now(),key,current.raw,...guard.bindings,...metadata.bindings).run();
 if(!result.meta.changes)throw stale();
 return {entry,raw};
}
function shown(entry:Envelope,draft:Draft){
 const phase=entry.phase==='checking'&&Date.now()-(draft.attemptedAt??Date.now())>20_000?'uncertain':entry.phase;
 const result:{phase:Phase;revision?:string;review?:{header:Draft['header'];label:string;account:string};canCheck?:boolean;draftId?:never}={phase};
 if(!['closed','cancelled'].includes(phase)){
  result.revision=entry.revision;
  result.review={header:draft.header,label:draft.labelName,account:draft.account.slice(-6)};
 }
 if(phase==='uncertain'||phase==='checking'&&Date.now()-(draft.attemptedAt??Date.now())>20_000)result.canCheck=true;
 return result;
}
async function currentLabels(g:StudentGrant,version:string,pick:Awaited<ReturnType<typeof originalGmailHeader>>){
 return withStudentReadToken({...g,readService:'gmail'},version,async access=>{
  const [labels,message]=await Promise.all([listGmailUserLabels(access),getGmailSelectedMessage(access,pick.id)]);
  if(!message.labelIds.includes('INBOX')||message.labelIds.includes('TRASH')||message.labelIds.includes('SPAM'))throw stale();
  return {labels,message};
 });
}
async function selectView(g:StudentGrant,version:string,selection:string,pick:Awaited<ReturnType<typeof originalGmailHeader>>,account:string){
 const selectionKey=prefix(g)+await hash(JSON.stringify([account,pick.sourceKey]));
 const saved=(await snapshot(selectionKey)).entry;
 if(saved&&(saved.expires>Date.now()||['checking','uncertain'].includes(saved.phase))&&saved.generation===g.generation){
  const draft=await readDraft(saved,selectionKey);
  if(draft.sourceKey===pick.sourceKey&&draft.sourceId===pick.id&&saved.metadataVersion===version&&saved.phase!=='closed'&&saved.phase!=='cancelled'){
   if(['checking','uncertain'].includes(saved.phase)){
    if(saved.minimized){
     let labelName='Selected label';
     try{labelName=(await withStudentReadToken({...g,readService:'gmail'},version,access=>getGmailUserLabel(access,draft.labelId)))?.name??labelName;}catch{/* Keep generic name when provider cannot verify the old label. */}
     return shown(saved,{...draft,header:pick.header,labelName,account});
    }
    return shown(saved,draft);
   }
   try{
    const [label,message]=await withStudentReadToken({...g,readService:'gmail'},version,async access=>Promise.all([getGmailUserLabel(access,draft.labelId),getGmailSelectedMessage(access,pick.id)]));
    if(label?.type==='user'&&label.name===draft.labelName&&message.labelIds.includes('INBOX')){
     if(message.labelIds.includes(draft.labelId)&&saved.phase!=='applied'){
      const completed={...draft};delete completed.access;delete completed.accessUntil;delete completed.proof;
      const verified=await persist(g,selectionKey,{raw:JSON.stringify(saved),entry:saved},'applied',completed,version,saved.expires);
      return shown(verified.entry,completed);
     }
     if(message.labelIds.includes(draft.labelId)||saved.phase!=='applied')return shown(saved,draft);
    }
   }catch{/* A stale review falls through to a fresh label selection. */}
  }
 }
 const {labels,message}=await currentLabels(g,version,pick);
 const choices=await Promise.all(labels.map(async label=>({name:label.name,applied:message.labelIds.includes(label.id),selection:await seal(JSON.stringify({id:label.id,name:label.name,sourceKey:pick.sourceKey,sourceId:pick.id,version,generation:g.generation,expires:Math.min(pick.expires,Date.now()+300_000)}),labelContext(g))})));
 return {phase:'select' as const,header:pick.header,account:account.slice(-6),labels:choices,checkedAt:Date.now()};
}
function exact(input:Data,allowedKeys:string[]){if(Object.keys(input).some(key=>!allowedKeys.includes(key)))throw new HttpError(400,'Use the reviewed Gmail label controls.');}
export async function studentGmailLabel(g:StudentGrant,input:Data){
 await allowed(g);
 const operation=input?.operation;
 if(typeof input?.version!=='string'||!['open','review','authorize','apply','check','cancel','choose'].includes(operation))throw new HttpError(400,'Use the reviewed Gmail label controls.');
 const keys=operation==='open'?['operation','version','selection']:operation==='review'?['operation','version','selection','labelSelection']:operation==='apply'?['operation','version','selection','revision','approved']:['operation','version','selection','revision'];
 exact(input,keys);
 if(operation!=='open'&&operation!=='review'&&typeof input.revision!=='string'||operation==='apply'&&input.approved!==true)throw new HttpError(400,'Use the reviewed Gmail label controls.');
 if(typeof input.selection!=='string'||!input.selection)throw new HttpError(400,'Choose one message from the Inbox.');
 const {pick,binding}=await source(g,input.selection,input.version);
 const key=prefix(g)+await hash(JSON.stringify([binding.sub,pick.sourceKey]));
 const current=await snapshot(key),entry=current.entry,draft=entry?await readDraft(entry,key):null;
 if(operation==='open'){
  const view=await selectView(g,input.version,input.selection,pick,binding.sub);
  if(view.phase!=='select')return view;
  return view;
 }
 if(operation==='choose'){
  if(!entry||!draft||entry.revision!==input.revision||!['applied','failed','cancelled','closed'].includes(entry.phase))throw stale();
  const nextDraft={...draft};delete nextDraft.access;delete nextDraft.accessUntil;delete nextDraft.proof;
  await persist(g,key,current,'closed',nextDraft,input.version,Date.now(),binding);
  return selectView(g,input.version,input.selection,pick,binding.sub);
 }
 if(operation==='review'){
  if(typeof input.labelSelection!=='string')throw new HttpError(400,'Choose one existing Gmail label.');
  const choice=await labelChoice(g,input.labelSelection,input.version,pick),{labels,message}=await currentLabels(g,input.version,pick);
  const label=await withStudentReadToken({...g,readService:'gmail'},input.version,access=>getGmailUserLabel(access,choice.id));
  if(!label||label.type!=='user'||label.name!==choice.name||!labels.some(item=>item.id===label.id&&item.name===choice.name)||!message.labelIds.includes('INBOX'))throw stale();
  if(message.labelIds.includes(label.id))throw new HttpError(409,'That label is already on this message. Choose another label or reopen Inbox.');
  if(entry&&draft&&!['closed','cancelled','failed'].includes(entry.phase)){
   if(!['review','oauth','ready'].includes(entry.phase))throw stale();
   const prior=await withStudentReadToken({...g,readService:'gmail'},input.version,access=>getGmailUserLabel(access,draft.labelId));
   if(prior?.type==='user'&&prior.name===draft.labelName&&!message.labelIds.includes(draft.labelId))throw stale();
  }
  const data:Draft={selection:input.selection,sourceKey:pick.sourceKey,sourceId:pick.id,header:pick.header,labelId:label.id,labelName:label.name,account:binding.sub};
  const next=await persist(g,key,current,'review',data,input.version,Math.min(pick.expires,Date.now()+600_000),binding);
  return shown(next.entry,data);
 }
 const resolving=operation==='check'&&entry&&['checking','uncertain'].includes(entry.phase);
 if(!entry||!draft||entry.revision!==input.revision||entry.generation!==g.generation||entry.metadataVersion!==input.version||(!resolving&&entry.expires<=Date.now())||resolving&&(entry.phase==='checking'&&Date.now()-(draft.attemptedAt??Date.now())<20_000)||draft.sourceKey!==pick.sourceKey||draft.sourceId!==pick.id||draft.account!==binding.sub)throw stale();
 if(operation==='cancel'){
  if(!['review','oauth','ready'].includes(entry.phase))throw stale();
  const cleared={...draft};delete cleared.access;delete cleared.accessUntil;delete cleared.proof;
  const next=await persist(g,key,current,'cancelled',cleared,input.version,Date.now(),binding);
  return shown(next.entry,cleared);
 }
 if(operation==='authorize'){
  if(entry.phase!=='review'&&entry.phase!=='oauth')throw stale();
  const config=await configurationWitness(),c=studentGmailLabelWriteConfiguration();
  const state=await seal(JSON.stringify({key,revision:entry.revision,expires:entry.expires}),stateContext(g));
  const proof={state,nonce:randomSecret(),verifier:randomSecret()},data={...draft,proof,configuration:config};
  await persist(g,key,current,'oauth',data,input.version,entry.expires,binding);
  return {url:await authorizeUrl(c,state,proof.nonce,proof.verifier)};
 }
 if(operation==='apply'){
  if(entry.phase!=='ready'||input.approved!==true||!draft.access||!draft.accessUntil||draft.accessUntil<=Date.now()||draft.configuration!==await configurationWitness())throw stale();
  const verifiedLabel=await withStudentReadToken({...g,readService:'gmail'},input.version,async access=>{
   const [message,label]=await Promise.all([getGmailSelectedMessage(access,pick.id),getGmailUserLabel(access,draft.labelId)]);
   if(!message.labelIds.includes('INBOX')||!label||label.type!=='user'||label.name!==draft.labelName||message.labelIds.includes(draft.labelId))throw stale();
   return label;
  });
  void verifiedLabel;
  const claimData={...draft};delete claimData.access;delete claimData.accessUntil;delete claimData.proof;
  claimData.selection=input.selection;claimData.attemptedAt=Date.now();
  const recoveryUntil=Date.now()+7*24*60*60_000;
  const claimed=await persist(g,key,current,'checking',claimData,input.version,recoveryUntil,binding);
  try{
   await allowed(g);
   const fresh=await originalGmailHeader(g,input.selection,input.version,false,'label');
   if(fresh.sourceKey!==draft.sourceKey||fresh.id!==draft.sourceId)throw stale();
   const currentBinding=await studentReadBinding({...g,readService:'gmail'},input.version);
   if(currentBinding.sub!==draft.account)throw stale();
   await withStudentReadToken({...g,readService:'gmail'},input.version,async access=>{
    const [message,label]=await Promise.all([getGmailSelectedMessage(access,pick.id),getGmailUserLabel(access,draft.labelId)]);
    if(!message.labelIds.includes('INBOX')||message.labelIds.includes(draft.labelId)||!label||label.type!=='user'||label.name!==draft.labelName)throw stale();
   });
   await exactClaim(g,key,claimed,currentBinding);
   if(draft.configuration!==await configurationWitness()||draft.accessUntil<=Date.now())throw stale();
  }catch(error){
   try{await persist(g,key,{raw:claimed.raw,entry:claimed.entry},'failed',claimData,input.version,recoveryUntil,binding);}catch{/* A revocation or newer claim already fenced this write. */}
   throw error;
  }
  try{await applyGmailUserLabel(draft.access,pick.id,draft.labelId);}catch{/* The durable action is claimed; only independent metadata readback may resolve it. */}
  return readBack(g,key,{raw:claimed.raw,entry:claimed.entry},claimData,pick,input.version,binding);
 }
 if(operation==='check'){
  if(!['checking','uncertain'].includes(entry.phase))throw stale();
  return readBack(g,key,current,{...draft,selection:input.selection},pick,input.version,binding);
 }
 throw stale();
}
async function exactClaim(g:StudentGrant,key:string,current:Snapshot,binding:{sql:string;bindings:unknown[]}){
 await allowed(g);
 const guard=studentMutationGuard(g),match=await db().prepare('SELECT 1 AS ok WHERE (SELECT value FROM keys WHERE key=?) IS ?'+guard.sql+binding.sql).bind(key,current.raw,...guard.bindings,...binding.bindings).first();
 if(!match)throw stale();
}
async function readBack(g:StudentGrant,key:string,current:Snapshot,draft:Draft,pick:Awaited<ReturnType<typeof originalGmailHeader>>,version:string,binding:{sql:string;bindings:unknown[]}){
 let applied=false,labelName:string|undefined,account=draft.account;
 try{
  const exactSource=await originalGmailHeader(g,draft.selection,version,false,'label');
  if(exactSource.sourceKey!==draft.sourceKey||exactSource.id!==pick.id)throw stale();
  const result=await withStudentReadToken({...g,readService:'gmail'},version,async access=>{
  const message=await getGmailSelectedMessage(access,pick.id);
  if(!message.labelIds.includes('INBOX'))throw stale();
  const label=await getGmailUserLabel(access,draft.labelId);
   if(!label||label.type!=='user')throw stale();
   return {applied:message.labelIds.includes(draft.labelId),labelName:label.name};
  });
  applied=result.applied;labelName=result.labelName;account=(await studentReadBinding({...g,readService:'gmail'},version)).sub;
 }catch{/* Keep the durable action closed; only an explicit check may retry this read. */}
 const receiptDraft={...draft,header:pick.header,account,...(labelName?{labelName}:{})};
 const next=await persist(g,key,current,applied?'applied':'uncertain',receiptDraft,version,Date.now()+7*24*60*60_000,binding);
 return shown(next.entry,receiptDraft);
}
export async function studentGmailLabelCallback(g:StudentGrant,url:URL){
 await allowed(g);
 const state=url.searchParams.get('state'),code=url.searchParams.get('code');let key:string;
 try{
  if(!state||state.length>3000||url.searchParams.getAll('state').length!==1||!code||code.length>4096||url.searchParams.getAll('code').length!==1)throw stale();
  const proof=JSON.parse(await unseal(state,stateContext(g)));
  if(typeof proof.key!=='string'||!proof.key.startsWith(prefix(g))||proof.expires<=Date.now())throw stale();
  key=proof.key;
 }catch{throw stale();}
 const current=await snapshot(key),entry=current.entry;
 if(!entry||entry.phase!=='oauth'||entry.revision===undefined||entry.generation!==g.generation||entry.expires<=Date.now())throw stale();
 const draft=await readDraft(entry,key),proof=draft.proof;
 if(!proof||proof.state!==state||draft.configuration!==await configurationWitness())throw stale();
 const binding=await studentReadBinding({...g,readService:'gmail'},entry.metadataVersion);
 if(binding.sub!==draft.account)throw stale();
 const selection=await originalGmailHeader(g,draft.selection,entry.metadataVersion,false,'label');
 if(selection.sourceKey!==draft.sourceKey||selection.id!==draft.sourceId)throw stale();
 const clean={...draft};delete clean.proof;
 const claimed=await persist(g,key,current,'exchange',clean,entry.metadataVersion,entry.expires,binding);
 try{
  const credentials=await authorizeCode(studentGmailLabelWriteConfiguration(),code,proof.verifier,proof.nonce);
  if(credentials.sub!==binding.sub||Date.now()>=entry.expires||draft.configuration!==await configurationWitness())throw stale();
  await persist(g,key,claimed,'ready',{...clean,access:credentials.access,accessUntil:credentials.expires},entry.metadataVersion,entry.expires,binding);
 }catch(error){
  try{await persist(g,key,claimed,'review',clean,entry.metadataVersion,entry.expires,binding);}catch{/* A newer action, revoked grant, or account change wins. */}
  throw error;
 }
}
export async function purgeStudentGmailLabelReviews(now:number){
 const limit=20;
 const pending=await db().prepare("SELECT key,value FROM keys WHERE key GLOB 'student-gmail-label:*' AND json_extract(value,'$.expires')<=? AND json_extract(value,'$.phase') IN ('checking','uncertain') AND COALESCE(json_extract(value,'$.minimized'),0)=0 ORDER BY updated_at,key LIMIT ?").bind(now,limit).all<{key:string;value:string}>();
 let minimized=0;
 for(const row of pending.results??[]){
  try{
   const entry=JSON.parse(row.value) as Envelope,draft=await readDraft(entry,row.key),reduced:Draft={selection:'',sourceKey:draft.sourceKey,sourceId:draft.sourceId,header:{subject:'',from:'',received:''},labelId:draft.labelId,labelName:'',account:'',attemptedAt:draft.attemptedAt};
   const next:Envelope={...entry,phase:'uncertain',revision:crypto.randomUUID(),sealed:await seal(JSON.stringify(reduced),row.key),minimized:true};
   const result=await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(JSON.stringify(next),now,row.key,row.value).run();minimized+=Number(result.meta?.changes??0);
  }catch{/* Retain an undecryptable receipt fence rather than risk making a duplicate write possible. */}
 }
 const deleted=await db().prepare("DELETE FROM keys WHERE key IN (SELECT key FROM keys WHERE key GLOB 'student-gmail-label:*' AND json_extract(value,'$.expires')<=? AND json_extract(value,'$.phase') IN ('review','oauth','exchange','ready','closed','cancelled','failed','applied') ORDER BY updated_at,key LIMIT ?)").bind(now,limit).run();
 return {deleted:Number(deleted.meta?.changes??0),minimized};
}
