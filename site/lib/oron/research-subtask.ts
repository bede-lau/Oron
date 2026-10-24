import { db, type Data } from './store';
import { WORKFLOW_LIMITS, publicQueryProblem, sha256Hex } from './workflow-contracts';
import { assertOperation } from './integration-operations';

/**
 * Bounded read-only `research.subtask`: a typed child of one workflow run that
 * may only run a validated public query against the public-web adapter. It
 * receives minimal context (the query and a deadline), returns structured cited
 * public evidence, and is fenced to its parent: a cancelled, stale or re-leased
 * parent cannot be joined, and a child never widens to private sources, writes,
 * forms or further tools.
 */
export type PublicEvidence = { title: string; url: string; snippet: string; fetchedAt: number };
export type ResearchChildStatus = 'queued' | 'running' | 'done' | 'cancelled' | 'failed' | 'expired';
export type ResearchChild = {
  id: string; owner: string; parentRunId: string; parentFence: number; stepId: string; operation: 'research.subtask';
  publicQuery: string; budget: { deadlineAt: number; maxCitations: number }; status: ResearchChildStatus;
  evidence: PublicEvidence[]; detail?: string; attempts: number; createdAt: number; updatedAt: number;
};
export type ResearchChildAdapter = (query: string, signal?: AbortSignal) => Promise<{ title: string; url: string; content: string }[]>;
export const RESEARCH_CHILD_LIMITS = { maxCitations: 6, maxSnippetChars: 600, maxQueryChars: 200, defaultBudgetMs: 20_000 } as const;

export class ResearchChildError extends Error { readonly status: number; constructor(message: string, status = 409) { super(message); this.status = status; } }

type Row = { id: string; data: string; created_at: number; updated_at: number };
const KIND = 'workflow-child';
function parse(row: Row | null): ResearchChild | null { return row ? { ...(JSON.parse(row.data) as ResearchChild), createdAt: row.created_at, updatedAt: row.updated_at } : null; }
async function load(owner: string, id: string) { return parse((await db().prepare('SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, KIND, id).first()) as Row | null); }
async function save(child: ResearchChild, expectedUpdatedAt: number | null) {
  const now = Date.now(); const data = JSON.stringify({ ...child, updatedAt: now });
  const result = expectedUpdatedAt === null
    ? await db().prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(child.id, child.owner, KIND, data, now, now).run()
    : await db().prepare('UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND updated_at=?').bind(data, now, child.owner, KIND, child.id, expectedUpdatedAt).run();
  if (expectedUpdatedAt !== null && !result.meta.changes) throw new ResearchChildError('The research child changed concurrently.');
  return { ...child, updatedAt: now };
}
/** Parent liveness as the child sees it: same run id, same lease fence, not terminal. */
export type ParentProbe = (parentRunId: string) => Promise<{ fence: number; status: string } | null>;
async function parentCurrent(child: ResearchChild, probe: ParentProbe) {
  const parent = await probe(child.parentRunId);
  return !!parent && parent.fence === child.parentFence && !['cancelled', 'stale', 'failed', 'succeeded'].includes(parent.status);
}

export async function createResearchChild(owner: string, input: { parentRunId: string; parentFence: number; stepId: string; publicQuery: string; requestText: string; budgetMs?: number; now?: number }): Promise<ResearchChild> {
  assertOperation('research.subtask', { kind: 'read', executor: 'research.child', approval: 'none' });
  const query = String(input.publicQuery ?? '').replace(/\s+/g, ' ').trim();
  if (!query || query.length > RESEARCH_CHILD_LIMITS.maxQueryChars) throw new ResearchChildError('The research query must be 1–200 characters.', 400);
  const problem = publicQueryProblem(query, input.requestText);
  if (problem) throw new ResearchChildError(problem, 400);
  const now = input.now ?? Date.now();
  const budgetMs = Math.min(Math.max(1_000, input.budgetMs ?? RESEARCH_CHILD_LIMITS.defaultBudgetMs), WORKFLOW_LIMITS.moduleTimeoutMs);
  const id = `wfchild-${await sha256Hex(`${owner}\u0000${input.parentRunId}\u0000${input.parentFence}\u0000${input.stepId}`)}`;
  const existing = await load(owner, id);
  if (existing) return existing;
  const child: ResearchChild = { id, owner, parentRunId: input.parentRunId, parentFence: input.parentFence, stepId: input.stepId, operation: 'research.subtask', publicQuery: query, budget: { deadlineAt: now + budgetMs, maxCitations: RESEARCH_CHILD_LIMITS.maxCitations }, status: 'queued', evidence: [], attempts: 0, createdAt: now, updatedAt: now };
  return save(child, null);
}

/** Run (or resume) one child: the only tool is the public-web adapter; nothing else is reachable from here. */
export async function runResearchChild(owner: string, id: string, adapter: ResearchChildAdapter, probe: ParentProbe, now = Date.now()): Promise<ResearchChild> {
  let child = await load(owner, id);
  if (!child) throw new ResearchChildError('Unknown research child.', 404);
  if (child.status === 'done' || child.status === 'cancelled' || child.status === 'failed') return child;
  if (!(await parentCurrent(child, probe))) return save({ ...child, status: 'cancelled', detail: 'The parent run is no longer live.' }, child.updatedAt);
  if (now >= child.budget.deadlineAt) return save({ ...child, status: 'expired', detail: 'The research budget elapsed before completion.' }, child.updatedAt);
  child = await save({ ...child, status: 'running', attempts: child.attempts + 1 }, child.updatedAt);
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), Math.max(1, child.budget.deadlineAt - now));
  try {
    const results = await adapter(child.publicQuery, controller.signal);
    const evidence: PublicEvidence[] = results.filter(result => /^https:\/\//i.test(result.url)).slice(0, child.budget.maxCitations).map(result => ({ title: String(result.title || new URL(result.url).hostname).slice(0, 160), url: result.url, snippet: String(result.content || '').replace(/\s+/g, ' ').slice(0, RESEARCH_CHILD_LIMITS.maxSnippetChars), fetchedAt: Date.now() }));
    if (!(await parentCurrent(child, probe))) return save({ ...child, status: 'cancelled', detail: 'The parent run changed during research.' }, child.updatedAt);
    return save({ ...child, status: 'done', evidence }, child.updatedAt);
  } catch (error) {
    const expired = controller.signal.aborted || Date.now() >= child.budget.deadlineAt;
    return save({ ...child, status: expired ? 'expired' : 'failed', detail: expired ? 'The research budget elapsed.' : 'Public research was unavailable.' }, child.updatedAt);
  } finally { clearTimeout(timer); }
}

export async function cancelResearchChild(owner: string, id: string, reason = 'Cancelled by the parent run.') {
  const child = await load(owner, id);
  if (!child) return null;
  if (child.status === 'done' || child.status === 'cancelled' || child.status === 'failed') return child;
  return save({ ...child, status: 'cancelled', detail: reason }, child.updatedAt);
}
export async function cancelChildrenOf(owner: string, parentRunId: string) {
  const rows = (await db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.parentRunId')=?").bind(owner, KIND, parentRunId).all()).results as unknown as Row[];
  return Promise.all(rows.map(row => cancelResearchChild(owner, row.id)));
}
/** Typed join: evidence is readable only from a `done` child whose parent fence is still current. */
export async function joinResearchChild(owner: string, id: string, probe: ParentProbe): Promise<{ status: 'ok'; evidence: PublicEvidence[] } | { status: 'unavailable'; reason: string }> {
  const child = await load(owner, id);
  if (!child) return { status: 'unavailable', reason: 'Unknown research child.' };
  if (!(await parentCurrent(child, probe))) return { status: 'unavailable', reason: 'The parent run is no longer live.' };
  if (child.status !== 'done') return { status: 'unavailable', reason: child.detail || `Research is ${child.status}.` };
  return { status: 'ok', evidence: child.evidence };
}
export async function getResearchChild(owner: string, id: string) { return load(owner, id); }
export function childrenData(children: ResearchChild[]): Data[] { return children.map(child => ({ id: child.id, status: child.status, operation: child.operation })); }
