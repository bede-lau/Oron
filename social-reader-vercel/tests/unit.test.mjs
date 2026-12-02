// Handler, lease and derivation checks that need no server.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { derive, VENDORED_SHA256 } from '../scripts/derive-core.mjs';
import { createHandler } from '../lib/handler.mjs';
import { LEASE_SCHEMA, LEASE_TTL_MS, STORE_NOW, sqlLeases } from '../lib/leases.mjs';
import { hostedLeaseConfig } from '../lib/hosted-leases.mjs';
import { readerConfig } from '../lib/binding.mjs';
import { createReader } from '../lib/core.mjs';
import { parseTarget } from '../../social-media-service/index.mjs';
import { TOKEN } from './fixtures.mjs';

// The store's clock is a row the test moves, so expiry is exercised without waiting and without any caller clock.
const CLOCK = '(SELECT at FROM clock)';
function store() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(LEASE_SCHEMA + '; CREATE TABLE clock (at INTEGER NOT NULL); INSERT INTO clock VALUES (1000000)');
  const statements = [];
  const db = { prepare: sql => ({ bind: (...values) => ({ run: async () => { statements.push({ sql, values }); return { meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }; } }) }) };
  return { sqlite, db, statements, advance: ms => sqlite.prepare('UPDATE clock SET at=at+?').run(ms) };
}
const rows = sqlite => sqlite.prepare('SELECT slot FROM social_reader_leases ORDER BY slot').all().map(row => row.slot);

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
  const a = sqlLeases(db, { storeNow: CLOCK }), b = sqlLeases(db, { storeNow: CLOCK });
  const first = await a.acquire(), second = await b.acquire();
  assert.ok(first && second);
  assert.equal(await a.acquire(), null);
  assert.equal(await b.acquire(), null);
  assert.deepEqual(rows(sqlite), [0, 1]);
  await first();
  const third = await b.acquire();
  assert.ok(third);
  await first();
  assert.equal(rows(sqlite).length, 2, 'a repeated release does not free the successor');
  assert.equal(await a.acquire(), null);
  await second(); await third();
  assert.deepEqual(rows(sqlite), []);
});

test('expiry is decided by the store clock alone: no caller time is sent, and exactly two of eight take expired slots', async () => {
  const { sqlite, db, statements, advance } = store();
  const leases = sqlLeases(db, { storeNow: CLOCK });
  const crashedOne = await leases.acquire(), crashedTwo = await leases.acquire();
  advance(LEASE_TTL_MS - 1);
  assert.equal(await leases.acquire(), null, 'not before the expiry');
  advance(1);
  const taken = await Promise.all(Array.from({ length: 8 }, () => sqlLeases(db, { storeNow: CLOCK }).acquire()));
  assert.equal(taken.filter(Boolean).length, 2, 'eight concurrent callers, two slots');
  // The crashed holders coming back late cannot remove the new holders.
  await crashedOne(); await crashedTwo();
  assert.equal(rows(sqlite).length, 2);
  // Nothing a caller binds is a time: a slot number, a random holder and the fixed expiry.
  for (const { sql, values } of statements.filter(item => item.sql.startsWith('INSERT'))) {
    assert.equal(values.length, 3);
    assert.deepEqual([typeof values[0], typeof values[1], values[2]], ['number', 'string', LEASE_TTL_MS]);
    assert.ok(sql.includes(CLOCK));
  }
  // The default clock expression is the database's own, in milliseconds.
  const real = new DatabaseSync(':memory:');
  const at = real.prepare(`SELECT ${STORE_NOW} AS at`).get().at;
  assert.ok(Math.abs(at - Date.now()) < 5000);
  // A caller whose own clock is far ahead or behind changes nothing.
  const realNow = Date.now;
  try { Date.now = () => realNow() + 3_600_000; assert.equal(await sqlLeases(db, { storeNow: CLOCK }).acquire(), null); } finally { Date.now = realNow; }
});

test('handler: order, bounds, deadline and lease release', async () => {
  const { sqlite, db } = store();
  const calls = [];
  const reader = { parseTarget, evidence: async (target, signal) => { calls.push(target.platform); if (target.id === 'slow1') await new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('aborted')))); return { platform: target.platform }; } };
  const handle = createHandler({ secret: TOKEN, reader, leases: sqlLeases(db, { storeNow: CLOCK }), deadlineMs: 400, requestMs: 150 });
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
  // Uploads that stall or never end hold a lease only until the arrival limit or the caller's abort.
  const upload = (pull, signal) => handle(new Request('https://reader.invalid/v1/read', { method: 'POST', headers: { authorization: 'Bearer ' + TOKEN }, body: new ReadableStream({ pull }), duplex: 'half', signal }));
  const before = calls.length;
  let at = Date.now();
  assert.deepEqual(await status(upload(() => new Promise(() => {}))), [408, { error: 'timeout' }], 'no byte ever arrives');
  assert.ok(Date.now() - at < 1000);
  at = Date.now();
  assert.deepEqual(await status(upload(controller => new Promise(resolve => setTimeout(() => { try { controller.enqueue(new Uint8Array([0x20])); } catch { /* cancelled by the handler */ } resolve(); }, 20)))), [408, { error: 'timeout' }], 'a byte now and then, forever');
  assert.ok(Date.now() - at < 1000);
  assert.deepEqual(await status(upload(controller => controller.enqueue(new Uint8Array(512).fill(0x20)))), [413, { error: 'size' }], 'endless and fast');
  const gone = new AbortController();
  setTimeout(() => gone.abort(), 30);
  assert.deepEqual(await status(upload(() => new Promise(() => {}), gone.signal)), [502, { error: 'source-unavailable' }], 'the caller left during the upload');
  assert.equal(calls.length, before, 'no read began for any of them');
  assert.deepEqual(rows(sqlite), [], 'and no lease is left');
  // Busy is decided before the body is read, as on Railway.
  const held = [await sqlLeases(db, { storeNow: CLOCK }).acquire(), await sqlLeases(db, { storeNow: CLOCK }).acquire()];
  assert.deepEqual(await status(post('x'.repeat(5000))), [429, { error: 'busy' }]);
  assert.deepEqual(await status(post('{}', {})), [401, { error: 'auth' }], 'authentication comes before busy');
  for (const release of held) await release();
  // A short secret, or no store, never serves.
  const closed = createHandler({ secret: 'short', reader, leases: sqlLeases(db, { storeNow: CLOCK }) });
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

test('hosted lease store settings: its own database, or closed', () => {
  const ok = { ORON_SOCIAL_READER_LEASE_URL: 'libsql://oron-social-leases.invalid', ORON_SOCIAL_READER_LEASE_TOKEN: 'synthetic-lease-database-token-0123456789abcdef' };
  assert.deepEqual(hostedLeaseConfig(ok), { url: ok.ORON_SOCIAL_READER_LEASE_URL, token: ok.ORON_SOCIAL_READER_LEASE_TOKEN });
  assert.ok(hostedLeaseConfig({ ...ok, ORON_SOCIAL_READER_LEASE_URL: 'https://oron-social-leases.invalid' }));
  for (const change of [{ ORON_SOCIAL_READER_LEASE_URL: undefined }, { ORON_SOCIAL_READER_LEASE_TOKEN: undefined }, { ORON_SOCIAL_READER_LEASE_TOKEN: 'short' }, { ORON_SOCIAL_READER_LEASE_URL: 'http://oron-social-leases.invalid' }, { ORON_SOCIAL_READER_LEASE_URL: 'file:leases.db' }, { ORON_SOCIAL_READER_LEASE_URL: 'https://user:pass@oron-social-leases.invalid' }, { ORON_SOCIAL_READER_LEASE_URL: 'https://localhost' },
    // Oron's own database or its token is never the lease store.
    { ORON_PERSISTENCE_DATABASE_URL: 'https://oron-social-leases.invalid/' }, { ORON_PERSISTENCE_DATABASE_URL: 'libsql://oron-social-leases.invalid' }, { ORON_PERSISTENCE_DATABASE_TOKEN: ok.ORON_SOCIAL_READER_LEASE_TOKEN }]) assert.equal(hostedLeaseConfig({ ...ok, ...change }), null, JSON.stringify(change));
});
