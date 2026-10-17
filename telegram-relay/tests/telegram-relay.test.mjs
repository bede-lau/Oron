import test from 'node:test';
import assert from 'node:assert/strict';
import { relayTelegram } from '../lib/telegram-relay.mjs';
const origin = 'https://relay.example';
const path = '/api/telegram/webhook';
const env = { TELEGRAM_RELAY_SECRET: 'private-secret', ORON_SERVICE_ACCESS: 'private-access' };
const request = (body = { update_id: 1 }, headers = {}, url = origin + path) => new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': env.TELEGRAM_RELAY_SECRET, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
let relayPerformanceLogs = [];
const originalConsoleInfo = console.info;
console.info = (...args) => {
  if (args[0] === 'oron.telegram.relay.performance' && typeof args[1] === 'string') relayPerformanceLogs.push(args[1]);
  else originalConsoleInfo(...args);
};
const relayConsoleInfo = console.info;
const resetRelayPerformanceLogs = () => { relayPerformanceLogs = []; };
test('authenticates before contacting the fixed private target and strips untrusted headers', async () => {
  let calls = 0;
  const fetcher = async (url, init) => { calls++; assert.equal(url, 'https://oron-assistant-260929.bedelau59.chatgpt.site' + path); assert.equal(init.redirect, 'manual'); assert.equal(init.headers['OAI-Sites-Authorization'], 'Bearer private-access'); assert.equal(init.headers.Authorization, undefined); assert.equal(init.headers.cookie, undefined); return new Response('PRIVATE_DATA'); };
  assert.equal((await relayTelegram(request({}, { 'X-Telegram-Bot-Api-Secret-Token': 'wrong' }), env, fetcher)).status, 401);
  assert.equal(calls, 0);
  const result = await relayTelegram(request({ update_id: 2 }, { Authorization: 'CALLER', Cookie: 'CALLER' }), env, fetcher);
  assert.equal(result.status, 200); assert.equal(await result.text(), 'OK'); assert.equal(calls, 1);
});
test('rejects other routes, methods, query strings, malformed and oversized input without forwarding', async () => {
  const never = () => { throw new Error('must not forward'); };
  for (const [req, status] of [[new Request(origin + '/'), 404], [new Request(origin + path), 405], [request({}, {}, origin + path + '?target=evil'), 404], [request('broken'), 400], [request({}), 400], [request('x'.repeat(150001)), 413], [request({}, { 'Content-Type': 'text/plain' }), 415]]) assert.equal((await relayTelegram(req, env, never)).status, status);
});
test('waits for private processing and accepts a successful no-content result', async () => {
  let complete;
  const processing = new Promise(resolve => { complete = resolve; });
  let returned = false;
  const pending = relayTelegram(request(), env, async () => { await processing; return new Response(null, { status: 204 }); }).then(value => { returned = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(returned, false);
  complete();
  assert.equal((await pending).status, 200);
});
test('fails closed on missing secrets, upstream redirects/errors and transport failures without disclosing details', async () => {
  assert.equal((await relayTelegram(request(), {})).status, 503);
  for (const fetcher of [async () => new Response('PRIVATE_BODY', { status: 302, headers: { Location: 'https://private.invalid/secret' } }), async () => new Response('PRIVATE_BODY', { status: 401 }), async () => { throw new Error('PRIVATE_EXCEPTION'); }]) {
    const result = await relayTelegram(request(), env, fetcher); assert.equal(result.status, 503); assert.equal(await result.text(), 'Request unavailable.'); assert.equal(result.headers.get('location'), null);
  }
});

test('logs numeric ingress timing and valid Telegram message age after forwarding', async () => {
  resetRelayPerformanceLogs();
  const date = Math.floor(Date.now() / 1000) - 3;
  const update = { update_id: 23, message: { date, text: 'PRIVATE_MESSAGE' } };
  const ticks = [100, 120, 200, 240];
  const result = await relayTelegram(request(update), env, async () => new Response('PRIVATE_UPSTREAM_BODY'), () => ticks.shift());
  assert.equal(result.status, 200);
  assert.equal(relayPerformanceLogs.length, 1);
  const encoded = relayPerformanceLogs[0];
  const trace = JSON.parse(encoded);
  assert.deepEqual(Object.keys(trace).sort(), ['forwardMs', 'messageAgeAtRelayMs', 'messageAgeAtReturnMs', 'totalMs', 'upstreamOk'].sort());
  assert.deepEqual({ totalMs: trace.totalMs, forwardMs: trace.forwardMs, upstreamOk: trace.upstreamOk }, { totalMs: 140, forwardMs: 80, upstreamOk: 1 });
  assert.ok(trace.messageAgeAtRelayMs >= 2000 && trace.messageAgeAtRelayMs <= 4000);
  assert.ok(trace.messageAgeAtReturnMs >= trace.messageAgeAtRelayMs);
  assert.ok(Object.values(trace).every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0));
  assert.doesNotMatch(encoded, /PRIVATE_MESSAGE|PRIVATE_UPSTREAM_BODY|private-secret|private-access|relay\.example|telegram-relay/);
});

test('omits bad, future and stale message dates and emits only numeric upstream failure telemetry', async () => {
  for (const date of [undefined, '1700000000', Math.floor(Date.now() / 1000) + 30, Math.floor(Date.now() / 1000) - 31 * 24 * 60 * 60]) {
    resetRelayPerformanceLogs();
    const message = date === undefined ? { text: 'PRIVATE_MESSAGE' } : { date, text: 'PRIVATE_MESSAGE' };
    const result = await relayTelegram(request({ update_id: 24, message }), env, async () => new Response('PRIVATE_UPSTREAM_BODY', { status: 503 }), (() => { let now = 0; return () => now += 10; })());
    assert.equal(result.status, 503);
    assert.equal(relayPerformanceLogs.length, 1);
    const encoded = relayPerformanceLogs[0];
    const trace = JSON.parse(encoded);
    assert.deepEqual(Object.keys(trace).sort(), ['forwardMs', 'totalMs', 'upstreamOk'].sort());
    assert.equal(trace.upstreamOk, 0);
    assert.ok(Object.values(trace).every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0));
    assert.doesNotMatch(encoded, /PRIVATE_MESSAGE|PRIVATE_UPSTREAM_BODY|private-secret|private-access/);
  }
});

test('telemetry does not log invalid input or alter transport-failure responses', async () => {
  resetRelayPerformanceLogs();
  assert.equal((await relayTelegram(request({}, { 'X-Telegram-Bot-Api-Secret-Token': 'wrong' }), env, async () => { throw new Error('must not forward'); })).status, 401);
  assert.equal((await relayTelegram(request('broken'), env, async () => { throw new Error('must not forward'); })).status, 400);
  assert.equal(relayPerformanceLogs.length, 0);
  const result = await relayTelegram(request({ update_id: 25 }), env, async () => { throw new Error('PRIVATE_EXCEPTION'); });
  assert.equal(result.status, 503);
  assert.equal(await result.text(), 'Request unavailable.');
  assert.equal(relayPerformanceLogs.length, 0);
});

test('a telemetry logger failure cannot change a valid upstream response', async () => {
  console.info = () => { throw new Error('telemetry failure'); };
  try {
    const result = await relayTelegram(request({ update_id: 26 }), env, async () => new Response(null, { status: 204 }));
    assert.equal(result.status, 200);
    assert.equal(await result.text(), 'OK');
  } finally { console.info = relayConsoleInfo; }
});
