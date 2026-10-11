/** Owner-scoped conversation storage. Existing single-stream messages are retained. */
import { deleteConversationAttachments } from "./attachments";
import type { ChatAttachment } from "./attachment-types";
export type Conversation = { id: string; title: string; preview: string; messageCount: number; createdAt: number; updatedAt: number };
export type Message = { id: string; role: string; content: unknown; conversationId: string; attachments?: ChatAttachment[]; createdAt: number; updatedAt: number };
type Row = { id: string; data: string; created_at: number; updated_at: number };
type Cursor = { time: number; id: string };
const decode = <T>(row: Row): T => ({ ...JSON.parse(row.data), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at });
const encodeCursor = (time: number, id: string) => btoa(JSON.stringify({ time, id }));
function cursor(value?: string | null): Cursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(atob(value));
    if (!Number.isSafeInteger(parsed.time) || typeof parsed.id !== "string" || parsed.id.length > 200) throw new Error();
    return parsed;
  } catch { throw new TypeError("The history cursor is invalid."); }
}
export const conversationTitle = (message: string) => message.replace(/\s+/g, " ").trim().slice(0, 80) || "New chat";

export function conversationStore(database: D1Database) {
  async function get(owner: string, id: string) {
    const row = await database.prepare("SELECT * FROM records WHERE owner=? AND kind='conversation' AND id=?").bind(owner, id).first<Row>();
    return row ? decode<Conversation>(row) : null;
  }
  async function ensureLegacy(owner: string) {
    const id = `legacy:${owner}`;
    // Batch is atomic: concurrent state reads converge on one preserved transcript.
    await database.batch([
      database.prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at)
        SELECT ?,?,'conversation',json_object('title','Earlier conversation','preview','','messageCount',COUNT(*)),MIN(created_at),MAX(updated_at)
        FROM records WHERE owner=? AND kind='message' AND json_extract(data,'$.conversationId') IS NULL HAVING COUNT(*)>0`).bind(id, owner, owner),
      database.prepare("UPDATE records SET data=json_set(data,'$.conversationId',?) WHERE owner=? AND kind='message' AND json_extract(data,'$.conversationId') IS NULL").bind(id, owner),
    ]);
    return id;
  }
  async function create(owner: string, id: string = crypto.randomUUID(), title = "New chat") {
    const now = Date.now();
    await database.prepare("INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,'conversation',?,?,?)")
      .bind(id, owner, JSON.stringify({ title, preview: "", messageCount: 0 }), now, now).run();
    const saved = await get(owner, id);
    if (!saved) throw new TypeError("This conversation could not be created.");
    return saved;
  }
  async function defaultConversation(owner: string) {
    const id = await ensureLegacy(owner);
    return (await get(owner, id)) || create(owner, id, "Assistant activity");
  }
  async function list(owner: string, before?: string | null) {
    await ensureLegacy(owner);
    const boundary = cursor(before);
    const statement = database.prepare(`SELECT * FROM records WHERE owner=? AND kind='conversation'
      ${boundary ? "AND (updated_at<? OR (updated_at=? AND id<?))" : ""} ORDER BY updated_at DESC,id DESC LIMIT 51`);
    const rows = (await (boundary ? statement.bind(owner, boundary.time, boundary.time, boundary.id) : statement.bind(owner)).all<Row>()).results || [];
    const hasMore = rows.length > 50;
    const visible = rows.slice(0, 50);
    const last = visible.at(-1);
    return { conversations: visible.map(row => decode<Conversation>(row)), nextCursor: hasMore && last ? encodeCursor(last.updated_at, last.id) : null };
  }
  async function messages(owner: string, id: string, before?: string | null, limit = 40) {
    const conversation = await get(owner, id);
    if (!conversation) return null;
    const boundary = cursor(before);
    const count = Math.max(1, Math.min(limit, 100));
    const statement = database.prepare(`SELECT * FROM records WHERE owner=? AND kind='message' AND json_extract(data,'$.conversationId')=?
      ${boundary ? "AND (created_at<? OR (created_at=? AND id<?))" : ""} ORDER BY created_at DESC,id DESC LIMIT ?`);
    const rows = (await (boundary ? statement.bind(owner, id, boundary.time, boundary.time, boundary.id, count + 1) : statement.bind(owner, id, count + 1)).all<Row>()).results || [];
    const visible = rows.slice(0, count);
    const oldest = visible.at(-1);
    return { conversation, messages: visible.reverse().map(row => decode<Message>(row)), olderCursor: rows.length > count && oldest ? encodeCursor(oldest.created_at, oldest.id) : null };
  }
  async function append(owner: string, id: string, prompt: string, reply: unknown, details: Record<string, unknown> = {}, attachments: ChatAttachment[] = []) {
    const now = Date.now();
    const userId = crypto.randomUUID();
    const assistantId = crypto.randomUUID();
    const preview = typeof reply === "object" && reply && "summary" in reply ? String(reply.summary).slice(0, 160) : "";
    const insert = (messageId: string, data: unknown, offset: number) => database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,'message',?,updated_at-?,updated_at-? FROM records WHERE owner=? AND kind='conversation' AND id=?`)
      .bind(messageId, owner, JSON.stringify(data), offset, offset, owner, id);
    const results = await database.batch([
      database.prepare(`UPDATE records SET data=json_set(data,'$.title',CASE WHEN json_extract(data,'$.title')='New chat' THEN ? ELSE json_extract(data,'$.title') END,
        '$.preview',?,'$.messageCount',COALESCE(json_extract(data,'$.messageCount'),0)+2),updated_at=MAX(updated_at+2,?) WHERE owner=? AND kind='conversation' AND id=?`)
        .bind(conversationTitle(prompt) === "New chat" && attachments[0] ? conversationTitle(attachments[0].name) : conversationTitle(prompt), preview, now + 1, owner, id),
      insert(userId, { role: "user", content: prompt, conversationId: id, ...(attachments.length ? { attachments } : {}) }, 1),
      insert(assistantId, { ...details, role: "assistant", content: reply, conversationId: id }, 0),
    ]);
    if (!results[0].meta.changes) return null; // Deletion during a model call cannot recreate a chat.
    const [conversation, saved] = await Promise.all([
      get(owner, id),
      database.prepare("SELECT created_at FROM records WHERE owner=? AND kind='message' AND id=?").bind(owner, assistantId).first<{ created_at: number }>(),
    ]);
    return conversation && saved ? { id: assistantId, userId, conversation, createdAt: saved.created_at } : null;
  }
  async function remove(owner: string, id: string) {
    if (!await get(owner, id)) return false;
    const cleanupId = crypto.randomUUID();
    const now = Date.now();
    const statements = [
      database.prepare("DELETE FROM records WHERE owner=? AND kind='message' AND json_extract(data,'$.conversationId')=?").bind(owner, id),
      database.prepare("DELETE FROM records WHERE owner=? AND kind='conversation' AND id=?").bind(owner, id),
    ];
    statements.unshift(database.prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)").bind(cleanupId, owner, "attachment-cleanup", JSON.stringify({ conversationId: id }), now, now));
    await database.batch(statements);
    try {
      await deleteConversationAttachments(owner, id);
      await database.prepare("DELETE FROM records WHERE owner=? AND kind='attachment-cleanup' AND id=?").bind(owner, cleanupId).run();
    } catch { /* The queued tombstone retries on a future authenticated state read. */ }
    return true;
  }
  async function attachment(owner: string, attachmentId: string) {
    const row = await database.prepare("SELECT * FROM records WHERE owner=? AND kind='message' AND EXISTS (SELECT 1 FROM json_each(records.data,'$.attachments') WHERE json_extract(json_each.value,'$.id')=?) LIMIT 1").bind(owner, attachmentId).first<Row>();
    if (!row) return null;
    const message = decode<Message>(row);
    const found = message.attachments?.find(item => item.id === attachmentId);
    return found ? { conversationId: message.conversationId, attachment: found } : null;
  }
  return { get, ensureLegacy, create, defaultConversation, list, messages, append, remove, attachment };
}
