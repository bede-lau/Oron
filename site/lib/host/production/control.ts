/**
 * Durable activation of the production host, bound to one approved restored data generation.
 *
 * One row in `keys`, `migration:activation` (host-local, outside the export): the manifest digest and restore
 * pair it was approved for, `staged` or `active`, and an epoch. Only the operator functions here write it;
 * there is no HTTP route. Each change is one conditional statement against the exact value read, so of any
 * number of concurrent runs one wins.
 *
 * `staged`: the application may read; nothing but sign-in and account-link rows is written.
 * `active`: normal writes, behind the cutover write fence.
 *
 * Rollback order: freeze (lib/host/cutover), drain, `deactivate`, thaw. `activationGuard` reads the row before
 * every application write and sits under the fence, so that read happens inside the write's admission: a
 * writer that started before the freeze is admitted only after the thaw and then sees `staged`.
 */
import { FREEZE_KEY } from "../cutover/admission";
import { RESTORE_STATE_KEY } from "../persistence/rehearsal";
import { isReadStatement } from "../cutover/fence";

export const ACTIVATION_KEY = "migration:activation";
export type ActivationState = { v: 1; generation: string; pair: string; state: "staged" | "active"; epoch: number; changedAt: number };
export type ActivationCode = "not_verified" | "already_staged" | "not_staged" | "not_active" | "frozen" | "not_drained" | "moved" | "wrong_generation";
export class ActivationError extends Error {
  readonly code: ActivationCode;
  constructor(code: ActivationCode, message: string) { super(message); this.name = "ActivationError"; this.code = code; }
}
const DIGEST = /^[0-9a-f]{64}$/;

export async function readActivation(db: D1Database): Promise<{ raw: string; state: ActivationState } | null> {
  const raw = await db.prepare("SELECT value FROM keys WHERE key=?").bind(ACTIVATION_KEY).first<string>("value");
  if (!raw) return null;
  try {
    const state = JSON.parse(raw) as ActivationState;
    return state.v === 1 && DIGEST.test(state.generation) && typeof state.pair === "string" && (state.state === "staged" || state.state === "active") && Number.isSafeInteger(state.epoch) ? { raw, state } : null;
  } catch { return null; }
}

/** The verified restore this store holds, as SQL conditions on the restore row. Used inside each conditional write. */
const VERIFIED = `EXISTS (SELECT 1 FROM keys WHERE key='${RESTORE_STATE_KEY}' AND json_extract(value,'$.status')='verified' AND json_extract(value,'$.manifest')=? AND json_extract(value,'$.pair')=?)`;
const NOT_FROZEN = `NOT EXISTS (SELECT 1 FROM keys WHERE key='${FREEZE_KEY}')`;

async function verifiedPair(db: D1Database, generation: string) {
  if (!DIGEST.test(generation)) throw new ActivationError("not_verified", "Name the approved manifest digest.");
  const raw = await db.prepare("SELECT value FROM keys WHERE key=?").bind(RESTORE_STATE_KEY).first<string>("value");
  let restore: { status?: unknown; manifest?: unknown; pair?: unknown } = {};
  try { restore = raw ? JSON.parse(raw) : {}; } catch { restore = {}; }
  if (restore.status !== "verified" || restore.manifest !== generation || typeof restore.pair !== "string") throw new ActivationError("not_verified", "This store has no verified restore of that export.");
  return restore.pair;
}

/** Records that this store may be opened in staged mode for exactly this restored generation. */
export async function stage(db: D1Database, input: { generation: string; now: number }): Promise<ActivationState> {
  const pair = await verifiedPair(db, input.generation);
  const next: ActivationState = { v: 1, generation: input.generation, pair, state: "staged", epoch: 1, changedAt: input.now };
  const result = await db.prepare(`INSERT INTO keys (key,value,updated_at) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM keys WHERE key=?) AND ${VERIFIED}`)
    .bind(ACTIVATION_KEY, JSON.stringify(next), input.now, ACTIVATION_KEY, input.generation, pair).run();
  if (!result.meta.changes) throw new ActivationError("already_staged", "This store already has an activation record, or its restore changed.");
  return next;
}

async function swap(db: D1Database, input: { generation: string; epoch: number; now: number }, from: "staged" | "active", to: "staged" | "active", extra: string, refusal: ActivationError) {
  const held = await readActivation(db);
  if (!held) throw new ActivationError(from === "staged" ? "not_staged" : "not_active", "This store has no activation record.");
  if (held.state.generation !== input.generation) throw new ActivationError("wrong_generation", "The activation record is for another restored generation.");
  if (held.state.epoch !== input.epoch) throw new ActivationError("moved", "The activation record changed. Read it again and decide again.");
  if (held.state.state !== from) throw new ActivationError(from === "staged" ? "not_staged" : "not_active", `The store is not ${from}.`);
  const next: ActivationState = { ...held.state, state: to, epoch: held.state.epoch + 1, changedAt: input.now };
  const result = await db.prepare(`UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND ${VERIFIED} AND ${extra}`)
    .bind(JSON.stringify(next), input.now, ACTIVATION_KEY, held.raw, held.state.generation, held.state.pair).run();
  if (!result.meta.changes) {
    const now = await readActivation(db);
    if (now?.raw !== held.raw) throw new ActivationError("moved", "The activation record changed. Read it again and decide again.");
    throw refusal;
  }
  return next;
}

/** Opens normal writes. One statement: the record as read, the verified restore of that generation, and no freeze. */
export function activate(db: D1Database, input: { generation: string; epoch: number; now: number }) {
  return swap(db, input, "staged", "active", NOT_FROZEN, new ActivationError("frozen", "The store is frozen or its restore is no longer verified. Nothing was activated."));
}

/** Closes normal writes again. Only on a drained freeze, so no admitted writer is still running. */
export function deactivate(db: D1Database, input: { generation: string; epoch: number; now: number }) {
  const drained = `EXISTS (SELECT 1 FROM keys WHERE key='${FREEZE_KEY}' AND json_extract(value,'$.status')='drained') AND NOT EXISTS (SELECT 1 FROM keys WHERE key>='migration:admission:' AND key<'migration:admission;')`;
  return swap(db, input, "active", "staged", drained, new ActivationError("not_drained", "Freeze the store and wait for the drain before deactivating."));
}

export class StagedError extends Error { constructor() { super("Oron is not open for changes yet."); this.name = "StagedError"; } }

/** Resolves when the store is `active` for `generation`; throws `StagedError` otherwise. Read on every call. */
export function activeCheck(db: D1Database, generation: string, deploymentActive: boolean) {
  return async () => {
    if (!deploymentActive) throw new StagedError();
    const held = await readActivation(db);
    if (held?.state.state !== "active" || held.state.generation !== generation) throw new StagedError();
  };
}

/**
 * A database binding whose every write first passes `requireActive`. Reads pass. Place it under the cutover
 * fence, never over it: the fence's own rows and the sign-in rows go to the unguarded binding.
 */
export function activationGuard(db: D1Database, requireActive: () => Promise<void>): D1Database {
  const sqlOf = new WeakMap<object, { statement: D1PreparedStatement; sql: string }>();
  const wrap = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const guarded = async <T>(operation: () => Promise<T>) => { if (!isReadStatement(sql)) await requireActive(); return operation(); };
    const wrapped = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values), sql),
      first: (...args: unknown[]) => guarded(() => (statement.first as (...values: unknown[]) => Promise<unknown>)(...args)),
      all: () => guarded(() => statement.all()),
      run: () => guarded(() => statement.run()),
      raw: (...args: unknown[]) => guarded(() => (statement.raw as (...values: unknown[]) => Promise<unknown>)(...args)),
    } as unknown as D1PreparedStatement;
    sqlOf.set(wrapped, { statement, sql });
    return wrapped;
  };
  const guard = {
    prepare: (sql: string) => wrap(db.prepare(sql), sql),
    async batch(statements: D1PreparedStatement[]) {
      const items = statements.map(statement => { const item = sqlOf.get(statement); if (!item) throw new TypeError("A batch accepts statements prepared by this database only."); return item; });
      if (!items.every(item => isReadStatement(item.sql))) await requireActive();
      return db.batch(items.map(item => item.statement));
    },
    async exec(sql: string) { await requireActive(); return db.exec(sql); },
    withSession() { return guard; },
    dump: () => db.dump(),
  };
  return guard as unknown as D1Database;
}

/** The object binding: reads pass, every write first passes `requireActive`. */
export function guardedBucket(bucket: R2Bucket, requireActive: () => Promise<void>): R2Bucket {
  const write = (name: "put" | "delete") => async (...args: unknown[]) => { await requireActive(); return (bucket[name] as (...values: unknown[]) => Promise<unknown>)(...args); };
  return { put: write("put"), delete: write("delete"), get: (...args: unknown[]) => (bucket.get as (...values: unknown[]) => Promise<unknown>)(...args), head: (key: string) => bucket.head(key), list: (options?: R2ListOptions) => bucket.list(options) } as unknown as R2Bucket;
}
