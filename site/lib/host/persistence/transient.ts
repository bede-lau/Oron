/**
 * Transient transport state: rows and objects that exist only while a request is being assembled (staged
 * chat attachments). They are not durable records. An export must never carry them, so `exportSnapshot`
 * refuses a source that holds any, and `purgeTransientState` removes them under one durable claim on one drained
 * freeze epoch and records a proof bound to that epoch. There is deliberately no transfer of a running staged request: the browser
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
/** Durable, epoch-bound proof that the purge ended with nothing left while one drained freeze was held without interruption. */
export type TransientPurgeProof = { epoch: number; claim: string; purgedRows: number; purgedObjects: number; remaining: TransientState; checks: 2; checkedAt: number };
export const TRANSIENT_PURGE_KEY = "migration:transient-purge";
export const TRANSIENT_PURGE_CLAIM_KEY = "migration:transient-purge-claim";
type Claim = { epoch: number; claim: string; executor: string; purgeToken: string; operator: string; startedAt: number; purgedRows: number; purgedObjects: number };

export type TransientCode = "disabled" | "not_frozen" | "epoch_changed" | "not_drained" | "claimed" | "not_attested" | "transient_state";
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

const ADMISSION_END = `${ADMISSION_PREFIX.slice(0, -1)};`;
/**
 * True only while the freeze row has this epoch and this token, is recorded as drained, and no writer holds an
 * admission. Binds: freeze key, epoch, token, admission range start and end.
 */
const HELD = `EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.epoch')=? AND json_extract(value,'$.token')=? AND json_extract(value,'$.status')='drained') AND NOT EXISTS (SELECT 1 FROM keys WHERE key>=? AND key<?)`;
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map(byte => byte.toString(16).padStart(2, "0")).join("");
const SET_TOKEN = `UPDATE keys SET value=json_set(value,'$.token',?) WHERE key=? AND json_extract(value,'$.epoch')=? AND json_extract(value,'$.token')=?`;

async function readClaim(db: D1Database): Promise<Claim | null> {
  const raw = await db.prepare("SELECT value FROM keys WHERE key=?").bind(TRANSIENT_PURGE_CLAIM_KEY).first<string>("value");
  if (raw === null || raw === undefined) return null;
  return JSON.parse(raw) as Claim;
}
/** Why the freeze is not held as `token` in `epoch`, drained, with no writer. Always throws. */
async function refuse(db: D1Database, epoch: number, token: string): Promise<never> {
  const raw = await db.prepare("SELECT value FROM keys WHERE key=?").bind(FREEZE_KEY).first<string>("value");
  if (raw === null || raw === undefined) throw new TransientStateError("not_frozen", "The source is not frozen. Freeze and drain it, then purge.");
  let state: { epoch?: unknown; token?: unknown; status?: unknown } = {};
  try { state = JSON.parse(raw); } catch { /* treated as another freeze */ }
  if (state.epoch !== epoch || state.token !== token) throw new TransientStateError("epoch_changed", "The freeze changed. This purge belongs to an epoch or token that is not current.");
  if (state.status !== "drained") throw new TransientStateError("not_drained", `The freeze is ${String(state.status)}, not drained. Wait for the drain, then purge.`);
  throw new TransientStateError("not_drained", "A writer is still admitted. The source is not quiescent.");
}

type PurgeInput = Stores & {
  enabled: boolean; epoch: number; token: string; now: () => number;
  /** Take over an existing claim. Only an operator can know that its executor has stopped. */
  takeover?: { processConfirmedStopped: boolean };
};

/**
 * Operator purge of every transient row and object, for every owner. Off unless `enabled` is exactly true
 * (no route calls this).
 *
 * It runs under one durable claim on one drained freeze. The operator passes the epoch and token returned by
 * `beginFreeze`, after `awaitDrain` recorded the freeze as drained. The claim is a single batch that, only
 * where the freeze row has that epoch and token, status `drained`, and no admission exists, writes the claim
 * row and replaces the freeze row's token with a token known only to the claim. From that statement until the
 * finish, `thaw` with the operator's token changes nothing (its own `WHERE` needs the row's token), no writer
 * can be admitted (the freeze row exists) and none was. Deletes therefore cannot interleave with a thaw.
 *
 * The finish is one batch: the proof (only where the claim still holds the freeze and no transient row
 * exists), the operator's token restored, the claim removed.
 *
 * A claim has exactly one executor: the call that created it. Any other call that finds a claim is refused
 * (`claimed`), with the same token or not, because nothing in the stores can tell a paused executor from a
 * crashed one. A crash leaves the claim: the source stays frozen and cannot be thawed. Recovery is an operator
 * action with the attestation `processConfirmedStopped`, as for a crashed admission: a takeover (this function
 * with `takeover`) or `releaseTransientPurge`. Both replace the token the old executor holds in the same batch,
 * and the executor re-reads the freeze row immediately before every object delete, so an executor that was
 * only paused does nothing more when it resumes. A delete request it had already sent cannot be recalled;
 * that is what the attestation is for.
 */
export async function purgeTransientState(input: PurgeInput): Promise<TransientPurgeProof> {
  const { db, bucket, epoch, token } = input;
  if (input.enabled !== true) throw new TransientStateError("disabled", "The transient purge is disabled. Enable it explicitly for this run.");
  const operator = await sha256(token), admissions = [ADMISSION_PREFIX, ADMISSION_END];
  let claim = await readClaim(db);
  if (claim && (claim.epoch !== epoch || claim.operator !== operator)) throw new TransientStateError("claimed", "Another purge holds this source. Resume it with its own epoch and token, or release it.");
  if (claim) {
    if (input.takeover?.processConfirmedStopped !== true) throw new TransientStateError("claimed", "A purge already holds this source and its executor may still be running. Confirm that process has stopped to take over, or release the claim.");
    const next: Claim = { ...claim, executor: crypto.randomUUID(), purgeToken: crypto.randomUUID() };
    const moved = await db.batch([
      db.prepare("UPDATE keys SET value=json_set(value,'$.executor',?,'$.purgeToken',?) WHERE key=? AND json_extract(value,'$.claim')=? AND json_extract(value,'$.executor')=?").bind(next.executor, next.purgeToken, TRANSIENT_PURGE_CLAIM_KEY, claim.claim, claim.executor),
      db.prepare(`${SET_TOKEN} AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.executor')=?)`).bind(next.purgeToken, FREEZE_KEY, epoch, claim.purgeToken, TRANSIENT_PURGE_CLAIM_KEY, next.executor),
    ]);
    if (!moved[0].meta?.changes || !moved[1].meta?.changes) throw new TransientStateError("claimed", "The claim changed during the takeover. Read its state and try again.");
    claim = next;
  } else {
    const next: Claim = { epoch, claim: crypto.randomUUID(), executor: crypto.randomUUID(), purgeToken: crypto.randomUUID(), operator, startedAt: input.now(), purgedRows: 0, purgedObjects: 0 };
    const results = await db.batch([
      db.prepare(`INSERT INTO keys (key,value,updated_at) SELECT ?,?,? WHERE ${HELD} AND NOT EXISTS (SELECT 1 FROM keys WHERE key=?)`).bind(TRANSIENT_PURGE_CLAIM_KEY, JSON.stringify(next), next.startedAt, FREEZE_KEY, epoch, token, ...admissions, TRANSIENT_PURGE_CLAIM_KEY),
      db.prepare(`${SET_TOKEN} AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.claim')=?)`).bind(next.purgeToken, FREEZE_KEY, epoch, token, TRANSIENT_PURGE_CLAIM_KEY, next.claim),
      db.prepare("DELETE FROM keys WHERE key=? AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.claim')=?)").bind(TRANSIENT_PURGE_KEY, TRANSIENT_PURGE_CLAIM_KEY, next.claim),
    ]);
    if (!results[0].meta?.changes || !results[1].meta?.changes) {
      const other = await readClaim(db);
      if (other && other.claim !== next.claim) throw new TransientStateError("claimed", "Another purge claimed this source first.");
      await refuse(db, epoch, token);
    }
    claim = next;
  }
  const held = [FREEZE_KEY, epoch, claim.purgeToken, ...admissions];
  const assertHeld = async () => { if (!await db.prepare(`SELECT 1 AS ok WHERE ${HELD}`).bind(...held).first()) await refuse(db, epoch, claim.purgeToken); };
  await assertHeld();
  let purgedObjects = 0;
  for (const prefix of TRANSIENT_OBJECT_PREFIXES) {
    const keys = await objectKeys(bucket, prefix);
    // Re-read after the list and before each delete: a released or taken-over executor stops here.
    for (let index = 0; index < keys.length; index += 500) { await assertHeld(); await bucket.delete(keys.slice(index, index + 500)); }
    purgedObjects += keys.length;
  }
  const deleted = await db.prepare(`DELETE FROM records WHERE kind IN (${kindList}) AND ${HELD}`).bind(...TRANSIENT_RECORD_KINDS, ...held).run();
  const purgedRows = Number(deleted.meta?.changes) || 0;
  // Counts survive a crash and a resume: they are added to the claim as they happen.
  await db.prepare(`UPDATE keys SET value=json_set(value,'$.purgedRows',json_extract(value,'$.purgedRows')+?,'$.purgedObjects',json_extract(value,'$.purgedObjects')+?) WHERE key=? AND json_extract(value,'$.claim')=? AND json_extract(value,'$.executor')=?`).bind(purgedRows, purgedObjects, TRANSIENT_PURGE_CLAIM_KEY, claim.claim, claim.executor).run();
  await assertHeld();
  const first = await transientState(input), second = await transientState(input);
  if (first.rows || first.objects || second.rows || second.objects) { await assertHeld(); throw new TransientStateError("transient_state", "Transient state remains after the purge. A delete failed or a writer is active. The claim is kept; run the purge again."); }
  const totals = await readClaim(db), checkedAt = input.now();
  const proof: TransientPurgeProof = { epoch, claim: claim.claim, purgedRows: totals?.purgedRows ?? purgedRows, purgedObjects: totals?.purgedObjects ?? purgedObjects, remaining: second, checks: 2, checkedAt };
  const finished = await db.batch([
    db.prepare(`INSERT INTO keys (key,value,updated_at) SELECT ?,?,? WHERE ${HELD} AND (SELECT COUNT(*) FROM records WHERE kind IN (${kindList}))=0 AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.claim')=? AND json_extract(value,'$.executor')=?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`).bind(TRANSIENT_PURGE_KEY, JSON.stringify(proof), checkedAt, ...held, ...TRANSIENT_RECORD_KINDS, TRANSIENT_PURGE_CLAIM_KEY, claim.claim, claim.executor),
    db.prepare(`${SET_TOKEN} AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.claim')=?)`).bind(token, FREEZE_KEY, epoch, claim.purgeToken, TRANSIENT_PURGE_KEY, claim.claim),
    db.prepare("DELETE FROM keys WHERE key=? AND json_extract(value,'$.claim')=? AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.claim')=?)").bind(TRANSIENT_PURGE_CLAIM_KEY, claim.claim, TRANSIENT_PURGE_KEY, claim.claim),
  ]);
  if (!finished[0].meta?.changes || !finished[1].meta?.changes) { await assertHeld(); throw new TransientStateError("transient_state", "Transient state reappeared before the proof could be recorded. The claim is kept."); }
  return proof;
}

/**
 * Ends a purge claim without a proof and gives the freeze back to the operator's token, so the operator can
 * thaw or purge again. Needs the same epoch and operator token as the claim, and the operator's attestation
 * that the claim's executor has stopped.
 */
export async function releaseTransientPurge(input: { db: D1Database; enabled: boolean; epoch: number; token: string; processConfirmedStopped: boolean }) {
  const { db, epoch, token } = input;
  if (input.enabled !== true) throw new TransientStateError("disabled", "The transient purge is disabled. Enable it explicitly for this run.");
  const claim = await readClaim(db);
  if (!claim) return { released: false };
  if (claim.epoch !== epoch || claim.operator !== await sha256(token)) throw new TransientStateError("claimed", "This claim belongs to another epoch or token.");
  if (input.processConfirmedStopped !== true) throw new TransientStateError("not_attested", "Confirm that the process running this purge has stopped.");
  const results = await db.batch([
    db.prepare(`${SET_TOKEN} AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.claim')=? AND json_extract(value,'$.executor')=?)`).bind(token, FREEZE_KEY, epoch, claim.purgeToken, TRANSIENT_PURGE_CLAIM_KEY, claim.claim, claim.executor),
    db.prepare("DELETE FROM keys WHERE key=? AND json_extract(value,'$.claim')=? AND json_extract(value,'$.executor')=? AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.token')=?)").bind(TRANSIENT_PURGE_CLAIM_KEY, claim.claim, claim.executor, FREEZE_KEY, token),
  ]);
  if (!results[0].meta?.changes || !results[1].meta?.changes) throw new TransientStateError("claimed", "The claim changed during the release. Read its state and try again.");
  return { released: true };
}

/** The recorded proof, only while the freeze it was taken under is still the current one and no purge is claimed. */
export async function transientPurgeProof(db: D1Database): Promise<TransientPurgeProof | null> {
  const row = await db.prepare(`SELECT p.value AS value FROM keys p JOIN keys f ON f.key=? WHERE p.key=? AND json_extract(p.value,'$.epoch')=json_extract(f.value,'$.epoch') AND NOT EXISTS (SELECT 1 FROM keys WHERE key=?)`).bind(FREEZE_KEY, TRANSIENT_PURGE_KEY, TRANSIENT_PURGE_CLAIM_KEY).first<string>("value");
  if (row === null || row === undefined) return null;
  try { return JSON.parse(row) as TransientPurgeProof; } catch { return null; }
}
