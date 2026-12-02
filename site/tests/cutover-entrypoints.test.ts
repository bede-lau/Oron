/**
 * Cutover write fence at the real entrypoints: the API route (HTTP, scheduler, Telegram, provider callback) and
 * the MCP route, over the preview fixture stores. Every identity, secret and record here is invented.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';
import { createLibsqlD1 } from '../lib/host/persistence/libsql-d1';
import { MigrationError, assertRestoreVerified } from '../lib/host/persistence/rehearsal';
import { hostPrivateTransport } from '../lib/host/cutover/transport';
import { SQL_ORIGIN, createFetchSqlStore } from './fetch-sql-port';

type Slots = { __oronCutoverEnv: Record<string, unknown>; __oronCutoverUser: unknown; __oronCutoverHandedOff: Promise<unknown>[] };
const slots = globalThis as unknown as Slots;
const OWNER = 'vercel-preview-synthetic:owner', ORIGIN = 'https://oron-cutover.example.test';
const SCHEDULER_SECRET = 'synthetic-scheduler-secret-0123456789abcdef', TELEGRAM_SECRET = 'synthetic-telegram-webhook-secret';
slots.__oronCutoverHandedOff = [];
slots.__oronCutoverEnv = {};
// Every outbound request in this file lands here. Installed before the fence first wraps `fetch`, so it is what the fence dispatches to.
type Outbound = { method: string; url: string };
const outbound: Outbound[] = [];
let sqlServer: ((method: string, body: string) => Promise<Response>) | null = null;
let provider: (request: Outbound) => Response | Promise<Response> = () => Response.json({ ok: false }, { status: 500 });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = { method: (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase(), url: String(input instanceof Request ? input.url : input) };
  // The synthetic SQL endpoint is storage, not a provider: it is answered here and kept out of the provider record.
  if (request.url.startsWith(SQL_ORIGIN) && sqlServer) return sqlServer(request.method, String(init?.body ?? ''));
  outbound.push(request);
  return provider(request);
}) as typeof fetch;
slots.__oronCutoverUser = { userId: OWNER, email: 'owner@oron-preview.invalid' };
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-cutover:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-cutover:identity', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-cutover:env') return { format: 'module', source: 'export const env=globalThis.__oronCutoverEnv;export const waitUntil=(promise)=>{globalThis.__oronCutoverHandedOff.push(promise);};', shortCircuit: true };
    if (url === 'oron-cutover:identity') return { format: 'module', source: 'export const getChatGPTUser=async()=>globalThis.__oronCutoverUser;', shortCircuit: true };
    return next(url, context);
  },
});

/** A fresh synthetic host. `fence` off is the deployed configuration. */
function host(fence: boolean) {
  const db = createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket = createFixtureR2();
  for (const key of Object.keys(slots.__oronCutoverEnv)) delete slots.__oronCutoverEnv[key];
  Object.assign(slots.__oronCutoverEnv, {
    DB: db, BUCKET: bucket, MODEL_FIRST_ROUTER: 'false', SITE_OWNER_PRIVATE: 'true', SITE_ORIGIN: ORIGIN, SERVICE_TICKS_ENABLED: 'true',
    SCHEDULER_SECRET, TELEGRAM_WEBHOOK_SECRET: TELEGRAM_SECRET, TELEGRAM_WEBHOOK_URL: 'https://synthetic-relay.chatgpt.site/api/telegram/webhook', TELEGRAM_BOT_TOKEN: 'synthetic-telegram-token', OPENAI_API_KEY: 'synthetic-key',
    GOOGLE_CLIENT_ID: 'synthetic-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'synthetic-client-secret', TOKEN_ENCRYPTION_KEY: 'synthetic-token-encryption-key-0123456789',
    ...(fence ? { ORON_CUTOVER_FENCE: 'synthetic' } : {}),
  });
  return { db, bucket };
}

const api = await import('../app/api/[...path]/route') as unknown as Record<string, (request: Request) => Promise<Response>>;
const mcp = await import('../app/mcp/route');
const { beginFreeze, awaitDrain, thaw, listAdmissions, confirmQuiescent } = await import('../lib/host/cutover/admission');
const scheduler = await import('./fixtures/scheduler-service/index.mjs') as { tickHeaders(secret: string, now?: number): Record<string, string> };

const call = (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
  const method = init.method ?? 'GET';
  return api[method](new Request(ORIGIN + path, { method, headers: { ...(method === 'GET' ? {} : { origin: ORIGIN, 'content-type': 'application/json' }), ...init.headers }, body: init.body }));
};
const rpc = (method: string, params?: unknown) => mcp.POST(new Request(ORIGIN + '/mcp', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }));
const owner = (db: D1Database) => db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,0)").bind(OWNER).run();
const count = async (db: D1Database, sql: string, ...values: unknown[]) => Number(await db.prepare(sql).bind(...values).first('total'));
const migrationRows = (db: D1Database) => count(db, "SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'migration:%'");
const settled = () => new Promise(resolve => setTimeout(resolve, 20));
const now = () => Date.now(), sleep = async () => {};
const update = (id: number) => JSON.stringify({ update_id: id, message: { message_id: id, date: 1, text: 'synthetic', chat: { id: 4242, type: 'private' }, from: { id: 4242, is_bot: false } } });
const telegram = (body: string, secret = TELEGRAM_SECRET) => call('/api/telegram/webhook', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret }, body });

test('fence off (the deployed configuration): the entrypoints ignore a freeze row and never write an admission', async () => {
  const { db } = host(false);
  await owner(db);
  await beginFreeze(db, { now: now(), drainMs: 1000 });
  const before = await migrationRows(db);
  const started = await call('/api/google/start', { method: 'POST', body: JSON.stringify({}) });
  assert.equal(started.status, 200, await started.clone().text());
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'google-oauth:%'"), 1, 'the write landed');
  assert.equal((await call('/api/scheduler/tick', { method: 'POST', headers: scheduler.tickHeaders(SCHEDULER_SECRET), body: '{}' })).status, 200);
  assert.equal(await migrationRows(db), before);
});

test('scheduler: unauthenticated stays 401; an authenticated tick during a freeze is 503 with Retry-After before its nonce or the tick lock is taken, and the same signed tick is accepted after the thaw', async () => {
  const { db, bucket } = host(true);
  await owner(db);
  assert.equal((await call('/api/scheduler/tick', { method: 'POST', headers: scheduler.tickHeaders(SCHEDULER_SECRET), body: '{}' })).status, 200);
  assert.deepEqual(await listAdmissions(db), [], 'the tick released its admission');
  const keysBefore = await count(db, "SELECT COUNT(*) AS total FROM keys WHERE key NOT LIKE 'migration:%'");

  const freeze = await beginFreeze(db, { now: now(), drainMs: 5000 });
  assert.equal((await call('/api/scheduler/tick', { method: 'POST', headers: { authorization: 'Oron-HMAC ' + '0'.repeat(64) }, body: '{}' })).status, 401);
  const signed = scheduler.tickHeaders(SCHEDULER_SECRET);
  for (const path of ['/api/scheduler/tick', '/api/scheduler/student-topic-watches']) {
    const headers = path.endsWith('tick') ? signed : scheduler.tickHeaders(SCHEDULER_SECRET);
    const refused = await call(path, { method: 'POST', headers, body: path.endsWith('tick') ? '{}' : undefined });
    if (path.endsWith('tick')) { assert.equal(refused.status, 503); assert.equal(refused.headers.get('retry-after'), '30'); }
    else assert.ok([401, 503].includes(refused.status), String(refused.status));
  }
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM keys WHERE key NOT LIKE 'migration:%'"), keysBefore, 'no nonce, lock or receipt was written');
  const drained = await awaitDrain({ db, bucket }, { token: freeze.token, now, sleep });
  assert.deepEqual(await confirmQuiescent({ db, bucket }, { epoch: freeze.epoch, now: now() }), drained);

  await thaw(db, { token: freeze.token });
  assert.equal((await call('/api/scheduler/tick', { method: 'POST', headers: signed, body: '{}' })).status, 200, 'the refused tick did not spend its nonce');
  assert.equal((await call('/api/scheduler/tick', { method: 'POST', headers: signed, body: '{}' })).status, 401, 'and the existing replay refusal is unchanged');
});

test('Telegram ingress: a wrong secret stays 401; an authenticated update during a freeze is 503 with Retry-After and is not stored, and the redelivery is accepted after the thaw', async () => {
  const { db, bucket } = host(true);
  await owner(db);
  const freeze = await beginFreeze(db, { now: now(), drainMs: 5000 });
  assert.equal((await telegram(update(7001), 'wrong')).status, 401);
  const refused = await telegram(update(7001));
  assert.equal(refused.status, 503);
  assert.equal(refused.headers.get('retry-after'), '30');
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM telegram_updates'), 0, 'the update was not consumed');
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM keys WHERE key NOT LIKE 'migration:%' AND key<>'owner'"), 0);
  await awaitDrain({ db, bucket }, { token: freeze.token, now, sleep });
  await thaw(db, { token: freeze.token });
  const redelivered = await telegram(update(7001));
  assert.notEqual(redelivered.status, 503);
  await settled();
  assert.deepEqual(await listAdmissions(db), [], 'the update and its handed-off work released');
});

test('HTTP: an owner write during a freeze is 503 with Retry-After; an unauthenticated one keeps its own refusal; proven reads stay open; lazily writing reads are refused', async () => {
  const { db, bucket } = host(true);
  await owner(db);
  const freeze = await beginFreeze(db, { now: now(), drainMs: 5000 });
  const refused = await call('/api/google/start', { method: 'POST', body: JSON.stringify({}) });
  assert.equal(refused.status, 503);
  assert.equal(refused.headers.get('retry-after'), '30');
  assert.deepEqual(await refused.json(), { error: 'Oron is paused for a moment. Try again shortly.' });
  slots.__oronCutoverUser = null;
  try { assert.equal((await call('/api/google/start', { method: 'POST', body: JSON.stringify({}) })).status, 401); }
  finally { slots.__oronCutoverUser = { userId: OWNER, email: 'owner@oron-preview.invalid' }; }
  assert.equal((await call('/api/google/start', { method: 'POST', headers: { origin: 'https://elsewhere.example.test' }, body: '{}' })).status, 403);

  // The read audit: each owner GET either answers as it does unfrozen or is refused; none may write.
  const audit: Record<string, number> = {};
  for (const path of ['/api/state', '/api/metrics', '/api/privacy-revision', '/api/export', '/api/failover', '/api/goals']) audit[path] = (await call(path)).status;
  console.log('GET audit during freeze: ' + JSON.stringify(audit));
  for (const [path, status] of Object.entries(audit)) assert.ok(status !== 500, `${path} answered ${status}`);
  assert.equal(audit['/api/metrics'], 200);
  assert.equal(audit['/api/privacy-revision'], 200);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM keys WHERE key NOT LIKE 'migration:%' AND key<>'owner'"), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM records'), 0);
  const drained = await awaitDrain({ db, bucket }, { token: freeze.token, now, sleep });
  assert.deepEqual(await confirmQuiescent({ db, bucket }, { epoch: freeze.epoch, now: now() }), drained);
});

test('MCP: protocol reads stay open during a freeze; a tool that writes is 503 with Retry-After and writes nothing', async () => {
  const { db, bucket } = host(true);
  await owner(db);
  const freeze = await beginFreeze(db, { now: now(), drainMs: 5000 });
  assert.equal((await rpc('initialize')).status, 200);
  assert.equal((await rpc('tools/list')).status, 200);
  const audit: Record<string, number> = {};
  for (const name of ['oron_status', 'oron_run_updates', 'oron_check_goals', 'oron_check_watches', 'oron_refresh_memory']) {
    const response = await rpc('tools/call', { name, arguments: {} });
    audit[name] = response.status;
    if (response.status === 503) { assert.equal(response.headers.get('retry-after'), '30'); assert.equal((await response.json() as { error: { code: number } }).error.code, -32000); }
  }
  console.log('MCP tool audit during freeze: ' + JSON.stringify(audit));
  assert.equal(audit.oron_run_updates, 503);
  assert.equal(audit.oron_check_goals, 503);
  // Its Telegram status read is sent as POST, which the outbound fence cannot tell from a mutation.
  assert.equal(audit.oron_status, 503);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM keys WHERE key NOT LIKE 'migration:%' AND key<>'owner'"), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM records'), 0);
  await awaitDrain({ db, bucket }, { token: freeze.token, now, sleep });
});

test('provider callback: refused during a freeze before any provider call, with no Retry-After; afterwards the pending state follows its existing ten-minute expiry exactly', async t => {
  const { db, bucket } = host(true);
  await owner(db);
  let exchanges = 0;
  provider = () => { exchanges += 1; return Response.json({ error: 'invalid_grant' }, { status: 400 }); };
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });

  const start = async () => {
    const response = await call('/api/google/start', { method: 'POST', body: JSON.stringify({}) });
    assert.equal(response.status, 200);
    const state = new URL((await response.json() as { url: string }).url).searchParams.get('state')!;
    return `/api/google/callback?state=${encodeURIComponent(state)}&code=synthetic-code`;
  };
  const pending = async () => String(await db.prepare("SELECT value FROM keys WHERE key LIKE 'google-oauth:%'").first('value'));
  const callback = await start(), stored = await pending();

  const freeze = await beginFreeze(db, { now: Date.now(), drainMs: 5000 });
  const refused = await call(callback, { headers: { accept: 'text/html' } });
  assert.equal(refused.status, 503);
  assert.equal(refused.headers.get('retry-after'), null, 'nothing retries a provider redirect, so none is promised');
  assert.match(await refused.text(), /Start it again from Oron/);
  assert.equal(exchanges, 0, 'the one-time provider code was not spent');
  assert.equal(await pending(), stored, 'the pending state was not consumed');
  await awaitDrain({ db, bucket }, { token: freeze.token, now: () => Date.now(), sleep });
  await thaw(db, { token: freeze.token });

  // Inside the existing window the same callback is accepted as far as the provider exchange.
  t.mock.timers.tick(10 * 60 * 1000 - 1000);
  const replay = await call(callback);
  assert.equal(exchanges, 1, 'the unconsumed state was still valid one second before its expiry');
  assert.notEqual(replay.status, 503);
  // Past the window the existing refusal applies, unchanged, and no exchange is attempted.
  const second = await start();
  t.mock.timers.tick(10 * 60 * 1000 + 1);
  const expired = await call(second);
  assert.equal(expired.status, 400);
  assert.match(JSON.stringify(await expired.json()), /The Google connection expired\. Please connect again\./);
  assert.equal(exchanges, 1);
  assert.deepEqual(await listAdmissions(db), []);
});

test('a route whose first act is a mutating provider call: dispatched under an admission when running, and not dispatched at all during a freeze', async () => {
  const { db, bucket } = host(true);
  await owner(db);
  const admittedAtDispatch: number[] = [];
  provider = async request => { if (request.method !== 'GET') admittedAtDispatch.push((await listAdmissions(db)).length); return Response.json({ ok: true, result: { url: 'https://synthetic-relay.chatgpt.site/api/telegram/webhook', pending_update_count: 0 } }); };
  // Registering the Telegram webhook calls the provider before it touches storage.
  outbound.length = 0;
  const running = await call('/api/service/telegram-setup', { method: 'POST', body: '{}' });
  const sent = outbound.filter(request => request.method !== 'GET');
  assert.ok(sent.some(request => /\/setWebhook$/.test(request.url)), `the route dispatched to the provider (status ${running.status})`);
  assert.ok(admittedAtDispatch.length > 0 && admittedAtDispatch.every(count => count === 1), 'every mutating dispatch happened with the request admission already stored');
  await settled();
  assert.deepEqual(await listAdmissions(db), []);

  const freeze = await beginFreeze(db, { now: now(), drainMs: 5000 });
  outbound.length = 0;
  const refused = await call('/api/service/telegram-setup', { method: 'POST', body: '{}' });
  assert.equal(refused.status, 503);
  assert.equal(refused.headers.get('retry-after'), '30');
  assert.deepEqual(outbound, [], 'zero outbound dispatch during the freeze');
  // Other mutating entrypoints, same observation.
  assert.equal((await call('/api/scheduler/tick', { method: 'POST', headers: scheduler.tickHeaders(SCHEDULER_SECRET), body: '{}' })).status, 503);
  assert.equal((await telegram(update(7101))).status, 503);
  assert.equal((await rpc('tools/call', { name: 'oron_run_updates', arguments: {} })).status, 503);
  assert.deepEqual((outbound as Outbound[]).filter(request => request.method !== 'GET'), []);
  const drained = await awaitDrain({ db, bucket }, { token: freeze.token, now, sleep });
  assert.deepEqual(await confirmQuiescent({ db, bucket }, { epoch: freeze.epoch, now: now() }), drained);
});

test('fence off: the outbound wrapper, once installed, passes every request straight through', async () => {
  const { db } = host(false);
  await owner(db);
  await beginFreeze(db, { now: now(), drainMs: 1000 });
  provider = () => Response.json({ ok: true, result: {} });
  outbound.length = 0;
  await call('/api/service/telegram-setup', { method: 'POST', body: '{}' });
  assert.ok(outbound.some(request => request.method === 'POST' && /\/setWebhook$/.test(request.url)));
  assert.equal(await migrationRows(db), 2, 'only the freeze and its epoch; no admission was ever written');
});

test('a database reached over fetch (every statement a POST): with the host-private transport, reads and freeze maintenance stay open during a freeze while database writes and provider POSTs stay refused', async () => {
  const { bucket } = host(true), sql = createFetchSqlStore();
  sqlServer = sql.serve;
  // The store is opened the way the host opens it: the client is handed the host's own transport.
  const db = createLibsqlD1(sql.port(hostPrivateTransport()));
  slots.__oronCutoverEnv.DB = db;
  await db.exec(FIXTURE_SCHEMA.replaceAll('--> statement-breakpoint', ''));
  await owner(db);
  provider = () => Response.json({ ok: true, result: { url: 'https://synthetic-relay.chatgpt.site/api/telegram/webhook', pending_update_count: 0 } });

  // Running: the routes work on this store, and a provider POST is dispatched.
  const running = await call('/api/scheduler/tick', { method: 'POST', headers: scheduler.tickHeaders(SCHEDULER_SECRET), body: '{}' });
  assert.equal(running.status, 200, await running.clone().text());
  outbound.length = 0;
  await call('/api/service/telegram-setup', { method: 'POST', body: '{}' });
  assert.ok(outbound.some(request => request.method === 'POST' && /\/setWebhook$/.test(request.url)));
  await settled();
  assert.deepEqual(await listAdmissions(db), []);

  const freeze = await beginFreeze(db, { now: now(), drainMs: 5000 });
  outbound.length = 0;
  const before = sql.requests;
  // Reads through the real routes: each is a POST to the SQL endpoint and none is taken for a provider mutation.
  assert.equal((await call('/api/metrics')).status, 200);
  assert.equal((await call('/api/privacy-revision')).status, 200);
  assert.equal((await call('/api/goals')).status, 200);
  assert.equal((await rpc('tools/list')).status, 200);
  assert.ok(sql.requests > before, 'the reads reached the database');
  // Maintenance on the unfenced binding: freeze status, the drain, the quiescence proof and the restore-gate read.
  const drained = await awaitDrain({ db, bucket }, { token: freeze.token, now, sleep });
  assert.deepEqual(await confirmQuiescent({ db, bucket }, { epoch: freeze.epoch, now: now() }), drained);
  await assert.rejects(assertRestoreVerified({ db, bucket }, 'd'.repeat(64)), (error: unknown) => error instanceof MigrationError && error.code === 'not_verified');
  // Writes and provider POSTs are refused exactly as on a binding.
  const keys = await count(db, "SELECT COUNT(*) AS total FROM keys WHERE key NOT LIKE 'migration:%'");
  for (const refused of [
    await call('/api/scheduler/tick', { method: 'POST', headers: scheduler.tickHeaders(SCHEDULER_SECRET), body: '{}' }),
    await call('/api/google/start', { method: 'POST', body: '{}' }),
    await telegram(update(7201)),
    await call('/api/service/telegram-setup', { method: 'POST', body: '{}' }),
    await rpc('tools/call', { name: 'oron_run_updates', arguments: {} }),
  ]) { assert.equal(refused.status, 503); assert.equal(refused.headers.get('retry-after'), '30'); }
  assert.equal((await call('/api/scheduler/tick', { method: 'POST', headers: { authorization: 'Oron-HMAC ' + '0'.repeat(64) }, body: '{}' })).status, 401);
  assert.deepEqual((outbound as Outbound[]).filter(request => request.method !== 'GET'), [], 'no provider POST was dispatched');
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM keys WHERE key NOT LIKE 'migration:%'"), keys);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM telegram_updates'), 0);
  assert.deepEqual(await confirmQuiescent({ db, bucket }, { epoch: freeze.epoch, now: now() }), drained);
  await thaw(db, { token: freeze.token });
  assert.equal((await call('/api/scheduler/tick', { method: 'POST', headers: scheduler.tickHeaders(SCHEDULER_SECRET), body: '{}' })).status, 200);
  sqlServer = null;
});

test('control: the same store resolving the global fetch is misclassified during a freeze, which is why the host hands its storage client a private transport', async () => {
  const { bucket } = host(true), sql = createFetchSqlStore();
  sqlServer = sql.serve;
  const db = createLibsqlD1(sql.port(((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init)) as typeof fetch));
  slots.__oronCutoverEnv.DB = db;
  await db.exec(FIXTURE_SCHEMA.replaceAll('--> statement-breakpoint', ''));
  await owner(db);
  assert.equal((await call('/api/metrics')).status, 200);
  // The freeze row has to be written on the engine directly: through the wrapped fetch even that is refused once frozen.
  // Through the wrapped fetch even the freeze's own read-back is refused once the row is in.
  await assert.rejects(beginFreeze(db, { now: now(), drainMs: 5000 }), /paused/);
  assert.notEqual((await call('/api/metrics')).status, 200, 'a frozen read travels as POST and is refused');
  await assert.rejects(listAdmissions(db), /paused/);
  void bucket;
  sqlServer = null;
});

test('the libSQL web client uses the transport it is given and never the global fetch', async () => {
  const { createClient } = await import('@libsql/client/web');
  const seen: Array<[string, string]> = [];
  const transport = (async (input: RequestInfo | URL, init?: RequestInit) => { const request = input instanceof Request ? input : new Request(input, init); seen.push([request.method, new URL(request.url).pathname]); return new Response('unavailable', { status: 503 }); }) as typeof fetch;
  outbound.length = 0;
  const client = createClient({ url: 'https://synthetic-sql.example.test', authToken: 'synthetic-database-token', intMode: 'number', fetch: transport });
  await assert.rejects(client.execute('SELECT 1'));
  assert.ok(seen.length > 0 && seen.every(([method, path]) => method === 'POST' && /^\/v[23]\/pipeline$/.test(path)), JSON.stringify(seen));
  assert.deepEqual(outbound, [], 'the global fetch was not used');
  client.close();
});
