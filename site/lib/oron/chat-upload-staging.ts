/**
 * Per-file staging for chat attachments on a host whose request body cap is below Oron's combined
 * attachment limit. The browser declares the ordered files for one request ID, uploads each file in its own
 * bounded request, then sends the message with an opaque reference. The server rebuilds the ordered files
 * from its own records and objects. A client never supplies an object key, URL, digest or stored size.
 *
 * Authority: one `records` row per (owner, request ID) and private objects under a server-derived prefix.
 * A row is one generation: it is bound, in SQL at admission, to the owner's privacy revision, and it names
 * its conversation and turn key. It is usable only while unexpired, the revision is unchanged, the
 * conversation exists and the turn is not cancelled (`liveSql`), which every lookup and every write checks in
 * the same statement. A forget, a conversation deletion or a discard therefore ends it at once; its bytes are
 * never accepted under a newer revision. Teardown is idempotent, and `sweepChatUploads` removes ended
 * sessions and objects with no session.
 */
import { HttpError } from "./auth";
import { db, runtime } from "./store";
import { MAX_CHAT_ATTACHMENT_BYTES, chatAttachmentMimeType, validateChatAttachmentBytes, validateChatAttachments } from "./attachment-types";
import { bytesFingerprint } from "./turns";
import { TURN_KIND, currentPrivacyRevisionSql, turnRecordId } from "./turn-guard";
import { hostWritesFrozen } from "@/lib/host/write-freeze";

export const CHAT_UPLOAD_KIND = "chat-upload-staging";
export const CHAT_UPLOAD_OBJECT_PREFIX = "chat-upload-staging/";
export const CHAT_UPLOAD_TTL_MS = 30 * 60_000;
/** Sessions one owner may hold, counted by the admission insert itself: at most 6 x 6 MiB of staged bytes. */
export const MAX_CHAT_UPLOAD_SESSIONS = 6;
/** One file plus its multipart framing. Below the 4.5 MB host cap by construction (asserted in tests). */
export const MAX_CHAT_UPLOAD_PART_REQUEST_BYTES = MAX_CHAT_ATTACHMENT_BYTES + 64 * 1024;
const SWEEP_LIMIT = 8;
const ORPHAN_SCAN_LIMIT = 100;
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REFERENCE = /^[0-9a-f]{32}$/;
const SHA256 = /^[0-9a-f]{64}$/;

type StagedFile = { name: string; mimeType: string; size: number };
type StagedPart = { sha256: string } | null;
type Session = { ref: string; requestId: string; turnId: string; conversationId: string; privacyRevision: number; files: StagedFile[]; parts: StagedPart[]; expiresAt: number };
type Row = { id: string; data: string };
export type ChatUploadStatus = { reference: string; expiresAt: number; uploaded: boolean[] };

/**
 * True for a row (aliased `row`) that may still be used. Binds one value: the current time. The privacy
 * revision, the conversation and the turn are read from their authoritative records, never from the client.
 */
const liveSql = (row: string) => `json_extract(${row}.data,'$.expiresAt')>?
  AND json_extract(${row}.data,'$.privacyRevision')=${currentPrivacyRevisionSql(`${row}.owner`)}
  AND EXISTS (SELECT 1 FROM records staged_conversation WHERE staged_conversation.owner=${row}.owner AND staged_conversation.kind='conversation' AND staged_conversation.id=json_extract(${row}.data,'$.conversationId'))
  AND NOT EXISTS (SELECT 1 FROM records staged_turn WHERE staged_turn.owner=${row}.owner AND staged_turn.kind='${TURN_KIND}' AND staged_turn.id=json_extract(${row}.data,'$.turnId') AND json_extract(staged_turn.data,'$.status')='cancelled')`;

export class ChatUploadGoneError extends HttpError {
  constructor() { super(410, "These attachments are no longer staged. Send the message again.", "staging_expired"); }
}

export class ChatUploadFrozenError extends HttpError {
  constructor() { super(503, "Oron is briefly read-only. Try again shortly.", "writes_frozen"); }
}
/** Staging is transient state: while the host freezes writes it admits nothing and cleans nothing. */
async function assertWritable() { if (await hostWritesFrozen()) throw new ChatUploadFrozenError(); }

function bucket() {
  const store = runtime().BUCKET;
  if (!store) throw new HttpError(503, "File storage is not configured yet.");
  return store;
}
const ownerPrefix = (owner: string) => `${CHAT_UPLOAD_OBJECT_PREFIX}${encodeURIComponent(owner)}/`;
const sessionPrefix = (owner: string, ref: string) => `${ownerPrefix(owner)}${ref}/`;
const partKey = (owner: string, ref: string, index: number, sha256: string) => `${sessionPrefix(owner, ref)}${index}-${sha256}`;

async function recordId(owner: string, requestId: string) {
  return `chat-upload:${await bytesFingerprint(new TextEncoder().encode(`${owner}\n${requestId}`))}`;
}

function parse(row: Row | null): Session | null {
  if (!row) return null;
  try {
    const data = JSON.parse(row.data) as Session;
    if (typeof data.ref !== "string" || !REFERENCE.test(data.ref) || !Array.isArray(data.files) || !Array.isArray(data.parts) || data.parts.length !== data.files.length || !Number.isSafeInteger(data.expiresAt) || !Number.isSafeInteger(data.privacyRevision)) return null;
    return data;
  } catch { return null; }
}
const status = (session: Session): ChatUploadStatus => ({ reference: session.ref, expiresAt: session.expiresAt, uploaded: session.parts.map(part => !!part) });

async function byReference(owner: string, reference: unknown, now: number) {
  if (typeof reference !== "string" || !REFERENCE.test(reference)) throw new ChatUploadGoneError();
  const row = await db().prepare(`SELECT id,data FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.ref')=? AND ${liveSql("records")}`).bind(owner, CHAT_UPLOAD_KIND, reference, now).first<Row>();
  const session = parse(row);
  if (!row || !session) throw new ChatUploadGoneError();
  return { id: row.id, session };
}

async function deletePrefix(prefix: string) {
  const store = bucket();
  let cursor: string | undefined;
  do {
    const page = await store.list({ prefix, cursor, limit: 1000 });
    if (page.objects.length) await store.delete(page.objects.map(object => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

/** Objects first, then the row. A failed object delete keeps the (expired) row, so a later sweep retries it. */
async function teardown(owner: string, id: string, ref: string) {
  await deletePrefix(sessionPrefix(owner, ref));
  await db().prepare("DELETE FROM records WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.ref')=?").bind(id, owner, CHAT_UPLOAD_KIND, ref).run();
}

/**
 * Bounded reconciliation for one owner: tear down sessions that ended (expired, superseded by a privacy
 * change, conversation deleted, turn discarded), then delete staged objects whose session no longer exists
 * (a crash between an object write and its record). Returns what could not be cleaned; the ended rows that
 * remain are the durable record of that failure and are retried by the next sweep.
 */
export async function sweepChatUploads(owner: string, now = Date.now()) {
  let removed = 0, failed = 0;
  // Housekeeping is a write. Under a freeze the rows and objects stay exactly as they are for the purge.
  if (await hostWritesFrozen()) return { removed, failed, frozen: true };
  const expired = (await db().prepare(`SELECT id,data FROM records WHERE owner=? AND kind=? AND NOT COALESCE((${liveSql("records")}),0) ORDER BY created_at ASC LIMIT ?`).bind(owner, CHAT_UPLOAD_KIND, now, SWEEP_LIMIT).all<Row>()).results || [];
  for (const row of expired) {
    const ref = parse(row)?.ref;
    try {
      if (ref) await teardown(owner, row.id, ref);
      else await db().prepare("DELETE FROM records WHERE id=? AND owner=? AND kind=?").bind(row.id, owner, CHAT_UPLOAD_KIND).run();
      removed += 1;
    } catch { failed += 1; }
  }
  try {
    const store = runtime().BUCKET;
    if (store) {
      const prefix = ownerPrefix(owner), page = await store.list({ prefix, limit: ORPHAN_SCAN_LIMIT });
      if (page.objects.length) {
        const live = new Set(((await db().prepare("SELECT json_extract(data,'$.ref') AS ref FROM records WHERE owner=? AND kind=?").bind(owner, CHAT_UPLOAD_KIND).all<{ ref: string | null }>()).results || []).map(row => row.ref));
        const orphans = page.objects.map(object => object.key).filter(key => !live.has(key.slice(prefix.length).split("/")[0]));
        if (orphans.length) { await store.delete(orphans); removed += orphans.length; }
      }
    }
  } catch { failed += 1; }
  if (failed) console.error("Chat upload staging cleanup failed");
  return { removed, failed };
}

function manifest(input: unknown): StagedFile[] {
  if (!Array.isArray(input) || !input.length) throw new HttpError(400, "Choose the files to attach.");
  const files = input.map(item => {
    const file = item && typeof item === "object" ? item as Record<string, unknown> : {};
    if (typeof file.name !== "string" || typeof file.type !== "string" || typeof file.size !== "number") throw new HttpError(400, "Choose valid files to attach.");
    return { name: file.name, type: file.type, size: file.size };
  });
  // The original limits: count, per-file size, combined size, name and supported type.
  validateChatAttachments(files);
  return files.map(file => ({ name: file.name, mimeType: chatAttachmentMimeType(file.name, file.type)!, size: file.size }));
}
const sameManifest = (a: StagedFile[], b: StagedFile[]) => a.length === b.length && a.every((file, index) => file.name === b[index].name && file.mimeType === b[index].mimeType && file.size === b[index].size);

/**
 * Opens, or resumes, the staging session for one request ID. The same request ID with the same ordered files
 * returns the same session and which files are already stored, so a retry uploads only what is missing.
 */
export async function openChatUpload(owner: string, input: { requestId?: unknown; conversationId?: unknown; files?: unknown }, now = Date.now()): Promise<ChatUploadStatus> {
  const { requestId, conversationId } = input;
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) throw new HttpError(400, "Invalid request ID.");
  if (typeof conversationId !== "string" || !conversationId || conversationId.length > 200) throw new HttpError(400, "Choose a conversation before sending.");
  const files = manifest(input.files);
  await assertWritable();
  bucket();
  await sweepChatUploads(owner, now);
  const id = await recordId(owner, requestId);
  const read = async () => db().prepare(`SELECT id,data,COALESCE((${liveSql("records")}),0) AS live FROM records WHERE id=? AND owner=? AND kind=?`).bind(now, id, owner, CHAT_UPLOAD_KIND).first<Row & { live: number }>();
  let row = await read(), session = parse(row);
  if (row && (!session || !row.live)) {
    // This request's earlier generation ended (expiry, a privacy change, a discard): finish its teardown
    // before a new generation is admitted, so its bytes can never be resumed.
    if (session) await teardown(owner, id, session.ref);
    else await db().prepare("DELETE FROM records WHERE id=? AND owner=? AND kind=?").bind(id, owner, CHAT_UPLOAD_KIND).run();
    row = null;
  }
  if (!row) {
    const ref = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
    const created: Omit<Session, "privacyRevision"> = { ref, requestId, turnId: turnRecordId(owner, requestId), conversationId, files, parts: files.map(() => null), expiresAt: now + CHAT_UPLOAD_TTL_MS };
    // One statement admits the session: it counts this owner's sessions and reads the authoritative privacy
    // revision as it inserts, so no interleaving can exceed the cap, and one winner exists per request ID.
    await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,?,json_set(?,'$.privacyRevision',${currentPrivacyRevisionSql("?")}),?,?
      WHERE (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?)<?`).bind(id, owner, CHAT_UPLOAD_KIND, JSON.stringify(created), owner, now, now, owner, CHAT_UPLOAD_KIND, MAX_CHAT_UPLOAD_SESSIONS).run();
    row = await read(); session = parse(row);
    if (!row || !session) throw new HttpError(429, "Too many uploads are in progress. Try again in a few minutes.");
    if (!row.live) {
      // Admitted for a deleted conversation or a discarded message: it could never be sent.
      await teardown(owner, id, session.ref);
      throw new ChatUploadGoneError();
    }
  }
  if (!session || session.requestId !== requestId || session.conversationId !== conversationId || !sameManifest(session.files, files)) throw new HttpError(409, "This request already has different attachments.");
  return status(session);
}

/** Stores one file of an open session after checking its exact size and format against the declared entry. */
export async function storeChatUploadPart(owner: string, reference: unknown, indexInput: unknown, file: File, now = Date.now()): Promise<ChatUploadStatus> {
  await assertWritable();
  const { id, session } = await byReference(owner, reference, now);
  const index = typeof indexInput === "string" && /^[0-4]$/.test(indexInput) ? Number(indexInput) : -1;
  const declared = session.files[index];
  if (!declared) throw new HttpError(400, "Choose a declared attachment.");
  if (file.size !== declared.size) throw new HttpError(400, "Attachment size did not match its declared size.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength !== declared.size) throw new HttpError(400, "Attachment size did not match its content.");
  try { validateChatAttachmentBytes(declared.mimeType, bytes); } catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "Invalid attachment."); }
  const sha256 = await bytesFingerprint(bytes);
  const existing = session.parts[index];
  if (existing) {
    if (existing.sha256 === sha256) return status(session);
    throw new HttpError(409, "This attachment was already uploaded with different content.");
  }
  // The digest is part of the key, so concurrent uploads of different bytes never overwrite each other.
  const key = partKey(owner, session.ref, index, sha256);
  await bucket().put(key, bytes, { httpMetadata: { contentType: "application/octet-stream" } });
  const path = `$.parts[${index}]`;
  const claimed = await db().prepare(`UPDATE records SET data=json_set(data,'${path}',json(?)),updated_at=? WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.ref')=? AND json_extract(data,'${path}') IS NULL AND ${liveSql("records")}`)
    .bind(JSON.stringify({ sha256 }), now, id, owner, CHAT_UPLOAD_KIND, session.ref, now).run();
  const current = parse(await db().prepare(`SELECT id,data FROM records WHERE id=? AND owner=? AND kind=? AND ${liveSql("records")}`).bind(id, owner, CHAT_UPLOAD_KIND, now).first<Row>());
  const winner = current && current.ref === session.ref ? current.parts[index] : null;
  if (winner?.sha256 === sha256) return status(current!);
  // Lost to a different upload, or the session ended meanwhile: this request's object must not remain.
  if (!claimed.meta?.changes || !winner) await bucket().delete(key).catch(() => console.error("Chat upload staging cleanup failed"));
  if (winner) throw new HttpError(409, "This attachment was already uploaded with different content.");
  throw new ChatUploadGoneError();
}

/**
 * The ordered files of a complete, live session for one send, with the privacy revision the generation was
 * admitted under. Bound to the authenticated owner, the request ID and the conversation it was opened for;
 * every object is re-read and checked against its recorded size and digest.
 */
export async function readChatUpload(owner: string, reference: unknown, bound: { requestId: unknown; conversationId: unknown }, now = Date.now()): Promise<{ files: File[]; privacyRevision: number }> {
  const { session } = await byReference(owner, reference, now);
  if (bound.requestId !== session.requestId || bound.conversationId !== session.conversationId) throw new HttpError(409, "These attachments belong to a different message.");
  validateChatAttachments(session.files.map(file => ({ name: file.name, type: file.mimeType, size: file.size })));
  const files: File[] = [];
  for (const [index, declared] of session.files.entries()) {
    const part = session.parts[index];
    if (!part || !SHA256.test(part.sha256)) throw new HttpError(409, "Upload every attachment before sending.");
    const object = await bucket().get(partKey(owner, session.ref, index, part.sha256));
    if (!object) throw new ChatUploadGoneError();
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength !== declared.size || await bytesFingerprint(bytes) !== part.sha256) throw new ChatUploadGoneError();
    files.push(new File([bytes], declared.name, { type: declared.mimeType }));
  }
  return { files, privacyRevision: session.privacyRevision };
}

/** Ends a session (after a saved answer, or on discard): it expires at once, then its objects and row go. */
export async function closeChatUpload(owner: string, reference: unknown, now = Date.now()) {
  if (typeof reference !== "string" || !REFERENCE.test(reference)) return false;
  await assertWritable();
  const row = await db().prepare("SELECT id,data FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.ref')=?").bind(owner, CHAT_UPLOAD_KIND, reference).first<Row>();
  if (!row) return false;
  // Expire first, in one statement: a concurrent send or upload is refused even if the deletes below fail.
  await db().prepare("UPDATE records SET data=json_set(data,'$.expiresAt',0),updated_at=? WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.ref')=?").bind(now, row.id, owner, CHAT_UPLOAD_KIND, reference).run();
  try { await teardown(owner, row.id, reference); } catch { console.error("Chat upload staging cleanup failed"); }
  return true;
}

/**
 * Ends every session of this owner that matches (a discarded request, a deleted conversation). Bounded by
 * the session cap. A session that cannot be cleaned now stays ended and is retried by the sweep.
 */
export async function closeChatUploadsFor(owner: string, match: { requestId?: string; conversationId?: string }, now = Date.now()) {
  const field = match.requestId !== undefined ? "requestId" : "conversationId", value = match.requestId ?? match.conversationId;
  if (typeof value !== "string" || !value || value.length > 200) return 0;
  await assertWritable();
  const rows = (await db().prepare(`SELECT json_extract(data,'$.ref') AS ref FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.${field}')=? LIMIT ?`).bind(owner, CHAT_UPLOAD_KIND, value, MAX_CHAT_UPLOAD_SESSIONS + SWEEP_LIMIT).all<{ ref: string | null }>()).results || [];
  let closed = 0;
  for (const row of rows) if (await closeChatUpload(owner, row.ref, now)) closed += 1;
  return closed;
}
