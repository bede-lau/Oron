import { env } from 'cloudflare:workers';
import type { Data, RecordItem } from './store';
import { forgottenContextGuard } from './private-context-guard';
import { isSyntheticQaRecord } from './synthetic-qa';

/**
 * Pilot B formation: derived, rebuildable `evidence-card` records over canonical memories.
 * A card is a typed pointer (relation family, subject/object keys, span, quote hash, observed and
 * validity time) into one memory revision. It is never independent truth: the planner rehydrates the
 * canonical row, rechecks the span, and runs the unchanged scope/eligibility chain. Provenance uses
 * only keys the forget closure and private-context guard already recognise (memoryIds, memoryId,
 * memoryRevisions, sourceIds/sourceRevisions, messageId/conversationId).
 */
export const MEMORY_PILOT_TEMPORAL_SWITCH = 'ORON_MEMORY_PILOT_TEMPORAL';
export const RELATION_FAMILIES = ['prefers', 'located_at', 'works_at', 'owns', 'scheduled', 'value_of', 'alias_of', 'topic', 'marker'] as const;
/** Content-free marker per memory revision: formation completeness is visible per row (a memory without its marker is dirty). */
export const MARKER_RELATION = 'marker';
export const EVIDENCE_CARD_TRIGGERS = ['evidence_cards_on_update', 'evidence_cards_on_delete'] as const;
export const EVIDENCE_CARD_SCHEMA_SQL = [
  "CREATE TRIGGER IF NOT EXISTS evidence_cards_on_update AFTER UPDATE OF data, updated_at ON records WHEN NEW.kind='memory' BEGIN DELETE FROM records WHERE +owner=NEW.owner AND +kind='evidence-card' AND id>='card:'||NEW.id||':' AND id<'card:'||NEW.id||';'; INSERT INTO keys(key,value,updated_at) VALUES('pilot:memory-dirty:'||NEW.owner,'1',0) ON CONFLICT(key) DO UPDATE SET value='1'; END",
  "CREATE TRIGGER IF NOT EXISTS evidence_cards_on_delete AFTER DELETE ON records WHEN OLD.kind='memory' BEGIN DELETE FROM records WHERE +owner=OLD.owner AND +kind='evidence-card' AND id>='card:'||OLD.id||':' AND id<'card:'||OLD.id||';'; INSERT INTO keys(key,value,updated_at) VALUES('pilot:memory-dirty:'||OLD.owner,'1',0) ON CONFLICT(key) DO UPDATE SET value='1'; END",
];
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
let cardReadiness: { ready: boolean; reason: string } | null = null;
/** Pilot B runs only when migration 0004's triggers exist (probed once per isolate); otherwise formation and planning stay off with the reason recorded. */
export async function evidenceCardReadiness(db: D1Database = database()): Promise<{ ready: boolean; reason: string }> {
  if (cardReadiness) return cardReadiness;
  try {
    const triggers = ((await db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='records'").all<{ name: string }>()).results || []).map(row => row.name);
    const missing = EVIDENCE_CARD_TRIGGERS.filter(name => !triggers.includes(name));
    cardReadiness = missing.length ? { ready: false, reason: `records triggers missing: ${missing.join(', ')} (migration 0004 not applied)` } : { ready: true, reason: 'ok' };
  } catch (error) { cardReadiness = { ready: false, reason: `readiness probe failed: ${error instanceof Error ? error.message.slice(0, 120) : 'error'}` }; }
  return cardReadiness;
}
export function resetEvidenceCardReadiness(): void { cardReadiness = null; }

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
  const exact = (year: number, monthIndex: number, day: number) => {
    const stamp = Date.UTC(year, monthIndex, day);
    const check = new Date(stamp);
    return check.getUTCFullYear() === year && check.getUTCMonth() === monthIndex && check.getUTCDate() === day ? stamp : null;
  };
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return exact(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const month = new RegExp(`(?:(\\d{1,2})\\s+)?(${MONTHS})\\s+(?:(\\d{1,2}),?\\s+)?(\\d{4})`, 'i').exec(text);
  if (!month) return null;
  const index = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(month[2]!.slice(0, 3).toLowerCase());
  if (index < 0) return null;
  const day = month[1] || month[3] ? Number(month[1] || month[3]) : 1;
  return exact(Number(month[4]), index, day);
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
  { relation: 'located_at', expression: new RegExp(`${NAME}\\s+(?:lives|is based|is located|now lives|moved to live|works remotely)\\s+(?:in|at)\\s+${OBJECT}${END}`, 'u') },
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
  // A revised canonical row is observed at its revision time; unknown validity stays null.
  const observedAt = typeof memory.learned?.observedAt === 'number' ? memory.learned.observedAt : memory.updatedAt;
  const base = {
    memoryIds: [memory.id] as [string], memoryId: memory.id, memoryRevisions: [{ id: memory.id, updatedAt: memory.updatedAt }] as [{ id: string; updatedAt: number }],
    ...(Array.isArray(memory.sourceIds) && memory.sourceIds.length ? { sourceIds: memory.sourceIds as string[] } : {}),
    ...(Array.isArray(memory.sourceRevisions) && memory.sourceRevisions.length ? { sourceRevisions: memory.sourceRevisions } : {}),
    ...(typeof memory.learned?.evidence?.[0]?.anchorId === 'string' && memory.learned.evidence[0].kind === 'chat' ? { messageId: memory.learned.evidence[0].anchorId as string, ...(typeof memory.learned.evidence[0].conversationId === 'string' ? { conversationId: memory.learned.evidence[0].conversationId as string } : {}) } : {}),
    observedAt, revision: memory.updatedAt, generation, ambiguity: 'none' as Ambiguity, derived: true as const,
  };
  const cards: EvidenceCard[] = [];
  const seen = new Set<string>();
  for (const sentence of text.split(/(?<=[.;!?])\s+|\n+/)) {
    if (!sentence.trim()) continue;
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

const stateKey = (owner: string) => `pilot-b:cards:${owner}`;
const CARD_ID = (memoryId: string, index: number) => `card:${memoryId}:${index}`;
const MARKER_ID = (memoryId: string) => `card:${memoryId}:marker`;
type CardState = { watermark: number; cursorId: string; generation: number };
const parseState = (raw: string | null): CardState => { const base = { watermark: 0, cursorId: '', generation: 1 }; if (!raw) return base; try { return { ...base, ...(JSON.parse(raw) as Partial<CardState>) }; } catch { return base; } };
async function readState(owner: string, db: D1Database): Promise<{ raw: string; state: CardState; existed: boolean }> {
  const read = async () => (await db.prepare('SELECT value FROM keys WHERE key=?').bind(stateKey(owner)).first<{ value: string }>())?.value ?? null;
  let raw = await read();
  const existed = raw !== null;
  if (raw === null) {
    // The state row must exist before any formation write so the generation guard inside each INSERT can see it.
    await db.prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(stateKey(owner), JSON.stringify(parseState(null)), Date.now()).run();
    raw = (await read()) ?? JSON.stringify(parseState(null));
  }
  return { raw, state: parseState(raw), existed };
}
const NO_MARKER = "NOT EXISTS (SELECT 1 FROM records c WHERE c.owner=records.owner AND c.kind='evidence-card' AND c.id='card:'||records.id||':marker' AND json_extract(c.data,'$.revision')=records.updated_at)";
const BEYOND = "owner=? AND kind='memory' AND (updated_at>? OR (updated_at=? AND id>?))";
const DIRTY = `owner=? AND kind='memory' AND updated_at=? AND ${NO_MARKER}`;

type FormationRow = { id: string; data: string; created_at: number; updated_at: number };
async function formationStatements(owner: string, rows: FormationRow[], state: CardState, db: D1Database): Promise<{ statements: D1PreparedStatement[]; cards: number }> {
  const statements: D1PreparedStatement[] = [];
  let cards = 0;
  const now = Date.now();
  const generationGuard = "json_extract((SELECT value FROM keys WHERE key=?),'$.generation')=?";
  for (const row of rows) {
    let memory: RecordItem;
    try { memory = { ...(JSON.parse(row.data) as Data), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at }; } catch { continue; }
    // Card ids are 'card:<memoryId>:<k>' so stale cards are removed by a primary-key range; the unary + on owner/kind stops
    // SQLite from choosing the (owner,kind) index, which scans every card (measured 25 ms per memory at 100k).
    statements.push(db.prepare("DELETE FROM records WHERE +owner=? AND +kind='evidence-card' AND id>='card:'||?||':' AND id<'card:'||?||';' AND " + generationGuard).bind(owner, row.id, row.id, stateKey(owner), state.generation));
    const marker = { memoryIds: [row.id], memoryId: row.id, memoryRevisions: [{ id: row.id, updatedAt: row.updated_at }], relation: MARKER_RELATION, keys: [], revision: row.updated_at, generation: state.generation, derived: true };
    const guard = forgottenContextGuard(owner, [{ kind: 'memory', id: row.id }]);
    const synthetic = isSyntheticQaRecord(memory);
    // The marker acknowledges exactly this snapshot (revision AND bytes). For a synthetic record it is unconditional
    // (nothing is extracted); otherwise it is written only when the fence guard blocks the snapshot (no cards) or
    // together with its cards (guard passes). A same-millisecond byte change acknowledges nothing.
    const markerSql = `INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'evidence-card',?,?,? WHERE EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=? AND m.updated_at=? AND m.data=?) AND ${generationGuard}`;
    const markerBindings = [MARKER_ID(row.id), owner, JSON.stringify(marker), now, now, owner, row.id, row.updated_at, row.data, stateKey(owner), state.generation];
    if (synthetic) { statements.push(db.prepare(markerSql).bind(...markerBindings)); continue; }
    statements.push(db.prepare(`${markerSql} AND NOT (1=1 ${guard.sql})`).bind(...markerBindings, ...guard.bindings));
    statements.push(db.prepare(`${markerSql} ${guard.sql}`).bind(...markerBindings, ...guard.bindings));
    const extracted = await extractCards(memory, state.generation);
    extracted.forEach((card, index) => {
      statements.push(db.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'evidence-card',?,?,? WHERE EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=? AND m.updated_at=? AND m.data=?) AND ${generationGuard} ${guard.sql}`).bind(CARD_ID(row.id, index), owner, JSON.stringify(card), now, now, owner, row.id, row.updated_at, row.data, stateKey(owner), state.generation, ...guard.bindings));
      cards++;
    });
  }
  return { statements, cards };
}

/**
 * Background formation over a (updated_at, id) keyset cursor plus dirty rows at the cursor timestamp (a memory
 * whose marker card is missing at its current revision; the triggers drop cards on any raw write). Each
 * memory gets a content-free marker card at its revision and, when not fenced, typed cards. Every content
 * insert is INSERT...SELECT from the memory row at its exact revision and exact bytes, with the real
 * private-context guard and the formation generation in the same statement; the cursor write is a
 * compare-and-set on the state bytes read, so a concurrent rebuild cannot be overwritten.
 */
export async function formEvidenceCards(owner: string, limit = CARD_FORMATION_BATCH, db: D1Database = database()): Promise<{ memories: number; cards: number; complete: boolean; watermark: number; blocked?: string }> {
  const ready = await evidenceCardReadiness(db);
  if (!ready.ready) return { memories: 0, cards: 0, complete: false, watermark: 0, blocked: ready.reason };
  const { raw, state } = await readState(owner, db);
  const bounded = Math.max(1, Math.min(limit, 500));
  const page = (await db.prepare(`SELECT id, data, created_at, updated_at FROM records WHERE (${DIRTY}) OR (${BEYOND}) ORDER BY updated_at ASC, id ASC LIMIT ?`).bind(owner, state.watermark, owner, state.watermark, state.watermark, state.cursorId, bounded + 1).all<{ id: string; data: string; created_at: number; updated_at: number }>()).results || [];
  const complete = page.length <= bounded;
  const rows = page.slice(0, bounded);
  const { statements, cards } = await formationStatements(owner, rows, state, db);
  const now = Date.now();
  const last = rows[rows.length - 1];
  if (last) {
    const advanced = last.updated_at > state.watermark || (last.updated_at === state.watermark && last.id > state.cursorId);
    const next: CardState = advanced ? { ...state, watermark: last.updated_at, cursorId: last.id } : state;
    statements.push(db.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(JSON.stringify(next), now, stateKey(owner), raw));
  }
  if (statements.length) await db.batch(statements);
  return { memories: rows.length, cards, complete, watermark: last ? Number(last.updated_at) : state.watermark };
}

/** True when some memory anywhere lacks its marker at the current revision (cards dropped by a raw write below the cursor). */
export async function evidenceCardReconcilePending(owner: string, db: D1Database = database()): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 AS pending FROM records WHERE owner=? AND kind='memory' AND ${NO_MARKER} LIMIT 1`).bind(owner).first<{ pending: number }>();
  return !!row;
}
/** Re-forms memories anywhere whose marker is missing at the current revision; never moves the cursor. */
export async function reconcileEvidenceCards(owner: string, limit = CARD_FORMATION_BATCH, db: D1Database = database()): Promise<{ memories: number; cards: number; complete: boolean }> {
  const { state } = await readState(owner, db);
  const bounded = Math.max(1, Math.min(limit, 500));
  const page = (await db.prepare(`SELECT id, data, created_at, updated_at FROM records WHERE owner=? AND kind='memory' AND ${NO_MARKER} ORDER BY updated_at ASC, id ASC LIMIT ?`).bind(owner, bounded + 1).all<{ id: string; data: string; created_at: number; updated_at: number }>()).results || [];
  const rows = page.slice(0, bounded);
  const { statements, cards } = await formationStatements(owner, rows, state, db);
  if (statements.length) await db.batch(statements);
  return { memories: rows.length, cards, complete: page.length <= bounded };
}

export async function rebuildEvidenceCards(owner: string, db: D1Database = database(), maxBatches = 1_000): Promise<{ memories: number; cards: number; batches: number }> {
  const { raw, state } = await readState(owner, db);
  const next = JSON.stringify({ watermark: 0, cursorId: '', generation: state.generation + 1 });
  await db.batch([
    db.prepare("DELETE FROM records WHERE owner=? AND kind='evidence-card'").bind(owner),
    db.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(next, Date.now(), stateKey(owner), raw),
  ]);
  let memories = 0, cards = 0, batches = 0;
  for (; batches < maxBatches;) {
    const step = await formEvidenceCards(owner, 500, db);
    memories += step.memories; cards += step.cards; batches++;
    if (step.complete) break;
  }
  return { memories, cards, batches };
}

/** Fresh means no memory beyond the keyset cursor and no memory at the cursor timestamp without its marker at the current revision. */
export async function evidenceCardFreshness(owner: string, db: D1Database = database()): Promise<{ fresh: boolean; latest: number; watermark: number }> {
  const { existed, state } = await readState(owner, db);
  const pending = await db.prepare(`SELECT 1 AS pending FROM records WHERE (${BEYOND}) OR (${DIRTY}) LIMIT 1`).bind(owner, state.watermark, state.watermark, state.cursorId, owner, state.watermark).first<{ pending: number }>();
  const latestRow = await db.prepare("SELECT MAX(updated_at) AS latest FROM records WHERE owner=? AND kind='memory'").bind(owner).first<{ latest: number | null }>();
  return { fresh: existed && !pending, latest: Number(latestRow?.latest ?? 0), watermark: state.watermark };
}
