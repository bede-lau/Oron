/**
 * Transient transport state: rows and objects that exist only while a request is being assembled (staged
 * chat attachments). They are not durable records. An export must never carry them, so `exportSnapshot`
 * refuses a source that holds any, and `purgeTransientState` removes them under one drained freeze epoch and
 * records a proof bound to that epoch. There is deliberately no transfer of a running staged request: the browser
 * stages again from its own copy of the files when its session is gone.
 *
 * The names repeat lib/oron/chat-upload-staging.ts (a test keeps them equal); this module must not import
 * application code.
 */
// The freeze's own key names (lib/host/cutover/admission.ts). Repeated, not imported: that module imports the
// export rehearsal, which imports this one. A test keeps them equal.
const FREEZE_KEY = "migration:freeze";
const ADMISSION_PREFIX = "migration:admission:";

type Stores = { db: D1Database; bucket: R2Bucket };

export const TRANSIENT_RECORD_KINDS = ["chat-upload-staging"] as const;
export const TRANSIENT_OBJECT_PREFIXES = ["chat-upload-staging/"] as const;

export type TransientState = { rows: number; objects: number };
/** Durable, epoch-bound proof that the purge ended with nothing left while that freeze was held and drained. */
export type TransientPurgeProof = { epoch: number; purgedRows: number; purgedObjects: number; remaining: TransientState; checks: 2; checkedAt: number };
export const TRANSIENT_PURGE_KEY = "migration:transient-purge";

export type TransientCode = "disabled" | "not_frozen" | "epoch_changed" | "not_drained" | "transient_state";
export class TransientStateError extends Error {
  readonly code: TransientCode;
  constructor(code: TransientCode, message: string) { super(message); this.name = "TransientStateError"; this.code = code; }
}

const kindList = TRANSIENT_RECORD_KINDS.map(() => "?").join(",");

async function objectKeys(bucket: R2Bucket, prefix: string) {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor, limit: 1000 });
    for (const object of page.objects) keys.push(object.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}

/** How much transient state the stores hold now. Reads only. */
export async function transientState({ db, bucket }: Stores): Promise<TransientState> {
  const rows = Number((await db.prepare(`SELECT COUNT(*) AS total FROM records WHERE kind IN (${kindList})`).bind(...TRANSIENT_RECORD_KINDS).first<{ total: number }>())?.total) || 0;
  let objects = 0;
  for (const prefix of TRANSIENT_OBJECT_PREFIXES) objects += (await objectKeys(bucket, prefix)).length;
  return { rows, objects };
}

/** True only while the freeze row is this epoch and token and no writer holds an admission. Binds four values. */
const HELD = `EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.epoch')=? AND json_extract(value,'$.token')=?) AND NOT EXISTS (SELECT 1 FROM keys WHERE key>=? AND key<?)`;
const ADMISSION_END = `${ADMISSION_PREFIX.slice(0, -1)};`;

/**
 * Operator purge of every transient row and object, for every owner. Off unless `enabled` is exactly true
 * (the CLI sets it from an explicit flag; no route calls this).
 *
 * It is bound to one freeze: the operator passes the epoch and token returned by `beginFreeze`. Each object
 * batch is deleted only after that freeze is re-read as current with zero admissions, and the row delete and
 * the proof are single statements whose WHERE requires the same freeze row and zero admissions. A thaw
 * deletes that row and a new freeze has a new token and epoch, so a thaw or refreeze at any point makes the
 * next step refuse (`epoch_changed`) and no proof is written. An admitted writer (an upload still in flight)
 * refuses the purge (`not_drained`). The proof is stored under the epoch and is void once that epoch is spent.
 */
export async function purgeTransientState(input: Stores & { enabled: boolean; epoch: number; token: string; now: () => number }): Promise<TransientPurgeProof> {
  const { db, bucket, epoch, token } = input;
  if (input.enabled !== true) throw new TransientStateError("disabled", "The transient purge is disabled. Enable it explicitly for this run.");
  const held = [FREEZE_KEY, epoch, token, ADMISSION_PREFIX, ADMISSION_END];
  const assertHeld = async () => {
    if (await db.prepare(`SELECT 1 AS ok WHERE ${HELD}`).bind(...held).first()) return;
    const raw = await db.prepare("SELECT value FROM keys WHERE key=?").bind(FREEZE_KEY).first<string>("value");
    if (raw === null || raw === undefined) throw new TransientStateError("not_frozen", "The source is not frozen. Freeze and drain it, then purge.");
    let state: { epoch?: unknown; token?: unknown } = {};
    try { state = JSON.parse(raw); } catch { /* treated as another freeze */ }
    if (state.epoch !== epoch || state.token !== token) throw new TransientStateError("epoch_changed", "The freeze changed. This purge belongs to an epoch that is no longer current.");
    throw new TransientStateError("not_drained", "A writer is still admitted. Wait for the drain, then purge.");
  };
  await assertHeld();
  await db.prepare("DELETE FROM keys WHERE key=?").bind(TRANSIENT_PURGE_KEY).run();
  let purgedObjects = 0;
  for (const prefix of TRANSIENT_OBJECT_PREFIXES) {
    const keys = await objectKeys(bucket, prefix);
    for (let index = 0; index < keys.length; index += 500) { await assertHeld(); await bucket.delete(keys.slice(index, index + 500)); }
    purgedObjects += keys.length;
  }
  const deleted = await db.prepare(`DELETE FROM records WHERE kind IN (${kindList}) AND ${HELD}`).bind(...TRANSIENT_RECORD_KINDS, ...held).run();
  await assertHeld();
  const purgedRows = Number(deleted.meta?.changes) || 0;
  const first = await transientState(input), second = await transientState(input);
  if (first.rows || first.objects || second.rows || second.objects) throw new TransientStateError("transient_state", "Transient state remains after the purge. A writer is still active or a delete failed.");
  const checkedAt = input.now();
  const proof: TransientPurgeProof = { epoch, purgedRows, purgedObjects, remaining: second, checks: 2, checkedAt };
  // The proof is written by the statement that re-checks the freeze, the drain and the empty table together.
  const written = await db.prepare(`INSERT INTO keys (key,value,updated_at) SELECT ?,?,? WHERE ${HELD} AND (SELECT COUNT(*) FROM records WHERE kind IN (${kindList}))=0
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`).bind(TRANSIENT_PURGE_KEY, JSON.stringify(proof), checkedAt, ...held, ...TRANSIENT_RECORD_KINDS).run();
  if (!written.meta?.changes) { await assertHeld(); throw new TransientStateError("transient_state", "Transient state reappeared before the proof could be recorded."); }
  // Objects cannot share that statement: they are listed once more after it, still under the same freeze.
  let late = 0;
  for (const prefix of TRANSIENT_OBJECT_PREFIXES) late += (await objectKeys(bucket, prefix)).length;
  const still = await db.prepare(`SELECT 1 AS ok WHERE ${HELD}`).bind(...held).first();
  if (late || !still) {
    await db.prepare("DELETE FROM keys WHERE key=? AND value=?").bind(TRANSIENT_PURGE_KEY, JSON.stringify(proof)).run();
    if (!still) await assertHeld();
    throw new TransientStateError("transient_state", "A staged object appeared after the purge. A writer is still active.");
  }
  return proof;
}

/** The recorded proof, only while the freeze it was taken under is still the current one. */
export async function transientPurgeProof(db: D1Database): Promise<TransientPurgeProof | null> {
  const row = await db.prepare(`SELECT p.value AS value FROM keys p JOIN keys f ON f.key=? WHERE p.key=? AND json_extract(p.value,'$.epoch')=json_extract(f.value,'$.epoch')`).bind(FREEZE_KEY, TRANSIENT_PURGE_KEY).first<string>("value");
  if (row === null || row === undefined) return null;
  try { return JSON.parse(row) as TransientPurgeProof; } catch { return null; }
}
