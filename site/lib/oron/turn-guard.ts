/**
 * Fencing primitives for durable conversation turns. A turn is an owner-scoped
 * `agent-run` record; only the holder of its current fence may write side
 * effects or commit the final message pair. This module has no runtime deps so
 * storage layers can import it without cycles.
 */
export const TURN_KIND = 'agent-run';
export const PRIVACY_REVISION_KIND = 'privacy-revision';
export const privacyRevisionId = (owner: string) => `privacy-revision:${encodeURIComponent(owner)}`;
/** A claimed turn: record ID, its trusted conversation, and the fence it holds. */
export type TurnFence = { id: string; conversationId: string; fence: number };

/** Current durable owner privacy revision (bumped by every chat deletion/forget), as SQL. */
export const currentPrivacyRevisionSql = (ownerExpr: string) => `COALESCE((SELECT json_extract(privacy_revision.data,'$.revision') FROM records privacy_revision WHERE privacy_revision.owner=${ownerExpr} AND privacy_revision.kind='privacy-revision' LIMIT 1),0)`;

export function turnRecordId(owner: string, key: string) {
  return `agent-run:${encodeURIComponent(owner)}:${key}`;
}

/**
 * SQL clause (prefixed with AND) that holds only while `turn` owns its fence,
 * is still bound to its trusted conversation, holds an unexpired lease, and that conversation exists.
 * Every turn snapshots the privacy revision at admission and loses authority once
 * any chat deletion/forget bumps it, even in another session. Only old records
 * without a snapshot (absent/JSON null) are exempt, for compatibility.
 * Callers embed it in the same statement as the write, never check-then-write.
 */
export function turnFenceGuard(owner: string, turn?: TurnFence | null): { sql: string; bindings: Array<string | number> } {
  if (!turn) return { sql: '', bindings: [] };
  return {
    sql: ` AND EXISTS (SELECT 1 FROM records turn_fence JOIN records turn_conversation
      ON turn_conversation.owner=turn_fence.owner AND turn_conversation.kind='conversation' AND turn_conversation.id=json_extract(turn_fence.data,'$.conversationId')
      WHERE turn_fence.owner=? AND turn_fence.kind='${TURN_KIND}' AND turn_fence.id=? AND json_extract(turn_fence.data,'$.conversationId')=?
      AND json_extract(turn_fence.data,'$.status')='pending' AND json_extract(turn_fence.data,'$.fence')=?
      AND COALESCE(json_extract(turn_fence.data,'$.leaseUntil'),0)>?
      AND (json_extract(turn_fence.data,'$.privacyRevision') IS NULL OR json_extract(turn_fence.data,'$.privacyRevision')=${currentPrivacyRevisionSql('turn_fence.owner')}))`,
    // An expired lease authorizes nothing, even before any other request reconciles it.
    bindings: [owner, turn.id, turn.conversationId, turn.fence, Date.now()],
  };
}

/** A saved conversation message an answer was derived from (recalled anchor, adjacent turn or history). */
export type ContextMessageRef = { id: string; conversationId: string };

/**
 * SQL clause (prefixed with AND) requiring every contributing message to still
 * exist in its original, still-existing conversation. Embedded in the same
 * statement as a dependent write, so deleting a recalled chat mid-generation
 * prevents its content being copied into a new answer or draft.
 */
export function contextMessagesGuard(owner: string, refs?: readonly ContextMessageRef[] | null): { sql: string; bindings: string[] } {
  if (!refs?.length) return { sql: '', bindings: [] };
  return {
    sql: ` AND NOT EXISTS (SELECT 1 FROM json_each(?) context_ref WHERE NOT EXISTS (SELECT 1 FROM records context_message
      JOIN records context_conversation ON context_conversation.owner=context_message.owner AND context_conversation.kind='conversation' AND context_conversation.id=json_extract(context_message.data,'$.conversationId')
      WHERE context_message.owner=? AND context_message.kind='message' AND context_message.id=json_extract(context_ref.value,'$.id')
      AND json_extract(context_message.data,'$.conversationId')=json_extract(context_ref.value,'$.conversationId')))`,
    bindings: [JSON.stringify(refs.map(ref => ({ id: ref.id, conversationId: ref.conversationId }))), owner],
  };
}

export const TURN_FENCE_LOST_MESSAGE = 'This request was superseded before it could be saved. Check the conversation before sending again.';
