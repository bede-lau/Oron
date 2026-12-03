import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';

const runtimeEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronWebhookTestEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronWebhookTestEnv; export const waitUntil=(promise)=>{ void promise; }', shortCircuit: true };
    if (specifier === './agent' && context.parentURL?.endsWith('/lib/oron/telegram.ts')) return { url: 'data:text/javascript,export const ask=(...args)=>globalThis.__oronWebhookAsk(...args)', shortCircuit: true };
    if (specifier === './browser-api' && context.parentURL?.endsWith('/lib/oron/telegram.ts')) return { url: 'data:text/javascript,' + encodeURIComponent('export const browserApi=()=>globalThis.__oronTelegramFormApi'), shortCircuit: true };
    if (specifier === './actions' && context.parentURL?.endsWith('/lib/oron/telegram.ts')) return { url: 'data:text/javascript,export const ownerActions=()=>globalThis.__oronWebhookActions', shortCircuit: true };
    if (specifier === './inbox-advisory' && context.parentURL?.endsWith('/lib/oron/telegram.ts')) return { url: 'data:text/javascript,' + encodeURIComponent('export const handleWhatsAppAdvisoryTelegramUpdate=(...args)=>globalThis.__oronTelegramAdvisoryUpdate(...args); export const requestWhatsAppAdvisoryLookup=(...args)=>globalThis.__oronTelegramAdvisoryLookup(...args); export const saveOwnerSuppliedWhatsAppMessage=(...args)=>globalThis.__oronTelegramOwnerSourceSaveMessage(...args); export const createOwnerSuppliedHikingAdvisory=(...args)=>globalThis.__oronTelegramOwnerHiking(...args);'), shortCircuit: true };
    if (specifier === './whatsapp-meeting-booking' && context.parentURL?.endsWith('/lib/oron/telegram.ts')) return { url: 'data:text/javascript,' + encodeURIComponent('export const claimWhatsAppMeetingFollowup=(...args)=>globalThis.__oronTelegramMeetingClaim(...args); export const saveWhatsAppMeetingFollowup=(...args)=>globalThis.__oronTelegramMeetingSave(...args); export const completeWhatsAppMeetingFollowup=(...args)=>globalThis.__oronTelegramMeetingComplete(...args); export const claimWhatsAppOwnerSourceFollowup=(...args)=>globalThis.__oronTelegramOwnerSourceClaim(...args); export const saveWhatsAppOwnerSourceFollowup=(...args)=>globalThis.__oronTelegramOwnerSourceSave(...args); export const completeWhatsAppOwnerSourceFollowup=(...args)=>globalThis.__oronTelegramOwnerSourceComplete(...args);'), shortCircuit: true };
    if (specifier === './whatsapp-meeting-booking-provider' && context.parentURL?.endsWith('/lib/oron/telegram.ts')) return { url: 'data:text/javascript,' + encodeURIComponent('export const runWhatsAppMeetingBookingForOwner=(...args)=>globalThis.__oronTelegramMeetingRun(...args);'), shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../${specifier.slice(2)}${specifier.endsWith('.ts') ? '' : '.ts'}`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});

type SqlValue = string | number | null | Uint8Array;
type TelegramFixtureUpdate = { update_id?: number; message?: { text?: unknown; chat?: { id?: string | number; type?: string }; from?: { id?: string | number; is_bot?: boolean }; reply_to_message?: { message_id?: number } } };
class Statement {
  database: DatabaseSync;
  sql: string;
  values: SqlValue[];
  constructor(database: DatabaseSync, sql: string, values: SqlValue[] = []) { this.database = database; this.sql = sql; this.values = values; }
  bind(...values: SqlValue[]) { return new Statement(this.database, this.sql, values); }
  async first<T>() { return (this.database.prepare(this.sql).get(...this.values) as T | undefined) || null; }
  async all<T>() { return { results: this.database.prepare(this.sql).all(...this.values) as T[] }; }
  async run() { const result = this.database.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: Number(result.changes) } }; }
}
class FixtureDb {
  sqlite = new DatabaseSync(':memory:');
  constructor() {
    this.sqlite.exec(`
      CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT NOT NULL, payload TEXT, reply TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
    `);
  }
  prepare(sql: string) { return new Statement(this.sqlite, sql); }
  async batch(statements: Statement[]) { const results = []; for (const statement of statements) results.push(await statement.run()); return results; }
  close() { this.sqlite.close(); }
}

let webhookUrl = '';
let sends = 0;
let webhookDeletes = 0;
let sendMode: 'success' | 'network' = 'success';
let revokedToken = '';
let askCalls = 0;
let askImpl: (...args: unknown[]) => Promise<{reply:unknown}> = async () => ({ reply: { summary: 'Ready.', sections: [], sources: [], followUp: null } });
let lastAskArguments: unknown[] = [];
let sentTokens: string[] = [];
let sentChats: unknown[] = [];
let sentPayloads: Array<Record<string, unknown>> = [];
let reviewMarkups: Array<Record<string, unknown>> = [];
let calendarWrites = 0;
let duringReviewTarget: (()=>Promise<void>)|undefined;
let telegramPerformanceLogs: string[] = [];
let advisoryUpdateCalls: unknown[][] = [];
let advisoryLookupCalls: unknown[][] = [];
let advisoryUpdateResult = false;
let advisoryLookupResult: { handled: boolean; message?: string; sourceReplyNeeded?: boolean } = { handled: false };
let meetingBookingResults: unknown[] = [];
let meetingBookingCalls: unknown[][] = [];
let meetingFollowups = new Map<number, Record<string, unknown>>();
let completedMeetingFollowups: unknown[][] = [];
let ownerSourceFollowups = new Map<number, Record<string, unknown>>();
let completedOwnerSourceFollowups: unknown[][] = [];
let ownerSuppliedMessageCalls: unknown[][] = [];
let ownerHikingCalls: unknown[][] = [];
let taskDecisions: Array<{ name: string; args?: Record<string, unknown>; before?:()=>Promise<void> }> = [];
let taskRequests: Array<{tools:{name:string}[];input:string}> = [];
let formCalls: unknown[][] = [];
let diningModelCalls = 0;
let diningDuringInterpretation: (()=>Promise<void>)|undefined;

Object.assign(globalThis, {
  __oronTelegramFormApi: {
    formDraft: async (...args: unknown[]) => { formCalls.push(args); return { id:'review-fixture',revision:1,status:'awaiting_owner',text:'Review the synthetic form' }; },
    formReply: async (...args: unknown[]) => { formCalls.push(args); return { id:'review-fixture',revision:2,status:'awaiting_owner',text:'The synthetic draft was updated' }; },
  },
  __oronTelegramAdvisoryUpdate: async (...args: unknown[]) => { advisoryUpdateCalls.push(args); return advisoryUpdateResult; },
  __oronTelegramAdvisoryLookup: async (...args: unknown[]) => { advisoryLookupCalls.push(args); return advisoryLookupResult; },
  __oronTelegramOwnerHiking: async (...args: unknown[]) => { ownerHikingCalls.push(args); return { message:'Synthetic owner-supplied hiking advisory created.' }; },
  __oronTelegramMeetingClaim: async (_owner: string, update: TelegramFixtureUpdate) => {
    const pending = meetingFollowups.get(Number(update.message?.reply_to_message?.message_id));
    return pending && String(update.message?.chat?.id)===pending.chatId && String(update.message?.from?.id)===pending.userId ? { ...pending, claimUpdateId:update.update_id } : null;
  },
  __oronTelegramMeetingSave: async (_owner: string, input: Record<string, unknown>) => { meetingFollowups.set(Number(input.promptMessageId), { ...input, id:`meeting-followup-${input.promptMessageId}` }); },
  __oronTelegramMeetingComplete: async (...args: unknown[]) => { completedMeetingFollowups.push(args); },
  __oronTelegramOwnerSourceClaim: async (_owner: string, update: TelegramFixtureUpdate) => {
    const promptId = Number(update.message?.reply_to_message?.message_id), pending = ownerSourceFollowups.get(promptId);
    if (!pending || String(update.message?.chat?.id)!==pending.chatId || String(update.message?.from?.id)!==pending.userId || update.message?.chat?.type!=='private' || typeof update.message?.text!=='string') return null;
    ownerSourceFollowups.delete(promptId);
    return { ...pending, id:`owner-source-${promptId}`, claimUpdateId:update.update_id, text:update.message.text };
  },
  __oronTelegramOwnerSourceSave: async (_owner: string, input: Record<string, unknown>) => { ownerSourceFollowups.set(Number(input.promptMessageId), { ...input }); },
  __oronTelegramOwnerSourceComplete: async (...args: unknown[]) => { completedOwnerSourceFollowups.push(args); },
  __oronTelegramOwnerSourceSaveMessage: async (...args: unknown[]) => { ownerSuppliedMessageCalls.push(args); return { id:'owner-supplied-1', eventHash:'owner-hash-1' }; },
  __oronTelegramMeetingRun: async (...args: unknown[]) => { meetingBookingCalls.push(args); return meetingBookingResults.shift(); },
});
const originalConsoleInfo = console.info;
console.info = ((...args: Parameters<typeof console.info>) => {
  if (args[0] === 'oron.telegram.performance' && typeof args[1] === 'string') telegramPerformanceLogs.push(args[1]);
  else originalConsoleInfo(...args);
}) as typeof console.info;
// The mocked model turn commits like the real `ask`: the message pair and its
// turn receipt are written atomically under the claimed fence.
(globalThis as Record<string, unknown>).__oronWebhookAsk = async (...args: unknown[]) => {
  askCalls++; lastAskArguments = args;
  const result = await askImpl(...args);
  const turn = (args[5] as { turn?: { id: string; conversationId: string; fence: number } } | undefined)?.turn;
  if (!turn) return result;
  const { conversationStore } = await import('../lib/oron/conversations.ts');
  const saved = await conversationStore(runtimeEnv.DB as D1Database).append(String(args[0]), String(args[4]), String(args[1]), result.reply, {}, [], undefined, turn);
  if (!saved) throw new Error('fixture commit was fenced');
  return { ...result, ...saved };
};
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
  if (url.hostname === 'api.openai.com') {
    if ((body.text as {format?:{name?:string}})?.format?.name === 'dining_request') {
      diningModelCalls++;
      await diningDuringInterpretation?.();
      const message=JSON.parse(String(body.input)).message;
      return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({intent:'availability_only',venue:'Noodle House',area:'',partySize:message==='2'?2:null,date:null,time:null,notes:''})}]}]});
    }
    assert.equal(body.tool_choice,'required');
    taskRequests.push(body as (typeof taskRequests)[number]);
    const decision=taskDecisions.shift();
    assert.ok(decision,'the router request must have a fixture decision');
    await decision.before?.();
    return Response.json({output:[{type:'function_call',name:decision.name,arguments:JSON.stringify(decision.args??{})}]});
  }
  if (url.hostname !== 'api.telegram.org') throw new Error(`Unexpected fetch to ${url.origin}`);
  const method = url.pathname.split('/').at(-1);
  if (revokedToken&&url.pathname.includes(`/bot${revokedToken}/`)&&method === 'getWebhookInfo') return Response.json({ ok: false, error_code: 401 }, { status: 401 });
  if (method === 'setWebhook') { webhookUrl = String(body.url); return Response.json({ ok: true, result: true }); }
  if (method === 'getWebhookInfo') return Response.json({ ok: true, result: { url: webhookUrl, pending_update_count: 0 } });
  if (method === 'deleteWebhook') { webhookDeletes++; webhookUrl = ''; return Response.json({ ok: true, result: true }); }
  if (method === 'sendMessage') { sends++; sentTokens.push(url.pathname.split('/')[1].replace(/^bot/, '')); sentChats.push(body.chat_id); sentPayloads.push(body); if(sendMode==='network')throw new Error('fixture network reset'); return Response.json({ ok: true, result: { message_id: sends } }); }
  if (method === 'getMe') return Response.json({ ok: true, result: { username: 'oron_test_bot' } });
  if (method === 'editMessageReplyMarkup') { reviewMarkups.push(body); return Response.json({ ok: true, result: true }); }
  if (method === 'answerCallbackQuery') return Response.json({ ok: true, result: true });
  throw new Error(`Unexpected Telegram method ${method}`);
}) as typeof fetch;

const { keyGet, keySet, saveSettings, seal, settings } = await import('../lib/oron/store.ts');
const { disconnectBot, registerWebhook, renderTelegramCalendarReview, saveBot, webhookRequest, webhookStatus } = await import('../lib/oron/telegram.ts');
const owner = 'webhook-owner';
const token = '12345:abcdefghijklmnopqrstuvwx';
const secret = 'relay-shared-test-secret';
const relay = 'https://oron-relay.chatgpt.site/api/telegram/webhook';

test('calendar Telegram review uses a concise local-time summary without internal account details', () => {
  const review = renderTelegramCalendarReview({ kind: 'calendar', calendarId: 'primary', title: 'Oron Router Smoke Test — cancel me', start: '2026-10-23T22:00:00.000Z', end: '2026-10-23T23:00:00.000Z', timeZone: 'Europe/London', location: '', description: '' });
  assert.equal(review, 'Here’s the calendar draft:\n\n“Oron Router Smoke Test — cancel me”\nFri 23 Oct 2026, 11 pm – Sat 24 Oct 2026, midnight BST');
  assert.doesNotMatch(review, /Calendar ID|Verified account|Europe\/London|2026-10-23T/);
});

test('calendar Telegram review formats same-day and all-day dates for people', () => {
  const sameDay = renderTelegramCalendarReview({ kind: 'calendar', calendarId: 'primary', title: 'Dinner', start: '2026-10-20T18:00:00.000Z', end: '2026-10-20T19:30:00.000Z', timeZone: 'Europe/London', location: 'Soho', description: '' });
  assert.equal(sameDay, 'Here’s the calendar draft:\n\n“Dinner”\nTue 20 Oct 2026, 7 pm–8:30 pm BST\nAt Soho');
  const allDay = renderTelegramCalendarReview({ kind: 'calendar', calendarId: 'primary', title: 'Day off', start: '2026-10-23', end: '2026-10-24', timeZone: 'Europe/London', location: '', description: '', allDay: true });
  assert.equal(allDay, 'Here’s the calendar draft:\n\n“Day off”\nFri 23 Oct 2026 (all day) BST');
});

async function fixture() {
  const database = new FixtureDb();
  runtimeEnv.DB = database as unknown as D1Database;
  runtimeEnv.TELEGRAM_BOT_TOKEN = token;
  runtimeEnv.TELEGRAM_WEBHOOK_SECRET = secret;
  runtimeEnv.TELEGRAM_WEBHOOK_URL = relay;
  runtimeEnv.TOKEN_ENCRYPTION_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
  runtimeEnv.MODEL_FIRST_ROUTER = 'false';
  delete runtimeEnv.OPENAI_API_KEY;
  taskRequests=[];
  taskDecisions=[];
  formCalls=[];
  diningModelCalls=0;
  diningDuringInterpretation=undefined;
  webhookUrl = '';
  sends = 0;
  webhookDeletes = 0;
  sendMode = 'success';
  revokedToken = '';
  askCalls = 0;
  lastAskArguments = [];
  sentTokens = [];
  sentChats = [];
  sentPayloads = [];
  reviewMarkups = [];
  calendarWrites = 0;
  duringReviewTarget = undefined;
  telegramPerformanceLogs = [];
  advisoryUpdateCalls = [];
  advisoryLookupCalls = [];
  meetingBookingResults = [];
  meetingBookingCalls = [];
  meetingFollowups = new Map();
  completedMeetingFollowups = [];
  ownerSourceFollowups = new Map();
  completedOwnerSourceFollowups = [];
  ownerSuppliedMessageCalls = [];
  ownerHikingCalls = [];
  advisoryUpdateResult = false;
  advisoryLookupResult = { handled: false };
  askImpl = async () => ({ reply: { summary: 'Ready.', sections: [], sources: [], followUp: null } });
  await keySet('owner', owner);
  await saveSettings(owner, { telegramChatId: 'chat-1', telegramUserId: 'user-1' });
  const { actionsStore } = await import('../lib/oron/actions-store.ts');
  const target = { id:'owner@example.test', title:'owner@example.test', url:'https://calendar.google.com/', type:'account' as const };
  (globalThis as Record<string,unknown>).__oronWebhookActions=actionsStore(database as unknown as D1Database,{
    connection:async()=>{await duringReviewTarget?.();return {fingerprint:'fixture-google',target,guards:[]};},
    execute:async(_owner,_payload,externalId)=>{calendarWrites++;return {provider:'calendar',externalId,url:'https://calendar.google.com/',verified:true,detail:'Booked'};},
    reconcile:async()=>null,
  });
  return database;
}

function enableTaskModel() {
  runtimeEnv.MODEL_FIRST_ROUTER='true';
  runtimeEnv.OPENAI_API_KEY='synthetic-router-key';
}

function seedTaskPrompt(database: FixtureDb, kind: 'whatsapp-meeting-followup'|'whatsapp-owner-source-followup', promptMessageId: number, chatId: string, userId: string) {
  const now=Date.now();
  database.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('prompt-'+kind+'-'+promptMessageId,owner,kind,
    JSON.stringify({chatId,userId,promptMessageId,status:'pending',expiresAt:now+60_000,encryptedContext:'fixture-only-ciphertext'}),now,now);
}

async function meetingReview(database:FixtureDb,title:string,ownerSupplied=false){
 const { actionHash, normalizeAction } = await import('../lib/oron/actions-store.ts');
 const id='fixture-wa-action-'+title;
 const payload=normalizeAction({kind:'calendar',calendarId:'primary',title,start:'2026-11-18T14:00:00Z',end:'2026-11-18T15:00:00Z',timeZone:'Europe/London',location:'https://zoom.us/j/123456789',description:''});
 const context=ownerSupplied?{whatsAppMeeting:{sourceId:'supplied-source',kind:'owner_supplied',revision:1,eventHash:'fixture-hash',payloadHash:await actionHash(payload)}}:{};
 database.sqlite.prepare("INSERT INTO records VALUES (?,?,'action',?,?,?)").run(id,owner,JSON.stringify({status:'draft',revision:1,payload,...context}),Date.now(),Date.now());
 return {status:'draft_ready',actionId:id};
}

function request(update: unknown, suppliedSecret = secret) {
  return new Request('https://private.example/api/telegram/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': suppliedSecret }, body: JSON.stringify(update),
  });
}

test('registerWebhook verifies the public relay before marking webhook mode ready', async () => {
  const database = await fixture();
  try {
    assert.deepEqual(await registerWebhook(owner), { configured: true, active: true, registered: true, pendingUpdates: 0 });
    assert.deepEqual(await webhookStatus(owner), { configured: true, active: true, registered: true, pendingUpdates: 0 });
  } finally { database.close(); }
});

test('replacing a bot token removes its previous webhook before polling can resume', async () => {
  const database = await fixture();
  try {
    await registerWebhook(owner);
    await saveBot(owner, '54321:zyxwvutsrqponmlkjihgfedc');
    assert.equal(webhookDeletes, 1);
    assert.equal(webhookUrl, '');
    const saved = await settings(owner);
    assert.equal(saved.telegramTransport, undefined);
    assert.equal(saved.telegramChatId, null);
  } finally { database.close(); }
});

test('a revoked previous token does not prevent saving its valid replacement', async () => {
  const database = await fixture();
  try {
    await registerWebhook(owner);
    revokedToken = token;
    await saveBot(owner, '54321:zyxwvutsrqponmlkjihgfedc');
    assert.ok((await settings(owner)).telegramToken);
    assert.equal(webhookDeletes, 0);
  } finally { database.close(); }
});

test('disconnecting Telegram removes its remote callback before local credentials are forgotten', async () => {
  const database = await fixture();
  try {
    await registerWebhook(owner);
    await disconnectBot(owner);
    assert.equal(webhookDeletes, 1);
    const saved = await settings(owner);
    assert.equal(saved.telegramToken, undefined);
    assert.equal(saved.telegramTransport, undefined);
  } finally { database.close(); }
});

test('webhook processes an owner update once and refuses forged or invalid requests', async () => {
  const database = await fixture();
  const waits: Promise<unknown>[] = [];
  const context = { waitUntil(promise: Promise<unknown>) { waits.push(promise); } };
  const ownerUpdate = { update_id: 41, message: { text: '/help', chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
  try {
    assert.equal((await webhookRequest(request(ownerUpdate, 'wrong-secret'), context)).status, 401);
    assert.equal((await webhookRequest(request({ update_id: 'bad' }), context)).status, 400);
    assert.equal((await webhookRequest(request(ownerUpdate), context)).status, 200);
    await Promise.all(waits);
    assert.equal(sends, 1);
    assert.equal((await webhookRequest(request(ownerUpdate), context)).status, 200);
    assert.equal(sends, 1, 'duplicate Telegram delivery is not replayed');
  } finally { database.close(); }
});

test('apostrophized hiking lookup routes to retained WhatsApp and never falls through to Notion search', async () => {
  const database = await fixture();
  const context = { waitUntil() {} };
  const text = 'Find Yan Jin’s WhatsApp invitation to go hiking on 15 November 2026 and check whether I’m free that day.';
  const update = { update_id: 61002, message: { text, chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
  advisoryLookupResult = { handled: true, message: 'I can only search retained WhatsApp messages. Please forward or resend the invitation.' };
  try {
    assert.equal((await webhookRequest(request(update), context)).status, 200);
    assert.equal(advisoryLookupCalls.length, 1);
    assert.equal(advisoryLookupCalls[0][0], owner);
    assert.equal(advisoryLookupCalls[0][1], text);
    assert.equal(advisoryLookupCalls[0][2], update.update_id);
    assert.equal(askCalls, 0, 'the generic model/Notion path must not run');
    assert.match(String(sentPayloads.at(-1)?.text), /retained WhatsApp messages/i);
    assert.match(String(sentPayloads.at(-1)?.text), /forward or resend/i);
  } finally { database.close(); }
});

test('catch-all API route dispatches Telegram webhook requests to the authenticated handler', async () => {
  const database = await fixture();
  try {
    const { POST } = await import('../app/api/[...path]/route.ts');
    const unlinked = { update_id: 61001, message: { message_id: 1, from: { id: 900, is_bot: false }, chat: { id: 900, type: 'private' }, text: 'hello' } };
    const response = await POST(request(unlinked));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(askCalls, 0, 'an unlinked sender must not reach the model');
    const unauthorized = await POST(request(unlinked, 'wrong-secret'));
    assert.equal(unauthorized.status, 401, 'the route preserves Telegram webhook authentication');
  } finally { database.close(); }
});

test('webhook asks Telegram to retry a tracked update that is still being processed', async () => {
  const database = await fixture();
  const context = { waitUntil() {} };
  const update = { update_id: 42, message: { text: 'hello', chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
  try {
    await (runtimeEnv.DB as unknown as FixtureDb).prepare('INSERT INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)').bind(42, 'processing', JSON.stringify(update), Date.now()).run();
    assert.equal((await webhookRequest(request(update), context)).status, 503);
    assert.equal(sends, 0);
  } finally { database.close(); }
});

test('webhook waits for generation, then delivers one owner reply exactly once', { timeout: 10_000 }, async (t) => {
  // Date is frozen (real timers stay live) so the message age at delivery is an exact, load-independent number.
  const frozenNow = Math.floor(Date.now() / 1000) * 1000 + 250;
  t.mock.timers.enable({ apis: ['Date'], now: frozenNow });
  const database = await fixture();
  const waits: Promise<unknown>[] = [];
  const context = { waitUntil(promise: Promise<unknown>) { waits.push(promise); } };
  let release!: (value: {reply:unknown}) => void;
  const started = new Promise<void>((resolve) => { askImpl = () => { resolve(); return new Promise((done) => { release = done; }); }; });
  const update = { update_id: 61, message: { text: 'What is next?', date: Math.floor(frozenNow / 1000) - 3, chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
  try {
    const response = webhookRequest(request(update), context);
    await started;
    assert.equal(sends, 0, 'the webhook does not acknowledge while generation is unresolved');
    release({ reply: { summary: 'Your next item is ready.', sections: [], sources: [], followUp: null } });
    assert.equal((await response).status, 200);
    await Promise.all(waits);
    assert.equal(askCalls, 1);
    assert.equal(sends, 1);
    assert.equal(telegramPerformanceLogs.length, 1, 'one numeric trace follows successful delivery');
    const trace = JSON.parse(telegramPerformanceLogs[0]) as Record<string, unknown>;
    assert.deepEqual(Object.keys(trace).sort(), ['askMs', 'claimMs', 'messageAgeAtDeliveryMs', 'receiveMs', 'sendMs', 'totalMs'].sort());
    assert.ok(Object.values(trace).every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0));
    assert.equal(trace.messageAgeAtDeliveryMs, 3000, 'delivery time minus the message timestamp (3,250 ms), reported to the nearest second');
    assert.doesNotMatch(telegramPerformanceLogs[0], /What is next|chat-1|user-1|Ready\./);
    assert.equal((await webhookRequest(request(update), context)).status, 200);
    assert.equal(askCalls, 1);
    assert.equal(sends, 1);
    assert.equal(telegramPerformanceLogs.length, 1, 'duplicate updates do not emit a second delivered trace');
  } finally { database.close(); }
});

test('a request for an exact source sends a clickable citation; normal replies stay citation-free', async () => {
  const database = await fixture();
  const source = { title: 'Medium Daily Digest email', url: 'https://mail.google.com/mail/u/0/#all/example-message' };
  askImpl = async (...args) => ({ reply: {
    summary: String(args[1]).includes('Include the exact source') ? 'Hamza wrote it; it appeared in Towards AI.' : 'Yep, that detail is in the digest.',
    sections: [], sources: [source], followUp: null,
  } });
  const context = { waitUntil() {} };
  try {
    const requested = { update_id: 613, message: { text: 'Who wrote the article? Include the exact source.', chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
    assert.equal((await webhookRequest(request(requested), context)).status, 200);
    assert.match(String(sentPayloads[0].text), /Hamza wrote it/);
    assert.match(String(sentPayloads[0].text), /Medium Daily Digest email/);
    const linked = (sentPayloads[0].entities as Array<{type:string;offset:number;length:number;url?:string}>).find(entity => entity.type === 'text_link');
    assert.ok(linked, 'requested exact source is sent as a clickable Telegram link');
    assert.equal(linked.url, source.url);
    assert.equal(String(sentPayloads[0].text).slice(linked.offset, linked.offset + linked.length), source.title);

    const ordinary = { update_id: 614, message: { text: 'What was that article about?', chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
    assert.equal((await webhookRequest(request(ordinary), context)).status, 200);
    assert.match(String(sentPayloads[1].text), /Yep, that detail/);
    assert.doesNotMatch(String(sentPayloads[1].text), /Sources|Medium Daily Digest email/);
    assert.deepEqual(sentPayloads[1].entities, []);
  } finally { database.close(); }
});

for(const rePaired of [false,true])test(
  rePaired?'webhook retires a reply if the account is paired to a different chat during the turn'
    :'webhook forwards waitUntil and uses the current token for the original chat',
  async () => {
  const database = await fixture();
  const waits: Promise<unknown>[] = [];
  const context = { waitUntil(promise: Promise<unknown>) { waits.push(promise); } };
  let finishOutcome!: () => void;
  const backgroundOutcome = new Promise<void>((resolve) => { finishOutcome = resolve; });
  const update = { update_id: 612, message: { text: 'Current connection', chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
  try {
    askImpl = async (...args) => {
      const options = args[5] as {waitUntil?: (promise: Promise<unknown>) => void};
      assert.equal(typeof options?.waitUntil, 'function', 'the webhook execution context reaches ask options');
      options.waitUntil!(backgroundOutcome);
      await saveSettings(owner, { telegramChatId: rePaired?'chat-relinked':'chat-1', telegramUserId: 'user-1', telegramToken: await seal('54321:zyxwvutsrqponmlkjihgfedc', owner) });
      return { reply: { summary: 'Current destination.', sections: [], sources: [], followUp: null } };
    };
    assert.equal((await webhookRequest(request(update), context)).status, 200);
    assert.equal(typeof (lastAskArguments[5] as {waitUntil?: unknown})?.waitUntil, 'function');
    assert.equal(sends, rePaired?0:1);
    assert.deepEqual(sentTokens, rePaired?[]:['54321:zyxwvutsrqponmlkjihgfedc']);
    assert.deepEqual(sentChats, rePaired?[]:['chat-1']);
    if(rePaired){
      assert.equal(database.sqlite.prepare('SELECT status FROM telegram_updates WHERE id=?').get(update.update_id)?.status,'done');
      assert.equal((await webhookRequest(request(update),context)).status,200);
      assert.equal(sends,0);
    }
    assert.ok(waits.includes(backgroundOutcome), 'registered outcome work is managed by the webhook context');
    finishOutcome();
    await Promise.all(waits);
  } finally { database.close(); }
});

test('webhook telemetry omits message age for a future Telegram timestamp', async () => {
  const database = await fixture();
  const update = { update_id: 611, message: { text: 'Future timestamp fixture', date: Math.ceil(Date.now() / 1000) + 30, chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
  try {
    assert.equal((await webhookRequest(request(update), { waitUntil() {} })).status, 200);
    assert.equal(telegramPerformanceLogs.length, 1);
    const trace = JSON.parse(telegramPerformanceLogs[0]) as Record<string, unknown>;
    assert.equal('messageAgeAtDeliveryMs' in trace, false, 'future timestamps are omitted instead of producing negative age');
    assert.ok(Object.values(trace).every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0));
  } finally { database.close(); }
});

test('a pre-send generation failure returns retryable status and a later Telegram retry succeeds', async () => {
  const database = await fixture();
  const context = { waitUntil() {} };
  const update = { update_id: 62, message: { text: 'retry generation', chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
  try {
    askImpl = async () => { throw new Error('fixture generation failure'); };
    assert.equal((await webhookRequest(request(update), context)).status, 503);
    assert.equal(sends, 0);
    assert.equal(telegramPerformanceLogs.length, 0, 'generation failure is never reported as delivered');
    askImpl = async () => ({ reply: { summary: 'Recovered.', sections: [], sources: [], followUp: null } });
    assert.equal((await webhookRequest(request(update), context)).status, 200);
    assert.equal(askCalls, 2);
    assert.equal(sends, 1);
    assert.equal(telegramPerformanceLogs.length, 1);
  } finally { database.close(); }
});

test('webhook ignores non-owner messages without calling the model or Telegram', async () => {
  const database = await fixture();
  const context = { waitUntil() {} };
  const outsider = { update_id: 63, message: { text: 'private data?', chat: { id: 'other-chat', type: 'private' }, from: { id: 'other-user', is_bot: false } } };
  try {
    assert.equal((await webhookRequest(request(outsider), context)).status, 200);
    assert.equal(askCalls, 0);
    assert.equal(sends, 0);
  } finally { database.close(); }
});

test('natural-language invitation booking goes through the owner’s durable chat turn', async () => {
  const database = await fixture();
  const context = { waitUntil() {} };
  askImpl = async () => ({reply:{summary:'Your draft is ready',sections:[],sources:[],followUp:null}});
  const update = { update_id: 65, message: { text: 'Please add the Sheffield Half Marathon event from my accepted email to my calendar', chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
  try {
    assert.equal((await webhookRequest(request(update), context)).status, 200);
    assert.equal(askCalls, 1);
    assert.equal(lastAskArguments[0], owner);
    assert.equal(lastAskArguments[1], update.message.text);
    const options = lastAskArguments[5] as {ownerTelegramText:boolean;turn?:{id:string}};
    assert.equal(options.ownerTelegramText, true);
    assert.ok(options.turn?.id);
    assert.equal(sends, 1);
    assert.match(String(sentPayloads[0].text), /Your draft is ready/);
  } finally { database.close(); }
});

test('routine Telegram chat stays on the general path and a non-owner cannot trigger invitation booking', async () => {
  const database = await fixture();
  const context = { waitUntil() {} };
  const routine = { update_id: 66, message: { text: 'Can you message me the weather later?', chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
  const outsider = { update_id: 67, message: { text: 'Please add the Sheffield Half Marathon event from my accepted email to my calendar', chat: { id: 'other-chat', type: 'private' }, from: { id: 'other-user', is_bot: false } } };
  try {
    assert.equal((await webhookRequest(request(routine), context)).status, 200);
    assert.equal(askCalls, 1);
    assert.equal((await webhookRequest(request(outsider), context)).status, 200);
    assert.equal(askCalls, 1, 'non-owner text never reaches the provider-bound workflow');
  } finally { database.close(); }
});

test('WhatsApp meeting missing-time prompt is bound to its exact Telegram reply and resumed idempotently', async () => {
  const database = await fixture();
  enableTaskModel();
  taskDecisions.push({name:'prepare_whatsapp_meeting'},{name:'continue_whatsapp_meeting'});
  await saveSettings(owner,{...await settings(owner),telegramChatId:'123',telegramUserId:'456'});
  const context = { waitUntil() {} };
  const source = { id:'retained-1',eventHash:'hash-1',accountGeneration:'generation-1' };
  const original = 'Find the meeting link Matt sent on WhatsApp and schedule the meeting';
  meetingBookingResults = [
    { status:'needs_clarification',followUp:'event_details',source,message:'The message is missing an exact time. Reply to this message with the date and time range.' },
    await meetingReview(database,'Matt planning call'),
  ];
  const first = { update_id:68,message:{text:original,chat:{id:123,type:'private'},from:{id:456,is_bot:false} } };
  try {
    assert.equal((await webhookRequest(request(first),context)).status,200);
    assert.equal(meetingBookingCalls.length,1);
    const saved = [...meetingFollowups.values()][0];
    seedTaskPrompt(database,'whatsapp-meeting-followup',Number(saved.promptMessageId),'123','456');
    assert.equal(saved.ownerRequest,original);
    assert.equal(saved.source && (saved.source as Record<string,unknown>).eventHash,'hash-1');
    const reply = { update_id:69,message:{text:'18 November 2026, 2pm to 3pm',chat:{id:123,type:'private'},from:{id:456,is_bot:false},reply_to_message:{message_id:Number(saved.promptMessageId)} } };
    assert.equal((await webhookRequest(request(reply),context)).status,200);
    assert.equal(meetingBookingCalls.length,2);
    const [followupRequest] = meetingBookingCalls[1] as [Record<string,unknown>];
    assert.equal(followupRequest.sourceQuery,original);
    assert.equal(followupRequest.executionId,`telegram:${token.split(':')[0]}:${first.update_id}:whatsapp-meeting`);
    assert.match(String(followupRequest.ownerRequest),/18 November 2026, 2pm to 3pm/);
    assert.equal((followupRequest.expectedSource as Record<string,unknown>).eventHash,'hash-1');
    assert.equal(askCalls,0);
    assert.equal(sends,2);
    assert.equal(completedMeetingFollowups.length,1);
    assert.equal(calendarWrites,0,'the exact reply prepares the draft and never books');
    const card=reviewMarkups.at(-1)!;
    const button=(card.reply_markup as {inline_keyboard:{text:string;callback_data:string}[][]}).inline_keyboard[0][0];
    assert.equal(button.text,'Approve & run');
    const callback=(id:number,user:number)=>({update_id:id,callback_query:{id:String(id),from:{id:user},message:{message_id:card.message_id,chat:{id:123,type:'private'}},data:button.callback_data}});
    await webhookRequest(request(callback(6901,789)),context);
    assert.equal(calendarWrites,0);
    await webhookRequest(request(callback(6902,456)),context);
    await webhookRequest(request(callback(6903,456)),context);
    assert.equal(calendarWrites,1);
    assert.equal(taskRequests.length,2,'exact approval button and replay never re-run the model');
    assert.equal(String(sentPayloads.at(-1)?.text),'Booked');
  } finally { database.close(); }
});

test('missing WhatsApp source accepts only the owner’s direct reply as explicitly unverified source text', async () => {
  const database = await fixture();
  enableTaskModel();
  taskDecisions.push({name:'prepare_whatsapp_meeting'},{name:'supply_whatsapp_source'});
  const context = { waitUntil() {} };
  const original = 'Find Matt’s meeting link from WhatsApp and schedule the meeting';
  meetingBookingResults = [
    { status:'needs_clarification',followUp:'owner_message',message:'I could not verify a matching WhatsApp message. Reply directly here with the exact message text; I will label it as owner-supplied and unverified.' },
    await meetingReview(database,'Oron TEST Matt meeting',true),
  ];
  const first = { update_id:70,message:{text:original,chat:{id:'chat-1',type:'private'},from:{id:'user-1',is_bot:false} } };
  try {
    assert.equal((await webhookRequest(request(first),context)).status,200);
    assert.equal(meetingBookingCalls.length,1);
    const promptId = sends;
    seedTaskPrompt(database,'whatsapp-owner-source-followup',promptId,'chat-1','user-1');
    assert.equal(Number([...ownerSourceFollowups.values()][0].promptMessageId),promptId);
    assert.match(String(sentPayloads[0].text),/owner-supplied and unverified/i);

    const outsider = { update_id:71,message:{text:'Matt: Oron TEST planning meeting. Mon 9 Nov 2026, 12:30–12:45. Join https://meet.google.com/test-synthetic',chat:{id:'other-chat',type:'private'},from:{id:'other-user',is_bot:false},reply_to_message:{message_id:promptId} } };
    assert.equal((await webhookRequest(request(outsider),context)).status,200);
    assert.equal(meetingBookingCalls.length,1,'an outsider cannot submit a source for the owner');

    const reply = { update_id:72,message:{text:'Matt: Oron TEST planning meeting. Mon 9 Nov 2026, 12:30–12:45. Join https://meet.google.com/test-synthetic',chat:{id:'chat-1',type:'private'},from:{id:'user-1',is_bot:false},reply_to_message:{message_id:promptId} } };
    assert.equal((await webhookRequest(request(reply),context)).status,200);
    assert.equal(ownerSuppliedMessageCalls.length,1);
    assert.equal(taskRequests.length,2,'unlinked text did not reach the model');
    assert.equal(meetingBookingCalls.length,2);
    const [bookingRequest] = meetingBookingCalls[1] as [Record<string,unknown>];
    assert.equal(bookingRequest.sourceQuery,reply.message.text);
    assert.deepEqual(bookingRequest.expectedSource,{id:'owner-supplied-1',eventHash:'owner-hash-1',kind:'owner_supplied'});
    assert.equal(bookingRequest.executionId,`telegram:${token.split(':')[0]}:${first.update_id}:whatsapp-meeting`);
    assert.match(String(sentPayloads.at(-1)?.text),/text you provided, unverified against WhatsApp/i);
    assert.equal(reviewMarkups.length,1);
    assert.equal(calendarWrites,0);
    assert.equal(completedOwnerSourceFollowups.length,1);
  } finally { database.close(); }
});

test('hiking lookup binds its private source prompt and dispatches only the owner’s exact reply to the hiking advisory path', async () => {
  const database = await fixture();
  const context = { waitUntil() {} };
  advisoryLookupResult = { handled:true,sourceReplyNeeded:true,message:'Reply directly to this prompt with the exact hiking text; it will be owner-supplied and unverified.' };
  const original = 'Find Yan Jin’s WhatsApp hiking invitation on 9 November 2026';
  const first = { update_id:73,message:{text:original,chat:{id:'chat-1',type:'private'},from:{id:'user-1',is_bot:false} } };
  try {
    assert.equal((await webhookRequest(request(first),context)).status,200);
    const promptId=sends;
    const saved=[...ownerSourceFollowups.values()][0];
    assert.equal(saved.purpose,'hiking');
    assert.equal(saved.ownerRequest,original);
    assert.match(String(sentPayloads[0].text),/owner-supplied and unverified/i);
    const outsider={update_id:74,message:{text:'Yan Jin family hike Monday 9 November 2026',chat:{id:'other-chat',type:'private'},from:{id:'other-user',is_bot:false},reply_to_message:{message_id:promptId}}};
    assert.equal((await webhookRequest(request(outsider),context)).status,200);
    assert.equal(ownerHikingCalls.length,0);
    const reply={update_id:75,message:{text:'Yan Jin’s family is going for a hike on Monday 9 November 2026. Would you like to come?',chat:{id:'chat-1',type:'private'},from:{id:'user-1',is_bot:false},reply_to_message:{message_id:promptId}}};
    assert.equal((await webhookRequest(request(reply),context)).status,200);
    assert.equal(ownerHikingCalls.length,1);
    assert.deepEqual(ownerHikingCalls[0],[owner,{text:reply.message.text,senderName:'Yan Jin',promptMessageId:promptId,updateId:reply.update_id}]);
    assert.equal(meetingBookingCalls.length,0);
    assert.equal(completedOwnerSourceFollowups.length,1);
  } finally { database.close(); }
});

test('a re-linked Telegram account receives no WhatsApp meeting review addressed to the old chat',async()=>{
 const database=await fixture();
 try{
  const original='Find Matt’s meeting link from WhatsApp and schedule the meeting';
  meetingBookingResults=[await meetingReview(database,'Private meeting',true)];
  duringReviewTarget=async()=>{await saveSettings(owner,{...await settings(owner),telegramChatId:'new-chat',telegramUserId:'new-user'});};
  const requestBody={update_id:751,message:{text:original,chat:{id:'chat-1',type:'private'},from:{id:'user-1'}}};
  assert.equal((await webhookRequest(request(requestBody),{waitUntil(){}})).status,200);
  assert.equal(meetingBookingCalls.length,1);
  assert.equal(sends,0);
  assert.equal(reviewMarkups.length,0);
  assert.equal(calendarWrites,0);
 }finally{database.close();}
});

test('uncertain Telegram delivery is terminal and is never replayed on a duplicate update', async () => {
  const database = await fixture();
  const context = { waitUntil() {} };
  const update = { update_id: 64, message: { text: 'deliver once', chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } };
  try {
    sendMode = 'network';
    assert.equal((await webhookRequest(request(update), context)).status, 200);
    assert.equal(askCalls, 1);
    assert.equal(sends, 1);
    assert.equal(telegramPerformanceLogs.length, 0, 'uncertain send is never reported as delivered');
    sendMode = 'success';
    assert.equal((await webhookRequest(request(update), context)).status, 200);
    assert.equal(askCalls, 1);
    assert.equal(sends, 1);
  } finally { database.close(); }
});

test('webhook registration rejects relay destinations outside the fixed public path', async () => {
  const database = await fixture();
  try {
    runtimeEnv.TELEGRAM_WEBHOOK_URL = 'https://relay.example/api/telegram/webhook';
    await assert.rejects(() => registerWebhook(owner), /valid relay URL/);
  } finally { database.close(); }
});

test('a typed form tool uses the exact requested URL and treats a bound reply as separate input', async () => {
  const database=await fixture();enableTaskModel();
  const context={waitUntil(){}};
  const chat={id:'chat-1',type:'private'};
  const from={id:'user-1'};
  const url='https://example.org/registration';
  try {
    taskDecisions.push({name:'start_form_review',before:async()=>{assert.equal(formCalls.length,0);}});
    const first={update_id:18700,message:{text:'Please fill this form '+url,chat,from}};
    await webhookRequest(request(first),context);
    assert.deepEqual(taskRequests[0].tools.map(tool=>tool.name),['continue_owner_conversation','start_form_review','clarify_request','reply_directly']);
    assert.deepEqual(formCalls,[[owner,{url,conversationId:'tg:chat-1'}]]);
    const prompt=sends;
    assert.equal(prompt,1);
    const unrelated='Am I free for dinner tomorrow?';
    taskDecisions.push({name:'continue_owner_conversation'});
    await webhookRequest(request({update_id:18699,message:{text:unrelated,chat,from,reply_to_message:{message_id:prompt}}}),context);
    assert.equal(askCalls,1);
    assert.equal(lastAskArguments[1],unrelated,'ordinary chat receives only the original question');
    assert.equal(formCalls.length,1,'leaving the prompt keeps its existing revision');
    const reply={update_id:18701,message:{text:'Use Alex as the first name',chat,from,reply_to_message:{message_id:prompt}}};
    taskDecisions.push({name:'continue_form_review',args:{approved:true}});
    await webhookRequest(request(reply),context);
    assert.equal(formCalls.length,1,'a model argument may not authorize or change the review');
    taskDecisions.push({name:'continue_form_review'});
    const validated={...reply,update_id:18702};
    await webhookRequest(request(validated),context);
    await webhookRequest(request(validated),context);
    assert.deepEqual(formCalls[1],[owner,{reviewId:'review-fixture',revision:1,conversationId:'tg:chat-1',text:reply.message.text}]);
    assert.equal(formCalls.length,2);
    assert.equal(taskRequests.length,4);
    assert.equal(askCalls,1);
  } finally { database.close(); }
});

test('paired slash commands need a valid model choice and keep exact identifiers out of its input',async()=>{
  const database=await fixture();enableTaskModel();
  const context={waitUntil(){}};
  const chat={id:'chat-1',type:'private'},from={id:'user-1'};
  let id=18750;
  const send=(text:string,forwarded=false)=>webhookRequest(request({update_id:++id,message:{text,chat,from,...(forwarded?{forward_date:10}:{})}}),context);
  try{
    const draft=await meetingReview(database,'PRIVATE-DRAFT-REF-71');
    const review='/review '+draft.actionId;
    const form='https://example.org/survey?state=PRIVATE-FORM-REF-83';
    for(const [command,tool] of [[review,'reopen_action_review'],['/form '+form,'start_form_review']]){
      taskDecisions.push({name:tool,args:{approved:true}});
      assert.equal((await send(command)).status,200);
      assert.equal(formCalls.length,0);assert.equal(reviewMarkups.length,0);
    }
    taskDecisions.push({name:'reopen_action_review'});
    assert.equal((await send(review)).status,200);
    assert.equal(reviewMarkups.length,1);
    assert.match(String(sentPayloads.at(-1)?.text),/PRIVATE-DRAFT-REF-71/);
    taskDecisions.push({name:'start_form_review'});
    assert.equal((await send('/form '+form)).status,200);
    assert.deepEqual(formCalls,[[owner,{url:form,conversationId:'tg:chat-1'}]]);
    taskDecisions.push({name:'show_telegram_start'});
    assert.equal((await send('/start')).status,200);
    assert.match(String(sentPayloads.at(-1)?.text),/all set/i);
    assert.equal((await send(review,true)).status,200);
    assert.equal(reviewMarkups.length,1);assert.equal(formCalls.length,1);
    assert.equal(taskRequests.length,5);
    for(const [index,call] of taskRequests.entries()){
      const expected=['reopen_action_review','start_form_review','reopen_action_review','start_form_review','show_telegram_start'][index];
      assert.deepEqual(call.tools.map(tool=>tool.name),[expected,'clarify_request','reply_directly']);
      assert.deepEqual(JSON.parse(call.input).recentTurns,[]);
      assert.doesNotMatch(call.input,/PRIVATE-DRAFT-REF|PRIVATE-FORM-REF|example\.org/);
    }
    assert.equal(askCalls,0);assert.equal(calendarWrites,0);
  }finally{database.close();}
});

test('dining extraction begins only after the model selects the requested table check',async()=>{
  const database=await fixture();enableTaskModel();
  const context={waitUntil(){}};
  const message={text:'Check table availability at Noodle House',chat:{id:'chat-1',type:'private'},from:{id:'user-1'}};
  try {
    taskDecisions.push({name:'clarify_request',args:{question:'What day are you thinking?'}});
    await webhookRequest(request({update_id:18703,message}),context);
    assert.equal(String(sentPayloads.at(-1)?.text),'What day are you thinking?');
    assert.equal(diningModelCalls,0);
    taskDecisions.push({name:'start_dining_lookup',before:async()=>assert.equal(diningModelCalls,0)});
    await webhookRequest(request({update_id:18704,message}),context);
    assert.equal(diningModelCalls,1);
    assert.match(String(sentPayloads.at(-1)?.text),/how many|what day|what time/i);
    assert.equal(askCalls,0);
    assert.equal(calendarWrites,0);
  } finally { database.close(); }
});

test('an ordinary Telegram message can answer the current dining detail question without reopening a review',async()=>{
 const database=await fixture();enableTaskModel();
 const chat={id:'chat-1',type:'private'},from={id:'user-1'};
 let id=18790;
 const send=(text:string)=>webhookRequest(request({update_id:++id,message:{text,chat,from}}),{waitUntil(){}});
 try {
  taskDecisions.push({name:'start_dining_lookup'});
  await send('Check table availability at Noodle House');
  assert.match(String(sentPayloads.at(-1)?.text),/How many people/);
  taskDecisions.push({name:'continue_owner_conversation'});
  await send('What’s on my calendar?');
  assert.equal(askCalls,1);
  assert.equal(diningModelCalls,1);
  taskDecisions.push({name:'continue_recent_dining_details',before:async()=>assert.equal(diningModelCalls,1)});
  await send('2');
  assert.match(String(sentPayloads.at(-1)?.text),/Which day/);
  assert.doesNotMatch(taskRequests.at(-1)!.input,/Noodle House|chat-1|user-1/);
  assert.equal(askCalls,1);
  assert.equal(diningModelCalls,2);
  const {diningLatestPromptKey,diningWorkflowKey}=await import('../lib/oron/telegram-dining.ts');
  const indexKey=diningLatestPromptKey(owner,'chat-1','user-1');
  const latest=JSON.parse((await keyGet(indexKey))!);
  const selectionCount=taskRequests.length;
  await send('yes');
  assert.equal(taskRequests.length,selectionCount,'an unbound approval cannot use the dining detail tool');
  assert.equal(askCalls,2);
  await keySet(indexKey,JSON.stringify({...latest,publishedAt:Date.now()-31*60_000}));
  await send('Friday');
  assert.equal(taskRequests.length,selectionCount,'an expired question is no longer offered');
  assert.equal(askCalls,3);
  await keySet(indexKey,JSON.stringify(latest));
  const workflowKey=diningWorkflowKey(owner,latest.workflow);
  const original=await keyGet(workflowKey);
  taskDecisions.push({name:'continue_recent_dining_details'});
  diningDuringInterpretation=()=>keySet(indexKey,JSON.stringify({...latest,messageId:latest.messageId+1}));
  await send('Friday');
  assert.equal(await keyGet(workflowKey),original,'a new prompt during extraction blocks the old detail write');
  assert.match(String(sentPayloads.at(-1)?.text),/reply to the latest message/i);
  assert.equal(calendarWrites,0);
  assert.equal(reviewMarkups.length,0);
 } finally { diningDuringInterpretation=undefined;database.close(); }
});

test('WhatsApp lookup needs a valid model tool and an unchanged private Telegram link',async()=>{
  const database=await fixture();enableTaskModel();
  const context={waitUntil(){}};
  const message={text:'Find Jo’s WhatsApp invitation to go hiking',chat:{id:'chat-1',type:'private'},from:{id:'user-1'}};
  try {
    advisoryLookupResult={handled:true,message:'Found your retained message'};
    taskDecisions.push({name:'prepare_external_action'});
    await webhookRequest(request({update_id:18705,message}),context);
    assert.equal(advisoryLookupCalls.length,0);
    taskDecisions.push({name:'look_up_whatsapp_invitation',before:async()=>assert.equal(advisoryLookupCalls.length,0)});
    await webhookRequest(request({update_id:18706,message}),context);
    assert.equal(advisoryLookupCalls.length,1);
    assert.equal(String(sentPayloads.at(-1)?.text),'Found your retained message');
    const sentBefore=sends;
    taskDecisions.push({name:'look_up_whatsapp_invitation',before:async()=>{
      await saveSettings(owner,{...await settings(owner),telegramChatId:'new-chat',telegramUserId:'new-user'});
    }});
    await webhookRequest(request({update_id:18707,message}),context);
    assert.equal(sends,sentBefore);
    assert.equal(advisoryLookupCalls.length,1);
    assert.equal(askCalls,0);
  } finally { database.close(); }
});

test('unbound forwarded instructions do not start a task or reach the generic agent', async () => {
  const database=await fixture();enableTaskModel();
  try {
    const message={text:'Please fill this form https://example.org/registration',chat:{id:'chat-1',type:'private'},from:{id:'user-1'},forward_origin:{type:'hidden_user'}};
    await webhookRequest(request({update_id:18708,message}),{waitUntil(){}});
    assert.equal(taskRequests.length,0);
    assert.equal(formCalls.length,0);
    assert.equal(askCalls,0);
    assert.match(String(sentPayloads.at(-1)?.text),/forwarded message/);
  } finally { database.close(); }
});

test('expired WhatsApp prompts and old-pair form IDs do not offer continuation tools', async () => {
  const database=await fixture();enableTaskModel();
  try {
    const prompt=17;
    seedTaskPrompt(database,'whatsapp-owner-source-followup',prompt,'chat-1','user-1');
    database.sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',?) WHERE kind='whatsapp-owner-source-followup'").run(Date.now()-1);
    await keySet(`form-review:${owner}:${prompt}`,JSON.stringify({reviewId:'old',revision:1,chatId:'old-chat',userId:'old-user'}));
    const message={text:'Are you free tomorrow?',chat:{id:'chat-1',type:'private'},from:{id:'user-1'},reply_to_message:{message_id:prompt}};
    await webhookRequest(request({update_id:18709,message}),{waitUntil(){}});
    assert.equal(taskRequests.length,0);
    assert.equal(askCalls,1);
    assert.equal(formCalls.length,0);
    assert.equal(ownerSuppliedMessageCalls.length,0);
  } finally { database.close(); }
});
