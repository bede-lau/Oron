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
import { IDENTITY_BACKUP_LIMITS, identityMappingPage } from "../persistence/identity-backup";
import { TRANSIENT_OBJECT_PREFIXES, transientState } from "../persistence/transient";
import { FreezeError, beginFreeze, drainStep, freezeStatus, freezeToken, removeAdmission, thaw, type SourceDigest } from "./admission";
import { RESERVED_OBJECT_PREFIX, MigrationError, SNAPSHOT_MAX_PAGE, SNAPSHOT_TABLES, snapshotReads, type EncodedRow } from "../persistence/rehearsal";
import { constantTimeEqual, frame, operatorKeys, questionContext, sealAnswer, sha256Hex } from "./operator-crypto";

type Stores = { db: D1Database; bucket: R2Bucket };
/**
 * Hard limits, in bytes on the wire. `rowBytes` bounds the UTF-8 size of the rows in one answer, `responseBytes`
 * any sealed answer. A row that cannot fit is read through `cell` ranges instead.
 */
export const OPERATOR_LIMITS = { bodyBytes: 4096, skewMs: 300_000, grantWindowSeconds: 86_400, rowsPerRequest: 100, rowBytes: 768 * 1024, cellBytes: 256 * 1024, objectBytes: 1024 * 1024, responseBytes: 1024 * 1024 + 64 * 1024, keysPerRequest: 500 } as const;
/** A request can be replayed only while its timestamp is inside the skew, so its marker matters for twice the skew after it was accepted. */
export const NONCE_RETENTION_MS = 2 * OPERATOR_LIMITS.skewMs + 1000;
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
  return { epoch: number, digest: status.freeze.digest ?? "", startedAt: status.freeze.startedAt };
}

const utf8 = new TextEncoder();
const EPOCH_READS = new Set(["seal", "schema", "pulse", "transient", "identity-mappings", "rows", "cell", "objects", "object"]);
/** Reads at most `limit` bytes of the request body. A longer body is refused without being buffered. */
async function boundedText(request: Request, limit: number): Promise<string | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= limit)) return null;
  if (!request.body) return "";
  const reader = request.body.getReader(), parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let position = 0;
  for (const part of parts) { bytes.set(part, position); position += part.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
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
      // The scan takes time. The answer stands only if the same freeze is still held, drained and unadmitted now.
      const still = await quiescent(stores, body.epoch);
      if (still.digest !== held.digest || still.startedAt !== held.startedAt) throw new Refused(409, "The source is not frozen in this epoch.");
      return { header: { epoch: held.epoch, digest: held.digest, unchanged: true } };
    }
    case "schema": {
      await quiescent(stores, body.epoch);
      const columns: Record<string, string[]> = {};
      for (const table of SNAPSHOT_TABLES) columns[table] = await snapshotReads.columns(db, table);
      return { header: { digest: await snapshotReads.schemaDigest(db), columns } };
    }
    case "transient": {
      await quiescent(stores, body.epoch);
      // Counts only: staged transport state is never exported, and an export refuses a source that holds any.
      return { header: await transientState(stores) };
    }
    case "identity-mappings": {
      await quiescent(stores, body.epoch);
      // Only the durable mappings, in bounded pages, sealed like every answer. Never part of an export.
      if (body.after !== null && typeof body.after !== "string") throw new Refused(400, "Pass the cursor as text or null.");
      return { header: await identityMappingPage(db, body.after as string | null, IDENTITY_BACKUP_LIMITS.rows) };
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
      const start = body.after as string | null;
      // Sizes first, computed by the database, so only rows whose stored bytes fit are ever read.
      const probe = await snapshotReads.sizes(db, body.table, columns, start, wanted);
      let take = 0, stored = 0;
      while (take < probe.length && stored + probe[take].bytes <= OPERATOR_LIMITS.rowBytes) { stored += probe[take].bytes; take += 1; }
      const page = take ? await snapshotReads.page(db, body.table, columns, start, take) : [];
      // Then the encoded size, in UTF-8 bytes as sent: escaping can make a row larger on the wire than in the store.
      const rows: EncodedRow[] = [];
      let wire = 2, after = start;
      for (const [index, row] of page.entries()) {
        const pk = snapshotReads.lastKey(body.table, columns, row);
        if (pk !== probe[index].pk) throw new Refused(409, "The source changed while it was read.");
        const size = utf8.encode(JSON.stringify(row)).byteLength + 1;
        if (wire + size > OPERATOR_LIMITS.rowBytes) break;
        wire += size; rows.push(row); after = pk;
      }
      if (!rows.length && probe.length) {
        // The next row cannot fit in one answer. Its shape is returned and its values are read through `cell`.
        const cells = await snapshotReads.shape(db, body.table, columns, probe[0].pk);
        if (!cells) throw new Refused(409, "The source changed while it was read.");
        return { header: { rows, exhausted: false, after, oversized: { pk: probe[0].pk, cells } } };
      }
      return { header: { rows, exhausted: rows.length === probe.length && probe.length < wanted, after } };
    }
    case "cell": {
      await quiescent(stores, body.epoch);
      if (typeof body.table !== "string" || !SNAPSHOT_TABLES.includes(body.table)) throw new Refused(400, "Name a known table.");
      if (typeof body.pk !== "string" || !body.pk || body.pk.length > 1024 || typeof body.column !== "string" || body.column.length > 64) throw new Refused(400, "Name the row and column.");
      const bytes = await snapshotReads.cell(db, body.table, body.column, body.pk, integer(body.offset, 0, Number.MAX_SAFE_INTEGER, "offset"), integer(body.length, 1, OPERATOR_LIMITS.cellBytes, "length"));
      if (!bytes) throw new Refused(409, "The source changed while it was read.");
      return { header: { bytes: bytes.byteLength }, body: bytes };
    }
    case "objects": {
      await quiescent(stores, body.epoch);
      if (body.cursor !== null && typeof body.cursor !== "string") throw new Refused(400, "Pass the cursor as text or null.");
      const page: R2Objects = await bucket.list({ cursor: body.cursor ?? undefined, limit: OPERATOR_LIMITS.keysPerRequest });
      return { header: { items: page.objects.filter(item => !item.key.startsWith(RESERVED_OBJECT_PREFIX) && !TRANSIENT_OBJECT_PREFIXES.some(prefix => item.key.startsWith(prefix))).map(item => ({ key: item.key, size: item.size })), cursor: page.truncated ? page.cursor : null } };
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
      // Removes only replay markers no request can match any more. A fresh marker stays, so a captured request
      // cannot be replayed after a teardown. The freeze and its admissions are not touched here.
      const removed = await db.prepare("DELETE FROM keys WHERE key>=? AND key<? AND updated_at<?").bind(OPERATOR_NONCE_PREFIX, NONCE_END, now - NONCE_RETENTION_MS).run();
      const remaining = await db.prepare("SELECT COUNT(*) AS total FROM keys WHERE key>=? AND key<?").bind(OPERATOR_NONCE_PREFIX, NONCE_END).first<number>("total");
      return { header: { removed: removed.meta.changes, remaining: Number(remaining) } };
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
    const text = await boundedText(request, OPERATOR_LIMITS.bodyBytes);
    if (text === null) return refuse(413, "The request is too large.");
    let body: Record<string, unknown>;
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { return refuse(400, "The request could not be read."); }
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.op !== "string") return refuse(400, "The request could not be read.");
    if (typeof body.nonce !== "string" || !UUID.test(body.nonce) || typeof body.issuedAt !== "number" || Math.abs(now - body.issuedAt) > OPERATOR_LIMITS.skewMs) return refuse(400, "The request is stale or unsigned.");
    // A request is accepted once. The record is a migration row: outside the application, the export and the digests.
    const fresh = await input.stores.db.prepare("INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)").bind(OPERATOR_NONCE_PREFIX + body.nonce, body.op, now).run();
    if (!fresh.meta.changes) return refuse(409, "This request was already used.");
    const result = await answer(input.stores, body, now);
    // A read is answered only if the freeze it was read under is still held once the read is complete.
    if (EPOCH_READS.has(body.op)) await quiescent(input.stores, body.epoch);
    const sealed = await sealAnswer(await operatorKeys(presented), questionContext(body), frame(result.header, result.body));
    if (sealed.byteLength > OPERATOR_LIMITS.responseBytes) return refuse(500, "The operation failed.");
    return new Response(sealed, { status: 200, headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    if (error instanceof Refused) return refuse(error.status, error.message);
    // Freeze and export refusals carry this module's own wording. Anything else could quote data, so it is not passed on.
    if (error instanceof FreezeError) return refuse(409, error.code);
    if (error instanceof MigrationError) return refuse(409, error.code);
    return refuse(500, "The operation failed.");
  }
}
