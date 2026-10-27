import { env } from 'cloudflare:workers';
import type { Data, RecordItem } from './store';
import { entityKeys, evidenceCardFreshness, evidenceCardReadiness, extractCards, parseDateMention, quoteHash, temporalCardsEnabled, type EvidenceCard, type RelationFamily } from './evidence-cards';
import { memoryFencedIds } from './memory-index';
import { enqueueMemoryMaintenance } from './memory-maintenance';
import { scopeKnowledgeContext } from './knowledge';
import { filterEligibleAutoMemories } from './auto-memory';

/**
 * Pilot B planner (read-only). Derived cards only propose which canonical memories to read; every proposal is
 * rehydrated from `records`, checked at the card's exact revision and quote hash, fenced with the real
 * private-context guard (memory and memory-version references), and handed to the caller's unchanged
 * scope/eligibility chain. Budget: at most 2 canonical memory rows per turn plus their historical
 * `memory-version` rows (reported as canonicalRecordsRead, with sqlCalls). A bounded second hop expands
 * through the first hop's entities (alias/employer/location) over the derived cards only. Historical
 * revisions are read from canonical `memory-version` rows and pass their own source-scope and learned-anchor
 * eligibility before any old quote is emitted; they are reported as superseded/as-of, never current.
 * Unsupported as-of intervals are reported as unknown rather than substituted.
 */
export const PLANNER_LIMITS = { cards: 200, canonicalMemories: 2, hopKeys: 6, versions: 8, evidence: 6 } as const;
export type TemporalPlanMode = 'off' | 'cards' | 'cards-stale-fallback' | 'cards-empty' | 'cards-unavailable' | 'cards-error';
export type EvidenceStatus = 'current' | 'as-of' | 'superseded' | 'ambiguous' | 'unknown';
export type TemporalEvidence = { memoryId: string; title: string; relation: RelationFamily; subject: string; object: string; status: EvidenceStatus; asOf: number | null; validFrom: number | null; validTo: number | null; observedAt: number | null; supersededAt: number | null; quote: string; hop: 1 | 2; versionRef: { id: string; memoryId: string; createdAt: number } | null; note: string | null };
export type TemporalPlan = { mode: TemporalPlanMode; asOf: number | null; historical: boolean; memories: RecordItem[]; evidence: TemporalEvidence[]; canonicalReads: number; canonicalRecordsRead: number; sqlCalls: number; derivedReads: number; clarification: string | null; reason?: string; dropped: { revision: number; hash: number; fenced: number; ineligible: number } };
type Runtime = { DB?: D1Database };
const database = () => (env as unknown as Runtime).DB as D1Database;
const QUERY_STOP = new Set(['where','what','which','who','when','how','did','does','do','is','was','were','are','the','my','our','his','her','their','used','to','live','lives','living','work','works','working','as','of','in','on','at','for','and','or','a','an','back','then','before','now','currently','previously','formerly','earlier','still','tell','me','about','know','remember','located']);
const RELATION_HINTS: Array<[RegExp, RelationFamily]> = [[/\b(?:live|lives|lived|living|located|based|address|where)\b/i, 'located_at'], [/\b(?:work|works|worked|employer|job|company)\b/i, 'works_at'], [/\b(?:prefer|prefers|preferred|like|likes|favourite|favorite)\b/i, 'prefers'], [/\b(?:own|owns|owned|has|have)\b/i, 'owns'], [/\b(?:scheduled|meeting|appointment|when is|due)\b/i, 'scheduled'], [/\b(?:how much|how many|number|value|price|cost|rate)\b/i, 'value_of'], [/\b(?:aka|also known|alias|goes by|called)\b/i, 'alias_of']];
const AS_OF = /\b(?:as of|back in|during|at the time of|on|in|before|until|since)\s+((?:\d{1,2}\s+)?(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\s+(?:\d{1,2},?\s+)?\d{4}|\d{4}-\d{2}-\d{2})/i;
const HISTORICAL = /\b(?:used to|previously|formerly|earlier|before|back then|old|former|what was|where was|where did|what did|who was)\b/i;
const empty = (mode: TemporalPlanMode, asOf: number | null, historical: boolean, reason?: string): TemporalPlan => ({ mode, asOf, historical, memories: [], evidence: [], canonicalReads: 0, canonicalRecordsRead: 0, sqlCalls: 0, derivedReads: 0, clarification: null, ...(reason ? { reason } : {}), dropped: { revision: 0, hash: 0, fenced: 0, ineligible: 0 } });

export function parseTemporalIntent(query: string): { asOf: number | null; historical: boolean; keys: string[]; relations: RelationFamily[]; unsupportedDate: boolean } {
  const match = AS_OF.exec(query);
  const asOf = match ? parseDateMention(match[1]!) : null;
  return { asOf, historical: !!asOf || HISTORICAL.test(query), keys: entityKeys(query).filter(key => !QUERY_STOP.has(key) && !/^\d+$/.test(key)), relations: RELATION_HINTS.filter(([expression]) => expression.test(query)).map(([, relation]) => relation), unsupportedDate: !!match && asOf === null };
}
const toRecord = (id: string, data: Data, createdAt: number, updatedAt: number): RecordItem => ({ ...data, id, createdAt, updatedAt } as RecordItem);
const cardText = (record: RecordItem) => `${typeof record.title === 'string' ? record.title : ''}\n${typeof record.content === 'string' ? record.content : ''}`;
const observedAtOf = (record: RecordItem) => typeof record.learned?.observedAt === 'number' ? record.learned.observedAt : record.updatedAt;
const validAt = (card: { validFrom: number | null; validTo: number | null }, at: number) => (card.validFrom === null || card.validFrom <= at) && (card.validTo === null || card.validTo >= at);

type Options = { db?: D1Database; waitUntil?: (work: Promise<unknown>) => void; now?: number; sources?: Array<Data & { id: string }>; selectedSourceIds?: string[] };

export async function planTemporalEvidence(owner: string, query: string, options: Options = {}): Promise<TemporalPlan> {
  const intent = parseTemporalIntent(query);
  if (!temporalCardsEnabled()) return empty('off', intent.asOf, intent.historical);
  const db = options.db ?? database();
  const now = options.now ?? Date.now();
  if (!intent.keys.length) return empty('cards-empty', intent.asOf, intent.historical);
  try {
    const plan = empty('cards', intent.asOf, intent.historical);
    const ready = await evidenceCardReadiness(db); plan.sqlCalls++;
    if (!ready.ready) return { ...plan, mode: 'cards-unavailable', reason: ready.reason };
    const freshness = await evidenceCardFreshness(owner, db); plan.sqlCalls += 3; plan.derivedReads++;
    if (!freshness.fresh) {
      const work = enqueueMemoryMaintenance(owner, db).catch(() => undefined);
      if (options.waitUntil) { try { options.waitUntil(work); } catch { await work; } } else await work;
      return { ...plan, mode: 'cards-stale-fallback' };
    }
    const lookup = async (keys: string[]): Promise<EvidenceCard[]> => {
      if (!keys.length) return [];
      const rows = (await db.prepare(`SELECT id, data FROM records WHERE owner=? AND kind='evidence-card' AND json_extract(data,'$.relation')!='marker' AND EXISTS (SELECT 1 FROM json_each(json_extract(data,'$.keys')) k WHERE k.value IN (${keys.map(() => '?').join(',')})) LIMIT ?`).bind(owner, ...keys, PLANNER_LIMITS.cards).all<{ id: string; data: string }>()).results || [];
      plan.sqlCalls++; plan.derivedReads++;
      return rows.map(row => JSON.parse(row.data) as EvidenceCard).filter(card => card.relation !== 'marker' && card.span && card.quoteHash);
    };
    const keys = intent.keys.slice(0, 12);
    const score = (card: EvidenceCard, against: string[]) => card.keys.filter(key => against.includes(key)).length * 2 + (intent.relations.includes(card.relation) ? 3 : 0) + (card.relation === 'topic' ? -1 : 0);
    const hop1 = await lookup(keys);
    const byMemory = new Map<string, { card: EvidenceCard; score: number; hop: 1 | 2 }>();
    const consider = (card: EvidenceCard, s: number, hop: 1 | 2) => { const prior = byMemory.get(card.memoryId); if (s > 0 && (!prior || prior.score < s)) byMemory.set(card.memoryId, { card, score: s, hop }); };
    for (const card of hop1) consider(card, score(card, keys), 1);
    // Bounded second hop over derived cards only: the first hop's linked entities (alias, employer, place) become keys
    // when the query asks for something the first hop's relation does not answer (e.g. "where does Bede's employer sit").
    const wanted = intent.relations.filter(relation => ![...byMemory.values()].some(entry => entry.card.relation === relation));
    if (wanted.length && hop1.length) {
      const bridge = [...new Set(hop1.filter(card => ['alias_of', 'works_at', 'located_at', 'owns'].includes(card.relation)).flatMap(card => entityKeys(card.object)).filter(key => !keys.includes(key) && !QUERY_STOP.has(key)))].slice(0, PLANNER_LIMITS.hopKeys);
      for (const card of await lookup(bridge)) if (wanted.includes(card.relation)) consider(card, score(card, bridge) + 1, 2);
    }
    const chosen = [...byMemory.values()].sort((a, b) => b.score - a.score).slice(0, PLANNER_LIMITS.canonicalMemories);
    if (!chosen.length) return { ...plan, mode: 'cards-empty' };
    const ids = chosen.map(entry => entry.card.memoryId);
    const canonical = (await db.prepare(`SELECT id, data, created_at, updated_at FROM records WHERE owner=? AND kind='memory' AND id IN (${ids.map(() => '?').join(',')})`).bind(owner, ...ids).all<{ id: string; data: string; created_at: number; updated_at: number }>()).results || [];
    plan.sqlCalls++; plan.canonicalReads++; plan.canonicalRecordsRead += canonical.length;
    const memories = new Map(canonical.map(row => [row.id, toRecord(row.id, JSON.parse(row.data) as Data, Number(row.created_at), Number(row.updated_at))]));
    const versions = intent.historical ? ((await db.prepare(`SELECT id, data, created_at FROM records WHERE owner=? AND kind='memory-version' AND json_extract(data,'$.memoryId') IN (${ids.map(() => '?').join(',')}) ORDER BY created_at ASC LIMIT ?`).bind(owner, ...ids, PLANNER_LIMITS.versions).all<{ id: string; data: string; created_at: number }>()).results || []) : [];
    if (intent.historical) { plan.sqlCalls++; plan.canonicalReads++; plan.canonicalRecordsRead += versions.length; }
    const fenced = await memoryFencedIds(owner, [...ids.map(id => ({ kind: 'memory', id })), ...versions.map(version => ({ kind: 'memory-version', id: version.id }))], db); plan.sqlCalls++;
    // Historical snapshots pass source scope (access, revision, expiry, selected sources) and learned-anchor eligibility on
    // their OWN provenance, independently of the current root, before any old quote or object is produced.
    const snapshots = versions.filter(version => !fenced.has(version.id)).map(version => ({ version, record: toRecord(version.id, JSON.parse(version.data) as Data, Number((JSON.parse(version.data) as Data).createdAt ?? 0), Number(version.created_at)) }));
    const scopedSnapshots = options.sources ? new Set(scopeKnowledgeContext({ sources: options.sources as never[], memories: snapshots.map(entry => entry.record), wiki: [], history: [], sourceIds: options.selectedSourceIds, now }).memories.map(record => record.id)) : new Set(snapshots.map(entry => entry.record.id));
    const eligibleSnapshots = new Set((await filterEligibleAutoMemories(owner, snapshots.map(entry => entry.record).filter(record => scopedSnapshots.has(record.id)))).map(record => record.id));
    plan.dropped.ineligible += snapshots.length - eligibleSnapshots.size;
    const history = snapshots.filter(entry => eligibleSnapshots.has(entry.record.id));
    const valid: Array<{ card: EvidenceCard; memory: RecordItem; hop: 1 | 2 }> = [];
    for (const { card, hop } of chosen) {
      const memory = memories.get(card.memoryId);
      if (!memory) continue;
      if (fenced.has(memory.id)) { plan.dropped.fenced++; continue; }
      if (memory.updatedAt !== card.revision) { plan.dropped.revision++; continue; }
      if (await quoteHash(cardText(memory).slice(card.span.start, card.span.end)) !== card.quoteHash) { plan.dropped.hash++; continue; }
      valid.push({ card, memory, hop });
    }
    plan.memories = valid.map(entry => entry.memory);
    const seen = new Map<string, Set<string>>();
    for (const { card, memory, hop } of valid) {
      const text = cardText(memory);
      const quote = text.slice(card.span.start, card.span.end);
      const mine = history.filter(entry => (JSON.parse(entry.version.data) as Data).memoryId === memory.id);
      const base = { memoryId: memory.id, title: String(memory.title || ''), hop, versionRef: null as TemporalEvidence['versionRef'], note: null as string | null };
      let evidence: TemporalEvidence | null = null;
      if (intent.unsupportedDate) {
        evidence = { ...base, relation: card.relation, subject: card.subject, object: '', status: 'unknown', asOf: null, validFrom: card.validFrom, validTo: card.validTo, observedAt: observedAtOf(memory), supersededAt: null, quote: '', note: 'The date in the question is not a valid calendar date' };
      } else if (intent.asOf !== null) {
        // State at T: the first snapshot superseded after T (valid until its created_at), else the current row when it
        // already existed at T and its validity covers T. Anything else is unknown, never the current fact.
        const snapshot = mine.find(entry => Number(entry.version.created_at) > intent.asOf!);
        // Any revision superseded after T (even one that is fenced or ineligible) means the current row did not hold at T.
        const supersededAfter = versions.some(version => (JSON.parse(version.data) as Data).memoryId === memory.id && Number(version.created_at) > intent.asOf!);
        if (snapshot) evidence = await versionEvidence(memory, snapshot.version, card, intent.asOf, intent.relations, hop);
        else if (supersededAfter) evidence = { ...base, relation: card.relation, subject: card.subject, object: '', status: 'unknown', asOf: intent.asOf, validFrom: card.validFrom, validTo: card.validTo, observedAt: observedAtOf(memory), supersededAt: null, quote: '', note: 'An earlier revision covered the asked date but is no longer available' };
        else if (memory.createdAt <= intent.asOf && memory.updatedAt <= intent.asOf && observedAtOf(memory) <= intent.asOf && validAt(card, intent.asOf)) evidence = { ...base, relation: card.relation, subject: card.subject, object: card.object, status: 'as-of', asOf: intent.asOf, validFrom: card.validFrom, validTo: card.validTo, observedAt: observedAtOf(memory), supersededAt: null, quote };
        else if (memory.createdAt <= intent.asOf && card.validFrom !== null && validAt(card, intent.asOf)) evidence = { ...base, relation: card.relation, subject: card.subject, object: card.object, status: 'as-of', asOf: intent.asOf, validFrom: card.validFrom, validTo: card.validTo, observedAt: observedAtOf(memory), supersededAt: null, quote, note: 'Observed after the asked date; valid-time covers it' };
        else evidence = { ...base, relation: card.relation, subject: card.subject, object: '', status: 'unknown', asOf: intent.asOf, validFrom: card.validFrom, validTo: card.validTo, observedAt: observedAtOf(memory), supersededAt: null, quote: '', note: memory.updatedAt > intent.asOf ? 'The current revision was written after the asked date and no earlier revision is available' : 'No evidence covers the asked date' };
      } else if (intent.historical && mine.length) {
        evidence = await versionEvidence(memory, mine[mine.length - 1]!.version, card, null, intent.relations, hop);
      }
      if (!evidence) {
        const future = card.validFrom !== null && card.validFrom > now, ended = card.validTo !== null && card.validTo < now;
        evidence = { ...base, relation: card.relation, subject: card.subject, object: card.object, status: future ? 'unknown' : ended ? 'superseded' : 'current', asOf: null, validFrom: card.validFrom, validTo: card.validTo, observedAt: observedAtOf(memory), supersededAt: ended ? card.validTo : null, quote, note: future ? 'Stated to apply from a future date; not current yet' : null };
      }
      if (evidence.status !== 'unknown') {
        const slot = `${evidence.relation}|${evidence.subject.toLocaleLowerCase()}|${evidence.status}`;
        const objects = seen.get(slot) ?? new Set<string>();
        objects.add(evidence.object.toLocaleLowerCase()); seen.set(slot, objects);
        if (objects.size > 1) { evidence.status = 'ambiguous'; plan.clarification = plan.clarification ?? `Two memories give different ${evidence.relation.replace('_', ' ')} facts for ${evidence.subject}; ask which one applies`; for (const other of plan.evidence) if (`${other.relation}|${other.subject.toLocaleLowerCase()}|${other.status}` === slot) other.status = 'ambiguous'; }
      }
      if (plan.evidence.length < PLANNER_LIMITS.evidence) plan.evidence.push(evidence);
    }
    return plan;
  } catch {
    return empty('cards-error', intent.asOf, intent.historical);
  }
}

async function versionEvidence(memory: RecordItem, version: { id: string; data: string; created_at: number }, card: EvidenceCard, asOf: number | null, relations: RelationFamily[], hop: 1 | 2): Promise<TemporalEvidence | null> {
  const data = JSON.parse(version.data) as Data;
  const record = toRecord(memory.id, data, Number(data.createdAt ?? memory.createdAt), Number(version.created_at));
  const observedAt = typeof data.learned?.observedAt === 'number' ? data.learned.observedAt : null;
  const cards = await extractCards(record, 0);
  const match = cards.find(candidate => candidate.relation === card.relation && candidate.subject.toLocaleLowerCase() === card.subject.toLocaleLowerCase()) ?? cards.find(candidate => relations.includes(candidate.relation)) ?? null;
  const base = { memoryId: memory.id, title: String(data.title || memory.title || ''), relation: match?.relation ?? card.relation, subject: match?.subject ?? card.subject, hop, versionRef: { id: version.id, memoryId: memory.id, createdAt: Number(version.created_at) }, supersededAt: Number(version.created_at) };
  if (!match) return { ...base, object: '', status: 'unknown', asOf, validFrom: null, validTo: null, observedAt, quote: '', note: 'The earlier revision does not state this relation' };
  if (asOf !== null && ((observedAt !== null && observedAt > asOf) || !validAt(match, asOf))) return { ...base, object: '', status: 'unknown', asOf, validFrom: match.validFrom, validTo: match.validTo, observedAt, quote: '', note: observedAt !== null && observedAt > asOf ? 'The earlier revision was observed after the asked date' : 'The earlier revision\'s stated validity does not cover the asked date' };
  const text = cardText(record);
  return { ...base, object: match.object, status: asOf === null ? 'superseded' : 'as-of', asOf, validFrom: match.validFrom, validTo: match.validTo, observedAt, quote: text.slice(match.span.start, match.span.end), note: null };
}

/** Drops cards whose canonical memory no longer exists at the card's revision; appended to the same batch as lifecycle deletes. */
export function evidenceCardSweepStatement(db: D1Database, owner: string): D1PreparedStatement {
  return db.prepare("DELETE FROM records WHERE owner=? AND kind='evidence-card' AND NOT EXISTS (SELECT 1 FROM records m WHERE m.owner=records.owner AND m.kind='memory' AND m.id=json_extract(records.data,'$.memoryId') AND m.updated_at=json_extract(records.data,'$.revision'))").bind(owner);
}
