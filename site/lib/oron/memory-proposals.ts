import { proposalLineageGuard, type MemoryProposalReference } from './memory-proposal-guards.ts';
import type { Data } from './store.ts';

type Row = { id: string; owner: string; kind: string; data: string; created_at: number; updated_at: number };
export type MemoryProposal = {
  id: string; outcomeId: string; messageId: string; conversationId: string; title: string; content: string;
  memoryId?: string; before?: { title: string; content: string }; status: 'pending' | 'approved' | 'rejected' | 'stale';
  createdAt: number; sourceIds: string[]; sourceRevisions: { id: string; revision: string | number; expiresAt?: number | null }[];
  memoryIds: string[]; wikiIds: string[]; outcomeIds: string[];
  unscopedContext?: boolean;
  anchorUpdatedAt: { outcome: number; message: number; conversation: number; memory?: number };
  lineageFingerprint: string;
  approvedMemoryId?: string;
  updatedAt?: number;
};
export class MemoryProposalConflict extends TypeError {
  readonly status = 409;
}

// Keep SQLite/D1's original JSON text: json_set can serialize 2.0 where JS emits 2.
const rowSnapshots = new WeakMap<object, string>();
function asRecord(row: Row | null): (Data & { id: string; createdAt: number; updatedAt: number }) | null {
  if (!row) return null;
  const record = { ...JSON.parse(row.data), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at };
  rowSnapshots.set(record, row.data);
  return record;
}
function boundedText(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new TypeError(`${label} must be nonempty and at most ${max} characters.`);
  return value;
}
function strings(...values: unknown[]): string[] {
  const result: string[] = [];
  for (const value of values) {
    if (value === undefined) continue;
    if (!Array.isArray(value)) throw new TypeError('Provenance references must be arrays of record IDs.');
    for (const item of value) {
      if (typeof item !== 'string' || !item.trim() || item.length > 200) throw new TypeError('A provenance record ID is invalid.');
      result.push(item);
    }
  }
  return [...new Set(result)];
}
function refs(items: Array<{ kind: string; value: Data }>): MemoryProposalReference[] {
  return items.map(({ kind, value }) => {
    const snapshot = rowSnapshots.get(value);
    if (snapshot === undefined) throw new TypeError('A provenance row snapshot is unavailable.');
    return { kind, id: String(value.id), data: snapshot };
  });
}
function revisions(sources: Data[]): { id: string; revision: string | number; expiresAt?: number | null }[] {
  return sources.map(source => ({ id: String(source.id), revision: source.revision ?? source.syncedAt ?? source.updatedAt, ...(source.expiresAt == null ? {} : { expiresAt: source.expiresAt }) }));
}
function earliestExpiry(...values: Array<number | null | undefined>): number | undefined {
  const finite = values.filter((value): value is number => value !== undefined && value !== null);
  return finite.length ? Math.min(...finite) : undefined;
}
function digest(value: string) {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)).then(bytes => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join(''));
}
async function lineageFingerprint(context: { sources: Data[]; memoryRecords: Data[]; wikiRecords: Data[]; outcomeRecords: Data[]; message: Data }) {
  const entries = [
    ...context.sources.map(value => ({ kind: 'source', value })),
    ...context.memoryRecords.map(value => ({ kind: 'memory', value })),
    ...context.wikiRecords.map(value => ({ kind: 'wiki-page', value })),
    ...context.outcomeRecords.map(value => ({ kind: 'task-outcome', value })),
    { kind: 'message', value: context.message },
  ].map(({ kind, value }) => {
    const data = { ...value }; delete data.id; delete data.createdAt; delete data.updatedAt;
    return { kind, id: String(value.id), data };
  }).sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  return digest(JSON.stringify(entries));
}

export function memoryProposalStore(database: D1Database) {
  async function row(owner: string, kind: string, id: string) {
    return database.prepare('SELECT * FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, kind, id).first<Row>();
  }
  async function get(owner: string, kind: string, id: string) { return asRecord(await row(owner, kind, id)); }
  async function load(owner: string, id: string) {
    return asRecord(await row(owner, 'memory-proposal', id)) as MemoryProposal | null;
  }
  async function lineage(owner: string, outcome: Data, message: Data, conversation: Data, target?: Data) {
    const sourceReferences = (record: Data) => {
      const meta = record.meta;
      if (meta !== undefined && (!meta || typeof meta !== 'object' || Array.isArray(meta))) throw new TypeError('Source provenance metadata is invalid.');
      const revisions = record.sourceRevisions;
      if (revisions !== undefined && !Array.isArray(revisions)) throw new TypeError('Source revisions must be an array.');
      const refs: Data[] = [];
      for (const reference of revisions || []) {
        if (!reference || typeof reference !== 'object' || Array.isArray(reference) || typeof reference.id !== 'string' || !reference.id.trim() || reference.id.length > 200) throw new TypeError('A source revision reference is invalid.');
        const revision = reference.revision ?? reference.syncedAt;
        if ((typeof revision !== 'string' && typeof revision !== 'number') || (typeof revision === 'string' && !revision) || (typeof revision === 'number' && !Number.isFinite(revision))) throw new TypeError('A source reference must include a comparable revision.');
        if (reference.expiresAt !== undefined && reference.expiresAt !== null && (typeof reference.expiresAt !== 'number' || !Number.isFinite(reference.expiresAt))) throw new TypeError('A source reference expiry is invalid.');
        refs.push(reference);
      }
      const ids = strings(record.sourceIds, record.contextSourceIds, meta?.sourceIds, refs.map(reference => reference.id));
      const revisionIds = new Set(refs.map(reference => reference.id));
      if (ids.some(id => !revisionIds.has(id))) throw new TypeError('A source reference is missing a comparable revision.');
      return { ids, refs };
    };
    const requireComplete = (record: Data, label: string, allowEmptyUserMemory = false) => {
      if (allowEmptyUserMemory && record.origin === 'user' && record.reviewed === true && !Array.isArray(record.sourceIds) && !Array.isArray(record.contextSourceIds) && !Array.isArray(record.meta?.sourceIds) && !Array.isArray(record.memoryIds) && !Array.isArray(record.wikiIds) && !Array.isArray(record.outcomeIds) && !Array.isArray(record.sourceRevisions)) return;
      if (!Array.isArray(record.sourceIds) || !Array.isArray(record.memoryIds) || !Array.isArray(record.wikiIds) || !Array.isArray(record.sourceRevisions)) throw new TypeError(`The ${label} has incomplete provenance and cannot support a memory correction.`);
      sourceReferences(record);
    };
    requireComplete(outcome, 'task outcome'); requireComplete(message, 'assistant message'); if (target) requireComplete(target, 'target memory', true);
    const sourceMap = new Map<string, Data>(), sourceRefs = new Map<string, Data>();
    const memoryMap = new Map<string, Data>(), wikiMap = new Map<string, Data>(), outcomeMap = new Map<string, Data>();
    const pending: Array<{ kind: 'memory' | 'wiki-page' | 'task-outcome'; id: string }> = [];
    // Legacy answers predate this marker and may have inherited attachments from earlier turns.
    // Treat a missing marker as mixed context instead of racing a separate conversation scan.
    let unscopedContext = message.role === 'assistant' && message.unscopedContext === undefined;
    const visit = (record: Data) => {
      if (record.unscopedContext === true || (Array.isArray(record.attachmentIds) && record.attachmentIds.length > 0) || (Array.isArray(record.attachments) && record.attachments.length > 0)) unscopedContext = true;
      const { ids, refs } = sourceReferences(record);
      for (const reference of refs) {
        const existing = sourceRefs.get(reference.id);
        const revision = reference.revision ?? reference.syncedAt;
        const priorRevision = existing?.revision ?? existing?.syncedAt;
        if (revision !== undefined && priorRevision !== undefined && String(revision) !== String(priorRevision)) throw new TypeError('A source revision changed within the saved lineage.');
        const expiresAt = earliestExpiry(existing?.expiresAt as number | null | undefined, reference.expiresAt as number | null | undefined);
        if (expiresAt !== undefined && expiresAt <= Date.now()) throw new TypeError('A source reference expired.');
        const merged = { ...(existing || reference) };
        if (revision !== undefined && priorRevision === undefined) merged.revision = reference.revision ?? reference.syncedAt;
        if (expiresAt === undefined) delete merged.expiresAt; else merged.expiresAt = expiresAt;
        sourceRefs.set(reference.id, merged);
      }
      for (const id of ids) if (!sourceRefs.has(id)) throw new TypeError('A source reference is missing a comparable revision.');
      for (const id of strings(record.memoryIds)) pending.push({ kind: 'memory', id });
      for (const id of strings(record.wikiIds)) pending.push({ kind: 'wiki-page', id });
      for (const id of strings(record.outcomeIds)) pending.push({ kind: 'task-outcome', id });
    };
    visit(outcome); visit(message); if (target) { memoryMap.set(target.id, target); visit(target); }
    outcomeMap.set(outcome.id, outcome);
    for (let cursor = 0; cursor < pending.length; cursor++) {
      const { kind, id: refId } = pending[cursor];
      const map = kind === 'memory' ? memoryMap : kind === 'wiki-page' ? wikiMap : outcomeMap;
      let record = map.get(refId);
      if (!record) {
        record = await get(owner, kind, refId) || undefined;
        if (!record) throw new TypeError(`A referenced ${kind} was removed.`);
        if (kind === 'task-outcome') requireComplete(record, 'task outcome lineage');
        else if (kind === 'memory') requireComplete(record, 'memory lineage', true);
        else sourceReferences(record);
        map.set(refId, record); visit(record);
      }
      // Source-free memories and wiki notes can enter general recall without saved-source lineage.
      // If they are named as dependencies of this answer, retain that scope restriction downstream.
      if ((kind === 'memory' || kind === 'wiki-page') && !sourceReferences(record).ids.length) unscopedContext = true;
    }
    const sourceExpiries = new Map<string, number | undefined>();
    for (const [id, reference] of sourceRefs) {
      const source = await get(owner, 'source', id);
      if (source?.expiresAt !== undefined && source.expiresAt !== null && (typeof source.expiresAt !== 'number' || !Number.isFinite(source.expiresAt))) throw new TypeError('A source expiry is invalid.');
      const expiresAt = earliestExpiry(reference.expiresAt as number | null | undefined, source?.expiresAt as number | null | undefined);
      if (!source || !['ready', 'stale'].includes(source.status) || ['revoked', 'denied', 'disconnected', 'forgotten'].includes(source.accessStatus) || (expiresAt !== undefined && expiresAt <= Date.now())) throw new TypeError('A referenced source was removed, changed or revoked.');
      const currentRevision = source.revision ?? source.syncedAt ?? source.updatedAt;
      const referenceRevision = reference.revision ?? reference.syncedAt;
      if (referenceRevision !== undefined && String(referenceRevision) !== String(currentRevision)) throw new TypeError('A source revision changed or was forgotten.');
      sourceExpiries.set(id, expiresAt);
      sourceMap.set(id, source);
    }
    const sourceIds = [...sourceMap.keys()].sort(), sourceRevisions = revisions([...sourceMap.values()]).map(reference => {
      const expiresAt = sourceExpiries.get(reference.id);
      if (expiresAt === undefined) delete reference.expiresAt; else reference.expiresAt = expiresAt;
      return reference;
    }).sort((a, b) => a.id.localeCompare(b.id));
    const memoryIds = [...memoryMap.keys()].sort(), wikiIds = [...wikiMap.keys()].sort(), outcomeIds = [...outcomeMap.keys()].sort();
    return { sourceIds, sourceRevisions, memoryIds, wikiIds, outcomeIds, unscopedContext, sources: [...sourceMap.values()], memoryRecords: [...memoryMap.values()], wikiRecords: [...wikiMap.values()], outcomeRecords: [...outcomeMap.values()], outcome, message, conversation, target };
  }
  async function list(owner: string) {
    const result = await database.prepare("SELECT * FROM records WHERE owner=? AND kind='memory-proposal' ORDER BY created_at DESC LIMIT 100").bind(owner).all<Row>();
    return (result.results || []).map(item => asRecord(item) as MemoryProposal);
  }
  async function create(owner: string, input: { outcomeId: string; title: string; content: string; memoryId?: string }) {
    if (typeof input?.outcomeId !== 'string' || !input.outcomeId.trim() || input.outcomeId.length > 200) throw new TypeError('An owner-owned task outcome is required.');
    if (input.memoryId !== undefined && (typeof input.memoryId !== 'string' || !input.memoryId.trim() || input.memoryId.length > 200)) throw new TypeError('The target memory ID is invalid.');
    const title = boundedText(input.title, 160, 'Title'), content = boundedText(input.content, 20000, 'Content');
    const outcome = await get(owner, 'task-outcome', input.outcomeId);
    if (!outcome || !['answered', 'success', 'corrected'].includes(outcome.result)) throw new TypeError('A successful task outcome for this owner is required.');
    const observed = outcome.observableResult && typeof outcome.observableResult === 'object' ? outcome.observableResult : {};
    const messageId = typeof observed.messageId === 'string' ? observed.messageId : typeof outcome.messageId === 'string' ? outcome.messageId : '';
    const conversationId = typeof outcome.conversationId === 'string' ? outcome.conversationId : '';
    if (!messageId || !conversationId) throw new TypeError('The outcome must reference its saved assistant message and conversation.');
    const message = await get(owner, 'message', messageId), conversation = await get(owner, 'conversation', conversationId);
    if (!message || message.role !== 'assistant' || message.conversationId !== conversationId || !conversation) throw new TypeError('The outcome message or conversation was removed or does not match.');
    const target = input.memoryId ? await get(owner, 'memory', input.memoryId) : undefined;
    if (input.memoryId && !target) throw new TypeError('The target memory was not found for this owner.');
    const context = await lineage(owner, outcome, message, conversation, target || undefined);
    const outcomeIds = context.outcomeIds;
    const fingerprint = await lineageFingerprint(context);
    const identity = await digest(JSON.stringify([owner, outcome.id, outcome.updatedAt, message.id, message.updatedAt, fingerprint, target?.id || '', target?.updatedAt ?? null, target ? [target.title ?? '', target.content ?? '', target.version ?? null] : null, title, content]));
    const id = `mp_${identity}`;
    const now = Date.now();
    const value: MemoryProposal = {
      id, outcomeId: outcome.id, messageId, conversationId, title, content, ...(target ? { memoryId: target.id, before: { title: String(target.title || ''), content: String(target.content || '') } } : {}),
      status: 'pending', createdAt: now, sourceIds: context.sourceIds, sourceRevisions: context.sourceRevisions,
      memoryIds: context.memoryIds, wikiIds: context.wikiIds, outcomeIds, unscopedContext: context.unscopedContext,
      anchorUpdatedAt: { outcome: outcome.updatedAt, message: message.updatedAt, conversation: conversation.updatedAt, ...(target ? { memory: target.updatedAt } : {}) }, lineageFingerprint: fingerprint,
    };
    const dependencies = refs([
      ...context.sources.map(value => ({ kind: 'source', value })), ...context.memoryRecords.map(value => ({ kind: 'memory', value })),
      ...context.wikiRecords.map(value => ({ kind: 'wiki-page', value })), ...context.outcomeRecords.map(value => ({ kind: 'task-outcome', value })), { kind: 'message', value: message },
      { kind: 'conversation', value: conversation }, ...(target ? [{ kind: 'memory', value: target }] : []),
    ]);
    const guard = proposalLineageGuard(dependencies, owner, context.sourceRevisions, now);
    const stored: Data = { ...value }; delete stored.id; delete stored.createdAt;
    await database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,'memory-proposal',?,?,? WHERE 1=1 ${guard.sql}
      ON CONFLICT(id) DO NOTHING`).bind(id, owner, JSON.stringify(stored), now, now, ...guard.bindings).run();
    const saved = await load(owner, id);
    if (!saved) throw new TypeError('Provenance changed or was forgotten during the operation.');
    return saved;
  }
  async function approve(owner: string, id: string) {
    const proposal = await load(owner, id);
    if (!proposal) throw new TypeError('Memory proposal not found.');
    if (proposal.status === 'approved') {
      const memory = proposal.approvedMemoryId ? await get(owner, 'memory', proposal.approvedMemoryId) : null;
      if (memory) return { proposal, memory };
      throw new TypeError('The approved memory was removed.');
    }
    if (proposal.status !== 'pending') throw new TypeError(proposal.status === 'stale' ? 'Proposal is stale and must be reviewed again.' : 'Proposal was already consumed.');
    const [outcome, message, conversation, target] = await Promise.all([
      get(owner, 'task-outcome', proposal.outcomeId), get(owner, 'message', proposal.messageId), get(owner, 'conversation', proposal.conversationId),
      proposal.memoryId ? get(owner, 'memory', proposal.memoryId) : Promise.resolve(undefined),
    ]);
    if (!outcome || !message || !conversation || (proposal.memoryId && !target) || outcome.updatedAt !== proposal.anchorUpdatedAt.outcome || message.updatedAt !== proposal.anchorUpdatedAt.message || (target && target.updatedAt !== proposal.anchorUpdatedAt.memory) || message.role !== 'assistant' || message.conversationId !== proposal.conversationId || outcome.conversationId !== proposal.conversationId || (outcome.observableResult?.messageId ?? outcome.messageId) !== proposal.messageId) {
      await database.prepare("UPDATE records SET data=json_set(data,'$.status','stale'),updated_at=? WHERE owner=? AND kind='memory-proposal' AND id=? AND json_extract(data,'$.status')='pending'").bind(Date.now(), owner, id).run();
      throw new MemoryProposalConflict('Proposal anchors or target changed; review a fresh correction.');
    }
    if (target && (String(target.title || '') !== proposal.before?.title || String(target.content || '') !== proposal.before?.content)) throw new MemoryProposalConflict('The target memory changed; review a fresh correction.');
    let context: Awaited<ReturnType<typeof lineage>>;
    try { context = await lineage(owner, outcome, message, conversation, target || undefined); }
    catch (error) {
      await database.prepare("UPDATE records SET data=json_set(data,'$.status','stale'),updated_at=? WHERE owner=? AND kind='memory-proposal' AND id=? AND json_extract(data,'$.status')='pending'").bind(Date.now(), owner, id).run();
      throw new MemoryProposalConflict(error instanceof Error ? error.message : 'Proposal provenance changed; review a fresh correction.');
    }
    if (JSON.stringify(context.sourceRevisions) !== JSON.stringify(proposal.sourceRevisions) || JSON.stringify(context.memoryIds) !== JSON.stringify(proposal.memoryIds) || JSON.stringify(context.wikiIds) !== JSON.stringify(proposal.wikiIds) || JSON.stringify(context.outcomeIds) !== JSON.stringify(proposal.outcomeIds)) {
      await database.prepare("UPDATE records SET data=json_set(data,'$.status','stale'),updated_at=? WHERE owner=? AND kind='memory-proposal' AND id=? AND json_extract(data,'$.status')='pending'").bind(Date.now(), owner, id).run();
      throw new MemoryProposalConflict('Proposal provenance changed; review a fresh correction.');
    }
    if (context.unscopedContext && proposal.unscopedContext !== true) {
      await database.prepare("UPDATE records SET data=json_set(data,'$.status','stale'),updated_at=? WHERE owner=? AND kind='memory-proposal' AND id=? AND json_extract(data,'$.status')='pending'").bind(Date.now(), owner, id).run();
      throw new MemoryProposalConflict('Proposal scope changed; review a fresh correction.');
    }
    const currentFingerprint = await lineageFingerprint(context);
    if (currentFingerprint !== proposal.lineageFingerprint) {
      await database.prepare("UPDATE records SET data=json_set(data,'$.status','stale'),updated_at=? WHERE owner=? AND kind='memory-proposal' AND id=? AND json_extract(data,'$.status')='pending'").bind(Date.now(), owner, id).run();
      throw new MemoryProposalConflict('A referenced source, memory, wiki note or outcome changed; review a fresh correction.');
    }
    const refsNow = refs([
      ...context.sources.map(value => ({ kind: 'source', value })), ...context.memoryRecords.map(value => ({ kind: 'memory', value })),
      ...context.wikiRecords.map(value => ({ kind: 'wiki-page', value })), ...context.outcomeRecords.map(value => ({ kind: 'task-outcome', value })), { kind: 'message', value: message },
      { kind: 'conversation', value: conversation }, { kind: 'memory-proposal', value: proposal }, ...(target ? [{ kind: 'memory', value: target }] : []),
    ]);
    const now = Date.now(), memoryId = target?.id || crypto.randomUUID(), previousVersion = target ? Math.max(1, Number(target.version) || 1) : 0, version = target ? previousVersion + 1 : 1;
    const memoryData: Data = {
      ...(target || {}), title: proposal.title, content: proposal.content, version, reviewed: true, reviewedAt: now,
      sourceIds: context.sourceIds, sourceRevisions: context.sourceRevisions, memoryIds: context.memoryIds.filter(ref => ref !== memoryId),
      wikiIds: context.wikiIds, outcomeIds: proposal.outcomeIds, unscopedContext: context.unscopedContext, status: 'active',
    };
    delete memoryData.id; delete memoryData.createdAt; delete memoryData.updatedAt;
    const versionData: Data = target
      ? { ...target, memoryId, version: previousVersion }
      : { memoryId, version, title: proposal.title, content: proposal.content, sourceIds: context.sourceIds, sourceRevisions: context.sourceRevisions, memoryIds: memoryData.memoryIds, wikiIds: context.wikiIds, outcomeIds: proposal.outcomeIds, unscopedContext: context.unscopedContext, reviewedAt: now };
    delete versionData.id; delete versionData.createdAt; delete versionData.updatedAt;
    const depGuard = proposalLineageGuard(refsNow, owner, context.sourceRevisions, now);
    const followupGuard = proposalLineageGuard(refsNow.filter(reference => !(target && reference.kind === 'memory' && reference.id === target.id)), owner, context.sourceRevisions, now);
    const targetFence = target ? ` AND NOT EXISTS (SELECT 1 FROM records tombstone WHERE tombstone.owner=? AND tombstone.kind='forget-tombstone' AND json_extract(tombstone.data,'$.targetKind')='memory' AND json_extract(tombstone.data,'$.targetId')=?)` : '';
    const targetFenceBindings = target ? [owner, target.id] : [];
    const versionId = crypto.randomUUID();
    const writeMemory = target
      ? database.prepare(`UPDATE records SET data=json_set(data,'$.title',?,'$.content',?,'$.version',?,'$.reviewed',json('true'),'$.reviewedAt',?,'$.sourceIds',json(?),'$.sourceRevisions',json(?),'$.memoryIds',json(?),'$.wikiIds',json(?),'$.outcomeIds',json(?),'$.unscopedContext',json(?),'$.status','active'),updated_at=?
        WHERE owner=? AND kind='memory' AND id=? AND updated_at=? AND json_extract(data,'$.title')=? AND json_extract(data,'$.content')=?
          AND EXISTS (SELECT 1 FROM records v WHERE v.owner=? AND v.kind='memory-version' AND v.id=? AND v.created_at=?) ${depGuard.sql}`)
        .bind(proposal.title, proposal.content, version, now, JSON.stringify(memoryData.sourceIds), JSON.stringify(memoryData.sourceRevisions), JSON.stringify(memoryData.memoryIds), JSON.stringify(memoryData.wikiIds), JSON.stringify(memoryData.outcomeIds), JSON.stringify(memoryData.unscopedContext), now, owner, memoryId, proposal.anchorUpdatedAt.memory, proposal.before?.title, proposal.before?.content, owner, versionId, now, ...depGuard.bindings)
      : database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'memory',?,?,? WHERE 1=1 ${depGuard.sql}`)
        .bind(memoryId, owner, JSON.stringify(memoryData), now, now, ...depGuard.bindings);
    const writeVersion = target
      ? database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
        SELECT ?,?,'memory-version',?,?,? WHERE EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=? AND m.updated_at=? AND json_extract(m.data,'$.title')=? AND json_extract(m.data,'$.content')=?) ${depGuard.sql}`)
        .bind(versionId, owner, JSON.stringify(versionData), now, now, owner, memoryId, proposal.anchorUpdatedAt.memory, proposal.before?.title, proposal.before?.content, ...depGuard.bindings)
      : database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
        SELECT ?,?,'memory-version',?,?,? WHERE EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=? AND m.updated_at=? AND json_extract(m.data,'$.version')=?) ${followupGuard.sql}${targetFence}`)
        .bind(versionId, owner, JSON.stringify(versionData), now, now, owner, memoryId, now, version, ...followupGuard.bindings, ...targetFenceBindings);
    const consume = database.prepare(`UPDATE records SET data=json_set(data,'$.status','approved','$.approvedMemoryId',?),updated_at=?
      WHERE owner=? AND kind='memory-proposal' AND id=? AND json_extract(data,'$.status')='pending' AND updated_at=?
        AND EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=? AND m.updated_at=? AND json_extract(m.data,'$.version')=?)
        AND EXISTS (SELECT 1 FROM records v WHERE v.owner=? AND v.kind='memory-version' AND v.id=? AND v.data ->> '$.memoryId'=? AND v.created_at=?) ${followupGuard.sql}${targetFence}`)
      .bind(memoryId, now, owner, id, proposal.updatedAt, owner, memoryId, now, version, owner, versionId, memoryId, now, ...followupGuard.bindings, ...targetFenceBindings);
    const results = await database.batch(target ? [writeVersion, writeMemory, consume] : [writeMemory, writeVersion, consume]);
    if (results.some(result => !result.meta.changes)) {
      await database.prepare("UPDATE records SET data=json_set(data,'$.status','stale'),updated_at=? WHERE owner=? AND kind='memory-proposal' AND id=? AND json_extract(data,'$.status')='pending'").bind(Date.now(), owner, id).run();
      throw new MemoryProposalConflict('Proposal, provenance or target changed or was forgotten during approval.');
    }
    const saved = await get(owner, 'memory', memoryId), approved = await load(owner, id);
    if (!saved || !approved) throw new TypeError('Approval could not be read after saving.');
    return { proposal: approved, memory: saved };
  }
  async function reject(owner: string, id: string) {
    const proposal = await load(owner, id);
    if (!proposal) throw new TypeError('Memory proposal not found.');
    if (proposal.status === 'rejected') return proposal;
    if (proposal.status !== 'pending') throw new TypeError('Proposal was already consumed.');
    const result = await database.prepare("UPDATE records SET data=json_set(data,'$.status','rejected'),updated_at=? WHERE owner=? AND kind='memory-proposal' AND id=? AND json_extract(data,'$.status')='pending'").bind(Date.now(), owner, id).run();
    if (!result.meta.changes) throw new TypeError('Proposal was already consumed.');
    return (await load(owner, id))!;
  }
  return { create, list, approve, reject };
}
