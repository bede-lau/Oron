import test from 'node:test';
import assert from 'node:assert/strict';
import { readBlueskyAccount, BlueskyWatchError } from '../lib/oron/bluesky-watch.ts';
import { parseSpecialWatchRequest } from '../lib/oron/special-watch-requests.ts';

const DID = 'did:plc:fgxcknpm4lhmzizgyqq73bo6';
const HANDLE = 'nasa.bsky.social';
const ALLOW_ROBOTS = 'User-agent: *\nAllow: /\n';
const DENY_ROBOTS = 'User-agent: *\nDisallow: /\n';
const profile = (extras: Record<string, unknown> = {}) => ({ did: DID, handle: HANDLE, ...extras });
const post = (rkey: string, text: string, extras: Record<string, unknown> = {}) => ({
  post: {
    uri: `at://${DID}/app.bsky.feed.post/${rkey}`,
    author: { did: DID, handle: HANDLE },
    record: { text, createdAt: '2026-10-29T23:43:19.370Z', ...extras },
  },
});

function replies(responses: Response[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push({ url, init });
    const response = responses.shift();
    if (!response) throw new Error(`Unexpected request: ${url}`);
    return response;
  };
  return { calls, fetcher };
}
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });
const robots = (text = ALLOW_ROBOTS) => new Response(text, { headers: { 'content-type': 'text/plain' } });

test('reads an exact public profile by handle and a bounded DID-bound feed without replies or reposts', async () => {
  const fixture = replies([
    robots(), json(profile()), robots(), json({ feed: [
      post('3kabc', 'Hello\n  Bluesky\u0000 world'),
      post('3kreply', 'reply', { reply: { parent: {}, root: {} } }),
      { ...post('3krepost', 'repost'), reason: { $type: 'app.bsky.feed.defs#reasonRepost' } },
    ] }),
  ]);
  const snapshot = await readBlueskyAccount(HANDLE.toUpperCase(), undefined, fixture.fetcher, () => 1234);
  assert.equal(snapshot.platform, 'bsky.app');
  assert.deepEqual(snapshot.account, { handle: HANDLE, did: DID, url: `https://bsky.app/profile/${DID}` });
  assert.equal(snapshot.checkedAt, 1234);
  assert.deepEqual(snapshot.items.map(item => item.id), [`at://${DID}/app.bsky.feed.post/3kabc`]);
  assert.equal(snapshot.items[0]?.summary, 'Hello Bluesky world');
  assert.equal(snapshot.items[0]?.url, `https://bsky.app/profile/${DID}/post/3kabc`);
  assert.equal(snapshot.items[0]?.createdAt, '2026-10-29T23:43:19.370Z');
  assert.match(snapshot.coverage, /at most 20 recent feed items/u);
  assert.deepEqual(fixture.calls.map(call => new URL(call.url).pathname), [
    '/robots.txt', '/xrpc/app.bsky.actor.getProfile', '/robots.txt', '/xrpc/app.bsky.feed.getAuthorFeed',
  ]);
  for (const call of fixture.calls) {
    const url = new URL(call.url);
    assert.equal(url.origin, 'https://public.api.bsky.app');
    assert.equal(call.init?.method, 'GET');
    assert.equal(call.init?.redirect, 'manual');
    assert.equal(new Headers(call.init?.headers).get('authorization'), null);
    assert.equal(new Headers(call.init?.headers).get('cookie'), null);
  }
  assert.equal(new URL(fixture.calls[1]!.url).searchParams.get('actor'), HANDLE);
  const feed = new URL(fixture.calls[3]!.url);
  assert.equal(feed.searchParams.get('actor'), DID);
  assert.equal(feed.searchParams.get('limit'), '20');
  assert.equal(feed.searchParams.get('filter'), 'posts_no_replies');
});

test('uses the saved DID to stop if the same handle later resolves to a different account', async () => {
  const fixture = replies([robots(), json(profile({ did: 'did:plc:zg75yq5hclrydiol3hp77b46' }))]);
  await assert.rejects(readBlueskyAccount(HANDLE, DID, fixture.fetcher), error => error instanceof BlueskyWatchError && error.status === 409 && error.code === 'account_changed');
  assert.equal(fixture.calls.length, 2);
});

test('a DID actor must resolve to that exact DID before the feed is requested', async () => {
  const requestedDid = 'did:plc:zg75yq5hclrydiol3hp77b46';
  const fixture = replies([robots(), json(profile())]);
  await assert.rejects(readBlueskyAccount(requestedDid, undefined, fixture.fetcher), error => error instanceof BlueskyWatchError && error.status === 503 && error.code === 'invalid_response');
  assert.equal(fixture.calls.length, 2);
  assert.equal(new URL(fixture.calls[1]!.url).searchParams.get('actor'), requestedDid);
});

test('stops at robots denial before resolving an account', async () => {
  const fixture = replies([robots(DENY_ROBOTS)]);
  await assert.rejects(readBlueskyAccount(HANDLE, undefined, fixture.fetcher), error => error instanceof BlueskyWatchError && error.status === 403 && error.code === 'robots_denied');
  assert.equal(fixture.calls.length, 1);
});

test('refuses redirects, rate limits, non-JSON responses, and oversized response bodies', async t => {
  await t.test('redirect', async () => {
    const fixture = replies([robots(), new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data/' } })]);
    await assert.rejects(readBlueskyAccount(HANDLE, undefined, fixture.fetcher), error => error instanceof BlueskyWatchError && error.code === 'redirect_refused');
  });
  await t.test('rate limit', async () => {
    const fixture = replies([robots(), json(profile()), robots(), json({}, 429)]);
    await assert.rejects(readBlueskyAccount(HANDLE, undefined, fixture.fetcher), error => error instanceof BlueskyWatchError && error.status === 429);
  });
  await t.test('non-JSON', async () => {
    const fixture = replies([robots(), new Response('verification page', { headers: { 'content-type': 'text/html' } })]);
    await assert.rejects(readBlueskyAccount(HANDLE, undefined, fixture.fetcher), error => error instanceof BlueskyWatchError && error.code === 'invalid_response');
  });
  await t.test('oversized', async () => {
    const fixture = replies([robots(), new Response(' '.repeat(750_001), { headers: { 'content-type': 'application/json', 'content-length': '750001' } })]);
    await assert.rejects(readBlueskyAccount(HANDLE, undefined, fixture.fetcher), error => error instanceof BlueskyWatchError && error.code === 'response_too_large');
  });
});

test('validates exact handles and rejects untrusted feed identities before using a permalink', async t => {
  await t.test('invalid handle causes no request', async () => {
    let calls = 0;
    const fetcher: typeof fetch = async () => { calls++; return new Response(); };
    await assert.rejects(readBlueskyAccount('https://bsky.app/profile/nasa.bsky.social', undefined, fetcher), error => error instanceof BlueskyWatchError && error.status === 400);
    assert.equal(calls, 0);
  });
  await t.test('unexpected author DID is rejected', async () => {
    const fixture = replies([robots(), json(profile()), robots(), json({ feed: [
      { post: { uri: `at://${DID}/app.bsky.feed.post/3kabc`, author: { did: 'did:plc:zg75yq5hclrydiol3hp77b46' }, record: { text: 'wrong owner' } } },
    ] })]);
    await assert.rejects(readBlueskyAccount(HANDLE, undefined, fixture.fetcher), error => error instanceof BlueskyWatchError && error.code === 'invalid_response');
  });
});

test('Bluesky watch proposals require one exact handle or profile URL and respect explicit cadence', () => {
  assert.deepEqual(parseSpecialWatchRequest(`Watch @${HANDLE} every day.`), { condition: 'bluesky_account', username: HANDLE, intervalMinutes: 1440 });
  assert.deepEqual(parseSpecialWatchRequest(`Monitor https://bsky.app/profile/${HANDLE} hourly.`), { condition: 'bluesky_account', username: HANDLE, intervalMinutes: 60 });
  assert.throws(() => parseSpecialWatchRequest(`Watch @${HANDLE} and @alice.example every day.`), /one Bluesky account/u);
  assert.throws(() => parseSpecialWatchRequest(`Watch @${HANDLE} at https://bsky.app/profile/alice.example.`), /do not match/u);
  assert.throws(() => parseSpecialWatchRequest('Watch https://bsky.app/profile/nasa.bsky.social/post/3kabc every day.'), /exact Bluesky profile link/u);
});
