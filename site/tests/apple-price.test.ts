import test from 'node:test';
import assert from 'node:assert/strict';
import { appleProductId, readApplePrice } from '../lib/oron/apple-price.ts';

const link = 'https://apps.apple.com/gb/app/sample-app/id123456';
const result = (overrides: Record<string, unknown> = {}) => ({ resultCount: 1, results: [{ trackId: 123456, trackName: 'Study app', kind: 'software', currency: 'GBP', price: 1.99, ...overrides }] });
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json; charset=utf-8' } });

test('App Store links require a direct GB app and stable product ID', () => {
  assert.equal(appleProductId(link), '123456');
  assert.equal(appleProductId('https://apps.apple.com/gb/app/id123456'), '123456');
  for (const url of [
    'http://apps.apple.com/gb/app/id123456', 'https://apps.apple.com:443/gb/app/id123456',
    'https://user:pass@apps.apple.com/gb/app/id123456', 'https://apps.apple.com.evil.test/gb/app/id123456',
    'https://apps.apple.com/us/app/id123456', 'https://apps.apple.com/gb/book/id123456',
    'https://apps.apple.com/gb/app/id0123', 'https://apps.apple.com/gb/app/id123456?token=secret',
    'https://apps.apple.com/gb/app/id123456#reviews', 'https://apps.apple.com/gb/app/id9007199254740992',
  ]) assert.throws(() => appleProductId(url), /App Store/);
});

test('exactly one GB app lookup returns integer pence and a non-tracking source link', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async (input, init) => {
    calls++;
    const url = new URL(String(input));
    assert.equal(url.origin + url.pathname, 'https://itunes.apple.com/lookup');
    assert.equal(url.searchParams.get('id'), '123456');
    assert.equal(url.searchParams.get('country'), 'gb');
    assert.equal([...url.searchParams].length, 2);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('authorization'), null);
    return json(result());
  };
  const snapshot = await readApplePrice(link, fetcher);
  assert.equal(calls, 1);
  assert.equal(snapshot.productId, '123456');
  assert.equal(snapshot.title, 'Study app');
  assert.equal(snapshot.pricePence, 199);
  assert.equal(snapshot.currency, 'GBP');
  assert.equal(snapshot.sourceUrl, 'https://apps.apple.com/gb/app/id123456');
  assert.ok(snapshot.checkedAt <= Date.now() && snapshot.checkedAt > Date.now() - 10_000);
  assert.equal((await readApplePrice(link, async () => json(result({price: 0.29})))).pricePence, 29);
  assert.equal((await readApplePrice(link, async () => json(result({price: 0})))).pricePence, 0);
});

test('unavailable, mismatched, ambiguous, invalid and non-GBP prices fail closed', async () => {
  for (const bad of [
    {resultCount: 0, results: []}, {resultCount: 2, results: [result().results[0], result().results[0]]},
    result({trackId: 123457}), result({currency: 'USD'}), result({kind: 'ebook'}),
    result({price: null}), result({price: '1.99'}), result({price: -1}), result({price: 1.999}), result({price: 1.999999999999}),
    result({price: 1e20}), result({trackName: '  '}), result({trackName: 'Unsafe\nheading'}),
  ]) await assert.rejects(readApplePrice(link, async () => json(bad)), /Apple/);
});

test('redirects, non-JSON, oversized and network errors cannot become a price', async () => {
  let attempts = 0;
  await assert.rejects(readApplePrice(link, async () => { attempts++; return new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/' } }); }), /HTTP 302/);
  assert.equal(attempts, 1);
  await assert.rejects(readApplePrice(link, async () => new Response('not json', {headers: {'content-type': 'text/html'}})), /not JSON/);
  await assert.rejects(readApplePrice(link, async () => new Response('{', {headers: {'content-type': 'application/json'}})), /could not be read/);
  await assert.rejects(readApplePrice(link, async () => new Response('x'.repeat(256_001), {headers: {'content-type': 'application/json'}})), /too large/);
  await assert.rejects(readApplePrice(link, async () => { throw new Error('PRIVATE_SECRET in transport'); }), error => error instanceof Error && error.message === 'The Apple price service is unavailable.');
});

test('Apple JSON sent as text/javascript is parsed as data, never executed', async () => {
  const snapshot = await readApplePrice(link, async () => new Response(JSON.stringify(result()), {headers: {'content-type': 'text/javascript; charset=utf-8'}}));
  assert.equal(snapshot.pricePence, 199);
  await assert.rejects(readApplePrice(link, async () => new Response('callback({})', {headers: {'content-type': 'text/javascript'}})), /could not be read/);
});
