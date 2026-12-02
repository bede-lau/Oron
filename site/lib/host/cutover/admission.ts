/**
 * Durable write admission and freeze for a cutover, kept in the source database itself.
 *
 * Every writer holds an admission row while it may write. A freeze is one row in the same table, and the
 * statement that admits a writer is the statement that checks for it, so a writer is either visible to the
 * drain or refused. Nothing here expires: an admission is removed only by the process that took it or by an
 * operator who attests that process has stopped. A drain that cannot prove zero admissions fails and the
 * source stays frozen.
 *
 * All rows live under `migration:` in `keys`, outside the application namespace and the export.
 */
import { createMemoryArchive, exportSnapshot } from "../persistence/rehearsal";

type Stores = { db: D1Database; bucket: R2Bucket };

export const FREEZE_KEY = "migration:freeze";
export const FREEZE_EPOCH_KEY = "migration:freeze-epoch";
export const ADMISSION_PREFIX = "migration:admission:";
/** While this row exists the freeze cannot be thawed. Written and removed by persistence/reverse.ts only. */
export const HOLD_KEY = "migration:hold";
/** One row per object store call a recovery has issued and not yet seen settle. */
export const OBJECT_OP_PREFIX = "migration:object-op:";
const ADMISSION_END = "migration:admission;";

export type FreezeCode = "frozen" | "already_frozen" | "not_frozen" | "stale_freeze" | "drain_timeout" | "not_drained" | "source_changed" | "not_attested" | "held";
export class FreezeError extends Error {
  readonly code: FreezeCode;
  constructor(code: FreezeCode, message: string) { super(message); this.name = "FreezeError"; this.code = code; }
}
/** A write was refused because the source is frozen. Hosts answer it with 503. */
export const isFreezeRefusal = (error: unknown): error is FreezeError => error instanceof FreezeError && error.code === "frozen";

export type AdmissionKind = "http" | "mcp" | "telegram" | "scheduler" | "callback" | "background" | "operation";
export type Admission = { id: string; instance: string; kind: AdmissionKind; admittedAt: number; background: boolean };
export type FreezeState = {
  epoch: number; token: string; status: "draining" | "drained" | "failed"; startedAt: number; deadline: number;
  digest?: string; drainedAt?: number; reason?: string; remaining?: number;
};

const admissionValue = (item: Omit<Admission, "id">) => JSON.stringify(item);

/** Admits one writer unless a freeze exists. The check and the insert are one statement. */
export async function admit(db: D1Database, item: Admission) {
  let result: D1Result;
  try {
    result = await db.prepare("INSERT INTO keys (key,value,updated_at) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM keys WHERE key=?)")
      .bind(ADMISSION_PREFIX + item.id, admissionValue(item), item.admittedAt, FREEZE_KEY).run();
  } catch (error) {
    // The outcome is unknown. The writer does not proceed, and a row that did land is removed if it can be;
    // if it cannot, it stays and a later drain fails closed on it.
    try { await release(db, item.id, 1); } catch { /* reported by the drain */ }
    throw error;
  }
  if (!result.meta.changes) throw new FreezeError("frozen", "Oron is paused for a moment. Try again shortly.");
}

/** Marks an admitted writer as carrying work handed off past its response. Informational; the row itself is what the drain counts. */
export async function markBackground(db: D1Database, id: string) {
  await db.prepare("UPDATE keys SET value=json_set(value,'$.background',json('true')) WHERE key=?").bind(ADMISSION_PREFIX + id).run();
}

export async function release(db: D1Database, id: string, attempts = 3) {
  let failure: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try { await db.prepare("DELETE FROM keys WHERE key=?").bind(ADMISSION_PREFIX + id).run(); return; }
    catch (error) { failure = error; }
  }
  throw failure;
}

export async function listAdmissions(db: D1Database): Promise<Admission[]> {
  const rows = await db.prepare("SELECT key,value FROM keys WHERE key>=? AND key<? ORDER BY key").bind(ADMISSION_PREFIX, ADMISSION_END).all<{ key: string; value: string }>();
  return (rows.results ?? []).map(row => {
    const id = row.key.slice(ADMISSION_PREFIX.length);
    try { const value = JSON.parse(row.value) as Partial<Admission>; return { id, instance: String(value.instance ?? "unknown"), kind: (value.kind ?? "operation") as AdmissionKind, admittedAt: Number(value.admittedAt) || 0, background: value.background === true }; }
    catch { return { id, instance: "unknown", kind: "operation" as const, admittedAt: 0, background: false }; }
  });
}

async function readFreeze(db: D1Database) {
  const raw = await db.prepare("SELECT value FROM keys WHERE key=?").bind(FREEZE_KEY).first<string>("value");
  if (raw === null || raw === undefined) return null;
  return { raw, state: JSON.parse(raw) as FreezeState };
}

export type FreezeStatus = { freeze: FreezeState | null; admissions: Admission[]; byInstance: Record<string, number> };
/** What an operator sees. The token is not part of it. */
export async function freezeStatus(db: D1Database): Promise<FreezeStatus> {
  const held = await readFreeze(db), admissions = await listAdmissions(db), byInstance: Record<string, number> = {};
  for (const item of admissions) byInstance[item.instance] = (byInstance[item.instance] ?? 0) + 1;
  return { freeze: held ? { ...held.state, token: "" } : null, admissions, byInstance };
}

/**
 * Starts a freeze. From the moment this statement commits no new writer is admitted. Each freeze takes the next
 * epoch, in the same batch, so an epoch is never reused after a thaw.
 */
export async function beginFreeze(db: D1Database, input: { now: number; drainMs: number }): Promise<{ epoch: number; token: string; deadline: number }> {
  const token = crypto.randomUUID(), deadline = input.now + input.drainMs;
  const results = await db.batch([
    db.prepare(`INSERT INTO keys (key,value,updated_at)
      SELECT ?, json_object('epoch', COALESCE((SELECT CAST(value AS INTEGER) FROM keys WHERE key=?),0)+1, 'token', ?, 'status', 'draining', 'startedAt', ?, 'deadline', ?), ?
      WHERE NOT EXISTS (SELECT 1 FROM keys WHERE key=?)`).bind(FREEZE_KEY, FREEZE_EPOCH_KEY, token, input.now, deadline, input.now, FREEZE_KEY),
    db.prepare(`INSERT INTO keys (key,value,updated_at)
      SELECT ?, json_extract(value,'$.epoch'), ? FROM keys WHERE key=? AND json_extract(value,'$.token')=?
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`).bind(FREEZE_EPOCH_KEY, input.now, FREEZE_KEY, token),
  ]);
  if (!results[0].meta.changes) throw new FreezeError("already_frozen", "The source is already frozen. Thaw it or continue that freeze.");
  const held = await readFreeze(db);
  if (!held || held.state.token !== token) throw new FreezeError("stale_freeze", "This freeze is no longer current.");
  return { epoch: held.state.epoch, token, deadline };
}

async function swap(db: D1Database, held: { raw: string }, next: FreezeState, now: number) {
  const result = await db.prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?").bind(JSON.stringify(next), now, FREEZE_KEY, held.raw).run();
  if (!result.meta.changes) throw new FreezeError("stale_freeze", "This freeze is no longer current.");
}
async function owned(db: D1Database, token: string) {
  const held = await readFreeze(db);
  if (!held) throw new FreezeError("not_frozen", "The source is not frozen.");
  if (held.state.token !== token) throw new FreezeError("stale_freeze", "This freeze is no longer current.");
  return held;
}

/** A digest of everything an export would carry. Migration rows and reserved objects are outside it. */
export async function sourceDigest(stores: Stores, now: number) {
  // Transient transport state (lib/host/persistence/transient.ts) is outside this digest; it is purged after the drain.
  const manifest = await exportSnapshot({ ...stores, archive: createMemoryArchive(), now: () => now, transient: "exclude" });
  const summary = JSON.stringify({ schema: manifest.schemaDigest, tables: manifest.tables.map(table => [table.name, table.rows, table.digest]), objects: [manifest.objects.count, manifest.objects.digest] });
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(summary)))].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export type SourceDigest = (stores: Stores, now: number) => Promise<string>;
export type DrainState = { status: "draining" | "drained" | "failed"; epoch: number; remaining: number; digest?: string };

/**
 * One look at the drain, without waiting. Zero admissions: records the source digest and marks the freeze
 * drained. Deadline reached with any left: marks it failed; the source stays frozen and nothing is inferred
 * about the writers. `digest` defaults to the full export digest; a host that cannot hold an export in memory
 * passes a bounded one, and must then use the same one in `confirmQuiescent`.
 */
export async function drainStep(stores: Stores, input: { token: string; now: number; digest?: SourceDigest }): Promise<DrainState> {
  const held = await owned(stores.db, input.token), epoch = held.state.epoch;
  if (held.state.status === "drained" && held.state.digest) return { status: "drained", epoch, remaining: 0, digest: held.state.digest };
  const remaining = (await listAdmissions(stores.db)).length;
  if (held.state.status === "failed") return { status: "failed", epoch, remaining };
  if (!remaining) {
    // No writer is admitted and none can be: the freeze row has been there since before this count.
    const digest = await (input.digest ?? sourceDigest)(stores, input.now);
    await swap(stores.db, held, { ...held.state, status: "drained", digest, drainedAt: input.now }, input.now);
    return { status: "drained", epoch, remaining: 0, digest };
  }
  if (input.now >= held.state.deadline) {
    await swap(stores.db, held, { ...held.state, status: "failed", reason: "drain_timeout", remaining }, input.now);
    return { status: "failed", epoch, remaining };
  }
  return { status: "draining", epoch, remaining };
}

/** Waits for every admitted writer to release. A failed drain throws and leaves the source frozen. */
export async function awaitDrain(stores: Stores, input: { token: string; now: () => number; sleep: (ms: number) => Promise<void>; pollMs?: number; digest?: SourceDigest }): Promise<{ epoch: number; digest: string }> {
  for (;;) {
    const state = await drainStep(stores, { token: input.token, now: input.now(), digest: input.digest });
    if (state.status === "drained" && state.digest) return { epoch: state.epoch, digest: state.digest };
    if (state.status === "failed") throw new FreezeError("drain_timeout", state.remaining ? `${state.remaining} admitted writer${state.remaining === 1 ? "" : "s"} did not finish in time. The source stays frozen.` : "This freeze did not drain. The source stays frozen.");
    await input.sleep(input.pollMs ?? 250);
  }
}

/** Gives a failed drain a new deadline in the same epoch. Admissions are untouched. */
export async function extendDrain(db: D1Database, input: { token: string; now: number; drainMs: number }) {
  const held = await owned(db, input.token);
  if (held.state.status !== "failed") throw new FreezeError("not_frozen", "Only a failed drain is extended.");
  const next: FreezeState = { epoch: held.state.epoch, token: held.state.token, status: "draining", startedAt: held.state.startedAt, deadline: input.now + input.drainMs };
  await swap(db, held, next, input.now);
}

/** Proof, at this moment, that the source is frozen in this epoch, drained, and unchanged since the drain. */
export async function confirmQuiescent(stores: Stores, input: { epoch: number; now: number; digest?: SourceDigest }) {
  const held = await readFreeze(stores.db);
  if (!held || held.state.epoch !== input.epoch) throw new FreezeError("stale_freeze", "The source is not frozen in this epoch.");
  if (held.state.status !== "drained" || !held.state.digest) throw new FreezeError("not_drained", "The source has not drained.");
  if ((await listAdmissions(stores.db)).length) throw new FreezeError("not_drained", "A writer is admitted. The source is not quiescent.");
  if (await (input.digest ?? sourceDigest)(stores, input.now) !== held.state.digest) throw new FreezeError("source_changed", "The source changed after it drained.");
  return { epoch: held.state.epoch, digest: held.state.digest };
}

/** Ends the freeze, including one that is still draining or has failed. Writers are admitted again; the epoch is spent. */
export async function thaw(db: D1Database, input: { token: string }) {
  // A recovery hold keeps this writer closed whatever the freeze token: it is lifted only by the recovery's own checks.
  const result = await db.prepare("DELETE FROM keys WHERE key=? AND json_extract(value,'$.token')=? AND NOT EXISTS (SELECT 1 FROM keys WHERE key=? OR (key>=? AND key<?))").bind(FREEZE_KEY, input.token, HOLD_KEY, OBJECT_OP_PREFIX, OBJECT_OP_PREFIX.slice(0, -1) + ";").run();
  if (!result.meta.changes && await db.prepare("SELECT 1 AS held FROM keys WHERE key=? OR (key>=? AND key<?)").bind(HOLD_KEY, OBJECT_OP_PREFIX, OBJECT_OP_PREFIX.slice(0, -1) + ";").first()) throw new FreezeError("held", "A recovery hold keeps this writer closed.");
  if (!result.meta.changes) throw new FreezeError("stale_freeze", "This freeze is no longer current.");
}

/**
 * Removes the admission of a process that will never release it. Only an operator can know that the process
 * has stopped, so this needs that attestation and is never called by the drain.
 */
export async function removeAdmission(db: D1Database, input: { id: string; processConfirmedStopped: boolean }) {
  if (input.processConfirmedStopped !== true) throw new FreezeError("not_attested", "Confirm that the process holding this admission has stopped.");
  const result = await db.prepare("DELETE FROM keys WHERE key=?").bind(ADMISSION_PREFIX + input.id).run();
  return { removed: Boolean(result.meta.changes) };
}

/** The token of the current freeze, for a host that has authorised an operator by other means. Never returned to a caller. */
export async function freezeToken(db: D1Database, epoch: number) {
  const held = await readFreeze(db);
  if (!held || held.state.epoch !== epoch) throw new FreezeError("stale_freeze", "The source is not frozen in this epoch.");
  return held.state.token;
}
