// Handler, lease and derivation checks that need no server.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { derive, VENDORED_SHA256 } from '../scripts/derive-core.mjs';
import { createHandler } from '../lib/handler.mjs';
import { LEASE_PREFIX, LEASE_TTL_MS, sqlLeases } from '../lib/leases.mjs';
import { readerConfig } from '../lib/binding.mjs';
import { createReader } from '../lib/core.mjs';
import { parseTarget } from '../../social-media-service/index.mjs';
import { TOKEN } from './fixtures.mjs';

function store() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  return { sqlite, db: { prepare: sql => ({ bind: (...values) => ({ run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) }) }) } };
}
const rows = sqlite => sqlite.prepare("SELECT key FROM keys WHERE key LIKE 'social-reader:lease:%' ORDER BY key").all().map(row => row.key);

test('the vendored service is the pinned source and the core is its exact derivation', () => {
  assert.equal(VENDORED_SHA256, '741f3e8c02b5afc6e3376b636c38629c52140b90dcee6bf437a04f241dd34248');
  assert.equal(readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8'), derive());
  const tree = execFileSync('git', ['rev-parse', 'HEAD:social-media-service'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' }).trim();
  assert.equal(tree, 'ecb453332324399b09fbfa1775a13284ea6f2f4f');
  // Same link rules as the Railway service.
  const reader = createReader({ fetch: () => { throw Error('no fetch'); }, ffmpeg: '/nonexistent', ffprobe: '/nonexistent' });
  for (const raw of ['https://www.instagram.com/reel/SYNTH123/', 'https://x.com/a/status/1234567', 'http://www.reddit.com/r/a/comments/abcd/', 'https://user@www.reddit.com/r/a/comments/abcd/', 'https://www.reddit.com:8443/r/a/comments/abcd/', 'https://evil.invalid/', 'https://youtu.be/abcdefghijk', 7, 'x'.repeat(901)]) assert.deepEqual(reader.parseTarget(raw), parseTarget(raw));
});

test('two slots: a third acquire is refused, a release frees one, and only the holder can release', async () => {
  const { sqlite, db } = store();
  let now = 1_000_000;
  const a = sqlLeases(db, { now: () => now }), b = sqlLeases(db, { now: () => now });
  const first = await a.acquire(), second = await b.acquire();
  assert.ok(first && second);
  assert.equal(await a.acquire(), null);
  assert.equal(await b.acquire(), null);
  assert.deepEqual(rows(sqlite), [LEASE_PREFIX + 0, LEASE_PREFIX + 1]);
  await first();
  const third = await b.acquire();
  assert.ok(third);
  await first();
  assert.equal(rows(sqlite).length, 2, 'a repeated release does not free the successor');
  assert.equal(await a.acquire(), null);
  await second(); await third();
  assert.deepEqual(rows(sqlite), []);
});

test('expiry: a crashed holder blocks until the lease expires, then exactly one caller takes the slot', async () => {
  const { sqlite, db } = store();
  let now = 5_000_000;
  const leases = sqlLeases(db, { now: () => now });
  const crashedOne = await leases.acquire(), crashedTwo = await leases.acquire();
  now += LEASE_TTL_MS - 1;
  assert.equal(await leases.acquire(), null, 'not before the expiry');
  now += 1;
  const taken = await Promise.all(Array.from({ length: 8 }, () => sqlLeases(db, { now: () => now }).acquire()));
  assert.equal(taken.filter(Boolean).length, 2, 'eight concurrent callers, two slots');
  // The crashed holders coming back late cannot remove the new holders.
  await crashedOne(); await crashedTwo();
  assert.equal(rows(sqlite).length, 2);
});

test('handler: order, bounds, deadline and lease release', async () => {
  const { sqlite, db } = store();
  const calls = [];
  const reader = { parseTarget, evidence: async (target, signal) => { calls.push(target.platform); if (target.id === 'slow1') await new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('aborted')))); return { platform: target.platform }; } };
  const handle = createHandler({ secret: TOKEN, reader, leases: sqlLeases(db), deadlineMs: 200 });
  const post = (body, headers = { authorization: 'Bearer ' + TOKEN }, path = '/v1/read') => handle(new Request('https://reader.invalid' + path, { method: 'POST', headers, body }));
  const status = async promise => { const response = await promise; return [response.status, await response.json()]; };
  assert.deepEqual(await status(handle(new Request('https://reader.invalid/healthz'))), [200, { service: 'oron-social-media', ready: true }]);
  assert.deepEqual(await status(handle(new Request('https://reader.invalid/v1/read'))), [404, { error: 'route' }]);
  assert.deepEqual(await status(post('{}', undefined, '/v1/read?x=1')), [404, { error: 'route' }]);
  for (const authorization of [undefined, 'Bearer ' + TOKEN.slice(0, -1), 'Bearer ' + TOKEN + 'x', 'bearer ' + TOKEN, TOKEN]) assert.deepEqual(await status(post('{}', authorization ? { authorization } : {})), [401, { error: 'auth' }]);
  assert.deepEqual(await status(post('x'.repeat(2049))), [413, { error: 'size' }]);
  assert.deepEqual(await status(post(JSON.stringify({ url: 'https://www.reddit.com/r/a/comments/abcd/', pad: 'x'.repeat(1990) }).slice(0, 2048))), [400, { error: 'link' }]);
  assert.deepEqual(await status(post('{"url":"https://evil.invalid/"}')), [400, { error: 'link' }]);
  assert.deepEqual(await status(post('{"url":"https://www.reddit.com/r/a/comments/abcd/"}')), [200, { platform: 'reddit' }]);
  const started = Date.now();
  assert.deepEqual(await status(post('{"url":"https://www.reddit.com/r/a/comments/slow1/"}')), [502, { error: 'source-unavailable' }]);
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(rows(sqlite), [], 'every outcome released its lease');
  // Busy is decided before the body is read, as on Railway.
  const held = [await sqlLeases(db).acquire(), await sqlLeases(db).acquire()];
  assert.deepEqual(await status(post('x'.repeat(5000))), [429, { error: 'busy' }]);
  assert.deepEqual(await status(post('{}', {})), [401, { error: 'auth' }], 'authentication comes before busy');
  for (const release of held) await release();
  // A short secret, or no store, never serves.
  const closed = createHandler({ secret: 'short', reader, leases: sqlLeases(db) });
  assert.equal((await closed(new Request('https://reader.invalid/healthz'))).status, 503);
  assert.equal((await closed(new Request('https://reader.invalid/v1/read', { method: 'POST', headers: { authorization: 'Bearer short' }, body: '{}' }))).status, 401);
  const storeless = createHandler({ secret: TOKEN, reader, leases: null });
  assert.equal((await storeless(new Request('https://reader.invalid/healthz'))).status, 503);
  assert.equal((await storeless(new Request('https://reader.invalid/v1/read', { method: 'POST', headers: { authorization: 'Bearer ' + TOKEN }, body: '{}' }))).status, 503);
  const broken = createHandler({ secret: TOKEN, reader, leases: { acquire: async () => { throw Error('store down'); } } });
  assert.equal((await broken(new Request('https://reader.invalid/v1/read', { method: 'POST', headers: { authorization: 'Bearer ' + TOKEN }, body: '{}' }))).status, 503);
  assert.equal(calls.filter(name => name === 'reddit').length, 2);
});

test('approved configuration only', () => {
  const ok = { ORON_SOCIAL_READER: 'vercel', ORON_SOCIAL_SERVICE_TOKEN: TOKEN, ORON_SOCIAL_FFMPEG_PATH: '/var/task/bin/ffmpeg', ORON_SOCIAL_FFPROBE_PATH: '/var/task/bin/ffprobe' };
  assert.ok(readerConfig(ok));
  for (const change of [{ ORON_SOCIAL_READER: undefined }, { ORON_SOCIAL_READER: 'true' }, { ORON_SOCIAL_SERVICE_TOKEN: TOKEN.slice(0, 31) }, { ORON_SOCIAL_FFMPEG_PATH: 'ffmpeg' }, { ORON_SOCIAL_FFPROBE_PATH: undefined }]) assert.equal(readerConfig({ ...ok, ...change }), null);
});
