import assert from 'node:assert/strict';
import test, { after, afterEach, beforeEach } from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { BridgeRuntime } from '../scripts/personal-inbox-bridge/runtime.mjs';
import { LocalSpool } from '../scripts/personal-inbox-bridge/core.mjs';

const runtimeEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronInboxE2EEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-inbox-wa-e2e:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-inbox-wa-e2e:identity', shortCircuit: true };
    if (specifier === './inbox-generation' && context.parentURL?.endsWith('/lib/oron/inbox.ts')) return { url: 'oron-inbox-wa-e2e:generation', shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-inbox-wa-e2e:env') return { format: 'module', source: 'export const env=globalThis.__oronInboxE2EEnv;', shortCircuit: true };
    if (url === 'oron-inbox-wa-e2e:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    if (url === 'oron-inbox-wa-e2e:generation') return { format: 'module', source: 'export async function generateInboxDraft(...args){return globalThis.__oronGenerateInboxE2EDraft(...args)}; export async function verifyInboxCalendar(){return true;}', shortCircuit: true };
    return next(url, context);
  },
});

type Statement = { bind: (...values: SQLInputValue[]) => Statement; first: <T>() => Promise<T | null>; all: <T>() => Promise<{ results: T[] }>; run: () => Promise<{ success: boolean; meta: { changes: number } }> };
const sqlite = new DatabaseSync(':memory:');
sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
  bind: (...bound) => prepare(sql, bound),
  first: async <T>() => (sqlite.prepare(sql).get(...values) ?? null) as T | null,
  all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
  run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
});
const database = { prepare, batch: async (statements: Statement[]) => {
  sqlite.exec('BEGIN');
  try { const result = []; for (const statement of statements) result.push(await statement.run()); sqlite.exec('COMMIT'); return result; }
  catch (error) { sqlite.exec('ROLLBACK'); throw error; }
} } as unknown as D1Database;
const { inboxServiceRequest } = await import('../lib/oron/inbox-api.ts');
const { ownerInbox } = await import('../lib/oron/inbox.ts');
const { handleInboxTelegramUpdate } = await import('../lib/oron/inbox-telegram.ts');
const { saveSettings, seal } = await import('../lib/oron/store.ts');

const OWNER = 'cross-stack-owner', TOKEN = '55555:e2e-test-token';
const OWNER_CHAT = '777001', OWNER_USER = '777001';
const WA_ACCOUNT = '447700900001@s.whatsapp.net', CONTACT = '447700900002@s.whatsapp.net';
const BUSINESS_ID = 'telegram-business-connection';
let telegramCalls: Array<{ method: string; body: Record<string, unknown> }> = [];
let whatsappSends: Array<{ chatId: string; message: Record<string, unknown> }> = [];
let nextTelegramMessageId = 500;
let throwOnWhatsAppSend = false;
let failNextAck = false;
let blobs = new Map<string, Uint8Array>();
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== 'api.telegram.org') throw new Error(`Unexpected network request to ${url.origin}`);
  const [, bot, method] = url.pathname.split('/');
  assert.equal(bot, `bot${TOKEN}`, 'only the owner fixture token is used');
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  telegramCalls.push({ method, body });
  if (method === 'getBusinessConnection') return Response.json({ ok: true, result: { id: BUSINESS_ID, user: { id: Number(OWNER_USER) }, user_chat_id: Number(OWNER_CHAT), is_enabled: true, rights: { can_reply: true } } });
  if (method === 'sendMessage') return Response.json({ ok: true, result: { message_id: ++nextTelegramMessageId, chat: { id: body.chat_id } } });
  if (method === 'editMessageReplyMarkup' || method === 'answerCallbackQuery') return Response.json({ ok: true, result: true });
  throw new Error(`Unexpected Telegram method ${method}`);
}) as typeof fetch;
runtimeEnv.DB = database;
runtimeEnv.TOKEN_ENCRYPTION_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(21)));
runtimeEnv.TELEGRAM_BOT_TOKEN = undefined;
runtimeEnv.BUCKET = {
  get: async (key: string) => { const bytes = blobs.get(key); return bytes ? { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } : null; },
  put: async (key: string, value: Uint8Array) => { blobs.set(key, new Uint8Array(value)); },
  delete: async (key: string) => { blobs.delete(key); },
};
const inbox = ownerInbox();
const scheduled: Promise<unknown>[] = [];
let generationGate: Promise<void> | undefined;
async function settleInbox() { await Promise.all(scheduled.splice(0)); }
afterEach(settleInbox);

beforeEach(async () => {
  sqlite.exec('DELETE FROM records; DELETE FROM keys;');
  runtimeEnv.DB = database; blobs = new Map(); telegramCalls = []; whatsappSends = []; nextTelegramMessageId = 500;
  throwOnWhatsAppSend = false; failNextAck = false;
  generationGate = undefined;
  (globalThis as Record<string, unknown>).__oronGenerateInboxE2EDraft = async (_owner: string, event: { text: string }) => {
    await generationGate;
    return { text: `Approved response to: ${event.text}`, needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: Date.now() + 60_000 };
  };
  await saveSettings(OWNER, { telegramToken: await seal(TOKEN, OWNER), telegramChatId: OWNER_CHAT, telegramUserId: OWNER_USER });
  await inbox.configure(OWNER, true);
  await handleInboxTelegramUpdate(OWNER, { business_connection: { id: BUSINESS_ID, user: { id: Number(OWNER_USER) }, user_chat_id: Number(OWNER_CHAT), is_enabled: true, rights: { can_reply: true } } });
});
after(() => { globalThis.fetch = originalFetch; sqlite.close(); });

function incoming(id: string, text: string, image = false) {
  return { key: { remoteJid: CONTACT, id }, message: image ? { imageMessage: { caption: text, mimetype: 'image/jpeg', fileLength: 4 } } : { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Nia' };
}
function runtime(spool: InstanceType<typeof LocalSpool>, sessionId: string) {
  return new BridgeRuntime({
    spool, sessionId,
    request: async (endpoint: string, body: Record<string, unknown>) => {
      if (endpoint === 'ack' && failNextAck) { failNextAck = false; throw new Error('temporary service outage before receipt reached backend'); }
      return await inboxServiceRequest(OWNER, new Request(`https://oron.test/api/service/inbox/${endpoint}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), endpoint, { waitUntil: work => scheduled.push(work) }) as Record<string, unknown>;
    },
    sendMessage: async (chatId: string, message: Record<string, unknown>) => {
      whatsappSends.push({ chatId, message });
      if (throwOnWhatsAppSend) throw new Error('WhatsApp may have accepted the send before timeout');
      return { key: { id: `wa-out-${whatsappSends.length}` } };
    },
  });
}
async function makeSpool(t: { after: (fn: () => void) => void }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'oron-wa-e2e-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const spool = new LocalSpool(directory); await spool.init(); return spool;
}
async function connectBridge(spool: InstanceType<typeof LocalSpool>, sessionId: string) {
  const bridge = runtime(spool, sessionId); bridge.setIdentity(WA_ACCOUNT); await bridge.connected(); return bridge;
}
async function getDraft(messageId: string) {
  await settleInbox();
  const drafts = await inbox.list(OWNER); const draft = drafts.find(value => value.event.messageId === messageId);
  assert.ok(draft, `draft for ${messageId} should exist`); return draft;
}
function callback(draft: Awaited<ReturnType<typeof getDraft>>, action: 'a' | 'r' = 'a') {
  assert.ok(draft.review);
  return { callback_query: { id: `query-${draft.id}-${action}`, from: { id: Number(OWNER_USER), is_bot: false }, data: `oi:${draft.review!.nonce}:${action}`, message: { message_id: draft.review!.messageId, chat: { id: Number(OWNER_CHAT), type: 'private' } } } };
}

test('WhatsApp notify with image waits for exact Telegram approval, then sends and acknowledges once across duplicate events and callbacks', async t => {
  const spool = await makeSpool(t), sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const bridge = await connectBridge(spool, sessionId);
  const event = incoming('wa-in-1', 'Please review this image', true);
  (bridge as unknown as { imageFor: (message: unknown) => Promise<{ mimeType: string; data: Buffer }> }).imageFor = async () => ({ mimeType: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) });
  // Queue admission can finish while the review is still waiting on generation.
  const gate = Promise.withResolvers<void>();
  generationGate = gate.promise;
  try {
    await bridge.onUpsert('notify', [event]);
    assert.ok(scheduled.length > 0, 'background work is registered before acknowledgement');
    assert.equal(telegramCalls.filter(call => call.method === 'sendMessage').length, 0);
    assert.equal(whatsappSends.length, 0);
  } finally { gate.resolve(); }
  let draft = await getDraft('wa-in-1');
  assert.equal(draft.status, 'draft'); assert.ok(draft.event.image); assert.equal(draft.event.image.data, '');
  assert.equal(whatsappSends.length, 0, 'the contact receives nothing before the owner decision');
  assert.equal(telegramCalls.filter(call => call.method === 'sendMessage' && !call.body.business_connection_id).length, 1, 'one Telegram review is shown');
  await bridge.onUpsert('notify', [event]);
  await settleInbox();
  assert.equal(telegramCalls.filter(call => call.method === 'sendMessage' && !call.body.business_connection_id).length, 1, 'duplicate WhatsApp notification does not create a second review');
  await bridge.pump(); assert.equal(whatsappSends.length, 0);

  const approvalCallback = callback(draft);
  assert.equal(await handleInboxTelegramUpdate(OWNER, approvalCallback), true);
  draft = await getDraft('wa-in-1'); assert.equal(draft.status, 'approved');
  assert.equal(whatsappSends.length, 0, 'Telegram approval only makes the durable WhatsApp outbox claimable');
  await bridge.pump();
  assert.equal(whatsappSends.length, 1);
  assert.equal(whatsappSends[0].chatId, CONTACT);
  assert.equal(whatsappSends[0].message.text, 'Approved response to: Please review this image');
  assert.equal((await inbox.get(OWNER, draft.id)).status, 'sent');
  await bridge.pump(); await handleInboxTelegramUpdate(OWNER, approvalCallback);
  assert.equal(whatsappSends.length, 1, 'pump and stale callback retries cannot replay a confirmed send');
  assert.equal((await inbox.get(OWNER, draft.id)).delivery?.providerMessageId, 'wa-out-1');
});

test('a timed out WhatsApp send is recorded as unknown and restart receipt recovery never resends', async t => {
  const spool = await makeSpool(t), sessionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  let bridge = await connectBridge(spool, sessionId);
  await bridge.onUpsert('notify', [incoming('wa-uncertain', 'Send once only')]);
  const draft = await getDraft('wa-uncertain'); await handleInboxTelegramUpdate(OWNER, callback(draft));
  throwOnWhatsAppSend = true; failNextAck = true;
  await assert.rejects(bridge.pump(), /temporary service outage/);
  assert.equal(whatsappSends.length, 1);
  assert.equal((await inbox.get(OWNER, draft.id)).status, 'sending', 'the ack outage leaves a durable in-flight claim');
  const receipts = await spool.list('receipt-'); assert.equal(receipts.length, 1);

  bridge = runtime(spool, sessionId); bridge.setIdentity(WA_ACCOUNT); await bridge.connected();
  assert.equal((await inbox.get(OWNER, draft.id)).status, 'unknown', 'restart settles an interrupted in-flight receipt as uncertain');
  assert.equal(whatsappSends.length, 1, 'restart recovery acknowledges uncertainty without another provider send');
  throwOnWhatsAppSend = false; await bridge.pump();
  assert.equal(whatsappSends.length, 1); assert.equal((await spool.list('receipt-')).length, 0);
});

test('rejection and an incoming edit after approval invalidate the outbox before WhatsApp can send', async t => {
  const spool = await makeSpool(t), sessionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const bridge = await connectBridge(spool, sessionId);
  await bridge.onUpsert('notify', [incoming('wa-reject', 'Do not send')]);
  const rejected = await getDraft('wa-reject'); await handleInboxTelegramUpdate(OWNER, callback(rejected, 'r'));
  await bridge.pump(); assert.equal(whatsappSends.length, 0);

  await bridge.onUpsert('notify', [incoming('wa-edit', 'This changed after review')]);
  const edited = await getDraft('wa-edit'); await handleInboxTelegramUpdate(OWNER, callback(edited));
  assert.equal((await inbox.get(OWNER, edited.id)).status, 'approved');
  await bridge.onUpsert('notify', [{ key: { remoteJid: CONTACT, id: 'wa-edit' }, message: { protocolMessage: { type: 14 } }, messageTimestamp: Math.floor(Date.now() / 1000) }]);
  assert.equal((await inbox.get(OWNER, edited.id)).status, 'superseded');
  await bridge.pump(); assert.equal(whatsappSends.length, 0, 'rejected or invalidated source messages produce no WhatsApp send');
});
