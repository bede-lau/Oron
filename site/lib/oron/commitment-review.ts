import { actionHash } from './actions-store';
import { pendingCommitmentAction } from './commitment-outcome';
import { commitmentSnapshotGuard, type CommitmentReplyPair } from './commitment-outcome-store';
import { forgottenContextGuard } from './private-context-guard';
import { sourceContextGuard } from './source-context-guard';
import { db, get, type RecordItem } from './store';
import { contextMessagesGuard, currentPrivacyRevisionSql, type ContextMessageRef } from './turn-guard';

type Guard = {sql:string; bindings:(string|number)[]};
export type CommitmentReviewRef = {
  commitmentId:string;
  confirmationId:string;
  instructionId:string;
  actionId:string;
  payloadHash:string;
  expiresAt:number;
};

export function readCommitmentReviewRef(value:unknown):CommitmentReviewRef|null {
  if (!value || typeof value!=='object') return null;
  const r=value as Partial<CommitmentReviewRef>;
  if (![r.commitmentId,r.confirmationId,r.instructionId,r.actionId].every(id=>typeof id==='string'&&id.length>0&&id.length<=200)
    || typeof r.payloadHash!=='string'||!/^[a-f0-9]{64}$/.test(r.payloadHash)
    || !Number.isSafeInteger(r.expiresAt)||r.expiresAt!<=Date.now()) return null;
  return r as CommitmentReviewRef;
}

const sameRef = (left:CommitmentReviewRef,right:CommitmentReviewRef) =>
  left.commitmentId===right.commitmentId&&left.confirmationId===right.confirmationId
  &&left.instructionId===right.instructionId&&left.actionId===right.actionId
  &&left.payloadHash===right.payloadHash&&left.expiresAt===right.expiresAt;

const together = (guards:(Guard|undefined)[]):Guard => ({
  sql:guards.map(guard=>guard?.sql??'').join(''),
  bindings:guards.flatMap(guard=>guard?.bindings??[]),
});

export async function resolveCommitmentReview(owner:string,item:RecordItem,confirmationId:string,expiresAt:number,scope?:{
  ref:CommitmentReviewRef;
  pair:CommitmentReplyPair;
  presentingMessage:ContextMessageRef;
}) {
  const pending = await pendingCommitmentAction(owner,item,confirmationId);
  if (!pending || expiresAt<=Date.now()) return null;
  const {action, instructionId}=pending;
  const ref:CommitmentReviewRef = { commitmentId:item.id, confirmationId, instructionId, actionId:action.id, payloadHash:await actionHash(action.payload), expiresAt };
  if (scope && !sameRef(ref,scope.ref)) return null;

  const parent=String(item.commitment.conversationId);
  const refs=[...pending.provenance.contextMessageRefs,{id:confirmationId,conversationId:parent},
    ...(scope?[scope.presentingMessage]:[])];
  const evidence=refs.map(({id})=>({kind:'message',id}));
  const run='run' in pending?pending.run:undefined;
  const workflowGuard=run?{
    sql:` AND EXISTS (SELECT 1 FROM records w WHERE w.owner=? AND w.kind='workflow-run' AND w.id=? AND w.updated_at=?
      AND json_extract(w.data,'$.conversationId')=? AND json_extract(w.data,'$.status')='awaiting_approval'
      AND json_extract(w.data,'$.privacyRevision')=${currentPrivacyRevisionSql('w.owner')})`,
    bindings:[owner,run.id,run.updatedAt,run.conversationId],
  }:undefined;
  const pairGuard=scope?{
    sql:" AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.telegramChatId')=? AND json_extract(value,'$.telegramUserId')=?)",
    bindings:['settings:'+owner,scope.pair.chatId,scope.pair.userId],
  }:undefined;
  // The commitment and lineage stay valid through approval and the execution CAS.
  // The action row itself changes on inspection and approval; its exact payload,
  // destination and new revision are already enforced by the action store.
  const snapshot=commitmentSnapshotGuard(owner,parent,{id:item.id,updatedAt:item.updatedAt,status:String(item.status)});
  const authority=together([
    snapshot,contextMessagesGuard(owner,refs),forgottenContextGuard(owner,evidence),
    sourceContextGuard(owner,evidence,Date.now()),workflowGuard,pairGuard,
  ]);
  const directGuard='directGuard' in pending?pending.directGuard:undefined;
  // A direct proof already checks the stored action and both underlying chat scopes.
  // The presenting turn also checks its context refs at append, so the proof does
  // not need to repeat all of that ancestry inside the same D1 expression.
  const guard=directGuard?together([snapshot,directGuard]):authority;
  const holds=(proof:Guard)=>db().prepare('SELECT 1 WHERE 1=1'+proof.sql).bind(...proof.bindings).first();
  if (!await holds(guard)||scope&&directGuard&&!await holds(authority)) return null;
  return {ref,action,guard,authority:{...authority,expiresAt},provenance:{...pending.provenance,contextMessageRefs:refs}};
}

export async function currentCommitmentReview(owner:string, raw:unknown, pair:CommitmentReplyPair, presentingMessage:ContextMessageRef) {
  const ref=readCommitmentReviewRef(raw);
  if (!ref) return null;
  const [item,confirmation,presentation]=await Promise.all([
    get(owner,'followup',ref.commitmentId),get(owner,'message',ref.confirmationId),get(owner,'message',presentingMessage.id),
  ]);
  const savedRef=readCommitmentReviewRef(presentation?.commitmentReviewRef);
  if (!item || !confirmation || confirmation.role!=='assistant' || confirmation.commitmentId!==item.id
    || confirmation.conversationId!==item.commitment?.conversationId
    || (item.commitment.confirmationMessageId && item.commitment.confirmationMessageId!==confirmation.id)
    || presentation?.role!=='assistant' || presentation.conversationId!==presentingMessage.conversationId
    || !savedRef || !sameRef(savedRef,ref)) return null;
  return resolveCommitmentReview(owner,item,confirmation.id,ref.expiresAt,{ref,pair,presentingMessage});
}
