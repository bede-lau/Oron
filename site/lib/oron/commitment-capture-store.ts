import type { CommitmentProposal } from './commitment-conversation';
import type { CommitmentReplyPair } from './commitment-outcome-store';
import { localDateTime } from './schedule-time';

export type CommitmentCapture = {
  draft: CommitmentProposal;
  reviewMessageId: string;
  telegram?: CommitmentReplyPair;
};

function capturedData(conversationId: string, capture: CommitmentCapture) {
  const { draft, reviewMessageId } = capture;
  return {
    title: draft.title,
    detail: [draft.person && `Person: ${draft.person}`, draft.deadline && `Deadline: ${draft.deadline} (${draft.timeZone})`].filter(Boolean).join('\n'),
    dueAt: draft.reminder?.at ?? null,
    kind: 'followup',
    status: 'active',
    createdBy: 'owner',
    commitment: { person: draft.person, deadline: draft.deadline, timeZone: draft.timeZone, conversationId, reviewMessageId,
      ...(draft.selectedContact ? { contactUrl: draft.selectedContact.url } : {}),
      ...(draft.gmailSource ? { gmailSource: draft.gmailSource } : {}),
      ...(draft.documentSource ? { documentSource: draft.documentSource } : {}) },
  };
}

/** Bind the exact latest review and refuse to overwrite a changed or already-confirmed record. */
export function commitmentCaptureGuard(owner: string, conversationId: string, capture: CommitmentCapture | undefined, now: number) {
  if (!capture) return { sql: '', bindings: [] };
  const { draft, reviewMessageId } = capture;
  if ((draft.reminder && draft.reminder.at <= now) || (draft.deadline && draft.deadline < localDateTime(now, draft.timeZone).date)) {
    return { sql: ' AND 0', bindings: [] };
  }
  const contact = draft.selectedContact;
  const contactGuard = contact ? ` AND EXISTS (SELECT 1 FROM keys WHERE key=?
    AND json_extract(value,'$.googleConnectionId')=? AND COALESCE(json_extract(value,'$.googleAccessToken'),'')<>''
    AND EXISTS (SELECT 1 FROM json_each(keys.value,'$.googleScopes') WHERE json_each.value IN (?,?)))` : '';
  const contactBindings = contact ? ['settings:' + owner, contact.connectionId, 'https://www.googleapis.com/auth/contacts.readonly', 'https://www.googleapis.com/auth/contacts'] : [];
  const prior = JSON.stringify(capturedData(conversationId, capture));
  return {
    sql: ` AND EXISTS (
      SELECT 1 FROM records review WHERE review.owner=? AND review.kind='message' AND review.id=?
        AND json_extract(review.data,'$.conversationId')=? AND json_extract(review.data,'$.role')='assistant'
        AND json_extract(review.data,'$.commitmentProposal')=json(?)
        AND json_extract(review.data,'$.commitmentProposal.expiresAt')>?
        AND NOT EXISTS (SELECT 1 FROM records later WHERE later.owner=review.owner AND later.kind='message'
          AND json_extract(later.data,'$.conversationId')=? AND json_extract(later.data,'$.role')='assistant'
          AND (later.created_at,later.id)>(review.created_at,review.id)
          AND (json_type(later.data,'$.commitmentProposal')='object' OR json_extract(later.data,'$.commitmentClosed')=1
            OR json_type(later.data,'$.commitmentId')='text'))
    )
    AND NOT EXISTS (SELECT 1 FROM records existing WHERE existing.id=? AND NOT (
      existing.owner=? AND existing.kind='followup' AND CASE WHEN json_valid(existing.data) THEN json(existing.data)=json(?) ELSE 0 END
    ))${contactGuard}`,
    bindings: [owner, reviewMessageId, conversationId, JSON.stringify(draft), now, conversationId,
      draft.id, owner, prior, ...contactBindings],
  };
}

/** Insert or repair a split legacy save only when this transaction wrote the confirmation. */
export function commitCapturedFollowup(database: D1Database, owner: string, conversationId: string, capture: CommitmentCapture, assistantId: string, now: number) {
  const base = capturedData(conversationId, capture);
  const saved = {
    ...base,
    commitment: { ...base.commitment, confirmationMessageId: assistantId, ...(capture.telegram ? { reminderPair: capture.telegram } : {}) },
  };
  return database.prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,'followup',?,?,? WHERE EXISTS (SELECT 1 FROM records receipt WHERE receipt.id=? AND receipt.owner=?
      AND receipt.kind='message' AND json_extract(receipt.data,'$.role')='assistant'
      AND json_extract(receipt.data,'$.conversationId')=? AND json_extract(receipt.data,'$.commitmentId')=?)
    ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=MAX(records.updated_at+1,excluded.updated_at)
      WHERE records.owner=excluded.owner AND records.kind='followup'
        AND json(records.data)=json(?)`)
    .bind(capture.draft.id, owner, JSON.stringify(saved), now, now, assistantId, owner, conversationId, capture.draft.id, JSON.stringify(base));
}

/** Legacy chat reminders also require their stored assistant confirmation. */
export function chatCommitmentConfirmed(row: string) {
  const data = `${row}.data`;
  const receiptId = `json_extract(${data},'$.commitment.confirmationMessageId')`;
  const matchingReceipt = `receipt.owner=${row}.owner AND receipt.kind='message'
    AND json_extract(receipt.data,'$.role')='assistant'
    AND json_extract(receipt.data,'$.conversationId')=json_extract(${data},'$.commitment.conversationId')
    AND json_extract(receipt.data,'$.commitmentId')=${row}.id`;
  return `CASE
    WHEN json_extract(${data},'$.commitment.reviewMessageId') IS NULL THEN 1
    WHEN ${receiptId} IS NOT NULL THEN EXISTS (SELECT 1 FROM records receipt WHERE receipt.id=${receiptId} AND ${matchingReceipt})
    ELSE EXISTS (SELECT 1 FROM records receipt WHERE ${matchingReceipt})
  END`;
}
