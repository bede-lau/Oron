import { db, type Data } from './store';
import { currentPrivacyRevision } from './workflow-store';
import { requestedActionKinds, sha256Hex } from './workflow-contracts';
import { COMPOSITION_LIMITS, type CompositionChild, type CompositionOperation, type CompositionParent } from './composition-contracts';
import { compositionEvidenceProviders, type CompositionIntent, type CompositionLane } from './integration-admission';

const PARENT_KIND = 'composition-parent', CHILD_KIND = 'composition-child';
const PRIVACY_SQL = "COALESCE((SELECT json_extract(pr.data,'$.revision') FROM records pr WHERE pr.owner=? AND pr.kind='privacy-revision' LIMIT 1),0)";
const HEAD_SQL = "COALESCE((SELECT hm.id FROM records hm WHERE hm.owner=? AND hm.kind='message' AND json_extract(hm.data,'$.conversationId')=? ORDER BY hm.created_at DESC,hm.id DESC LIMIT 1),'')";
type Row = { id: string; data: string; created_at: number; updated_at: number };
const parse = <T>(row: Row | null): (T & { createdAt: number; updatedAt: number }) | null => row ? { ...(JSON.parse(row.data) as T), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at } : null;
const row = (owner: string, kind: string, id: string) => db().prepare('SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, kind, id).first<Row>();
const operations: Record<CompositionLane, CompositionOperation> = { calendar: 'calendar.read', gmail: 'gmail.read', drive: 'drive.read', notion: 'notion.read', github: 'github.read', vault: 'vault.read', vault_export: 'vault.export', private_reads: 'private.reads', public_research: 'public.research', browser_form: 'browser.form.prepare', action_email: 'action.email.draft', action_calendar: 'action.calendar.draft', action_task: 'action.task.draft', action_notion: 'action.notion.draft', action_batch_a: 'action.batch', action_batch_b: 'action.batch', inbox_whatsapp: 'inbox.whatsapp.reply', inbox_telegram_business: 'inbox.telegram_business.reply' };
const clean = (value: Data) => { const out = { ...value }; delete out.id; delete out.createdAt; delete out.updatedAt; return out; };

export async function compositionParent(owner: string, id: string) { return parse<CompositionParent>(await row(owner, PARENT_KIND, id)); }
export async function compositionChildren(owner: string, parentId: string) {
  const found = await db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.parentId')=? ORDER BY created_at,id").bind(owner, CHILD_KIND, parentId).all<Row>();
  return (found.results || []).map(item => parse<CompositionChild>(item)!).filter(Boolean);
}

/** Insert the parent and every child in one D1 batch: the aggregate reservation precedes any claim. */
export async function reserveComposition(owner: string, input: { conversationId: string; intent: CompositionIntent; head: string | null; /** Stable transport/workflow key; retries must supply the same value. */ requestId?: string | null; selectedSourceIds?: string[] | null; deadlineMs?: number; now?: number }) {
  const now = input.now ?? Date.now(), deadlineMs = Math.min(Math.max(1_000, input.deadlineMs ?? COMPOSITION_LIMITS.defaultDeadlineMs), COMPOSITION_LIMITS.maxDeadlineMs);
  // Text alone is never an idempotency key: a later owner message can have
  // identical words but must obtain fresh reads and review records.  Durable
  // transport/workflow requests carry a stable key across retries.  Direct
  // calls without one are bound to the current conversation head, which is
  // replaced by the acknowledgement before the next owner request.
  const requestIdentity = input.requestId?.trim() ? `request:${input.requestId.trim()}` : `head:${input.head ?? ''}`;
  const requestHash = await sha256Hex(`${input.conversationId}\u0000${requestIdentity}\u0000${input.intent.request}`);
  const id = `cmp-${await sha256Hex(`${owner}\u0000${requestHash}`)}`;
  const privacyRevision = await currentPrivacyRevision(owner);
  const existing = await compositionParent(owner, id);
  if (existing) {
    if (existing.requestHash !== requestHash || existing.conversationId !== input.conversationId) throw new Error('This composed request belongs to a different conversation.');
    return { parent: existing, created: false };
  }
  const lanes = input.intent.lanes;
  const actionDrafts = lanes.filter(lane => lane.startsWith('action_')).reduce((total, lane) => total + (lane === 'action_batch_a' || lane === 'action_batch_b' ? 2 : 1), 0);
  const writes = lanes.filter(lane => lane === 'browser_form' || lane === 'vault_export' || lane.startsWith('action_') || lane.startsWith('inbox_')).reduce((total, lane) => total + (lane === 'browser_form' ? 2 : lane === 'action_batch_a' || lane === 'action_batch_b' ? 2 : 1), 0);
  if (lanes.length < 2 || lanes.length > COMPOSITION_LIMITS.maxChildren || writes > COMPOSITION_LIMITS.maxWriteOperations || actionDrafts > COMPOSITION_LIMITS.maxActionDrafts) throw new Error('The composed request exceeds its fixed budget.');
  const scopes = Object.fromEntries(lanes.map(lane => [lane, lane === 'public_research' ? input.intent.publicQuery || '' : String(input.intent.scopes[lane] || '').slice(0, COMPOSITION_LIMITS.maxScopeChars)]));
  const children:CompositionChild[] = await Promise.all(lanes.map(async lane => {
    const scope = scopes[lane]!;
    const scopeHash = await sha256Hex(scope);
    const childId = `cmpchild-${await sha256Hex(`${id}\u0000${lane}\u0000${scopeHash}`)}`;
    const writeOperations = lane === 'browser_form' || lane === 'vault_export' || lane.startsWith('action_') || lane.startsWith('inbox_') ? (lane === 'browser_form' ? 2 : lane === 'action_batch_a' || lane === 'action_batch_b' ? 2 : 1) : 0;
    const invocationCost = lane === 'private_reads' ? 6 : lane === 'action_batch_a' || lane === 'action_batch_b' ? 2 : 1;
    const substeps = lane === 'private_reads' ? (Object.entries(input.intent.privateScopes || {}) as Array<[Extract<CompositionLane, 'calendar' | 'gmail' | 'drive' | 'notion' | 'github' | 'vault'>, string]>).map(([provider, providerScope]) => ({ id: `${childId}:${provider}`, lane: provider, scope: String(providerScope).slice(0, COMPOSITION_LIMITS.maxScopeChars), status: 'queued' as const, invocations: 0 })) : undefined;
    return { id: childId, owner, parentId: id, parentFence: 0, operation: operations[lane], lane, scope, scopeHash, deadlineAt: now + deadlineMs, idempotencyKey: `composition:${id}:${lane}:${scopeHash}`, dependsOn: [] as string[], status: 'queued' as const, ...(substeps?.length ? { substeps } : {}), invocations: 0, invocationCost, writeOperations, evidence: [], sourceRevisions: [], receiptRefs: [], createdAt: now, updatedAt: now };
  }));
  // A consumer joins only evidence it names.  In particular, literal actions
  // and exports remain independent when one unrelated private reader fails.
  const providerLanes = ['calendar', 'gmail', 'drive', 'notion', 'github', 'vault', 'public_research'];
  const byLane = new Map(children.map(child => [child.lane, child]));
  for (const child of children) if (child.lane === 'browser_form' || child.lane.startsWith('action_')) {
    // Only a grouped action represents several member scopes.  A literal
    // action must select evidence from its own scope even when no grouping
    // metadata is present.
    const batchOffset=child.lane==='action_batch_b'?2:0;
    type ActionLane=keyof NonNullable<CompositionIntent['actionScopes']>;
    const requestedMembers=requestedActionKinds(input.intent.request).map(kind=>`action_${kind}` as ActionLane).slice(batchOffset,batchOffset+2);
    const batchMembers=requestedMembers.length?requestedMembers:(batchOffset?['action_task','action_notion']:['action_email','action_calendar']) as ActionLane[];
    const actionScopes = child.lane === 'action_batch_a' || child.lane === 'action_batch_b' ? batchMembers.map(lane=>input.intent.actionScopes?.[lane]||input.intent.scopes[lane]||child.scope) : [child.scope];
    const available = providerLanes.filter(provider => provider === 'public_research' ? !!byLane.get('public_research') : !!(byLane.get(provider as CompositionLane) || byLane.get('private_reads')));
    const selected = [...new Set(actionScopes.flatMap(scope => compositionEvidenceProviders(scope, available)))];
    child.evidenceProviders = selected;
    child.dependsOn = [...new Set(selected.map(provider => provider === 'public_research' ? byLane.get('public_research')?.id : (byLane.get(provider as CompositionLane) || byLane.get('private_reads'))?.id).filter((id): id is string => !!id))];
  }
  const selectedSourceIds = input.selectedSourceIds ? [...new Set(input.selectedSourceIds)].sort() : null;
  const parent: CompositionParent = { id, owner, conversationId: input.conversationId, requestHash, request: input.intent.request, intent: input.intent, head: input.head, selectedSourceIds, privacyRevision, status: 'planned', lease: { fence: 0, until: 0 }, cancelled: false, budget: { reservedChildren: children.length, reservedInvocations: children.reduce((total, child) => total + child.invocationCost, 0), reservedWrites: writes, invocations: 0, writes: 0 }, childIds: children.map(child => child.id), createdAt: now, updatedAt: now };
  const batch = [db().prepare("INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,'composition-parent',?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='conversation' AND id=?) ON CONFLICT(id) DO NOTHING").bind(id, owner, JSON.stringify(clean(parent)), now, now, owner, input.conversationId), ...children.map(child => db().prepare("INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,'composition-child',?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='composition-parent' AND id=?) ON CONFLICT(id) DO NOTHING").bind(child.id, owner, JSON.stringify(clean(child)), now, now, owner, id))];
  await db().batch(batch);
  const stored = await compositionParent(owner, id); if (!stored) throw new Error('The composed request could not be reserved.');
  return { parent: stored, created: true };
}

export async function claimComposition(owner: string, id: string, now = Date.now()) {
  const parent = await compositionParent(owner, id); if (!parent || parent.cancelled || ['cancelled', 'stale', 'succeeded', 'failed'].includes(parent.status)) return null;
  // A live runner owns the parent exclusively. Approval waits deliberately set
  // lease.until to zero, so a later explicit advance obtains a fresh fence.
  if (parent.status === 'running' && parent.lease.until > now) return null;
  const updatedAt = Math.max(now, parent.updatedAt + 1), fence = parent.lease.fence + 1, until = now + COMPOSITION_LIMITS.defaultDeadlineMs;
  const updated = await db().prepare(`UPDATE records SET data=json_set(data,'$.lease.fence',?,'$.lease.until',?,'$.status','running'),updated_at=? WHERE owner=? AND kind='composition-parent' AND id=? AND updated_at=? AND json_extract(data,'$.cancelled')=0 AND (json_extract(data,'$.status')='awaiting_approval' OR json_extract(data,'$.lease.until')<=?) AND json_extract(data,'$.privacyRevision')=? AND ${PRIVACY_SQL}=? AND ${HEAD_SQL}=?`).bind(fence, until, updatedAt, owner, id, parent.updatedAt, now, parent.privacyRevision, owner, parent.privacyRevision, owner, parent.conversationId, parent.head ?? '').run();
  if (!updated.meta.changes || await currentPrivacyRevision(owner) !== parent.privacyRevision) return null;
  return compositionParent(owner, id);
}

/** Bind a resumable parent to the assistant acknowledgement it caused.  A later
 * human turn still changes the conversation head and fences the parent. */
export async function rebindCompositionHead(owner: string, id: string, expectedHead: string | null, assistantMessageId: string) {
  const parent = await compositionParent(owner, id);
  if (!parent || parent.cancelled || parent.head !== expectedHead || !assistantMessageId) return null;
  const now = Math.max(Date.now(), parent.updatedAt + 1);
  const changed = await db().prepare(`UPDATE records SET data=json_set(data,'$.head',?),updated_at=? WHERE owner=? AND kind='composition-parent' AND id=? AND updated_at=? AND COALESCE(json_extract(data,'$.head'),'')=? AND json_extract(data,'$.cancelled')=0 AND ${HEAD_SQL}=?`).bind(assistantMessageId, now, owner, id, parent.updatedAt, expectedHead ?? '', owner, parent.conversationId, assistantMessageId).run();
  return changed.meta.changes ? compositionParent(owner, id) : null;
}

export async function saveCompositionChild(owner: string, child: CompositionChild, expectedUpdatedAt: number) {
  const now = Math.max(Date.now(), expectedUpdatedAt + 1);
  // The parent, privacy, conversation head and every cited source are checked
  // in this same write. A late adapter result therefore cannot become joined
  // evidence after any one of those guards has changed.
  const change = await db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='composition-child' AND id=? AND updated_at=? AND EXISTS (SELECT 1 FROM records p WHERE p.owner=? AND p.kind='composition-parent' AND p.id=? AND json_extract(p.data,'$.cancelled')=0 AND json_extract(p.data,'$.lease.fence')=? AND json_extract(p.data,'$.lease.until')>? AND json_extract(p.data,'$.privacyRevision')=${PRIVACY_SQL} AND COALESCE((SELECT hm.id FROM records hm WHERE hm.owner=p.owner AND hm.kind='message' AND json_extract(hm.data,'$.conversationId')=json_extract(p.data,'$.conversationId') ORDER BY hm.created_at DESC,hm.id DESC LIMIT 1),'')=COALESCE(json_extract(p.data,'$.head'),'')) AND NOT EXISTS (SELECT 1 FROM json_each(?) ref LEFT JOIN records source ON source.owner=? AND source.kind='source' AND source.id=json_extract(ref.value,'$.id') WHERE source.id IS NULL OR COALESCE(json_extract(source.data,'$.status'),'') NOT IN ('ready','stale') OR COALESCE(json_extract(source.data,'$.accessStatus'),'') IN ('revoked','denied','disconnected','forgotten') OR (json_extract(source.data,'$.expiresAt') IS NOT NULL AND CAST(json_extract(source.data,'$.expiresAt') AS REAL)<=?) OR COALESCE(json_extract(source.data,'$.revision'),json_extract(source.data,'$.syncedAt'),source.updated_at)<>json_extract(ref.value,'$.revision'))`).bind(JSON.stringify(clean(child)), now, owner, child.id, expectedUpdatedAt, owner, child.parentId, child.parentFence, now, owner, JSON.stringify(child.sourceRevisions || []), owner, now).run();
  return change.meta.changes ? { ...child, updatedAt: now } : null;
}

/** Atomic aggregate invocation reservation happens before a child can be claimed. */
export async function reserveCompositionInvocation(owner: string, parentId: string, fence: number, count = 1, now = Date.now()) {
  // This is an atomic counter, so parallel child claims must both be able to
  // reserve capacity. The CASE keeps updated_at strictly monotonic even when
  // two reservations land in the same clock millisecond.
  const changed = await db().prepare(`UPDATE records SET data=json_set(data,'$.budget.invocations',COALESCE(json_extract(data,'$.budget.invocations'),0)+?),updated_at=CASE WHEN updated_at>=? THEN updated_at+1 ELSE ? END WHERE owner=? AND kind='composition-parent' AND id=? AND json_extract(data,'$.cancelled')=0 AND json_extract(data,'$.lease.fence')=? AND json_extract(data,'$.lease.until')>? AND COALESCE(json_extract(data,'$.budget.invocations'),0)+?<=? AND json_extract(data,'$.privacyRevision')=${PRIVACY_SQL}`).bind(count, now, now, owner, parentId, fence, now, count, COMPOSITION_LIMITS.maxInvocations, owner).run();
  return changed.meta.changes > 0;
}
export async function reserveCompositionWrite(owner: string, parentId: string, fence: number, count = 1, now = Date.now()) {
  const changed = await db().prepare(`UPDATE records SET data=json_set(data,'$.budget.writes',COALESCE(json_extract(data,'$.budget.writes'),0)+?),updated_at=CASE WHEN updated_at>=? THEN updated_at+1 ELSE ? END WHERE owner=? AND kind='composition-parent' AND id=? AND json_extract(data,'$.cancelled')=0 AND json_extract(data,'$.lease.fence')=? AND json_extract(data,'$.lease.until')>? AND COALESCE(json_extract(data,'$.budget.writes'),0)+?<=? AND json_extract(data,'$.privacyRevision')=${PRIVACY_SQL}`).bind(count, now, now, owner, parentId, fence, now, count, COMPOSITION_LIMITS.maxWriteOperations, owner).run();
  return changed.meta.changes > 0;
}

export async function finishComposition(owner: string, id: string, fence: number, status: CompositionParent['status']) {
  const parent = await compositionParent(owner, id); if (!parent) return null;
  const now = Math.max(Date.now(), parent.updatedAt + 1);
  await db().prepare("UPDATE records SET data=json_set(data,'$.status',?,'$.lease.until',0),updated_at=? WHERE owner=? AND kind='composition-parent' AND id=? AND updated_at=? AND json_extract(data,'$.cancelled')=0 AND json_extract(data,'$.lease.fence')=? AND json_extract(data,'$.privacyRevision')=?").bind(status, now, owner, id, parent.updatedAt, fence, await currentPrivacyRevision(owner)).run();
  return compositionParent(owner, id);
}

export async function cancelComposition(owner: string, id: string) {
  const parent = await compositionParent(owner, id); if (!parent) return null;
  const now = Math.max(Date.now(), parent.updatedAt + 1);
  await db().batch([
    db().prepare("UPDATE records SET data=json_set(data,'$.cancelled',json('true'),'$.status','cancelled','$.lease.until',0,'$.lease.fence',COALESCE(json_extract(data,'$.lease.fence'),0)+1),updated_at=MAX(updated_at+1,?) WHERE owner=? AND kind='composition-parent' AND id=?").bind(now, owner, id),
    db().prepare("UPDATE records SET data=json_set(data,'$.status','cancelled'),updated_at=MAX(updated_at+1,?) WHERE owner=? AND kind='composition-child' AND json_extract(data,'$.parentId')=? AND json_extract(data,'$.status') IN ('queued','running','awaiting_approval','paused_unknown') AND EXISTS (SELECT 1 FROM records p WHERE p.owner=? AND p.kind='composition-parent' AND p.id=? AND json_extract(p.data,'$.cancelled')=1)").bind(now, owner, id,owner,id),
  ]);
  return compositionParent(owner, id);
}

/** Reused by action creation so a late planner cannot draft after this parent lost its fence. */
export function compositionLiveGuard(owner: string, id: string, fence: number) {
  return { sql: ` AND EXISTS (SELECT 1 FROM records p WHERE p.owner=? AND p.kind='composition-parent' AND p.id=? AND json_extract(p.data,'$.cancelled')=0 AND json_extract(p.data,'$.lease.fence')=? AND json_extract(p.data,'$.lease.until')>? AND json_extract(p.data,'$.privacyRevision')=${PRIVACY_SQL} AND COALESCE((SELECT hm.id FROM records hm WHERE hm.owner=p.owner AND hm.kind='message' AND json_extract(hm.data,'$.conversationId')=json_extract(p.data,'$.conversationId') ORDER BY hm.created_at DESC,hm.id DESC LIMIT 1),'')=COALESCE(json_extract(p.data,'$.head'),''))`, bindings: [owner, id, fence, Date.now(), owner] as (string | number)[] };
}
