import type {Data} from './store';
import {assertOperation} from './integration-operations';
import {normalizeDraft,hashDraft,createApproval,verifyDraftApproval,type DraftApproval} from './policy.ts';
import {forgottenContextGuard} from './private-context-guard.ts';
import {sourceContextGuard} from './source-context-guard.ts';
type Row={id:string;data:string;created_at:number;updated_at:number};
export class FormError extends Error {status:number;constructor(status:number,message:string){super(message);this.status=status;}}
const PILOT_FIELDS=['Name','Email','Message'];
function contextReferences(data:Data){
 const refs:{kind:string;id:string}[]=[];
 const add=(kind:string,values:unknown)=>{if(Array.isArray(values))for(const value of values){const id=typeof value==='string'?value:value&&typeof value==='object'?(value as Data).id:null;if(typeof id==='string'&&id)refs.push({kind,id});}};
 add('source',data.sourceIds);add('source',data.sourceRevisions);add('memory',data.memoryIds);add('memory',data.memoryRevisions);add('wiki-page',data.wikiIds);add('wiki-page',data.wikiRevisions);add('task-capture',[data.taskCaptureId]);add('task-outcome',data.outcomeIds);
 return refs;
}
function contextGuards(owner:string,data:Data,now:number){
 const refs=contextReferences(data);
 const forgotten=forgottenContextGuard(owner,refs),source=sourceContextGuard(owner,refs,now);
 return {sql:`${forgotten.sql} ${source.sql}`,bindings:[...forgotten.bindings,...source.bindings]};
}
/** Deliberately internal pilot. It proves exact approval and receipt persistence, not Luma automation. */
export function formsStore(database:D1Database){
 async function get(owner:string,kind:string,id:string){const row=await database.prepare('SELECT * FROM records WHERE owner=? AND kind=? AND id=?').bind(owner,kind,id).first<Row>();return row?{...JSON.parse(row.data),id:row.id}:null;}
 async function inspect(_owner:string,url:string,origin:string){
  const canonical=new URL('/api/forms/pilot',origin).href;
  const normalized=normalizeDraft({title:'Inspection',url,fields:[]}).url;
  const supported=normalized===canonical;
  const targetHash=await hashDraft({title:'Oron internal non-paid receipt pilot v1',url:canonical,fields:PILOT_FIELDS.map(label=>({label,value:''}))});
  return {supported,url:normalized,targetHash:supported?targetHash:null,fields:supported?PILOT_FIELDS:[],capability:supported?'internal-receipt-pilot':'manual-handoff',manualFallback:supported?null:'External forms, including Luma, require the owner to submit on the destination page. No browser executor is configured.'};
 }
 async function approve(owner:string,draftId:string,fields:unknown,origin:string){
  const old=await get(owner,'draft',draftId);if(!old)throw new FormError(404,'Draft not found.');
  const draft=normalizeDraft({title:old.title,url:old.url,fields});
  const target=await inspect(owner,draft.url,origin);
  if(target.supported&&JSON.stringify(draft.fields.map(f=>f.label))!==JSON.stringify(PILOT_FIELDS))throw new FormError(400,'Use exactly the inspected Name, Email and Message field set.');
  const contentHash=await hashDraft(draft);
  const approval=createApproval(contentHash,crypto.randomUUID());
  const data={...old,...draft,status:target.supported?'approved':'ready_to_use',contentHash,reviewedAt:Date.now(),approval:target.supported?{...approval,targetHash:target.targetHash,state:'pending'}:null,capability:target.capability,manualFallback:target.manualFallback};delete data.id;
  const now=Date.now(),guards=contextGuards(owner,old,now);
  const updated=await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='draft' AND id=? AND data=? ${guards.sql}`).bind(JSON.stringify(data),now,owner,draftId,JSON.stringify(Object.fromEntries(Object.entries(old).filter(([key])=>key!=='id'))),...guards.bindings).run();
  if(!updated.meta.changes)throw new FormError(409,'Profile facts changed or were forgotten. Review a fresh draft.');
  return {...data,id:draftId};
 }
 async function reconcile(owner:string,draftId:string){
  const draft=await get(owner,'draft',draftId);if(!draft)throw new FormError(404,'Draft not found.');
  const receipt=draft.approval?await get(owner,'form-receipt','receipt:'+draft.approval.id):null;
  if(receipt)return {status:'received',receipt};
  return {status:draft.approval?.state==='consumed'?'unknown':draft.status,receipt:null,reason:draft.approval?.state==='consumed'?'No verified receipt. Do not resubmit; the one-use authorization remains consumed.':null};
 }
 async function execute(owner:string,draftId:string,origin:string){
  assertOperation('form.receipt.pilot',{kind:'write',approval:'owner_review',executor:'forms.pilot'});
  const old=await get(owner,'draft',draftId);if(!old)throw new FormError(404,'Draft not found.');
  const target=await inspect(owner,old.url,origin);
  if(!target.supported)throw new FormError(409,target.manualFallback!);
  if(!old.approval||old.approval.targetHash!==target.targetHash)throw new FormError(409,'The target changed or has no valid approval. Review again.');
  const draft=normalizeDraft({title:old.title,url:old.url,fields:old.fields});
  if(JSON.stringify(draft.fields.map(f=>f.label))!==JSON.stringify(PILOT_FIELDS))throw new FormError(409,'The inspected field set changed.');
  const approval=old.approval as DraftApproval;
  const revisionGuard=`AND NOT EXISTS (SELECT 1 FROM json_each(?) ref LEFT JOIN records s ON s.owner=? AND s.kind='source' AND s.id=json_extract(ref.value,'$.id')
    WHERE s.id IS NULL OR json_extract(s.data,'$.status') NOT IN ('ready','stale') OR COALESCE(json_extract(s.data,'$.accessStatus'),'') IN ('revoked','denied','disconnected','forgotten')
    OR (json_extract(s.data,'$.expiresAt') IS NOT NULL AND json_extract(s.data,'$.expiresAt')<=?)
    OR COALESCE(json_extract(s.data,'$.revision'),json_extract(s.data,'$.syncedAt'),s.updated_at)<>json_extract(ref.value,'$.revision'))
    AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=json_extract(ref.value,'$.id') AND m.updated_at=json_extract(ref.value,'$.updatedAt')))`;
  const guardBindings=[JSON.stringify(old.sourceRevisions||[]),owner,Date.now(),JSON.stringify(old.memoryRevisions||[]),owner];
  const contextGuard=contextGuards(owner,old,Date.now());
  const consumed=await verifyDraftApproval(draft,approval,async(id,hash,expiresAt)=>{
   const result=await database.prepare(`UPDATE records SET data=json_set(data,'$.approval.state','consumed','$.status','unknown'),updated_at=?
    WHERE owner=? AND kind='draft' AND id=? AND json_extract(data,'$.approval.id')=? AND json_extract(data,'$.approval.hash')=?
    AND json_extract(data,'$.approval.expiresAt')=? AND json_extract(data,'$.approval.state')='pending'
    AND json_extract(data,'$.approval.expiresAt')>? AND data=? ${revisionGuard} ${contextGuard.sql}`).bind(Date.now(),owner,draftId,id,hash,expiresAt,Date.now(),JSON.stringify(Object.fromEntries(Object.entries(old).filter(([key])=>key!=='id'))),...guardBindings,...contextGuard.bindings).run();
   return !!result.meta.changes;
  });
  if(!consumed)throw new FormError(409,'Approval is expired, changed, already used, or was invalidated. Review again.');
  // Authorization is consumed before execution. A failure remains unknown and never silently retries.
  const now=Date.now(),receiptId='receipt:'+approval.id;
  const receipt={draftId,approvalId:approval.id,contentHash:old.contentHash,targetHash:target.targetHash,url:draft.url,fields:draft.fields,status:'received',scope:'internal-test-fixture',receivedAt:now,sourceIds:old.sourceIds||[],sourceRevisions:old.sourceRevisions||[],memoryIds:old.memoryIds||[],memoryRevisions:old.memoryRevisions||[]};
  try{
   const stored=await database.batch([
    database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'form-receipt',?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='draft' AND id=? AND json_extract(data,'$.approval.id')=? AND json_extract(data,'$.approval.state')='consumed') ${revisionGuard} ${contextGuard.sql}`).bind(receiptId,owner,JSON.stringify(receipt),now,now,owner,draftId,approval.id,...guardBindings,...contextGuard.bindings),
    database.prepare(`UPDATE records SET data=json_set(data,'$.status','received','$.receiptId',?),updated_at=? WHERE owner=? AND kind='draft' AND id=? AND json_extract(data,'$.approval.id')=? AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='form-receipt' AND id=?) ${contextGuard.sql}`).bind(receiptId,now,owner,draftId,approval.id,owner,receiptId,...contextGuard.bindings)
   ]);
   if(!stored[0].meta.changes)return reconcile(owner,draftId);
  }catch{return reconcile(owner,draftId);}
  return {status:'received',receipt:{...receipt,id:receiptId}};
 }
 async function saveDraft(owner:string,input:Data){
  const normalized=normalizeDraft({title:input.title,url:input.url,fields:input.fields});const data:Data={...input,...normalized,status:'draft'};delete data.id;
  const memoryRevisions=JSON.stringify(data.memoryRevisions||[]),sourceRevisions=JSON.stringify(data.sourceRevisions||[]),now=Date.now(),id=crypto.randomUUID();
  const guards=contextGuards(owner,data,now);
  const result=await database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,'draft',?,?,? WHERE NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS
      (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=json_extract(ref.value,'$.id') AND m.updated_at=json_extract(ref.value,'$.updatedAt')))
    AND NOT EXISTS (SELECT 1 FROM json_each(?) ref LEFT JOIN records s ON s.owner=? AND s.kind='source' AND s.id=json_extract(ref.value,'$.id')
      WHERE s.id IS NULL OR json_extract(s.data,'$.status') NOT IN ('ready','stale') OR COALESCE(json_extract(s.data,'$.accessStatus'),'') IN ('revoked','denied','disconnected','forgotten')
      OR COALESCE(json_extract(s.data,'$.revision'),json_extract(s.data,'$.syncedAt'),s.updated_at)<>json_extract(ref.value,'$.revision')) ${guards.sql}`)
   .bind(id,owner,JSON.stringify(data),now,now,memoryRevisions,owner,sourceRevisions,owner,...guards.bindings).run();
  if(!result.meta.changes)throw new FormError(409,'Profile facts changed or were forgotten while drafting. Prepare a fresh draft.');
  return {...data,id};
 }
 return {inspect,approve,execute,reconcile,saveDraft};
}
