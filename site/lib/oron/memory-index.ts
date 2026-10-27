import { env } from 'cloudflare:workers';
import { knowledgeQueryTerms } from './knowledge';
import { forgottenContextGuard } from './private-context-guard';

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
  "CREATE TABLE IF NOT EXISTS memory_index_meta(owner TEXT PRIMARY KEY, indexed_through INTEGER NOT NULL DEFAULT 0, cursor_id TEXT NOT NULL DEFAULT '', generation INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)",
  // Every raw writer (UPDATE or DELETE of a memory/wiki row, including a same-millisecond content change) drops the
  // derived FTS row, so the canonical row becomes visibly dirty and is re-indexed; nothing is inferred from timestamps alone.
  "CREATE TRIGGER IF NOT EXISTS memory_fts_on_update AFTER UPDATE OF data, updated_at ON records WHEN NEW.kind IN ('memory','wiki-page') BEGIN DELETE FROM memory_fts WHERE rowid=NEW.rowid; INSERT INTO keys(key,value,updated_at) VALUES('pilot:memory-dirty:'||NEW.owner,'1',0) ON CONFLICT(key) DO UPDATE SET value='1'; END",
  "CREATE TRIGGER IF NOT EXISTS memory_fts_on_delete AFTER DELETE ON records WHEN OLD.kind IN ('memory','wiki-page') BEGIN DELETE FROM memory_fts WHERE rowid=OLD.rowid; INSERT INTO keys(key,value,updated_at) VALUES('pilot:memory-dirty:'||OLD.owner,'1',0) ON CONFLICT(key) DO UPDATE SET value='1'; END",
];
export const MEMORY_INDEX_TRIGGERS = ['memory_fts_on_update', 'memory_fts_on_delete'] as const;
/** Set by the triggers on any raw memory/wiki write; the maintenance tick consumes it to discover dirty rows anywhere. */
export const memoryDirtyKey = (owner: string) => `pilot:memory-dirty:${owner}`;

/**
 * FTS5 secure-delete (SQLite >= 3.42, fts5.html 5.1.1 and 6.13) removes deleted terms from the FTS index
 * blobs instead of only marking them. It is applied at runtime (idempotent, persisted in the table config)
 * rather than in the Drizzle migration so an older D1 SQLite cannot fail a deployment; a failed probe is
 * recorded, not thrown. It covers the index structure only: SQLite free pages, WAL, replicas and backups
 * are outside this statement and are not claimed to be erased.
 */
export const MEMORY_INDEX_SECURE_DELETE_SQL = "INSERT INTO memory_fts(memory_fts, rank) VALUES('secure-delete', 1)";
export type MemoryIndexReadiness = { ready: boolean; reason: string; schemaGeneration: number; checkedAt: number };
const META_COLUMNS = ['owner', 'indexed_through', 'cursor_id', 'generation', 'updated_at'];
let readiness: MemoryIndexReadiness | null = null;
/**
 * Readiness is a gate, not a best effort: Pilot A indexes and searches only when the FTS5 table and the
 * expected meta schema exist and the secure-delete configuration is accepted. Probed once per isolate
 * and schema generation (`memory_index_meta` column set), never per query; a failed probe records a
 * reason and the caller serves v140.
 */
export async function memoryIndexReadiness(db: D1Database = database()): Promise<MemoryIndexReadiness> {
  if (readiness) return readiness;
  const checkedAt = Date.now();
  const fail = (reason: string): MemoryIndexReadiness => (readiness = { ready: false, reason, schemaGeneration: 0, checkedAt });
  try {
    if (!await memoryIndexTablePresent(db)) return fail('memory_fts table absent (migration 0003 not applied)');
    const columns = ((await db.prepare('PRAGMA table_info(memory_index_meta)').all<{ name: string }>()).results || []).map(row => row.name);
    const missing = META_COLUMNS.filter(name => !columns.includes(name));
    if (missing.length) return fail(`memory_index_meta missing columns: ${missing.join(', ')}`);
    const triggers = ((await db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='records'").all<{ name: string }>()).results || []).map(row => row.name);
    const missingTriggers = MEMORY_INDEX_TRIGGERS.filter(name => !triggers.includes(name));
    if (missingTriggers.length) return fail(`records triggers missing: ${missingTriggers.join(', ')}`);
    try { await db.prepare(MEMORY_INDEX_SECURE_DELETE_SQL).run(); } catch (error) { return fail(`fts5 secure-delete unsupported: ${error instanceof Error ? error.message.slice(0, 120) : 'error'}`); }
    const probe = await db.prepare("SELECT count(*) AS n FROM memory_fts WHERE memory_fts MATCH '\"readiness\"'").first<{ n: number }>();
    if (!probe) return fail('fts5 MATCH probe returned nothing');
    return (readiness = { ready: true, reason: 'ok', schemaGeneration: columns.length, checkedAt });
  } catch (error) {
    return fail(`readiness probe failed: ${error instanceof Error ? error.message.slice(0, 120) : 'error'}`);
  }
}
export function resetMemoryIndexReadiness(): void { readiness = null; }

type Runtime = { DB?: D1Database; [key: string]: unknown };
const runtime = () => env as unknown as Runtime;
export function database(): D1Database { const db = runtime().DB; if (!db) throw new Error('Storage is not ready.'); return db; }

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

const KIND_LIST = "('memory','wiki-page')";
const BEYOND_CURSOR = `owner=? AND kind IN ${KIND_LIST} AND (updated_at>? OR (updated_at=? AND id>?))`;
type Meta = { indexed_through: number; cursor_id: string; generation: number };
async function readMeta(owner: string, db: D1Database): Promise<Meta> {
  await db.prepare("INSERT OR IGNORE INTO memory_index_meta(owner, indexed_through, cursor_id, generation, updated_at) VALUES (?,0,'',0,?)").bind(owner, Date.now()).run();
  const meta = await db.prepare('SELECT indexed_through, cursor_id, generation FROM memory_index_meta WHERE owner=?').bind(owner).first<Meta>();
  return { indexed_through: Number(meta?.indexed_through ?? 0), cursor_id: String(meta?.cursor_id ?? ''), generation: Number(meta?.generation ?? 0) };
}

// Derived rows share the canonical row's rowid, so completeness probes, per-row deletes and triggers use the FTS5 rowid
// btree (UNINDEXED columns would force a full virtual-table scan per canonical row: O(n^2) at 10k+ records).
const NO_INDEX_ROW = 'NOT EXISTS (SELECT 1 FROM memory_fts f WHERE f.rowid=records.rowid AND f.revision=records.updated_at)';
const DIRTY_AT_CURSOR = `owner=? AND kind IN ${KIND_LIST} AND updated_at=? AND ${NO_INDEX_ROW}`;
/**
 * Fresh means no canonical memory/wiki row lies beyond the (updated_at, id) keyset cursor AND no row at the
 * cursor timestamp lacks an index row at its revision (the triggers drop the index row of any re-revised or
 * lower-id row, so same-millisecond changes and late inserts at the cursor are visible). Rows older than the
 * cursor that lost their index row are picked up by `reconcileMemoryIndex` in the maintenance lane.
 */
export async function memoryIndexFreshness(owner: string, db: D1Database = database()): Promise<IndexFreshness> {
  const meta = await readMeta(owner, db);
  const pending = await db.prepare(`SELECT 1 AS pending FROM records WHERE (${BEYOND_CURSOR}) OR (${DIRTY_AT_CURSOR}) LIMIT 1`).bind(owner, meta.indexed_through, meta.indexed_through, meta.cursor_id, owner, meta.indexed_through).first<{ pending: number }>();
  const latestRow = await db.prepare(`SELECT MAX(updated_at) AS latest FROM records WHERE owner=? AND kind IN ${KIND_LIST}`).bind(owner).first<{ latest: number | null }>();
  return { fresh: !pending, latest: Number(latestRow?.latest ?? 0), indexedThrough: meta.indexed_through, generation: meta.generation };
}

/** True when some row at or before the cursor has no index row at its current revision (trigger-dropped after a raw write). */
export async function memoryIndexReconcilePending(owner: string, db: D1Database = database()): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 AS pending FROM records WHERE owner=? AND kind IN ${KIND_LIST} AND ${NO_INDEX_ROW} LIMIT 1`).bind(owner).first<{ pending: number }>();
  return !!row;
}

function indexText(data: string): { title: string; body: string } {
  try {
    const parsed = JSON.parse(data) as Record<string, unknown>;
    const text = (value: unknown) => typeof value === 'string' ? value.slice(0, MAX_TEXT) : '';
    return { title: text(parsed.title), body: text(parsed.content) };
  } catch { return { title: '', body: '' }; }
}

type IndexRow = { id: string; kind: string; data: string; updated_at: number };
function indexStatements(owner: string, rows: IndexRow[], generation: number, db: D1Database): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  const generationGuard = 'EXISTS (SELECT 1 FROM memory_index_meta g WHERE g.owner=? AND g.generation=?)';
  for (const row of rows) {
    const { title, body } = indexText(row.data);
    const guard = forgottenContextGuard(owner, [{ kind: row.kind, id: row.id }]);
    statements.push(db.prepare(`DELETE FROM memory_fts WHERE rowid IN (SELECT rowid FROM records WHERE owner=? AND id=?) AND ${generationGuard}`).bind(owner, row.id, owner, generation));
    // Text row: exact revision AND exact bytes read (a same-millisecond content change is refused), same generation, real fence guard.
    statements.push(db.prepare(`INSERT INTO memory_fts(rowid, owner, record_id, kind, revision, title, body) SELECT rowid, owner, id, kind, updated_at, ?, ? FROM records WHERE owner=? AND kind=? AND id=? AND updated_at=? AND data=? AND ${generationGuard} ${guard.sql}`).bind(title, body, owner, row.kind, row.id, row.updated_at, row.data, owner, generation, ...guard.bindings));
    // Fenced snapshot only: a content-free placeholder at the exact revision AND exact bytes, inserted only when the
    // fence guard actually blocks this snapshot. A snapshot whose bytes changed in the same millisecond gets nothing
    // (the row stays visibly dirty and is re-read); it is never acknowledged by a placeholder.
    statements.push(db.prepare(`INSERT INTO memory_fts(rowid, owner, record_id, kind, revision, title, body) SELECT rowid, owner, id, kind, updated_at, '', '' FROM records WHERE owner=? AND kind=? AND id=? AND updated_at=? AND data=? AND ${generationGuard} AND NOT (1=1 ${guard.sql})`).bind(owner, row.kind, row.id, row.updated_at, row.data, owner, generation, ...guard.bindings));
  }
  return statements;
}

/**
 * Indexes dirty rows at the cursor and canonical rows beyond the owner's keyset cursor, oldest first, in one
 * atomic batch. Each text insert is INSERT...SELECT from `records` at the exact revision and exact bytes,
 * guarded by the real private-context guard and by the index generation, all in the same statement. A row
 * fenced, deleted, re-revised or rebuilt between the read and the batch contributes no text, and the cursor
 * only advances for the same generation.
 */
export async function backfillMemoryIndex(owner: string, limit = MEMORY_INDEX_BACKFILL_BATCH, db: D1Database = database()): Promise<{ indexed: number; complete: boolean; indexedThrough: number; generation: number; blocked?: string }> {
  const ready = await memoryIndexReadiness(db);
  if (!ready.ready) return { indexed: 0, complete: false, indexedThrough: 0, generation: 0, blocked: ready.reason };
  const meta = await readMeta(owner, db);
  const size = Math.max(1, Math.min(limit, 500));
  const page = (await db.prepare(`SELECT id, kind, data, updated_at FROM records WHERE (${DIRTY_AT_CURSOR}) OR (${BEYOND_CURSOR}) ORDER BY updated_at ASC, id ASC LIMIT ?`).bind(owner, meta.indexed_through, owner, meta.indexed_through, meta.indexed_through, meta.cursor_id, size + 1).all<IndexRow>()).results || [];
  const complete = page.length <= size;
  const rows = page.slice(0, size);
  const last = rows[rows.length - 1];
  const statements = indexStatements(owner, rows, meta.generation, db);
  if (last) statements.push(db.prepare('UPDATE memory_index_meta SET indexed_through=?, cursor_id=?, updated_at=? WHERE owner=? AND generation=? AND (indexed_through<? OR (indexed_through=? AND cursor_id<?))').bind(last.updated_at, last.id, Date.now(), owner, meta.generation, last.updated_at, last.updated_at, last.id));
  if (statements.length) await db.batch(statements);
  return { indexed: rows.length, complete, indexedThrough: last ? Number(last.updated_at) : meta.indexed_through, generation: meta.generation };
}

/** Re-indexes rows anywhere at or before the cursor whose index row was dropped by a raw write; never moves the cursor. */
export async function reconcileMemoryIndex(owner: string, limit = MEMORY_INDEX_BACKFILL_BATCH, db: D1Database = database()): Promise<{ indexed: number; complete: boolean; blocked?: string }> {
  const ready = await memoryIndexReadiness(db);
  if (!ready.ready) return { indexed: 0, complete: false, blocked: ready.reason };
  const meta = await readMeta(owner, db);
  const size = Math.max(1, Math.min(limit, 500));
  const page = (await db.prepare(`SELECT id, kind, data, updated_at FROM records WHERE owner=? AND kind IN ${KIND_LIST} AND ${NO_INDEX_ROW} ORDER BY updated_at ASC, id ASC LIMIT ?`).bind(owner, size + 1).all<IndexRow>()).results || [];
  const rows = page.slice(0, size);
  const statements = indexStatements(owner, rows, meta.generation, db);
  if (statements.length) await db.batch(statements);
  return { indexed: rows.length, complete: page.length <= size };
}

export async function rebuildMemoryIndex(owner: string, db: D1Database = database(), maxBatches = 1_000): Promise<{ indexed: number; batches: number }> {
  await db.batch([
    db.prepare('DELETE FROM memory_fts WHERE owner=?').bind(owner),
    db.prepare("INSERT INTO memory_index_meta(owner, indexed_through, cursor_id, generation, updated_at) VALUES (?,0,'',1,?) ON CONFLICT(owner) DO UPDATE SET indexed_through=0, cursor_id='', generation=memory_index_meta.generation+1, updated_at=excluded.updated_at").bind(owner, Date.now()),
  ]);
  let indexed = 0, batches = 0;
  for (; batches < maxBatches;) {
    const step = await backfillMemoryIndex(owner, 500, db);
    indexed += step.indexed; batches++;
    if (step.complete) break;
  }
  return { indexed, batches };
}

/** Deletion closure helper: ids whose record or recognised ancestry carries a forget fence, checked with the real guard, one bound SELECT per id in a single batch. */
export async function memoryFencedIds(owner: string, references: ReadonlyArray<{ kind: string; id: string }>, db: D1Database = database()): Promise<Set<string>> {
  if (!references.length) return new Set();
  const results = await db.batch(references.map(reference => { const guard = forgottenContextGuard(owner, [reference]); return db.prepare(`SELECT 1 AS clear WHERE 1=1 ${guard.sql}`).bind(...guard.bindings); }));
  return new Set(references.filter((_, index) => !(results[index]?.results?.length)).map(reference => reference.id));
}

/** Orphan sweep for lifecycle paths that delete canonical rows outside forgetPrivateRecord (source revocation, conversation deletion): removes index rows with no canonical row at the same revision. Run in the same batch as the deletes. */
export function memoryIndexSweepStatement(db: D1Database, owner: string): D1PreparedStatement {
  return db.prepare('DELETE FROM memory_fts WHERE owner=? AND NOT EXISTS (SELECT 1 FROM records r WHERE r.owner=memory_fts.owner AND r.kind=memory_fts.kind AND r.id=memory_fts.record_id AND r.updated_at=memory_fts.revision)').bind(owner);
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
