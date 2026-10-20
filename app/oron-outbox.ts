/**
 * Durable browser recovery for messages the owner has sent but Oron has not yet
 * confirmed. Records live in IndexedDB (Files/Blobs are stored natively, no
 * base64 expansion) under an owner scope supplied by the authenticated state,
 * so one browser profile never shows another account's drafts.
 *
 * Invariants:
 * - A message is accepted (composer cleared) only after its record is stored,
 *   and the per-owner bound is enforced inside the same IndexedDB transaction,
 *   so several tabs together can never exceed it or hide a stored entry.
 * - A request identity change (conversation binding, a deliberate new key) is
 *   stored before the request can be sent with it.
 * - Recovery never executes anything by itself: after a reload every record is
 *   reconciled against the server's authoritative turn status and durable
 *   privacy revision first. Saved answers are applied; anything else is shown
 *   to the owner to resume or discard.
 */
export type OutboxFile = { id: string; name: string; mimeType: string; size: number; blob: Blob };
export type OutboxRecord = {
  scope: string; localId: string; requestId: string; conversationId: string | null; text: string;
  files: OutboxFile[]; web: boolean; sourceIds?: string[]; draftKey: string; createdAt: number;
  /** The server privacy revision the owner composed this message at. */
  privacyRevision: number;
  /** Durable discard intent: kept (content-free) until the server confirms the
   * cancellation or a committed outcome, and never resumable. */
  cancelRequested?: boolean;
};
export type OutboxStorage = {
  /** Atomically accept a new record unless the owner already has `limit` stored. */
  add(record: OutboxRecord, limit: number): Promise<void>;
  /** Atomically replace existing records (identity/binding updates). */
  update(records: OutboxRecord[]): Promise<void>;
  remove(localIds: string[]): Promise<void>;
  all(): Promise<OutboxRecord[]>;
};
export class OutboxLimitError extends Error {
  constructor() { super("Too many unsent messages are already waiting in this browser, including other tabs. Wait for them to finish or discard one."); }
}
export const OUTBOX_LIMIT = 5;
export const OUTBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const DB_NAME = "oron-outbox";
const STORE = "turns";

/** IndexedDB-backed storage. Every operation rejects if storage is unavailable, full or blocked. */
export function indexedDbOutbox(factory: IDBFactory | undefined = typeof indexedDB === "undefined" ? undefined : indexedDB): OutboxStorage {
  let opened: Promise<IDBDatabase> | null = null;
  const database = () => {
    if (!factory) return Promise.reject(new Error("Browser storage is unavailable."));
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DB_NAME, 1);
      request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: "localId" }); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { opened = null; reject(request.error || new Error("Browser storage is unavailable.")); };
      request.onblocked = () => { opened = null; reject(new Error("Browser storage is blocked by another tab.")); };
    });
    return opened;
  };
  /** Runs `work` in one readwrite/readonly transaction and resolves only after it commits. */
  const transaction = async <T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, fail: (error: Error) => void) => Promise<T> | T) => {
    const tx = (await database()).transaction(STORE, mode);
    let failure: Error | null = null;
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Browser storage failed."));
    });
    const fail = (error: Error) => { failure = error; try { tx.abort(); } catch { /* Already finished. */ } };
    let value: T;
    try { value = await work(tx.objectStore(STORE), fail); } catch (error) { fail(error instanceof Error ? error : new Error("Browser storage failed.")); await done.catch(() => undefined); throw failure; }
    await done;
    return value;
  };
  const result = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Browser storage failed."));
  });
  return {
    add: (record, limit) => transaction("readwrite", async (store, fail) => {
      // Count and insert in the same transaction: IndexedDB serializes readwrite
      // transactions on a store across tabs, so the bound is atomic.
      const existing = await result(store.getAll() as IDBRequest<OutboxRecord[]>);
      if (existing.filter(item => item.scope === record.scope).length >= limit) { fail(new OutboxLimitError()); return; }
      await result(store.add(record));
    }),
    update: records => transaction("readwrite", async (store, fail) => {
      for (const record of records) {
        if (!await result(store.get(record.localId))) { fail(new Error("A message waiting to send was removed in another tab.")); return; }
        await result(store.put(record));
      }
    }),
    remove: async localIds => { if (localIds.length) await transaction("readwrite", async store => { for (const id of localIds) await result(store.delete(id)); }); },
    all: () => transaction("readonly", store => result(store.getAll() as IDBRequest<OutboxRecord[]>)),
  };
}

/** Every stored owner record in submission order (never truncated). Other scopes
 * (account change) and expired records are erased. */
export async function loadOutbox(storage: OutboxStorage, scope: string, now = Date.now()) {
  // Only this scope's records are visible, and only this scope's expired records are pruned.
  // Another account's (or tab's) records are hidden but kept intact, keys and files included,
  // so switching accounts never erases their accepted messages.
  const records = (await storage.all()).filter(record => record.scope === scope);
  const expired = records.filter(record => now - record.createdAt > OUTBOX_MAX_AGE_MS);
  if (expired.length) await storage.remove(expired.map(record => record.localId));
  return records.filter(record => !expired.includes(record)).sort((a, b) => a.createdAt - b.createdAt);
}

export type TurnStatusResponse =
  | { status: "not_found" | "conversation_missing" | "queued" | "pending" | "failed" | "unknown" | "cancelled" | "unavailable"; errorCode?: string; privacyRevision?: number }
  | ({ status: "succeeded" } & Record<string, unknown>);

export type RecoveryDecision =
  | { kind: "apply"; receipt: Record<string, unknown> }
  | { kind: "resume"; retry: boolean }
  | { kind: "unconfirmed"; reason: string }
  | { kind: "unverified"; reason: string }
  | { kind: "drop"; reason: string };

/**
 * Map the server's authoritative turn status to a safe recovery action. Nothing
 * auto-sends; `resume` only enables the owner's Resume, which keeps the same key.
 *
 * `revisionAfter` must be read AFTER the status response: a saved receipt is
 * applied only if no deletion/forget happened since the server built it, and an
 * unsent message is offered only if its own revision is still current. Until
 * then the record stays content-free (`unverified`). `response` is null when the
 * record was never bound to a conversation (and so never sent) or the status
 * could not be read.
 */
export function recoveryDecision(record: Pick<OutboxRecord, "conversationId" | "privacyRevision">, response: TurnStatusResponse | null, revisionAfter: number | null): RecoveryDecision {
  const unverified: RecoveryDecision = { kind: "unverified", reason: "Oron could not check this restored message with the server yet." };
  if (revisionAfter === null || (record.conversationId && !response)) return unverified;
  if (response?.status === "succeeded") return response.privacyRevision === revisionAfter ? { kind: "apply", receipt: response } : unverified;
  if (response?.status === "cancelled") return { kind: "drop", reason: "A restored message was cancelled or belonged to a deleted chat, so it was discarded." };
  if (response?.status === "unavailable") return { kind: "drop", reason: "A restored message’s saved reply is no longer available, so it was discarded." };
  if (response?.status === "conversation_missing") return { kind: "drop", reason: "A restored message belonged to a chat that no longer exists, so it was discarded." };
  if (record.privacyRevision !== revisionAfter) return { kind: "drop", reason: "Private context was removed after a restored message was written, so it was discarded." };
  if (response?.status === "unknown") return { kind: "unconfirmed", reason: "Oron may have saved this message, but it could not be confirmed. Check the conversation before sending it again." };
  return { kind: "resume", retry: response?.status === "failed" };
}

/** How a stored record is restored after reload: a discard intent is never resumable. */
export function restoredStatus(record: Pick<OutboxRecord, "cancelRequested">): "cancelling" | "recovered" {
  return record.cancelRequested ? "cancelling" : "recovered";
}

/**
 * Which discard path owns a message: only a conversation binding that reached the
 * journal (`durableConversationId`) proves the request could have been sent, so only
 * then may a server cancellation outcome decide anything. An in-memory binding whose
 * persistence failed is still an unbound, never-sent entry on disk.
 */
export function discardMode(item: { durableConversationId: string | null }): "bound" | "unbound" {
  return item.durableConversationId ? "bound" : "unbound";
}

/**
 * Durably discard a message that was never bound to a conversation (so never
 * sent). Success means the stored copy is gone (`removed`) or replaced by a
 * content-free, never-resumable intent (`intent`). `failed` means neither could be
 * persisted: the caller must keep the message visible and blocked, and must not
 * report the discard as done — otherwise a reload would offer it for Resume.
 */
export async function discardUnbound(storage: OutboxStorage, intent: OutboxRecord): Promise<"removed" | "intent" | "failed"> {
  try { await storage.remove([intent.localId]); return "removed"; } catch { /* Fall back to a content-free intent. */ }
  try { await storage.update([{ ...intent, text: "", files: [], sourceIds: undefined, cancelRequested: true }]); return "intent"; } catch { return "failed"; }
}

export const UNSAVED_DISCARD_NOTICE = "The discard was not saved or confirmed: this browser could not update its storage. The message stays here, blocked, and will not be sent from this page. If the page reloads before the discard is saved, it may reappear. Retry the discard.";

/** What the UI may do after a never-sent discard attempt: hide only on a persisted outcome. */
export function unboundDiscardView(outcome: "removed" | "intent" | "failed"): { hide: boolean; error?: string } {
  return outcome === "failed" ? { hide: false, error: UNSAVED_DISCARD_NOTICE } : { hide: true };
}

/** Restored text/files stay undisclosed while unverified, in EVERY status (including a
 * slow or failed discard), until the server privacy check has permitted disclosure. */
export function contentHidden(item: { unverified?: boolean; status?: string }) {
  return item.unverified === true;
}
