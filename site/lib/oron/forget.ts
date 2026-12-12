import {conversationStore,messageCountRecount,repairProvenLegacyWorkflowErase} from './conversations';
import {db,get,type Data} from './store';
import {HttpError} from './auth';
import {behaviorSuppressionStatement} from './behavior-suppression';
import {behaviorSuppressionKeys} from './behavior-semantic';
import {pendingWorkspaceForgetKind,pendingWorkspaceForgetPrefix} from './workspace-privacy';

type Row={id:string;kind:string;data:string};
const rootFenceSql=`SELECT id,data FROM records WHERE owner=? AND kind='forget-tombstone'
 AND json_extract(data,'$.targetKind')=? AND json_extract(data,'$.targetId')=? ORDER BY created_at,id LIMIT 1`;
const nestedIds=(refs:unknown)=>Array.isArray(refs)?refs.map((ref:Data)=>ref?.id).filter((id:unknown):id is string=>typeof id==='string'):[];
function recordReferences(data:Data){
 // Workflow runs keep reviewed-memory/wiki provenance nested in lineage; their derived plan/output joins the closure.
 return [...nestedIds(data.lineage?.memoryRevisions),...nestedIds(data.lineage?.wikiRevisions),...(Array.isArray(data.fields)?data.fields.map((field:Data)=>field?.evidence?.kind!=='owner'?field?.evidence?.id:null):[]),...(Array.isArray(data.childIds)?data.childIds:[]),...(Array.isArray(data.receiptRefs)?data.receiptRefs:[]),...(Array.isArray(data.memoryIds)?data.memoryIds:[]),...(Array.isArray(data.wikiIds)?data.wikiIds:[]),...(Array.isArray(data.outcomeIds)?data.outcomeIds:[]),data.parentId,data.parentRunId,data.compositionParentId,data.memoryId,data.approvedMemoryId,data.pageId,data.proposalId,data.skillId,data.draftId,data.taskCaptureId,data.outcomeId,data.messageId,data.conversationId].filter((ref):ref is string=>typeof ref==='string');
}

/** Remove a private record, all declared copies and any chat rows carrying its context. */
export async function forgetPrivateRecord(owner:string,kind:'memory'|'wiki-page',id:string){
 const database=db();
 const rootFence=await database.prepare(rootFenceSql).bind(owner,kind,id).first<{id:string;data:string}>();
 const root=await get(owner,kind,id);
 if(!root&&!rootFence)throw new HttpError(404,'That private note was not found.');
 // Continuation digests quoting this note are invalid from now on; they rebuild lazily without it.
 await database.prepare("DELETE FROM records WHERE owner=? AND kind='continuation-summary' AND EXISTS (SELECT 1 FROM json_each(json_extract(records.data,'$.memoryIds')) WHERE json_each.value=?)").bind(owner,id).run();
 if(kind==='memory'&&typeof root?.learned?.factKey==='string'){const {suppressAutoMemory}=await import('./auto-memory');const quotes=Array.isArray(root.learned.evidence)?root.learned.evidence.map((e:Data)=>e?.quote).filter((q:unknown):q is string=>typeof q==='string'):[];await suppressAutoMemory(owner,root.learned.factKey,{title:typeof root.title==='string'?root.title:undefined,content:typeof root.content==='string'?root.content:undefined,quotes});}

 // Reuse an interrupted operation when possible. A fence intentionally stores
 // only identifiers and operation metadata, so retry never needs deleted text.
 const opening:D1PreparedStatement[]=[];
 const startedAt=Date.now();
 if(rootFence){
  if(typeof JSON.parse(rootFence.data).operationId!=='string')opening.push(database.prepare(`UPDATE records SET data=json_set(data,'$.operationId',?)
    WHERE owner=? AND kind='forget-tombstone' AND id=? AND json_type(data,'$.operationId') IS NOT 'text'`).bind(crypto.randomUUID(),owner,rootFence.id));
 }else{
  // Conditional insertion lets a concurrent retry join the root operation.
  opening.push(database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,'forget-tombstone',?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE owner=? AND kind=? AND id=?)
    AND NOT EXISTS (SELECT 1 FROM records f WHERE f.owner=? AND f.kind='forget-tombstone'
      AND json_extract(f.data,'$.targetKind')=? AND json_extract(f.data,'$.targetId')=?)`)
   .bind(crypto.randomUUID(),owner,JSON.stringify({operationId:crypto.randomUUID(),targetKind:kind,targetId:id}),startedAt,startedAt,owner,kind,id,owner,kind,id));
 }
 // Publish the workspace gate in the same transaction as the first durable fence.
 opening.push(database.prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at)
   SELECT '${pendingWorkspaceForgetPrefix}'||f.id,?,'${pendingWorkspaceForgetKind}',json_object('targetKind',?,'targetId',?),?,?
   FROM (${rootFenceSql}) f`).bind(owner,kind,id,startedAt,startedAt,owner,kind,id));
 await database.batch(opening);
 const joined=await database.prepare(rootFenceSql).bind(owner,kind,id).first<{id:string;data:string}>();
 if(!joined)throw new HttpError(404,'That private note was not found.');
 const operationId=(JSON.parse(joined.data) as Data).operationId;

 const existingFences=(await database.prepare(`SELECT data FROM records WHERE owner=? AND kind='forget-tombstone'
   AND json_extract(data,'$.operationId')=?`).bind(owner,operationId).all<{data:string}>()).results||[];
 const targets=new Map<string,string>([[id,kind]]);
 for(const fence of existingFences){const data=JSON.parse(fence.data) as Data;if(typeof data.targetId==='string'&&typeof data.targetKind==='string')targets.set(data.targetId,data.targetKind);}

 // Compute the complete descendant set before removing any edge. On retry the
 // saved fences seed this closure, including records whose parents were deleted.
 const rows=(await database.prepare('SELECT id,kind,data FROM records WHERE owner=?').bind(owner).all<Row>()).results||[];
 const behaviorKeys=new Set<string>();
 // Each habit row contributes its complete code-owned suppression-key set (stored key,
 // exact keys recomputed from its quotes, semantic identity hash); any overlap joins the closure.
 const rowKeys=new Map<string,string[]>();
 for(const row of rows){if(!['memory','memory-proposal'].includes(row.kind))continue;try{const data=JSON.parse(row.data) as Data;if(typeof data.behaviorKey==='string')rowKeys.set(row.id,await behaviorSuppressionKeys(data));}catch{/* Malformed private rows cannot widen suppression. */}}
 let changed=true;
 while(changed){changed=false;for(const row of rows){
  const keys=rowKeys.get(row.id);
  if(keys&&['memory','memory-proposal'].includes(row.kind)){
   if(targets.has(row.id)){for(const key of keys)if(!behaviorKeys.has(key)){behaviorKeys.add(key);changed=true;}}
   else if(keys.some(key=>behaviorKeys.has(key))){targets.set(row.id,row.kind);changed=true;continue;}
  }
  if(targets.has(row.id)||['message','conversation','source','forget-tombstone'].includes(row.kind))continue;
  const data=JSON.parse(row.data) as Data;
  if(recordReferences(data).some(ref=>targets.has(ref))){targets.set(row.id,row.kind);changed=true;}
 }}

 // Keep only an opaque owner-scoped digest so the forgotten wording cannot be
 // rediscovered from old chat evidence or exposed by the suppression record.
 const suppressionStatements=await Promise.all([...behaviorKeys].map(key=>behaviorSuppressionStatement(database,owner,key,'forgotten')));
 if(suppressionStatements.length){
  await database.batch(suppressionStatements);
  // A same-alias proposal/memory written after the closure snapshot but before the
  // suppression committed is swept now; anything later is blocked by the suppression.
  const late=(await database.prepare("SELECT id,kind,data FROM records WHERE owner=? AND kind IN ('memory','memory-proposal') AND json_type(data,'$.behaviorKey')='text'").bind(owner).all<Row>()).results||[];
  for(const row of late){if(targets.has(row.id))continue;try{const keys=await behaviorSuppressionKeys(JSON.parse(row.data) as Data);if(keys.some(key=>behaviorKeys.has(key)))targets.set(row.id,row.kind);}catch{/* Malformed private rows cannot widen suppression. */}}
 }

 // Publish content-free fences for every current descendant before the single
 // atomic record deletion. Guarded writers can then reject even a third-level
 // dependency after any intermediate record has disappeared.
 const targetRows=[...targets].map(([targetId,targetKind])=>({targetId,targetKind}));
 const now=Date.now();
 await database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
   SELECT lower(hex(randomblob(16))),?,'forget-tombstone',json_object('operationId',?,'targetKind',json_extract(target.value,'$.targetKind'),'targetId',json_extract(target.value,'$.targetId')),?,?
   FROM json_each(?) target WHERE NOT EXISTS (SELECT 1 FROM records f WHERE f.owner=? AND f.kind='forget-tombstone'
     AND json_extract(f.data,'$.operationId')=? AND json_extract(f.data,'$.targetKind')=json_extract(target.value,'$.targetKind')
     AND json_extract(f.data,'$.targetId')=json_extract(target.value,'$.targetId'))`)
  .bind(owner,operationId,now,now,JSON.stringify(targetRows),owner,operationId).run();

 const fencedTargets=(await database.prepare(`SELECT json_extract(data,'$.targetKind') AS targetKind,json_extract(data,'$.targetId') AS targetId
   FROM records WHERE owner=? AND kind='forget-tombstone' AND json_extract(data,'$.operationId')=?`).bind(owner,operationId).all<{targetKind:string;targetId:string}>()).results||[];
 const deleteResult=await database.prepare(`DELETE FROM records WHERE owner=? AND kind<>'forget-tombstone' AND EXISTS (
   SELECT 1 FROM json_each(?) target WHERE json_extract(target.value,'$.targetKind')=records.kind AND json_extract(target.value,'$.targetId')=records.id)`).bind(owner,JSON.stringify(fencedTargets)).run();
 const memoryIds=fencedTargets.filter(target=>target.targetKind==='memory').map(target=>target.targetId);
 const wikiIds=fencedTargets.filter(target=>target.targetKind==='wiki-page').map(target=>target.targetId);
 const chats=conversationStore(database);
 const memoryMessages=await chats.forgetMemories(owner,memoryIds,operationId),wikiMessages=await chats.forgetWiki(owner,wikiIds,operationId);
 const erased=[...new Set([...memoryMessages.messageIds,...wikiMessages.messageIds])];
 // Workflow runs that recalled an erased message are derived from the forgotten record too:
 // purge the run (plan/step output) and the answer it committed, not merely block its reuse.
 if(erased.length)await purgeWorkflowRunsUsingMessages(owner,erased,operationId);
 const durable=await get(owner,'forget-tombstone',joined.id);
 const storedIds=(key:string):string[]=>Array.isArray(durable?.[key])?durable[key].filter((id:unknown):id is string=>typeof id==='string'):[];
 const messageIds=[...new Set([...erased,...storedIds('messageIds')])].sort();
 const conversationIds=[...new Set([...memoryMessages.conversationIds,...wikiMessages.conversationIds,...storedIds('conversationIds')])].sort();
 const records=fencedTargets.map(target=>({kind:target.targetKind,id:target.targetId})).sort((a,b)=>a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
 // Existing chat cleanup advanced the epoch. Keep this gate until later workflow copies are gone too.
 await database.prepare(`DELETE FROM records WHERE owner=? AND kind='${pendingWorkspaceForgetKind}' AND id=?`).bind(owner,pendingWorkspaceForgetPrefix+joined.id).run();
 return {ok:true,deletedRecords:deleteResult.meta.changes,memoryMessages,wikiMessages,forgotten:{records,messageIds,conversationIds}};
}

/** Resume one interrupted signed erase per claim. A failed attempt leaves its fence and gate intact. */
export async function resumeWorkspaceForget(owner:string){
 const database=db(),now=Date.now(),cutoff=now-60_000;
 const pending=await database.prepare(`UPDATE records SET updated_at=?
   WHERE owner=? AND kind='${pendingWorkspaceForgetKind}' AND id=(
     SELECT id FROM records WHERE owner=? AND kind='${pendingWorkspaceForgetKind}' AND updated_at<? ORDER BY updated_at,id LIMIT 1
   ) RETURNING data`).bind(now,owner,owner,cutoff).first<{data:string}>();
 if(!pending){await repairProvenLegacyWorkflowErase(database,owner);return;}
 const {targetKind,targetId,revision,generation}=JSON.parse(pending.data) as Data;
 if(typeof targetId!=='string')return;
 if(targetKind==='conversation')await conversationStore(db()).remove(owner,targetId);
 if(targetKind==='memory'||targetKind==='wiki-page')await forgetPrivateRecord(owner,targetKind,targetId);
 if(targetKind==='source'&&Number.isSafeInteger(revision)&&(generation===null||typeof generation==='string')){
  const {resumeSourceRevocation}=await import('./sources');
  await resumeSourceRevocation(owner,targetId,revision,generation);
 }
}

async function purgeWorkflowRunsUsingMessages(owner:string,messageIds:string[],operationId:string){
 const database=db(),ids=JSON.stringify(messageIds);
 const uses=`owner=? AND kind='workflow-run' AND EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(data,'$.lineage.contextMessageRefs'),'[]')) ref WHERE json_extract(ref.value,'$.id') IN (SELECT value FROM json_each(?)))`;
 const runIds=((await database.prepare(`SELECT id FROM records WHERE ${uses}`).bind(owner,ids).all<{id:string}>()).results||[]).map(row=>row.id);
 if(!runIds.length)return;
 const runs=JSON.stringify(runIds);
 const answers=`owner=? AND kind='message' AND json_extract(data,'$.workflowRunId') IN (SELECT value FROM json_each(?))`;
 await database.batch([
  database.prepare(`WITH erased(id,conversationId) AS MATERIALIZED (
    SELECT id,data ->> '$.conversationId' FROM records WHERE ${answers}
   ) UPDATE records AS fence SET data=json_set(fence.data,
    '$.messageIds',json((SELECT json_group_array(value) FROM (
      SELECT value FROM json_each(COALESCE(json_extract(fence.data,'$.messageIds'),'[]'))
      UNION SELECT id FROM erased ORDER BY value
    ))),
    '$.conversationIds',json((SELECT json_group_array(value) FROM (
      SELECT value FROM json_each(COALESCE(json_extract(fence.data,'$.conversationIds'),'[]'))
      UNION SELECT conversationId FROM erased WHERE conversationId IS NOT NULL ORDER BY value
    ))))
   WHERE fence.owner=? AND fence.kind='forget-tombstone' AND json_extract(fence.data,'$.operationId')=?`).bind(owner,runs,owner,operationId),
  database.prepare(`UPDATE records SET data=json_set(data,'$.title','Conversation','$.preview',''),updated_at=?
   WHERE owner=? AND kind='conversation' AND id IN (SELECT data ->> '$.conversationId' FROM records WHERE ${answers})`).bind(Date.now(),owner,owner,runs),
  database.prepare(`DELETE FROM records WHERE ${answers}`).bind(owner,runs),
  database.prepare("DELETE FROM records WHERE owner=? AND kind='workflow-run' AND id IN (SELECT value FROM json_each(?))").bind(owner,runs),
  database.prepare("DELETE FROM records WHERE owner=? AND kind='workflow-child' AND json_extract(data,'$.parentRunId') IN (SELECT value FROM json_each(?))").bind(owner,runs),
  messageCountRecount(database,owner),
 ]);
}
