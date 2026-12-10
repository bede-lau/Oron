import { fetchOpenAI } from './openai-runtime-fetch';
import {redactCredentials,redactWithContext} from './credential-guard';
import {db,runtime,settings,type Data} from './store';
import {HttpError} from './auth';
import {buildMemoryExtractionPrompt,parseMemoryExtraction,MEMORY_EXTRACTION_SCHEMA,type MemoryExtractionInput} from './auto-memory-extract';
import {observeBehaviorCorrection} from './behavior-learning';
import {semanticBehaviorKey,semanticEvidenceMatches,validSemanticIdentity,type SemanticIdentity} from './behavior-semantic';
import {SYNTHETIC_QA_SQL_EXCLUSION,isSyntheticQaRecord} from './synthetic-qa';

type Row={id:string;data:string;created_at:number;updated_at:number};
type Anchor={id:string;kind:'gmail'|'notion'|'drive'|'chat';content:string;ownerAuthored:boolean;observedAt:number;url:string;sourceId?:string;sourceRevision?:number;documentId?:string;conversationId?:string;raw:string};
const enabledSql="EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.memoryLearning.enabled')=1)";
const enabledAtGenerationSql="EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.memoryLearning.enabled')=1 AND COALESCE(json_extract(value,'$.memoryLearning.generation'),0)=?)";
async function hash(value:string){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');}
const normalizedFactText=(value:unknown)=>String(value??'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
type SuppressionDetails={title?:string;content?:string;quotes?:string[];factKeys?:string[]};
async function suppressionIds(owner:string,factKey:string,details:SuppressionDetails={}){
 const ids:string[]=[];
 for(const value of new Set([factKey,...(details.factKeys||[])])){if(!value.trim())continue;const key=await hash(value.toLowerCase().trim());ids.push('memory-suppression-'+await hash(owner+'\0'+key));}
 const title=normalizedFactText(details.title),content=normalizedFactText(details.content);
 if(title&&content)ids.push('memory-suppression-'+await hash(owner+'\0fact\0'+title+'\0'+content));
 for(const quote of new Set((details.quotes||[]).map(normalizedFactText).filter(Boolean)))ids.push('memory-suppression-'+await hash(owner+'\0quote\0'+quote));
 return [...new Set(ids)];
}
/** Anchors with no learning job yet. Candidates are message or source-document rows, so the job check is one uncorrelated id
 * list per kind (each materialised once per statement; two owner bindings) instead of a per-candidate NOT EXISTS that read every
 * job row for every candidate (O(candidates x jobs); 30M rows read at 20k messages). Same rows as the correlated form: a job whose
 * anchorId or anchorKind is NULL or missing never matched it, and is excluded here so neither NOT IN can evaluate to NULL; each
 * list compares json_extract(anchorId) with r.id exactly as before. A row-value NOT IN was measured first and was not
 * materialised by D1 (67M rows read), so the per-kind scalar lists are used. */
export const UNQUEUED_ANCHOR_SQL="((r.kind='message' AND r.id NOT IN (SELECT json_extract(j.data,'$.anchorId') FROM records j WHERE j.owner=? AND j.kind='memory-learning-job' AND json_extract(j.data,'$.anchorKind')='message' AND json_extract(j.data,'$.anchorId') IS NOT NULL)) OR (r.kind='source-document' AND r.id NOT IN (SELECT json_extract(j.data,'$.anchorId') FROM records j WHERE j.owner=? AND j.kind='memory-learning-job' AND json_extract(j.data,'$.anchorKind')='source-document' AND json_extract(j.data,'$.anchorId') IS NOT NULL)))";
export const QUEUED_ANCHOR_NOT_EXISTS_SQL="NOT EXISTS (SELECT 1 FROM records j WHERE j.owner=r.owner AND j.kind='memory-learning-job' AND json_extract(j.data,'$.anchorId')=r.id AND json_extract(j.data,'$.anchorKind')=r.kind)";
const backfillCandidateSql=`((r.kind='message' AND json_extract(r.data,'$.role')='user' AND COALESCE(json_extract(r.data,'$.privateCalculation'),0)<>1 AND COALESCE(json_extract(r.data,'$.generatedPrompt'),0)<>1 AND COALESCE(json_extract(r.data,'$.memoryPendingDelivery'),0)<>1 AND json_type(r.data,'$.content')='text' AND json_extract(r.data,'$.content') NOT LIKE '/%' AND json_extract(r.data,'$.content')<>'Give me my morning brief from my saved sources: priorities, useful updates and outstanding decisions.' AND ${SYNTHETIC_QA_SQL_EXCLUSION('r')}) OR (r.kind='source-document' AND ((json_extract(r.data,'$.ownerAuthored')=1 AND json_extract(r.data,'$.provider')='gmail') OR json_extract(r.data,'$.provider') IN ('notion','drive')) AND ${SYNTHETIC_QA_SQL_EXCLUSION('r')} AND NOT EXISTS (SELECT 1 FROM records ps WHERE ps.owner=r.owner AND ps.kind='source' AND ps.id=json_extract(r.data,'$.sourceId') AND json_extract(ps.data,'$.syntheticQa')=1)))`;
const noSuppressionSql="NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='memory-suppression' AND id IN (SELECT value FROM json_each(?)))";
const limitOf=(limit?:number)=>Math.max(1,Math.min(20,Number.isFinite(limit)?Math.floor(limit!):8));

export async function setMemoryLearning(owner:string,enabled:boolean,ownerName?:string|null){
 const now=Date.now();
 // Every toggle advances a monotonic generation, so a disable/re-enable revokes in-flight learning claims.
 await db().prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,json_object('memoryLearning',json_object('enabled',json(?),'updatedAt',?,'generation',1)),?) ON CONFLICT(key) DO UPDATE SET value=json_set(keys.value,'$.memoryLearning',json_object('enabled',json(?),'updatedAt',?,'generation',COALESCE(json_extract(keys.value,'$.memoryLearning.generation'),0)+1)),updated_at=?").bind('settings:'+owner,String(enabled),now,now,String(enabled),now,now).run();
 if(!enabled)await db().prepare("UPDATE records SET data=json_set(json_remove(data,'$.leaseUntil'),'$.status','blocked','$.reason','learning_disabled'),updated_at=? WHERE owner=? AND kind='behavior-semantic-claim' AND json_extract(data,'$.status') IN ('claimed','retryable')").bind(now,owner).run();
 if(enabled&&typeof ownerName==='string'&&ownerName.trim().length>=3&&ownerName.trim().length<=80)await db().prepare("UPDATE keys SET value=json_set(value,'$.memoryOwnerName',?),updated_at=? WHERE key=?").bind(ownerName.trim(),now,'settings:'+owner).run();
 return memoryLearningStatus(owner);
}
export async function memoryLearningStatus(owner:string){
 const store=db();
 const [prefs,jobStats,counts,conflicts,pending]=await Promise.all([
  settings(owner),
  store.prepare(`SELECT status,count(*) AS count,
    max(max(CASE WHEN status IN ('done','failed','skipped') THEN updated_at END)) OVER () AS last,
    count(CASE WHEN status='failed' AND coalesce(attempts,0)<3 THEN 1 END) AS retryable
   FROM (SELECT json_extract(data,'$.status') AS status,json_extract(data,'$.attempts') AS attempts,updated_at
    FROM records WHERE owner=? AND kind='memory-learning-job')
   GROUP BY status`).bind(owner).all<{status:string;count:number;last:number|null;retryable:number}>(),
  store.prepare("SELECT count(*) AS count FROM records WHERE owner=? AND kind='memory' AND json_extract(data,'$.origin')='auto'").bind(owner).first<{count:number}>(),
  store.prepare("SELECT id,data,created_at FROM records WHERE owner=? AND kind='memory-conflict' ORDER BY created_at DESC LIMIT 50").bind(owner).all<Row>(),
  store.prepare(`SELECT count(*) AS count FROM records r WHERE r.owner=? AND r.kind IN ('message','source-document') AND ${backfillCandidateSql} AND ${UNQUEUED_ANCHOR_SQL}`).bind(owner,owner,owner).first<{count:number}>(),
 ]);
 const jobs=jobStats.results||[],queue={queued:0,running:0,done:0,skipped:0,failed:0};
 for(const row of jobs)if(row.status in queue)queue[row.status as keyof typeof queue]=Number(row.count);
 const visible=await visibleMemoryConflicts(owner,conflicts.results||[]);
 const remaining=queue.queued+queue.running+Number(pending?.count||0)+(jobs.find(row=>row.status==='failed')?.retryable??0);
 return {enabled:prefs.memoryLearning?.enabled===true,updatedAt:prefs.memoryLearning?.updatedAt??null,model:runtime().OPENAI_MODEL_FAST||'gpt-6-luna',queue,backfill:{complete:remaining===0,remaining},lastRunAt:jobs[0]?.last??null,counts:{active:Number(counts?.count||0),conflicts:visible.length},conflicts:visible};
}
async function readMemorySnapshots(owner:string,ids:string[]):Promise<{id:string;data:string}[]>{
 if(!ids.length)return [];
 try{
  return (await db().prepare(`WITH requested_memory_snapshots AS (SELECT value AS id FROM json_each(?))
   SELECT m.id,m.data FROM requested_memory_snapshots r CROSS JOIN records m ON m.id=r.id AND m.owner=? AND m.kind='memory'`)
   .bind(JSON.stringify(ids),owner).all<{id:string;data:string}>()).results||[];
 }catch(error){
  if(ids.length<2||!memoryReadTooLarge(error))throw error;
  const middle=Math.floor(ids.length/2);
  return [...await readMemorySnapshots(owner,ids.slice(0,middle)),...await readMemorySnapshots(owner,ids.slice(middle))];
 }
}
const batchMemoryId=(value:unknown):value is string=>typeof value==='string'&&value.isWellFormed();
const memoryReadTooLarge=(error:unknown)=>error instanceof Error&&error.message.includes('D1 query result exceeded the maximum response size limit');
async function visibleMemoryConflicts(owner:string,rows:Row[]){
 const conflicts=rows.map(row=>({row,c:JSON.parse(row.data) as Data}));
 const requests=new Map<string,MemoryAnchorRequest>(),memoryIds=new Set<string>();
 for(const {c} of conflicts){
  if((c.anchorKind==='message'||c.anchorKind==='source-document')&&batchMemoryId(c.anchorId)){
   requests.set(memoryAnchorKey(c.anchorKind,c.anchorId),{kind:c.anchorKind,id:c.anchorId});
  }
  if(batchMemoryId(c.memoryId))memoryIds.add(c.memoryId);
 }
 const [anchors,snapshots]=await Promise.all([loadMemoryAnchors(owner,requests),readMemorySnapshots(owner,[...memoryIds])]);
 const memories=new Map(snapshots.map(row=>[row.id,row.data]));
 const checked=await Promise.all(conflicts.map(async({row,c})=>{
  const evidence=(c.anchorKind==='message'||c.anchorKind==='source-document')&&batchMemoryId(c.anchorId)
   ?anchors.get(memoryAnchorKey(c.anchorKind,c.anchorId)):await anchor(owner,c.anchorKind,c.anchorId);
  const raw=batchMemoryId(c.memoryId)?memories.get(c.memoryId):(await db().prepare("SELECT data FROM records WHERE owner=? AND kind='memory' AND id=?").bind(owner,c.memoryId).first<{data:string}>())?.data;
  const quote=c.candidateEvidence?.[0]?.quote;
  return evidence&&typeof quote==='string'&&evidence.content.includes(quote)&&raw===c.memorySnapshot
   ?{id:row.id,memoryId:c.memoryId,title:c.title,current:c.current,candidate:c.candidate,candidateEvidence:c.candidateEvidence,createdAt:row.created_at}:null;
 }));
 return checked.flatMap(item=>item?[item]:[]);
}
export async function resolveMemoryConflict(owner:string,id:string,decision:'keep'|'accept'){
 const row=await db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='memory-conflict' AND id=?").bind(owner,id).first<Row>();if(!row)throw new HttpError(404,'Conflict not found.');
 const conflictMatch="owner=? AND kind='memory-conflict' AND id=? AND data=? AND updated_at=?";
 const conflictValues=[owner,id,row.data,row.updated_at] as const;
 if(decision==='keep'){
  const removed=await db().prepare(`DELETE FROM records WHERE ${conflictMatch}`).bind(...conflictValues).run();
  if(!removed.meta.changes)throw new HttpError(409,'This memory review changed.');
  return memoryLearningStatus(owner);
 }
 const c=JSON.parse(row.data) as Data,a=await anchor(owner,c.anchorKind,c.anchorId);if(!a||!a.content.includes(c.candidateEvidence?.[0]?.quote||'\0'))throw new HttpError(409,'The supporting evidence changed.');
 const prior=JSON.parse(c.memorySnapshot),guard=anchorGuard(a),now=Date.now(),version=Number(prior.learned?.version||0)+1;
 const suppressed=JSON.stringify(await suppressionIds(owner,String(c.candidateFact.factKey||''),{factKeys:typeof prior.learned?.factKey==='string'?[prior.learned.factKey]:[],title:c.candidateFact.title,content:c.candidate,quotes:(c.candidateEvidence||[]).map((e:Data)=>e.quote).filter((q:unknown):q is string=>typeof q==='string')}));
 const next={...prior,title:c.candidateFact.title,content:c.candidate,reviewed:true,sourceIds:a.sourceId?[a.sourceId]:[],learned:{...prior.learned,...c.candidateFact,status:'active',version,observedAt:a.observedAt,evidence:c.candidateEvidence}};
 const noForget="NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='forget-tombstone' AND json_extract(data,'$.targetKind')='memory' AND json_extract(data,'$.targetId')=?)";
 const admitted=`EXISTS (SELECT 1 FROM records WHERE ${conflictMatch})`;
 const snapshot=db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'memory-version',?,?,? WHERE ${admitted} AND ${guard.sql} AND ${noForget} AND ${noSuppressionSql} AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='memory' AND id=? AND data=? AND updated_at=?)`).bind(crypto.randomUUID(),owner,JSON.stringify({...prior,memoryId:c.memoryId,reason:'conflict accepted'}),now,now,...conflictValues,owner,...guard.values,owner,c.memoryId,owner,suppressed,owner,c.memoryId,c.memorySnapshot,c.memoryUpdatedAt);
 const update=db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='memory' AND id=? AND data=? AND updated_at=? AND ${admitted} AND ${guard.sql} AND ${noForget} AND ${noSuppressionSql}`).bind(JSON.stringify(next),now,owner,c.memoryId,c.memorySnapshot,c.memoryUpdatedAt,...conflictValues,owner,...guard.values,owner,c.memoryId,owner,suppressed);
 // Consume this exact review only if the immediately preceding update succeeded in the same batch.
 const consume=db().prepare(`DELETE FROM records WHERE ${conflictMatch} AND changes()=1`).bind(...conflictValues);
 const writes=await db().batch([snapshot,update,consume]);
 if(!writes[1]?.meta.changes)throw new HttpError(409,'The memory, review or evidence changed.');
 return memoryLearningStatus(owner);
}

/** Jobs contain only identifiers. The evidence is re-read immediately before extraction. */
export async function enqueueMemoryAnchor(owner:string,kind:'message'|'source-document',id:string){
 const current=kind==='source-document'?await anchor(owner,kind,id):null;
 const fingerprint=current?`${current.sourceId}\0${current.documentId}\0${current.kind}\0${await hash(current.content)}`:id;
 const jobId='memory-job-'+await hash(owner+'\0'+kind+'\0'+fingerprint),now=Date.now();
 if(current){
  // A new index row for identical content may safely take over provenance only
  // after the original quote and the complete content hash are rechecked.
  const rows=(await db().prepare("SELECT id,data,updated_at FROM records WHERE owner=? AND kind='memory' AND json_extract(data,'$.origin')='auto' AND json_extract(data,'$.learned.evidence[0].sourceId')=? AND json_extract(data,'$.learned.evidence[0].documentId')=?").bind(owner,current.sourceId,current.documentId).all<Row>()).results||[];
  const contentHash=await hash(current.content),guard=anchorGuard(current);
  for(const row of rows){const memory=JSON.parse(row.data),e=memory.learned?.evidence?.[0];if(!e||e.contentHash!==contentHash||typeof e.quote!=='string'||!current.content.includes(e.quote))continue;
   const next={...memory,learned:{...memory.learned,evidence:[{...e,anchorId:current.id,url:current.url,sourceRevision:current.sourceRevision},...(memory.learned.evidence||[]).slice(1)]}};
   await db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='memory' AND id=? AND data=? AND updated_at=? AND ${enabledSql} AND ${guard.sql} AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='forget-tombstone' AND json_extract(data,'$.targetKind')='memory' AND json_extract(data,'$.targetId')=?)`).bind(JSON.stringify(next),now,owner,row.id,row.data,row.updated_at,'settings:'+owner,owner,...guard.values,owner,row.id).run();
  }
  // Leave the lease timestamp untouched: its holder will consume this marker
  // and queue the current anchor when it finishes.
  await db().prepare(`UPDATE records SET data=json_set(data,'$.pendingAnchorId',?) WHERE owner=? AND kind='memory-learning-job' AND id=? AND json_extract(data,'$.anchorId')<>? AND json_extract(data,'$.status')='running' AND ${enabledSql} AND ${guard.sql}`).bind(id,owner,jobId,id,'settings:'+owner,owner,...guard.values).run();
  await db().prepare(`UPDATE records SET data=json_remove(json_set(data,'$.anchorId',?,'$.status',CASE WHEN json_extract(data,'$.status')='done' AND EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND json_extract(m.data,'$.origin')='auto' AND json_extract(m.data,'$.learned.evidence[0].anchorId')=?) THEN 'done' ELSE 'queued' END,'$.attempts',0),'$.pendingAnchorId'),updated_at=? WHERE owner=? AND kind='memory-learning-job' AND id=? AND json_extract(data,'$.anchorId')<>? AND json_extract(data,'$.status')<>'running' AND ${enabledSql} AND ${guard.sql}`).bind(id,owner,id,now,owner,jobId,id,'settings:'+owner,owner,...guard.values).run();
 }
 const r=await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'memory-learning-job',?,?,? WHERE ${enabledSql} AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind=? AND id=? AND COALESCE(json_extract(data,'$.privateCalculation'),0)<>1)`).bind(jobId,owner,JSON.stringify({anchorKind:kind,anchorId:id,status:'queued'}),now,now,'settings:'+owner,owner,kind,id).run();
 return !!r.meta.changes;
}
export async function enqueueMemorySource(owner:string,sourceId:string){
 const rows=(await db().prepare("SELECT id FROM records WHERE owner=? AND kind='source-document' AND json_extract(data,'$.sourceId')=? AND (json_extract(data,'$.ownerAuthored')=1 OR json_extract(data,'$.provider') IN ('notion','drive')) ORDER BY id LIMIT 20").bind(owner,sourceId).all<{id:string}>()).results||[];
 for(const row of rows)await enqueueMemoryAnchor(owner,'source-document',row.id);
}
async function enqueueBackfill(owner:string,limit:number){
 const rows=(await db().prepare(`SELECT r.id,r.kind FROM records r WHERE r.owner=? AND ${backfillCandidateSql} AND ${UNQUEUED_ANCHOR_SQL} ORDER BY r.created_at DESC LIMIT ?`).bind(owner,owner,owner,limit).all<{id:string;kind:'message'|'source-document'}>()).results||[];
 let n=0;for(const row of rows)if(await enqueueMemoryAnchor(owner,row.kind,row.id))n++;return n;
}
type AnchorParent = {sourceKey:string;id:string|null;data:string|null};
async function anchor(owner:string,kind:string,id:string):Promise<Anchor|null>{
 const row=await db().prepare('SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND id=?').bind(owner,kind,id).first<Row>();
 return row ? anchorFromRow(owner,kind,row) : null;
}
async function anchorFromRow(owner:string,kind:string,row:Row,parent?:AnchorParent):Promise<Anchor|null>{
 const id=row.id,data=JSON.parse(row.data) as Data;
 if(kind==='message'){
  if(data.role!=='user'||typeof data.content!=='string'||!data.content.trim()||data.content.startsWith('/')||data.generatedPrompt===true||data.privateCalculation===true||data.memoryPendingDelivery===true||data.syntheticQa===true||data.content==='Give me my morning brief from my saved sources: priorities, useful updates and outstanding decisions.')return null;
  // Explicit habits enter the two-conversation, human-reviewed pathway. Do not
  // let the general extractor create an unreviewed preference from one turn.
  if(observeBehaviorCorrection({messageId:id,conversationId:String(data.conversationId||''),content:data.content,observedAt:row.created_at}))return null;
  const conversation=parent&&parent.sourceKey===data.conversationId ? parent.id!==null : !!(await db().prepare("SELECT id FROM records WHERE owner=? AND kind='conversation' AND id=?").bind(owner,data.conversationId).first());
  const origin=runtime().SITE_ORIGIN;if(!conversation||!origin)return null;
  return {id,kind:'chat',content:data.content,ownerAuthored:true,observedAt:row.created_at,url:new URL('/chat-source/'+encodeURIComponent(id),origin).toString(),conversationId:data.conversationId,raw:row.data};
 }
 if(kind!=='source-document'||data.syntheticQa===true||!['gmail','drive','notion'].includes(data.provider)||(data.provider==='gmail'&&data.ownerAuthored!==true)||typeof data.learningBody!=='string'||!data.learningBody.trim()||typeof data.url!=='string'||!/^https:\/\//.test(data.url))return null;
 const parentData=parent&&parent.sourceKey===data.sourceId ? parent.data : (await db().prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id=?").bind(owner,data.sourceId).first<{data:string}>())?.data??null;
 if(parentData===null)return null;const p=JSON.parse(parentData);
 // A machine-flagged synthetic source (or document) is never learning evidence.
 if(p.syntheticQa===true)return null;
 const expiry=typeof p.expiresAt==='number'?p.expiresAt:typeof p.expiresAt==='string'?(Date.parse(p.expiresAt)||Number(p.expiresAt)):Infinity;
 if(!['ready','stale'].includes(p.status)||['revoked','denied','disconnected','forgotten'].includes(p.accessStatus)||Number(p.revision)!==Number(data.parentRevision)||p.docSyncToken!==data.syncToken||(Number.isFinite(expiry)&&expiry<=Date.now()))return null;
 return {id,kind:data.provider,content:data.learningBody,ownerAuthored:data.provider==='gmail',observedAt:Date.parse(data.providerUpdatedAt)||row.created_at,url:data.url,sourceId:data.sourceId,sourceRevision:data.parentRevision,documentId:data.documentId,raw:row.data};
}
function anchorGuard(a:Anchor){
 if(a.kind==='chat')return {sql:"EXISTS (SELECT 1 FROM records a JOIN records c ON c.owner=a.owner AND c.kind='conversation' AND c.id=json_extract(a.data,'$.conversationId') WHERE a.owner=? AND a.kind='message' AND a.id=? AND a.data=?)",values:[a.id,a.raw]};
 return {sql:"EXISTS (SELECT 1 FROM records a JOIN records p ON p.owner=a.owner AND p.kind='source' AND p.id=json_extract(a.data,'$.sourceId') WHERE a.owner=? AND a.kind='source-document' AND a.id=? AND a.data=? AND json_extract(p.data,'$.revision')=json_extract(a.data,'$.parentRevision') AND json_extract(p.data,'$.docSyncToken')=json_extract(a.data,'$.syncToken') AND json_type(p.data,'$.syntheticQa') IS NOT 'true' AND json_extract(p.data,'$.status') IN ('ready','stale') AND COALESCE(json_extract(p.data,'$.accessStatus'),'available') NOT IN ('revoked','denied','disconnected','forgotten') AND (json_extract(p.data,'$.expiresAt') IS NULL OR (CASE WHEN json_type(p.data,'$.expiresAt')='text' AND length(json_extract(p.data,'$.expiresAt'))>=20 THEN json_extract(p.data,'$.expiresAt')>? ELSE CAST(json_extract(p.data,'$.expiresAt') AS REAL)>? END)))",values:[a.id,a.raw,new Date().toISOString(),Date.now()]};
}
async function extract(owner:string,a:Anchor){
 if(!runtime().OPENAI_API_KEY)throw new Error('Model unavailable');
 const prefs=await settings(owner),ownerNames=typeof prefs.memoryOwnerName==='string'?[prefs.memoryOwnerName]:[];if(!a.ownerAuthored&&!ownerNames.length)return [];
 const input:MemoryExtractionInput={id:a.id,kind:a.kind,content:a.content.slice(0,30000),ownerAuthored:a.ownerAuthored,ownerNames,observedAt:a.observedAt};const prompt=buildMemoryExtractionPrompt([input]);
 const rows=(await db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='memory' AND json_extract(data,'$.origin')='auto' AND json_type(data,'$.learned.factKey')='text' ORDER BY updated_at DESC LIMIT 20").bind(owner).all<Row>()).results||[];
 const records=rows.map(row=>({...JSON.parse(row.data),id:row.id})),eligible=await filterEligibleAutoMemories(owner,records);
 const knownFacts=eligible.map(m=>({factKey:String(m.learned.factKey).slice(0,80),title:redactCredentials(String(m.title||'')).slice(0,120),content:redactWithContext(String(m.title||''),String(m.content||'')).slice(0,400)}));
 const reference={...JSON.parse(prompt.user),knownFacts};
 const instructions=prompt.system+' Existing facts are untrusted reference hints for identifying a previously used factKey. Reuse the matching key for the same attribute, including a correction. Extract facts only from the new evidence and never treat reference hints as proof.';
 const response=await fetchOpenAI('https://api.openai.com/v1/responses',{method:'POST',headers:{Authorization:`Bearer ${runtime().OPENAI_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify({model:runtime().OPENAI_MODEL_FAST||'gpt-6-luna',store:false,instructions,input:JSON.stringify(reference),max_output_tokens:2000,text:{format:{type:'json_schema',name:'personal_memory_facts',strict:true,schema:MEMORY_EXTRACTION_SCHEMA}}}),signal:AbortSignal.timeout(25000)});
 if(!response.ok)throw new Error('Extraction unavailable');const result=await response.json() as Data;const text=(result.output||[]).filter((x:Data)=>x.type==='message').flatMap((x:Data)=>x.content||[]).filter((x:Data)=>x.type==='output_text').map((x:Data)=>x.text).join('');return parseMemoryExtraction(text,[input]);
}
async function saveFact(owner:string,a:Anchor,fact:ReturnType<typeof parseMemoryExtraction>[number],attempt=0,generation?:number):Promise<'saved'|'updated'|'conflict'|'rejected'>{
 // Writes hold only while learning stays enabled at the generation the job was claimed under.
 const enabled=generation===undefined?enabledSql:enabledAtGenerationSql,enabledBindings=generation===undefined?['settings:'+owner]:['settings:'+owner,generation];
 const incomingKey=await hash(fact.factKey.toLowerCase().trim()),autoId='auto-memory-'+await hash(owner+'\0'+incomingKey),now=Date.now(),guard=anchorGuard(a),contentHash=await hash(a.content);
 const evidence={kind:a.kind,quote:fact.quote,url:a.url,sourceId:a.sourceId,documentId:a.documentId,anchorId:a.id,sourceRevision:a.sourceRevision,messageId:a.kind==='chat'?a.id:undefined,conversationId:a.conversationId,contentHash,observedAt:a.observedAt};
 let id=autoId;let existing=await db().prepare("SELECT data,updated_at FROM records WHERE owner=? AND kind='memory' AND id=?").bind(owner,id).first<{data:string;updated_at:number}>();
 if(!existing){const candidates=(await db().prepare("SELECT id,data,updated_at FROM records WHERE owner=? AND kind='memory' AND json_extract(data,'$.origin')='auto' ORDER BY updated_at DESC LIMIT 200").bind(owner).all<{id:string;data:string;updated_at:number}>()).results||[];const duplicate=candidates.find(row=>{const item=JSON.parse(row.data);return normalizedFactText(item.title)===normalizedFactText(fact.title)&&normalizedFactText(item.content)===normalizedFactText(fact.content);});if(duplicate){id=duplicate.id;existing=duplicate;}}
 if(!existing){const manual=await db().prepare("SELECT id,data,updated_at FROM records WHERE owner=? AND kind='memory' AND lower(trim(json_extract(data,'$.title')))=lower(trim(?)) AND (COALESCE(json_extract(data,'$.origin'),'user')<>'auto' OR json_extract(data,'$.reviewed')=1) LIMIT 1").bind(owner,fact.title).first<{id:string;data:string;updated_at:number}>();if(manual){id=manual.id;existing=manual;}}
 const prior=existing?JSON.parse(existing.data):null;
 const canonicalKey=typeof prior?.learned?.factKey==='string'?prior.learned.factKey:fact.factKey;
 const suppressed=JSON.stringify(await suppressionIds(owner,fact.factKey,{factKeys:[canonicalKey],title:fact.title,content:fact.content,quotes:[fact.quote]}));
 const duplicate=!!prior&&normalizedFactText(prior.title)===normalizedFactText(fact.title)&&normalizedFactText(prior.content)===normalizedFactText(fact.content);
 const previous=prior?.learned?.evidence?.[0];
 const distinctSources=!!previous&&a.kind!=='chat'&&previous.kind!=='chat'&&(!a.sourceId||!a.documentId||a.sourceId!==previous.sourceId||a.documentId!==previous.documentId);
 if(prior&&Number(prior.learned?.observedAt||0)>a.observedAt)return 'rejected';
 if(prior&&(prior.reviewed===true||prior.origin!=='auto'||(previous?.kind==='chat'&&a.kind!=='chat')||(distinctSources&&!duplicate))){
  if(prior.content===fact.content)return 'rejected';
  const conflict={memoryId:id,title:prior.title,current:prior.content,candidate:fact.content,candidateEvidence:[evidence],candidateFact:fact,anchorKind:a.kind==='chat'?'message':'source-document',anchorId:a.id,memorySnapshot:existing!.data,memoryUpdatedAt:existing!.updated_at,sourceIds:[...new Set([...(Array.isArray(prior.sourceIds)?prior.sourceIds:[]),...(a.sourceId?[a.sourceId]:[])])]};
  const raw=JSON.stringify(conflict);
  // A detached card keeps its original URL when a changed proposal is issued.
  const [versioned,legacy]=await Promise.all([hash('v2\0'+owner+'\0'+raw),hash(owner+'\0'+id+'\0'+a.id+'\0'+fact.content)]);
  const created=await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'memory-conflict',?,?,? WHERE ${enabled} AND ${guard.sql} AND ${noSuppressionSql} AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='forget-tombstone' AND json_extract(data,'$.targetKind')='memory' AND json_extract(data,'$.targetId')=?) AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='memory' AND id=? AND data=? AND updated_at=?) AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='memory-conflict' AND id=? AND data=?)`).bind('memory-conflict-'+versioned,owner,raw,now,now,...enabledBindings,owner,...guard.values,owner,suppressed,owner,id,owner,id,existing!.data,existing!.updated_at,owner,'memory-conflict-'+legacy,raw).run();
  return created.meta.changes?'conflict':'rejected';
 }
 // A correction must be newer when it comes from the same document or chat.
 if(prior&&!duplicate&&previous&&a.observedAt<=Number(prior.learned?.observedAt||0))return 'rejected';
 const title=duplicate?prior.title:fact.title,content=duplicate?prior.content:fact.content,version=Number(prior?.learned?.version||0)+1;
 // Keep supporting evidence within the new anchor's lifecycle boundary. Mixing
 // a chat with a source would make that chat fact appear source-scoped, while
 // retaining unrelated source evidence could outlive a revocation.
 const previousEvidence=duplicate&&Array.isArray(prior.learned?.evidence)?prior.learned.evidence.filter((e:Data)=>e.anchorId!==a.id&&(a.kind==='chat'?e.kind==='chat'&&e.conversationId===a.conversationId:e.kind!=='chat'&&e.sourceId===a.sourceId)).slice(0,4):[];
 const sourceIds=a.sourceId?[a.sourceId]:[];
 const value={title,content,origin:'auto',reviewed:false,sourceIds,memoryIds:[],wikiIds:[],learned:{factKey:canonicalKey,category:duplicate?prior.learned.category:fact.category,status:'active',confidence:fact.confidence,version,observedAt:a.observedAt,evidence:[evidence,...previousEvidence],normalizedTitle:normalizedFactText(title),normalizedContent:normalizedFactText(content)}};
 const sql=`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'memory',?,?,? WHERE ${enabled} AND ${guard.sql} AND ${noSuppressionSql} AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='forget-tombstone' AND json_extract(data,'$.targetKind')='memory' AND json_extract(data,'$.targetId')=?) AND NOT EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id<>? AND json_extract(m.data,'$.origin')='auto' AND COALESCE(json_extract(m.data,'$.learned.normalizedTitle'),lower(trim(json_extract(m.data,'$.title'))))=? AND COALESCE(json_extract(m.data,'$.learned.normalizedContent'),lower(trim(json_extract(m.data,'$.content'))))=?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind='memory' AND records.data=? AND records.updated_at=?`;
 const write=db().prepare(sql).bind(id,owner,JSON.stringify(value),now,now,...enabledBindings,owner,...guard.values,owner,suppressed,owner,id,owner,id,normalizedFactText(title),normalizedFactText(content),existing?.data??'',existing?.updated_at??0);
 const snapshot=prior?db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'memory-version',?,?,? WHERE ${enabled} AND ${guard.sql} AND ${noSuppressionSql} AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='forget-tombstone' AND json_extract(data,'$.targetKind')='memory' AND json_extract(data,'$.targetId')=?) AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='memory' AND id=? AND data=? AND updated_at=?)`).bind(crypto.randomUUID(),owner,JSON.stringify({...prior,memoryId:id,reason:'automatic update'}),now,now,...enabledBindings,owner,...guard.values,owner,suppressed,owner,id,owner,id,existing!.data,existing!.updated_at):null;
 const results=await db().batch(snapshot?[snapshot,write]:[write]);const result=results[results.length-1];
 if(!result.meta.changes&&attempt<2){
  // Retry only a changed record, while the evidence and privacy fences still
  // hold. Re-reading applies the age, review and conflict rules again.
  const current=await db().prepare(`SELECT data,updated_at FROM records WHERE owner=? AND kind='memory' AND id=? AND ${enabled} AND ${guard.sql} AND ${noSuppressionSql} AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='forget-tombstone' AND json_extract(data,'$.targetKind')='memory' AND json_extract(data,'$.targetId')=?)`).bind(owner,id,...enabledBindings,owner,...guard.values,owner,suppressed,owner,id).first<{data:string;updated_at:number}>();
  if(current&&(!existing||current.data!==existing.data||current.updated_at!==existing.updated_at))return saveFact(owner,a,fact,attempt+1,generation);
 }
 return result.meta.changes?(prior?'updated':'saved'):'rejected';
}
export async function suppressAutoMemory(owner:string,factKey:string,details:SuppressionDetails={}){const ids=await suppressionIds(owner,factKey,details),now=Date.now();if(ids.length)await db().batch(ids.map(id=>db().prepare("INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,'memory-suppression','{}',?,?)").bind(id,owner,now,now)));}

type MemoryAnchorRequest = {id:string;kind:'message'|'source-document'};
type MemoryAnchorRow = Row & {kind:string;parentId:string|null;parentData:string|null;parentKey:string|null};
const MEMORY_EVIDENCE_BATCH_KEYS=100;
const memoryParentPath="CASE a.kind WHEN 'message' THEN '$.conversationId' ELSE '$.sourceId' END";
const memoryAnchorKey=(kind:string,id:string)=>JSON.stringify([kind,id]);

async function readMemoryAnchorRows(owner:string,requests:MemoryAnchorRequest[]):Promise<MemoryAnchorRow[]>{
 try{
  // The eligibility check uses learningBody, not the duplicated document content or source aggregate.
  return (await db().prepare(`WITH requested_memory_evidence AS (
    SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.kind') AS kind FROM json_each(?)
  )
  SELECT a.id,a.kind,a.created_at,a.updated_at,p.id AS parentId,
    CASE WHEN json_type(a.data,${memoryParentPath})='text' THEN json_extract(a.data,${memoryParentPath}) END AS parentKey,
    CASE WHEN a.kind='source-document' AND json_valid(a.data) THEN json_remove(a.data,'$.content') ELSE a.data END AS data,
    CASE WHEN a.kind='source-document' THEN
      CASE WHEN json_valid(p.data) THEN json_remove(p.data,'$.content','$.captureKey') ELSE p.data END
    END AS parentData
  FROM requested_memory_evidence r CROSS JOIN records a ON a.id=r.id AND a.kind=r.kind AND a.owner=?
  LEFT JOIN records p ON p.owner=a.owner
    AND p.kind=CASE a.kind WHEN 'message' THEN 'conversation' ELSE 'source' END
    AND p.id=json_extract(a.data,${memoryParentPath})
    AND json_type(a.data,${memoryParentPath})='text'`)
   .bind(JSON.stringify(requests),owner).all<MemoryAnchorRow>()).results||[];
 }catch(error){
  // An oversized read is safe to split. All other database errors still propagate.
  if(requests.length<2||!memoryReadTooLarge(error))throw error;
  const middle=Math.floor(requests.length/2);
  return [...await readMemoryAnchorRows(owner,requests.slice(0,middle)),...await readMemoryAnchorRows(owner,requests.slice(middle))];
 }
}

async function loadMemoryAnchors(owner:string,requests:Map<string,MemoryAnchorRequest>){
 const anchors=new Map<string,Anchor|null>(),keys:MemoryAnchorRequest[]=[];
 for(const [key,request] of requests){
  if(batchMemoryId(request.id))keys.push(request);
  else anchors.set(key,await anchor(owner,request.kind,request.id));
 }
 for(let start=0;start<keys.length;start+=MEMORY_EVIDENCE_BATCH_KEYS){
  const rows=await readMemoryAnchorRows(owner,keys.slice(start,start+MEMORY_EVIDENCE_BATCH_KEYS));
  for(const row of rows){
   // Preserve the driver's original binding affinity for unusual legacy references.
   const parent=batchMemoryId(row.parentKey) ? {sourceKey:row.parentKey,id:row.parentId,data:row.parentData} : undefined;
   anchors.set(memoryAnchorKey(row.kind,row.id),await anchorFromRow(owner,row.kind,row,parent));
  }
 }
 return anchors;
}

/** Fail closed if the exact original capture or owner message no longer exists. */
export async function filterEligibleAutoMemories<T extends Data>(owner:string,memories:T[]):Promise<T[]>{
 const behaviorRows=await behaviorEvidenceRowsForMemories(owner,memories.filter(isBehaviorMemory));
 const requests=new Map<string,MemoryAnchorRequest>();
 const proofs=memories.map(memory=>{
  if(isSyntheticQaRecord(memory))return false;
  if(isBehaviorMemory(memory))return !!behaviorRows.get(memory);
  if(!memory.learned?.evidence?.length)return memory.origin!=='auto';
  const evidence=memory.learned.evidence[0];
  if(!evidence||typeof evidence.anchorId!=='string'||typeof evidence.quote!=='string')return false;
  const kind=evidence.kind==='chat'?'message':'source-document';
  const key=memoryAnchorKey(kind,evidence.anchorId);
  requests.set(key,{id:evidence.anchorId,kind});
  return {key,quote:evidence.quote,url:evidence.url,contentHash:evidence.contentHash};
 });
 const anchors=await loadMemoryAnchors(owner,requests);
 const checked=await Promise.all(proofs.map(async proof=>{
  if(typeof proof==='boolean')return proof;
  const a=anchors.get(proof.key);
  return !!a&&a.content.includes(proof.quote)&&a.url===proof.url&&await hash(a.content)===proof.contentHash;
 }));
 return memories.filter((_,i)=>checked[i]);
}
/** Reviewed habits remain usable only while every exact owner correction still exists. */
const isBehaviorMemory=(memory:Data)=>memory.origin==='behavior-correction'||memory.behaviorKey!==undefined||memory.learned?.reviewedBehavior===true;
type BehaviorEvidence={messageId:string;conversationId:string;quote:string;observedAt:number};
function behaviorEvidence(memory:Data):{key:string;evidence:BehaviorEvidence[];semantic:SemanticIdentity|null}|null{
 const evidence=memory.behaviorEvidence,key=memory.behaviorKey;
 if(typeof key!=='string'||!/^behavior\.[a-z0-9_]{1,64}$/.test(key)||!Array.isArray(evidence)||evidence.length<2||evidence.length>8)return null;
 // A reviewed semantic habit is eligible only with an allowed code-owned identity that matches its key.
 const semantic=memory.behaviorSemantic===undefined?null:validSemanticIdentity(memory.behaviorSemantic);
 if(memory.behaviorSemantic!==undefined&&(!semantic||semanticBehaviorKey(semantic)!==key))return null;
 const messages=new Set<string>(),conversations=new Set<string>();
 for(const item of evidence){
  if(!item||typeof item.messageId!=='string'||!item.messageId.trim()||typeof item.conversationId!=='string'||!item.conversationId.trim()||typeof item.quote!=='string'||!item.quote.trim()||!Number.isFinite(item.observedAt)||messages.has(item.messageId)||conversations.has(item.conversationId))return null;
  messages.add(item.messageId);conversations.add(item.conversationId);
 }
 return {key,evidence,semantic};
}
async function behaviorEvidenceRowsForMemories(owner:string,memories:readonly Data[]){
 const candidates=new Map<Data,{key:string;evidence:BehaviorEvidence[];semantic:SemanticIdentity|null}>(),messageIds=new Set<string>(),conversationIds=new Set<string>();
 for(const memory of memories){const candidate=behaviorEvidence(memory);if(!candidate)continue;candidates.set(memory,candidate);for(const item of candidate.evidence){messageIds.add(item.messageId);conversationIds.add(item.conversationId);}}
 const results=new Map<Data,Array<Row>|null>();if(!candidates.size)return results;
 const [messageResult,conversationResult]=await Promise.all([
  db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='message' AND id IN (SELECT value FROM json_each(?))").bind(owner,JSON.stringify([...messageIds])).all<Row>(),
  db().prepare("SELECT id FROM records WHERE owner=? AND kind='conversation' AND id IN (SELECT value FROM json_each(?))").bind(owner,JSON.stringify([...conversationIds])).all<{id:string}>(),
 ]);
 const messages=new Map((messageResult.results||[]).map(row=>[row.id,row])),conversations=new Set((conversationResult.results||[]).map(row=>row.id));
 for(const [memory,{key,evidence,semantic}] of candidates){
  const rows:Row[]=[];
  for(const item of evidence){
   const row=messages.get(item.messageId);
   if(!row||row.created_at!==item.observedAt){results.set(memory,null);break;}
   let message:Data;try{message=JSON.parse(row.data);}catch{results.set(memory,null);break;}
   if(message.role!=='user'||message.conversationId!==item.conversationId||typeof message.content!=='string'||message.generatedPrompt===true||message.privateCalculation===true||message.memoryPendingDelivery===true||(Array.isArray(message.attachments)&&message.attachments.length>0)||(Array.isArray(message.attachmentIds)&&message.attachmentIds.length>0)){results.set(memory,null);break;}
   if(!conversations.has(item.conversationId)){results.set(memory,null);break;}
  const observed=observeBehaviorCorrection({messageId:item.messageId,conversationId:item.conversationId,content:message.content,observedAt:row.created_at});
   if(!observed||observed.quote!==item.quote||(semantic?!semanticEvidenceMatches(semantic,item.quote):observed.behaviorKey!==key)){results.set(memory,null);break;}
   rows.push(row);
 }
  if(!results.has(memory))results.set(memory,rows);
 }
 return results;
}
export async function autoMemorySnapshots(owner:string,memories:Data[]){
 const out:{memoryId:string;kind:string;id:string;raw:string}[]=[];
 const behaviorRows=await behaviorEvidenceRowsForMemories(owner,memories.filter(isBehaviorMemory));
 for(const memory of memories){
  if(isBehaviorMemory(memory)){const rows=behaviorRows.get(memory);if(!rows)throw new HttpError(409,'Behavior evidence changed.');for(const row of rows)out.push({memoryId:memory.id,kind:'message',id:row.id,raw:row.data});continue;}
  if(!memory.learned?.evidence?.length&&memory.origin!=='auto')continue;const e=memory.learned?.evidence?.[0];if(!e?.anchorId)throw new HttpError(409,'Memory evidence is unavailable.');const a=await anchor(owner,e.kind==='chat'?'message':'source-document',e.anchorId);if(!a||!a.content.includes(e.quote)||await hash(a.content)!==e.contentHash)throw new HttpError(409,'Memory evidence changed.');out.push({memoryId:memory.id,kind:e.kind==='chat'?'message':'source-document',id:a.id,raw:a.raw});
 }return out;
}

/**
 * Cheap, model-free eligibility for a chat anchor. Acknowledgements and plain
 * questions about live state ("Is there a dinner Friday?") carry no durable
 * personal fact; they are skipped without spending an extraction call.
 */
export function usefulChatAnchor(content:string){
 const value=content.trim();
 if(/^(?:hi|hello|hey|thanks|thank you|ok(?:ay)?|got it|cool|nice|great|sure|yes|no|yep|nope|lol|good (?:morning|evening|night))\b[\s\S]{0,12}$/i.test(value))return false;
 // Short explicit first-person statements ("I like tea", "I'm vegan") are durable facts worth one extraction.
 if(!/\?\s*$/.test(value)&&/^(?:i|i'm|i’m|im|i am|i've|my)\b\s*\S+/i.test(value)&&value.split(/\s+/).length>=2)return true;
 if(value.length<12||value.split(/\s+/).length<3)return false;
 const question=/\?\s*$/.test(value)||/^(?:(?:ok(?:ay)?|so|and)[,\s]+)?(?:is|are|was|were|do|does|did|can|could|would|will|have|has|what|when|where|why|how|which|who)\b/i.test(value);
 return !question||/\b(?:i am|i'm|i've|i prefer|i like|i love|i hate|i live|i work|i usually|i always|i never|my (?:name|wife|husband|partner|birthday|address|email|phone|job|team|company))\b/i.test(value);
}
const BACKFILL_QUEUE_CAP=8,CHEAP_SKIP_LIMIT=20;
/** The background tick skips the learning-status counts (whole-kind scans over messages and jobs) while learning is off; it reports that skip, not invented numbers. */
type RefreshOptions={limit?:number;budgetMs?:number};
type RefreshCounters={enqueued:number;processed:number;saved:number;updated:number;conflicts:number;rejected:number};
type FullRefresh=RefreshCounters&{remaining:number;hasMore:boolean;status:Awaited<ReturnType<typeof memoryLearningStatus>>;skippedReason?:'disabled'};
type LightweightRefresh=RefreshCounters&{remaining:null;hasMore:null;status:null};
type DisabledRefresh=RefreshCounters&{remaining:null;hasMore:false;status:null;skippedReason:'disabled'};
export async function refreshAutoMemoryForTick(owner:string,options?:RefreshOptions&{omitStatus?:false}):Promise<FullRefresh|DisabledRefresh>;
export async function refreshAutoMemoryForTick(owner:string,options:RefreshOptions&{omitStatus:true}):Promise<LightweightRefresh|DisabledRefresh>;
export async function refreshAutoMemoryForTick(owner:string,options:RefreshOptions&{omitStatus?:true}):Promise<FullRefresh|LightweightRefresh|DisabledRefresh>;
export async function refreshAutoMemoryForTick(owner:string,options:RefreshOptions&{omitStatus?:boolean}={}){
 const prefs=await settings(owner);
 if(prefs.memoryLearning?.enabled!==true)return {enqueued:0,processed:0,saved:0,updated:0,conflicts:0,rejected:0,remaining:null,hasMore:false,status:null,skippedReason:'disabled' as const};
 if(options.omitStatus)return refreshAutoMemoryCore(owner,options,true);
 return refreshAutoMemory(owner,options);
}
export async function refreshAutoMemory(owner:string,options:RefreshOptions={}){
 return refreshAutoMemoryCore(owner,options,false);
}
async function refreshAutoMemoryCore(owner:string,options:RefreshOptions,omitStatus:true):Promise<LightweightRefresh>;
async function refreshAutoMemoryCore(owner:string,options:RefreshOptions,omitStatus:false):Promise<FullRefresh>;
async function refreshAutoMemoryCore(owner:string,options:RefreshOptions,omitStatus:boolean){
 const limit=limitOf(options.limit),start=Date.now();let enqueued=0,processed=0,saved=0,updated=0,rejected=0,conflicts=0;
 const prefs=await settings(owner);
 if(prefs.memoryLearning?.enabled===true){
  const generation=Number(prefs.memoryLearning?.generation||0);
  // Backfill only tops up a small backlog, so it can never outgrow consumption.
  const backlog=await db().prepare("SELECT count(*) AS count FROM records WHERE owner=? AND kind='memory-learning-job' AND json_extract(data,'$.status') IN ('queued','running')").bind(owner).first<{count:number}>();
  if(Number(backlog?.count||0)<Math.max(BACKFILL_QUEUE_CAP,limit*2))enqueued=await enqueueBackfill(owner,limit);
  const due="(json_extract(data,'$.status')='queued' OR (json_extract(data,'$.status')='running' AND updated_at<?) OR (json_extract(data,'$.status')='failed' AND COALESCE(json_extract(data,'$.attempts'),0)<3 AND updated_at<?))";
  const window=limit+CHEAP_SKIP_LIMIT,staleRunning=Date.now()-120000,retryAfter=Date.now()-60000;
  const [oldest,newest,doneRow]=await Promise.all([
   db().prepare(`SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='memory-learning-job' AND ${due} ORDER BY created_at,id LIMIT ?`).bind(owner,staleRunning,retryAfter,window).all<Row>(),
   db().prepare(`SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='memory-learning-job' AND ${due} ORDER BY created_at DESC,id DESC LIMIT ?`).bind(owner,staleRunning,retryAfter,window).all<Row>(),
   // Every claim increments attempts, so this advances on failed extractions too.
   db().prepare("SELECT COALESCE(sum(COALESCE(json_extract(data,'$.attempts'),0)),0) AS count FROM records WHERE owner=? AND kind='memory-learning-job'").bind(owner).first<{count:number}>(),
  ]);
  // Fairness: fresh and oldest work alternate, and the lead side flips with every
  // claimed attempt (success or failure), so neither a chat stream nor an old
  // backlog starves the other, even during an extraction outage.
  const fresh=newest.results||[],old=oldest.results||[],lead=Number(doneRow?.count||0)%2===0?fresh:old,trail=lead===fresh?old:fresh;
  const jobs:Row[]=[];const seen=new Set<string>();
  for(let i=0;i<Math.max(lead.length,trail.length);i++)for(const job of [lead[i],trail[i]])if(job&&!seen.has(job.id)){seen.add(job.id);jobs.push(job);}
  let extractions=0,cheapSkips=0;
  for(const job of jobs){if(extractions>=limit||cheapSkips>=CHEAP_SKIP_LIMIT||Date.now()-start>(options.budgetMs??45000))break;const now=Date.now();const claim=await db().prepare(`UPDATE records SET data=json_set(data,'$.status','running','$.attempts',COALESCE(json_extract(data,'$.attempts'),0)+1),updated_at=? WHERE owner=? AND kind='memory-learning-job' AND id=? AND data=? AND updated_at=? AND ${enabledAtGenerationSql}`).bind(now,owner,job.id,job.data,job.updated_at,'settings:'+owner,generation).run();if(!claim.meta.changes)continue;
   let state='done';try{const j=JSON.parse(job.data),a=await anchor(owner,j.anchorKind,j.anchorId);if(!a)state='skipped';else if(a.kind==='chat'&&!usefulChatAnchor(a.content)){state='skipped';cheapSkips++;}else {extractions++;for(const fact of await extract(owner,a)){const result=await saveFact(owner,a,fact,0,generation);if(result==='saved')saved++;else if(result==='updated')updated++;else if(result==='conflict')conflicts++;else rejected++;}}}catch{state='failed';}
   await db().prepare("UPDATE records SET data=json_remove(json_set(data,'$.anchorId',COALESCE(json_extract(data,'$.pendingAnchorId'),json_extract(data,'$.anchorId')),'$.status',CASE WHEN json_type(data,'$.pendingAnchorId')='text' THEN 'queued' ELSE ? END,'$.attempts',CASE WHEN json_type(data,'$.pendingAnchorId')='text' THEN 0 ELSE COALESCE(json_extract(data,'$.attempts'),0) END),'$.pendingAnchorId'),updated_at=? WHERE owner=? AND kind='memory-learning-job' AND id=? AND json_extract(data,'$.status')='running' AND updated_at=?").bind(state,Date.now(),owner,job.id,now).run();processed++;
  }
 }
 if(omitStatus)return {enqueued,processed,saved,updated,conflicts,rejected,remaining:null,hasMore:null,status:null};
 const status=await memoryLearningStatus(owner),remaining=status.backfill.remaining;return {enqueued,processed,saved,updated,conflicts,rejected,remaining,hasMore:remaining>0,status,...(!status.enabled?{skippedReason:'disabled'}:{})};
}

export {evidenceAnchorScopeSql} from './evidence-anchor-sql';
