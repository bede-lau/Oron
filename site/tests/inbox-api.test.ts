import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';

const runtimeEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronInboxApiTestEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-inbox-api-test:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-inbox-api-test:identity', shortCircuit: true };
    if (specifier === './inbox-generation' && context.parentURL?.endsWith('/lib/oron/inbox.ts')) return { url: 'oron-inbox-api-test:generation', shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-inbox-api-test:env') return { format: 'module', source: 'export const env=globalThis.__oronInboxApiTestEnv;', shortCircuit: true };
    if (url === 'oron-inbox-api-test:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    if (url === 'oron-inbox-api-test:generation') return { format: 'module', source: 'export async function generateInboxDraft(...args){return globalThis.__oronGenerateInboxDraft(...args)}; export async function verifyInboxCalendar(){return true;}', shortCircuit: true };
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
const { inboxServiceRequest, inboxOwnerRequest } = await import('../lib/oron/inbox-api.ts');
const { ownerInbox } = await import('../lib/oron/inbox.ts');
const { saveSettings } = await import('../lib/oron/store.ts');
const OWNER = 'api-owner', ACCOUNT = '447700900001@s.whatsapp.net', CONTACT = '447700900002@s.whatsapp.net';
let now = Date.now();
let blobs = new Map<string, Uint8Array>();
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error('Provider network access is disabled in inbox API tests.'); }) as typeof fetch;
runtimeEnv.DB = database;
const store = ownerInbox();

beforeEach(async () => {
  sqlite.exec('DELETE FROM records; DELETE FROM keys;');
  now = Date.now(); blobs = new Map(); runtimeEnv.DB = database; delete runtimeEnv.TELEGRAM_BOT_TOKEN;
  runtimeEnv.BUCKET = {
    get: async (key: string) => { const bytes = blobs.get(key); return bytes ? { body: new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer]).stream(), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer } : null; },
    put: async (key: string, bytes: Uint8Array) => { blobs.set(key, new Uint8Array(bytes)); },
    delete: async (key: string) => { blobs.delete(key); },
  };
  // A deterministic, provider-free model stub. The API imports it lazily through inboxStore.
  (globalThis as Record<string, unknown>).__oronGenerateInboxDraft = async (_owner: string, event: Record<string, unknown>) => ({ text: `Reply to ${String(event.text ?? '')}`, needsInput: null, citations: [], evidence: [], connectionGuards: [], expiresAt: now + 60_000 });
  (globalThis as Record<string, unknown>).__oronInboxGenerationStub = true;
});
after(() => { globalThis.fetch = originalFetch; sqlite.close(); });

function request(body: unknown, method = 'POST', url = 'https://oron.test/api') { return new Request(url, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) }); }
async function errorStatus(promise: Promise<unknown>, status: number) { await assert.rejects(promise, error => { assert.equal((error as { status?: number }).status, status); return true; }); }
async function connect(sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') {
  const result = await inboxServiceRequest(OWNER, request({ provider: 'whatsapp', accountId: ACCOUNT, sessionId }), 'connect') as { account: { generation: string } };
  return result.account.generation;
}
const eventBody = (generation: string, overrides: Record<string, unknown> = {}) => ({ provider: 'whatsapp', accountId: ACCOUNT, generation, chatId: CONTACT, senderId: CONTACT, messageId: 'message-1', receivedAt: now, chatType: 'private', incoming: true, isBot: false, text: 'Hi', ...overrides });

test('class-window requires a current bridge and returns recurrence times without other event content',async t=>{
 const generation=await connect();
 await errorStatus(inboxServiceRequest(OWNER,request({accountId:ACCOUNT,generation:'stale'}),'class-window'),403);
 runtimeEnv.TOKEN_ENCRYPTION_KEY=btoa('k'.repeat(32));
 const {seal}=await import('../lib/oron/store.ts');
 sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('settings:'+OWNER,JSON.stringify({googleAccessToken:await seal('calendar-test-token',OWNER),googleExpires:now+3600_000,timeZone:'Europe/London'}),now);
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;delete runtimeEnv.TOKEN_ENCRYPTION_KEY;});
 globalThis.fetch=async input=>{
  const url=new URL(String(input));assert.equal(url.hostname,'www.googleapis.com');assert.equal(url.searchParams.get('singleEvents'),'true');
  return Response.json({items:[{id:'teaching',summary:'4CCE1MAP MATHEMATICS SEM1 000001/Tut02/01',start:{dateTime:new Date(now).toISOString()},end:{dateTime:new Date(now+3600_000).toISOString()}},{id:'other',summary:'Coffee',start:{dateTime:new Date(now).toISOString()},end:{dateTime:new Date(now+3600_000).toISOString()}}]});
 };
 const result=await inboxServiceRequest(OWNER,request({accountId:ACCOUNT,generation}),'class-window') as {status:string;classes:unknown[]};
 assert.equal(result.status,'complete');assert.deepEqual(result.classes,[{id:'primary/teaching',start:now,end:now+3600_000}]);
 assert.doesNotMatch(JSON.stringify(result),/MATHEMATICS|Coffee/);
 globalThis.fetch=async()=>{await store.disconnect(OWNER,'whatsapp');return Response.json({items:[]});};
 await errorStatus(inboxServiceRequest(OWNER,request({accountId:ACCOUNT,generation}),'class-window'),403);
});

test('service connect requires a persistent UUID session and refuses Telegram injection and stale generations', async () => {
  await errorStatus(inboxServiceRequest(OWNER, request({ provider: 'whatsapp', accountId: ACCOUNT }), 'connect'), 400);
  await errorStatus(inboxServiceRequest(OWNER, request({ provider: 'whatsapp', accountId: ACCOUNT, sessionId: 'not-a-uuid' }), 'connect'), 400);
  await errorStatus(inboxServiceRequest(OWNER, request({ provider: 'telegram', accountId: ACCOUNT, sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), 'connect'), 400);
  const generation = await connect(); await store.configure(OWNER, true);
  await errorStatus(inboxServiceRequest(OWNER, request(eventBody(generation, { provider: 'telegram' })), 'events'), 400);
  await errorStatus(inboxServiceRequest(OWNER, request(eventBody('stale')), 'events'), 403);
  const staleGeneration = await connect('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb').catch(() => '');
  assert.equal(staleGeneration, '', 'a different session cannot take over an active account');
  await store.disconnect(OWNER, 'whatsapp');
  await errorStatus(inboxServiceRequest(OWNER, request({ provider: 'whatsapp', accountId: ACCOUNT, sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), 'connect'), 403);
  const replacement = await connect('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'); await store.configure(OWNER, true);
  assert.notEqual(replacement, generation);
});

test('service setup requires owner Telegram linking and accepts only a boolean enabled value', async () => {
  await errorStatus(inboxServiceRequest(OWNER, request({ enabled: true }), 'setup'), 409);
  await errorStatus(inboxServiceRequest(OWNER, request({ enabled: 'true' }), 'setup'), 400);
  assert.equal((await store.config(OWNER)).enabled, false);
});

test('service status returns bounded metadata only and verifies the paired Business owner', async () => {
  await saveSettings(OWNER, { telegramUserId: 'owner-user', telegramChatId: 'owner-chat' });
  await store.connect(OWNER, 'telegram', 'business-link-id');
  const generation = await connect(); await store.configure(OWNER, true);
  const draft = await store.ingest(OWNER, eventBody(generation, { text: 'PRIVATE DRAFT BODY MUST NOT LEAK' })); assert.ok(draft);
  await store.process(OWNER, draft!.id);
  runtimeEnv.TELEGRAM_BOT_TOKEN = 'private-test-token';
  const methods: string[] = [];
  globalThis.fetch = (async input => {
    const method = String(input).split('/').pop()!.replace(/\?.*$/, ''); methods.push(method);
    const result = method === 'getMe'
      ? { username: 'oron_bot', can_connect_to_business: true }
      : { user: { id: 'owner-user' }, user_chat_id: 'owner-chat', is_enabled: true, rights: { can_reply: true } };
    return Response.json({ ok: true, result });
  }) as typeof fetch;
  try {
    const result = await inboxServiceRequest(OWNER, request({}), 'status') as Record<string, unknown>;
    assert.equal(result.enabled, true);
    assert.equal(result.ownerTelegramLinked, true);
    assert.deepEqual(result.accounts, { telegramConnected: true, whatsappConnected: true });
    assert.deepEqual(result.telegram, {
      botUsername: 'oron_bot', canConnectToBusiness: true,
      businessConnection: { enabled: true, canReply: true },
    });
    assert.deepEqual(methods.sort(), ['getBusinessConnection', 'getMe']);
    assert.equal(JSON.stringify(result).includes('PRIVATE DRAFT BODY MUST NOT LEAK'), false);
    assert.equal(JSON.stringify(result).includes('private-test-token'), false);

    globalThis.fetch = (async input => {
      const method = String(input).split('/').pop()!.replace(/\?.*$/, '');
      const result = method === 'getMe'
        ? { username: 'oron_bot', can_connect_to_business: true }
        : { user: { id: 'someone-else' }, user_chat_id: 'another-chat', is_enabled: true, rights: { can_reply: true } };
      return Response.json({ ok: true, result });
    }) as typeof fetch;
    const mismatched = await inboxServiceRequest(OWNER, request({}), 'status') as { telegram: { businessConnection: unknown } };
    assert.deepEqual(mismatched.telegram.businessConnection, { enabled: false, canReply: false });
  } finally { globalThis.fetch = originalFetch; }
});

test('service setup enables drafts and returns status metadata without registering a webhook', async () => {
  await saveSettings(OWNER, { telegramUserId: 'owner-user', telegramChatId: 'owner-chat' });
  runtimeEnv.TELEGRAM_BOT_TOKEN = 'private-test-token';
  const methods: string[] = [];
  globalThis.fetch = (async input => {
    const method = String(input).split('/').pop()!.replace(/\?.*$/, ''); methods.push(method);
    return Response.json({ ok: true, result: { username: 'oron_bot', can_connect_to_business: false } });
  }) as typeof fetch;
  try {
    const result = await inboxServiceRequest(OWNER, request({ enabled: true }), 'setup') as Record<string, unknown>;
    assert.equal(result.enabled, true);
    assert.equal(result.ownerTelegramLinked, true);
    assert.deepEqual(methods, ['getMe']);
  } finally { globalThis.fetch = originalFetch; }
});

test('bridge operations require a current generation and matching delivery/account scope', async () => {
  const generation = await connect(); await store.configure(OWNER, true);
  const queued = await store.ingest(OWNER, eventBody(generation)); assert.ok(queued);
  const ready = await store.process(OWNER, queued!.id); await store.approve(OWNER, ready.id, ready.revision);
  await errorStatus(inboxServiceRequest(OWNER, request({ provider: 'whatsapp', accountId: ACCOUNT, generation: 'stale' }), 'outbox'), 403);
  await errorStatus(inboxServiceRequest(OWNER, request({ provider: 'whatsapp', accountId: 'different@s.whatsapp.net', generation }), 'outbox'), 403);
  const delivery = (await inboxServiceRequest(OWNER, request({ provider: 'whatsapp', accountId: ACCOUNT, generation }), 'outbox') as { delivery: { id: string; token: string } | null }).delivery;
  assert.ok(delivery);
  await errorStatus(inboxServiceRequest(OWNER, request({ provider: 'whatsapp', accountId: ACCOUNT, generation, id: 'unknown', token: delivery!.token, status: 'sent', providerMessageId: 'sent-1' }), 'ack'), 404);
  await errorStatus(inboxServiceRequest('other-owner', request({ provider: 'whatsapp', accountId: ACCOUNT, generation, id: delivery!.id, token: delivery!.token, status: 'sent', providerMessageId: 'sent-1' }), 'ack'), 403);
  const ack = await inboxServiceRequest(OWNER, request({ provider: 'whatsapp', accountId: ACCOUNT, generation, id: delivery!.id, token: delivery!.token, status: 'sent', providerMessageId: 'sent-1' }), 'ack');
  assert.deepEqual(ack, { id: delivery!.id, status: 'sent' });
  await errorStatus(inboxServiceRequest(OWNER, request({ provider: 'whatsapp', accountId: 'different@s.whatsapp.net', generation, chatId: CONTACT }), 'invalidate'), 403);
  await errorStatus(inboxServiceRequest(OWNER, request({ provider: 'whatsapp', accountId: ACCOUNT, generation: 'stale' }), 'invalidate'), 403);
});

test('realtime WhatsApp advisories persist while drafts are disabled and defer one processing attempt', async () => {
  const generation = await connect();
  runtimeEnv.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  try {
    const scheduled: Promise<unknown>[] = [];
    const body = eventBody(generation, { text: 'Matt invited me to hike next Saturday', receivedAt: Date.now() });
    const result = await inboxServiceRequest(OWNER, request(body), 'events', { waitUntil: work => scheduled.push(work) }) as { accepted: boolean; id: string | null; status: string };
    assert.equal(result.accepted, true);
    assert.ok(result.id?.startsWith('wa-advisory-'));
    assert.equal(result.status, 'queued');
    assert.equal(scheduled.length, 1, 'background processing is registered before returning');
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner=? AND kind='inbox-draft'").get(OWNER)?.count, 0, 'drafts remain disabled');
    await Promise.all(scheduled);

    const replay = await inboxServiceRequest(OWNER, request(body), 'events', { waitUntil: work => scheduled.push(work) }) as { accepted: boolean; id: string | null };
    assert.equal(replay.accepted, true);
    assert.equal(replay.id, result.id);
    assert.equal(scheduled.length, 1, 'a terminal duplicate is not scheduled again');
  } finally { delete runtimeEnv.TOKEN_ENCRYPTION_KEY; }
});

test('meeting clarification follow-up is private, exact-prompt correlated, and claimed once', async () => {
  const generation = await connect();
  runtimeEnv.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  await saveSettings(OWNER,{telegramChatId:'9001',telegramUserId:'9002'});
  const meeting = await import('../lib/oron/whatsapp-meeting-booking.ts');
  const state = { promptMessageId:321, chatId:'9001', userId:'9002', ownerRequest:'Find the meeting link Matt sent on WhatsApp and schedule it', sourceQuery:'Find the meeting link Matt sent on WhatsApp and schedule it', executionId:'telegram:1:2:whatsapp-meeting', conversationId:'conversation-1', source:{kind:'whatsapp' as const,id:'retained-1',eventHash:'hash-1',accountGeneration:generation} };
  try {
    await meeting.saveWhatsAppMeetingFollowup(OWNER,state);
    const update = { update_id:44, message:{ text:'18 November 2026, 2pm to 3pm', chat:{id:9001,type:'private'}, from:{id:9002,is_bot:false}, reply_to_message:{message_id:321} } };
    const claimed = await meeting.claimWhatsAppMeetingFollowup(OWNER,update);
    assert.equal(claimed?.executionId,state.executionId);
    const claimedWhatsAppSource = claimed?.source.kind === 'whatsapp' ? claimed.source : null;
    assert.equal(claimedWhatsAppSource?.accountGeneration,generation);
    assert.equal(await meeting.claimWhatsAppMeetingFollowup(OWNER,update),null,'a concurrent duplicate cannot claim the same prompt');
    await meeting.completeWhatsAppMeetingFollowup(OWNER,claimed!);
    assert.equal(await meeting.claimWhatsAppMeetingFollowup(OWNER,update),null,'a completed clarification cannot be replayed');

    const wrongChat = { ...update, update_id:45, message:{ ...update.message, chat:{id:9003,type:'private'}, reply_to_message:{message_id:321} } };
    assert.equal(await meeting.claimWhatsAppMeetingFollowup(OWNER,wrongChat),null,'another private chat cannot use the owner continuation');
  } finally { delete runtimeEnv.TOKEN_ENCRYPTION_KEY; }
});

test('streamed event bodies reject malformed shapes and enforce their byte limit while reading', async () => {
  const generation = await connect(); await store.configure(OWNER, true);
  for (const raw of ['null', '[]', '{broken']) {
    const req = new Request('https://oron.test/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });
    await errorStatus(inboxServiceRequest(OWNER, req, 'events'), 400);
  }
  const limit = Math.ceil(4 * 1024 * 1024 / 3) * 4 + 20_000;
  const huge = new Request('https://oron.test/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: `{"provider":"whatsapp","accountId":"${ACCOUNT}","generation":"${generation}","text":"${'x'.repeat(limit)}"}` });
  await errorStatus(inboxServiceRequest(OWNER, huge, 'events'), 413);
});

test('owner image reads are private and terminal drafts cannot reveal a retained bucket object', async () => {
  const generation = await connect(); await store.configure(OWNER, true);
  const queued = await store.ingest(OWNER, eventBody(generation, { image: { mimeType: 'image/png', data: 'iVBORw0KGgo=', name: 'photo.png' } })); assert.ok(queued);
  const path = ['inbox', queued!.id, 'image'];
  const response = await inboxOwnerRequest(OWNER, request(null, 'GET', 'https://oron.test/api'), path) as Response;
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  await store.reject(OWNER, queued!.id, queued!.revision);
  await errorStatus(inboxOwnerRequest(OWNER, request(null, 'GET', 'https://oron.test/api'), path), 404);
  await errorStatus(inboxOwnerRequest('other-owner', request(null, 'GET', 'https://oron.test/api'), path), 404);
});
