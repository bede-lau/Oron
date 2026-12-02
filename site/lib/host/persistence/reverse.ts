/**
 * Reverse recovery: returns the writes a cut-over target accepted to the populated store it was cut over from.
 * It applies a digest-bound delta of before and after images, guarded per change, to a store that must still be
 * at the cutover baseline. Anything else is quarantined and nothing is written.
 * Design, limits and operator prerequisites: docs/vercel-runtime/ROLLBACK.md. It has only ever run on fixtures.
 * It performs no outbound request and writes nothing to the console.
 */
import { ADMISSION_PREFIX, FREEZE_KEY, HOLD_KEY, OBJECT_OP_PREFIX, confirmQuiescent, freezeStatus, type SourceDigest } from "../cutover/admission";
import { MigrationError, assertRestoreVerified, exportSnapshot, manifestDigest, rehearsalInternals, type Archive, type EncodedRow, type Manifest, type ObjectEntry, type SnapshotTable } from "./rehearsal";

const { TABLES, sha256, quote, pkOf, readPage, columnsOf, schemaDigest, listKeys, describeObject, archivedChunk, archivedObject, objectOwner } = rehearsalInternals;
type Stores = { db: D1Database; bucket: R2Bucket };
type Side = { manifest: Manifest; archive: Archive };

export type RowChange = { pk: string; before: EncodedRow | null; after: EncodedRow | null };
export type ObjectChange = { key: string; before: ObjectEntry | null; after: ObjectEntry | null };
/** `from` is the state the receiving store must be in, `to` the state it ends in. Every field is covered by the digest. */
export type Delta = {
  version: 1; from: string; to: string; schemaDigest: string;
  /** The frozen generation of each side this delta was computed for. */
  generations: { source: { epoch: number; digest: string }; target: { epoch: number } };
  tables: Array<{ name: string; columns: string[]; changes: RowChange[] }>;
  objects: ObjectChange[];
  /** What the delta deliberately does not carry. Counts and a digest only: no key, account or value. */
  notCarried: {
    /** Rows that belong to one host's sign-in and mean nothing on the other. Kept as a separate backup. */
    hostLocal: { prefix: string; rows: number; digest: string };
    /** Objects whose `contentDisposition` the store that took over cannot keep. */
    contentDisposition: { kept: number; absent: number };
  };
};
/**
 * The identity link rows of the host that took over. They map that host's sign-in to an account and are not
 * application data: the receiving host signs in natively and must not receive them, and a later cutover needs them back.
 * The prefix is the one the identity link contract owns; this module only reads it.
 */
export const HOST_LOCAL_PREFIX = "identity-link:";
const hostLocal = (table: string, pk: string) => table === "keys" && pk.startsWith(HOST_LOCAL_PREFIX);
export type HostLocalBackup = { version: 1; prefix: string; of: string; columns: string[]; rows: EncodedRow[]; digest: string };
/** The last known host-local rows of an export, proven against its manifest. Stored by the operator apart from the delta. */
export async function hostLocalBackup(side: Side): Promise<HostLocalBackup> {
  const keys = await archivedRows(side, "keys"), rows = [...keys.rows.entries()].filter(([pk]) => hostLocal("keys", pk)).sort(([left], [right]) => left < right ? -1 : 1).map(([, row]) => row);
  return { version: 1, prefix: HOST_LOCAL_PREFIX, of: await manifestDigest(side.manifest), columns: keys.columns, rows, digest: await sha256(JSON.stringify([keys.columns, rows])) };
}
export const deltaDigest = (delta: Delta) => sha256(JSON.stringify(delta));
export type DeltaSummary = { rows: { added: number; updated: number; deleted: number }; objects: { added: number; updated: number; deleted: number } };
export function summarize(delta: Delta): DeltaSummary {
  const count = (items: Array<{ before: unknown; after: unknown }>) => ({ added: items.filter(item => !item.before).length, updated: items.filter(item => item.before && item.after).length, deleted: items.filter(item => !item.after).length });
  return { rows: count(delta.tables.flatMap(table => table.changes)), objects: count(delta.objects) };
}

const tableOf = (name: string): SnapshotTable => {
  const table = TABLES.find(item => item.name === name);
  if (!table) throw new MigrationError("unknown_table", "That table is outside the known inventory.");
  return table;
};
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const sameObject = (left: ObjectEntry | null, right: ObjectEntry | null) => (!left && !right) || (Boolean(left) && Boolean(right) && left!.sha256 === right!.sha256 && left!.size === right!.size && left!.contentType === right!.contentType && left!.contentDisposition === right!.contentDisposition);

/** Every archived row of one side, each chunk proven against its manifest as it is read. */
async function archivedRows(side: Side, name: string) {
  const table = tableOf(name), entry = side.manifest.tables.find(item => item.name === name);
  if (!entry) throw new MigrationError("schema_mismatch", `Table ${name} is missing from a manifest.`);
  const rows = new Map<string, EncodedRow>();
  for (let index = 0; index < entry.chunks.length; index += 1) for (const row of await archivedChunk(side.archive, side.manifest, entry, index)) rows.set(pkOf(row, entry.columns, table), row);
  if (rows.size !== entry.rows) throw new MigrationError("digest_mismatch", `Table ${name} does not hold the rows its manifest counts.`);
  return { columns: entry.columns, rows };
}

/**
 * Computes the changes between the immutable cutover baseline and a frozen export of the store that took over.
 * Both are read from their archives and proven against their manifests. Nothing is read from a live store.
 */
export async function buildDelta(input: { baseline: Side; current: Side; generations: Delta["generations"]; /** Fields the store that took over does not keep. */ notKept?: Array<"contentDisposition"> }): Promise<Delta> {
  const { baseline, current } = input, lossy = Boolean(input.notKept?.includes("contentDisposition")), disposition = { kept: 0, absent: 0 };
  if (baseline.manifest.schemaDigest !== current.manifest.schemaDigest) throw new MigrationError("schema_mismatch", "The two exports have different schemas. A reverse delta carries rows, not schema changes.");
  const tables: Delta["tables"] = [];
  for (const table of TABLES) {
    const before = await archivedRows(baseline, table.name), after = await archivedRows(current, table.name);
    if (!same(before.columns, after.columns)) throw new MigrationError("schema_mismatch", `Table ${table.name} has different columns in the two exports.`);
    const owner = before.columns.indexOf("owner"), changes: RowChange[] = [];
    for (const pk of [...new Set([...before.rows.keys(), ...after.rows.keys()])].sort()) {
      const was = before.rows.get(pk) ?? null, now = after.rows.get(pk) ?? null;
      if (hostLocal(table.name, pk)) continue;
      if (same(was, now)) continue;
      if (table.name === "keys" && pk.startsWith("migration:")) throw new MigrationError("conflict", "A migration control row is in an export.");
      // A row keeps its account. A change of owner is never carried back as an update.
      if (was && now && owner >= 0 && !same(was[owner], now[owner])) throw new MigrationError("cross_owner_link", `A ${table.name} row changed owner after the cutover.`);
      changes.push({ pk, before: was, after: now });
    }
    tables.push({ name: table.name, columns: before.columns, changes });
  }
  const was = new Map(baseline.manifest.objects.items.map(item => [item.key, item])), now = new Map(current.manifest.objects.items.map(item => [item.key, item]));
  const objects: ObjectChange[] = [], local = await hostLocalBackup(current);
  for (const key of [...new Set([...was.keys(), ...now.keys()])].sort()) {
    const before = was.get(key) ?? null, found = now.get(key) ?? null;
    // A store that cannot keep the field reports none. The receiving store keeps the value it already has for
    // that key; an object created after the cutover never had one there, and is counted.
    let after = found;
    if (lossy && found && found.contentDisposition === null) {
      if (before?.contentDisposition) { after = { ...found, contentDisposition: before.contentDisposition }; disposition.kept += 1; }
      else if (!before) disposition.absent += 1;
    }
    if (sameObject(before, after)) continue;
    if (after && objectOwner(key) === null) throw new MigrationError("unclassified_object", "An object outside the known owner layout is in the export.");
    if (before) await archivedObject(baseline.archive, baseline.manifest, before);
    if (after) await archivedObject(current.archive, current.manifest, after);
    objects.push({ key, before, after });
  }
  return { version: 1, from: await manifestDigest(baseline.manifest), to: await manifestDigest(current.manifest), schemaDigest: baseline.manifest.schemaDigest, generations: input.generations, tables, objects, notCarried: { hostLocal: { prefix: HOST_LOCAL_PREFIX, rows: local.rows.length, digest: local.digest }, contentDisposition: disposition } };
}

/** The same delta in the other direction: it returns a store at `to` to `from`, using the before images. */
export function invertDelta(delta: Delta, generations: Delta["generations"]): Delta {
  return { ...delta, from: delta.to, to: delta.from, generations, tables: delta.tables.map(table => ({ ...table, changes: table.changes.map(change => ({ pk: change.pk, before: change.after, after: change.before })) })), objects: delta.objects.map(item => ({ key: item.key, before: item.after, after: item.before })) };
}

export type Hold =
  | { role: "source"; delta: string; epoch: number; heldAt: number }
  | { role: "target"; delta: string; from: string; to: string; epoch: number; token: string; expiresAt: number; status: "applying" | "quarantined" | "verified"; conflicts?: Conflict[] };
/** What diverged, without the identifier: a short hash lets an operator with store access find the item. */
export type Conflict = { where: string; item: string; found: "changed" | "added" | "removed" };
async function readHold(db: D1Database): Promise<{ raw: string; hold: Hold } | null> {
  const raw = await db.prepare("SELECT value FROM keys WHERE key=?").bind(HOLD_KEY).first<string>("value");
  return raw ? { raw, hold: JSON.parse(raw) as Hold } : null;
}
export async function holdStatus(db: D1Database) {
  const held = await readHold(db);
  if (!held) return null;
  return held.hold.role === "target" ? { ...held.hold, token: "" } : held.hold;
}

/**
 * Closes the store that took over for good, once it is proven to be the frozen generation the delta was computed
 * from: restored from the cutover baseline, drained in this epoch, unchanged since, and equal to the export.
 */
export async function holdSource(input: Stores & { delta: Delta; expectedDigest: string; baselineDigest: string; current: Manifest; now: () => number; digest?: SourceDigest }) {
  const { db, bucket, delta } = input;
  if (await deltaDigest(delta) !== input.expectedDigest || delta.from !== input.baselineDigest || await manifestDigest(input.current) !== delta.to) throw new MigrationError("digest_mismatch", "The delta is not the one the operator approved.");
  await assertRestoreVerified({ db, bucket }, input.baselineDigest);
  let quiet: { epoch: number; digest: string };
  try { quiet = await confirmQuiescent({ db, bucket }, { epoch: delta.generations.source.epoch, now: input.now(), digest: input.digest }); }
  catch (error) { throw new MigrationError("not_frozen", "The store that took over is not frozen in the delta's generation, or changed after it drained.", { cause: error }); }
  if (quiet.digest !== delta.generations.source.digest) throw new MigrationError("source_changed", "The store that took over drained to a different state than the delta records.");
  await requireState({ db, bucket }, input.current, "source_changed", "The store that took over no longer equals the export the delta was computed from.");
  const existing = await readHold(db);
  if (existing) {
    if (existing.hold.role !== "source" || existing.hold.delta !== input.expectedDigest) throw new MigrationError("mixed_epochs", "This store is held for another recovery.");
    return existing.hold;
  }
  const hold: Hold = { role: "source", delta: input.expectedDigest, epoch: quiet.epoch, heldAt: input.now() };
  // Held only while still frozen in that epoch, in one statement.
  const written = await db.prepare("INSERT INTO keys (key,value,updated_at) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.epoch')=? AND json_extract(value,'$.status')='drained') AND NOT EXISTS (SELECT 1 FROM keys WHERE key=?)")
    .bind(HOLD_KEY, JSON.stringify(hold), hold.heldAt, FREEZE_KEY, quiet.epoch, HOLD_KEY).run();
  if (!written.meta.changes) throw new MigrationError("not_frozen", "The store that took over thawed before it could be held.");
  return hold;
}

const discard: Archive = { async writeChunk() {}, async readChunk() { return null; }, async writeObject() {}, async readObject() { return null; } };
/** The store holds exactly the manifest's rows and objects, and passes the owner link check. */
async function requireState(stores: Stores, manifest: Manifest, code: "source_changed" | "digest_mismatch", message: string) {
  const actual = await exportSnapshot({ ...stores, archive: discard, now: () => manifest.createdAt, pageSize: manifest.pageSize, epoch: manifest.epoch });
  if (actual.schemaDigest !== manifest.schemaDigest || !same(actual.tables, manifest.tables) || !same(actual.objects, manifest.objects)) throw new MigrationError(code, message);
}

const bound = (table: SnapshotTable) => table.integerPk ? "CAST(? AS INTEGER)" : "?";
/** A condition that holds when the row with this key is exactly `row`, or is absent when `row` is null. */
function rowIs(table: SnapshotTable, columns: string[], pk: string, row: EncodedRow | null): { sql: string; values: string[] } {
  const where = `${quote(table.pk)}=${bound(table)}`;
  if (!row) return { sql: `NOT EXISTS (SELECT 1 FROM ${quote(table.name)} WHERE ${where})`, values: [pk] };
  const values = [pk], parts = [where];
  row.forEach((cell, index) => {
    if (cell[0] === "null") { parts.push(`${quote(columns[index])} IS NULL`); return; }
    parts.push(`typeof(${quote(columns[index])})=? AND CAST(${quote(columns[index])} AS TEXT)=?`);
    values.push(cell[0], cell[1]);
  });
  return { sql: `EXISTS (SELECT 1 FROM ${quote(table.name)} WHERE ${parts.join(" AND ")})`, values };
}
const FAIL = "INSERT INTO keys (key,value,updated_at) SELECT NULL,'',0 WHERE ";
/** Fails its batch unless this lease is current, the store is still frozen and drained in its epoch, and no writer is admitted. */
const generationGuard = (db: D1Database, token: string, epoch: number, now: number) => db.prepare(`${FAIL}NOT EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.token')=? AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)>?) OR NOT EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.epoch')=? AND json_extract(value,'$.status')='drained') OR EXISTS (SELECT 1 FROM keys WHERE key>=? AND key<?)`)
  .bind(HOLD_KEY, token, now, FREEZE_KEY, epoch, ADMISSION_PREFIX, ADMISSION_PREFIX.slice(0, -1) + ";");
/** Fails its batch unless the row is the change's before image, or already its after image (an identical retry). */
function baseGuard(db: D1Database, table: SnapshotTable, columns: string[], change: RowChange) {
  const before = rowIs(table, columns, change.pk, change.before), after = rowIs(table, columns, change.pk, change.after);
  return db.prepare(`${FAIL}NOT ((${before.sql}) OR (${after.sql}))`).bind(...before.values, ...after.values);
}
function writeChange(db: D1Database, table: SnapshotTable, columns: string[], change: RowChange) {
  if (!change.after) return db.prepare(`DELETE FROM ${quote(table.name)} WHERE ${quote(table.pk)}=${bound(table)}`).bind(change.pk);
  return db.prepare(`INSERT OR REPLACE INTO ${quote(table.name)} (${columns.map(quote).join(",")}) VALUES (${change.after.map(cell => cell[0] === "integer" ? "CAST(? AS INTEGER)" : "?").join(",")})`).bind(...change.after.map(cell => cell[0] === "null" ? null : cell[1]));
}

async function requireLease(db: D1Database, token: string, now: number) {
  const held = await readHold(db);
  if (!held || held.hold.role !== "target" || held.hold.token !== token || held.hold.expiresAt <= now) throw new MigrationError("stale_lease", "This recovery lease is no longer current.");
  return held as { raw: string; hold: Extract<Hold, { role: "target" }> };
}
async function requireFrozen(db: D1Database, epoch: number) {
  const status = await freezeStatus(db);
  if (!status.freeze || status.freeze.epoch !== epoch || status.freeze.status !== "drained" || status.admissions.length) throw new MigrationError("not_frozen", "The receiving store is not frozen and drained in the delta's generation.");
}
const short = async (value: string) => (await sha256(value)).slice(0, 16);

/** Compares the receiving store with the baseline. Each item must be at the baseline, or at a change's after image. */
/** The receiving store holds exactly the baseline with every change of the delta applied, and passes the owner link check. */
async function requireRecovered(stores: Stores, delta: Delta, baseline: Side, message: string) {
  if (await manifestDigest(baseline.manifest) !== delta.from) throw new MigrationError("digest_mismatch", "The baseline is not the one this delta was computed from.");
  await exportSnapshot({ ...stores, archive: discard, now: () => 0, epoch: "recovered" });
  const found = await divergence(stores, delta, baseline);
  if (found.conflicts.length || found.pendingRows || found.pendingObjects) throw new MigrationError("digest_mismatch", message);
}
async function divergence(stores: Stores, delta: Delta, baseline: Side): Promise<{ conflicts: Conflict[]; pendingRows: number; pendingObjects: number }> {
  const conflicts: Conflict[] = [];
  let pendingRows = 0, pendingObjects = 0;
  for (const entry of delta.tables) {
    const table = tableOf(entry.name), expected = await archivedRows(baseline, entry.name);
    if (!same(await columnsOf(stores.db, table), entry.columns)) throw new MigrationError("schema_mismatch", `Table ${entry.name} has different columns in the receiving store.`);
    const changes = new Map(entry.changes.map(change => [change.pk, change])), seen = new Set<string>();
    let after: string | null = null;
    for (;;) {
      const rows: EncodedRow[] = await readPage(stores.db, table, entry.columns, after, 500);
      for (const row of rows) {
        const pk = pkOf(row, entry.columns, table), change = changes.get(pk), base = expected.rows.get(pk) ?? null;
        seen.add(pk);
        if (change ? same(row, change.after) : same(row, base)) continue;
        if (change && same(row, change.before)) { pendingRows += 1; continue; }
        conflicts.push({ where: entry.name, item: await short(pk), found: base ? "changed" : "added" });
      }
      if (rows.length < 500) break;
      after = pkOf(rows[rows.length - 1], entry.columns, table);
    }
    for (const pk of new Set([...expected.rows.keys(), ...changes.keys()])) {
      if (seen.has(pk)) continue;
      const change = changes.get(pk);
      if (change ? !change.after : false) continue;
      if (change && !change.before) { pendingRows += 1; continue; }
      conflicts.push({ where: entry.name, item: await short(pk), found: "removed" });
    }
  }
  const expected = new Map(baseline.manifest.objects.items.map(item => [item.key, item])), changes = new Map(delta.objects.map(item => [item.key, item]));
  const present = new Set((await listKeys(stores.bucket)).map(item => item.key));
  for (const key of new Set([...present, ...expected.keys(), ...changes.keys()])) {
    const actual = present.has(key) ? (await describeObject(stores.bucket, key))?.entry ?? null : null, change = changes.get(key), base = expected.get(key) ?? null;
    if (change ? sameObject(actual, change.after) : sameObject(actual, base)) continue;
    if (change && sameObject(actual, change.before)) { pendingObjects += 1; continue; }
    conflicts.push({ where: "objects", item: await short(key), found: !actual ? "removed" : base ? "changed" : "added" });
  }
  return { conflicts, pendingRows, pendingObjects };
}

const OP_END = OBJECT_OP_PREFIX.slice(0, -1) + ";", NO_OPEN_OP = "NOT EXISTS (SELECT 1 FROM keys WHERE key>=? AND key<?)";
/**
 * An object store call a recovery issued and has not seen settle. The object store has no transaction with the
 * database and no lease, so a call that is in flight when its executor is paused can land at any later time.
 * While a row exists nothing else may take over, verify, release or thaw. The row names the item by hash only.
 */
export type ObjectOperation = { id: string; token: string; delta: string; op: "put" | "delete"; item: string; openedAt: number; /** Set when the call failed without proof that no request was sent. */ ambiguous?: { at: number; observed: "before" | "after" | "other" } };
/**
 * Thrown only by code that knows no request left the process, such as an adapter refusing an argument before
 * it builds the request. Every other failure of an object store call (a timeout, a disconnect, an unknown
 * error) is ambiguous: the remote operation may still be running or may still start.
 */
export class NotDispatchedError extends Error {
  constructor(message: string, options?: ErrorOptions) { super(message, options); this.name = "NotDispatchedError"; }
}
/**
 * Positive evidence, from outside this process, that the call is no longer running at the provider. An operator
 * supplies it. `provider-confirmed` is the provider's own record that the request completed or never arrived.
 * `provider-operation-bound` is a documented limit the provider enforces on one operation, counted from the
 * moment the executor is known to have stopped. The reference is stored as a hash.
 */
export type Settlement =
  | { basis: "provider-confirmed"; reference: string }
  | { basis: "provider-operation-bound"; reference: string; boundMs: number; executorStoppedAt: number };
export const OBJECT_SETTLED_PREFIX = "migration:object-settled:";
export async function openObjectOperations(db: D1Database): Promise<ObjectOperation[]> {
  const rows = await db.prepare("SELECT key,value FROM keys WHERE key>=? AND key<? ORDER BY key").bind(OBJECT_OP_PREFIX, OP_END).all<{ key: string; value: string }>();
  return rows.results.map(row => ({ id: row.key.slice(OBJECT_OP_PREFIX.length), ...JSON.parse(row.value) as Omit<ObjectOperation, "id"> }));
}
const unsettled = () => new MigrationError("object_unsettled", "An object store call of an earlier recovery run has not settled. Nothing proceeds until it returns, or an operator confirms that run has stopped and the stored outcome is reconciled.");
async function requireSettled(db: D1Database) {
  if (await db.prepare("SELECT 1 AS open FROM keys WHERE key>=? AND key<? LIMIT 1").bind(OBJECT_OP_PREFIX, OP_END).first()) throw unsettled();
}
/**
 * The operator's way past a call whose executor died or hung. It needs the attestation that the executor has
 * stopped, an expired lease, and a stored outcome that is exactly the before or the after image. Anything else
 * stays closed for a manual repair. An executor that was attested stopped and is not can still write later;
 * that is what the attestation is for, as with a crashed writer's admission.
 */
export async function settleObjectOperation(input: Stores & { delta: Delta; expectedDigest: string; id: string; executorConfirmedStopped: boolean; settlement?: Settlement; now: () => number }) {
  const { db, bucket, delta } = input;
  if (await deltaDigest(delta) !== input.expectedDigest) throw new MigrationError("digest_mismatch", "The delta is not the one the operator approved.");
  if (input.executorConfirmedStopped !== true) throw new MigrationError("object_unsettled", "An open object store call is only closed for an executor an operator confirms has stopped.");
  const key = OBJECT_OP_PREFIX + input.id, raw = await db.prepare("SELECT value FROM keys WHERE key=?").bind(key).first<string>("value");
  if (!raw) return { settled: false as const };
  const operation = JSON.parse(raw) as Omit<ObjectOperation, "id">, held = await readHold(db);
  if (!held || held.hold.role !== "target" || held.hold.delta !== input.expectedDigest || operation.delta !== input.expectedDigest) throw new MigrationError("mixed_epochs", "This store holds another recovery.");
  if (held.hold.token === operation.token && held.hold.status === "applying" && held.hold.expiresAt > input.now()) throw new MigrationError("restore_in_progress", "The run that issued this call still holds its lease.");
  // A stopped executor and a snapshot of the object do not prove a request it sent has drained.
  const settlement = input.settlement;
  if (!settlement || typeof settlement.reference !== "string" || settlement.reference.trim().length < 8) throw new MigrationError("object_unsettled", "Closing an open object store call needs positive evidence from the provider that the request is no longer running.");
  if (settlement.basis === "provider-operation-bound") {
    if (!Number.isSafeInteger(settlement.boundMs) || settlement.boundMs <= 0 || !Number.isSafeInteger(settlement.executorStoppedAt) || settlement.executorStoppedAt > input.now()) throw new MigrationError("object_unsettled", "The provider's operation bound and the time the executor stopped are required.");
    if (input.now() < Math.max(settlement.executorStoppedAt, operation.openedAt) + settlement.boundMs) throw new MigrationError("object_unsettled", "The provider's operation bound has not yet passed since the executor stopped.");
  } else if (settlement.basis !== "provider-confirmed") throw new MigrationError("object_unsettled", "Unknown settlement basis.");
  let item: ObjectChange | null = null;
  for (const candidate of delta.objects) if (await short(candidate.key) === operation.item) item = candidate;
  if (!item) throw new MigrationError("conflict", "The open call names no object of this delta.");
  const actual = (await describeObject(bucket, item.key))?.entry ?? null;
  const outcome = sameObject(actual, item.after) ? "applied" as const : sameObject(actual, item.before) ? "not_applied" as const : null;
  if (!outcome) throw new MigrationError("conflict", "The stored object is neither the before nor the after image. Repair it by hand before closing the call.");
  // The close and its record are one batch; the record keeps the basis and a hash of the reference.
  const record = JSON.stringify({ basis: settlement.basis, reference: await sha256(settlement.reference), op: operation.op, item: operation.item, outcome, ambiguous: Boolean(operation.ambiguous), at: input.now() });
  const [, closed] = await db.batch([
    db.prepare("INSERT INTO keys (key,value,updated_at) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM keys WHERE key=? AND value=?)").bind(OBJECT_SETTLED_PREFIX + input.id, record, input.now(), key, raw),
    db.prepare("DELETE FROM keys WHERE key=? AND value=?").bind(key, raw),
  ]);
  return { settled: Boolean(closed.meta.changes), outcome };
}
export type ReverseSummary = { token: string; rowsWritten: number; rowsAlready: number; objectsWritten: number; objectsDeleted: number; objectsAlready: number };
const ROWS_PER_BATCH = 20;
/**
 * Applies an approved delta to the populated store it was computed for. Nothing is written unless the store is
 * frozen in the delta's generation and every item is at the baseline or already at its after image. A divergence
 * is recorded as a quarantine and stops the run. A rerun after a crash or a partial failure continues: each
 * change is applied from its before image or skipped at its after image, under the same guards.
 */
export async function applyDelta(input: Stores & { delta: Delta; expectedDigest: string; baseline: Side; current: Side; now: () => number; leaseMs?: number }): Promise<ReverseSummary> {
  const { db, bucket, delta, baseline, current, now } = input, leaseMs = input.leaseMs ?? 5 * 60_000;
  if (delta.version !== 1 || await deltaDigest(delta) !== input.expectedDigest) throw new MigrationError("digest_mismatch", "The delta is not the one the operator approved.");
  if (await manifestDigest(baseline.manifest) !== delta.from || await manifestDigest(current.manifest) !== delta.to) throw new MigrationError("digest_mismatch", "The exports are not the ones this delta was computed from.");
  if (await schemaDigest(db) !== delta.schemaDigest) throw new MigrationError("schema_mismatch", "The receiving store's schema differs from the delta's.");
  const epoch = delta.generations.target.epoch;
  await requireFrozen(db, epoch);
  // Every after image is proven before the first write.
  for (const item of delta.objects) if (item.after) await archivedObject(current.archive, current.manifest, item.after);
  for (const table of delta.tables) for (const change of table.changes) if (table.name === "keys" && change.pk.startsWith("migration:")) throw new MigrationError("conflict", "A migration control row is in the delta.");

  await requireSettled(db);
  const token = crypto.randomUUID(), started = now(), held = await readHold(db);
  const next: Hold = { role: "target", delta: input.expectedDigest, from: delta.from, to: delta.to, epoch, token, expiresAt: started + leaseMs, status: "applying" };
  if (!held) {
    const claimed = await db.prepare(`INSERT OR IGNORE INTO keys (key,value,updated_at) SELECT ?,?,? WHERE ${NO_OPEN_OP}`).bind(HOLD_KEY, JSON.stringify(next), started, OBJECT_OP_PREFIX, OP_END).run();
    if (!claimed.meta.changes) throw new MigrationError("restore_in_progress", "Another recovery claimed this store first.");
  } else {
    const hold = held.hold;
    if (hold.role !== "target") throw new MigrationError("mixed_epochs", "This store is held as the side that took over.");
    // A verified recovery is only followed by one that starts where it ended, such as its own inverse.
    if (hold.delta !== input.expectedDigest && !(hold.status === "verified" && hold.to === delta.from)) throw new MigrationError("mixed_epochs", "This store holds another recovery.");
    if (hold.delta === input.expectedDigest && hold.status === "verified") throw new MigrationError("already_verified", "This recovery is verified. It is not applied again.");
    if (hold.status === "applying" && hold.expiresAt > started) throw new MigrationError("restore_in_progress", "Another recovery run holds the lease.");
    const claimed = await db.prepare(`UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND ${NO_OPEN_OP}`).bind(JSON.stringify(next), started, HOLD_KEY, held.raw, OBJECT_OP_PREFIX, OP_END).run();
    if (!claimed.meta.changes) await requireSettled(db);
    if (!claimed.meta.changes) throw new MigrationError("restore_in_progress", "Another recovery claimed this store first.");
  }
  const quarantine = async (conflicts: Conflict[]) => {
    const lease = await requireLease(db, token, now());
    await db.prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?").bind(JSON.stringify({ ...lease.hold, status: "quarantined", expiresAt: 0, conflicts: conflicts.slice(0, 50) } satisfies Hold), now(), HOLD_KEY, lease.raw).run();
    return new MigrationError("quarantined", `${conflicts.length} item${conflicts.length === 1 ? "" : "s"} in the receiving store diverged from the cutover baseline. The store stays closed and the diverging data is untouched.`);
  };

  const found = await divergence({ db, bucket }, delta, baseline);
  if (found.conflicts.length) throw await quarantine(found.conflicts);

  const summary: ReverseSummary = { token, rowsWritten: 0, rowsAlready: 0, objectsWritten: 0, objectsDeleted: 0, objectsAlready: 0 };
  const metadata = (item: ObjectEntry) => ({ httpMetadata: { ...(item.contentType ? { contentType: item.contentType } : {}), ...(item.contentDisposition ? { contentDisposition: item.contentDisposition } : {}) } });
  const objectAt = async (item: ObjectChange) => {
    await requireLease(db, token, now());
    await requireFrozen(db, epoch);
    const actual = (await describeObject(bucket, item.key))?.entry ?? null;
    if (sameObject(actual, item.after)) return "after" as const;
    if (sameObject(actual, item.before)) return "before" as const;
    throw await quarantine([{ where: "objects", item: await short(item.key), found: !actual ? "removed" : "changed" }]);
  };
  /**
   * One object store call. Its row is written in the statement that proves this lease current, the store frozen
   * and no other call open, before the call is issued. It is removed only once the call has returned and the
   * stored outcome has been read back, whatever the lease is by then: that the call returned is a fact.
   */
  const objectCall = async (item: ObjectChange, op: "put" | "delete", call: () => Promise<unknown>) => {
    const id = crypto.randomUUID(), key = OBJECT_OP_PREFIX + id, opened = now();
    const value = JSON.stringify({ token, delta: input.expectedDigest, op, item: await short(item.key), openedAt: opened } satisfies Omit<ObjectOperation, "id">);
    const admitted = await db.prepare(`INSERT INTO keys (key,value,updated_at) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.token')=? AND json_extract(value,'$.status')='applying' AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)>?) AND EXISTS (SELECT 1 FROM keys WHERE key=? AND CAST(json_extract(value,'$.epoch') AS INTEGER)=? AND json_extract(value,'$.status')='drained') AND NOT EXISTS (SELECT 1 FROM keys WHERE key>=? AND key<?) AND ${NO_OPEN_OP}`)
      .bind(key, value, opened, HOLD_KEY, token, opened, FREEZE_KEY, epoch, ADMISSION_PREFIX, ADMISSION_PREFIX.slice(0, -1) + ";", OBJECT_OP_PREFIX, OP_END).run();
    if (!admitted.meta.changes) { await requireLease(db, token, now()); await requireFrozen(db, epoch); throw unsettled(); }
    let failure: unknown = null, failed = false;
    try { await call(); } catch (error) { failure = error; failed = true; }
    if (failed && failure instanceof NotDispatchedError) {
      // Nothing was sent: there is no remote operation to wait for.
      await db.prepare("DELETE FROM keys WHERE key=? AND value=?").bind(key, value).run();
      throw failure;
    }
    const actual = (await describeObject(bucket, item.key))?.entry ?? null, applied = sameObject(actual, item.after), untouched = sameObject(actual, item.before);
    if (failed) {
      // A timeout, a disconnect or any other failure: the request may still be running at the provider, or may
      // still arrive, whatever is stored right now. The call stays open and is marked; only an operator with
      // evidence from the provider closes it.
      const marked = JSON.stringify({ ...JSON.parse(value) as Omit<ObjectOperation, "id">, ambiguous: { at: now(), observed: applied ? "after" : untouched ? "before" : "other" } } satisfies Omit<ObjectOperation, "id">);
      await db.prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?").bind(marked, now(), key, value).run();
      throw new MigrationError("object_unsettled", "An object store call failed without proof that it was never sent. It stays open until the provider confirms it is no longer running.", { cause: failure });
    }
    // The call returned normally, so the provider finished it. Only a known stored outcome closes the row.
    if (!applied && !untouched) throw new MigrationError("object_unsettled", "An object store call returned and the stored object is neither image. The call stays open for an operator.");
    await db.prepare("DELETE FROM keys WHERE key=? AND value=?").bind(key, value).run();
    // A run that outlived its lease reports that, even when its last call landed.
    await requireLease(db, token, now());
    if (!applied) throw new MigrationError("batch_failed", "An object store call returned without effect. Run the recovery again.");
  };
  // Added and replaced objects first, so no restored row points at missing bytes.
  for (const item of delta.objects) {
    if (!item.after) continue;
    if (await objectAt(item) === "after") { summary.objectsAlready += 1; continue; }
    const bytes = await archivedObject(current.archive, current.manifest, item.after), options = metadata(item.after);
    // An added object is written create-only, so a late call can never replace what a later run put there.
    await objectCall(item, "put", () => bucket.put(item.key, bytes, item.before ? options : { ...options, onlyIf: { etagDoesNotMatch: "*" } }));
    summary.objectsWritten += 1;
  }
  for (const entry of delta.tables) {
    const table = tableOf(entry.name);
    for (let index = 0; index < entry.changes.length; index += ROWS_PER_BATCH) {
      const changes = entry.changes.slice(index, index + ROWS_PER_BATCH), statements = [generationGuard(db, token, epoch, now())];
      const pending: boolean[] = [];
      for (const change of changes) {
        const before = rowIs(table, entry.columns, change.pk, change.before);
        pending.push(Boolean(await db.prepare(`SELECT 1 AS at WHERE ${before.sql}`).bind(...before.values).first()));
        statements.push(baseGuard(db, table, entry.columns, change), writeChange(db, table, entry.columns, change));
      }
      try { await db.batch(statements); }
      catch (error) {
        await requireLease(db, token, now());
        await requireFrozen(db, epoch);
        throw new MigrationError("batch_failed", "A recovery batch failed and was rolled back. Run it again; a divergence will be quarantined.", { cause: error });
      }
      const written = pending.filter(Boolean).length;
      summary.rowsWritten += written;
      summary.rowsAlready += changes.length - written;
    }
  }
  // Deleted objects last, after the rows that pointed at them are gone.
  for (const item of delta.objects) {
    if (item.after) continue;
    if (await objectAt(item) === "after") { summary.objectsAlready += 1; continue; }
    await objectCall(item, "delete", () => bucket.delete(item.key));
    summary.objectsDeleted += 1;
  }
  return summary;
}

/** Recomputes the receiving store and compares it with the export it should now equal. Only a clean result under the lease marks it verified. */
export async function verifyReverse(input: Stores & { delta: Delta; expectedDigest: string; baseline: Side; current: Manifest; token: string; now: () => number }) {
  const { db, bucket, delta, now } = input;
  if (await deltaDigest(delta) !== input.expectedDigest || await manifestDigest(input.current) !== delta.to) throw new MigrationError("digest_mismatch", "The delta is not the one the operator approved.");
  await requireSettled(db);
  const held = await requireLease(db, input.token, now());
  if (held.hold.delta !== input.expectedDigest || held.hold.status !== "applying") throw new MigrationError("mixed_epochs", "This store holds another recovery.");
  await requireFrozen(db, delta.generations.target.epoch);
  await requireRecovered({ db, bucket }, delta, input.baseline, "The receiving store does not equal the baseline with the delta applied.");
  const finished = now();
  const marked = await db.prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)>? AND " + NO_OPEN_OP).bind(JSON.stringify({ ...held.hold, status: "verified" } satisfies Hold), finished, HOLD_KEY, held.raw, finished, OBJECT_OP_PREFIX, OP_END).run();
  if (!marked.meta.changes) await requireSettled(db);
  if (!marked.meta.changes) throw new MigrationError("stale_lease", "This recovery lease is no longer current.");
  return { ok: true as const };
}

/**
 * The only way the receiving store's hold is lifted: its recovery is verified, and the store that took over is
 * independently proven held for the same delta and still unchanged. That store's hold is never lifted here.
 * The receiving store stays frozen; thawing it is the operator's separate step.
 */
export async function releaseTarget(input: { target: Stores; source: Stores; expectedDigest: string; delta: Delta; baseline: Side; now: () => number; digest?: SourceDigest }) {
  if (await deltaDigest(input.delta) !== input.expectedDigest) throw new MigrationError("digest_mismatch", "The delta is not the one the operator approved.");
  await requireSettled(input.target.db);
  const target = await readHold(input.target.db), source = await readHold(input.source.db);
  if (!target || target.hold.role !== "target" || target.hold.delta !== input.expectedDigest || target.hold.status !== "verified") throw new MigrationError("not_verified", "The receiving store has no verified recovery of this delta.");
  if (!source || source.hold.role !== "source" || source.hold.delta !== input.expectedDigest) throw new MigrationError("not_verified", "The store that took over is not held for this delta.");
  try { await confirmQuiescent(input.source, { epoch: input.delta.generations.source.epoch, now: input.now(), digest: input.digest }); }
  catch (error) { throw new MigrationError("source_changed", "The store that took over is no longer frozen and unchanged.", { cause: error }); }
  await requireRecovered(input.target, input.delta, input.baseline, "The receiving store changed after it was verified.");
  const released = await input.target.db.prepare("DELETE FROM keys WHERE key=? AND value=? AND " + NO_OPEN_OP).bind(HOLD_KEY, target.raw, OBJECT_OP_PREFIX, OP_END).run();
  if (!released.meta.changes) await requireSettled(input.target.db);
  if (!released.meta.changes) throw new MigrationError("stale_lease", "The receiving store's hold changed.");
  return { released: true as const };
}
