import { ownerActions } from './actions';
import { actionStatusReply } from './action-replies';
import { actionHash } from './actions-store';
import type { ActionProviderReceipt, ActionRecord } from './action-types';
import { isQuietTime, type QuietHours } from './schedule-time';
import { db, settings } from './store';
import { currentPrivacyRevisionSql } from './turn-guard';
import { workflowReceiptIsCurrent, workflowReceiptProof, type WorkflowReceiptScope } from './workflow-outcome-recovery';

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
type CommitmentScope = { id: string; instructionId: string };
type Watch = {
  actionId: string; conversationId: string; payloadHash: string; telegram?: Pair;
  commitment?: CommitmentScope;
  workflowReceipt?: WorkflowReceiptScope;
  webExecutionId?: string;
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
const commitmentIsCurrent = `EXISTS (
  SELECT 1 FROM records f WHERE f.owner=w.owner AND f.kind='followup'
    AND f.id=json_extract(w.data,'$.commitment.id')
    AND CASE WHEN json_valid(f.data) THEN COALESCE(
      json_extract(f.data,'$.commitment.completionPlan.actionScope.conversationId'),
      json_extract(f.data,'$.commitment.conversationId')
    )=json_extract(w.data,'$.conversationId')
    AND json_extract(f.data,'$.commitment.completionPlan.actionId')=json_extract(w.data,'$.actionId')
    AND json_extract(f.data,'$.commitment.completionPlan.payloadHash')=json_extract(w.data,'$.payloadHash')
    AND json_extract(f.data,'$.commitment.completionPlan.instructionMessageId')=json_extract(w.data,'$.commitment.instructionId')
    AND json_extract(f.data,'$.commitment.completionPlan.privacyRevision')=json_extract(w.data,'$.privacyRevision')
    AND ((json_extract(f.data,'$.status') IN ('active','snoozed') AND json_extract(f.data,'$.commitment.completionPlan.state')='tracking')
      OR (json_extract(f.data,'$.status')='completed' AND json_extract(f.data,'$.commitment.completionPlan.state')='verified'))
    ELSE 0 END
)`;
const workflowIsOpenForOutcomes = `(json_extract(w.data,'$.workflowRunId') IS NULL OR EXISTS (
  SELECT 1 FROM records run WHERE run.owner=w.owner AND run.kind='workflow-run'
    AND run.id=json_extract(w.data,'$.workflowRunId')
    AND json_extract(run.data,'$.conversationId')=json_extract(w.data,'$.conversationId')
    AND json_extract(run.data,'$.status') NOT IN ('cancelled','stale')
))`;
const isCurrent = `json_extract(w.data,'$.privacyRevision')=${currentPrivacyRevisionSql('w.owner')}
  AND (CASE WHEN json_type(w.data,'$.commitment')='object' THEN ${commitmentIsCurrent}
    WHEN json_type(w.data,'$.workflowReceipt')='object' THEN ${workflowReceiptIsCurrent('w')}
    ELSE ${pairMatches('w.owner', "json_extract(w.data,'$.telegram')")} AND ${invitationIsCurrent} AND ${workflowIsOpenForOutcomes} END)
  AND EXISTS (SELECT 1 FROM records c WHERE c.owner=w.owner AND c.kind='conversation'
    AND c.id=json_extract(w.data,'$.conversationId'))`;

const verifiedWebReceipt = `json_extract(a.data,'$.status')='succeeded'
  AND json_extract(a.data,'$.executionSurface')='web'
  AND json_extract(a.data,'$.receipt.verified')=1`;
const savedWebNotice = `json_extract(w.data,'$.finishedAt') IS NOT NULL
  AND json_extract(w.data,'$.webExecutionId')=json_extract(a.data,'$.executionId')`;
const effectLinkedBeforeExecution = `json_type(f.data,'$.commitment.completionPlan.recoveryTelegram')='object'
  AND EXISTS (SELECT 1 FROM records instruction WHERE instruction.owner=f.owner
    AND instruction.kind='message' AND instruction.id=json_extract(f.data,'$.commitment.completionPlan.instructionMessageId')
    AND instruction.created_at<=json_extract(a.data,'$.executionStartedAt'))`;
const trackableCommitment = `(json_extract(f.data,'$.status') IN ('active','snoozed')
  AND json_extract(f.data,'$.commitment.completionPlan.state')='tracking')
  OR (json_extract(f.data,'$.status')='completed' AND json_extract(f.data,'$.commitment.completionPlan.state')='verified')`;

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

/** Reserve the exact same action watch key and preserve any live claim. */
async function saveRecoveryWatch(owner: string, now: number, watch: Omit<Watch,'privacyRevision'>,
  guard: { sql: string; bindings: (string | number)[] }) {
  await db().prepare(`INSERT INTO records AS w (id,owner,kind,data,created_at,updated_at)
    SELECT ?,candidate.owner,?,candidate.data,?,? FROM (
      SELECT ? AS owner,json_set(?,'$.privacyRevision',${currentPrivacyRevisionSql('?')}) AS data
    ) candidate WHERE 1=1 ${guard.sql}
    ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at
    WHERE w.owner=excluded.owner AND w.kind=excluded.kind
      AND COALESCE(json_extract(w.data,'$.leaseUntil'),0)<=? AND NOT (${isCurrent})
      AND (json_extract(w.data,'$.finishedAt') IS NULL
        OR json_extract(w.data,'$.webExecutionId') IS NOT json_extract(excluded.data,'$.webExecutionId'))`)
    .bind(watchId(watch.actionId), KIND, now, now, owner, JSON.stringify(watch), owner, ...guard.bindings, now).run();
}

/** Discover exact actions with a durable commitment linkage, including verified web effects. */
async function armCommitmentRecoveries(owner: string, now: number) {
  const database = db();
  const result = await database.prepare(`SELECT f.id,json_extract(f.data,'$.commitment.completionPlan.instructionMessageId') AS instructionId
    FROM records f JOIN records a ON a.owner=f.owner AND a.kind='action'
      AND a.id=CASE WHEN json_valid(f.data) THEN json_extract(f.data,'$.commitment.completionPlan.actionId') END
    WHERE f.owner=? AND f.kind='followup'
      AND CASE WHEN json_valid(f.data) THEN (${trackableCommitment})
        AND json_extract(f.data,'$.commitment.completionPlan.privacyRevision')=${currentPrivacyRevisionSql('f.owner')} ELSE 0 END
      AND CASE WHEN json_valid(a.data) AND json_valid(f.data) THEN json_type(a.data,'$.executionId')='text'
        AND COALESCE(json_extract(a.data,'$.executionStartedAt'),a.created_at)>?
        AND ((json_extract(a.data,'$.status') IN ('executing','unknown')
          AND json_extract(f.data,'$.commitment.completionPlan.state')='tracking'
          AND COALESCE(json_extract(a.data,'$.executionStartedAt'),a.created_at)<=?)
          OR ((${verifiedWebReceipt}) AND (${effectLinkedBeforeExecution}))) ELSE 0 END
      AND NOT EXISTS (SELECT 1 FROM records w WHERE w.owner=f.owner AND w.kind=? AND w.id='calendar-outcome:'||a.id
        AND ((${isCurrent}) OR json_extract(w.data,'$.leaseUntil')>? OR (${savedWebNotice})))
    ORDER BY a.updated_at,a.id,f.id LIMIT 4`).bind(owner, now - LIFETIME, now - INTERVAL, KIND, now).all<CommitmentScope>();
  if (!result.results?.length) return;
  const { linkedActionRecovery } = await import('./commitment-action-outcome');
  for (const scope of result.results) {
    const proof = await linkedActionRecovery(owner, scope, now, true);
    if (!proof) continue;
    const { action } = proof;
    if (!action.conversationId || !canCheckActionOutcome(action)) continue;
    const verified = action.status==='succeeded' && action.executionSurface==='web' && proof.verifiedEffect && !!proof.telegram;
    if (!verified && !['executing','unknown'].includes(action.status)) continue;
    const watch: Omit<Watch, 'privacyRevision'> = {
      actionId: action.id, conversationId: action.conversationId, payloadHash: proof.hash, commitment: scope,
      telegram: proof.telegram, nextCheckAt: now, expiresAt: (action.executionStartedAt ?? action.createdAt) + LIFETIME,
      ...(action.executionSurface==='web'?{webExecutionId:action.executionId}:{}),
      noticePending: !!proof.telegram,
    };
    await saveRecoveryWatch(owner, now, watch, {
      sql: `AND EXISTS (SELECT 1 FROM records f JOIN records a ON a.owner=f.owner AND a.kind='action' AND a.id=?
        WHERE f.id=? AND f.owner=? AND f.kind='followup'
        AND CASE WHEN json_valid(f.data) AND json_valid(a.data) THEN (${trackableCommitment})
          AND json_extract(f.data,'$.commitment.completionPlan.instructionMessageId')=?
          AND json_extract(a.data,'$.revision')=?
          AND (json_extract(a.data,'$.status') IN ('unknown','executing') OR ((${verifiedWebReceipt}) AND (${effectLinkedBeforeExecution})))
          ELSE 0 END)
        ${proof.guard.sql}`,
      bindings: [action.id, scope.id, owner, scope.instructionId, action.revision, ...proof.guard.bindings],
    });
  }
}

/** Web approvals have no Telegram callback. Discover both old uncertain attempts and new verified receipts. */
async function armWorkflowRecoveries(owner: string, now: number) {
  const result = await db().prepare(`SELECT a.id FROM records a JOIN records run ON run.owner=a.owner AND run.kind='workflow-run'
    AND run.id=CASE WHEN json_valid(a.data) THEN json_extract(a.data,'$.workflowRunId') END
    WHERE a.owner=? AND a.kind='action'
      AND CASE WHEN json_valid(a.data) THEN json_type(a.data,'$.executionId')='text'
        AND COALESCE(json_extract(a.data,'$.executionStartedAt'),a.created_at)>?
        AND ((json_extract(a.data,'$.status') IN ('unknown','executing')
          AND COALESCE(json_extract(a.data,'$.executionStartedAt'),a.created_at)<=?)
          OR ((${verifiedWebReceipt}) AND CASE WHEN json_valid(run.data)
            THEN json_type(run.data,'$.telegramOutcomePair')='object' ELSE 0 END)) ELSE 0 END
      AND CASE WHEN json_valid(run.data) THEN json_extract(run.data,'$.status') IN ('running','awaiting_approval','paused_unknown','succeeded')
        AND json_extract(run.data,'$.realWorld')=1
        AND json_extract(run.data,'$.privacyRevision')=${currentPrivacyRevisionSql('run.owner')} ELSE 0 END
      AND NOT EXISTS (SELECT 1 FROM records w WHERE w.owner=a.owner AND w.kind=? AND w.id='calendar-outcome:'||a.id
        AND ((${isCurrent}) OR json_extract(w.data,'$.leaseUntil')>?
          OR (${savedWebNotice})))
    ORDER BY a.updated_at,a.id LIMIT 4`).bind(owner, now-LIFETIME, now-INTERVAL, KIND, now).all<{ id: string }>();
  const actions = ownerActions();
  for (const { id } of result.results ?? []) {
    const action = await actions.get(owner,id).catch(error => {
      if (error?.status === 404) return null;
      throw error;
    });
    if (!action?.conversationId || !canCheckActionOutcome(action)) continue;
    const verified = action.status==='succeeded' && action.executionSurface==='web' && action.receipt?.verified
      && action.receipt.provider===receiptProvider[action.payload.kind];
    if (!verified && !['unknown','executing'].includes(action.status)) continue;
    const proof = await workflowReceiptProof(owner, action);
    if (!proof || verified && !proof.telegram) continue;
    await saveRecoveryWatch(owner, now, {
      actionId:id, conversationId:action.conversationId, payloadHash:proof.hash, workflowRunId:action.workflowRunId,
      workflowReceipt:proof.scope, telegram:proof.telegram, nextCheckAt:now,
      ...(action.executionSurface==='web'?{webExecutionId:proof.scope.executionId}:{}),
      expiresAt:(action.executionStartedAt ?? action.createdAt)+LIFETIME, noticePending:!!proof.telegram,
    }, {
      sql: `AND ${workflowReceiptIsCurrent('candidate')} AND EXISTS (SELECT 1 FROM records a WHERE a.owner=candidate.owner
        AND a.id=? AND a.kind='action' AND CASE WHEN json_valid(a.data) THEN json_extract(a.data,'$.revision')=?
          AND (json_extract(a.data,'$.status') IN ('unknown','executing') OR (${verifiedWebReceipt})) ELSE 0 END)`,
      bindings:[id, action.revision],
    });
  }
}

export async function stopActionOutcomeWatch(owner: string, actionId: string) {
  await db().prepare('DELETE FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, KIND, watchId(actionId)).run();
}

function completedWebNotice(webExecutionId: string, expiresAt: number, finishedAt: number) {
  return JSON.stringify({webExecutionId,expiresAt,finishedAt});
}

/** A manual Telegram check and the scheduler must compete for the same result notice. */
export async function claimDirectWebActionNotice(owner: string, action: ActionRecord, pair: Pair) {
  if (action.executionSurface!=='web' || !action.executionId || action.status!=='succeeded'
    || !action.receipt?.verified || action.receipt.provider!==receiptProvider[action.payload.kind]) return false;
  const now = Date.now(),expiresAt=(action.executionStartedAt??now)+LIFETIME;
  const data=completedWebNotice(action.executionId,expiresAt,now);
  const claim = await db().prepare(`INSERT INTO records AS w (id,owner,kind,data,created_at,updated_at)
    SELECT ?,a.owner,?,?,?,? FROM records a JOIN (SELECT ? AS pair) channel
    WHERE a.owner=? AND a.kind='action' AND a.id=? AND CASE WHEN json_valid(a.data) THEN
      (${verifiedWebReceipt}) AND json_extract(a.data,'$.executionId')=?
      AND json_extract(a.data,'$.revision')=? ELSE 0 END AND ${pairMatches('a.owner','channel.pair')}
    ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at
    WHERE w.owner=excluded.owner AND w.kind=excluded.kind
      AND json_extract(w.data,'$.finishedAt') IS NULL AND json_extract(w.data,'$.noticePending') IS NOT 0`)
    .bind(watchId(action.id),KIND,data,now,now,JSON.stringify(pair),owner,action.id,action.executionId,action.revision).run();
  return !!claim.meta.changes;
}

async function consume(owner: string, row: Row) {
  const {webExecutionId,expiresAt} = JSON.parse(row.data) as Watch;
  if (webExecutionId) {
    const now = Date.now();
    const receipt = completedWebNotice(webExecutionId,expiresAt,now);
    const result = await db().prepare(`UPDATE records AS w SET data=?,updated_at=?
      WHERE owner=? AND kind=? AND id=? AND data=? AND ${isCurrent}`).bind(receipt, now, owner, KIND, row.id, row.data).run();
    return !!result.meta.changes;
  }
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
  const run = await advanceWorkflowRun(owner, runId).catch(() => undefined);
  if (run === undefined) return { retry: true };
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
  const pair = watch.telegram;
  if (!pair) return;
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
    result = await delivery.review.post(id, pair, async button => {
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
    result = pending.button.expiresAt > Date.now() ? await delivery.review.attach(id, pair, pending.button) : { status: 'uncertain' };
  }
  if (result.status === 'retry') {
    const retryAt = Math.min(watch.expiresAt, Date.now() + Math.max(WORKFLOW_RETRY, result.delayMs ?? 0));
    await replace(owner, current, {
      ...watch, review: pending?.stage === 'button' ? pending : { actionId: id, stage: 'queued' },
      nextCheckAt: retryAt, leaseUntil: 0,
    }, now);
  } else if (await consume(owner, current) && result.status === 'uncertain') {
    await delivery.text(REVIEW_RECOVERY_TEXT, pair);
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
  let pair = watch.telegram;
  if ((watch.workflowReceipt || watch.commitment) && pair) {
    const current = await settings(owner);
    if (current.telegramChatId !== pair.chatId || current.telegramUserId !== pair.userId) pair = undefined;
  }
  const uncertain = action.status === 'unknown' || action.status === 'executing';
  const endedUnverified = uncertain && (expired || !canCheckActionOutcome(action));
  const canReconcile = !endedUnverified && !replyAlreadySent && (action.status === 'unknown'
    || action.status === 'executing' && now - (action.executionStartedAt ?? action.updatedAt) >= INTERVAL);
  const claimed = {
    ...watch, nextCheckAt: now + INTERVAL, leaseUntil: now + LEASE,
    // A Telegram callback may have armed the same watch before the web claim won.
    ...(action.executionSurface === 'web' && action.executionId ? { webExecutionId:action.executionId } : {}),
    noticePending: !replyAlreadySent && (watch.noticePending ?? (watch.observedUncertain || canReconcile)),
  };
  let current = await replace(owner, row, claimed, now);
  if (!current) return;
  const scope = watch.commitment;
  const validateCommitment = scope && (await import('./commitment-action-outcome')).linkedActionRecovery;
  if (scope && validateCommitment && (await validateCommitment(owner, scope, now, true))?.action.id !== action.id) return;
  if (watch.workflowReceipt && !await workflowReceiptProof(owner, action, watch.workflowReceipt)) return;
  if (canReconcile && !watch.workflowReceipt && action.workflowRunId && action.workflowRunId === watch.workflowRunId
    && !await workflowReceiptProof(owner, action)) {
    await consume(owner, current);
    return;
  }
  if (endedUnverified) {
    if ((!quiet || !pair) && await consume(owner, current) && pair) {
      await delivery.text('I still couldn’t verify that action. Check its status in Oron.', pair);
    }
    return;
  }
  if (canReconcile) action = await actions.reconcile(owner, action.id);
  if (action.status !== 'succeeded' || !action.receipt?.verified || action.receipt.provider !== receiptProvider[action.payload.kind]) return;
  if (watch.inviteCommitmentId) {
    const { recordTrackedInvitationOutcome } = await import('./calendar-commitment');
    if (!await recordTrackedInvitationOutcome(owner, action, watch.inviteCommitmentId, now)) return;
  }
  if (quiet && pair && (claimed.noticePending || watch.workflowRunId)) {
    // Quiet hours gate delivery. Both Telegram and web approvals can advance to a reviewable draft.
    if (!expired && watch.workflowRunId) await nextReview(owner, watch.workflowRunId, watch.conversationId, action.id);
    return;
  }
  if (pair && claimed.noticePending) {
    // Consume the notice before calling Telegram. Uncertain delivery does not cause a duplicate.
    claimed.noticePending = false;
    current = await replace(owner, current, claimed, now);
    if (!current) return;
    const summary = (action.inviteCommitment || action.whatsAppMeeting) && action.payload.kind === 'calendar'
      ? `Booked “${action.payload.title}”` : actionStatusReply(action).summary;
    const proof = scope && validateCommitment ? await validateCommitment(owner, scope, now) : null;
    if (!scope || proof?.action.id === action.id && proof.verifiedReceipt) {
      await delivery.text(summary, pair).catch(() => undefined);
    }
  }
  if (!watch.workflowRunId || expired) {
    if (await consume(owner, current) && expired && watch.review && pair) {
      await delivery.text(REVIEW_RECOVERY_TEXT, pair);
    }
    return;
  }
  const followOn = await nextReview(owner, watch.workflowRunId, watch.conversationId, action.id);
  if (followOn.retry) {
    await replace(owner, current, { ...claimed, nextCheckAt: now + WORKFLOW_RETRY, leaseUntil: 0 }, now);
    return;
  }
  if (followOn.next && pair) await finishReview(owner, current, claimed, followOn.next, now, delivery);
  else await consume(owner, current);
}

export async function continueActionOutcomeWatch(owner: string, actionId: string, delivery: Delivery) {
  const row = await db().prepare(`SELECT id,data FROM records w WHERE owner=? AND kind=? AND id=? AND ${isCurrent}`)
    .bind(owner, KIND, watchId(actionId)).first<Row>();
  if (row && (JSON.parse(row.data) as Watch).workflowRunId) await checkWatch(owner, row, Date.now(), false, delivery, true);
}

export async function checkActionOutcomeWatches(owner: string, now: number, zone: string, hours: QuietHours, delivery: Delivery) {
  await armWorkflowRecoveries(owner, now);
  await armCommitmentRecoveries(owner, now);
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
