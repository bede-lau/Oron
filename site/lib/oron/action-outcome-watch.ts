import { ownerActions } from './actions';
import { actionStatusReply } from './action-replies';
import { actionHash } from './actions-store';
import type { ActionProviderReceipt, ActionRecord } from './action-types';
import { isQuietTime, type QuietHours } from './schedule-time';
import { db } from './store';
import { currentPrivacyRevisionSql } from './turn-guard';

// Keep the original storage identity so in-flight checks survive a release.
const KIND = 'calendar-outcome-watch';
const INTERVAL = 15 * 60_000;
const WORKFLOW_RETRY = 60_000;
const LEASE = 45_000;
const REVIEW_POST_LEASE = 90_000;
const LIFETIME = 7 * 86_400_000;
const DELIVERY_GRACE = 86_400_000;
const REVIEW_RECOVERY_TEXT = 'Couldn’t confirm the next review. Send /review to open it';
const receiptProvider = {
  calendar: 'calendar', 'calendar-update': 'calendar', 'calendar-cancel': 'calendar', email: 'gmail', task: 'tasks',
  notion: 'notion', contact: 'contacts', 'gmail-label': 'gmail',
} satisfies Record<ActionRecord['payload']['kind'], ActionProviderReceipt['provider']>;
type Pair = { chatId: string; userId: string };
export type OutcomeReviewButton = { messageId: number; callbackData: string; expiresAt: number };
export type OutcomeReviewResult = { status: 'done' | 'uncertain' } | { status: 'retry'; delayMs?: number };
type PendingReview = { actionId: string } & (
  { stage: 'queued' | 'posting' } | { stage: 'button'; button: OutcomeReviewButton }
);
type Watch = {
  actionId: string; conversationId: string; payloadHash: string; telegram: Pair;
  nextCheckAt: number; expiresAt: number; privacyRevision: number;
  noticePending?: boolean; observedUncertain?: boolean;
  workflowRunId?: string; leaseUntil?: number; inviteCommitmentId?: string;
  review?: PendingReview;
};
type Row = { id: string; data: string };
export type OutcomeReviewDelivery = {
  post: (id: string, pair: Pair, saveButton: (button: OutcomeReviewButton) => Promise<boolean>) => Promise<OutcomeReviewResult>;
  attach: (id: string, pair: Pair, button: OutcomeReviewButton) => Promise<OutcomeReviewResult>;
};
type Delivery = { text: (text: string, pair: Pair) => Promise<void>; review: OutcomeReviewDelivery };

const watchId = (actionId: string) => 'calendar-outcome:' + actionId;
const pairMatches = (owner: string, pair: string) => `EXISTS (
  SELECT 1 FROM keys k WHERE k.key='settings:'||${owner}
    AND json_extract(k.value,'$.telegramChatId')=json_extract(${pair},'$.chatId')
    AND json_extract(k.value,'$.telegramUserId')=json_extract(${pair},'$.userId')
)`;
const invitationIsCurrent = `(json_extract(w.data,'$.inviteCommitmentId') IS NULL OR EXISTS (
  SELECT 1 FROM records t JOIN records run ON run.owner=t.owner AND run.kind='agent-run'
    AND run.id=json_extract(t.data,'$.originTurnId') AND json_extract(run.data,'$.status')='succeeded'
    JOIN records message ON message.owner=t.owner AND message.kind='message' AND message.id=json_extract(run.data,'$.userMessageId')
  WHERE t.owner=w.owner AND t.kind='calendar-commitment' AND t.id=json_extract(w.data,'$.inviteCommitmentId')
    AND json_extract(t.data,'$.privacyRevision')=${currentPrivacyRevisionSql('t.owner')}
    AND json_extract(t.data,'$.status') IN ('draft','verified')
    AND COALESCE(json_extract(t.data,'$.verifiedNotice'),'')<>'stopped'
    AND json_extract(t.data,'$.actionId')=json_extract(w.data,'$.actionId')
    AND json_extract(t.data,'$.actionHash')=json_extract(w.data,'$.payloadHash')
    AND json_extract(t.data,'$.conversationId')=json_extract(w.data,'$.conversationId')
    AND json_extract(t.data,'$.telegram.chatId')=json_extract(w.data,'$.telegram.chatId')
    AND json_extract(t.data,'$.telegram.userId')=json_extract(w.data,'$.telegram.userId')
))`;
const isCurrent = `json_extract(w.data,'$.privacyRevision')=${currentPrivacyRevisionSql('w.owner')}
  AND ${pairMatches('w.owner', "json_extract(w.data,'$.telegram')")}
  AND EXISTS (SELECT 1 FROM records c WHERE c.owner=w.owner AND c.kind='conversation'
    AND c.id=json_extract(w.data,'$.conversationId')) AND ${invitationIsCurrent}`;

export function canCheckActionOutcome(action: ActionRecord) {
  // A Gmail label doesn't have an execution marker. Only its returned provider ID is proof.
  return action.payload.kind !== 'gmail-label' || (action.receipt?.provider === 'gmail' && !!action.receipt.externalId);
}

export async function armActionOutcomeWatch(owner: string, action: ActionRecord, telegram: Pair, workflowRunId?: string) {
  if (!action.conversationId) return false;
  const now = Date.now();
  const expiresAt = now + LIFETIME;
  const payloadHash = await actionHash(action.payload);
  const inviteCommitmentId = action.inviteCommitment?.id;
  const database = db();
  const insert = database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT w.id,a.owner,?,json_set(w.data,'$.privacyRevision',${currentPrivacyRevisionSql('a.owner')}),?,?
    FROM records a JOIN (SELECT ? AS id, ? AS data, ? AS owner) w ON w.owner=a.owner
    WHERE a.kind='action' AND a.id=? AND json_extract(a.data,'$.revision')=?
      AND json_extract(a.data,'$.status') IN ('draft','approved')
      AND EXISTS (SELECT 1 FROM records c WHERE c.owner=a.owner AND c.kind='conversation'
        AND c.id=json_extract(a.data,'$.conversationId'))
      AND ${pairMatches('a.owner', "json_extract(w.data,'$.telegram')")} AND ${invitationIsCurrent}
    ON CONFLICT(id) DO NOTHING`).bind(KIND, now, now, watchId(action.id), JSON.stringify({
    actionId: action.id, conversationId: action.conversationId, payloadHash, telegram, workflowRunId, inviteCommitmentId,
    nextCheckAt: now + INTERVAL, expiresAt, noticePending: true,
  }), owner, action.id, action.revision);
  if (!inviteCommitmentId) return !!(await insert.run()).meta.changes;
  // Move receipt ownership and arm the watch in one transaction. A failed arm
  // leaves pre-existing invitation tracking eligible for its legacy recovery.
  const handoff = database.prepare(`UPDATE records AS t SET data=json_set(data,'$.sharedOutcomeUntil',(
      SELECT json_extract(w.data,'$.expiresAt')+? FROM records w WHERE w.id=? AND w.owner=t.owner AND w.kind=?
    )),updated_at=? WHERE t.owner=? AND t.kind='calendar-commitment' AND t.id=?
    AND EXISTS (SELECT 1 FROM records w WHERE w.owner=t.owner AND w.id=? AND w.kind=?
      AND json_extract(w.data,'$.inviteCommitmentId')=t.id AND json_extract(w.data,'$.payloadHash')=? AND ${isCurrent})`)
    .bind(DELIVERY_GRACE, watchId(action.id), KIND, now, owner, inviteCommitmentId, watchId(action.id), KIND, payloadHash);
  const [, tracked] = await database.batch([insert, handoff]);
  return !!tracked.meta.changes;
}

export async function stopActionOutcomeWatch(owner: string, actionId: string) {
  await db().prepare('DELETE FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, KIND, watchId(actionId)).run();
}

async function consume(owner: string, row: Row) {
  const result = await db().prepare(`DELETE FROM records AS w WHERE owner=? AND kind=? AND id=? AND data=? AND ${isCurrent}`)
    .bind(owner, KIND, row.id, row.data).run();
  return !!result.meta.changes;
}

async function replace(owner: string, row: Row, watch: Watch, now: number): Promise<Row | null> {
  const data = JSON.stringify(watch);
  const changed = await db().prepare(`UPDATE records AS w SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=?
    AND data=? AND ${isCurrent}`).bind(data, now, owner, KIND, row.id, row.data).run();
  return changed.meta.changes ? { id: row.id, data } : null;
}

async function nextReview(owner: string, runId: string, conversationId: string, actionId: string) {
  const { advanceWorkflowRun } = await import('./workflow-chat');
  const run = await advanceWorkflowRun(owner, runId);
  if (run?.conversationId !== conversationId || !run.actionIds.includes(actionId)) return {};
  const steps = run.plan.steps.map(step => run.steps[step.id]);
  const after = steps.findIndex(step => step?.actionId === actionId);
  if (after < 0) return {};
  if (run.status === 'running' || run.status === 'planned'
    || (['paused_unknown', 'awaiting_approval'].includes(run.status) && steps[after]?.status !== 'succeeded')) {
    // The regular workflow worker can hold the lease while this watch learns the result.
    // Retry until that worker has observed this action's receipt.
    return { retry: true };
  }
  if (run.status !== 'awaiting_approval') return {};
  return { next: steps.slice(after + 1).find(step => step?.status === 'awaiting_approval')?.actionId };
}

async function finishReview(owner: string, row: Row, watch: Watch, id: string, now: number, delivery: Delivery) {
  let current = row;
  let pending = watch.review;
  if (pending && pending.actionId !== id) { await consume(owner, row); return; }
  let result: OutcomeReviewResult = { status: 'uncertain' };
  if (!pending || pending.stage === 'queued') {
    // A crash after the POST can leave its result unknown. Mark it before any text is sent.
    pending = { actionId: id, stage: 'posting' };
    const postLease = Date.now() + REVIEW_POST_LEASE;
    const posting = await replace(owner, current, { ...watch, review: pending, leaseUntil: postLease, nextCheckAt: postLease }, now);
    if (!posting) return;
    current = posting;
    result = await delivery.review.post(id, watch.telegram, async button => {
      const saved: PendingReview = { actionId: id, stage: 'button', button };
      const savedAt = Date.now(), attachLease = savedAt + LEASE;
      const updated = await replace(owner, current, { ...watch, review: saved, leaseUntil: attachLease, nextCheckAt: attachLease }, savedAt);
      if (!updated) return false;
      current = updated;
      pending = saved;
      return true;
    });
  }
  // The text is now known to exist. Edits address just that message and reuse its exact callback.
  if (pending?.stage === 'button') {
    result = pending.button.expiresAt > Date.now() ? await delivery.review.attach(id, watch.telegram, pending.button) : { status: 'uncertain' };
  }
  if (result.status === 'retry') {
    const retryAt = Math.min(watch.expiresAt, Date.now() + Math.max(WORKFLOW_RETRY, result.delayMs ?? 0));
    await replace(owner, current, {
      ...watch, review: pending?.stage === 'button' ? pending : { actionId: id, stage: 'queued' },
      nextCheckAt: retryAt, leaseUntil: 0,
    }, now);
  } else if (await consume(owner, current) && result.status === 'uncertain') {
    await delivery.text(REVIEW_RECOVERY_TEXT, watch.telegram);
  }
}

async function checkWatch(owner: string, row: Row, now: number, quiet: boolean, delivery: Delivery, replyAlreadySent = false) {
  const watch = JSON.parse(row.data) as Watch;
  if ((watch.leaseUntil ?? 0) > now) return;
  const expired = watch.expiresAt <= now;
  const actions = ownerActions();
  let action = await actions.get(owner, watch.actionId);
  if (action.conversationId !== watch.conversationId || await actionHash(action.payload) !== watch.payloadHash
    || ['draft','approved','cancelled','failed'].includes(action.status)) {
    await consume(owner, row);
    return;
  }
  const uncertain = action.status === 'unknown' || action.status === 'executing';
  const endedUnverified = uncertain && (expired || !canCheckActionOutcome(action));
  const canReconcile = !endedUnverified && !replyAlreadySent && (action.status === 'unknown'
    || action.status === 'executing' && now - (action.executionStartedAt ?? action.updatedAt) >= INTERVAL);
  const claimed = {
    ...watch, nextCheckAt: now + INTERVAL, leaseUntil: now + LEASE,
    noticePending: !replyAlreadySent && (watch.noticePending ?? (watch.observedUncertain || canReconcile)),
  };
  let current = await replace(owner, row, claimed, now);
  if (!current) return;
  if (endedUnverified) {
    if (!quiet && await consume(owner, current)) {
      await delivery.text('I still couldn’t verify that action. Check its status in Oron.', watch.telegram);
    }
    return;
  }
  if (canReconcile) action = await actions.reconcile(owner, action.id);
  if (action.status !== 'succeeded' || !action.receipt?.verified || action.receipt.provider !== receiptProvider[action.payload.kind]) return;
  if (watch.inviteCommitmentId) {
    const { recordTrackedInvitationOutcome } = await import('./calendar-commitment');
    if (!await recordTrackedInvitationOutcome(owner, action, watch.inviteCommitmentId, now)) return;
  }
  if (quiet && (claimed.noticePending || watch.workflowRunId)) return;
  if (claimed.noticePending) {
    // Consume the notice before calling Telegram. Uncertain delivery does not cause a duplicate.
    claimed.noticePending = false;
    current = await replace(owner, current, claimed, now);
    if (!current) return;
    const summary = (action.inviteCommitment || action.whatsAppMeeting) && action.payload.kind === 'calendar'
      ? `Booked “${action.payload.title}”` : actionStatusReply(action).summary;
    await delivery.text(summary, watch.telegram).catch(() => undefined);
  }
  if (!watch.workflowRunId || expired) {
    if (await consume(owner, current) && expired && watch.review) {
      await delivery.text(REVIEW_RECOVERY_TEXT, watch.telegram);
    }
    return;
  }
  const followOn = await nextReview(owner, watch.workflowRunId, watch.conversationId, action.id);
  if (followOn.retry) {
    await replace(owner, current, { ...claimed, nextCheckAt: now + WORKFLOW_RETRY, leaseUntil: 0 }, now);
    return;
  }
  if (followOn.next) await finishReview(owner, current, claimed, followOn.next, now, delivery);
  else await consume(owner, current);
}

export async function continueActionOutcomeWatch(owner: string, actionId: string, delivery: Delivery) {
  const row = await db().prepare(`SELECT id,data FROM records w WHERE owner=? AND kind=? AND id=? AND ${isCurrent}`)
    .bind(owner, KIND, watchId(actionId)).first<Row>();
  if (row && (JSON.parse(row.data) as Watch).workflowRunId) await checkWatch(owner, row, Date.now(), false, delivery, true);
}

export async function checkActionOutcomeWatches(owner: string, now: number, zone: string, hours: QuietHours, delivery: Delivery) {
  const rows = await db().prepare(`SELECT id,data FROM records w WHERE owner=? AND kind=? AND
    json_extract(data,'$.nextCheckAt')<=? AND json_extract(data,'$.expiresAt')>? AND ${isCurrent}
    ORDER BY json_extract(data,'$.nextCheckAt') LIMIT 4`).bind(owner, KIND, now, now - DELIVERY_GRACE).all<Row>();
  const quiet = isQuietTime(now, zone, hours);
  for (const row of rows.results ?? []) {
    try { await checkWatch(owner, row, now, quiet, delivery); }
    catch { /* The action remains available for read-only reconciliation. Other watches can still run. */ }
  }
  await db().prepare(`DELETE FROM records WHERE owner=? AND kind=? AND id IN (
    SELECT id FROM records w WHERE owner=? AND kind=? AND json_extract(data,'$.expiresAt')<=?
    AND (json_extract(data,'$.expiresAt')<=? OR NOT (${isCurrent})) LIMIT 16
  )`).bind(owner, KIND, owner, KIND, now, now - DELIVERY_GRACE).run();
}
