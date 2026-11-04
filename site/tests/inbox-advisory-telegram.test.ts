import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';

const env: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronAdvisoryTestEnv = env;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-advisory-test:env', shortCircuit: true };
    if (specifier === './actions' && context.parentURL?.endsWith('/inbox-advisory.ts')) return { url: 'oron-advisory-test:actions', shortCircuit: true };
    if (specifier === './calendar-availability' && context.parentURL?.endsWith('/inbox-advisory.ts')) return { url: 'oron-advisory-test:calendar', shortCircuit: true };
    if (specifier === './openai-decisions-api' && context.parentURL?.endsWith('/inbox-advisory.ts')) return { url: 'oron-advisory-test:decisions', shortCircuit: true };
    if (specifier === './openai-agents-api' && context.parentURL?.endsWith('/inbox-advisory.ts')) return { url: 'oron-advisory-test:agents', shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-advisory-test:env') return { format: 'module', source: 'export const env=globalThis.__oronAdvisoryTestEnv;', shortCircuit: true };
    if (url === 'oron-advisory-test:actions') return { format: 'module', source: 'export const ownerActions=()=>globalThis.__oronTestOwnerActions;', shortCircuit: true };
    if (url === 'oron-advisory-test:calendar') return { format: 'module', source: 'export async function readCalendarBusy(...args){return globalThis.__oronCalendarBusy(...args)}', shortCircuit: true };
    if (url === 'oron-advisory-test:decisions') return { format: 'module', source: 'export function createOpenAIDecisionsApi(){return {createDecision:(...args)=>globalThis.__oronDecision(...args)}}', shortCircuit: true };
    if (url === 'oron-advisory-test:agents') return { format: 'module', source: 'export function createOpenAIAgentsApi(){return {createAndRunSession:(...args)=>globalThis.__oronAgent(...args)}}', shortCircuit: true };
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
env.DB = { prepare, batch: async (statements: Statement[]) => Promise.all(statements.map(statement => statement.run())) } as unknown as D1Database;
env.TELEGRAM_BOT_TOKEN = '123456:abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM';
const { admitWhatsAppAdvisory, drainWhatsAppAdvisories, handleWhatsAppAdvisoryTelegramUpdate, processWhatsAppAdvisory, requestWhatsAppAdvisoryLookup } = await import('../lib/oron/inbox-advisory.ts');
const OWNER = 'owner', CHAT = 'chat-1', USER = 'user-1', GENERATION = 'wa-gen-1';
let sent: Array<{ method: string; payload: Record<string, unknown> }> = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input, init) => {
  const method = String(input).split('/').pop()!;
  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(String(init?.body ?? '{}')); } catch { /* Telegram test payload is JSON. */ }
  sent.push({ method, payload });
  return Response.json({ ok: true, result: method === 'sendMessage' ? { message_id: 300 } : true });
}) as typeof fetch;

beforeEach(() => {
  sqlite.exec('DELETE FROM records; DELETE FROM keys;');
  sent = [];
  delete (globalThis as Record<string, unknown>).__oronTestOwnerActions;
  delete (globalThis as Record<string, unknown>).__oronDecision;
  delete (globalThis as Record<string, unknown>).__oronAgent;
  (globalThis as Record<string, unknown>).__oronCalendarBusy = async (_owner: string, _calendars: string[], start: number, end: number, _zone: string, options?: { onConnectionGuard?: (guard: { field: 'googleAccessToken'; value: string }) => void }) => { options?.onConnectionGuard?.({ field: 'googleAccessToken', value: 'calendar-token' }); return { status: 'complete', busy: [], calendars: ['primary'], start, end }; };
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run(`settings:${OWNER}`, JSON.stringify({ telegramChatId: CHAT, telegramUserId: USER }), Date.now());
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run(`inbox-config:${OWNER}`, JSON.stringify({ enabled: false, accounts: { whatsapp: { id: 'wa-account', generation: GENERATION, connectedAt: Date.now() - 1000 } } }), Date.now());
});

test('named WhatsApp invitation lookup states when no retained source exists and asks for resend', async () => {
  const result = await requestWhatsAppAdvisoryLookup(OWNER, 'Find Yan Jin’s WhatsApp invitation to go hiking on 15 November 2026 and check whether I’m free that day.');
  assert.equal(result.handled, true);
  assert.match(result.message || '', /only search WhatsApp messages that Oron has already retained/i);
  assert.match(result.message || '', /forward or resend/i);
  assert.match(result.message || '', /will not invent/i);
  assert.doesNotMatch(result.message || '', /Notion/i);
  assert.equal(sent.length, 0, 'no unrelated source lookup or external message is performed');
});

test('a retained hiking invitation checks the whole source-backed local day', async () => {
  env.OPENAI_API_KEY = 'test-key';
  env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  let checked: { start: number; end: number; timeZone: string } | null = null;
  (globalThis as Record<string, unknown>).__oronCalendarBusy = async (_owner: string, _calendars: string[], start: number, end: number, timeZone: string, options?: { onConnectionGuard?: (guard: { field: 'googleAccessToken'; value: string }) => void }) => {
    checked = { start, end, timeZone };
    options?.onConnectionGuard?.({ field: 'googleAccessToken', value: 'calendar-token' });
    return { status: 'complete', busy: [], calendars: ['primary'], start, end };
  };
  (globalThis as Record<string, unknown>).__oronDecision = async () => ({ model: 'gpt-6-luna', answers: [{ type: 'predicate', probability: 0.99 }] });
  (globalThis as Record<string, unknown>).__oronAgent = async (_body: unknown, options: { handleFunctionCall: (action: Record<string, unknown>) => Promise<unknown> }) => {
    const result = await options.handleFunctionCall({ name: 'classify_invitation_advisory', arguments: JSON.stringify({ invitation: 'confirmed', date: '2026-11-15', title: 'Hiking with Yan Jin', owner_question: 'Your calendars are clear all day. Would you like to go?' }) });
    assert.equal((result as { success: boolean }).success, true);
    return { session: { id: 'session-day-check' }, completion: { type: 'agent.session.turn.completed' } };
  };
  const accountId = '447700900001@s.whatsapp.net', chatId = '447700900002@s.whatsapp.net';
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ enabled: false, accounts: { whatsapp: { id: accountId, generation: GENERATION, connectedAt: Date.now() - 1000 } } }), `inbox-config:${OWNER}`);
  const event = { provider: 'whatsapp', accountId, chatId, senderId: chatId, messageId: 'hike-15', receivedAt: Date.now(), chatType: 'private', incoming: true, isBot: false, senderName: 'Yan Jin', text: 'Are you free to go hiking on 15 November 2026?' };
  const admitted = await admitWhatsAppAdvisory(OWNER, event, GENERATION);
  assert.ok(admitted?.shouldProcess);
  await processWhatsAppAdvisory(OWNER, admitted.id);
  assert.deepEqual(checked, { start: Date.parse('2026-11-15T00:00:00.000Z'), end: Date.parse('2026-11-16T00:00:00.000Z'), timeZone: 'Europe/London' });
  const saved = record(admitted.id);
  assert.equal(saved.eventDate, '2026-11-15');
  assert.equal(saved.calendar.availability, 'clear');
  assert.match(saved.message, /clear for the whole local day/i);
});

function offer(overrides: Record<string, unknown> = {}) {
  const id = 'wa-advisory-1', now = Date.now();
  const data = { eventHash: 'event-hash', accountGeneration: GENERATION, status: 'offered', notification: 'sent', challengeId: 'a'.repeat(32), telegramMessageId: 200, telegramChatId: CHAT, telegramUserId: USER, eventDate: '2026-11-15', timeZone: 'Europe/London', title: 'Hiking with Matt', encryptedEvent: 'opaque', expiry: now + 86_400_000, ...overrides };
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id, OWNER, 'whatsapp-advisory', JSON.stringify(data), now, now);
  return { id, ...data };
}
function callback(updateId: number, choice: 'yes' | 'no', user = USER, chat = CHAT) { return { update_id: updateId, callback_query: { id: `callback-${updateId}`, data: `wa:${'a'.repeat(32)}:${choice}`, from: { id: user }, message: { message_id: 200, chat: { id: chat, type: 'private' } } } }; }
function record(id = 'wa-advisory-1') { return JSON.parse(sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='whatsapp-advisory' AND id=?").get(OWNER, id)!.data as string); }

test('callback yes is bound to the paired owner and a duplicate update cannot prompt twice', async () => {
  offer();
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, callback(10, 'yes', 'attacker')), true);
  assert.equal(record().status, 'offered');
  const valid = callback(11, 'yes');
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, valid), true);
  assert.equal(record().status, 'await_time');
  assert.equal(record().timePromptMessageId, 300);
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, valid), true);
  assert.equal(record().status, 'await_time');
  const duplicateClaims = Number(sqlite.prepare('SELECT COUNT(*) AS n FROM keys WHERE key LIKE ?').get(`wa-advisory-update:${OWNER}:11`)!.n);
  assert.equal(duplicateClaims, 1);
});

test('concurrent yes and no updates cause at most one state transition and one owner prompt', async () => {
  offer();
  await Promise.all([handleWhatsAppAdvisoryTelegramUpdate(OWNER, callback(20, 'yes')), handleWhatsAppAdvisoryTelegramUpdate(OWNER, callback(21, 'no'))]);
  assert.ok(['await_time', 'declined'].includes(record().status));
  assert.ok(['await_time', 'declined'].includes(record().status));
  const count = Number(sqlite.prepare('SELECT COUNT(*) AS n FROM keys WHERE key LIKE ?').get(`wa-advisory-update:${OWNER}:%`)!.n);
  assert.equal(count, 2);
  assert.equal(sent.filter(item => item.method === 'sendMessage').length, 1, 'only the winning yes or no transition may notify the owner');
  assert.ok(['await_time', 'declined'].includes(record().status));
});

test('callback for invalidated advisory cannot advance consent', async () => {
  offer({ status: 'superseded', notification: 'unknown', challengeId: 'a'.repeat(32) });
  await handleWhatsAppAdvisoryTelegramUpdate(OWNER, callback(30, 'yes'));
  assert.equal(record().status, 'superseded');
});

test('plain yes with another pending action is consumed as a context clarification', async () => {
  offer();
  (globalThis as Record<string, unknown>).__oronTestOwnerActions = { list: async () => [{ status: 'draft' }] };
  const update = { update_id: 31, message: { text: 'yes', from: { id: USER }, chat: { id: CHAT, type: 'private' } } };
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update), true);
  assert.equal(record().status, 'offered');
  const outbound = sent.filter(item => item.method === 'sendMessage');
  assert.equal(outbound.length, 1);
  assert.match(String(outbound[0].payload.text), /both an invitation and another action/i);
});

test('exact-time reply from unpaired user or chat is not consumed', async () => {
  const row = offer({ status: 'await_time', notification: 'sent', challengeId: null, timePromptMessageId: 300 }) as Record<string, unknown>;
  const make = (user: string, chat: string) => ({ update_id: 40, message: { text: '10:00–12:00', from: { id: user }, chat: { id: chat, type: 'private' }, reply_to_message: { message_id: row.timePromptMessageId } } });
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, make('attacker', CHAT)), false);
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, make(USER, 'another-chat')), false);
  assert.equal(record().status, 'await_time');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM keys WHERE key LIKE ?').get(`wa-advisory-update:${OWNER}:%`)!.n, 0);
});

test('an uncertain stale Telegram notification becomes terminal and is never resent', async () => {
  const row = offer({ notification: 'sending' });
  sqlite.prepare("UPDATE records SET updated_at=? WHERE owner=? AND kind='whatsapp-advisory' AND id=?").run(Date.now() - 61_000, OWNER, row.id);
  const result = await drainWhatsAppAdvisories(OWNER);
  assert.equal(result.processed, 0);
  assert.equal(record().status, 'unknown');
  assert.equal(record().notification, 'unknown');
  assert.equal(record().challengeId, null);
  assert.equal(sent.filter(item => item.method === 'sendMessage').length, 0);
});

test('one trigger checkpoints and chains Decisions, Agents, and private notification; short deadline recovers from next stage', async () => {
  env.OPENAI_API_KEY = 'test-key';
  env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ enabled: false, accounts: { whatsapp: { id: 'wa-account', generation: GENERATION, connectedAt: Date.now() - 1000 } } }), `inbox-config:${OWNER}`);
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ telegramChatId: CHAT, telegramUserId: USER, timeZone: 'Europe/London' }), `settings:${OWNER}`);
  const { seal } = await import('../lib/oron/store.ts');
  const event = { provider: 'whatsapp', accountId: 'wa-account', chatId: 'sender-1', senderId: 'sender-1', messageId: 'message-1', receivedAt: Date.now(), chatType: 'private', incoming: true, isBot: false, senderName: 'Matt', text: 'Would you like to join the hiking group?' };
  const encryptedEvent = await seal(JSON.stringify(event), OWNER), id = 'wa-advisory-chain', now = Date.now();
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id, OWNER, 'whatsapp-advisory', JSON.stringify({ encryptedEvent, eventHash: 'chain-hash', accountGeneration: GENERATION, status: 'queued', stage: 'decision', expiry: now + 86_400_000 }), now, now);
  let decisionCalls = 0, agentCalls = 0;
  (globalThis as Record<string, unknown>).__oronDecision = async () => { decisionCalls++; return { model: 'gpt-6-luna', answers: [{ type: 'predicate', probability: 0.99 }] }; };
  (globalThis as Record<string, unknown>).__oronAgent = async (_body: unknown, options: { handleFunctionCall: (action: Record<string, unknown>) => Promise<unknown> }) => {
    agentCalls++;
    const result = await options.handleFunctionCall({ name: 'classify_invitation_advisory', arguments: JSON.stringify({ invitation: 'unclear', date: null, title: 'Hiking with Matt', owner_question: 'Please clarify the date.' }) });
    assert.equal((result as { success: boolean }).success, true);
    return { session: { id: 'session-1' }, completion: { type: 'agent.session.turn.completed' } };
  };
  const { processWhatsAppAdvisory } = await import('../lib/oron/inbox-advisory.ts');
  await processWhatsAppAdvisory(OWNER, id);
  let data = JSON.parse(sqlite.prepare('SELECT data FROM records WHERE id=?').get(id)!.data as string);
  assert.equal(decisionCalls, 1);
  assert.equal(agentCalls, 1);
  assert.equal(data.status, 'needs_clarification', JSON.stringify(data));
  assert.equal(data.notification, 'sent');
  assert.equal(sent.filter(item => item.method === 'sendMessage').length, 1);

  const resumeId = 'wa-advisory-resume', resumeEncrypted = await seal(JSON.stringify({ ...event, messageId: 'message-2' }), OWNER), resumeNow = Date.now();
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(resumeId, OWNER, 'whatsapp-advisory', JSON.stringify({ encryptedEvent: resumeEncrypted, eventHash: 'resume-hash', accountGeneration: GENERATION, status: 'queued', stage: 'decision', expiry: resumeNow + 86_400_000 }), resumeNow, resumeNow);
  await processWhatsAppAdvisory(OWNER, resumeId, { deadlineAt: Date.now() + 10 });
  data = JSON.parse(sqlite.prepare('SELECT data FROM records WHERE id=?').get(resumeId)!.data as string);
  assert.equal(data.status, 'queued');
  assert.equal(data.stage, 'calendar');
  await drainWhatsAppAdvisories(OWNER);
  data = JSON.parse(sqlite.prepare('SELECT data FROM records WHERE id=?').get(resumeId)!.data as string);
  assert.equal(data.status, 'needs_clarification');
  assert.equal(data.notification, 'sent');
});

async function installRealActionsStore(hook?: (store: Record<string, unknown>) => Promise<void>) {
  const { actionsStore } = await import('../lib/oron/actions-store.ts');
  let providerWrites = 0;
  const target = { id: 'owner@example.test', title: 'owner@example.test', url: 'https://calendar.google.com/', type: 'account' as const };
  const actions = actionsStore(env.DB as D1Database, {
    connection: async () => ({ fingerprint: 'calendar-owner-fingerprint', guards: [{ path: '$.actionConnectionRevision', value: '1' }], target }),
    execute: async (_owner, payload, externalId) => { providerWrites++; return { provider: 'calendar', externalId, url: 'https://calendar.google.com/calendar/u/0/r/eventedit/' + externalId, verified: true, detail: 'Calendar event verified.' }; },
    reconcile: async () => null,
    recheckAvailability: async () => ({ status: 'free' as const }),
    recheckDuplicate: async () => ({ status: 'clear' as const }),
  });
  const wrapped = { ...actions } as Record<string, unknown>;
  if (hook) await hook(wrapped);
  (globalThis as Record<string, unknown>).__oronTestOwnerActions = wrapped;
  return { actions: wrapped, writes: () => providerWrites };
}

async function readyForTimeReply() {
  const row = offer({ status: 'offered', notification: 'sent', challengeId: 'a'.repeat(32), sourceRecordId: 'wa-evidence-one', sourceRevision: 1, eventHash: 'event-hash', eventDate: '2026-11-15', timeZone: 'Europe/London', title: 'Hiking with Matt' });
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('wa-evidence-one', OWNER, 'source', JSON.stringify({ provider: 'whatsapp-advisory', internalOnly: true, status: 'ready', accessStatus: 'available', revision: 1, expiresAt: Date.now() + 86_400_000, accountId: 'wa-account', accountGeneration: GENERATION, chatId: 'sender-1', messageId: 'message-1', eventHash: 'event-hash' }), Date.now(), Date.now());
  sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ telegramChatId: CHAT, telegramUserId: USER, googleAccessToken: 'calendar-token', actionConnectionRevision: '1' }), `settings:${OWNER}`);
  await handleWhatsAppAdvisoryTelegramUpdate(OWNER, callback(70, 'yes'));
  assert.equal(record().status, 'await_time');
  assert.equal(record().timePromptMessageId, 300);
  return row;
}

test('yes followed by an exact time creates one SQLite ownerAction and verifies its mocked Calendar receipt', async () => {
  await readyForTimeReply();
  const { writes } = await installRealActionsStore();
  const update = { update_id: 71, message: { text: '10:00–12:00', from: { id: USER }, chat: { id: CHAT, type: 'private' }, reply_to_message: { message_id: 300 } } };
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update), true);
  assert.equal(record().status, 'booked');
  assert.equal(record().receiptVerified, true);
  assert.equal(writes(), 1);
  const actionRows = sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='action'").all(OWNER) as Array<{ data: string }>;
  assert.equal(actionRows.length, 1);
  assert.equal(JSON.parse(actionRows[0].data).status, 'succeeded');
  assert.deepEqual(JSON.parse(actionRows[0].data).sourceRevisions, [{ id: 'wa-evidence-one', revision: 1 }]);
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update), false);
  assert.equal(writes(), 1, 'duplicate time delivery must not create a second Calendar event');
});

test('WhatsApp source invalidation between action inspection and execution blocks Calendar provider call', async () => {
  await readyForTimeReply();
  const { writes } = await installRealActionsStore(async store => {
    const inspect = store.inspect as (...args: unknown[]) => Promise<unknown>;
    store.inspect = async (...args: unknown[]) => {
      const result = await inspect(...args);
      sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','revoked','$.accessStatus','revoked','$.revision',2) WHERE owner=? AND kind='source' AND id=?").run(OWNER, 'wa-evidence-one');
      return result;
    };
  });
  const update = { update_id: 72, message: { text: '10:00–12:00', from: { id: USER }, chat: { id: CHAT, type: 'private' }, reply_to_message: { message_id: 300 } } };
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update), true);
  assert.equal(writes(), 0);
  assert.equal(record().status, 'unknown');
});

test('WhatsApp account generation change after inspection blocks Calendar execution', async () => {
  await readyForTimeReply();
  const { writes } = await installRealActionsStore(async store => {
    const inspect = store.inspect as (...args: unknown[]) => Promise<unknown>;
    store.inspect = async (...args: unknown[]) => {
      const result = await inspect(...args);
      sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({ enabled: false, accounts: { whatsapp: { id: 'wa-account', generation: 'replacement-generation', connectedAt: Date.now() } } }), `inbox-config:${OWNER}`);
      return result;
    };
  });
  const update = { update_id: 73, message: { text: '10:00–12:00', from: { id: USER }, chat: { id: CHAT, type: 'private' }, reply_to_message: { message_id: 300 } } };
  assert.equal(await handleWhatsAppAdvisoryTelegramUpdate(OWNER, update), true);
  assert.equal(writes(), 0);
  assert.equal(record().status, 'unknown');
});
