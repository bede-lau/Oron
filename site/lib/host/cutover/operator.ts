/**
 * The operator surface for a Sites source: freeze controls and a bounded, read-only view of the paired
 * database and object store, one small request at a time. It exists because Sites offers no private operator
 * hook, no object archive and no freeze command; it is off unless explicitly configured, and it is removed
 * after the migration (docs/vercel-runtime/SITES-OPERATOR.md).
 *
 * The caller has already proved it is the signed-in current owner. This module then requires the operator
 * grant, refuses a replayed or stale request, binds every read to the drained freeze epoch, and answers only
 * in ciphertext. It logs nothing and never holds more than one bounded page or object range.
 */
import { FreezeError, beginFreeze, drainStep, freezeStatus, freezeToken, removeAdmission, thaw, type SourceDigest } from "./admission";
import { RESERVED_OBJECT_PREFIX, MigrationError, SNAPSHOT_MAX_PAGE, SNAPSHOT_TABLES, snapshotReads, type EncodedRow } from "../persistence/rehearsal";
import { constantTimeEqual, frame, operatorKeys, questionContext, sealAnswer, sha256Hex } from "./operator-crypto";

type Stores = { db: D1Database; bucket: R2Bucket };
export const OPERATOR_LIMITS = { bodyChars: 4096, skewMs: 300_000, grantWindowSeconds: 86_400, rowsPerRequest: 100, rowBytes: 768 * 1024, objectBytes: 1024 * 1024, keysPerRequest: 500, subPage: 25 } as const;
export const OPERATOR_NONCE_PREFIX = "migration:operator-nonce:";
const NONCE_END = "migration:operator-nonce;";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * The grant as the owner provisions it: `v1.<notBefore>.<expires>.<sha256 of the secret>`, times in epoch
 * seconds, at most a day apart. The host never holds the secret, only its hash.
 */
export function readOperatorGrant(value: string | undefined, now: number): { hash: string } | null {
  const match = /^v1\.(\d{1,12})\.(\d{1,12})\.([0-9a-f]{64})$/.exec(value ?? "");
  if (!match) return null;
  const notBefore = Number(match[1]), expires = Number(match[2]), seconds = Math.floor(now / 1000);
  if (expires <= notBefore || expires - notBefore > OPERATOR_LIMITS.grantWindowSeconds || seconds < notBefore || seconds >= expires) return null;
  return { hash: match[3] };
}

class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const refuse = (status: number, message: string) => Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const integer = (value: unknown, minimum: number, maximum: number, name: string) => { if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) throw new Refused(400, `Pass ${name} as a whole number from ${minimum} to ${maximum}.`); return value; };

const CONTENT: Record<string, string> = { keys: '"value"', records: '"kind"||"owner"||"data"', telegram_updates: `"status"||COALESCE("payload",'')||COALESCE("reply",'')||"attempts"` };
/**
 * A change indicator for the source that never reads a row body or an object body into memory: per table the
 * row count, newest change, a checksum of change times and the total content length, computed by the database;
 * and the object listing with sizes and store tags. It is not a content digest. The content proof is the export
 * manifest, which the operator recreates and compares.
 */
export const boundedSourceDigest: SourceDigest = async stores => {
  const parts: string[] = [];
  for (const table of SNAPSHOT_TABLES) {
    const row = await stores.db.prepare(`SELECT COUNT(*) AS total, COALESCE(MAX(updated_at),0) AS newest, COALESCE(SUM(updated_at % 1000003),0) AS times, COALESCE(SUM(LENGTH(CAST(${CONTENT[table]} AS BLOB))),0) AS size FROM "${table}"${table === "keys" ? " WHERE \"key\" NOT LIKE 'migration:%'" : ""}`).first<{ total: number; newest: number; times: number; size: number }>();
    parts.push(`${table}:${row?.total}:${row?.newest}:${row?.times}:${row?.size}`);
  }
  let cursor: string | undefined, count = 0, size = 0, chain = "";
  do {
    const page: R2Objects = await stores.bucket.list({ cursor, limit: OPERATOR_LIMITS.keysPerRequest });
    for (const item of page.objects) {
      if (item.key.startsWith(RESERVED_OBJECT_PREFIX)) continue;
      count += 1; size += item.size;
      chain = await sha256Hex(`${chain}\n${item.key}\n${item.size}\n${item.etag}`);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  parts.push(`objects:${count}:${size}:${chain}`);
  return sha256Hex(parts.join("|"));
};

/** Reads are served only from a source that is frozen in the named epoch, drained, and holds no admission. */
async function quiescent(stores: Stores, epoch: unknown) {
  const number = integer(epoch, 1, Number.MAX_SAFE_INTEGER, "epoch"), status = await freezeStatus(stores.db);
  if (!status.freeze || status.freeze.epoch !== number) throw new Refused(409, "The source is not frozen in this epoch.");
  if (status.freeze.status !== "drained" || status.admissions.length) throw new Refused(409, "The source has not drained.");
  return { epoch: number, digest: status.freeze.digest ?? "" };
}

type Answer = { header: unknown; body?: Uint8Array };
async function answer(stores: Stores, body: Record<string, unknown>, now: number): Promise<Answer> {
  const { db, bucket } = stores;
  switch (body.op) {
    case "freeze": {
      const freeze = await beginFreeze(db, { now, drainMs: integer(body.drainSeconds, 1, 3600, "drainSeconds") * 1000 });
      return { header: { epoch: freeze.epoch, deadline: freeze.deadline } };
    }
    case "status": {
      const status = await freezeStatus(db);
      return { header: { freeze: status.freeze ? { epoch: status.freeze.epoch, status: status.freeze.status, deadline: status.freeze.deadline, remaining: status.freeze.remaining ?? null } : null, admitted: status.admissions.length, instances: Object.keys(status.byInstance).length, admissions: status.admissions.map(item => ({ id: item.id, kind: item.kind, admittedAt: item.admittedAt, background: item.background })) } };
    }
    case "drain": {
      const epoch = integer(body.epoch, 1, Number.MAX_SAFE_INTEGER, "epoch");
      const state = await drainStep(stores, { token: await freezeToken(db, epoch), now, digest: boundedSourceDigest });
      return { header: { epoch: state.epoch, status: state.status, remaining: state.remaining } };
    }
    case "thaw": {
      const epoch = integer(body.epoch, 1, Number.MAX_SAFE_INTEGER, "epoch");
      await thaw(db, { token: await freezeToken(db, epoch) });
      return { header: { epoch, frozen: false } };
    }
    case "release-admission": {
      if (typeof body.id !== "string" || !UUID.test(body.id)) throw new Refused(400, "Pass the admission id.");
      return { header: await removeAdmission(db, { id: body.id, processConfirmedStopped: body.processConfirmedStopped === true }) };
    }
    case "seal": {
      // The proof that brackets an export: still this epoch, still drained, still nothing admitted, digest unchanged.
      const held = await quiescent(stores, body.epoch);
      if (await boundedSourceDigest(stores, now) !== held.digest) throw new Refused(409, "The source changed after it drained.");
      return { header: { epoch: held.epoch, digest: held.digest, unchanged: true } };
    }
    case "schema": {
      await quiescent(stores, body.epoch);
      const columns: Record<string, string[]> = {};
      for (const table of SNAPSHOT_TABLES) columns[table] = await snapshotReads.columns(db, table);
      return { header: { digest: await snapshotReads.schemaDigest(db), columns } };
    }
    case "pulse": {
      await quiescent(stores, body.epoch);
      return { header: { pulse: await snapshotReads.pulse(db) } };
    }
    case "rows": {
      await quiescent(stores, body.epoch);
      if (typeof body.table !== "string" || !SNAPSHOT_TABLES.includes(body.table)) throw new Refused(400, "Name a known table.");
      if (body.after !== null && typeof body.after !== "string") throw new Refused(400, "Pass the cursor as text or null.");
      const wanted = Math.min(integer(body.limit, 1, SNAPSHOT_MAX_PAGE, "limit"), OPERATOR_LIMITS.rowsPerRequest), columns = await snapshotReads.columns(db, body.table);
      const rows: EncodedRow[] = [];
      let after = body.after as string | null, size = 0, exhausted = false;
      // Small steps, so one request never holds more than the byte bound plus one step.
      while (rows.length < wanted && size < OPERATOR_LIMITS.rowBytes) {
        const step = Math.min(OPERATOR_LIMITS.subPage, wanted - rows.length), page = await snapshotReads.page(db, body.table, columns, after, step);
        for (const row of page) { rows.push(row); size += JSON.stringify(row).length; }
        if (page.length) after = snapshotReads.lastKey(body.table, columns, page[page.length - 1]);
        if (page.length < step) { exhausted = true; break; }
      }
      return { header: { rows, exhausted, after } };
    }
    case "objects": {
      await quiescent(stores, body.epoch);
      if (body.cursor !== null && typeof body.cursor !== "string") throw new Refused(400, "Pass the cursor as text or null.");
      const page: R2Objects = await bucket.list({ cursor: body.cursor ?? undefined, limit: OPERATOR_LIMITS.keysPerRequest });
      return { header: { items: page.objects.filter(item => !item.key.startsWith(RESERVED_OBJECT_PREFIX)).map(item => ({ key: item.key, size: item.size })), cursor: page.truncated ? page.cursor : null } };
    }
    case "object": {
      await quiescent(stores, body.epoch);
      if (typeof body.key !== "string" || !body.key || body.key.length > 1024 || body.key.startsWith(RESERVED_OBJECT_PREFIX)) throw new Refused(400, "Name an application object.");
      const offset = integer(body.offset, 0, Number.MAX_SAFE_INTEGER, "offset"), length = integer(body.length, 1, OPERATOR_LIMITS.objectBytes, "length");
      const head = await bucket.head(body.key);
      if (!head) return { header: { found: false } };
      const meta = { found: true, size: head.size, etag: head.etag, contentType: head.httpMetadata?.contentType ?? null, contentDisposition: head.httpMetadata?.contentDisposition ?? null };
      if (offset >= head.size) return { header: meta };
      const object = await bucket.get(body.key, { range: { offset, length: Math.min(length, head.size - offset) } });
      if (!object || object.etag !== head.etag) throw new Refused(409, "The object changed while it was read.");
      return { header: meta, body: new Uint8Array(await object.arrayBuffer()) };
    }
    case "teardown": {
      // Removes this surface's own records. The freeze and its admissions are not touched here.
      const removed = await db.prepare("DELETE FROM keys WHERE key>=? AND key<?").bind(OPERATOR_NONCE_PREFIX, NONCE_END).run();
      return { header: { removed: removed.meta.changes } };
    }
    default: throw new Refused(400, "Unknown operation.");
  }
}

export async function operatorRequest(request: Request, input: { stores: Stores; grant: string | undefined; now: () => number }): Promise<Response> {
  try {
    if (request.method !== "POST") return refuse(405, "Use POST.");
    const now = input.now(), grant = readOperatorGrant(input.grant, now);
    const presented = /^Oron-Operator ([A-Za-z0-9_-]{43,128})$/.exec(request.headers.get("authorization") ?? "")?.[1];
    // One answer for a missing, expired or wrong grant.
    if (!grant || !presented || !constantTimeEqual(await sha256Hex(presented), grant.hash)) return refuse(403, "Not authorized.");
    const text = await request.text();
    if (text.length > OPERATOR_LIMITS.bodyChars) return refuse(413, "The request is too large.");
    let body: Record<string, unknown>;
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { return refuse(400, "The request could not be read."); }
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.op !== "string") return refuse(400, "The request could not be read.");
    if (typeof body.nonce !== "string" || !UUID.test(body.nonce) || typeof body.issuedAt !== "number" || Math.abs(now - body.issuedAt) > OPERATOR_LIMITS.skewMs) return refuse(400, "The request is stale or unsigned.");
    // A request is accepted once. The record is a migration row: outside the application, the export and the digests.
    const fresh = await input.stores.db.prepare("INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)").bind(OPERATOR_NONCE_PREFIX + body.nonce, body.op, now).run();
    if (!fresh.meta.changes) return refuse(409, "This request was already used.");
    const result = await answer(input.stores, body, now);
    const sealed = await sealAnswer(await operatorKeys(presented), questionContext(body), frame(result.header, result.body));
    return new Response(sealed, { status: 200, headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    if (error instanceof Refused) return refuse(error.status, error.message);
    // Freeze and export refusals carry this module's own wording. Anything else could quote data, so it is not passed on.
    if (error instanceof FreezeError) return refuse(409, error.code);
    if (error instanceof MigrationError) return refuse(409, error.code);
    return refuse(500, "The operation failed.");
  }
}
