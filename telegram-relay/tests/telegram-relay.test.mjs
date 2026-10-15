import test from 'node:test';
import assert from 'node:assert/strict';
import { relayTelegram } from '../lib/telegram-relay.mjs';
const origin = 'https://relay.example';
const path = '/api/telegram/webhook';
const env = { TELEGRAM_RELAY_SECRET: 'private-secret', ORON_SERVICE_ACCESS: 'private-access' };
const request = (body = { update_id: 1 }, headers = {}, url = origin + path) => new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': env.TELEGRAM_RELAY_SECRET, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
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
