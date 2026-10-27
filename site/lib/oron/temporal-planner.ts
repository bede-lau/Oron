import { env } from 'cloudflare:workers';
import type { Data, RecordItem } from './store';
import { entityKeys, evidenceCardFreshness, extractCards, parseDateMention, quoteHash, temporalCardsEnabled, type EvidenceCard, type RelationFamily } from './evidence-cards';
import { memoryFencedIds } from './memory-index';
import { enqueueMemoryMaintenance } from './memory-maintenance';

/**
 * Pilot B planner (read-only). Derived cards only propose which canonical memories to read; every
 * proposal is rehydrated from `records`, checked at the card's exact revision and quote hash, fenced
 * with the real private-context guard (memory and memory-version references), and then handed to the
 * caller's unchanged scope/eligibility chain. At most two extra canonical reads per turn: one memory
 * hydration and, on temporal intent, one `memory-version` read. Historical revisions are read from
 * canonical `memory-version` rows, never reconstructed from cards, and are reported as superseded or
 * as-of facts, never as current ones.
 */
export const PLANNER_LIMITS = { cards: 200, memories: 8, versions: 40, evidence: 6 } as const;
export type TemporalPlanMode = 'off' | 'cards' | 'cards-stale-fallback' | 'cards-empty' | 'cards-error';
export type TemporalEvidence = { memoryId: string; title: string; relation: RelationFamily; subject: string; object: string; status: 'current' | 'as-of' | 'superseded' | 'ambiguous'; asOf: number | null; validFrom: number | null; validTo: number | null; supersededAt: number | null; quote: string };
export type TemporalPlan = { mode: TemporalPlanMode; asOf: number | null; historical: boolean; memories: RecordItem[]; evidence: TemporalEvidence[]; canonicalReads: number; derivedReads: number; clarification: string | null; dropped: { revision: number; hash: number; fenced: number } };
type Runtime = { DB?: D1Database };
const database = () => (env as unknown as Runtime).DB as D1Database;
const QUERY_STOP = new Set(['where','what','which','who','when','how','did','does','do','is','was','were','are','the','my','our','his','her','their','used','to','live','lives','living','work','works','working','as','of','in','on','at','for','and','or','a','an','back','then','before','now','currently','previously','formerly','earlier','still','tell','me','about','know','remember']);
const RELATION_HINTS: Array<[RegExp, RelationFamily]> = [[/\b(?:live|lives|lived|living|located|based|address|where)\b/i, 'located_at'], [/\b(?:work|works|worked|employer|job|company)\b/i, 'works_at'], [/\b(?:prefer|prefers|preferred|like|likes|favourite|favorite)\b/i, 'prefers'], [/\b(?:own|owns|owned|has|have)\b/i, 'owns'], [/\b(?:scheduled|meeting|appointment|when is|due)\b/i, 'scheduled'], [/\b(?:how much|how many|number|value|price|cost|rate)\b/i, 'value_of'], [/\b(?:aka|also known|alias|goes by|called)\b/i, 'alias_of']];
const AS_OF = /\b(?:as of|back in|during|at the time of|on|in|before|until|since)\s+((?:\d{1,2}\s+)?(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\s+(?:\d{1,2},?\s+)?\d{4}|\d{4}-\d{2}-\d{2})/i;
const HISTORICAL = /\b(?:used to|previously|formerly|earlier|before|back then|old|former|what was|where was|where did|what did|who was)\b/i;
const empty = (mode: TemporalPlanMode, asOf: number | null, historical: boolean): TemporalPlan => ({ mode, asOf, historical, memories: [], evidence: [], canonicalReads: 0, derivedReads: 0, clarification: null, dropped: { revision: 0, hash: 0, fenced: 0 } });

export function parseTemporalIntent(query: string): { asOf: number | null; historical: boolean; keys: string[]; relations: RelationFamily[] } {
  const match = AS_OF.exec(query);
  const asOf = match ? parseDateMention(match[1]!) : null;
  return { asOf, historical: !!asOf || HISTORICAL.test(query), keys: entityKeys(query).filter(key => !QUERY_STOP.has(key) && !/^\d+$/.test(key)), relations: RELATION_HINTS.filter(([expression]) => expression.test(query)).map(([, relation]) => relation) };
}
const toRecord = (id: string, data: Data, createdAt: number, updatedAt: number): RecordItem => ({ ...data, id, createdAt, updatedAt } as RecordItem);
const cardText = (record: RecordItem) => `${typeof record.title === 'string' ? record.title : ''}\n${typeof record.content === 'string' ? record.content : ''}`;

export async function planTemporalEvidence(owner: string, query: string, options: { db?: D1Database; waitUntil?: (work: Promise<unknown>) => void; now?: number } = {}): Promise<TemporalPlan> {
  const intent = parseTemporalIntent(query);
  if (!temporalCardsEnabled()) return empty('off', intent.asOf, intent.historical);
  const db = options.db ?? database();
  const now = options.now ?? Date.now();
  if (!intent.keys.length) return empty('cards-empty', intent.asOf, intent.historical);
  try {
    const plan = empty('cards', intent.asOf, intent.historical);
    const freshness = await evidenceCardFreshness(owner, db); plan.derivedReads++;
    if (!freshness.fresh) {
      const work = enqueueMemoryMaintenance(owner, db).catch(() => undefined);
      if (options.waitUntil) { try { options.waitUntil(work); } catch { await work; } } else await work;
      return { ...plan, mode: 'cards-stale-fallback' };
    }
    const keys = intent.keys.slice(0, 12);
    const rows = (await db.prepare(`SELECT id, data FROM records WHERE owner=? AND kind='evidence-card' AND json_extract(data,'$.relation')!='marker' AND EXISTS (SELECT 1 FROM json_each(json_extract(data,'$.keys')) k WHERE k.value IN (${keys.map(() => '?').join(',')})) LIMIT ?`).bind(owner, ...keys, PLANNER_LIMITS.cards).all<{ id: string; data: string }>()).results || []; plan.derivedReads++;
    const cards = rows.map(row => JSON.parse(row.data) as EvidenceCard).filter(card => card.relation !== 'marker' && card.span && card.quoteHash);
    const score = (card: EvidenceCard) => card.keys.filter(key => keys.includes(key)).length * 2 + (intent.relations.includes(card.relation) ? 3 : 0) + (card.relation === 'topic' ? -1 : 0);
    const byMemory = new Map<string, { card: EvidenceCard; score: number }>();
    for (const card of cards) { const s = score(card); const prior = byMemory.get(card.memoryId); if (s > 0 && (!prior || prior.score < s)) byMemory.set(card.memoryId, { card, score: s }); }
    const chosen = [...byMemory.values()].sort((a, b) => b.score - a.score).slice(0, PLANNER_LIMITS.memories);
    if (!chosen.length) return { ...plan, mode: 'cards-empty' };
    const ids = chosen.map(entry => entry.card.memoryId);
    const canonical = (await db.prepare(`SELECT id, data, created_at, updated_at FROM records WHERE owner=? AND kind='memory' AND id IN (${ids.map(() => '?').join(',')})`).bind(owner, ...ids).all<{ id: string; data: string; created_at: number; updated_at: number }>()).results || []; plan.canonicalReads++;
    const memories = new Map(canonical.map(row => [row.id, toRecord(row.id, JSON.parse(row.data) as Data, Number(row.created_at), Number(row.updated_at))]));
    const versions = intent.historical ? ((await db.prepare(`SELECT id, data, created_at FROM records WHERE owner=? AND kind='memory-version' AND json_extract(data,'$.memoryId') IN (${ids.map(() => '?').join(',')}) ORDER BY created_at ASC LIMIT ?`).bind(owner, ...ids, PLANNER_LIMITS.versions).all<{ id: string; data: string; created_at: number }>()).results || []) : [];
    if (intent.historical) plan.canonicalReads++;
    const fenced = await memoryFencedIds(owner, [...ids.map(id => ({ kind: 'memory', id })), ...versions.map(version => ({ kind: 'memory-version', id: version.id }))], db);
    const valid: Array<{ card: EvidenceCard; memory: RecordItem }> = [];
    for (const { card } of chosen) {
      const memory = memories.get(card.memoryId);
      if (!memory) continue;
      if (fenced.has(memory.id)) { plan.dropped.fenced++; continue; }
      if (memory.updatedAt !== card.revision) { plan.dropped.revision++; continue; }
      const text = cardText(memory);
      if (await quoteHash(text.slice(card.span.start, card.span.end)) !== card.quoteHash) { plan.dropped.hash++; continue; }
      valid.push({ card, memory });
    }
    plan.memories = valid.map(entry => entry.memory);
    const seen = new Map<string, Set<string>>();
    for (const { card, memory } of valid) {
      const text = cardText(memory);
      const quote = text.slice(card.span.start, card.span.end);
      const history = versions.filter(version => !fenced.has(version.id) && (JSON.parse(version.data) as Data).memoryId === memory.id);
      let evidence: TemporalEvidence | null = null;
      if (intent.asOf !== null) {
        const snapshot = history.find(version => Number(version.created_at) > intent.asOf!);
        if (snapshot) evidence = await versionEvidence(memory, snapshot, card, intent.asOf, intent.relations);
        else if (memory.createdAt <= intent.asOf && (card.validFrom === null || card.validFrom <= intent.asOf) && (card.validTo === null || card.validTo >= intent.asOf)) evidence = { memoryId: memory.id, title: String(memory.title || ''), relation: card.relation, subject: card.subject, object: card.object, status: 'as-of', asOf: intent.asOf, validFrom: card.validFrom, validTo: card.validTo, supersededAt: null, quote };
      } else if (intent.historical && history.length) {
        evidence = await versionEvidence(memory, history[history.length - 1]!, card, null, intent.relations);
      }
      if (!evidence) evidence = { memoryId: memory.id, title: String(memory.title || ''), relation: card.relation, subject: card.subject, object: card.object, status: card.validTo !== null && card.validTo < now ? 'superseded' : 'current', asOf: null, validFrom: card.validFrom, validTo: card.validTo, supersededAt: card.validTo !== null && card.validTo < now ? card.validTo : null, quote };
      const slot = `${evidence.relation}|${evidence.subject.toLocaleLowerCase()}|${evidence.status}`;
      const objects = seen.get(slot) ?? new Set<string>();
      objects.add(evidence.object.toLocaleLowerCase()); seen.set(slot, objects);
      if (objects.size > 1) { evidence.status = 'ambiguous'; plan.clarification = plan.clarification ?? `Two memories give different ${evidence.relation.replace('_', ' ')} facts for ${evidence.subject}; ask which one applies`; for (const other of plan.evidence) if (`${other.relation}|${other.subject.toLocaleLowerCase()}|${other.status}` === slot) other.status = 'ambiguous'; }
      if (plan.evidence.length < PLANNER_LIMITS.evidence) plan.evidence.push(evidence);
    }
    return plan;
  } catch {
    return empty('cards-error', intent.asOf, intent.historical);
  }
}

async function versionEvidence(memory: RecordItem, version: { id: string; data: string; created_at: number }, card: EvidenceCard, asOf: number | null, relations: RelationFamily[]): Promise<TemporalEvidence | null> {
  const data = JSON.parse(version.data) as Data;
  const record = toRecord(memory.id, data, Number(data.createdAt ?? memory.createdAt), Number(version.created_at));
  const cards = await extractCards(record, 0);
  const match = cards.find(candidate => candidate.relation === card.relation && candidate.subject.toLocaleLowerCase() === card.subject.toLocaleLowerCase()) ?? cards.find(candidate => relations.includes(candidate.relation)) ?? null;
  if (!match) return null;
  const text = cardText(record);
  return { memoryId: memory.id, title: String(data.title || memory.title || ''), relation: match.relation, subject: match.subject, object: match.object, status: asOf === null ? 'superseded' : 'as-of', asOf, validFrom: match.validFrom, validTo: match.validTo, supersededAt: Number(version.created_at), quote: text.slice(match.span.start, match.span.end) };
}

/** Drops cards whose canonical memory no longer exists at the card's revision; appended to the same batch as lifecycle deletes. */
export function evidenceCardSweepStatement(db: D1Database, owner: string): D1PreparedStatement {
  return db.prepare("DELETE FROM records WHERE owner=? AND kind='evidence-card' AND NOT EXISTS (SELECT 1 FROM records m WHERE m.owner=records.owner AND m.kind='memory' AND m.id=json_extract(records.data,'$.memoryId') AND m.updated_at=json_extract(records.data,'$.revision'))").bind(owner);
}
