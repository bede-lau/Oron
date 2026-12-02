// Telegram webhook on the Vercel host compared with the Worker baseline (docs/vercel-runtime/WEBHOOKS.md).
// Baseline: Telegram -> relay Site (telegram-relay/lib/telegram-relay.mjs) -> private Sites handler.
// Vercel: Telegram -> app/api/telegram/webhook/route.ts -> lib/host/vercel/telegram-ingress.ts -> same handler.
// Each scenario runs through both with the same store schema, an intercepted Bot API and a stubbed model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { relayTelegram } from '../../telegram-relay/lib/telegram-relay.mjs';

const composition = new URL('../lib/host/vercel/composition.ts', import.meta.url).href;
const SECRET = 'synthetic-telegram-secret-0123456789', TOKEN = '12345:synthetic-bot-token-abcdefghij', SITE = 'https://oron-preview.invalid';
// The provider settings a production composition would expose; the fixture composition exposes none of them.
const provider = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_WEBHOOK_URL: `${SITE}/api/telegram/webhook`, MODEL_FIRST_ROUTER: 'false', ORON_CUTOVER_FENCE: 'synthetic', SITE_ORIGIN: SITE };
(globalThis as Record<string, unknown>).__oronTelegramIngressEnv = provider;
const testHost = `data:text/javascript,export * from ${JSON.stringify(composition)};import {env as base} from ${JSON.stringify(composition)};const extra=globalThis.__oronTelegramIngressEnv;export let HOST_KIND='vercel';globalThis.__oronTelegramHost=kind=>{HOST_KIND=kind;};export const waitUntil=promise=>{globalThis.__oronTelegramWaits.push(promise);};export const env=new Proxy(base,{get:(t,n)=>n in extra?extra[n]:t[n],has:(t,n)=>n in extra||n in t,set:()=>false});`;
const waits: Promise<unknown>[] = []; (globalThis as Record<string, unknown>).__oronTelegramWaits = waits;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: testHost, shortCircuit: true };
  if (specifier === 'next/headers') return { url: 'data:text/javascript,export const headers=async()=>new Headers();', shortCircuit: true };
  if (specifier === 'next/server') return { url: 'data:text/javascript,export const after=work=>{void work;};', shortCircuit: true };
  if (specifier === './agent' && context.parentURL?.endsWith('/lib/oron/telegram.ts')) return { url: 'data:text/javascript,export const ask=(...args)=>globalThis.__oronTelegramAsk(...args)', shortCircuit: true };
  if (/^\.\/connector-(contract|errors)\.mjs$/.test(specifier)) return nextResolve(specifier.replace(/\.mjs$/, '.mts'), context);
  return nextResolve(specifier, context);
} });
const OWNER = 'vercel-preview-synthetic:owner';
const INGRESS_ENV = { ORON_TELEGRAM_INGRESS: 'direct', TELEGRAM_WEBHOOK_SECRET: SECRET, SITE_ORIGIN: SITE };
Object.assign(process.env, { VERCEL_ENV: 'preview', ORON_VERCEL_STORAGE: 'synthetic-fixture', ORON_PREVIEW_IDENTITY_SECRET: 'synthetic-preview-identity-secret-0123456789', ...INGRESS_ENV });
type Kind = 'sites' | 'vercel';
const setHost = (kind: Kind) => (globalThis as unknown as { __oronTelegramHost: (kind: string) => void }).__oronTelegramHost(kind);

// Intercepted providers: every Bot API call is recorded; nothing else may be fetched.
let calls: string[] = [], askCalls = 0, sendMode: 'ok' | 'network' = 'ok', askFails = false;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== 'api.telegram.org') throw new Error(`Unexpected fetch to ${url.origin}`);
  assert.ok(url.pathname.startsWith(`/bot${TOKEN}/`));
  const method = url.pathname.split('/').at(-1)!; calls.push(method);
  if (method === 'sendMessage' && sendMode === 'network') throw new Error('synthetic network reset');
  if (method === 'setWebhook') { registered = String(JSON.parse(String(init?.body)).url); return Response.json({ ok: true, result: true }); }
  if (method === 'getWebhookInfo') return Response.json({ ok: true, result: { url: registered, pending_update_count: 0 } });
  return Response.json({ ok: true, result: method === 'sendMessage' ? { message_id: calls.length } : true });
}) as typeof fetch;
let registered = '';
(globalThis as Record<string, unknown>).__oronTelegramAsk = async (...args: unknown[]) => {
  askCalls += 1;
  if (askFails) throw new Error('synthetic generation failure');
  const result = { reply: { summary: 'Ready.', sections: [], sources: [], followUp: null } };
  const turn = (args[5] as { turn?: { id: string; conversationId: string; fence: number } } | undefined)?.turn;
  if (!turn) return result;
  const { conversationStore } = await import('../lib/oron/conversations');
  const saved = await conversationStore(workers.env.DB).append(String(args[0]), String(args[4]), String(args[1]), result.reply, {}, [], undefined, turn);
  if (!saved) throw new Error('fixture commit was fenced');
  return { ...result, ...saved };
};

const workers = await import('cloudflare:workers') as unknown as { env: { DB: D1Database } };
const route = await import('../app/api/telegram/webhook/route') as unknown as Record<string, (request: Request) => Promise<Response>>;
const catchAll = await import('../app/api/[...path]/route') as unknown as Record<string, (request: Request) => Promise<Response>>;
const cutover = await import('../lib/host/cutover/admission');
const { saveSettings } = await import('../lib/oron/store');
const telegram = await import('../lib/oron/telegram');
const db = workers.env.DB;
await saveSettings(OWNER, { telegramChatId: '501', telegramUserId: '601' });

type Delivery = { method?: string; secret?: string | null; contentType?: string; body?: string; query?: string; host?: string; extraHeaders?: Record<string, string> };
const headersFor = (d: Delivery) => { const headers = new Headers(d.extraHeaders); if (d.secret !== null) headers.set('X-Telegram-Bot-Api-Secret-Token', d.secret ?? SECRET); if (d.contentType !== '') headers.set('content-type', d.contentType ?? 'application/json'); return headers; };
const settle = async () => { await Promise.allSettled(waits.splice(0)); };
/** Telegram's delivery on one host. Sites: through the relay, whose forward reaches the private handler. */
async function deliver(kind: Kind, d: Delivery) {
  setHost(kind);
  const method = d.method ?? 'POST', body = method === 'GET' ? undefined : d.body, path = `/api/telegram/webhook${d.query ?? ''}`;
  let response: Response;
  if (kind === 'sites') {
    const forward = (async (url: string, init: RequestInit) => {
      assert.equal(url, 'https://oron-assistant-260929.bedelau59.chatgpt.site/api/telegram/webhook');
      return route.POST(new Request(url, { method: init.method, headers: init.headers, body: init.body }));
    }) as unknown as typeof fetch;
    response = await relayTelegram(new Request(`https://relay.invalid${path}`, { method, headers: headersFor(d), body }), { TELEGRAM_RELAY_SECRET: SECRET, ORON_SERVICE_ACCESS: 'synthetic-service-access' }, forward);
  } else {
    const headers = headersFor(d); headers.set('host', d.host ?? new URL(SITE).host);
    // The server may bind another name than the one addressed: request.url is not the routed origin.
    response = await route[method](new Request(`http://127.0.0.1:3000${path}`, { method, headers, body }));
  }
  await settle();
  return { status: response.status, body: await response.text(), retryAfter: response.headers.get('retry-after'), cache: response.headers.get('cache-control') };
}
const row = async (id: number) => db.prepare('SELECT status,attempts FROM telegram_updates WHERE id=?').bind(id).first<{ status: string; attempts: number }>();
const ownerMessage = (id: number, text: string, extra: Record<string, unknown> = {}) => ({ update_id: id, message: { message_id: id, date: Math.floor(Date.now() / 1000), text, chat: { id: 501, type: 'private' }, from: { id: 601, is_bot: false }, ...extra } });
const reset = () => { calls = []; askCalls = 0; sendMode = 'ok'; askFails = false; };
let nextId = 1000;
/** Runs `steps` on both hosts with separate update ids and returns what each host did, for comparison. */
async function both(steps: (id: number, kind: Kind) => Promise<unknown>) {
  const seen: Record<string, unknown> = {};
  for (const kind of ['sites', 'vercel'] as const) { reset(); nextId += 10; seen[kind] = await steps(nextId, kind); }
  setHost('vercel');
  assert.deepEqual(seen.vercel, seen.sites, 'the Vercel ingress and the relay baseline differ');
  return seen.vercel as never;
}
const json = (value: unknown) => JSON.stringify(value);

test('owner update: stored, claimed, answered once; a duplicate delivery is not replayed', async () => {
  const seen = await both(async (id, kind) => {
    const first = await deliver(kind, { body: json(ownerMessage(id, '/help')) });
    const afterFirst = { calls: [...calls], row: await row(id) };
    const second = await deliver(kind, { body: json(ownerMessage(id, '/help')) });
    return { first, afterFirst, second, calls, row: await row(id), askCalls };
  }) as { first: { status: number; body: string }; afterFirst: { calls: string[] }; calls: string[]; row: { status: string; attempts: number } };
  assert.deepEqual([seen.first.status, seen.first.body], [200, 'OK']);
  assert.equal(seen.afterFirst.calls.filter(name => name === 'sendMessage').length, 1);
  assert.equal(seen.calls.filter(name => name === 'sendMessage').length, 1, 'no second send');
  assert.deepEqual(seen.row, { status: 'done', attempts: 1 });
});

test('owner text reaches the model once and is answered once', async () => {
  const seen = await both(async (id, kind) => ({ answer: await deliver(kind, { body: json(ownerMessage(id, 'what is on today')) }), askCalls, sends: calls.filter(name => name === 'sendMessage').length, row: await row(id) })) as { answer: { status: number }; askCalls: number; sends: number };
  assert.deepEqual([seen.answer.status, seen.askCalls, seen.sends], [200, 1, 1]);
});

test('refusals before the handler: secret, content type, bound, JSON, update id, method and query', async () => {
  const cases: Array<[string, Delivery, number]> = [
    ['wrong secret', { secret: 'synthetic-telegram-secret-012345678X' }, 401],
    ['secret prefix', { secret: SECRET.slice(0, -1) }, 401],
    ['no secret', { secret: null }, 401],
    ['text/plain', { contentType: 'text/plain' }, 415],
    ['no content type', { contentType: '' }, 415],
    ['one byte over the bound', { body: json({ update_id: 1, pad: 'x'.repeat(150_000 - 22) }) }, 413],
    ['multibyte body over the bound in bytes, under it in characters', { body: json({ update_id: 1, pad: '\u00e9'.repeat(80_000) }) }, 413],
    ['not JSON', { body: '{' }, 400],
    ['null', { body: 'null' }, 400],
    ['no update id', { body: json({ message: {} }) }, 400],
    ['update id not an integer', { body: json({ update_id: '7' }) }, 400],
    ['GET', { method: 'GET' }, 405],
    ['query string', { query: '?secret=' + SECRET }, 404],
  ];
  for (const [label, delivery, status] of cases) {
    const seen = await both(async (id, kind) => ({ answer: await deliver(kind, { body: json(ownerMessage(id, '/help')), ...delivery }), calls, askCalls, row: await row(id) })) as { answer: { status: number; body: string }; calls: string[]; row: unknown };
    assert.deepEqual([seen.answer.status, seen.answer.body, seen.calls.length, seen.row], [status, 'Request unavailable.', 0, null], label);
  }
  // Exactly at the bound is read on both hosts.
  const pad = 150_000 - json({ update_id: 1000000, pad: '' }).length;
  const atBound = await both(async (id, kind) => (await deliver(kind, { body: json({ update_id: 1000000 + id, pad: 'x'.repeat(pad - (String(1000000 + id).length - 7)) }) })).status);
  assert.equal(atBound, 200);
});

test('senders that are not the paired owner: another user, a group, a bot, a channel post', async () => {
  const others = [
    (id: number) => ({ update_id: id, message: { message_id: 1, text: 'hello', chat: { id: 900, type: 'private' }, from: { id: 900, is_bot: false } } }),
    (id: number) => ownerMessage(id, 'hello', { chat: { id: -501, type: 'group' } }),
    (id: number) => ownerMessage(id, 'hello', { from: { id: 601, is_bot: true } }),
    (id: number) => ({ update_id: id, channel_post: { message_id: 1, text: 'hello', chat: { id: -100, type: 'channel' } } }),
  ];
  for (const make of others) {
    const seen = await both(async (id, kind) => ({ answer: await deliver(kind, { body: json(make(id)) }), askCalls, sends: calls.filter(name => name === 'sendMessage').length, row: await row(id) })) as { answer: { status: number }; askCalls: number; sends: number };
    assert.deepEqual([seen.answer.status, seen.askCalls, seen.sends], [200, 0, 0]);
  }
});

test('business and callback updates take the same path on both hosts', async () => {
  const updates = [
    (id: number) => ({ update_id: id, business_connection: { id: 'synthetic-connection', user: { id: 601, is_bot: false }, user_chat_id: 501, date: 1, is_enabled: true, rights: { can_reply: true } } }),
    (id: number) => ({ update_id: id, business_message: { message_id: 5, business_connection_id: 'synthetic-connection', date: Math.floor(Date.now() / 1000), text: 'Are you free on Friday?', chat: { id: 777, type: 'private' }, from: { id: 777, is_bot: false, first_name: 'Synthetic' } } }),
    (id: number) => ({ update_id: id, edited_business_message: { message_id: 5, business_connection_id: 'synthetic-connection', date: 1, edit_date: 2, text: 'Saturday?', chat: { id: 777, type: 'private' }, from: { id: 777, is_bot: false } } }),
    (id: number) => ({ update_id: id, deleted_business_messages: { business_connection_id: 'synthetic-connection', chat: { id: 777, type: 'private' }, message_ids: [5] } }),
    (id: number) => ({ update_id: id, callback_query: { id: `q${id}`, from: { id: 601, is_bot: false }, data: 'oi:0000000000000000:a', message: { message_id: 9, chat: { id: 501, type: 'private' } } } }),
    (id: number) => ({ update_id: id, callback_query: { id: `q${id}`, from: { id: 999, is_bot: false }, data: 'unknown', message: { message_id: 9, chat: { id: 999, type: 'private' } } } }),
  ];
  for (const make of updates) {
    const seen = await both(async (id, kind) => ({ answer: await deliver(kind, { body: json(make(id)) }), calls: [...calls], askCalls, row: await row(id) })) as { answer: { status: number }; askCalls: number };
    assert.equal(seen.askCalls, 0);
    assert.ok([200, 503].includes(seen.answer.status));
  }
});

test('retry and uncertain states: still processing, failure before send, ambiguous send', async () => {
  const processing = await both(async (id, kind) => {
    await db.prepare('INSERT INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)').bind(id, 'processing', json(ownerMessage(id, 'hello')), Date.now()).run();
    return { answer: await deliver(kind, { body: json(ownerMessage(id, 'hello')) }), calls, row: await row(id) };
  }) as { answer: { status: number; body: string }; calls: string[] };
  assert.deepEqual([processing.answer.status, processing.answer.body, processing.calls.length], [503, 'Request unavailable.', 0]);

  const failed = await both(async (id, kind) => {
    askFails = true;
    const first = await deliver(kind, { body: json(ownerMessage(id, 'summarise my week')) }), afterFirst = { row: await row(id), sends: calls.filter(name => name === 'sendMessage').length };
    askFails = false;
    const retry = await deliver(kind, { body: json(ownerMessage(id, 'summarise my week')) });
    return { first, afterFirst, retry, sends: calls.filter(name => name === 'sendMessage').length, row: await row(id), askCalls };
  }) as { first: { status: number }; afterFirst: { sends: number }; retry: { status: number }; sends: number; row: { status: string } };
  assert.deepEqual([failed.first.status, failed.afterFirst.sends, failed.retry.status, failed.sends, failed.row.status], [503, 0, 200, 1, 'done']);

  const uncertain = await both(async (id, kind) => {
    sendMode = 'network';
    const first = await deliver(kind, { body: json(ownerMessage(id, '/help')) }), afterFirst = { row: await row(id), sends: calls.filter(name => name === 'sendMessage').length };
    sendMode = 'ok';
    const again = await deliver(kind, { body: json(ownerMessage(id, '/help')) });
    return { first, afterFirst, again, sends: calls.filter(name => name === 'sendMessage').length, row: await row(id) };
  }) as { afterFirst: { row: { status: string }; sends: number }; again: { status: number }; sends: number; row: { status: string } };
  assert.equal(uncertain.afterFirst.row.status, 'uncertain');
  assert.equal(uncertain.sends, uncertain.afterFirst.sends, 'an uncertain delivery is never sent again');
  assert.deepEqual([uncertain.again.status, uncertain.row.status], [200, 'uncertain']);
});

test('a frozen source refuses before the update is stored or any provider is called, and takes it after the thaw', async () => {
  const seen = await both(async (id, kind) => {
    const freeze = await cutover.beginFreeze(db, { now: Date.now(), drainMs: 60_000 });
    let frozen, during;
    try { frozen = await deliver(kind, { body: json(ownerMessage(id, '/help')) }); } finally { during = { calls: [...calls], row: await row(id), admissions: (await cutover.listAdmissions(db)).length }; await cutover.thaw(db, freeze); }
    const after = await deliver(kind, { body: json(ownerMessage(id, '/help')) });
    return { status: frozen.status, body: frozen.body, during, after, sends: calls.filter(name => name === 'sendMessage').length, row: await row(id) };
  }) as { status: number; body: string; during: { calls: string[]; row: unknown; admissions: number }; after: { status: number }; sends: number; row: { status: string } };
  assert.deepEqual([seen.status, seen.body, seen.during.calls, seen.during.row, seen.during.admissions], [503, 'Request unavailable.', [], null, 0]);
  assert.deepEqual([seen.after.status, seen.sends, seen.row.status], [200, 1, 'done']);
  // The Vercel answer keeps the fence's retry hint.
  const freeze = await cutover.beginFreeze(db, { now: Date.now(), drainMs: 60_000 });
  try { assert.equal((await deliver('vercel', { body: json(ownerMessage(nextId += 10, '/help')) })).retryAfter, '30'); } finally { await cutover.thaw(db, freeze); }
});

test('Vercel only: default off, canonical origin, and no other gate opens the webhook', async t => {
  t.after(() => { Object.assign(process.env, INGRESS_ENV); });
  reset();
  const id = nextId += 10, body = json(ownerMessage(id, '/help'));
  for (const [name, value] of [['ORON_TELEGRAM_INGRESS', undefined], ['ORON_TELEGRAM_INGRESS', 'true'], ['TELEGRAM_WEBHOOK_SECRET', undefined], ['TELEGRAM_WEBHOOK_SECRET', 'short-secret'], ['TELEGRAM_WEBHOOK_SECRET', 'has spaces in a long enough value'], ['SITE_ORIGIN', undefined], ['SITE_ORIGIN', SITE.replace('https:', 'http:')], ['SITE_ORIGIN', `${SITE}/path`]] as const) {
    Object.assign(process.env, INGRESS_ENV);
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
    // The handler's own secret (through the composition) is present and correct, and is not what opens the route.
    const answer = await deliver('vercel', { body, secret: name === 'TELEGRAM_WEBHOOK_SECRET' && value ? value : SECRET });
    assert.deepEqual([answer.status, answer.body], [503, 'Request unavailable.'], `${name}=${value}`);
  }
  Object.assign(process.env, INGRESS_ENV);
  const configured = new URL(SITE).host;
  for (const host of ['oron-alias.invalid', `${configured}:8443`, `x.${configured}`, `${configured}.evil.invalid`, '']) {
    const answer = await deliver('vercel', { body, host, extraHeaders: { 'x-forwarded-host': configured, 'x-forwarded-proto': 'https', forwarded: `host=${configured}`, origin: SITE } });
    assert.equal(answer.status, 404, `host ${JSON.stringify(host)}`);
  }
  // The Sites service bearer means nothing here, with or without the secret.
  assert.equal((await deliver('vercel', { body, secret: null, extraHeaders: { 'OAI-Sites-Authorization': 'Bearer synthetic-service-access' } })).status, 401);
  assert.deepEqual([calls.length, await row(id)], [0, null]);
  assert.equal((await deliver('vercel', { body, extraHeaders: { 'x-forwarded-host': 'evil.invalid' } })).status, 200);
  assert.equal((await deliver('vercel', { body })).cache, 'no-store');
  // The catch-all still holds the path for Sites; on Vercel the dedicated route is the one Next serves.
  assert.equal(typeof catchAll.POST, 'function');
});

test('registration: the Vercel host registers only its own canonical webhook; Sites still requires the relay', async t => {
  t.after(() => { provider.TELEGRAM_WEBHOOK_URL = `${SITE}/api/telegram/webhook`; setHost('vercel'); });
  reset(); setHost('vercel');
  const status = await telegram.registerWebhook(OWNER) as { active: boolean };
  assert.equal(status.active, true);
  assert.equal(registered, `${SITE}/api/telegram/webhook`);
  for (const url of ['https://oron-relay.chatgpt.site/api/telegram/webhook', 'https://other.invalid/api/telegram/webhook', `${SITE}/api/telegram/webhook?x=1`, `${SITE}/api/telegram/webhook/`, SITE.replace('https:', 'http:') + '/api/telegram/webhook']) {
    provider.TELEGRAM_WEBHOOK_URL = url; calls = [];
    await assert.rejects(telegram.registerWebhook(OWNER), { status: 503 }, url);
    assert.deepEqual(calls, [], 'no provider call for a refused destination');
  }
  setHost('sites');
  provider.TELEGRAM_WEBHOOK_URL = `${SITE}/api/telegram/webhook`;
  await assert.rejects(telegram.registerWebhook(OWNER), { status: 503 }, 'Sites does not register a non-relay destination');
  provider.TELEGRAM_WEBHOOK_URL = 'https://oron-relay.chatgpt.site/api/telegram/webhook';
  assert.equal(((await telegram.registerWebhook(OWNER)) as { active: boolean }).active, true);
  assert.equal(registered, 'https://oron-relay.chatgpt.site/api/telegram/webhook');
});
