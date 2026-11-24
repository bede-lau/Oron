import type {Data,RecordItem} from './store';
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
function draftRevisionGuards(owner:string,data:Data,now:number){
 return {
  sql:`AND NOT EXISTS (SELECT 1 FROM json_each(?) ref LEFT JOIN records s ON s.owner=? AND s.kind='source' AND s.id=json_extract(ref.value,'$.id')
    WHERE s.id IS NULL OR json_extract(s.data,'$.status') NOT IN ('ready','stale') OR COALESCE(json_extract(s.data,'$.accessStatus'),'') IN ('revoked','denied','disconnected','forgotten')
    OR (json_extract(s.data,'$.expiresAt') IS NOT NULL AND json_extract(s.data,'$.expiresAt')<=?)
    OR COALESCE(json_extract(s.data,'$.revision'),json_extract(s.data,'$.syncedAt'),s.updated_at)<>json_extract(ref.value,'$.revision'))
    AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=json_extract(ref.value,'$.id') AND m.updated_at=json_extract(ref.value,'$.updatedAt')))`,
  bindings:[JSON.stringify(data.sourceRevisions||[]),owner,now,JSON.stringify(data.memoryRevisions||[]),owner],
 };
}
/** Deliberately internal pilot. It proves exact approval and receipt persistence, not Luma automation. */
export function formsStore(database:D1Database){
 async function get(owner:string,kind:string,id:string){const row=await database.prepare('SELECT * FROM records WHERE owner=? AND kind=? AND id=?').bind(owner,kind,id).first<Row>();return row?{...JSON.parse(row.data),id:row.id}:null;}
 async function draftRow(owner:string,id:string,expectedUpdatedAt:unknown){
  if(expectedUpdatedAt!==undefined&&(typeof expectedUpdatedAt!=='number'||!Number.isSafeInteger(expectedUpdatedAt)||expectedUpdatedAt<0))throw new FormError(400,'A valid draft version is required.');
  const row=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='draft' AND id=?").bind(owner,id).first<Row>();
  if(!row)throw new FormError(404,'Draft not found.');
  if(expectedUpdatedAt!==undefined&&expectedUpdatedAt!==row.updated_at)throw new FormError(409,'This draft changed. Load the latest saved answers before continuing.');
  return row;
 }
 async function replaceDraft(owner:string,row:Row,old:Data,data:Data):Promise<RecordItem>{
  const updatedAt=Math.max(Date.now(),row.updated_at+1);
  const guards=contextGuards(owner,old,updatedAt);
  const revisions=draftRevisionGuards(owner,old,updatedAt);
  const updated=await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='draft' AND id=? AND updated_at=? AND data=? ${revisions.sql} ${guards.sql}`).bind(JSON.stringify(data),updatedAt,owner,row.id,row.updated_at,row.data,...revisions.bindings,...guards.bindings).run();
  if(!updated.meta.changes)throw new FormError(409,'The draft or its profile evidence changed or was forgotten. Reload it before continuing.');
  return {...data,id:row.id,createdAt:row.created_at,updatedAt};
 }
 async function inspect(_owner:string,url:string,origin:string){
  const canonical=new URL('/api/forms/pilot',origin).href;
  const normalized=normalizeDraft({title:'Inspection',url,fields:[]}).url;
  const supported=normalized===canonical;
  const targetHash=supported?await hashDraft({title:'Oron internal non-paid receipt pilot v1',url:canonical,fields:PILOT_FIELDS.map(label=>({label,value:''}))}):null;
  return {supported,url:normalized,targetHash,fields:supported?PILOT_FIELDS:[],capability:supported?'internal-receipt-pilot':'manual-handoff',manualFallback:supported?null:'External forms, including Luma, require the owner to submit on the destination page. No browser executor is configured.'};
 }
 async function saveProgress(owner:string,draftId:string,fields:unknown,expectedUpdatedAt:unknown,origin:string){
  if(typeof expectedUpdatedAt!=='number')throw new FormError(400,'A valid draft version is required.');
  const row=await draftRow(owner,draftId,expectedUpdatedAt);
  const old:Data=JSON.parse(row.data);
  if(old.status!=='draft'||old.approval)throw new FormError(409,'Only drafts still in review can save progress.');
  const draft=normalizeDraft({title:old.title,url:old.url,fields});
  if(draft.url===new URL('/api/forms/pilot',origin).href)throw new FormError(409,'Review and approve the internal test form.');
  const sameLabels=draft.fields.length===old.fields.length&&draft.fields.every((field,index)=>field.label===old.fields[index].label);
  if(!sameLabels)throw new FormError(400,'Keep the saved field names and order when updating answers.');
  return replaceDraft(owner,row,old,{...old,fields:draft.fields});
 }
 async function approve(owner:string,draftId:string,fields:unknown,origin:string,expectedUpdatedAt?:unknown){
  const row=await draftRow(owner,draftId,expectedUpdatedAt);
  const old:Data=JSON.parse(row.data);
  if(old.status==='received'||old.status==='unknown')throw new FormError(409,'The test approval has been used. Check its receipt.');
  const draft=normalizeDraft({title:old.title,url:old.url,fields});
  const target=await inspect(owner,draft.url,origin);
  if(target.supported&&JSON.stringify(draft.fields.map(f=>f.label))!==JSON.stringify(PILOT_FIELDS))throw new FormError(400,'Use exactly the inspected Name, Email and Message field set.');
  const contentHash=await hashDraft(draft);
  const approval=createApproval(contentHash,crypto.randomUUID());
  const data={...old,...draft,status:target.supported?'approved':'ready_to_use',contentHash,reviewedAt:Date.now(),approval:target.supported?{...approval,targetHash:target.targetHash,state:'pending'}:null,capability:target.capability,manualFallback:target.manualFallback};
  return replaceDraft(owner,row,old,data);
 }
 async function reconcile(owner:string,draftId:string){
  const draft=await get(owner,'draft',draftId);if(!draft)throw new FormError(404,'Draft not found.');
  const receipt=draft.approval?await get(owner,'form-receipt','receipt:'+draft.approval.id):null;
  if(receipt)return {status:'received',receipt};
  return {status:draft.approval?.state==='consumed'?'unknown':draft.status,receipt:null,reason:draft.approval?.state==='consumed'?'No verified receipt. Do not resubmit; the one-use authorization remains consumed.':null};
 }
 async function execute(owner:string,draftId:string,origin:string,expectedUpdatedAt?:unknown){
  assertOperation('form.receipt.pilot',{kind:'write',approval:'owner_review',executor:'forms.pilot'});
  const row=await draftRow(owner,draftId,expectedUpdatedAt);
  const old:Data=JSON.parse(row.data);
  const target=await inspect(owner,old.url,origin);
  if(!target.supported)throw new FormError(409,target.manualFallback!);
  if(!old.approval||old.approval.targetHash!==target.targetHash)throw new FormError(409,'The target changed or has no valid approval. Review again.');
  const draft=normalizeDraft({title:old.title,url:old.url,fields:old.fields});
  if(JSON.stringify(draft.fields.map(f=>f.label))!==JSON.stringify(PILOT_FIELDS))throw new FormError(409,'The inspected field set changed.');
  const approval=old.approval as DraftApproval;
  const revisions=draftRevisionGuards(owner,old,Date.now());
  const contextGuard=contextGuards(owner,old,Date.now());
  const consumed=await verifyDraftApproval(draft,approval,async(id,hash,expiresAt)=>{
   const result=await database.prepare(`UPDATE records SET data=json_set(data,'$.approval.state','consumed','$.status','unknown'),updated_at=?
    WHERE owner=? AND kind='draft' AND id=? AND json_extract(data,'$.approval.id')=? AND json_extract(data,'$.approval.hash')=?
    AND json_extract(data,'$.approval.expiresAt')=? AND json_extract(data,'$.approval.state')='pending'
    AND json_extract(data,'$.approval.expiresAt')>? AND updated_at=? AND data=? ${revisions.sql} ${contextGuard.sql}`).bind(Math.max(Date.now(),row.updated_at+1),owner,draftId,id,hash,expiresAt,Date.now(),row.updated_at,row.data,...revisions.bindings,...contextGuard.bindings).run();
   return !!result.meta.changes;
  });
  if(!consumed)throw new FormError(409,'Approval is expired, changed, already used, or was invalidated. Review again.');
  // Authorization is consumed before execution. A failure remains unknown and never silently retries.
  const now=Date.now(),receiptId='receipt:'+approval.id;
  const receipt={draftId,approvalId:approval.id,contentHash:old.contentHash,targetHash:target.targetHash,url:draft.url,fields:draft.fields,status:'received',scope:'internal-test-fixture',receivedAt:now,sourceIds:old.sourceIds||[],sourceRevisions:old.sourceRevisions||[],memoryIds:old.memoryIds||[],memoryRevisions:old.memoryRevisions||[]};
  try{
   const stored=await database.batch([
    database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'form-receipt',?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='draft' AND id=? AND json_extract(data,'$.approval.id')=? AND json_extract(data,'$.approval.state')='consumed') ${revisions.sql} ${contextGuard.sql}`).bind(receiptId,owner,JSON.stringify(receipt),now,now,owner,draftId,approval.id,...revisions.bindings,...contextGuard.bindings),
    database.prepare(`UPDATE records SET data=json_set(data,'$.status','received','$.receiptId',?),updated_at=MAX(updated_at + 1,?) WHERE owner=? AND kind='draft' AND id=? AND json_extract(data,'$.approval.id')=? AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='form-receipt' AND id=?) ${contextGuard.sql}`).bind(receiptId,now,owner,draftId,approval.id,owner,receiptId,...contextGuard.bindings)
   ]);
   if(!stored[0].meta.changes)return reconcile(owner,draftId);
  }catch{return reconcile(owner,draftId);}
  return {status:'received',receipt:{...receipt,id:receiptId}};
 }
 async function saveDraft(owner:string,input:Data):Promise<RecordItem>{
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
  return {...data,id,createdAt:now,updatedAt:now};
 }
 return {inspect,approve,execute,reconcile,saveDraft,saveProgress};
}
