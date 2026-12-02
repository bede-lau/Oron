/**
 * Export, protected restore and restore verification between two stores that speak the D1 and R2 contracts.
 * Design and limits: docs/vercel-runtime/PERSISTENCE.md. It has only ever run on synthetic data.
 */
import { TRANSIENT_OBJECT_PREFIXES, TRANSIENT_RECORD_KINDS, transientState } from "./transient";

export type MigrationErrorCode =
  | "object_unsettled"
  | "unsupported_value" | "unknown_table" | "schema_mismatch" | "source_changed" | "digest_mismatch" | "mixed_epochs"
  | "target_not_empty" | "restore_in_progress" | "already_verified" | "stale_lease" | "batch_failed" | "conflict"
  | "missing_object" | "cross_owner_link" | "unclassified_object" | "not_verified" | "pair_mismatch" | "not_frozen" | "quarantined" | "transient_state";
export class MigrationError extends Error {
  readonly code: MigrationErrorCode;
  constructor(code: MigrationErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MigrationError";
    this.code = code;
  }
}

type Cell = ["null"] | ["integer" | "text", string];
type EncodedRow = Cell[];
export type { EncodedRow };
export type RowChunk = { epoch: string; table: string; index: number; rows: EncodedRow[] };
export type ObjectEntry = { key: string; size: number; sha256: string; contentType: string | null; contentDisposition: string | null };
export type TableManifest = { name: string; columns: string[]; rows: number; chunks: string[]; digest: string };
export type Manifest = { version: 1; epoch: string; createdAt: number; pageSize: number; schemaDigest: string; tables: TableManifest[]; objects: { count: number; digest: string; items: ObjectEntry[] } };
/** Where exported rows and object bytes are held. A real run needs owner-controlled storage; the rehearsal uses memory. */
export interface Archive {
  writeChunk(chunk: RowChunk): Promise<void>;
  readChunk(table: string, index: number): Promise<RowChunk | null>;
  writeObject(epoch: string, key: string, bytes: Uint8Array): Promise<void>;
  readObject(key: string): Promise<{ epoch: string; bytes: Uint8Array } | null>;
}
export function createMemoryArchive(): Archive {
  const chunks = new Map<string, RowChunk>(), objects = new Map<string, { epoch: string; bytes: Uint8Array }>();
  return {
    async writeChunk(chunk) { chunks.set(`${chunk.table}/${chunk.index}`, structuredClone(chunk)); },
    async readChunk(table, index) { const chunk = chunks.get(`${table}/${index}`); return chunk ? structuredClone(chunk) : null; },
    async writeObject(epoch, key, bytes) { objects.set(key, { epoch, bytes: bytes.slice() }); },
    async readObject(key) { const item = objects.get(key); return item ? { epoch: item.epoch, bytes: item.bytes.slice() } : null; },
  };
}

import { HOST_LOCAL_KEY_FILTER } from "../host-local";
export const RESTORE_STATE_KEY = "migration:restore";
/** Objects under this prefix belong to the migration, not the application: never exported, compared or served. */
export const RESERVED_OBJECT_PREFIX = ".oron-migration/";
/** Created, if absent, in the object store before any application row or object is written. It binds that store to one database's restore. */
export const PAIR_MARKER_KEY = `${RESERVED_OBJECT_PREFIX}restore-pair.json`;
const TABLES = [
  // Host-local rows (the migration's own, sign-in sessions, the account link) are not payload: lib/host/host-local.ts.
  { name: "keys", pk: "key", integerPk: false, filter: HOST_LOCAL_KEY_FILTER },
  // Transient transport rows are outside the export namespace, like `migration:` keys: never read, digested or archived.
  { name: "records", pk: "id", integerPk: false, filter: ` AND "kind" NOT IN (${TRANSIENT_RECORD_KINDS.map(kind => `'${kind}'`).join(",")})` },
  { name: "telegram_updates", pk: "id", integerPk: true, filter: "" },
] as const;
type Table = (typeof TABLES)[number];
const OBJECT_OWNERS: Array<[string, (segment: string) => string]> = [["captures/", segment => segment], ["chat-attachments/", decodeURIComponent], ["inbox-images/", decodeURIComponent]];
const DEFAULT_PAGE = 200, MAX_PAGE = 500, OBJECT_PAGE = 1000;
type Stores = { db: D1Database; bucket: R2Bucket };

async function sha256(input: string | Uint8Array) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource))].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
export async function manifestDigest(manifest: Manifest) { return sha256(JSON.stringify(manifest)); }

async function schemaDigest(db: D1Database) {
  const rows = (await db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' AND name NOT LIKE 'libsql_%' ORDER BY type,name").all<{ type: string; name: string; tbl_name: string; sql: string | null }>()).results;
  const unknown = rows.filter(row => row.type === "table" && !TABLES.some(table => table.name === row.name)).map(row => row.name);
  if (unknown.length) throw new MigrationError("unknown_table", `Tables outside the known inventory: ${unknown.join(", ")}.`);
  for (const table of TABLES) if (!rows.some(row => row.type === "table" && row.name === table.name)) throw new MigrationError("schema_mismatch", `Table ${table.name} is missing.`);
  return sha256(JSON.stringify(rows.map(row => [row.type, row.name, row.tbl_name, (row.sql ?? "").replace(/\s+/g, " ").trim()])));
}
async function columnsOf(db: D1Database, table: Table) {
  const columns = (await db.prepare(`SELECT name FROM pragma_table_info('${table.name}') ORDER BY cid`).all<{ name: string }>()).results.map(row => row.name);
  if (!columns.includes(table.pk)) throw new MigrationError("schema_mismatch", `Table ${table.name} has no ${table.pk} column.`);
  return columns;
}
/** One bounded page in primary-key order. Values are read as their SQLite type plus exact text. */
async function readPage(db: D1Database, table: Table, columns: string[], after: string | null, limit: number): Promise<EncodedRow[]> {
  const select = columns.map((column, index) => `typeof(${quote(column)}) AS t${index}, CAST(${quote(column)} AS TEXT) AS v${index}`).join(", ");
  const cursor = after === null ? "" : ` AND ${quote(table.pk)} > ${table.integerPk ? "CAST(? AS INTEGER)" : "?"}`;
  const statement = db.prepare(`SELECT ${select} FROM ${quote(table.name)} WHERE 1=1${table.filter}${cursor} ORDER BY ${quote(table.pk)} LIMIT ?`);
  const rows = (await (after === null ? statement.bind(limit) : statement.bind(after, limit)).all<Record<string, string | null>>()).results;
  return rows.map(row => columns.map((column, index): Cell => {
    const type = row[`t${index}`], value = row[`v${index}`];
    if (type === "null") return ["null"];
    if ((type !== "integer" && type !== "text") || typeof value !== "string") throw new MigrationError("unsupported_value", `Column ${table.name}.${column} holds a ${type} value, which this export cannot carry exactly.`);
    return [type, value];
  }));
}
const pkOf = (row: EncodedRow, columns: string[], table: Table) => row[columns.indexOf(table.pk)][1] as string;
const chunkDigest = (table: string, columns: string[], rows: EncodedRow[]) => sha256(JSON.stringify({ table, columns, rows }));

/**
 * Everything an export reads, as a narrow port. The local form reads the two bindings; a remote form can read
 * the same things through bounded, authenticated requests, so the export logic and its checks run unchanged.
 */
export interface SnapshotSource {
  schemaDigest(): Promise<string>;
  columns(table: string): Promise<string[]>;
  /** Exactly `limit` rows after `after` in primary-key order, or fewer only when the table is exhausted. */
  page(table: string, columns: string[], after: string | null, limit: number): Promise<EncodedRow[]>;
  pulse(): Promise<string>;
  /** How much transient transport state the source holds. */
  transient?(): Promise<{ rows: number; objects: number }>;
  /** Every application object key and size, sorted by key. Reserved migration objects are not listed. */
  objectKeys(): Promise<Array<{ key: string; size: number }>>;
  object(key: string): Promise<{ bytes: Uint8Array; contentType: string | null; contentDisposition: string | null } | null>;
}
const tableNamed = (name: string): Table => {
  const table = TABLES.find(item => item.name === name);
  if (!table) throw new MigrationError("unknown_table", "That table is outside the known inventory.");
  return table;
};
export const SNAPSHOT_TABLES: readonly string[] = TABLES.map(table => table.name);
export const SNAPSHOT_MAX_PAGE = 500;
/** The bounded reads behind the port, for a host that serves them one request at a time. */
export const snapshotReads = {
  schemaDigest: (db: D1Database) => schemaDigest(db),
  columns: (db: D1Database, table: string) => columnsOf(db, tableNamed(table)),
  page: (db: D1Database, table: string, columns: string[], after: string | null, limit: number) => readPage(db, tableNamed(table), columns, after, pageSizeOf(limit)),
  pulse: (db: D1Database) => pulse(db),
  lastKey: (table: string, columns: string[], row: EncodedRow) => pkOf(row, columns, tableNamed(table)),
  /** The key and stored byte size of the next rows, computed by the database: no row body is read. */
  async sizes(db: D1Database, name: string, columns: string[], after: string | null, limit: number): Promise<Array<{ pk: string; bytes: number }>> {
    const table = tableNamed(name), total = columns.map(column => `COALESCE(LENGTH(CAST(${quote(column)} AS BLOB)),0)`).join("+");
    const cursor = after === null ? "" : ` AND ${quote(table.pk)} > ${table.integerPk ? "CAST(? AS INTEGER)" : "?"}`;
    const statement = db.prepare(`SELECT CAST(${quote(table.pk)} AS TEXT) AS pk, ${total} AS bytes FROM ${quote(table.name)} WHERE 1=1${table.filter}${cursor} ORDER BY ${quote(table.pk)} LIMIT ?`);
    return (await (after === null ? statement.bind(pageSizeOf(limit)) : statement.bind(after, pageSizeOf(limit))).all<{ pk: string; bytes: number }>()).results.map(row => ({ pk: String(row.pk), bytes: Number(row.bytes) }));
  },
  /** The type and stored byte size of each value of one row, without the values. */
  async shape(db: D1Database, name: string, columns: string[], pk: string): Promise<Array<{ type: string; bytes: number }> | null> {
    const table = tableNamed(name);
    const row = await db.prepare(`SELECT ${columns.map((column, index) => `typeof(${quote(column)}) AS t${index}, COALESCE(LENGTH(CAST(${quote(column)} AS BLOB)),0) AS s${index}`).join(", ")} FROM ${quote(table.name)} WHERE ${quote(table.pk)}=${table.integerPk ? "CAST(? AS INTEGER)" : "?"}${table.filter}`).bind(pk).first<Record<string, string | number>>();
    return row ? columns.map((_column, index) => ({ type: String(row[`t${index}`]), bytes: Number(row[`s${index}`]) })) : null;
  },
  /** A byte range of one value's exact text, for a row too large for one bounded answer. */
  async cell(db: D1Database, name: string, column: string, pk: string, offset: number, length: number): Promise<Uint8Array | null> {
    const table = tableNamed(name);
    if (!(await columnsOf(db, table)).includes(column)) throw new MigrationError("schema_mismatch", "That column is not in the table.");
    const hex = await db.prepare(`SELECT hex(substr(CAST(${quote(column)} AS BLOB), ?, ?)) AS part FROM ${quote(table.name)} WHERE ${quote(table.pk)}=${table.integerPk ? "CAST(? AS INTEGER)" : "?"}${table.filter}`).bind(offset + 1, length, pk).first<string>("part");
    if (hex === null || hex === undefined) return null;
    const bytes = new Uint8Array(hex.length / 2);
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    return bytes;
  },
};
export function localSnapshotSource(stores: Stores): SnapshotSource {
  return {
    schemaDigest: () => schemaDigest(stores.db),
    columns: table => columnsOf(stores.db, tableNamed(table)),
    page: (table, columns, after, limit) => readPage(stores.db, tableNamed(table), columns, after, limit),
    pulse: () => pulse(stores.db),
    transient: () => transientState(stores),
    objectKeys: () => listKeys(stores.bucket),
    async object(key) {
      const object = await stores.bucket.get(key);
      return object ? { bytes: new Uint8Array(await object.arrayBuffer()), contentType: object.httpMetadata?.contentType ?? null, contentDisposition: object.httpMetadata?.contentDisposition ?? null } : null;
    },
  };
}
async function scanTable(source: SnapshotSource, table: Table, pageSize: number, visit: (rows: EncodedRow[], index: number, columns: string[]) => Promise<void>): Promise<TableManifest> {
  const columns = await source.columns(table.name), chunks: string[] = [];
  let after: string | null = null, total = 0;
  for (;;) {
    const rows = await source.page(table.name, columns, after, pageSize);
    if (!rows.length) break;
    await visit(rows, chunks.length, columns);
    chunks.push(await chunkDigest(table.name, columns, rows));
    total += rows.length;
    after = pkOf(rows[rows.length - 1], columns, table);
    if (rows.length < pageSize) break;
  }
  return { name: table.name, columns, rows: total, chunks, digest: await sha256(chunks.join("\n")) };
}
async function listKeys(bucket: R2Bucket) {
  const found: Array<{ key: string; size: number }> = [];
  let cursor: string | undefined;
  do {
    const page: R2Objects = await bucket.list({ cursor, limit: OBJECT_PAGE });
    for (const item of page.objects) if (!item.key.startsWith(RESERVED_OBJECT_PREFIX) && !TRANSIENT_OBJECT_PREFIXES.some(prefix => item.key.startsWith(prefix))) found.push({ key: item.key, size: item.size });
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return found.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
}
async function describeObject(bucket: R2Bucket, key: string): Promise<{ entry: ObjectEntry; bytes: Uint8Array } | null> {
  const object = await bucket.get(key);
  if (!object) return null;
  const bytes = new Uint8Array(await object.arrayBuffer());
  return { bytes, entry: { key, size: bytes.byteLength, sha256: await sha256(bytes), contentType: object.httpMetadata?.contentType ?? null, contentDisposition: object.httpMetadata?.contentDisposition ?? null } };
}
const objectsDigest = (items: ObjectEntry[]) => sha256(JSON.stringify(items.map(item => [item.key, item.size, item.sha256, item.contentType])));

export type Finding = { code: MigrationErrorCode; detail: string };
function objectOwner(key: string): string | null {
  for (const [prefix, decode] of OBJECT_OWNERS) {
    if (!key.startsWith(prefix)) continue;
    const segment = key.slice(prefix.length).split("/")[0];
    try { return segment ? decode(segment) : null; } catch { return null; }
  }
  return null;
}
function objectKeysIn(value: unknown, found: Set<string>, depth = 0) {
  if (typeof value === "string") { if (OBJECT_OWNERS.some(([prefix]) => value.startsWith(prefix))) found.add(value); return; }
  if (!value || typeof value !== "object" || depth > 32) return;
  for (const item of Array.isArray(value) ? value : Object.values(value)) objectKeysIn(item, found, depth + 1);
}
/** Every object belongs to a known owner prefix, and every object key held in a record exists and belongs to that record's owner. */
async function linkFindings(source: SnapshotSource, keys: Set<string>, pageSize: number): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const key of keys) if (objectOwner(key) === null) findings.push({ code: "unclassified_object", detail: key });
  await scanTable(source, TABLES[1], pageSize, async (rows, _index, columns) => {
    const id = columns.indexOf("id"), owner = columns.indexOf("owner"), data = columns.indexOf("data");
    for (const row of rows) {
      let parsed: unknown;
      try { parsed = JSON.parse(row[data][1] ?? "null"); } catch { continue; }
      const referenced = new Set<string>();
      objectKeysIn(parsed, referenced);
      for (const key of referenced) {
        if (objectOwner(key) !== row[owner][1]) findings.push({ code: "cross_owner_link", detail: `record ${row[id][1]} refers to ${key}` });
        else if (!keys.has(key)) findings.push({ code: "missing_object", detail: `record ${row[id][1]} refers to ${key}` });
      }
    }
  });
  return findings;
}
async function pulse(db: D1Database) {
  const parts: string[] = [];
  for (const table of TABLES) {
    const row = await db.prepare(`SELECT COUNT(*) AS total, COALESCE(MAX(updated_at),0) AS newest FROM ${quote(table.name)} WHERE 1=1${table.filter}`).first<{ total: number; newest: number }>();
    parts.push(`${table.name}:${row?.total}:${row?.newest}`);
  }
  return parts.join("|");
}
const pageSizeOf = (value: number | undefined) => { const size = value ?? DEFAULT_PAGE; if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE) throw new RangeError("Page size must be 1 to 500."); return size; };

/** Reads the source through bounded pages and writes chunks and objects to the archive. It never writes to the source. */
export async function exportSnapshot(input: (Stores | { source: SnapshotSource }) & { archive: Archive; now: () => number; pageSize?: number; epoch?: string; transient?: "refuse" | "exclude" }): Promise<Manifest> {
  const { archive } = input, pageSize = pageSizeOf(input.pageSize), epoch = input.epoch ?? crypto.randomUUID();
  const source = "source" in input ? input.source : localSnapshotSource(input);
  const schema = await source.schemaDigest(), before = await source.pulse();
  // Staged uploads are not durable records and are never read into a snapshot. An export also refuses a source
  // that still holds any. Only the freeze's digest of the durable state passes "exclude", so that a source can
  // be recorded as drained before its transient state is purged and the purge does not change that digest.
  // A source that cannot report its transient state is refused, not assumed clean.
  if (input.transient !== "exclude") {
    if (!source.transient) throw new MigrationError("transient_state", "The source cannot report its transient transport state.");
    const transient = await source.transient();
    if (transient.rows || transient.objects) throw new MigrationError("transient_state", `The source holds transient transport state (${transient.rows} rows, ${transient.objects} objects). Freeze writes, purge it, then export.`);
  }
  const tables: TableManifest[] = [];
  for (const table of TABLES) tables.push(await scanTable(source, table, pageSize, (rows, index) => archive.writeChunk({ epoch, table: table.name, index, rows })));
  const listed = await source.objectKeys(), items: ObjectEntry[] = [];
  for (const { key } of listed) {
    const object = await source.object(key);
    if (!object) throw new MigrationError("source_changed", `Object ${key} disappeared during the export.`);
    await archive.writeObject(epoch, key, object.bytes);
    items.push({ key, size: object.bytes.byteLength, sha256: await sha256(object.bytes), contentType: object.contentType, contentDisposition: object.contentDisposition });
  }
  const after = await source.objectKeys();
  if (await source.pulse() !== before || JSON.stringify(after.map(item => item.key)) !== JSON.stringify(listed.map(item => item.key))) throw new MigrationError("source_changed", "The source changed during the export. Stop the writer and export again.");
  const findings = await linkFindings(source, new Set(items.map(item => item.key)), pageSize);
  if (findings.length) throw new MigrationError(findings[0].code, `The source does not pass the link check: ${findings.slice(0, 5).map(item => item.detail).join("; ")}.`);
  return { version: 1, epoch, createdAt: input.now(), pageSize, schemaDigest: schema, tables, objects: { count: items.length, digest: await objectsDigest(items), items } };
}

/** `pair` is chosen once per restore and survives a lease takeover, so a retried certification writes the same marker. */
type RestoreState = { epoch: string; manifest: string; token: string; expiresAt: number; status: "restoring" | "verified"; pair: string };
type PairMarker = { version: 1; manifest: string; epoch: string; pair: string };
const markerOf = (state: RestoreState): PairMarker => ({ version: 1, manifest: state.manifest, epoch: state.epoch, pair: state.pair });
/** The marker in this object store: absent, unreadable (`invalid`), or its content. */
async function readMarker(bucket: R2Bucket): Promise<PairMarker | "invalid" | null> {
  const object = await bucket.get(PAIR_MARKER_KEY);
  if (!object) return null;
  try {
    const value = JSON.parse(await object.text()) as Partial<PairMarker>;
    return value.version === 1 && typeof value.manifest === "string" && typeof value.epoch === "string" && typeof value.pair === "string" && value.pair ? { version: 1, manifest: value.manifest, epoch: value.epoch, pair: value.pair } : "invalid";
  } catch { return "invalid"; }
}
/**
 * Claims the object store for this restore with the store's own create-if-absent write. Whatever that write
 * reports (created, refused, or a lost response), the marker now in the store decides: this restore's own means
 * claimed, anything else means the store is not this restore's. A marker is never replaced or removed here.
 */
async function claimPair(bucket: R2Bucket, state: RestoreState) {
  const existing = await readMarker(bucket);
  if (sameMarker(existing, state)) return;
  if (existing) throw new MigrationError("pair_mismatch", "The object store is bound to another restore. Nothing was written.");
  let failure: unknown;
  try { await bucket.put(PAIR_MARKER_KEY, JSON.stringify(markerOf(state)), { httpMetadata: { contentType: "application/json" }, onlyIf: { etagDoesNotMatch: "*" } }); }
  catch (error) { failure = error; }
  const claimed = await readMarker(bucket);
  if (sameMarker(claimed, state)) return;
  if (claimed) throw new MigrationError("pair_mismatch", "Another restore claimed the object store first. Nothing was written.");
  throw new MigrationError("pair_mismatch", "The object store could not be claimed. Nothing was written.", { cause: failure });
}
const sameMarker = (marker: PairMarker | "invalid" | null, state: RestoreState) => marker !== null && marker !== "invalid" && Boolean(state.pair) && marker.pair === state.pair && marker.manifest === state.manifest && marker.epoch === state.epoch;
async function readState(db: D1Database): Promise<{ raw: string; state: RestoreState } | null> {
  const raw = await db.prepare("SELECT value FROM keys WHERE key=?").bind(RESTORE_STATE_KEY).first<string>("value");
  return raw ? { raw, state: JSON.parse(raw) as RestoreState } : null;
}
/** Fails its batch with a NOT NULL violation unless this exact unexpired lease is still current. */
const leaseGuard = (db: D1Database, token: string, now: number) => db.prepare("INSERT INTO keys (key,value,updated_at) SELECT NULL,'',0 WHERE NOT EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.token')=? AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)>?)").bind(RESTORE_STATE_KEY, token, now);
async function requireLease(db: D1Database, token: string, now: number) {
  const current = await readState(db);
  if (!current || current.state.token !== token || current.state.expiresAt <= now) throw new MigrationError("stale_lease", "This restore lease is no longer current.");
  return current;
}
async function guarded<T>(db: D1Database, token: string, now: number, statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
  try { return (await db.batch<T>([leaseGuard(db, token, now), ...statements])).slice(1); }
  catch (error) {
    await requireLease(db, token, now);
    throw new MigrationError("batch_failed", "A restore batch failed and was rolled back.", { cause: error });
  }
}
async function requireManifest(manifest: Manifest, expectedDigest: string) {
  if (manifest.version !== 1 || await manifestDigest(manifest) !== expectedDigest) throw new MigrationError("digest_mismatch", "The manifest is not the one the operator approved.");
}

/** One archived row chunk, proven to be the manifest's: present, in its place, from this export, and of the recorded digest. */
async function archivedChunk(archive: Archive, manifest: Manifest, table: TableManifest, index: number): Promise<EncodedRow[]> {
  const chunk = await archive.readChunk(table.name, index);
  if (!chunk || chunk.table !== table.name || chunk.index !== index) throw new MigrationError("digest_mismatch", `Chunk ${table.name}/${index} is missing from the archive.`);
  if (chunk.epoch !== manifest.epoch) throw new MigrationError("mixed_epochs", `Chunk ${table.name}/${index} belongs to another export.`);
  if (!chunk.rows.length || await chunkDigest(table.name, table.columns, chunk.rows) !== table.chunks[index]) throw new MigrationError("digest_mismatch", `Chunk ${table.name}/${index} does not match the manifest.`);
  return chunk.rows;
}

/** One archived object body, proven to be the manifest's: present, from this export, and of the recorded size and digest. */
async function archivedObject(archive: Archive, manifest: Manifest, item: ObjectEntry): Promise<Uint8Array> {
  const stored = await archive.readObject(item.key);
  if (!stored) throw new MigrationError("missing_object", `Object ${item.key} is missing from the archive.`);
  if (stored.epoch !== manifest.epoch) throw new MigrationError("mixed_epochs", `Object ${item.key} belongs to another export.`);
  if (stored.bytes.byteLength !== item.size || await sha256(stored.bytes) !== item.sha256) throw new MigrationError("digest_mismatch", `Object ${item.key} does not match the manifest.`);
  return stored.bytes;
}

export type RestoreSummary = { token: string; rowsWritten: number; rowsSkipped: number; objectsWritten: number; objectsSkipped: number };
/**
 * Writes an approved export into an empty target, or resumes the same restore. An existing row or object that
 * differs from the manifest stops it; an identical one is skipped. A verified target is never restored again.
 */
export async function restoreSnapshot(input: Stores & { archive: Archive; manifest: Manifest; expectedDigest: string; now: () => number; leaseMs?: number }): Promise<RestoreSummary> {
  const { db, bucket, archive, manifest, now } = input, leaseMs = input.leaseMs ?? 5 * 60_000;
  await requireManifest(manifest, input.expectedDigest);
  if (await schemaDigest(db) !== manifest.schemaDigest) throw new MigrationError("schema_mismatch", "The target schema differs from the exported schema.");
  // Check every part before the first write, so a mixed or altered archive changes nothing.
  for (const table of manifest.tables) for (let index = 0; index < table.chunks.length; index += 1) {
    await archivedChunk(archive, manifest, table, index);
  }
  if (await objectsDigest(manifest.objects.items) !== manifest.objects.digest || manifest.objects.count !== manifest.objects.items.length) throw new MigrationError("digest_mismatch", "The object list does not match the manifest.");
  for (const item of manifest.objects.items) await archivedObject(archive, manifest, item);

  const token = crypto.randomUUID(), started = now();
  const held = await readState(db), marker = await readMarker(bucket);
  const next: RestoreState = { epoch: manifest.epoch, manifest: input.expectedDigest, token, expiresAt: started + leaseMs, status: "restoring", pair: held?.state.pair || crypto.randomUUID() };
  if (!held) {
    if (marker) throw new MigrationError("target_not_empty", "The object store is already bound to another restore.");
    for (const table of TABLES) if (await db.prepare(`SELECT 1 AS found FROM ${quote(table.name)} WHERE 1=1${table.filter} LIMIT 1`).first()) throw new MigrationError("target_not_empty", `The target already holds ${table.name} rows and no restore record.`);
    if ((await listKeys(bucket)).length) throw new MigrationError("target_not_empty", "The target already holds objects and no restore record.");
    // Transient rows and objects are outside those two reads; an empty target holds none of them either.
    const stray = await transientState({ db, bucket });
    if (stray.rows || stray.objects) throw new MigrationError("target_not_empty", "The target already holds transient transport state and no restore record.");
    const claimed = await db.prepare("INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)").bind(RESTORE_STATE_KEY, JSON.stringify(next), started).run();
    if (!claimed.meta.changes) throw new MigrationError("restore_in_progress", "Another restore claimed the target first.");
  } else {
    if (held.state.epoch !== manifest.epoch || held.state.manifest !== input.expectedDigest) throw new MigrationError("mixed_epochs", "The target holds a restore from another export.");
    if (held.state.status === "verified") throw new MigrationError("already_verified", "The target is verified. It is not restored again.");
    // A marker here can only be this restore's own claim.
    if (marker && !sameMarker(marker, held.state)) throw new MigrationError("pair_mismatch", "The object store is bound to another restore. Nothing was written.");
    if (held.state.expiresAt > started) throw new MigrationError("restore_in_progress", "Another restore holds the target lease.");
    const claimed = await db.prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?").bind(JSON.stringify(next), started, RESTORE_STATE_KEY, held.raw).run();
    if (!claimed.meta.changes) throw new MigrationError("restore_in_progress", "Another restore claimed the target first.");
  }

  // The database is claimed above; the object store is claimed here. No application row or object precedes this.
  await claimPair(bucket, next);

  const summary: RestoreSummary = { token, rowsWritten: 0, rowsSkipped: 0, objectsWritten: 0, objectsSkipped: 0 };
  for (const entry of manifest.tables) {
    const table = TABLES.find(item => item.name === entry.name);
    if (!table) throw new MigrationError("unknown_table", `Table ${entry.name} is outside the known inventory.`);
    if (JSON.stringify(await columnsOf(db, table)) !== JSON.stringify(entry.columns)) throw new MigrationError("schema_mismatch", `Table ${entry.name} has different columns in the target.`);
    const insert = `INSERT INTO ${quote(table.name)} (${entry.columns.map(quote).join(",")}) VALUES `;
    for (let index = 0; index < entry.chunks.length; index += 1) {
      // Checked before the first write above, and again here: these are the rows actually written.
      const rows = await archivedChunk(archive, manifest, entry, index);
      // Rows already present in this chunk's key range must be exactly the manifest's rows.
      const first = pkOf(rows[0], entry.columns, table), last = pkOf(rows[rows.length - 1], entry.columns, table);
      const bound = table.integerPk ? "CAST(? AS INTEGER)" : "?";
      const present = new Map<string, string>();
      const select = entry.columns.map((column, position) => `typeof(${quote(column)}) AS t${position}, CAST(${quote(column)} AS TEXT) AS v${position}`).join(", ");
      for (const row of (await db.prepare(`SELECT ${select} FROM ${quote(table.name)} WHERE ${quote(table.pk)}>=${bound} AND ${quote(table.pk)}<=${bound}${table.filter}`).bind(first, last).all<Record<string, string | null>>()).results) {
        const cells = entry.columns.map((_column, position): Cell => row[`t${position}`] === "null" ? ["null"] : [row[`t${position}`] as "text", row[`v${position}`] as string]);
        present.set(pkOf(cells, entry.columns, table), JSON.stringify(cells));
      }
      const wanted = new Map(rows.map(row => [pkOf(row, entry.columns, table), JSON.stringify(row)]));
      for (const [key, value] of present) if (wanted.get(key) !== value) throw new MigrationError("conflict", `The target row ${table.name}/${key} differs from the export.`);
      const missing = rows.filter(row => !present.has(pkOf(row, entry.columns, table)));
      summary.rowsSkipped += rows.length - missing.length;
      if (!missing.length) { await requireLease(db, token, now()); continue; }
      await guarded(db, token, now(), missing.map(row => db.prepare(insert + `(${row.map(cell => cell[0] === "integer" ? "CAST(? AS INTEGER)" : "?").join(",")})`).bind(...row.map(cell => cell[0] === "null" ? null : cell[1]))));
      summary.rowsWritten += missing.length;
    }
  }
  for (const item of manifest.objects.items) {
    await requireLease(db, token, now());
    const existing = await describeObject(bucket, item.key);
    if (existing) {
      if (existing.entry.sha256 !== item.sha256 || existing.entry.size !== item.size) throw new MigrationError("conflict", `The target object ${item.key} differs from the export.`);
      summary.objectsSkipped += 1;
      continue;
    }
    // Checked before the first write above, and again here: these are the bytes actually written.
    const stored = await archivedObject(archive, manifest, item);
    await bucket.put(item.key, stored, { httpMetadata: { ...(item.contentType ? { contentType: item.contentType } : {}), ...(item.contentDisposition ? { contentDisposition: item.contentDisposition } : {}) } });
    summary.objectsWritten += 1;
  }
  return summary;
}

export type VerificationReport = { ok: boolean; findings: Finding[]; notPreserved: Array<{ key: string; field: "contentDisposition" }>; rows: number; objects: number };
/**
 * Recomputes the target's manifests and compares them with the export. Only a clean result, under the restore
 * lease, marks the target verified. `accept` names metadata fields the target store is known not to keep.
 */
export async function verifyRestore(input: Stores & { manifest: Manifest; expectedDigest: string; token: string; now: () => number; accept?: Array<"contentDisposition"> }): Promise<VerificationReport> {
  const { db, bucket, manifest, token, now } = input;
  await requireManifest(manifest, input.expectedDigest);
  const held = await requireLease(db, token, now());
  if (held.state.epoch !== manifest.epoch || held.state.manifest !== input.expectedDigest) throw new MigrationError("mixed_epochs", "The target holds a restore from another export.");
  const findings: Finding[] = [], notPreserved: VerificationReport["notPreserved"] = [];
  if (await schemaDigest(db) !== manifest.schemaDigest) findings.push({ code: "schema_mismatch", detail: "schema" });
  let rows = 0;
  for (const table of TABLES) {
    const expected = manifest.tables.find(item => item.name === table.name);
    const actual = await scanTable(localSnapshotSource({ db, bucket }), table, manifest.pageSize, async () => {});
    rows += actual.rows;
    if (!expected || expected.rows !== actual.rows || expected.digest !== actual.digest || JSON.stringify(expected.columns) !== JSON.stringify(actual.columns)) {
      const chunk = expected ? actual.chunks.findIndex((digest, index) => digest !== expected.chunks[index]) : -1;
      findings.push({ code: "digest_mismatch", detail: `table ${table.name}: ${actual.rows} rows against ${expected?.rows ?? 0}${chunk >= 0 ? `, first differing chunk ${chunk}` : ""}` });
    }
  }
  const present = new Set((await listKeys(bucket)).map(item => item.key)), expectedKeys = new Set(manifest.objects.items.map(item => item.key));
  for (const key of present) if (!expectedKeys.has(key)) findings.push({ code: "digest_mismatch", detail: `object ${key} is not in the export` });
  for (const item of manifest.objects.items) {
    const actual = present.has(item.key) ? await describeObject(bucket, item.key) : null;
    if (!actual) { findings.push({ code: "missing_object", detail: `object ${item.key}` }); continue; }
    if (actual.entry.size !== item.size || actual.entry.sha256 !== item.sha256 || actual.entry.contentType !== item.contentType) findings.push({ code: "digest_mismatch", detail: `object ${item.key}` });
    if (actual.entry.contentDisposition !== item.contentDisposition) {
      notPreserved.push({ key: item.key, field: "contentDisposition" });
      if (!input.accept?.includes("contentDisposition")) findings.push({ code: "digest_mismatch", detail: `object ${item.key}: contentDisposition was not preserved` });
    }
  }
  findings.push(...await linkFindings(localSnapshotSource({ db, bucket }), present, manifest.pageSize));
  if (!findings.length) {
    // The pair was claimed before the first write. Certification only confirms the claim; it never writes the marker.
    if (!sameMarker(await readMarker(bucket), held.state)) throw new MigrationError("pair_mismatch", "The object store does not carry this restore's claim. The target was not certified.");
    const verified: RestoreState = { ...held.state, status: "verified" };
    // The scans above take time. The same statement that certifies the target also requires the lease to be unexpired now.
    const finished = now();
    const marked = await db.prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)>?").bind(JSON.stringify(verified), finished, RESTORE_STATE_KEY, held.raw, finished).run();
    if (!marked.meta.changes) throw new MigrationError("stale_lease", "This restore lease is no longer current.");
  }
  return { ok: !findings.length, findings, notPreserved, rows, objects: present.size };
}

/**
 * The check a host composition must pass before it binds a restored pair of stores: the database holds a
 * verified restore of the approved export, and this object store carries that same restore's marker.
 */
export async function assertRestoreVerified(stores: Stores, expectedDigest: string) {
  const held = await readState(stores.db);
  if (!held || held.state.status !== "verified" || held.state.manifest !== expectedDigest) throw new MigrationError("not_verified", "This store has no verified restore of the approved export.");
  if (!sameMarker(await readMarker(stores.bucket), held.state)) throw new MigrationError("pair_mismatch", "This object store is not the one verified with this database.");
}

/** Shared with the reverse recovery module, which applies the same exact-value and validate-at-use rules. */
export const rehearsalInternals = { TABLES, sha256, quote, pkOf, readPage, columnsOf, schemaDigest, listKeys, describeObject, archivedChunk, archivedObject, objectOwner };
export type SnapshotTable = Table;
