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
const LIFETIME = 7 * 86_400_000;
const DELIVERY_GRACE = 86_400_000;
const receiptProvider = {
  calendar: 'calendar', 'calendar-update': 'calendar', email: 'gmail', task: 'tasks',
  notion: 'notion', contact: 'contacts', 'gmail-label': 'gmail',
} satisfies Record<ActionRecord['payload']['kind'], ActionProviderReceipt['provider']>;
type Pair = { chatId: string; userId: string };
type Watch = {
  actionId: string; conversationId: string; payloadHash: string; telegram: Pair;
  nextCheckAt: number; expiresAt: number; privacyRevision: number;
  noticePending?: boolean; observedUncertain?: boolean;
  workflowRunId?: string; leaseUntil?: number;
};
type Row = { id: string; data: string };
type Delivery = { text: (text: string, pair: Pair) => Promise<void>; review: (id: string, pair: Pair) => Promise<void> };

const watchId = (actionId: string) => 'calendar-outcome:' + actionId;
const pairMatches = (owner: string, pair: string) => `EXISTS (
  SELECT 1 FROM keys k WHERE k.key='settings:'||${owner}
    AND json_extract(k.value,'$.telegramChatId')=json_extract(${pair},'$.chatId')
    AND json_extract(k.value,'$.telegramUserId')=json_extract(${pair},'$.userId')
)`;
const isCurrent = `json_extract(w.data,'$.privacyRevision')=${currentPrivacyRevisionSql('w.owner')}
  AND ${pairMatches('w.owner', "json_extract(w.data,'$.telegram')")}
  AND EXISTS (SELECT 1 FROM records c WHERE c.owner=w.owner AND c.kind='conversation'
    AND c.id=json_extract(w.data,'$.conversationId'))`;

export function canCheckActionOutcome(action: ActionRecord) {
  // A Gmail label doesn't have an execution marker. Only its returned provider ID is proof.
  return action.payload.kind !== 'gmail-label' || (action.receipt?.provider === 'gmail' && !!action.receipt.externalId);
}

export async function armActionOutcomeWatch(owner: string, action: ActionRecord, telegram: Pair, workflowRunId?: string) {
  if (action.inviteCommitment || !action.conversationId) return false;
  const now = Date.now();
  const payloadHash = await actionHash(action.payload);
  const result = await db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,a.owner,?,json_set(?,'$.privacyRevision',${currentPrivacyRevisionSql('a.owner')}),?,?
    FROM records a WHERE a.owner=? AND a.kind='action' AND a.id=? AND json_extract(a.data,'$.revision')=?
      AND json_extract(a.data,'$.status') IN ('draft','approved')
      AND EXISTS (SELECT 1 FROM records c WHERE c.owner=a.owner AND c.kind='conversation'
        AND c.id=json_extract(a.data,'$.conversationId'))
      AND ${pairMatches('a.owner', '?')}
    ON CONFLICT(id) DO NOTHING`).bind(watchId(action.id), KIND, JSON.stringify({
    actionId: action.id, conversationId: action.conversationId, payloadHash, telegram, workflowRunId,
    nextCheckAt: now + INTERVAL, expiresAt: now + LIFETIME, noticePending: true,
  }), now, now, owner, action.id, action.revision, JSON.stringify(telegram), JSON.stringify(telegram)).run();
  return !!result.meta.changes;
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
  if (quiet && (claimed.noticePending || watch.workflowRunId)) return;
  if (claimed.noticePending) {
    // Consume the notice before calling Telegram. Uncertain delivery does not cause a duplicate.
    claimed.noticePending = false;
    current = await replace(owner, current, claimed, now);
    if (!current) return;
    const summary = action.whatsAppMeeting && action.payload.kind === 'calendar'
      ? `Booked “${action.payload.title}”` : actionStatusReply(action).summary;
    await delivery.text(summary, watch.telegram).catch(() => undefined);
  }
  if (!watch.workflowRunId || expired) { await consume(owner, current); return; }
  const followOn = await nextReview(owner, watch.workflowRunId, watch.conversationId, action.id);
  if (followOn.retry) {
    await replace(owner, current, { ...claimed, nextCheckAt: now + WORKFLOW_RETRY, leaseUntil: 0 }, now);
    return;
  }
  if (await consume(owner, current) && followOn.next) await delivery.review(followOn.next, watch.telegram);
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
