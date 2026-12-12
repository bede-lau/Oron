/**
 * Durable, owner-scoped workflow persistence in the existing D1 `records` table:
 * request reservations, runs with their own lease/fence, immutable template
 * versions, mutable template lifecycles and evaluator-created evaluation records.
 * Every mutation is a conditional write; persistence is treated as a trust boundary.
 */
import { hasWorkflowReceipt, isWorkflowResponse, messageConversation, workflowRequestMarker, workflowRunMarker } from '../../db/workflow-history-sql';
import { db, settings, type Data } from './store';
import { TERMINAL_RUN_STATUSES, WORKFLOW_LIMITS, sha256Hex, type WorkflowLearningIdentity, type WorkflowPlan, type WorkflowRun, type WorkflowTemplateLifecycle, type WorkflowTemplateVersion } from './workflow-contracts';
import { workspacePrivacyRevisionSql } from './workspace-privacy';

type Row = { id: string; data: string; created_at: number; updated_at: number };
const PRIVACY_SQL = (owner = '?') => `COALESCE((SELECT json_extract(pr.data,'$.revision') FROM records pr WHERE pr.owner=${owner} AND pr.kind='privacy-revision' LIMIT 1),0)`;

export class WorkflowLeaseLost extends Error { constructor() { super('The workflow run changed or lost its lease.'); } }
export class WorkflowRequestConflict extends Error { readonly status = 409; }

function parse<T>(row: Row | null): (T & { createdAt: number; updatedAt: number }) | null {
  if (!row) return null;
  try { return { ...JSON.parse(row.data), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at }; } catch { return null; }
}
async function row(owner: string, kind: string, id: string) {
  return db().prepare('SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, kind, id).first<Row>();
}
export async function currentPrivacyRevision(owner: string) {
  const value = await db().prepare(`SELECT ${PRIVACY_SQL()} AS revision`).bind(owner).first<{ revision: number }>();
  return Number(value?.revision) || 0;
}
function strip<T extends Data>(value: T) { const copy: Data = { ...value }; delete copy.id; delete copy.createdAt; delete copy.updatedAt; return copy; }

export type WorkflowRequest = { id: string; conversationId: string; identity: 'turn' | 'client' | 'fingerprint'; runId: string | null; status: 'reserved' | 'planned' | 'resolved'; privacyRevision: number;
  /** Canonical body/scope binding: a reused ID with another body/scope never resumes this request. */
  canonicalHash: string; originalHead: string | null; planning?: { fence: number; leaseUntil: number; attempts: number };
  /** Learning eligibility/generation captured once at initial admission; a replay never upgrades it. */
  learning: WorkflowLearningIdentity; createdAt: number; updatedAt: number };

/** SQL guard (prefixed with AND): learning is enabled now at exactly this generation (an off→on toggle advances it). */
export function learningCurrentGuard(owner: string, identity: WorkflowLearningIdentity) {
  return { sql: ` AND ?=1 AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.memoryLearning.enabled')=1 AND COALESCE(json_extract(value,'$.memoryLearning.generation'),0)=?)`, bindings: [identity.enabled ? 1 : 0, `settings:${owner}`, identity.generation] as (string | number)[] };
}
export async function currentLearningIdentity(owner: string): Promise<WorkflowLearningIdentity> {
  const learning = (await settings(owner)).memoryLearning;
  return { enabled: learning?.enabled === true, generation: Number(learning?.generation) || 0 };
}
export function sameLearningIdentity(a: WorkflowLearningIdentity | undefined, b: WorkflowLearningIdentity) {
  return !!a && a.enabled && b.enabled && a.generation === b.generation;
}

/** This request's own committed assistant answer, if one exists (immutable replay source). */
export async function ownWorkflowResponse(owner: string, conversationId: string, requestId: string) {
  const found = await db().prepare(`SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='message' AND ${messageConversation()}=? AND ${workflowRequestMarker()}=? AND ${isWorkflowResponse()} ORDER BY created_at DESC,id DESC LIMIT 1`).bind(owner, conversationId, requestId).first<Row>();
  return parse<Data>(found);
}

/**
 * Reserve a stable request identity before any planning call. Concurrent or
 * restarted work for the same identity resolves to the same reservation and run.
 * A client-ID retry is bound to the original conversation head: after an unrelated
 * newer turn it is accepted only as an immutable replay of its own committed answer.
 */
export async function reserveWorkflowRequest(owner: string, input: { conversationId: string; identity: WorkflowRequest['identity']; key: string; canonicalHash: string; head: string | null }): Promise<{ request: WorkflowRequest; created: boolean; replay: Data | null }> {
  const id = `wfreq-${await sha256Hex(`${owner}\u0000${input.identity}\u0000${input.key}`)}`;
  const now = Date.now(), revision = await currentPrivacyRevision(owner), learning = await currentLearningIdentity(owner);
  const data = { conversationId: input.conversationId, identity: input.identity, runId: null, status: 'reserved', privacyRevision: revision, canonicalHash: input.canonicalHash, originalHead: input.head, planning: { fence: 0, leaseUntil: 0, attempts: 0 }, learning };
  const inserted = await db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'workflow-request',?,?,?
    WHERE EXISTS (SELECT 1 FROM records c WHERE c.owner=? AND c.kind='conversation' AND c.id=?) ON CONFLICT(id) DO NOTHING`)
    .bind(id, owner, JSON.stringify(data), now, now, owner, input.conversationId).run();
  const request = parse<WorkflowRequest>(await row(owner, 'workflow-request', id));
  if (!request || request.conversationId !== input.conversationId) throw new WorkflowRequestConflict('This request belongs to a different conversation.');
  if (request.canonicalHash !== input.canonicalHash) throw new WorkflowRequestConflict('This request ID was already used for a different message or source scope. Send it as a new request.');
  if (request.privacyRevision !== revision) throw new WorkflowRequestConflict('Your private context changed since this request started. Send it again.');
  // Reservations written before the snapshot existed are treated as learning-ineligible.
  const stored = request.learning as Partial<WorkflowLearningIdentity> | undefined;
  request.learning = { enabled: stored?.enabled === true, generation: Number(stored?.generation) || 0 };
  const created = inserted.meta.changes > 0;
  let replay: Data | null = null;
  if (!created && request.identity === 'client' && request.originalHead !== input.head) {
    replay = await ownWorkflowResponse(owner, input.conversationId, id);
    if (!replay) throw new WorkflowRequestConflict('This conversation changed since this request started. Send it as a new request.');
  }
  return { request, created, replay };
}

/** SQL guard (prefixed with AND): the conversation's latest committed message is still exactly `head`. */
export function conversationHeadGuard(owner: string, conversationId: string, head: string | null) {
  return { sql: ` AND COALESCE((SELECT hm.id FROM records hm WHERE hm.owner=? AND hm.kind='message' AND ${messageConversation('hm.data')}=? ORDER BY hm.created_at DESC,hm.id DESC LIMIT 1),'')=?`, bindings: [owner, conversationId, head ?? ''] as (string | number)[] };
}
export async function conversationHead(owner: string, conversationId: string) {
  const found = await db().prepare(`SELECT id FROM records WHERE owner=? AND kind='message' AND ${messageConversation()}=? ORDER BY created_at DESC,id DESC LIMIT 1`).bind(owner, conversationId).first<{ id: string }>();
  return found?.id ?? null;
}

/**
 * Fenced planning claim persisted before any planning call. Only the live
 * claimant may bind a plan; planning calls are bounded across crashes/retries.
 */
export async function claimPlanning(owner: string, requestId: string, callsWanted: number, now = Date.now()): Promise<{ fence: number; remainingCalls: number } | null> {
  const leaseUntil = now + WORKFLOW_LIMITS.plannerTimeoutMs * WORKFLOW_LIMITS.maxPlanningCalls + 5_000;
  const current = parse<WorkflowRequest>(await row(owner, 'workflow-request', requestId));
  if (!current || current.runId) return null;
  const expected = Number(current.planning?.fence) || 0, before = Number(current.planning?.attempts) || 0;
  // Compare-and-set on the exact observed token: the claimant owns expected+1 and never
  // adopts a newer worker's fence by re-reading after an expiry/reclaim.
  const claimed = await db().prepare(`UPDATE records SET data=json_set(data,'$.planning.fence',?,'$.planning.leaseUntil',?,'$.planning.attempts',?),updated_at=?
    WHERE owner=? AND kind='workflow-request' AND id=? AND json_extract(data,'$.runId') IS NULL AND COALESCE(json_extract(data,'$.planning.fence'),0)=? AND COALESCE(json_extract(data,'$.planning.leaseUntil'),0)<?
      AND COALESCE(json_extract(data,'$.planning.attempts'),0)=? AND ?<? AND json_extract(data,'$.privacyRevision')=${PRIVACY_SQL()}`)
    .bind(expected + 1, leaseUntil, before + callsWanted, now, owner, requestId, expected, now, before, before, WORKFLOW_LIMITS.maxPlanningCalls, owner).run();
  if (!claimed.meta.changes) return null;
  return { fence: expected + 1, remainingCalls: Math.max(0, Math.min(callsWanted, WORKFLOW_LIMITS.maxPlanningCalls - before)) };
}
export async function releasePlanning(owner: string, requestId: string, fence: number) {
  await db().prepare("UPDATE records SET data=json_set(data,'$.planning.leaseUntil',0),updated_at=? WHERE owner=? AND kind='workflow-request' AND id=? AND json_extract(data,'$.planning.fence')=?").bind(Date.now(), owner, requestId, fence).run();
}
export async function getRequest(owner: string, id: string) { return parse<WorkflowRequest>(await row(owner, 'workflow-request', id)); }

export async function getRun(owner: string, id: string): Promise<WorkflowRun | null> {
  const value = parse<WorkflowRun>(await row(owner, 'workflow-run', id));
  return value && value.owner === owner ? value : null;
}

/** Read a run for display only while its original chat and captured message pairs still exist. */
export async function getRunForProjection(owner: string, id: string): Promise<WorkflowRun | null> {
  const anchor = "(CASE WHEN ref.type='object' THEN ref.value ELSE '{}' END)";
  const anchorListType = "json_type(run.data,'$.lineage.contextMessageRefs')";
  const visible = await db().prepare(`SELECT run.id,run.data,run.created_at,run.updated_at FROM records run
    JOIN records chat ON chat.owner=run.owner AND chat.kind='conversation' AND chat.id=run.data->>'$.conversationId'
    WHERE run.owner=? AND run.kind='workflow-run' AND run.id=?
      AND ${workspacePrivacyRevisionSql('run.owner','0')} IS NOT NULL
      AND COALESCE(${anchorListType},'null') IN ('array','null')
      AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN ${anchorListType}='array' THEN run.data->>'$.lineage.contextMessageRefs' ELSE '[]' END) ref WHERE NOT EXISTS (
        SELECT 1 FROM records message JOIN records original ON original.owner=message.owner AND original.kind='conversation'
          AND original.id=message.data->>'$.conversationId'
        WHERE message.owner=run.owner AND message.kind='message' AND message.id=${anchor}->>'$.id'
          AND original.id=${anchor}->>'$.conversationId'))`).bind(owner,id).first<Row>();
  const run = parse<WorkflowRun>(visible);
  return run?.owner === owner ? run : null;
}

/** Owner-wide recall requires a literal quoted name. Other queries stay in one chat. */
export async function committedReviewedRuns(owner: string, conversationId: string | null, title: string | null, exact = false, activeOnly = false, selection?: {id:string; anchorId:string; originId:string; crossChat:boolean}) {
  if (conversationId === null && (selection || !exact || !title)) return [];
  const request = "lower(json_extract(run.data,'$.requestText'))";
  const matchTitle = exact
    ? `(instr(${request},'“'||lower(?)||'”')>0 OR instr(${request},'"'||lower(?)||'"')>0 OR instr(${request},'‘'||lower(?)||'’')>0 OR instr(${request},char(39)||lower(?)||char(39))>0)`
    : `(? IS NULL OR instr(${request},lower(?))>0)`;
  const titleBindings = exact ? [title, title, title, title] : [title, title];
  const rows = (await db().prepare(`SELECT run.id,run.data,run.created_at,run.updated_at, message.id AS anchorId, original.id AS originId
    FROM records run JOIN records chat ON chat.owner=run.owner AND chat.kind='conversation'
      AND chat.id=json_extract(run.data,'$.conversationId')
    JOIN records message ON message.owner=run.owner AND message.kind='message'
      AND json_extract(message.data,'$.role')='assistant' AND json_extract(message.data,'$.conversationId')=chat.id
      AND json_extract(message.data,'$.workflowRunId')=run.id
      AND json_extract(message.data,'$.workflowRequestId')=json_extract(run.data,'$.requestId')
    JOIN records original ON original.owner=run.owner AND original.kind='message'
      AND json_extract(original.data,'$.role')='user' AND json_extract(original.data,'$.conversationId')=chat.id
      AND original.created_at=message.created_at-1
      AND json_extract(original.data,'$.content')=json_extract(run.data,'$.requestText')
    WHERE run.owner=? AND run.kind='workflow-run' AND (? IS NULL OR chat.id=?)
    AND json_extract(run.data,'$.realWorld')=1 AND json_extract(run.data,'$.plan.family')='research-and-capture'
    AND json_extract(run.data,'$.privacyRevision')=${PRIVACY_SQL('run.owner')}
    AND ${matchTitle}
    ${selection ? "AND run.id=? AND message.id=? AND original.id=?" : ""}
    ${conversationId === null || selection?.crossChat ? "AND COALESCE(json_extract(original.data,'$.generatedPrompt'),0)=0" : ""}
    ${activeOnly ? "AND json_extract(run.data,'$.status') NOT IN (SELECT value FROM json_each(?))" : ""}
    ORDER BY run.created_at DESC,run.id DESC LIMIT 2`)
    .bind(owner, conversationId, conversationId, ...titleBindings,
      ...(selection ? [selection.id,selection.anchorId,selection.originId] : []),
      ...(activeOnly ? [JSON.stringify(TERMINAL_RUN_STATUSES)] : [])).all<Row & { anchorId: string; originId: string }>()).results || [];
  return rows.flatMap(item => {
    const run = parse<WorkflowRun>(item);
    return run?.owner === owner && (conversationId === null || run.conversationId === conversationId)
      ? [{ run, anchorId: item.anchorId, originId: item.originId }] : [];
  });
}

/** Create the single run for a reservation (idempotent); binds the reservation to it. */
export async function createRun(owner: string, input: { requestId: string; conversationId: string; plan: WorkflowPlan; planHash: string; lineage: WorkflowRun['lineage']; privacyRevision: number; planningCalls: number; replans: number; realWorld: boolean; planningFence: number | null;
  /** The request's admission-time learning identity (copied, never refreshed); absent => learning-ineligible. */
  learning?: WorkflowLearningIdentity; /** When set, the conversation head must still be exactly this message. */ head?: { id: string | null }; telegramOutcomePair?: WorkflowRun['telegramOutcomePair']; requestText?: string; requestTimeZone?: string }): Promise<WorkflowRun> {
  const id = `wfrun-${await sha256Hex(`${owner}\u0000${input.requestId}`)}`;
  const now = Date.now(), learning = { enabled: input.learning?.enabled === true, generation: Number(input.learning?.generation) || 0 };
  const run: Omit<WorkflowRun, 'createdAt' | 'updatedAt'> = {
    id, owner, conversationId: input.conversationId, requestId: input.requestId, planRevision: 1, planHash: input.planHash, plan: input.plan,
    privacyRevision: input.privacyRevision, status: 'planned', steps: Object.fromEntries(input.plan.steps.map(step => [step.id, { status: 'pending', attempts: 0 }])),
    actionIds: [], lineage: input.lineage, budget: { invocations: 0, planningCalls: input.planningCalls, replans: input.replans }, lease: { fence: 0, until: 0 },
    realWorld: input.realWorld, limitations: [], learning, ...(input.head ? { headBinding: { id: input.head.id } } : {}), ...(typeof input.requestText === 'string' ? { requestText: input.requestText.slice(0, 4_000) } : {}),
    ...(input.requestTimeZone ? { requestTimeZone: input.requestTimeZone } : {}),
    ...(input.telegramOutcomePair ? { telegramOutcomePair: input.telegramOutcomePair } : {}),
  };
  // Atomic template admission: the exact immutable artifact and the routed lifecycle revision/state
  // must still hold at insert, so a concurrent disable/promotion/downgrade refuses a stale route.
  // Learned-template reuse also requires learning enabled at the request's original generation.
  const ref = input.plan.template;
  const learningGuard = ref ? learningCurrentGuard(owner, learning) : { sql: '', bindings: [] };
  const templateSql = ref ? ` AND EXISTS (SELECT 1 FROM records v JOIN records l ON l.owner=v.owner AND l.kind='workflow-template-lifecycle' AND l.id='wftl-'||v.id
      WHERE v.owner=? AND v.kind='workflow-template-version' AND v.id=? AND json_extract(v.data,'$.artifactHash')=? AND json_extract(l.data,'$.artifactHash')=?
        AND json_extract(l.data,'$.revision')=? AND json_extract(l.data,'$.state')<>'disabled' AND (?<>'verified' OR json_extract(l.data,'$.state')='verified'))${learningGuard.sql}` : '';
  const headGuard = input.head ? conversationHeadGuard(owner, input.conversationId, input.head.id) : { sql: '', bindings: [] };
  const templateBindings = ref ? [owner, ref.versionId, ref.artifactHash, ref.artifactHash, ref.lifecycleRevision, ref.state, ...learningGuard.bindings] : [];
  await db().batch([
    db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'workflow-run',?,?,?
      WHERE ${PRIVACY_SQL()}=? AND EXISTS (SELECT 1 FROM records r WHERE r.owner=? AND r.kind='workflow-request' AND r.id=? AND json_extract(r.data,'$.runId') IS NULL
        AND (? IS NULL OR (json_extract(r.data,'$.planning.fence')=? AND json_extract(r.data,'$.planning.leaseUntil')>?)))
      AND EXISTS (SELECT 1 FROM records c WHERE c.owner=? AND c.kind='conversation' AND c.id=?)${templateSql}${headGuard.sql} ON CONFLICT(id) DO NOTHING`)
      .bind(id, owner, JSON.stringify(strip(run as Data)), now, now, owner, input.privacyRevision, owner, input.requestId, input.planningFence, input.planningFence, now, owner, input.conversationId, ...templateBindings, ...headGuard.bindings),
    db().prepare(`UPDATE records SET data=json_set(data,'$.runId',?,'$.status','planned'),updated_at=? WHERE owner=? AND kind='workflow-request' AND id=? AND json_extract(data,'$.runId') IS NULL
      AND EXISTS (SELECT 1 FROM records w WHERE w.owner=? AND w.kind='workflow-run' AND w.id=?)`).bind(id, now, owner, input.requestId, owner, id),
  ]);
  const saved = await getRun(owner, id);
  if (!saved) throw new Error('The workflow run could not be created; its context changed.');
  return saved;
}

type Guard = { sql: string; bindings: (string | number)[] };
const NO_GUARD: Guard = { sql: '', bindings: [] };
/**
 * SQL (prefixed with AND) over a run row alias: a head-bound direct client-ID run, until its own
 * answer has committed, may be claimed/advanced/draft only while its conversation head is unchanged.
 */
const HEAD_BINDING_SQL = (t: string) => ` AND (json_type(${t}.data,'$.headBinding') IS NULL
    OR EXISTS (SELECT 1 FROM records am WHERE am.owner=${t}.owner AND am.kind='message' AND ${hasWorkflowReceipt('am.data')} AND ${workflowRunMarker('am.data')}=${t}.id)
    OR COALESCE((SELECT hb.id FROM records hb WHERE hb.owner=${t}.owner AND hb.kind='message' AND ${messageConversation('hb.data')}=json_extract(${t}.data,'$.conversationId') ORDER BY hb.created_at DESC,hb.id DESC LIMIT 1),'')=COALESCE(json_extract(${t}.data,'$.headBinding.id'),''))`;

/**
 * Acquire the run's own lease (not the turn lease). Privacy changes make the run stale.
 * `extra` adds a caller-specific atomic guard (e.g. an immutable replay's expected head).
 */
export async function claimRun(owner: string, id: string, now = Date.now(), extra: Guard = NO_GUARD): Promise<{ run: WorkflowRun; fence: number } | null> {
  const current = await getRun(owner, id);
  if (!current || TERMINAL_RUN_STATUSES.includes(current.status)) return null;
  const terminal = JSON.stringify(TERMINAL_RUN_STATUSES);
  const expected = Number(current.lease?.fence) || 0, until = now + WORKFLOW_LIMITS.leaseMs;
  // Exact-token CAS: this worker owns expected+1 only; a later reclaim is never adopted.
  const claimed = await db().prepare(`UPDATE records SET data=json_set(data,'$.lease.fence',?,'$.lease.until',?),updated_at=?
    WHERE owner=? AND kind='workflow-run' AND id=? AND COALESCE(json_extract(data,'$.lease.fence'),0)=? AND COALESCE(json_extract(data,'$.lease.until'),0)<? AND json_extract(data,'$.status') NOT IN (SELECT value FROM json_each(?))
      AND json_extract(data,'$.privacyRevision')=${PRIVACY_SQL()} AND EXISTS (SELECT 1 FROM records c WHERE c.owner=? AND c.kind='conversation' AND c.id=json_extract(records.data,'$.conversationId'))${HEAD_BINDING_SQL('records')}${extra.sql}`)
    .bind(expected + 1, until, now, owner, id, expected, now, terminal, owner, owner, ...extra.bindings).run();
  if (!claimed.meta.changes) {
    if (current.privacyRevision !== await currentPrivacyRevision(owner)) await markStale(owner, id, 'Private context changed after this plan started.');
    return null;
  }
  // Read the fresh post-CAS payload (an old holder may have saved progress before the CAS
  // without changing the fence) and accept it only while it still carries OUR token.
  const fresh = await getRun(owner, id);
  if (!fresh || fresh.lease?.fence !== expected + 1) return null;
  return { run: fresh, fence: expected + 1 };
}

/**
 * Persist progress only while holding the live unexpired fence of a nonterminal
 * stored run, the privacy revision and the conversation. A cancelled or stale run
 * can never be overwritten by a worker returning from an awaited module.
 */
export async function saveRun(owner: string, run: WorkflowRun, fence: number, release = false, extra: Guard = NO_GUARD): Promise<WorkflowRun> {
  const now = Date.now();
  const next = { ...run, lease: { fence, until: release ? 0 : now + WORKFLOW_LIMITS.leaseMs } };
  const result = await db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='workflow-run' AND id=? AND json_extract(data,'$.lease.fence')=? AND json_extract(data,'$.lease.until')>?
    AND json_extract(data,'$.status') NOT IN ('cancelled','stale')
    AND json_extract(data,'$.privacyRevision')=${PRIVACY_SQL()} AND EXISTS (SELECT 1 FROM records c WHERE c.owner=? AND c.kind='conversation' AND c.id=?)${HEAD_BINDING_SQL('records')}${extra.sql}`)
    .bind(JSON.stringify(strip(next as unknown as Data)), now, owner, run.id, fence, now, owner, owner, run.conversationId, ...extra.bindings).run();
  if (!result.meta.changes) throw new WorkflowLeaseLost();
  return { ...next, updatedAt: now } as WorkflowRun;
}

export async function markStale(owner: string, id: string, reason: string) {
  const terminal = JSON.stringify(TERMINAL_RUN_STATUSES);
  await db().prepare(`UPDATE records SET data=json_set(data,'$.status','stale','$.lease.fence',COALESCE(json_extract(data,'$.lease.fence'),0)+1,'$.lease.until',0,'$.limitations',json_insert(COALESCE(json_extract(data,'$.limitations'),'[]'),'$[#]',?)),updated_at=? WHERE owner=? AND kind='workflow-run' AND id=? AND json_extract(data,'$.status') NOT IN (SELECT value FROM json_each(?))`)
    .bind(reason, Date.now(), owner, id, terminal).run();
}

const cancelWorkflowUpdate = `UPDATE records SET data=json_set(data,'$.status','cancelled',
  '$.lease.fence',COALESCE(json_extract(data,'$.lease.fence'),0)+1,'$.lease.until',0),updated_at=MAX(updated_at+1,?)
  WHERE owner=? AND kind='workflow-run' AND id=? AND json_extract(data,'$.status') NOT IN (SELECT value FROM json_each(?))`;

function retireWorkflowDrafts(database: D1Database, owner: string, runId: string, now: number) {
  return database.prepare(`UPDATE records AS action SET data=json_remove(json_set(action.data,'$.status','cancelled',
    '$.revision',json_extract(action.data,'$.revision')+1),'$.approval'),updated_at=MAX(updated_at+1,?)
    WHERE action.owner=? AND action.kind='action' AND json_extract(action.data,'$.workflowRunId')=?
    AND json_extract(action.data,'$.status') IN ('draft','approved') AND json_extract(action.data,'$.executionId') IS NULL
    AND EXISTS (SELECT 1 FROM records run WHERE run.owner=action.owner AND run.kind='workflow-run' AND run.id=?
      AND json_extract(run.data,'$.conversationId')=json_extract(action.data,'$.conversationId')
      AND json_extract(run.data,'$.status')='cancelled')`).bind(now, owner, runId, runId);
}

/** Revoke the worker's lease and close any of its still-unattempted actions atomically. */
export async function cancelRun(owner: string, id: string) {
  const database = db(), terminal = JSON.stringify(TERMINAL_RUN_STATUSES), now = Date.now();
  const [result] = await database.batch([
    database.prepare(cancelWorkflowUpdate).bind(now, owner, id, terminal),
    retireWorkflowDrafts(database, owner, id, now),
  ]);
  return result.meta.changes > 0;
}

export type WorkflowStopChange = {
  run: Pick<WorkflowRun,'id'|'conversationId'|'updatedAt'|'status'|'privacyRevision'>;
  telegram?: NonNullable<WorkflowRun['telegramOutcomePair']>;
};

/** Apply only in the transaction that saved the guarded acknowledgement. */
export function stopWorkflowStatements(database: D1Database, owner: string, conversationId: string, change: WorkflowStopChange, assistantId: string, now: number) {
  const run = change.run;
  const cancel = database.prepare(cancelWorkflowUpdate + ` AND updated_at=? AND json_extract(data,'$.conversationId')=?
    AND json_extract(data,'$.status')=? AND json_extract(data,'$.privacyRevision')=?
    AND EXISTS (SELECT 1 FROM records message WHERE message.owner=? AND message.kind='message' AND message.id=?
      AND json_extract(message.data,'$.role')='assistant' AND json_extract(message.data,'$.conversationId')=?)`)
    .bind(now, owner, run.id, JSON.stringify(TERMINAL_RUN_STATUSES), run.updatedAt, run.conversationId, run.status, run.privacyRevision,
      owner, assistantId, conversationId);
  return [cancel, retireWorkflowDrafts(database, owner, run.id, now)];
}

/** SQL guard (prefixed with AND) for an action draft: the run is live, nonterminal and this worker holds its fence. */
export function runLiveGuard(owner: string, runId: string, fence: number, extra: Guard = NO_GUARD) {
  return { sql: ` AND EXISTS (SELECT 1 FROM records wf WHERE wf.owner=? AND wf.kind='workflow-run' AND wf.id=? AND json_extract(wf.data,'$.lease.fence')=? AND json_extract(wf.data,'$.lease.until')>? AND json_extract(wf.data,'$.status') NOT IN ('partial','succeeded','failed','cancelled','stale') AND json_extract(wf.data,'$.privacyRevision')=${PRIVACY_SQL('wf.owner')}${HEAD_BINDING_SQL('wf')})${extra.sql}`, bindings: [owner, runId, fence, Date.now(), ...extra.bindings] as (string | number)[] };
}

/** A reviewed workflow draft may only claim its write while its parent and step are active. */
export function workflowActionExecutionGuard(owner: string, runId: string, conversationId: string, actionId: string): Guard {
  return {
    sql: ` AND EXISTS (SELECT 1 FROM records wf WHERE wf.owner=? AND wf.kind='workflow-run' AND wf.id=?
      AND json_extract(wf.data,'$.conversationId')=? AND json_extract(wf.data,'$.status') IN ('awaiting_approval','running')
      AND json_extract(wf.data,'$.privacyRevision')=${PRIVACY_SQL('wf.owner')}
      AND EXISTS (SELECT 1 FROM json_each(wf.data,'$.steps') step
        WHERE json_extract(step.value,'$.actionId')=? AND json_extract(step.value,'$.status')='awaiting_approval'))`,
    bindings: [owner, runId, conversationId, actionId],
  };
}

export async function runsLinkedToAction(owner: string, actionId: string): Promise<WorkflowRun[]> {
  const rows = (await db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='workflow-run' AND EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(data,'$.actionIds'),'[]')) a WHERE a.value=?) LIMIT 4").bind(owner, actionId).all<Row>()).results || [];
  return rows.flatMap(item => { const run = parse<WorkflowRun>(item); return run ? [run] : []; });
}
/** Terminal real runs whose learning bookkeeping was never durably finalized (crash recovery). */
export async function unfinalizedTerminalRuns(owner: string, limit = 4): Promise<WorkflowRun[]> {
  const rows = (await db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='workflow-run' AND json_extract(data,'$.status') IN ('succeeded','partial','failed') AND json_extract(data,'$.realWorld')=1 AND COALESCE(json_extract(data,'$.learningRecorded'),0)<>1 ORDER BY updated_at LIMIT ?").bind(owner, limit).all<Row>()).results || [];
  return rows.flatMap(item => { const run = parse<WorkflowRun>(item); return run ? [run] : []; });
}
/** Mark learning finalized only for the same terminal state, privacy revision and conversation. */
export async function markLearningRecorded(owner: string, run: WorkflowRun) {
  const result = await db().prepare(`UPDATE records SET data=json_set(data,'$.learningRecorded',json('true')),updated_at=? WHERE owner=? AND kind='workflow-run' AND id=? AND json_extract(data,'$.status')=?
    AND COALESCE(json_extract(data,'$.learningRecorded'),0)<>1 AND json_extract(data,'$.privacyRevision')=${PRIVACY_SQL()} AND EXISTS (SELECT 1 FROM records c WHERE c.owner=? AND c.kind='conversation' AND c.id=?)`)
    .bind(Date.now(), owner, run.id, run.status, owner, owner, run.conversationId).run();
  return result.meta.changes > 0;
}
export async function resumableRuns(owner: string, limit = 4): Promise<WorkflowRun[]> {
  const rows = (await db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='workflow-run' AND json_extract(data,'$.status') IN ('planned','running','awaiting_approval','paused_unknown') ORDER BY updated_at LIMIT ?").bind(owner, limit).all<Row>()).results || [];
  return rows.flatMap(item => { const run = parse<WorkflowRun>(item); return run ? [run] : []; });
}

// ---- Templates: immutable versions + mutable lifecycle ----

export async function templateVersion(owner: string, id: string) { return parse<WorkflowTemplateVersion>(await row(owner, 'workflow-template-version', id)); }
export async function templateLifecycle(owner: string, versionId: string) { return parse<WorkflowTemplateLifecycle>(await row(owner, 'workflow-template-lifecycle', `wftl-${versionId}`)); }

export async function listTemplates(owner: string, limit = 50): Promise<Array<{ version: WorkflowTemplateVersion; lifecycle: WorkflowTemplateLifecycle }>> {
  const rows = (await db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='workflow-template-lifecycle' ORDER BY updated_at DESC LIMIT ?").bind(owner, Math.min(limit, 100)).all<Row>()).results || [];
  const out: Array<{ version: WorkflowTemplateVersion; lifecycle: WorkflowTemplateLifecycle }> = [];
  for (const item of rows) {
    const lifecycle = parse<WorkflowTemplateLifecycle>(item);
    const version = lifecycle ? await templateVersion(owner, lifecycle.versionId) : null;
    if (lifecycle && version && version.artifactHash === lifecycle.artifactHash) out.push({ version, lifecycle });
  }
  return out;
}

/** Insert an immutable version (idempotent by artifact hash) and its candidate lifecycle. */
/**
 * SQL guard (prefixed with AND): the contributing run still exists with the expected
 * terminal status as a real-world run, its privacy revision is still current, its
 * conversation exists, and learning is enabled at exactly the run's admission-time
 * generation (an off→on toggle revokes in-flight claims) — all in the same statement as the write.
 */
export function eligibleRunGuard(owner: string, run: { id: string; privacyRevision: number; status: string }) {
  return { sql: ` AND EXISTS (SELECT 1 FROM records er JOIN records ec ON ec.owner=er.owner AND ec.kind='conversation' AND ec.id=json_extract(er.data,'$.conversationId')
      WHERE er.owner=? AND er.kind='workflow-run' AND er.id=? AND json_extract(er.data,'$.status')=? AND json_extract(er.data,'$.realWorld')=1
        AND json_extract(er.data,'$.privacyRevision')=? AND json_extract(er.data,'$.privacyRevision')=${PRIVACY_SQL('er.owner')}
        AND json_extract(er.data,'$.learning.enabled')=1
        AND EXISTS (SELECT 1 FROM keys k WHERE k.key=? AND json_extract(k.value,'$.memoryLearning.enabled')=1
          AND COALESCE(json_extract(k.value,'$.memoryLearning.generation'),0)=json_extract(er.data,'$.learning.generation')))`, bindings: [owner, run.id, run.status, run.privacyRevision, `settings:${owner}`] as (string | number)[] };
}

/** Insert an immutable version (idempotent by artifact hash) and its candidate lifecycle, atomically bound to the contributing run. */
export async function createCandidateTemplate(owner: string, artifact: Omit<WorkflowTemplateVersion, 'id' | 'createdAt'>, firstRun: { runId: string; requestId: string; privacyRevision: number }) {
  const id = `wftv-${await sha256Hex(`${owner}\u0000${artifact.artifactHash}`)}`;
  const now = Date.now();
  const lifecycle: Omit<WorkflowTemplateLifecycle, 'id' | 'updatedAt'> = { versionId: id, artifactHash: artifact.artifactHash, state: 'candidate', revision: 1, successRequestIds: [firstRun.requestId], successRunIds: [firstRun.runId], failureCount: 0, lastFailureAt: null, lastSuccessAt: now, lastResult: 'succeeded', evaluationId: null };
  const guard = eligibleRunGuard(owner, { id: firstRun.runId, privacyRevision: firstRun.privacyRevision, status: 'succeeded' });
  await db().batch([
    db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'workflow-template-version',?,?,? WHERE 1=1${guard.sql} ON CONFLICT(id) DO NOTHING`).bind(id, owner, JSON.stringify({ ...artifact }), now, now, ...guard.bindings),
    db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'workflow-template-lifecycle',?,?,? WHERE EXISTS (SELECT 1 FROM records v WHERE v.owner=? AND v.kind='workflow-template-version' AND v.id=?)${guard.sql} ON CONFLICT(id) DO NOTHING`)
      .bind(`wftl-${id}`, owner, JSON.stringify(lifecycle), now, now, owner, id, ...guard.bindings),
  ]);
  return { versionId: id };
}

/** Compare-and-set a lifecycle mutation against its artifact hash and revision. */
export async function updateLifecycle(owner: string, current: WorkflowTemplateLifecycle, patch: Partial<Omit<WorkflowTemplateLifecycle, 'id' | 'versionId' | 'artifactHash' | 'revision'>>, requireLearning = true, guard: { sql: string; bindings: (string | number)[] } = { sql: '', bindings: [] }): Promise<WorkflowTemplateLifecycle | null> {
  const next = { ...strip(current as unknown as Data), ...patch, revision: current.revision + 1 };
  const now = Date.now();
  const result = await db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='workflow-template-lifecycle' AND id=? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.artifactHash')=?
    AND EXISTS (SELECT 1 FROM records v WHERE v.owner=? AND v.kind='workflow-template-version' AND v.id=? AND json_extract(v.data,'$.artifactHash')=?)
    ${requireLearning ? "AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.memoryLearning.enabled')=1)" : ''}${guard.sql}`)
    .bind(JSON.stringify(next), now, owner, current.id, current.revision, current.artifactHash, owner, current.versionId, current.artifactHash, ...(requireLearning ? [`settings:${owner}`] : []), ...guard.bindings).run();
  return result.meta.changes ? { ...(next as unknown as WorkflowTemplateLifecycle), id: current.id, updatedAt: now } : null;
}

export async function disableTemplate(owner: string, versionId: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const lifecycle = await templateLifecycle(owner, versionId);
    if (!lifecycle) return null;
    if (lifecycle.state === 'disabled') return lifecycle;
    const updated = await updateLifecycle(owner, lifecycle, { state: 'disabled' }, false);
    if (updated) return updated;
  }
  throw new Error('The workflow changed while it was being disabled. Try again.');
}

export type WorkflowEvaluationRecord = {
  id: string; versionId: string; artifactHash: string; schemaHash: string; modules: Record<string, number>; verifiers: Record<string, string>;
  suiteId: string; suiteHash: string; protocolVersion: string; passed: boolean; heldoutCases: number; createdBy: 'workflow-evaluator'; createdAt: number;
};
/** Only the trusted evaluator calls this; there is no API that accepts a score or suite body. */
export async function saveEvaluation(owner: string, value: Omit<WorkflowEvaluationRecord, 'id' | 'createdAt'>) {
  const id = `wfeval-${await sha256Hex(canonical([owner, value.versionId, value.artifactHash, value.suiteHash, value.protocolVersion]))}`;
  const now = Date.now();
  await db().prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,'workflow-evaluation',?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind=excluded.kind").bind(id, owner, JSON.stringify(value), now, now).run();
  return { ...value, id, createdAt: now } as WorkflowEvaluationRecord;
}
export async function getEvaluation(owner: string, id: string) { return parse<WorkflowEvaluationRecord>(await row(owner, 'workflow-evaluation', id)); }
function canonical(value: unknown) { return JSON.stringify(value); }
