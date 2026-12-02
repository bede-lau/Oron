/**
 * Transient transport state: rows and objects that exist only while a request is being assembled (staged
 * chat attachments). They are not durable records. An export must never carry them, so `exportSnapshot`
 * refuses a source that holds any, and `purgeTransientState` removes them under the write freeze and returns
 * a proof that none remain. There is deliberately no transfer of a running staged request: the browser
 * stages again from its own copy of the files when its session is gone.
 *
 * The names repeat lib/oron/chat-upload-staging.ts (a test keeps them equal); this module must not import
 * application code.
 */
type Stores = { db: D1Database; bucket: R2Bucket };

export const TRANSIENT_RECORD_KINDS = ["chat-upload-staging"] as const;
export const TRANSIENT_OBJECT_PREFIXES = ["chat-upload-staging/"] as const;

export type TransientState = { rows: number; objects: number };
export type TransientPurgeProof = { purgedRows: number; purgedObjects: number; remaining: TransientState; checks: 2; checkedAt: number };

export class TransientStateError extends Error {
  readonly code: "not_frozen" | "transient_state";
  constructor(code: "not_frozen" | "transient_state", message: string) { super(message); this.name = "TransientStateError"; this.code = code; }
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

/**
 * Deletes every transient row and object, for every owner. It runs only while `frozen()` is true before and
 * after the deletes, and it reads the stores twice afterwards: the proof is two consecutive empty reads taken
 * under the freeze. Anything else throws, and the caller must not export.
 */
export async function purgeTransientState(input: Stores & { frozen: () => boolean | Promise<boolean>; now: () => number }): Promise<TransientPurgeProof> {
  const { db, bucket } = input;
  if (await input.frozen() !== true) throw new TransientStateError("not_frozen", "Freeze writes before purging transient state.");
  let purgedObjects = 0;
  for (const prefix of TRANSIENT_OBJECT_PREFIXES) {
    const keys = await objectKeys(bucket, prefix);
    for (let index = 0; index < keys.length; index += 500) await bucket.delete(keys.slice(index, index + 500));
    purgedObjects += keys.length;
  }
  const purgedRows = Number((await db.prepare(`DELETE FROM records WHERE kind IN (${kindList})`).bind(...TRANSIENT_RECORD_KINDS).run()).meta?.changes) || 0;
  const first = await transientState(input), second = await transientState(input);
  if (await input.frozen() !== true) throw new TransientStateError("not_frozen", "The freeze ended during the purge. Freeze writes and purge again.");
  if (first.rows || first.objects || second.rows || second.objects) throw new TransientStateError("transient_state", "Transient state reappeared during the purge. A writer is still active.");
  return { purgedRows, purgedObjects, remaining: second, checks: 2, checkedAt: input.now() };
}
