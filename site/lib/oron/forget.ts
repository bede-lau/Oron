import {conversationStore} from './conversations';
import {db,get,type Data} from './store';
import {HttpError} from './auth';

type Row={id:string;kind:string;data:string};
function recordReferences(data:Data){
 return [...(Array.isArray(data.memoryIds)?data.memoryIds:[]),...(Array.isArray(data.wikiIds)?data.wikiIds:[]),...(Array.isArray(data.outcomeIds)?data.outcomeIds:[]),data.memoryId,data.approvedMemoryId,data.pageId,data.proposalId,data.skillId,data.draftId,data.taskCaptureId,data.outcomeId,data.messageId,data.conversationId].filter((ref):ref is string=>typeof ref==='string');
}

/** Remove a private record, all declared copies and any chat rows carrying its context. */
export async function forgetPrivateRecord(owner:string,kind:'memory'|'wiki-page',id:string){
 const database=db();
 const rootFence=await database.prepare(`SELECT id,data FROM records WHERE owner=? AND kind='forget-tombstone'
   AND json_extract(data,'$.targetKind')=? AND json_extract(data,'$.targetId')=? ORDER BY created_at LIMIT 1`).bind(owner,kind,id).first<{id:string;data:string}>();
 const root=await get(owner,kind,id);
 if(!root&&!rootFence)throw new HttpError(404,'That private note was not found.');
 if(kind==='memory'&&typeof root?.learned?.factKey==='string'){const {suppressAutoMemory}=await import('./auto-memory');const quotes=Array.isArray(root.learned.evidence)?root.learned.evidence.map((e:Data)=>e?.quote).filter((q:unknown):q is string=>typeof q==='string'):[];await suppressAutoMemory(owner,root.learned.factKey,{title:typeof root.title==='string'?root.title:undefined,content:typeof root.content==='string'?root.content:undefined,quotes});}

 // Reuse an interrupted operation when possible. A fence intentionally stores
 // only identifiers and operation metadata, so retry never needs deleted text.
 let operationId:string;
 if(rootFence){
  const existing=JSON.parse(rootFence.data) as Data;
  operationId=typeof existing.operationId==='string'?existing.operationId:crypto.randomUUID();
  if(typeof existing.operationId!=='string')await database.prepare("UPDATE records SET data=json_set(data,'$.operationId',?) WHERE owner=? AND kind='forget-tombstone' AND id=?").bind(operationId,owner,rootFence.id).run();
 }else{
  operationId=crypto.randomUUID();const now=Date.now();
  // Conditional insertion lets a concurrent retry join the root operation.
  await database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,'forget-tombstone',?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE owner=? AND kind=? AND id=?)
    AND NOT EXISTS (SELECT 1 FROM records f WHERE f.owner=? AND f.kind='forget-tombstone'
      AND json_extract(f.data,'$.targetKind')=? AND json_extract(f.data,'$.targetId')=?)`)
   .bind(crypto.randomUUID(),owner,JSON.stringify({operationId,targetKind:kind,targetId:id}),now,now,owner,kind,id,owner,kind,id).run();
  const joined=await database.prepare(`SELECT data FROM records WHERE owner=? AND kind='forget-tombstone'
    AND json_extract(data,'$.targetKind')=? AND json_extract(data,'$.targetId')=? ORDER BY created_at LIMIT 1`).bind(owner,kind,id).first<{data:string}>();
  if(!joined)throw new HttpError(404,'That private note was not found.');
  operationId=(JSON.parse(joined.data) as Data).operationId;
 }

 const existingFences=(await database.prepare(`SELECT data FROM records WHERE owner=? AND kind='forget-tombstone'
   AND json_extract(data,'$.operationId')=?`).bind(owner,operationId).all<{data:string}>()).results||[];
 const targets=new Map<string,string>([[id,kind]]);
 for(const fence of existingFences){const data=JSON.parse(fence.data) as Data;if(typeof data.targetId==='string'&&typeof data.targetKind==='string')targets.set(data.targetId,data.targetKind);}

 // Compute the complete descendant set before removing any edge. On retry the
 // saved fences seed this closure, including records whose parents were deleted.
 const rows=(await database.prepare('SELECT id,kind,data FROM records WHERE owner=?').bind(owner).all<Row>()).results||[];
 let changed=true;
 while(changed){changed=false;for(const row of rows){
  if(targets.has(row.id)||['message','conversation','source','forget-tombstone'].includes(row.kind))continue;
  const data=JSON.parse(row.data) as Data;
  if(recordReferences(data).some(ref=>targets.has(ref))){targets.set(row.id,row.kind);changed=true;}
 }}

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
 const messageIds=[...new Set([...memoryMessages.messageIds,...wikiMessages.messageIds])].sort(),conversationIds=[...new Set([...memoryMessages.conversationIds,...wikiMessages.conversationIds])].sort();
 const records=fencedTargets.map(target=>({kind:target.targetKind,id:target.targetId})).sort((a,b)=>a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
 return {ok:true,deletedRecords:deleteResult.meta.changes,memoryMessages,wikiMessages,forgotten:{records,messageIds,conversationIds}};
}
