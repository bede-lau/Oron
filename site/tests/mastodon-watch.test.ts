import test from 'node:test';
import assert from 'node:assert/strict';
import { readMastodonAccount, MastodonWatchError } from '../lib/oron/mastodon-watch.ts';
import { parseSpecialWatchRequest } from '../lib/oron/special-watch-requests.ts';

const ALLOWED_ROBOTS = [
  '# Mastodon crawler policy fixture',
  'User-agent: GPTBot',
  'Disallow: /',
  '',
  'User-agent: *',
  'Disallow: /media_proxy/',
  'Disallow: /interact/',
  'Disallow: /api/v1/instance/domain_blocks',
  '',
].join('\n');
const DENY_ALL_ROBOTS = 'User-agent: *\nDisallow: /\n';

function account(username = 'nasa', extras: Record<string, unknown> = {}) {
  return { id: '17', acct: username, url: `https://mastodon.social/@${username}`, locked: false, indexable: true, ...extras };
}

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

function json(value: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...extra } });
}

test('reads one exact local account and only its public statuses through fixed manual-redirect endpoints', async () => {
  const fixture = replies([
    new Response(ALLOWED_ROBOTS, { headers: { 'content-type': 'text/plain' } }),
    json({ accounts: [account('other'), account('nasa'), account('nasa', { id: '19', url: 'https://remote.example/@nasa' })] }),
    new Response(ALLOWED_ROBOTS, { headers: { 'content-type': 'text/plain' } }),
    json(account('nasa')),
    new Response(ALLOWED_ROBOTS, { headers: { 'content-type': 'text/plain' } }),
    json([
      { id: '991', created_at: '2026-10-29T23:43:19.370Z', url: 'https://mastodon.social/@nasa/991', visibility: 'public', content: '<p>Hello &amp; <strong>world</strong></p><script>discard()</script>' },
      { id: '992', created_at: '2026-10-29T23:00:00Z', url: 'https://mastodon.social/@nasa/992', visibility: 'unlisted', content: '<p>do not include</p>' },
      { id: '993', created_at: '2026-10-29T22:00:00Z', url: 'https://mastodon.social/@nasa/993', visibility: 'public', reblog: { id: 'x' }, content: '<p>boost</p>' },
      { id: '994', created_at: 'not-a-date', url: 'https://evil.example/@nasa/994', visibility: 'public', content: '<p>Second status</p>' },
    ]),
  ]);
  const snapshot = await readMastodonAccount('NASA', fixture.fetcher, () => 1234);
  assert.equal(snapshot.platform, 'mastodon.social');
  assert.deepEqual(snapshot.account, { handle: '@nasa@mastodon.social', url: 'https://mastodon.social/@nasa' });
  assert.equal(snapshot.checkedAt, 1234);
  assert.deepEqual(snapshot.items.map(item => item.id), ['991', '994']);
  assert.equal(snapshot.items[0].summary, 'Hello & world');
  assert.equal(snapshot.items[0].createdAt, '2026-10-29T23:43:19.370Z');
  assert.equal(snapshot.items[0].url, 'https://mastodon.social/@nasa/991');
  assert.equal(snapshot.items[1].createdAt, null, 'an unknown timestamp stays unknown');
  assert.equal(snapshot.items[1].url, 'https://mastodon.social/@nasa/994', 'an untrusted permalink host is discarded');
  assert.ok(/not a full archive/u.test(snapshot.coverage));
  assert.deepEqual(fixture.calls.map(call => new URL(call.url).pathname), [
    '/robots.txt', '/api/v2/search', '/robots.txt', '/api/v1/accounts/17', '/robots.txt', '/api/v1/accounts/17/statuses',
  ]);
  for (const call of fixture.calls) {
    const url = new URL(call.url);
    assert.equal(url.origin, 'https://mastodon.social');
    assert.equal(call.init?.method, 'GET');
    assert.equal(call.init?.redirect, 'manual');
    assert.equal(new Headers(call.init?.headers).get('authorization'), null);
    assert.equal(new Headers(call.init?.headers).get('cookie'), null);
  }
  const search = new URL(fixture.calls[1].url);
  assert.deepEqual([...search.searchParams.entries()], [['q', 'nasa'], ['type', 'accounts'], ['limit', '5']]);
  const statuses = new URL(fixture.calls[5].url);
  assert.deepEqual([...statuses.searchParams.entries()], [['limit', '12'], ['exclude_replies', 'true'], ['exclude_reblogs', 'true']]);
});

test('checks robots on every endpoint and stops before account lookup when the instance disallows it', async () => {
  const fixture = replies([new Response(DENY_ALL_ROBOTS, { headers: { 'content-type': 'text/plain' } })]);
  await assert.rejects(readMastodonAccount('nasa', fixture.fetcher), error => error instanceof MastodonWatchError && error.status === 403 && error.code === 'robots_denied');
  assert.equal(fixture.calls.length, 1);
  assert.equal(new URL(fixture.calls[0].url).pathname, '/robots.txt');
});

test('rejects remote, ambiguous, locked, and non-indexable accounts without reading statuses', async t => {
  const cases = [
    { name: 'remote-only result', rows: [account('nasa', { url: 'https://remote.example/@nasa' })], status: 404 },
    { name: 'ambiguous exact local matches', rows: [account(), account('nasa', { id: '18' })], status: 409 },
    { name: 'locked account', rows: [account('nasa', { locked: true })], status: 403 },
    { name: 'non-indexable account', rows: [account('nasa', { indexable: false })], status: 403 },
  ];
  for (const item of cases) await t.test(item.name, async () => {
    const fixture = replies([
      new Response(ALLOWED_ROBOTS, { headers: { 'content-type': 'text/plain' } }),
      json({ accounts: item.rows }),
    ]);
    await assert.rejects(readMastodonAccount('nasa', fixture.fetcher), error => error instanceof MastodonWatchError && error.status === item.status);
    assert.equal(fixture.calls.length, 2);
  });
});

test('refuses redirects, rate limits, invalid JSON, and oversized responses without accepting a new snapshot', async t => {
  await t.test('redirect', async () => {
    const fixture = replies([
      new Response(ALLOWED_ROBOTS, { headers: { 'content-type': 'text/plain' } }),
      new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data/' } }),
    ]);
    await assert.rejects(readMastodonAccount('nasa', fixture.fetcher), error => error instanceof MastodonWatchError && error.code === 'redirect_refused');
    assert.equal(fixture.calls.length, 2);
  });
  await t.test('rate limit', async () => {
    const fixture = replies([
      new Response(ALLOWED_ROBOTS, { headers: { 'content-type': 'text/plain' } }),
      json([], 429, { 'retry-after': '60' }),
    ]);
    await assert.rejects(readMastodonAccount('nasa', fixture.fetcher), error => error instanceof MastodonWatchError && error.status === 429);
  });
  await t.test('non-json response', async () => {
    const fixture = replies([
      new Response(ALLOWED_ROBOTS, { headers: { 'content-type': 'text/plain' } }),
      new Response('challenge', { headers: { 'content-type': 'text/html' } }),
    ]);
    await assert.rejects(readMastodonAccount('nasa', fixture.fetcher), error => error instanceof MastodonWatchError && error.code === 'invalid_response');
  });
  await t.test('oversized response', async () => {
    const fixture = replies([
      new Response(ALLOWED_ROBOTS, { headers: { 'content-type': 'text/plain' } }),
      new Response(' '.repeat(750_001), { headers: { 'content-type': 'application/json', 'content-length': '750001' } }),
    ]);
    await assert.rejects(readMastodonAccount('nasa', fixture.fetcher), error => error instanceof MastodonWatchError && error.code === 'response_too_large');
  });
});

test('validates account handles before any network request', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => { calls++; return new Response(); };
  await assert.rejects(readMastodonAccount('nasa@evil.example', fetcher), error => error instanceof MastodonWatchError && error.status === 400);
  await assert.rejects(readMastodonAccount('https://mastodon.social/@nasa', fetcher), error => error instanceof MastodonWatchError && error.status === 400);
  assert.equal(calls, 0);
});

test('Mastodon watch parser requires one exact same-instance account identity', () => {
  assert.deepEqual(parseSpecialWatchRequest('Watch @NASA@mastodon.social every day.'), { condition: 'mastodon_account', username: 'nasa', intervalMinutes: 1440 });
  assert.throws(() => parseSpecialWatchRequest('Watch @alice@mastodon.social and @bob@mastodon.social.'), /one Mastodon account/u);
  assert.throws(() => parseSpecialWatchRequest('Watch @alice@mastodon.social at https://mastodon.social/@bob.'), /do not match/u);
  assert.throws(() => parseSpecialWatchRequest('Watch https://mastodon.other/@alice.'), /exact local profile links/u);
});
