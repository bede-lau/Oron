import { env } from 'cloudflare:workers';
import { keyGet, keySet, type Data, type RecordItem } from './store';

/**
 * Pilot B formation: derived, rebuildable `evidence-card` records over canonical memories.
 * A card is a typed pointer (relation family, subject/object keys, span, quote hash, observed and
 * validity time) into one memory revision. It is never independent truth: the planner rehydrates the
 * canonical row, rechecks the span, and runs the unchanged scope/eligibility chain. Provenance uses
 * only keys the forget closure and private-context guard already recognise (memoryIds, memoryId,
 * memoryRevisions, sourceIds/sourceRevisions, messageId/conversationId).
 */
export const MEMORY_PILOT_TEMPORAL_SWITCH = 'ORON_MEMORY_PILOT_TEMPORAL';
export const RELATION_FAMILIES = ['prefers', 'located_at', 'works_at', 'owns', 'scheduled', 'value_of', 'alias_of', 'topic'] as const;
export type RelationFamily = typeof RELATION_FAMILIES[number];
export type Ambiguity = 'none' | 'alias' | 'conflict';
export type EvidenceCard = {
  memoryIds: [string]; memoryId: string; memoryRevisions: [{ id: string; updatedAt: number }];
  sourceIds?: string[]; sourceRevisions?: Array<{ id: string; revision?: number | string; expiresAt?: number }>;
  messageId?: string; conversationId?: string;
  relation: RelationFamily; subject: string; object: string; keys: string[];
  span: { start: number; end: number }; quoteHash: string;
  observedAt: number; validFrom: number | null; validTo: number | null;
  revision: number; generation: number; ambiguity: Ambiguity; derived: true;
};
export const CARD_FORMATION_BATCH = 100, MAX_CARDS_PER_MEMORY = 6, MAX_SPAN = 240;
type Runtime = { DB?: D1Database; [key: string]: unknown };
const runtime = () => env as unknown as Runtime;
function database(): D1Database { const db = runtime().DB; if (!db) throw new Error('Storage is not ready.'); return db; }
export function temporalCardsEnabled(): boolean { return runtime()[MEMORY_PILOT_TEMPORAL_SWITCH] === 'cards'; }

export const entityKey = (value: string) => value.toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function entityKeys(value: string): string[] { return [...new Set(entityKey(value).split(' ').filter(token => token.length >= 2))]; }
export async function quoteHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';
const DATE = `(\\d{4}-\\d{2}-\\d{2}|(?:\\d{1,2}\\s+)?(?:${MONTHS})\\s+\\d{4}|(?:${MONTHS})\\s+\\d{1,2},?\\s+\\d{4})`;
/** Parses an explicit date mention to a UTC timestamp; month-only dates resolve to the first of the month. */
export function parseDateMention(text: string): number | null {
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const month = new RegExp(`(?:(\\d{1,2})\\s+)?(${MONTHS})\\s+(?:(\\d{1,2}),?\\s+)?(\\d{4})`, 'i').exec(text);
  if (!month) return null;
  const index = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(month[2]!.slice(0, 3).toLowerCase());
  const day = Number(month[1] || month[3] || 1);
  return index < 0 ? null : Date.UTC(Number(month[4]), index, Math.min(Math.max(day, 1), 28));
}
export function parseValidity(text: string): { validFrom: number | null; validTo: number | null } {
  const from = new RegExp(`\\b(?:since|from|starting|as of|effective)\\s+${DATE}`, 'i').exec(text);
  const to = new RegExp(`\\b(?:until|through|till|up to|ending)\\s+${DATE}`, 'i').exec(text);
  return { validFrom: from ? parseDateMention(from[1]!) : null, validTo: to ? parseDateMention(to[1]!) : null };
}

const NAME = `([A-Z\\p{Lu}][\\p{L}\\p{N}'’.-]*(?:\\s+[A-Z\\p{Lu}][\\p{L}\\p{N}'’.-]*){0,3})`;
const OBJECT = `([\\p{L}\\p{N}][\\p{L}\\p{N} '’.,:/&-]{1,60}?)`;
const END = `(?=[.;!?\\n]|\\s+(?:since|from|starting|as of|until|through|till|effective)\\b|$)`;
const PATTERNS: Array<{ relation: RelationFamily; expression: RegExp; swap?: boolean }> = [
  { relation: 'alias_of', expression: new RegExp(`${NAME}\\s*\\((?:aka|also known as|a\\.k\\.a\\.|goes by)\\s+${NAME}\\)`, 'u') },
  { relation: 'alias_of', expression: new RegExp(`${NAME}\\s+(?:goes by|is also called|is known as)\\s+${NAME}${END}`, 'u') },
  { relation: 'located_at', expression: new RegExp(`${NAME}\\s+(?:lives|is based|is located|now lives|moved to live|works remotely)\\s+in\\s+${OBJECT}${END}`, 'u') },
  { relation: 'located_at', expression: new RegExp(`${NAME}\\s+moved\\s+to\\s+${OBJECT}${END}`, 'u') },
  { relation: 'works_at', expression: new RegExp(`${NAME}\\s+(?:works|is working|started working|now works)\\s+(?:at|for)\\s+${OBJECT}${END}`, 'u') },
  { relation: 'prefers', expression: new RegExp(`${NAME}\\s+(?:prefers|likes|loves|always orders|usually takes)\\s+${OBJECT}${END}`, 'u') },
  { relation: 'owns', expression: new RegExp(`${NAME}\\s+(?:owns|drives|has adopted|adopted|bought)\\s+(?:a|an|the)?\\s*${OBJECT}${END}`, 'u') },
  { relation: 'scheduled', expression: new RegExp(`${NAME}\\s+(?:is|are|was|is scheduled|is booked)\\s+(?:on|at|for)\\s+${DATE}`, 'iu') },
  { relation: 'value_of', expression: new RegExp(`(?:^|[.;\\n]\\s*)(?:the\\s+)?${OBJECT}\\s+(?:is|was|equals|costs|=|:)\\s+([£$€]?\\d[\\d.,]*\\s*(?:%|[a-zA-Z]{1,12})?)${END}`, 'u') },
];

/** Deterministic typed extraction over one canonical memory revision; returns at most MAX_CARDS_PER_MEMORY cards. */
export async function extractCards(memory: RecordItem, generation: number): Promise<EvidenceCard[]> {
  const content = typeof memory.content === 'string' ? memory.content : '', title = typeof memory.title === 'string' ? memory.title : '';
  const text = `${title}\n${content}`;
  const observedAt = typeof memory.learned?.observedAt === 'number' ? memory.learned.observedAt : memory.createdAt;
  const base = {
    memoryIds: [memory.id] as [string], memoryId: memory.id, memoryRevisions: [{ id: memory.id, updatedAt: memory.updatedAt }] as [{ id: string; updatedAt: number }],
    ...(Array.isArray(memory.sourceIds) && memory.sourceIds.length ? { sourceIds: memory.sourceIds as string[] } : {}),
    ...(Array.isArray(memory.sourceRevisions) && memory.sourceRevisions.length ? { sourceRevisions: memory.sourceRevisions } : {}),
    ...(typeof memory.learned?.evidence?.[0]?.anchorId === 'string' && memory.learned.evidence[0].kind === 'chat' ? { messageId: memory.learned.evidence[0].anchorId as string, ...(typeof memory.learned.evidence[0].conversationId === 'string' ? { conversationId: memory.learned.evidence[0].conversationId as string } : {}) } : {}),
    observedAt, revision: memory.updatedAt, generation, ambiguity: 'none' as Ambiguity, derived: true as const,
  };
  const cards: EvidenceCard[] = [];
  const seen = new Set<string>();
  for (const sentence of text.split(/(?<=[.;!?\n])\s+/)) {
    const offset = text.indexOf(sentence);
    for (const pattern of PATTERNS) {
      const match = pattern.expression.exec(sentence);
      if (!match || cards.length >= MAX_CARDS_PER_MEMORY) continue;
      const subject = match[1]!.trim(), object = match[2]!.trim();
      const key = `${pattern.relation}|${entityKey(subject)}|${entityKey(object)}`;
      if (seen.has(key) || !entityKey(subject) || !entityKey(object)) continue;
      seen.add(key);
      const start = offset + match.index, end = Math.min(start + match[0].length, start + MAX_SPAN);
      const { validFrom, validTo } = parseValidity(sentence);
      cards.push({ ...base, relation: pattern.relation, subject, object, keys: [...new Set([...entityKeys(subject), ...entityKeys(object)])], span: { start, end }, quoteHash: await quoteHash(text.slice(start, end)), validFrom, validTo });
    }
  }
  if (!cards.length && title.trim()) {
    cards.push({ ...base, relation: 'topic', subject: title.trim(), object: title.trim(), keys: entityKeys(title), span: { start: 0, end: Math.min(title.length, MAX_SPAN) }, quoteHash: await quoteHash(text.slice(0, Math.min(title.length, MAX_SPAN))), validFrom: null, validTo: null });
  }
  return cards;
}

const watermarkKey = (owner: string) => `pilot-b:cards:${owner}`;
const CARD_ID = (memoryId: string, index: number) => `card:${memoryId}:${index}`;
const NO_TOMBSTONE = "NOT EXISTS (SELECT 1 FROM records f WHERE f.owner=? AND f.kind='forget-tombstone' AND json_extract(f.data,'$.targetKind')='memory' AND json_extract(f.data,'$.targetId')=?)";

/**
 * Background formation: memories at or after the owner's card watermark are re-carded, oldest first.
 * Old cards of each memory are dropped and new ones inserted in one batch; every insert selects from
 * the memory row at its exact revision with the forget-fence predicate in the same statement.
 */
export async function formEvidenceCards(owner: string, limit = CARD_FORMATION_BATCH, db: D1Database = database()): Promise<{ memories: number; cards: number; complete: boolean; watermark: number }> {
  const state = JSON.parse((await keyGet(watermarkKey(owner))) || '{"watermark":0,"generation":1}') as { watermark: number; generation: number };
  const bounded = Math.max(1, Math.min(limit, 500));
  const rows = (await db.prepare(`SELECT id, data, created_at, updated_at FROM records WHERE owner=? AND kind='memory' AND updated_at>=? ORDER BY updated_at ASC, id ASC LIMIT ?`).bind(owner, state.watermark, bounded).all<{ id: string; data: string; created_at: number; updated_at: number }>()).results || [];
  const statements: D1PreparedStatement[] = [];
  let cards = 0;
  const now = Date.now();
  for (const row of rows) {
    let memory: RecordItem;
    try { memory = { ...(JSON.parse(row.data) as Data), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at }; } catch { continue; }
    if (memory.synthetic === true || memory.learned?.synthetic === true) continue;
    const extracted = await extractCards(memory, state.generation);
    statements.push(db.prepare("DELETE FROM records WHERE owner=? AND kind='evidence-card' AND json_extract(data,'$.memoryId')=?").bind(owner, row.id));
    extracted.forEach((card, index) => {
      statements.push(db.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'evidence-card',?,?,? WHERE EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=? AND m.updated_at=?) AND ${NO_TOMBSTONE}`).bind(CARD_ID(row.id, index), owner, JSON.stringify(card), now, now, owner, row.id, row.updated_at, owner, row.id));
      cards++;
    });
  }
  if (statements.length) await db.batch(statements);
  const watermark = rows.length ? Number(rows[rows.length - 1]!.updated_at) : state.watermark;
  await keySet(watermarkKey(owner), JSON.stringify({ watermark, generation: state.generation }));
  return { memories: rows.length, cards, complete: rows.length < bounded, watermark };
}

export async function rebuildEvidenceCards(owner: string, db: D1Database = database(), maxBatches = 1_000): Promise<{ memories: number; cards: number; batches: number }> {
  const state = JSON.parse((await keyGet(watermarkKey(owner))) || '{"watermark":0,"generation":0}') as { watermark: number; generation: number };
  await db.prepare("DELETE FROM records WHERE owner=? AND kind='evidence-card'").bind(owner).run();
  await keySet(watermarkKey(owner), JSON.stringify({ watermark: 0, generation: Number(state.generation || 0) + 1 }));
  let memories = 0, cards = 0, batches = 0;
  for (; batches < maxBatches;) {
    const step = await formEvidenceCards(owner, 500, db);
    memories += step.memories; cards += step.cards; batches++;
    if (step.complete) break;
  }
  return { memories, cards, batches };
}

export async function evidenceCardFreshness(owner: string, db: D1Database = database()): Promise<{ fresh: boolean; latest: number; watermark: number }> {
  const latestRow = await db.prepare("SELECT MAX(updated_at) AS latest FROM records WHERE owner=? AND kind='memory'").bind(owner).first<{ latest: number | null }>();
  const stored = await keyGet(watermarkKey(owner));
  const watermark = stored ? Number((JSON.parse(stored) as { watermark: number }).watermark || 0) : 0;
  const latest = Number(latestRow?.latest ?? 0);
  return { fresh: !!stored && latest <= watermark, latest, watermark };
}
