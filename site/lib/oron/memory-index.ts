import { env } from 'cloudflare:workers';
import { knowledgeQueryTerms } from './knowledge';

/**
 * Pilot A: derived, rebuildable FTS5/BM25 candidate index over owner memory and wiki text.
 * Canonical `records` rows stay authoritative: the index only proposes ids; callers rehydrate
 * by id and run the unchanged scope, eligibility and ranking chain. Off (switch unset) it issues
 * no SQL at all; on, any missing table, stale watermark or SQL error falls back to the v140 path.
 */
export const MEMORY_PILOT_RETRIEVAL_SWITCH = 'ORON_MEMORY_PILOT_RETRIEVAL';
export const MEMORY_INDEX_KINDS = ['memory', 'wiki-page'] as const;
export type MemoryIndexKind = typeof MEMORY_INDEX_KINDS[number];
/** Inline catch-up is bounded so the owner turn never pays for a large backfill. */
export const MEMORY_INDEX_INLINE_CATCHUP = 32;
export const MEMORY_INDEX_BACKFILL_BATCH = 200;
export const MEMORY_INDEX_CANDIDATES = 64;
const MAX_TERMS = 12, MAX_TEXT = 20_000;

export const MEMORY_INDEX_SCHEMA_SQL = [
  "CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(owner UNINDEXED, record_id UNINDEXED, kind UNINDEXED, revision UNINDEXED, title, body, tokenize='unicode61 remove_diacritics 2')",
  // FTS5 secure-delete (SQLite >= 3.42, fts5.html 5.1.1/6.13): deleted terms are removed from the index
  // blobs, not only hidden; this is logical plus in-file physical deletion, backups are a separate matter.
  "INSERT INTO memory_fts(memory_fts, rank) VALUES('secure-delete', 1)",
  'CREATE TABLE IF NOT EXISTS memory_index_meta(owner TEXT PRIMARY KEY, indexed_through INTEGER NOT NULL DEFAULT 0, generation INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)',
];

type Runtime = { DB?: D1Database; [key: string]: unknown };
const runtime = () => env as unknown as Runtime;
function database(): D1Database { const db = runtime().DB; if (!db) throw new Error('Storage is not ready.'); return db; }

export function memoryIndexEnabled(): boolean { return runtime()[MEMORY_PILOT_RETRIEVAL_SWITCH] === 'fts'; }

export type IndexCandidate = { id: string; kind: MemoryIndexKind; revision: number; score: number };
export type IndexFreshness = { fresh: boolean; latest: number; indexedThrough: number; generation: number };

/** FTS5 query built only from bound text: each term is a quoted phrase, OR-joined, so query syntax in owner text is inert. */
export function memoryIndexMatchExpression(query: string): string | null {
  const terms = knowledgeQueryTerms(query).slice(0, MAX_TERMS);
  if (!terms.length) return null;
  return terms.map(term => `"${term.replace(/"/g, '""')}"`).join(' OR ');
}

export async function memoryIndexTablePresent(db: D1Database = database()): Promise<boolean> {
  const row = await db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='memory_fts'").first<{ present: number }>();
  return !!row;
}

export async function memoryIndexFreshness(owner: string, db: D1Database = database()): Promise<IndexFreshness> {
  const latestRow = await db.prepare(`SELECT MAX(x) AS latest FROM (SELECT MAX(updated_at) AS x FROM records WHERE owner=? AND kind='memory' UNION ALL SELECT MAX(updated_at) FROM records WHERE owner=? AND kind='wiki-page')`).bind(owner, owner).first<{ latest: number | null }>();
  const meta = await db.prepare('SELECT indexed_through, generation FROM memory_index_meta WHERE owner=?').bind(owner).first<{ indexed_through: number; generation: number }>();
  const latest = Number(latestRow?.latest ?? 0), indexedThrough = Number(meta?.indexed_through ?? 0), generation = Number(meta?.generation ?? 0);
  return { fresh: !!meta && latest <= indexedThrough, latest, indexedThrough, generation };
}

function indexText(data: string): { title: string; body: string } {
  try {
    const parsed = JSON.parse(data) as Record<string, unknown>;
    const text = (value: unknown) => typeof value === 'string' ? value.slice(0, MAX_TEXT) : '';
    return { title: text(parsed.title), body: text(parsed.content) };
  } catch { return { title: '', body: '' }; }
}

/**
 * Indexes canonical rows at or after the owner's watermark, oldest first, in one atomic batch.
 * Each insert selects from `records` at the exact revision, so a row deleted or re-revised between
 * the read and the batch contributes nothing: deleted text can never be written into the index.
 */
export async function backfillMemoryIndex(owner: string, limit = MEMORY_INDEX_BACKFILL_BATCH, db: D1Database = database()): Promise<{ indexed: number; complete: boolean; indexedThrough: number }> {
  const meta = await db.prepare('SELECT indexed_through FROM memory_index_meta WHERE owner=?').bind(owner).first<{ indexed_through: number }>();
  const watermark = Number(meta?.indexed_through ?? 0);
  const rows = (await db.prepare(`SELECT id, kind, data, updated_at FROM records WHERE owner=? AND kind IN ('memory','wiki-page') AND updated_at>=? ORDER BY updated_at ASC, id ASC LIMIT ?`).bind(owner, watermark, Math.max(1, Math.min(limit, 500))).all<{ id: string; kind: string; data: string; updated_at: number }>()).results || [];
  const complete = rows.length < Math.max(1, Math.min(limit, 500));
  const indexedThrough = rows.length ? Number(rows[rows.length - 1]!.updated_at) : watermark;
  const now = Date.now();
  const statements: D1PreparedStatement[] = [];
  for (const row of rows) {
    const { title, body } = indexText(row.data);
    statements.push(db.prepare('DELETE FROM memory_fts WHERE owner=? AND record_id=?').bind(owner, row.id));
    statements.push(db.prepare('INSERT INTO memory_fts(owner, record_id, kind, revision, title, body) SELECT owner, id, kind, updated_at, ?, ? FROM records WHERE owner=? AND kind=? AND id=? AND updated_at=?').bind(title, body, owner, row.kind, row.id, row.updated_at));
  }
  statements.push(db.prepare('INSERT INTO memory_index_meta(owner, indexed_through, generation, updated_at) VALUES (?,?,0,?) ON CONFLICT(owner) DO UPDATE SET indexed_through=MAX(memory_index_meta.indexed_through, excluded.indexed_through), updated_at=excluded.updated_at').bind(owner, indexedThrough, now));
  await db.batch(statements);
  return { indexed: rows.length, complete, indexedThrough };
}

/** Drops the owner's derived index and re-indexes from canonical rows in bounded batches. */
export async function rebuildMemoryIndex(owner: string, db: D1Database = database(), maxBatches = 1_000): Promise<{ indexed: number; batches: number }> {
  await db.batch([
    db.prepare('DELETE FROM memory_fts WHERE owner=?').bind(owner),
    db.prepare('INSERT INTO memory_index_meta(owner, indexed_through, generation, updated_at) VALUES (?,0,1,?) ON CONFLICT(owner) DO UPDATE SET indexed_through=0, generation=memory_index_meta.generation+1, updated_at=excluded.updated_at').bind(owner, Date.now()),
  ]);
  let indexed = 0, batches = 0;
  for (; batches < maxBatches; batches++) {
    const step = await backfillMemoryIndex(owner, 500, db);
    indexed += step.indexed;
    if (step.complete) { batches++; break; }
  }
  return { indexed, batches };
}

export async function searchMemoryIndex(owner: string, query: string, kinds: readonly MemoryIndexKind[] = ['memory'], limit = MEMORY_INDEX_CANDIDATES, db: D1Database = database()): Promise<IndexCandidate[]> {
  const match = memoryIndexMatchExpression(query);
  if (!match || !kinds.length) return [];
  const placeholders = kinds.map(() => '?').join(',');
  const rows = (await db.prepare(`SELECT record_id AS id, kind, revision, bm25(memory_fts, 0, 0, 0, 0, 3.0, 1.0) AS score FROM memory_fts WHERE memory_fts MATCH ? AND owner=? AND kind IN (${placeholders}) ORDER BY score ASC, revision DESC LIMIT ?`).bind(match, owner, ...kinds, Math.max(1, Math.min(limit, 200))).all<{ id: string; kind: string; revision: number; score: number }>()).results || [];
  return rows.filter(row => (MEMORY_INDEX_KINDS as readonly string[]).includes(row.kind)).map(row => ({ id: String(row.id), kind: row.kind as MemoryIndexKind, revision: Number(row.revision), score: Number(row.score) }));
}

/** Forget support: index rows of the erased closure are removed in the same batch as the canonical delete. */
export function memoryIndexDeleteStatement(db: D1Database, owner: string, ids: string[]): D1PreparedStatement {
  return db.prepare('DELETE FROM memory_fts WHERE owner=? AND record_id IN (SELECT value FROM json_each(?))').bind(owner, JSON.stringify(ids));
}
