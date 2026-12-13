import type { ObservationProof } from './commitment-action-observers';
import type { DirectActionTarget } from './commitment-action-contract';
import { db, type RecordItem } from './store';

export type CommitmentSnapshot = { id: string; updatedAt: number; status: string; originConversationId?: string };
type CompletionContext = {
  commitmentTitle: string;
  privacyRevision: number;
  evidenceMessageIds: string[];
};
export type CompletionPlan = CompletionContext & {
  target?: undefined;
  runId: string;
  planHash: string;
  planScope?: { conversationId: string; messageIds: string[] };
  selectionMessage?: { id: string; conversationId: string };
};
export type CommitmentReplyPair = { chatId: string; userId: string };
type CompletionObservation = {
  checkAfter: number;
  telegram?: CommitmentReplyPair;
  proof?: ObservationProof;
  noticeClaimedAt?: number;
};
export type CompletionDirectAction = CompletionContext & {
  target: DirectActionTarget;
  actionId: string;
  payloadHash: string;
  actionScope?: {conversationId:string; commitmentMessageIds:string[]};
  observation?: CompletionObservation;
  recoveryTelegram?: CommitmentReplyPair;
  stopTracking?: true;
  reviewOnly?: true;
};
export type CompletionBinding = CompletionPlan | CompletionDirectAction;
type SavedBindingState = {
  instructionMessageId: string;
  instructionConversationId?: string;
  state: 'review' | 'tracking' | 'verified' | 'unavailable' | 'stopped';
};
export type SavedCompletionPlan = CompletionPlan & SavedBindingState;
export type SavedCompletionDirectAction = CompletionDirectAction & SavedBindingState;
export type SavedCompletionBinding = SavedCompletionPlan | SavedCompletionDirectAction;

/** Match a saved commitment to its committed confirmation. A null scope is reserved for an authenticated owner-wide lookup. */
export async function confirmedCommitments(owner: string, conversationId: string|null, title: string) {
  const result = await db().prepare(`SELECT f.id,f.data,f.updated_at,f.created_at,confirmation.id AS confirmation_id
    FROM records f JOIN records confirmation ON confirmation.id=(
      SELECT candidate.id FROM records candidate
      WHERE candidate.owner=f.owner AND candidate.kind='message'
        AND candidate.data ->> '$.conversationId'=json_extract(f.data,'$.commitment.conversationId')
        AND json_extract(candidate.data,'$.role')='assistant'
        AND CAST(json_extract(candidate.data,'$.commitmentId') AS TEXT)=f.id
        AND CAST(json_extract(candidate.data,'$.commitmentId') AS TEXT) IS NOT NULL
        AND (json_extract(f.data,'$.commitment.confirmationMessageId') IS NULL
          OR candidate.id=json_extract(f.data,'$.commitment.confirmationMessageId'))
      ORDER BY candidate.created_at,candidate.id LIMIT 1)
    WHERE f.owner=? AND f.kind='followup' AND CASE WHEN json_valid(f.data) THEN
      (? IS NULL OR json_extract(f.data,'$.commitment.conversationId')=?) AND json_extract(f.data,'$.title')=? COLLATE NOCASE ELSE 0 END
    AND (? IS NOT NULL OR EXISTS (SELECT 1 FROM records c WHERE c.owner=f.owner AND c.kind='conversation'
      AND c.id=json_extract(f.data,'$.commitment.conversationId')))
    ORDER BY f.created_at DESC,f.id DESC LIMIT 2`).bind(owner, conversationId, conversationId, title, conversationId)
    .all<{ id: string; data: string; created_at: number; updated_at: number; confirmation_id: string }>();
  return (result.results ?? []).map(row => ({
    item: { ...JSON.parse(row.data), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at } as RecordItem,
    confirmationId: row.confirmation_id,
  }));
}

/** Validate the same saved record in the chat transaction, including status reads. */
export function commitmentSnapshotGuard(owner: string, conversationId: string, snapshot?: CommitmentSnapshot) {
  if (!snapshot) return { sql: '', bindings: [] };
  return {
    sql: ` AND EXISTS (SELECT 1 FROM records commitment WHERE commitment.owner=? AND commitment.kind='followup'
      AND commitment.id=? AND commitment.updated_at=? AND json_extract(commitment.data,'$.status')=?
      AND json_extract(commitment.data,'$.commitment.conversationId')=?)`,
    bindings: [owner, snapshot.id, snapshot.updatedAt, snapshot.status, conversationId],
  };
}

/** The acknowledging chat pair and the new finish condition commit together. */
export function attachCompletionPlan(database: D1Database, owner: string, snapshot: CommitmentSnapshot, plan: CompletionBinding, messageId: string, now: number, conversationId: string, verified = false) {
  const binding: SavedCompletionBinding = { ...plan, instructionMessageId: messageId, state: verified ? 'verified' : 'tracking',
    ...((plan.target === undefined ? plan.planScope : plan.actionScope) ? {instructionConversationId:conversationId} : {}) };
  if ('reviewOnly' in binding) {
    if (binding.reviewOnly) binding.state = 'review';
    delete binding.reviewOnly;
  }
  if ('stopTracking' in binding) {
    if (binding.stopTracking) binding.state = 'stopped';
    delete binding.stopTracking;
  }
  const completion = verified ? ",'$.status','completed','$.completedAt',?" : '';
  return database.prepare(`UPDATE records SET data=json_set(data,'$.commitment.completionPlan',json(?)${completion}),
    updated_at=MAX(updated_at+1,?) WHERE owner=? AND kind='followup' AND id=? AND updated_at=?
    AND json_extract(data,'$.status') IN ('active','snoozed')
    AND json_extract(data,'$.commitment.conversationId')=?
    AND EXISTS (SELECT 1 FROM records m WHERE m.owner=records.owner AND m.kind='message' AND m.id=?
      AND json_extract(m.data,'$.conversationId')=? AND json_extract(m.data,'$.role')='assistant')`)
    .bind(JSON.stringify(binding), ...(verified?[now]:[]), now, owner, snapshot.id, snapshot.updatedAt, snapshot.originConversationId??conversationId, messageId, conversationId);
}
