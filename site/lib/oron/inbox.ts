import { HttpError } from './auth';
import { db, runtime } from './store';
import { sourceContextGuard } from './source-context-guard';
import { assertOperation } from './integration-operations';
import { forgottenContextGuard } from './private-context-guard';
import type { GeneratedInboxDraft, InboxDraft, InboxEvent, InboxHistoryEntry, InboxProvider } from './inbox-types';

type Row = { id: string; data: string; created_at: number; updated_at: number };
type Review = NonNullable<InboxDraft['review']>;
type DeliveryAck = { id: string; token: string; status: 'sent' | 'failed' | 'unknown'; providerMessageId?: string };
type Account = { id: string; generation: string; connectedAt: number; sessionId?: string };
type Config = { enabled: boolean; accounts: Partial<Record<InboxProvider, Account>> };
export type InboxDependencies = {
  now?: () => number;
  generate: (owner: string, event: InboxEvent, history: InboxHistoryEntry[]) => Promise<GeneratedInboxDraft>;
  notify?: (owner: string, draft: InboxDraft) => Promise<Review>;
  saveImage?: (owner: string, key: string, image: NonNullable<InboxEvent['image']>) => Promise<void>;
  loadImage?: (owner: string, key: string) => Promise<string>;
  deleteImage?: (owner: string, key: string) => Promise<void>;
  verify?: (owner: string, draft: InboxDraft) => Promise<boolean>;
};
const KIND = 'inbox-draft';
const ACTIVE = ['queued', 'generating', 'draft', 'approved'];
const MAX_EVENT_AGE = 24 * 60 * 60 * 1000;
const RETENTION_MS = 7 * MAX_EVENT_AGE, FULL_RETENTION_PASS_MS = 60 * 60_000;
export const INBOX_IMAGE_LIMIT = 4 * 1024 * 1024;
export async function inboxHash(value: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), b => b.toString(16).padStart(2, '0')).join('');
}
function fail(status: number, message: string): never { throw new HttpError(status, message); }
function text(value: unknown, label: string, max: number, empty = false): string {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || !empty && !value.trim()) fail(400, `Provide a valid ${label}.`);
  return value.trim();
}
/** Registered write operation for one inbox provider; an unknown provider has none and is refused. */
export function inboxOperationFor(provider: unknown) {
  const id = provider === 'whatsapp' ? 'inbox.reply.send' : provider === 'telegram' ? 'inbox.reply.send.telegram' : null;
  if (!id) throw new HttpError(409, 'This inbox provider has no registered delivery operation.');
  return assertOperation(id, { kind: 'write', approval: 'owner_review', executor: 'inbox.bridge', provider: provider as 'whatsapp' | 'telegram' });
}
export function privateInboxTarget(provider: unknown, accountId: unknown, chatId: unknown) {
  if (typeof accountId !== 'string' || !accountId || accountId.length > 200 || typeof chatId !== 'string') return false;
  if (provider === 'telegram') return /^[1-9]\d{0,19}$/.test(chatId);
  if (provider === 'whatsapp') return /^\d{3,30}(?::\d{1,5})?@(s\.whatsapp\.net|lid)$/.test(chatId) && chatId !== accountId;
  return false;
}
export function normalizeInboxEvent(value: unknown, now = Date.now()): InboxEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Provide a personal message.');
  const v = value as Record<string, unknown>;
  // Recheck channel admission here, independently of every adapter.
  if (v.chatType !== 'private' || v.incoming !== true || v.isBot !== false) return null;
  if (!privateInboxTarget(v.provider, v.accountId, v.chatId) || v.senderId === v.accountId) return null;
  const provider = v.provider as InboxProvider;
  const senderId = text(v.senderId, 'sender ID', 200), chatId = String(v.chatId), accountId = text(v.accountId, 'account ID', 200);
  if (provider === 'telegram' && senderId !== chatId || provider === 'whatsapp' && !privateInboxTarget(provider, accountId, senderId)) return null;
  const messageId = text(v.messageId, 'message ID', 200);
  if (/[\s/\\]/.test(messageId)) fail(400, 'Provide a valid message ID.');
  if (!Number.isSafeInteger(v.receivedAt) || Number(v.receivedAt) > now + 60_000 || Number(v.receivedAt) < now - MAX_EVENT_AGE) return null;
  const message = text(v.text ?? '', 'message text under 12,000 characters', 12_000, true);
  let image: InboxEvent['image'];
  if (v.image !== undefined) {
    if (!v.image || typeof v.image !== 'object' || Array.isArray(v.image)) fail(400, 'Provide a supported image.');
    const i = v.image as Record<string, unknown>;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(String(i.mimeType)) || typeof i.data !== 'string' || i.data.length > Math.ceil(INBOX_IMAGE_LIMIT / 3) * 4 || i.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(i.data)) fail(400, 'Use a JPEG, PNG or WebP image under 4 MB.');
    const bytes = Uint8Array.from(atob(i.data), c => c.charCodeAt(0));
    if (bytes.length > INBOX_IMAGE_LIMIT) fail(413, 'Use an image under 4 MB.');
    image = { mimeType: String(i.mimeType), data: i.data, name: text(i.name ?? 'image', 'image name', 180) };
  }
  if (!message && !image) return null;
  return { provider, accountId, chatId, senderId, messageId, receivedAt: Number(v.receivedAt), chatType: 'private', incoming: true, isBot: false, text: message, ...(typeof v.senderName === 'string' ? { senderName: text(v.senderName, 'sender name', 160, true) } : {}), ...(image ? { image } : {}) };
}
function decode(row: Row): InboxDraft { return { ...JSON.parse(row.data), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at }; }
function encoded(draft: InboxDraft) {
  const result = { ...draft } as Partial<InboxDraft>;
  delete result.id; delete result.createdAt; delete result.updatedAt;
  // Existing Forget/source-removal traversals discover these declared copies.
  return JSON.stringify({ ...result, sourceIds: draft.evidence.filter(r => r.kind === 'source').map(r => r.id), memoryIds: draft.evidence.filter(r => r.kind === 'memory').map(r => r.id), wikiIds: draft.evidence.filter(r => r.kind === 'wiki-page').map(r => r.id) });
}

/** Durable draft state. Provider sends happen only after a one-shot delivery claim. */
export function inboxStore(database: D1Database, deps: InboxDependencies) {
  const now = deps.now ?? Date.now;
  const configKey = (owner: string) => 'inbox-config:' + owner;
  async function config(owner: string): Promise<Config> {
    const row = await database.prepare('SELECT value FROM keys WHERE key=?').bind(configKey(owner)).first<{ value: string }>();
    return row ? JSON.parse(row.value) : { enabled: false, accounts: {} };
  }
  async function updateConfig(owner: string, mutate: (cfg: Config) => Config, sessionId?: string) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await database.prepare('SELECT value FROM keys WHERE key=?').bind(configKey(owner)).first<{ value: string }>();
      const next = mutate(row ? JSON.parse(row.value) : { enabled: false, accounts: {} });
      const guard = sessionId ? 'AND NOT EXISTS(SELECT 1 FROM keys WHERE key=?)' : '', extra = sessionId ? [`inbox-revoked:${owner}:${sessionId}`] : [];
      const result = row ? await database.prepare(`UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? ${guard}`).bind(JSON.stringify(next), now(), configKey(owner), row.value, ...extra).run() : await database.prepare(`INSERT OR IGNORE INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1 ${guard}`).bind(configKey(owner), JSON.stringify(next), now(), ...extra).run();
      if (result.meta.changes) return next;
    }
    return fail(409, 'Inbox settings changed. Try again.');
  }
  async function configure(owner: string, enabled: boolean) {
    if (typeof enabled !== 'boolean') fail(400, 'Choose whether personal reply drafts are enabled.');
    const cfg = await updateConfig(owner, c => ({ ...c, enabled }));
    if (!enabled) await database.prepare(`UPDATE records SET data=json_set(data,'$.status','superseded','$.review',NULL),updated_at=? WHERE owner=? AND kind=? AND json_extract(data,'$.status') IN ('queued','generating','draft','approved')`).bind(now(), owner, KIND).run();
    return cfg;
  }
  async function connect(owner: string, provider: InboxProvider, accountId: string, sessionId?: string) {
    if (!['whatsapp', 'telegram'].includes(provider)) fail(400, 'Choose WhatsApp or Telegram.');
    accountId = text(accountId, 'account ID', 200);
    if (sessionId !== undefined) {
      if (!/^[0-9a-f-]{36}$/i.test(sessionId)) fail(400, 'Use a valid bridge session.');
      if (await database.prepare('SELECT key FROM keys WHERE key=?').bind(`inbox-revoked:${owner}:${sessionId}`).first()) fail(403, 'This bridge was disconnected. Set up a new bridge session.');
    }
    const cfg = await updateConfig(owner, c => {
      const existing = c.accounts[provider];
      if (sessionId && existing && (existing.id !== accountId || existing.sessionId !== sessionId)) fail(409, 'Disconnect the existing WhatsApp bridge in Oron before linking a different session.');
      return { ...c, accounts: { ...c.accounts, [provider]: existing?.id === accountId ? existing : { id: accountId, generation: crypto.randomUUID(), connectedAt: now(), ...(sessionId ? { sessionId } : {}) } } };
    }, sessionId);
    return cfg.accounts[provider]!;
  }
  async function disconnect(owner: string, provider: InboxProvider) {
    const prior = (await config(owner)).accounts[provider];
    if (prior?.sessionId) await database.prepare('INSERT OR IGNORE INTO keys(key,value,updated_at) VALUES(?,?,?)').bind(`inbox-revoked:${owner}:${prior.sessionId}`, 'revoked', now()).run();
    await updateConfig(owner, c => { const accounts = { ...c.accounts }; delete accounts[provider]; return { ...c, accounts }; });
    await database.prepare(`UPDATE records SET data=json_set(data,'$.status','superseded','$.review',NULL),updated_at=? WHERE owner=? AND kind=? AND json_extract(data,'$.event.provider')=? AND json_extract(data,'$.status') IN ('queued','generating','draft','approved')`).bind(now(), owner, KIND, provider).run();
  }
  async function row(owner: string, id: string) {
    if (typeof id !== 'string' || id.length > 160 || !id) fail(400, 'Choose a reply draft.');
    const r = await database.prepare('SELECT * FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, KIND, id).first<Row>();
    return r ?? fail(404, 'Reply draft not found.');
  }
  const get = async (owner: string, id: string) => decode(await row(owner, id));
  async function cleanImages(owner: string, targetId?: string) {
    if (!deps.deleteImage) return;
    const jobs = (await database.prepare(`SELECT cleanup.* FROM records cleanup WHERE cleanup.owner=? AND cleanup.kind='inbox-image-cleanup' ${targetId ? "AND json_extract(cleanup.data,'$.draftId')=?" : ''} AND (json_extract(cleanup.data,'$.ready')=1 OR cleanup.created_at<?) AND NOT EXISTS(SELECT 1 FROM records draft WHERE draft.owner=cleanup.owner AND draft.kind='inbox-draft' AND draft.id=json_extract(cleanup.data,'$.draftId') AND json_extract(draft.data,'$.imageKey')=json_extract(cleanup.data,'$.imageKey') AND json_extract(draft.data,'$.status') IN ('queued','generating','draft','approved') AND json_extract(cleanup.data,'$.expiresAt')>?) ORDER BY cleanup.created_at ASC LIMIT 20`).bind(owner, ...(targetId ? [targetId] : []), now() - 180_000, now()).all<Row>()).results ?? [];
    for (const job of jobs) {
      const data = JSON.parse(job.data) as { draftId: string; imageKey: string; expiresAt: number };
      const current = await database.prepare('SELECT * FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, KIND, data.draftId).first<Row>();
      if (current && data.expiresAt > now() && ACTIVE.includes(decode(current).status) && decode(current).imageKey === data.imageKey) continue;
      try {
        await deps.deleteImage(owner, data.imageKey);
        await database.prepare("DELETE FROM records WHERE owner=? AND kind='inbox-image-cleanup' AND id=? AND data=?").bind(owner, job.id, job.data).run();
      } catch { /* The durable cleanup intent survives an unavailable bucket. */ }
    }
  }
  async function list(owner: string) { return ((await database.prepare('SELECT * FROM records WHERE owner=? AND kind=? ORDER BY created_at DESC,id LIMIT 100').bind(owner, KIND).all<Row>()).results ?? []).map(decode); }
  async function privacy(owner: string) {
    const r = await database.prepare("SELECT data FROM records WHERE owner=? AND kind='privacy-revision' AND id=?").bind(owner, `privacy-revision:${encodeURIComponent(owner)}`).first<{ data: string }>();
    return Number(r ? JSON.parse(r.data).revision : 0) || 0;
  }
  async function authorized(owner: string, draft: InboxDraft) {
    const cfg = await config(owner), a = cfg.accounts[draft.event.provider];
    if (!cfg.enabled || a?.id !== draft.event.accountId || a.generation !== draft.accountGeneration || await privacy(owner) !== draft.privacyRevision) fail(409, 'The inbox connection or private context changed. Prepare a fresh draft.');
    return cfg;
  }
  /** Rehydrate exact evidence only for comparison; never copy raw evidence into drafts. */
  async function evidenceSnapshots(owner: string, draft: InboxDraft) {
    const snapshots: { kind: string; id: string; raw: string; updatedAt: number }[] = [];
    if (draft.evidence.length > 80) fail(409, 'Too much evidence. Prepare a fresh draft.');
    for (const ref of draft.evidence) {
      const r = await database.prepare('SELECT data,updated_at FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, ref.kind, ref.id).first<{ data: string; updated_at: number }>();
      if (!r || r.updated_at !== ref.updatedAt || await inboxHash(r.data) !== ref.hash) fail(409, 'Evidence changed or was removed. Prepare a fresh draft.');
      snapshots.push({ kind: ref.kind, id: ref.id, raw: r.data, updatedAt: r.updated_at });
    }
    const prefsRow = await database.prepare('SELECT value FROM keys WHERE key=?').bind('settings:' + owner).first<{ value: string }>();
    const prefs = prefsRow ? JSON.parse(prefsRow.value) : {};
    const connections: { field: string; raw: unknown }[] = [];
    for (const guard of draft.connectionGuards) {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,60}$/.test(guard.field) || await inboxHash(JSON.stringify(prefs[guard.field]) ?? 'null') !== guard.hash) fail(409, 'A source connection changed. Prepare a fresh draft.');
      connections.push({ field: guard.field, raw: prefs[guard.field] ?? null });
    }
    return { snapshots, connections };
  }
  async function update(owner: string, old: Row, draft: InboxDraft, guarded = true, requireLatest = false) {
    const original = decode(old), refs = original.evidence.map(r => ({ kind: r.kind, id: r.id }));
    let guards = '', bindings: (string | number | null)[] = [];
    if (guarded) {
      await authorized(owner, original);
      const { snapshots, connections } = await evidenceSnapshots(owner, original);
      const source = sourceContextGuard(owner, refs, now()), forgotten = forgottenContextGuard(owner, refs);
      guards = `AND COALESCE((SELECT json_extract(data,'$.revision') FROM records WHERE owner=? AND kind='privacy-revision' AND id=?),0)=?
        AND EXISTS(SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.enabled')=1 AND json_extract(value,?)=? AND json_extract(value,?)=?)
        AND NOT EXISTS(SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS(SELECT 1 FROM records e WHERE e.owner=? AND e.kind=json_extract(ref.value,'$.kind') AND e.id=json_extract(ref.value,'$.id') AND e.data=json_extract(ref.value,'$.raw') AND e.updated_at=json_extract(ref.value,'$.updatedAt')))
        AND NOT EXISTS(SELECT 1 FROM json_each(?) ref WHERE COALESCE((SELECT json_quote(json_extract(value,'$.'||json_extract(ref.value,'$.field'))) FROM keys WHERE key=?),'null')<>json_quote(json_extract(ref.value,'$.raw')))
        ${source.sql} ${forgotten.sql}`;
      bindings = [owner, `privacy-revision:${encodeURIComponent(owner)}`, original.privacyRevision, configKey(owner), `$.accounts.${original.event.provider}.id`, original.event.accountId, `$.accounts.${original.event.provider}.generation`, original.accountGeneration, JSON.stringify(snapshots), owner, JSON.stringify(connections), 'settings:' + owner, ...source.bindings, ...forgotten.bindings];
    }
    // Full-record compare-and-swap fences generation, edits, approvals and sends.
    const latest = requireLatest ? `AND NOT EXISTS(SELECT 1 FROM records newer WHERE newer.owner=? AND newer.kind=? AND newer.id<>? AND json_extract(newer.data,'$.event.provider')=? AND json_extract(newer.data,'$.event.accountId')=? AND json_extract(newer.data,'$.event.chatId')=? AND (json_extract(newer.data,'$.event.receivedAt')>? OR newer.created_at>?))` : '';
    const result = await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND data=? ${guards} ${latest}`).bind(encoded(draft), now(), owner, KIND, old.id, old.data, ...bindings, ...(requireLatest ? [owner, KIND, old.id, original.event.provider, original.event.accountId, original.event.chatId, original.event.receivedAt, original.createdAt] : [])).run();
    if (!result.meta.changes) fail(409, 'This reply or its context changed. Review the current draft.');
    if (!ACTIVE.includes(draft.status)) await cleanImages(owner, old.id);
    return get(owner, old.id);
  }
  async function ingest(owner: string, input: unknown) {
    const event = normalizeInboxEvent(input, now()); if (!event) return null;
    const cfg = await config(owner), account = cfg.accounts[event.provider];
    if (!cfg.enabled || account?.id !== event.accountId || event.receivedAt < account.connectedAt - 60_000) return null;
    const id = 'inbox-' + await inboxHash(JSON.stringify([owner, event.provider, event.accountId, event.chatId, event.messageId]));
    const eventHash = await inboxHash(JSON.stringify(event));
    const existing = await database.prepare('SELECT * FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, KIND, id).first<Row>();
    if (existing) { if (decode(existing).eventHash !== eventHash) fail(409, 'This message ID already has different content.'); return decode(existing); }
    let imageKey: string | undefined;
    if (event.image) {
      if (!deps.saveImage) fail(503, 'Image storage is unavailable.');
      const { validateChatAttachmentBytes } = await import('./attachment-types');
      validateChatAttachmentBytes(event.image.mimeType, Uint8Array.from(atob(event.image.data), c => c.charCodeAt(0)));
      imageKey = `${id}/${eventHash}`;
      const cleanupId = 'inbox-cleanup-' + await inboxHash(owner + ':' + imageKey);
      await database.prepare("INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,'inbox-image-cleanup',?,?,?)").bind(cleanupId, owner, JSON.stringify({ draftId: id, imageKey, expiresAt: now() + MAX_EVENT_AGE, ready: false }), now(), now()).run();
      await deps.saveImage(owner, imageKey, event.image);
    }
    const t = now(), draft: InboxDraft = { id, event: { ...event, ...(event.image ? { image: { ...event.image, data: '' } } : {}) }, eventHash, ...(imageKey ? { imageKey } : {}), text: '', needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: t + 10 * 60_000, status: 'queued', revision: 1, attempts: 0, privacyRevision: await privacy(owner), accountGeneration: account.generation, createdAt: t, updatedAt: t };
    await database.batch([
      database.prepare(`UPDATE records SET data=json_set(data,'$.status','superseded','$.review',NULL),updated_at=? WHERE owner=? AND kind=? AND json_extract(data,'$.event.provider')=? AND json_extract(data,'$.event.accountId')=? AND json_extract(data,'$.event.chatId')=? AND json_extract(data,'$.event.receivedAt')<=? AND json_extract(data,'$.status') IN ('queued','generating','draft','approved') AND id<>?`).bind(t, owner, KIND, event.provider, event.accountId, event.chatId, event.receivedAt, id),
      database.prepare(`INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.enabled')=1 AND json_extract(value,?)=?)`).bind(id, owner, KIND, encoded(draft), t, t, configKey(owner), `$.accounts.${event.provider}.generation`, account.generation),
      database.prepare(`UPDATE records SET data=json_set(data,'$.status','superseded'),updated_at=? WHERE owner=? AND kind=? AND id=? AND EXISTS(SELECT 1 FROM records newer WHERE newer.owner=? AND newer.kind=? AND json_extract(newer.data,'$.event.provider')=? AND json_extract(newer.data,'$.event.accountId')=? AND json_extract(newer.data,'$.event.chatId')=? AND json_extract(newer.data,'$.event.receivedAt')>?)`).bind(t, owner, KIND, id, owner, KIND, event.provider, event.accountId, event.chatId, event.receivedAt),
    ]);
    if (imageKey) await database.prepare("UPDATE records SET data=json_set(data,'$.ready',json('true')),updated_at=? WHERE owner=? AND kind='inbox-image-cleanup' AND json_extract(data,'$.imageKey')=?").bind(now(), owner, imageKey).run();
    const saved = await get(owner, id); if (saved.eventHash !== eventHash) fail(409, 'This message ID already has different content.'); return saved;
  }
  async function invalidate(owner: string, input: { provider: InboxProvider; accountId: string; chatId: string; messageId?: string }) {
    if (!privateInboxTarget(input.provider, input.accountId, input.chatId)) return { ok: true };
    await database.prepare(`UPDATE records SET data=json_set(data,'$.status','superseded','$.review',NULL),updated_at=? WHERE owner=? AND kind=? AND json_extract(data,'$.event.provider')=? AND json_extract(data,'$.event.accountId')=? AND json_extract(data,'$.event.chatId')=? AND json_extract(data,'$.status') IN ('queued','generating','draft','approved')`).bind(now(), owner, KIND, input.provider, input.accountId, input.chatId).run();
    return { ok: true };
  }
  async function process(owner: string, id: string) {
    let old = await row(owner, id), draft = decode(old);
    if (draft.status === 'generating' && (draft.lease?.until ?? 0) > now()) return draft;
    if (!['queued', 'generating'].includes(draft.status)) return draft;
    if (draft.attempts >= 3) return update(owner, old, { ...draft, status: 'failed', detail: 'Draft generation failed. Review in Oron.' }, false);
    const token = crypto.randomUUID();
    draft = await update(owner, old, { ...draft, status: 'generating', attempts: draft.attempts + 1, lease: { token, until: now() + 120_000 } });
    try {
      const all = await list(owner), history: InboxHistoryEntry[] = [];
      const inheritedEvidence = new Map<string, InboxDraft['evidence'][number]>(), inheritedConnections = new Map<string, InboxDraft['connectionGuards'][number]>();
      for (const prior of all.filter(d => d.id !== id && d.privacyRevision === draft.privacyRevision && d.event.provider === draft.event.provider && d.event.accountId === draft.event.accountId && d.event.chatId === draft.event.chatId && d.event.receivedAt <= draft.event.receivedAt && d.createdAt > now() - MAX_EVENT_AGE).slice(0, 6).reverse()) {
        // Raw contact bubbles can supply conversation context but never owner facts.
        if (prior.event.text) history.push({ role: 'contact', text: prior.event.text.slice(0, 1500) });
        if (prior.status !== 'sent' || !prior.text) continue;
        try {
          await authorized(owner, prior); await evidenceSnapshots(owner, prior);
          const raw = await row(owner, prior.id);
          inheritedEvidence.set(`inbox-draft:${prior.id}`, { kind: 'inbox-draft', id: prior.id, hash: await inboxHash(raw.data), updatedAt: raw.updated_at });
          for (const ref of prior.evidence) inheritedEvidence.set(`${ref.kind}:${ref.id}`, ref);
          for (const guard of prior.connectionGuards) inheritedConnections.set(guard.field, guard);
          history.push({ role: 'owner', text: prior.text.slice(0, 1500) });
        } catch { /* Revoked or forgotten owner replies never enter model context. */ }
      }
      const event = { ...draft.event };
      if (draft.imageKey && event.image) { if (!deps.loadImage) fail(503, 'Image storage is unavailable.'); event.image = { ...event.image, data: await deps.loadImage(owner, draft.imageKey) }; }
      const generated = await deps.generate(owner, event, history);
      text(generated.text, 'reply under 3,000 characters', 3000, true);
      if (!generated.text.trim() && !generated.needsInput || !Number.isFinite(generated.expiresAt) || generated.expiresAt <= now()) fail(502, 'The reply draft was incomplete.');
      old = await row(owner, id);
      const current = decode(old);
      if (current.status !== 'generating' || current.lease?.token !== token) return current;
      for (const ref of generated.evidence) inheritedEvidence.set(`${ref.kind}:${ref.id}`, ref);
      for (const guard of generated.connectionGuards) inheritedConnections.set(guard.field, guard);
      const ready: InboxDraft = { ...current, ...generated, evidence: [...inheritedEvidence.values()], connectionGuards: [...inheritedConnections.values()], text: generated.text.trim(), expiresAt: Math.min(generated.expiresAt, now() + 10 * 60_000), status: 'draft', lease: undefined, review: undefined };
      // Validate newly gathered evidence, then atomically bind it to this generation.
      await evidenceSnapshots(owner, ready);
      draft = await saveGenerated(owner, old, ready);
      return await notify(owner, draft.id);
    } catch (error) {
      old = await row(owner, id); const current = decode(old);
      if (current.status === 'generating' && current.lease?.token === token) await update(owner, old, { ...current, status: current.attempts >= 3 ? 'failed' : 'queued', lease: undefined, detail: 'Draft preparation needs another attempt.' }, false);
      throw error;
    }
  }
  async function saveGenerated(owner: string, old: Row, ready: InboxDraft) {
    const { snapshots, connections } = await evidenceSnapshots(owner, ready);
    const refs = ready.evidence.map(ref => ({ kind: ref.kind, id: ref.id })), sources = sourceContextGuard(owner, refs, now()), forgotten = forgottenContextGuard(owner, refs);
    await authorized(owner, ready);
    const result = await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND data=?
      AND COALESCE((SELECT json_extract(data,'$.revision') FROM records WHERE owner=? AND kind='privacy-revision' AND id=?),0)=?
      AND EXISTS(SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.enabled')=1 AND json_extract(value,?)=?)
      AND NOT EXISTS(SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS(SELECT 1 FROM records e WHERE e.owner=? AND e.kind=json_extract(ref.value,'$.kind') AND e.id=json_extract(ref.value,'$.id') AND e.data=json_extract(ref.value,'$.raw') AND e.updated_at=json_extract(ref.value,'$.updatedAt')))
      AND NOT EXISTS(SELECT 1 FROM json_each(?) ref WHERE COALESCE((SELECT json_quote(json_extract(value,'$.'||json_extract(ref.value,'$.field'))) FROM keys WHERE key=?),'null')<>json_quote(json_extract(ref.value,'$.raw')))
      ${sources.sql} ${forgotten.sql}`).bind(encoded(ready), now(), owner, KIND, old.id, old.data, owner, `privacy-revision:${encodeURIComponent(owner)}`, ready.privacyRevision, configKey(owner), `$.accounts.${ready.event.provider}.generation`, ready.accountGeneration, JSON.stringify(snapshots), owner, JSON.stringify(connections), 'settings:' + owner, ...sources.bindings, ...forgotten.bindings).run();
    if (!result.meta.changes) fail(409, 'The message or source context changed during drafting.');
    return get(owner, ready.id);
  }
  async function notify(owner: string, id: string) {
    let old = await row(owner, id), draft = decode(old);
    if (!deps.notify || draft.status !== 'draft' || draft.notification || draft.expiresAt <= now()) return draft;
    draft = await update(owner, old, { ...draft, notification: 'sending' });
    try {
      const review = await deps.notify(owner, draft);
      old = await row(owner, id); const current = decode(old);
      if (current.status !== 'draft' || current.revision !== draft.revision) return current;
      return await update(owner, old, { ...current, review, notification: 'sent' });
    } catch {
      old = await row(owner, id); const current = decode(old);
      // Notification failure may have occurred after delivery; never blindly duplicate it.
      if (current.status === 'draft' && current.revision === draft.revision && current.notification === 'sending') return update(owner, old, { ...current, notification: 'unknown', detail: 'Telegram review delivery is uncertain. Open Reply drafts in Oron.' }, false);
      return current;
    }
  }
  function revision(draft: InboxDraft, value: number) { if (!Number.isSafeInteger(value) || value !== draft.revision) fail(409, 'This reply changed. Review its current revision.'); }
  async function edit(owner: string, id: string, rev: number, value: string) {
    const old = await row(owner, id), draft = decode(old); revision(draft, rev);
    if (draft.status !== 'draft' || draft.expiresAt <= now()) fail(409, 'Prepare a fresh reply before editing.');
    const changed = await update(owner, old, { ...draft, text: text(value, 'reply under 3,000 characters', 3000), needsInput: null, ownerEdited: true, revision: rev + 1, review: undefined, notification: undefined });
    return deps.notify ? notify(owner, changed.id) : changed;
  }
  async function reject(owner: string, id: string, rev: number) {
    const old = await row(owner, id), draft = decode(old); revision(draft, rev);
    if (!['draft', 'approved', 'queued'].includes(draft.status)) fail(409, 'This reply is no longer pending.');
    return update(owner, old, { ...draft, status: 'rejected', review: undefined }, false);
  }
  async function approve(owner: string, id: string, rev: number, review?: Pick<Review, 'chatId' | 'userId' | 'messageId' | 'nonce'>) {
    const old = await row(owner, id), draft = decode(old); revision(draft, rev);
    inboxOperationFor(draft.event.provider);
    if (draft.status !== 'draft' || draft.expiresAt <= now() || draft.needsInput || !draft.text.trim()) fail(409, 'This draft needs current information or a new review before sending.');
    if (review && (!draft.review || draft.review.expiresAt <= now() || review.chatId !== draft.review.chatId || review.userId !== draft.review.userId || review.messageId !== draft.review.messageId || review.nonce !== draft.review.nonce)) fail(409, 'This Telegram review is no longer valid.');
    if (deps.verify && !draft.ownerEdited && !await deps.verify(owner, draft)) fail(409, 'The live context changed. Refresh this draft before approving.');
    return update(owner, old, { ...draft, status: 'approved', review: undefined });
  }
  async function regenerate(owner: string, id: string, rev: number) {
    const old = await row(owner, id), draft = decode(old); revision(draft, rev);
    if (!['draft', 'failed', 'superseded'].includes(draft.status) || draft.delivery || draft.event.receivedAt < now() - MAX_EVENT_AGE) fail(409, 'This reply cannot be regenerated. Wait for a new incoming message.');
    await authorized(owner, draft);
    const newer = await database.prepare(`SELECT id FROM records WHERE owner=? AND kind=? AND id<>? AND json_extract(data,'$.event.provider')=? AND json_extract(data,'$.event.accountId')=? AND json_extract(data,'$.event.chatId')=? AND (json_extract(data,'$.event.receivedAt')>? OR created_at>?) LIMIT 1`).bind(owner, KIND, id, draft.event.provider, draft.event.accountId, draft.event.chatId, draft.event.receivedAt, draft.createdAt).first();
    if (newer) fail(409, 'A newer message superseded this reply. Review that message instead.');
    await update(owner, old, { ...draft, status: 'queued', text: '', needsInput: null, citations: [], evidence: [], connectionGuards: [], calendarCheck: undefined, ownerEdited: false, attempts: 0, revision: rev + 1, lease: undefined, review: undefined, notification: undefined, expiresAt: now() + 10 * 60_000 }, false, true);
    return process(owner, id);
  }
  async function claimDelivery(owner: string, provider: InboxProvider, accountId: string) {
    // The delivery boundary runs only under the registered operation of exactly this provider.
    inboxOperationFor(provider);
    const drafts = ((await database.prepare(`SELECT * FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.event.provider')=? AND json_extract(data,'$.event.accountId')=? AND json_extract(data,'$.status') IN ('approved','sending') ORDER BY created_at ASC LIMIT 20`).bind(owner, KIND, provider, accountId).all<Row>()).results ?? []).map(decode);
    for (const draft of drafts) {
      if (draft.status === 'sending' && (draft.delivery?.startedAt ?? 0) < now() - 120_000) {
        const old = await row(owner, draft.id), current = decode(old);
        if (current.status === 'sending' && current.delivery?.token === draft.delivery?.token) await update(owner, old, { ...current, status: 'unknown', detail: 'Delivery was interrupted. Check the source chat before sending anything again.' }, false); continue;
      }
      if (draft.status !== 'approved') continue;
      if (draft.expiresAt <= now()) { const old = await row(owner, draft.id), current = decode(old); if (current.status === 'approved' && current.expiresAt <= now()) await update(owner, old, { ...current, status: 'superseded', detail: 'Reply approval expired.' }, false); continue; }
      if (draft.event.provider !== provider || draft.event.accountId !== accountId) fail(409, 'This reply belongs to a different inbox provider or account.');
      if (!privateInboxTarget(provider, accountId, draft.event.chatId)) fail(409, 'The message destination is invalid.');
      const old = await row(owner, draft.id), token = crypto.randomUUID();
      const current = decode(old);
      if (current.status !== 'approved' || current.revision !== draft.revision || current.expiresAt <= now()) continue;
      try {
        if (deps.verify && !current.ownerEdited && !await deps.verify(owner, current)) { await update(owner, old, { ...current, status: 'superseded', detail: 'The live context changed. Refresh the reply and approve the new revision.' }, false); continue; }
        await update(owner, old, { ...current, status: 'sending', delivery: { token, startedAt: now() } });
        return { id: current.id, token, provider, accountId, chatId: current.event.chatId, messageId: current.event.messageId, text: current.text };
      } catch (error) { if (!(error instanceof HttpError) || error.status !== 409) throw error; }
    }
    return null;
  }
  async function acknowledge(owner: string, ack: DeliveryAck) {
    if (!['sent', 'failed', 'unknown'].includes(ack.status)) fail(400, 'Provide a delivery outcome.');
    const old = await row(owner, ack.id), draft = decode(old);
    if (!draft.delivery || ack.token !== draft.delivery.token) fail(409, 'Delivery receipt does not match this attempt.');
    if (draft.status !== 'sending' && draft.status !== 'unknown') {
      if (draft.status === ack.status && (draft.delivery.providerMessageId ?? '') === (ack.providerMessageId ?? '')) return draft;
      return fail(409, 'This delivery already has a different receipt.');
    }
    if (ack.status === 'sent' && (!ack.providerMessageId || ack.providerMessageId.length > 200)) fail(400, 'A confirmed send needs the provider message ID.');
    return update(owner, old, { ...draft, status: ack.status, delivery: { ...draft.delivery, ...(ack.providerMessageId ? { providerMessageId: text(ack.providerMessageId, 'provider message ID', 200) } : {}) }, detail: ack.status === 'sent' ? 'The provider accepted this message.' : ack.status === 'unknown' ? 'Delivery is uncertain. Check the source chat; this message will not be retried.' : 'The provider rejected this message. It will not be retried automatically.' }, false);
  }
  async function drain(owner: string) {
    await maintain(owner);
    const queued = ((await database.prepare(`SELECT * FROM records WHERE owner=? AND kind=? AND (json_extract(data,'$.status')='queued' OR (json_extract(data,'$.status')='generating' AND COALESCE(json_extract(data,'$.lease.until'),0)<=?)) ORDER BY created_at ASC LIMIT 3`).bind(owner, KIND, now()).all<Row>()).results ?? []).map(decode);
    for (const draft of queued) { try { await process(owner, draft.id); } catch { /* Durable state keeps bounded retries. */ } }
    const reviews = ((await database.prepare(`SELECT * FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.status')='draft' AND json_extract(data,'$.notification') IS NULL AND json_extract(data,'$.expiresAt')>? ORDER BY created_at ASC LIMIT 3`).bind(owner, KIND, now()).all<Row>()).results ?? []).map(decode);
    for (const draft of reviews) { try { await notify(owner, draft.id); } catch { /* Expose pending review in owner UI. */ } }
    return { pending: (await list(owner)).filter(d => ACTIVE.includes(d.status)).length };
  }
  /** Seven-day contact-content retention. IDs/fingerprints remain as replay tombstones. */
  async function scrub(owner: string, cutoff: number, from: number) {
    await database.prepare(`UPDATE records SET data=json_remove(json_set(data,'$.text','','$.event.text','','$.event.senderName','','$.event.image',NULL,'$.evidence',json('[]'),'$.citations',json('[]'),'$.connectionGuards',json('[]'),'$.sourceIds',json('[]'),'$.memoryIds',json('[]'),'$.wikiIds',json('[]'),'$.status',CASE WHEN json_extract(data,'$.status') IN ('queued','generating','draft','approved') THEN 'superseded' WHEN json_extract(data,'$.status')='sending' THEN 'unknown' ELSE json_extract(data,'$.status') END),'$.review','$.lease','$.calendarCheck','$.imageKey','$.needsInput'),updated_at=? WHERE owner=? AND kind=? AND created_at>=? AND created_at<? AND (json_extract(data,'$.event.text')<>'' OR json_extract(data,'$.text')<>'')`).bind(now(), owner, KIND, from, cutoff).run();
  }
  async function maintain(owner: string) {
    // Per-call retention semantics are unchanged: any draft that has crossed the seven-day cutoff is scrubbed on the next
    // call. The scrubbing UPDATE itself only runs when a bounded probe finds a row in (scrubbed-through, cutoff): the probe
    // is one bounded SELECT ... LIMIT 1 on the existing records_owner_kind index (no json_extract per row) and returns nothing
    // between crossings, so the bridge's 2.5 s
    // outbox polls stop rewalking every draft row of the owner. A full, unbounded pass still runs once an hour as a safety
    // net, and the watermark only advances after its UPDATE succeeded, so a failed pass is simply repeated next call.
    const cutoff = now() - RETENTION_MS, markerKey = `inbox-retention-through:${owner}`;
    const marker = await database.prepare('SELECT value,updated_at FROM keys WHERE key=?').bind(markerKey).first<{ value: string; updated_at: number }>();
    const through = marker ? Number(marker.value) || 0 : 0, full = !marker || now() - marker.updated_at >= FULL_RETENTION_PASS_MS;
    const due = full || !!await database.prepare(`SELECT 1 FROM records WHERE owner=? AND kind='inbox-draft' AND created_at>=? AND created_at<? LIMIT 1`).bind(owner, through, cutoff).first();
    if (due) {
      await scrub(owner, cutoff, full ? 0 : through);
      await database.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CASE WHEN ? THEN excluded.updated_at ELSE keys.updated_at END').bind(markerKey, String(cutoff), now(), full ? 1 : 0).run();
    }
    await cleanImages(owner);
    // Each subquery uses the BINARY key index; rowid keeps both branches in one atomic delete.
    const review = `inbox-review:${owner}:`, edit = `inbox-edit:${owner}:`;
    await database.prepare("DELETE FROM keys WHERE (rowid IN (SELECT rowid FROM keys WHERE key COLLATE BINARY>=? AND key COLLATE BINARY<? AND substr(key,1,length(?))=?) OR rowid IN (SELECT rowid FROM keys WHERE key COLLATE BINARY>=? AND key COLLATE BINARY<? AND substr(key,1,length(?))=?)) AND CASE WHEN json_valid(value) THEN CAST(json_extract(value,'$.expiresAt') AS REAL)<=? ELSE 0 END").bind(review, review.slice(0, -1) + ';', review, review, edit, edit.slice(0, -1) + ';', edit, edit, now()).run();
  }
  return { config, configure, connect, disconnect, ingest, process, get, list, edit, reject, approve, claimDelivery, acknowledge, invalidate, notify, drain, regenerate, maintain };
}

const stores = new WeakMap<D1Database, ReturnType<typeof inboxStore>>();
export function ownerInbox() {
  const database = db(), existing = stores.get(database); if (existing) return existing;
  const store = inboxStore(database, {
    generate: async (...args) => (await import('./inbox-generation')).generateInboxDraft(...args),
    notify: async (...args) => (await import('./inbox-telegram')).sendInboxReview(...args),
    verify: async (owner, draft) => !draft.calendarCheck || (await import('./inbox-generation')).verifyInboxCalendar(owner, draft.calendarCheck),
    saveImage: async (owner, key, image) => { const bucket = runtime().BUCKET; if (!bucket) fail(503, 'Image storage is unavailable.'); await bucket.put(`inbox-images/${encodeURIComponent(owner)}/${key}`, Uint8Array.from(atob(image.data), c => c.charCodeAt(0)), { httpMetadata: { contentType: image.mimeType } }); },
    loadImage: async (owner, key) => { const object = await runtime().BUCKET?.get(`inbox-images/${encodeURIComponent(owner)}/${key}`); if (!object) fail(409, 'The incoming image is no longer available.'); const bytes = new Uint8Array(await object.arrayBuffer()); let data = ''; for (let start = 0; start < bytes.length; start += 0x8000) data += String.fromCharCode(...bytes.subarray(start, start + 0x8000)); return btoa(data); },
    deleteImage: async (owner, key) => { const bucket = runtime().BUCKET; if (!bucket) fail(503, 'Image cleanup is unavailable.'); await bucket.delete(`inbox-images/${encodeURIComponent(owner)}/${key}`); },
  });
  stores.set(database, store); return store;
}
