import { db, type Data } from './store';
import { assertOperation } from './integration-operations';
import { publicQueryProblem, WORKFLOW_LIMITS, sha256Hex, TERMINAL_RUN_STATUSES } from './workflow-contracts';

/**
 * research.subtask — a bounded read-only typed child of one workflow run.
 * Identity is (owner, parentRunId, parentFence, stepId); the only tool reachable from a child is the
 * public-web adapter. The child never sees private context: its query is validated against the
 * immutable original owner request before a row or a provider call exists.
 */
/** `model_claim_context` is model output around a citation marker, not a fetched-source quote. */
export type PublicEvidence = { title: string; url: string; snippet: string; fetchedAt: number; binding: 'model_claim_context' | 'limited_summary' };
export type ResearchChildStatus = 'queued' | 'running' | 'done' | 'cancelled' | 'failed' | 'expired';
export type ResearchChild = {
  id: string; owner: string; parentRunId: string; parentFence: number; parentPrivacyRevision: number; stepId: string; operation: 'research.subtask';
  publicQuery: string; budget: { deadlineAt: number; budgetMs: number; maxCitations: number }; status: ResearchChildStatus;
  evidence: PublicEvidence[]; detail?: string; attempts: number; createdAt: number; updatedAt: number;
};
export type ResearchChildResult = { title: string; url: string; content: string; retrievedAt?: number; binding?: 'model_claim_context' | 'limited_summary' };
export type ResearchChildAdapter = (query: string, signal?: AbortSignal) => Promise<ResearchChildResult[]>;
export const RESEARCH_CHILD_LIMITS = { maxCitations: 6, maxSnippetChars: 600, maxQueryChars: 200, defaultBudgetMs: 20_000, maxAttempts: 2 } as const;

export class ResearchChildError extends Error { readonly status: number; constructor(message: string, status = 409) { super(message); this.status = status; } }

type Row = { id: string; data: string; created_at: number; updated_at: number };
const KIND = 'workflow-child';
function parse(row: Row | null): ResearchChild | null { return row ? { ...(JSON.parse(row.data) as ResearchChild), createdAt: row.created_at, updatedAt: row.updated_at } : null; }
async function load(owner: string, id: string) { return parse((await db().prepare('SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, KIND, id).first()) as Row | null); }
/** Optimistic row write: `expectedUpdatedAt` null inserts; otherwise the row must still carry that exact version. */
async function save(child: ResearchChild, expectedUpdatedAt: number | null) {
  const now = Math.max(Date.now(), (expectedUpdatedAt ?? 0) + 1); const data = JSON.stringify({ ...child, updatedAt: now });
  const result = expectedUpdatedAt === null
    ? await db().prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind=? AND id=?)').bind(child.id, child.owner, KIND, data, now, now, child.owner, KIND, child.id).run()
    : await db().prepare('UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND updated_at=?').bind(data, now, child.owner, KIND, child.id, expectedUpdatedAt).run();
  if (!result.meta.changes) throw new ResearchChildError('The research child changed concurrently.');
  return { ...child, updatedAt: now };
}
/** Parent liveness as the child sees it: same owner run, same lease fence, lease not expired, nonterminal, same privacy revision. */
export type ParentProbe = (parentRunId: string) => Promise<{ fence: number; status: string; leaseUntil: number; privacyRevision: number } | null>;
async function parentCurrent(child: ResearchChild, probe: ParentProbe, now = Date.now()) {
  const parent = await probe(child.parentRunId);
  return !!parent && parent.fence === child.parentFence && parent.leaseUntil > now && parent.privacyRevision === child.parentPrivacyRevision && !TERMINAL_RUN_STATUSES.includes(parent.status as never) && !['cancelled', 'stale', 'failed', 'succeeded'].includes(parent.status);
}
const terminal = (child: ResearchChild) => ['done', 'cancelled', 'failed', 'expired'].includes(child.status);

export async function createResearchChild(owner: string, input: { parentRunId: string; parentFence: number; parentPrivacyRevision?: number; stepId: string; publicQuery: string; requestText: string; budgetMs?: number; now?: number }): Promise<ResearchChild> {
  assertOperation('research.subtask', { kind: 'read', executor: 'research.child', approval: 'none' });
  const query = String(input.publicQuery ?? '').replace(/\s+/g, ' ').trim();
  if (!query || query.length > RESEARCH_CHILD_LIMITS.maxQueryChars) throw new ResearchChildError('The research query must be 1–200 characters.', 400);
  // Authority is the immutable original owner request (never a model-written objective): rejected before any row or provider call.
  const requestText = typeof input.requestText === 'string' ? input.requestText : '';
  const problem = publicQueryProblem(query, requestText);
  if (problem) throw new ResearchChildError(problem, 400);
  const now = input.now ?? Date.now();
  const budgetMs = Math.min(Math.max(1_000, input.budgetMs ?? RESEARCH_CHILD_LIMITS.defaultBudgetMs), WORKFLOW_LIMITS.moduleTimeoutMs);
  const id = `wfchild-${await sha256Hex(`${owner}\u0000${input.parentRunId}\u0000${input.parentFence}\u0000${input.stepId}`)}`;
  const same = (existing: ResearchChild) => {
    if (existing.publicQuery !== query || existing.budget.budgetMs !== budgetMs) throw new ResearchChildError('This research step is already bound to a different query or budget.', 409);
    return existing;
  };
  const existing = await load(owner, id);
  if (existing) return same(existing);
  const child: ResearchChild = { id, owner, parentRunId: input.parentRunId, parentFence: input.parentFence, parentPrivacyRevision: Number(input.parentPrivacyRevision) || 0, stepId: input.stepId, operation: 'research.subtask', publicQuery: query, budget: { deadlineAt: now + budgetMs, budgetMs, maxCitations: RESEARCH_CHILD_LIMITS.maxCitations }, status: 'queued', evidence: [], attempts: 0, createdAt: now, updatedAt: now };
  try { return await save(child, null); }
  catch { const raced = await load(owner, id); if (raced) return same(raced); throw new ResearchChildError('The research child could not be created.'); }
}

/** Validated, de-duplicated https citations with per-citation provenance; malformed or repeated results are dropped. */
export function validatePublicEvidence(results: ResearchChildResult[], maxCitations: number, now = Date.now()): PublicEvidence[] {
  const seen = new Set<string>(); const evidence: PublicEvidence[] = [];
  for (const result of Array.isArray(results) ? results : []) {
    if (!result || typeof result.url !== 'string' || !/^https:\/\//i.test(result.url)) continue;
    let parsed: URL; try { parsed = new URL(result.url); } catch { continue; }
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) continue;
    const key = parsed.href.replace(/#.*$/, ''); if (seen.has(key)) continue;
    const snippet = String(result.content || '').replace(/\s+/g, ' ').trim().slice(0, RESEARCH_CHILD_LIMITS.maxSnippetChars);
    if (!snippet) continue;
    seen.add(key);
    const fetchedAt = Number.isFinite(result.retrievedAt) && (result.retrievedAt as number) <= now + 60_000 ? (result.retrievedAt as number) : now;
    evidence.push({ title: String(result.title || parsed.hostname).replace(/\s+/g, ' ').trim().slice(0, 160), url: key, snippet, fetchedAt, binding: result.binding === 'model_claim_context' ? 'model_claim_context' : 'limited_summary' });
    if (evidence.length >= maxCitations) break;
  }
  return evidence;
}

/** Run (or resume) one child: exactly one in-flight execution per child; the only tool is the public-web adapter. */
export const RESEARCH_WATCH_MS = 250;
export async function runResearchChild(owner: string, id: string, adapter: ResearchChildAdapter, probe: ParentProbe, options: { now?: number; signal?: AbortSignal; watchMs?: number } = {}): Promise<ResearchChild> {
  const now = options.now ?? Date.now();
  let child = await load(owner, id);
  if (!child || child.owner !== owner) throw new ResearchChildError('Unknown research child.', 404);
  if (terminal(child)) return child;
  // Any later write races with cancellation: a lost CAS returns the stored (e.g. cancelled) child instead of overwriting it.
  const finish = async (patch: Partial<ResearchChild>, expected: number) => { try { return await save({ ...child!, ...patch }, expected); } catch { return (await load(owner, id)) ?? child!; } };
  if (!(await parentCurrent(child, probe, now))) return finish({ status: 'cancelled', detail: 'The parent run is no longer live.' }, child.updatedAt);
  if (now >= child.budget.deadlineAt) return finish({ status: 'expired', detail: 'The research budget elapsed before completion.' }, child.updatedAt);
  if (child.status === 'running') return child; // another worker holds this child until its deadline; never a second provider call
  if (child.attempts >= RESEARCH_CHILD_LIMITS.maxAttempts) return finish({ status: 'failed', detail: 'The research child reached its attempt limit.' }, child.updatedAt);
  // Atomic claim: exactly one caller moves queued -> running for this version; losers return the stored child.
  try { child = await save({ ...child, status: 'running', attempts: child.attempts + 1 }, child.updatedAt); }
  catch { return (await load(owner, id)) ?? child; }
  const claimed = child.updatedAt;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('budget'), Math.max(1, child.budget.deadlineAt - now));
  const onParentAbort = () => controller.abort('parent');
  if (options.signal?.aborted) onParentAbort(); else options.signal?.addEventListener('abort', onParentAbort, { once: true });
  // Durable liveness watcher: another worker's cancel/stale/privacy change or a lost lease is observed through the
  // stored parent and child rows (not only this worker's memory) and aborts the blocked provider call promptly.
  let polling = false;
  const watcher = setInterval(() => {
    if (polling || controller.signal.aborted) return; polling = true;
    Promise.all([parentCurrent(child!, probe), load(owner, id)]).then(([live, stored]) => { if (!live || !stored || stored.status !== 'running' || stored.updatedAt !== claimed) controller.abort('parent'); }).catch(() => undefined).finally(() => { polling = false; });
  }, Math.max(50, options.watchMs ?? RESEARCH_WATCH_MS));
  try {
    if (controller.signal.aborted) throw new Error('aborted before dispatch');
    const results = await adapter(child.publicQuery, controller.signal);
    const evidence = validatePublicEvidence(results, child.budget.maxCitations);
    if (controller.signal.aborted || !(await parentCurrent(child, probe))) return finish({ status: 'cancelled', detail: 'The parent run changed during research.' }, claimed);
    return finish({ status: 'done', evidence }, claimed);
  } catch {
    if (controller.signal.reason === 'parent' || options.signal?.aborted) return finish({ status: 'cancelled', detail: 'The parent run was cancelled during research.' }, claimed);
    const expired = controller.signal.aborted || Date.now() >= child.budget.deadlineAt;
    return finish({ status: expired ? 'expired' : 'failed', detail: expired ? 'The research budget elapsed.' : 'Public research was unavailable.' }, claimed);
  } finally { clearTimeout(timer); clearInterval(watcher); options.signal?.removeEventListener('abort', onParentAbort); }
}

export async function cancelResearchChild(owner: string, id: string, reason = 'Cancelled by the parent run.') {
  const child = await load(owner, id);
  if (!child) return null;
  if (terminal(child)) return child;
  try { return await save({ ...child, status: 'cancelled', detail: reason }, child.updatedAt); } catch { return load(owner, id); }
}
/** Parent cancellation / superseding fence: every live child of that run is cancelled (late completions lose their CAS). */
export async function cancelChildrenOf(owner: string, parentRunId: string, reason = 'Cancelled by the parent run.') {
  const rows = (await db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.parentRunId')=?").bind(owner, KIND, parentRunId).all()).results as unknown as Row[];
  return Promise.all(rows.map(row => cancelResearchChild(owner, row.id, reason)));
}
/** Typed join: evidence is readable only by the same owner/parent/step from a `done` child whose parent lease and fence are still current. */
export async function joinResearchChild(owner: string, id: string, probe: ParentProbe, expected?: { parentRunId: string; stepId: string; parentFence?: number }): Promise<{ status: 'ok'; evidence: PublicEvidence[] } | { status: 'unavailable'; reason: string }> {
  const child = await load(owner, id);
  if (!child || child.owner !== owner) return { status: 'unavailable', reason: 'Unknown research child.' };
  if (expected && (expected.parentRunId !== child.parentRunId || expected.stepId !== child.stepId || (expected.parentFence !== undefined && expected.parentFence !== child.parentFence))) return { status: 'unavailable', reason: 'This research child belongs to a different parent step.' };
  if (!(await parentCurrent(child, probe))) return { status: 'unavailable', reason: 'The parent run is no longer live.' };
  if (child.status !== 'done') return { status: 'unavailable', reason: child.detail || `Research is ${child.status}.` };
  const evidence = validatePublicEvidence(child.evidence.map(item => ({ title: item.title, url: item.url, content: item.snippet, retrievedAt: item.fetchedAt, binding: item.binding })), child.budget.maxCitations);
  if (evidence.length !== child.evidence.length) return { status: 'unavailable', reason: 'Stored research evidence failed validation.' };
  return { status: 'ok', evidence };
}
export async function getResearchChild(owner: string, id: string) { return load(owner, id); }
export function childrenData(children: ResearchChild[]): Data[] { return children.map(child => ({ id: child.id, status: child.status, operation: child.operation })); }
