import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';

const runtimeEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__socialBulkReproEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__socialBulkReproEnv', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'data:text/javascript,export const getChatGPTUser=async()=>null', shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../${specifier.slice(2)}${specifier.endsWith('.ts') ? '' : '.ts'}`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
});

type SqlValue = string | number | null | Uint8Array;
class Statement {
  private sqlite: DatabaseSync;
  private sql: string;
  private values: SqlValue[];
  constructor(sqlite: DatabaseSync, sql: string, values: SqlValue[] = []) { this.sqlite = sqlite; this.sql = sql; this.values = values; }
  bind(...values: SqlValue[]) { return new Statement(this.sqlite, this.sql, values); }
  async first<T>() { return (this.sqlite.prepare(this.sql).get(...this.values) as T | undefined) ?? null; }
  async all<T>() { return { results: this.sqlite.prepare(this.sql).all(...this.values) as T[] }; }
  async run() { return { success: true, meta: { changes: Number(this.sqlite.prepare(this.sql).run(...this.values).changes) } }; }
}
class LocalD1 {
  sqlite = new DatabaseSync(':memory:');
  constructor() {
    this.sqlite.exec(`CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);`);
  }
  prepare(sql: string) { return new Statement(this.sqlite, sql); }
  async batch(statements: Statement[]) {
    this.sqlite.exec('BEGIN');
    try { const results = []; for (const statement of statements) results.push(await statement.run()); this.sqlite.exec('COMMIT'); return results; }
    catch (error) { this.sqlite.exec('ROLLBACK'); throw error; }
  }
}

const { get, keySet } = await import('../lib/oron/store.ts');
const { createSource, syncAllSources, syncSource } = await import('../lib/oron/sources.ts');
const { HttpError } = await import('../lib/oron/auth.ts');
const { checkDuePublicWatches, runPublicWatchNow } = await import('../lib/oron/followups.ts');
const { localDateTime, zonedTimeToUtc } = await import('../lib/oron/schedule-time.ts');
const owner = 'synthetic-owner';
const did = 'did:plc:fgxcknpm4lhmzizgyqq73bo6';
const fiveManaged = ['public-page', 'apple-price', 'gov-news', 'web-search-watch', 'publisher-feed'];

for (const provider of ['mastodon-account', 'bluesky-account'] as const) {
  for (const automatic of [true, false]) test(`${automatic ? 'automatic' : 'interactive'} bulk refresh preserves ${provider} watch eligibility`, { concurrency: false }, async t => {
    const db = new LocalD1();
    runtimeEnv.DB = db as unknown as D1Database;
    runtimeEnv.TELEGRAM_BOT_TOKEN = '12345:synthetic-token';
    const calls: string[] = [];
    const unexpected: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      calls.push(url.href);
      if (url.hostname === 'api.github.com') return Response.json({ message: 'synthetic outage' }, { status: 503 });
      if (url.hostname === 'www.gov.uk') {
        if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /\n');
        if (url.pathname === '/example') return new Response('<html><body><main>Updated synthetic public page</main></body></html>', { headers: { 'content-type': 'text/html' } });
      }
      if (url.hostname === 'mastodon.social') {
        if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /\n');
        if (url.pathname === '/api/v2/search') return Response.json({ accounts: [{ id: '1', acct: 'alice', url: 'https://mastodon.social/@alice', locked: false, indexable: true }], statuses: [], hashtags: [] });
        if (url.pathname === '/api/v1/accounts/1') return Response.json({ id: '1', acct: 'alice', url: 'https://mastodon.social/@alice', locked: false, indexable: true });
        if (url.pathname === '/api/v1/accounts/1/statuses') return Response.json([]);
      }
      if (url.hostname === 'public.api.bsky.app') {
        if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /\n');
        if (url.pathname === '/xrpc/app.bsky.actor.getProfile') return Response.json({ did, handle: 'alice.bsky.social' });
        if (url.pathname === '/xrpc/app.bsky.feed.getAuthorFeed') return Response.json({ feed: [] });
      }
      unexpected.push(url.href);
      throw new Error(`Unexpected mocked network request: ${url.href}`);
    }) as typeof fetch;
    t.after(() => { globalThis.fetch = originalFetch; delete runtimeEnv.DB; delete runtimeEnv.TELEGRAM_BOT_TOKEN; db.sqlite.close(); });

    await keySet(`settings:${owner}`, JSON.stringify({ telegramChatId: 'synthetic-chat' }));
    const now = zonedTimeToUtc(localDateTime(Date.now(), 'Europe/London').date, '12:00', 'Europe/London');
    const insert = (id: string, kind: string, data: unknown) => db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id, owner, kind, JSON.stringify(data), now - 1000, now - 1000);
    const username = provider === 'mastodon-account' ? 'alice' : 'alice.bsky.social';
    const sourceUrl = provider === 'mastodon-account' ? 'https://mastodon.social/@alice' : 'https://bsky.app/profile/alice.bsky.social';
    insert('social-source', 'source', { provider, username, ...(provider === 'bluesky-account' ? { did } : {}), title: 'Synthetic social source', url: sourceUrl, content: JSON.stringify({ items: [] }), status: 'ready', accessStatus: 'available', revision: 1, syncedAt: now - 1000 });
    insert('social-watch', 'watch', { kind: 'watch', condition: provider === 'mastodon-account' ? 'mastodon_account' : 'bluesky_account', username, ...(provider === 'bluesky-account' ? { did, blueskyPostHashes: [] } : { mastodonStatusHashes: [] }), sourceId: 'social-source', sourceUrl, status: 'active', monitorState: 'watching', intervalMinutes: 60, dueAt: now - 1 });
    for (const managed of fiveManaged) insert(`managed-${managed}`, 'source', { provider: managed, title: managed, ...(managed === 'public-page' ? { url: 'https://www.gov.uk/example' } : {}), content: 'saved managed baseline', status: 'ready', accessStatus: 'available', revision: 1 });
    insert('regular-github', 'source', { provider: 'github', title: 'Synthetic GitHub source', repo: 'example/repo', selection: { includeIssues: false, includePulls: false, includeReleases: false }, content: 'saved GitHub baseline', status: 'ready', accessStatus: 'available', revision: 1 });
    const note = await createSource(owner, { provider: 'note', title: 'Note', content: 'synthetic note' });
    const manual = await createSource(owner, { provider: 'manual', title: 'Manual', content: 'synthetic manual text' });
    assert.equal(manual.provider, 'note');
    assert.equal(manual.origin, 'vault');

    const before = await checkDuePublicWatches(owner, now);
    assert.deepEqual(before, { checked: 1, notified: 0 }, 'the synthetic watch is eligible and checks successfully before bulk sync');
    const priorSource = await get(owner, 'source', 'social-source');
    const priorWatch = await get(owner, 'watch', 'social-watch');
    assert.equal(priorSource?.status, 'ready');
    assert.equal(priorWatch?.lastCheckedAt, now);
    db.sqlite.prepare("UPDATE records SET data=json_set(data,'$.dueAt',?) WHERE id=?").run(now, 'social-watch');
    const beforeBulkSource = await get(owner, 'source', 'social-source');
    const beforeBulkWatch = await get(owner, 'watch', 'social-watch');
    const beforeBulkManaged = await Promise.all(fiveManaged.map(managed => get(owner, 'source', `managed-${managed}`)));

    const syncCallsStart = calls.length;
    const sync = await syncAllSources(owner, undefined, { automatic });
    const syncCalls = calls.slice(syncCallsStart);
    const source = await get(owner, 'source', 'social-source');
    const regular = await get(owner, 'source', 'regular-github');
    assert.deepEqual({ total: sync.total, attempted: sync.attempted, synced: sync.synced, failed: sync.failed, remaining: sync.remaining, hasMore: sync.hasMore, nextCursor: sync.nextCursor, notes: sync.notes }, { total: 1, attempted: 1, synced: 0, failed: 1, remaining: 0, hasMore: false, nextCursor: 'regular-github', notes: 2 });
    assert.ok(!sync.results.some(result => result.id === 'social-source'), 'social source must not be selected');
    assert.deepEqual(source, beforeBulkSource, 'bulk refresh must not mutate any social source field');
    assert.deepEqual(await get(owner, 'watch', 'social-watch'), beforeBulkWatch, 'bulk refresh must not mutate the watch');
    assert.equal(sync.notes, 2);
    assert.deepEqual(await get(owner, 'source', note.id), note);
    assert.deepEqual(await get(owner, 'source', manual.id), manual);
    for (const [index, managed] of fiveManaged.entries()) {
      const row = await get(owner, 'source', `managed-${managed}`);
      assert.deepEqual(row, beforeBulkManaged[index]);
      assert.equal(row?.status, 'ready');
      assert.equal(row?.revision, 1);
      assert.equal(row?.content, 'saved managed baseline');
      assert.ok(!sync.results.some(result => result.id === `managed-${managed}`));
    }
    assert.ok(sync.results.some(result => result.id === 'regular-github' && !result.ok));
    assert.equal(regular?.status, 'stale');
    assert.equal(regular?.content, 'saved GitHub baseline');
    assert.ok(syncCalls.some(url => url.startsWith('https://api.github.com/')));
    assert.ok(syncCalls.every(url => url.startsWith('https://api.github.com/')), 'bulk sync makes no social-provider requests');
    assert.deepEqual(unexpected, []);

    const watchCallsStart = calls.length;
    const after = await checkDuePublicWatches(owner, now + 1000);
    const watchCalls = calls.slice(watchCallsStart);
    const watch = await get(owner, 'watch', 'social-watch');
    assert.deepEqual(unexpected, []);
    assert.equal(source?.status, 'ready', 'bulk sync must leave a managed social source eligible for its dedicated watch runner');
    assert.deepEqual(after, { checked: 1, notified: 0 }, 'the due social watch should still be checked');
    assert.equal(watch?.lastCheckedAt, now + 1000);
    assert.equal(watch?.monitorState, 'watching');
    assert.ok(watchCalls.some(url => url.startsWith(provider === 'mastodon-account' ? 'https://mastodon.social/' : 'https://public.api.bsky.app/')));
    const manualWatch = await runPublicWatchNow(owner, 'social-watch', {}, now + 2000);
    assert.equal(manualWatch.checked, true, manualWatch.reason);
    assert.equal(manualWatch.notified, false);
    assert.deepEqual(await syncSource(owner, note.id), note, 'direct note refresh remains a no-op');
    const page = await syncSource(owner, 'managed-public-page');
    assert.match(page.content, /Updated synthetic public page/, 'direct refresh of an existing watch provider still works');
    assert.deepEqual(unexpected, []);
  });
}

test('bulk cursors and totals count only eligible remote sources in either mode', { concurrency: false }, async t => {
  const db = new LocalD1();
  runtimeEnv.DB = db as unknown as D1Database;
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    assert.ok(url.startsWith('https://api.github.com/'), `unexpected request: ${url}`);
    return Response.json({ message: 'synthetic outage' }, { status: 503 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; delete runtimeEnv.DB; db.sqlite.close(); });

  const insert = db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  const fixtures = [
    ['a-github', 'github'], ['b-mastodon', 'mastodon-account'], ['c-github', 'github'],
    ['d-bluesky', 'bluesky-account'], ['e-github', 'github'], ['f-github', 'github'],
    ['g-page', 'public-page'], ['h-note', 'note'],
  ];
  for (const [id, provider] of fixtures) insert.run(id!, owner, 'source', JSON.stringify({ provider, title: id, repo: 'example/repo', content: 'baseline', status: 'ready', accessStatus: 'available', revision: 1 }), 1, 1);
  const protectedIds = ['b-mastodon', 'd-bluesky', 'g-page', 'h-note'];
  const protectedBefore = await Promise.all(protectedIds.map(id => get(owner, 'source', id)));
  const check = (result: Awaited<ReturnType<typeof syncAllSources>>, expected: { total: number; attempted: number; remaining: number; hasMore: boolean; nextCursor: string | null; ids: string[] }) => {
    assert.deepEqual({ total: result.total, attempted: result.attempted, remaining: result.remaining, hasMore: result.hasMore, nextCursor: result.nextCursor, ids: result.results.map(item => item.id) }, expected);
    assert.equal(result.failed, expected.attempted);
    assert.equal(result.synced, 0);
    assert.equal(result.notes, 1);
  };
  const first = await syncAllSources(owner, undefined, { automatic: true });
  check(first, { total: 4, attempted: 3, remaining: 1, hasMore: true, nextCursor: 'e-github', ids: ['a-github', 'c-github', 'e-github'] });
  const second = await syncAllSources(owner, first.nextCursor!, { automatic: true });
  check(second, { total: 4, attempted: 1, remaining: 0, hasMore: false, nextCursor: 'f-github', ids: ['f-github'] });
  const afterExcluded = await syncAllSources(owner, 'd-bluesky', { automatic: true });
  check(afterExcluded, { total: 4, attempted: 2, remaining: 0, hasMore: false, nextCursor: 'f-github', ids: ['e-github', 'f-github'] });
  const end = await syncAllSources(owner, 'f-github', { automatic: true });
  check(end, { total: 4, attempted: 0, remaining: 0, hasMore: false, nextCursor: null, ids: [] });
  const interactive = await syncAllSources(owner);
  check(interactive, { total: 4, attempted: 4, remaining: 0, hasMore: false, nextCursor: 'f-github', ids: ['a-github', 'c-github', 'e-github', 'f-github'] });
  assert.deepEqual(await Promise.all(protectedIds.map(id => get(owner, 'source', id))), protectedBefore);
  assert.ok(calls.length > 0);
  assert.ok(calls.every(url => url.startsWith('https://api.github.com/')));
});

for (const provider of ['mastodon-account', 'bluesky-account'] as const) {
  const username = provider === 'mastodon-account' ? 'alice' : 'alice.bsky.social';
  const url = provider === 'mastodon-account' ? 'https://mastodon.social/@alice' : 'https://bsky.app/profile/alice.bsky.social';
  const initial = { provider, username, ...(provider === 'bluesky-account' ? { did } : {}), title: 'Social source', url, content: JSON.stringify({ items: [] }), status: 'ready', accessStatus: 'available', revision: 1 };

  function directFixture(t: { after(callback: () => void): void }, source: Record<string, unknown> = initial) {
    const db = new LocalD1();
    runtimeEnv.DB = db as unknown as D1Database;
    runtimeEnv.TELEGRAM_BOT_TOKEN = '12345:synthetic-token';
    db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('direct', owner, 'source', JSON.stringify(source), 1, 1);
    db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('direct-watch', owner, 'watch', JSON.stringify({ kind: 'watch', sourceId: 'direct', status: 'active' }), 1, 1);
    db.sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run(`settings:${owner}`, JSON.stringify({ telegramChatId: 'synthetic-chat' }), 1);
    const queries: string[] = [];
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => { queries.push(sql); return prepare(sql); };
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => { calls.push(String(input)); throw new Error('Unexpected network request'); }) as typeof fetch;
    t.after(() => { globalThis.fetch = originalFetch; delete runtimeEnv.DB; delete runtimeEnv.TELEGRAM_BOT_TOKEN; db.sqlite.close(); });
    const snapshot = () => ({ records: db.sqlite.prepare('SELECT * FROM records ORDER BY id').all(), keys: db.sqlite.prepare('SELECT * FROM keys ORDER BY key').all() });
    return { db, calls, queries, snapshot };
  }

  const isWatchConflict = (error: unknown) => error instanceof HttpError && error.status === 409 && /refresh.*watch/i.test(error.message);
  for (const [label, overrides] of [
    ['ready', {}],
    ['error with a valid snapshot', { status: 'error', error: 'Unsupported source provider.', syncError: 'Unsupported source provider.' }],
    ['error with an invalid snapshot', { status: 'error', content: '', error: 'Unsupported source provider.', syncError: 'Unsupported source provider.' }],
    ['revoked status', { status: 'revoked', accessStatus: 'revoked', content: '' }],
    ...['revoked', 'denied', 'disconnected', 'forgotten'].map(accessStatus => [`${accessStatus} access`, { accessStatus }] as const),
  ] as const) for (const automatic of [false, true]) test(`explicit ${provider} ${automatic ? 'automatic' : 'manual'} sync rejects ${label} without side effects`, { concurrency: false }, async t => {
    const { calls, queries, snapshot } = directFixture(t, { ...initial, ...overrides });
    const before = snapshot();
    await assert.rejects(syncSource(owner, 'direct', { automatic }), isWatchConflict);
    assert.deepEqual(snapshot(), before, 'source, watch, notification and quota state remain byte-for-byte unchanged');
    assert.deepEqual(calls, [], 'no provider or notification network requests');
    assert.equal(queries.length, 1, 'only the owner-scoped source lookup is permitted');
    assert.match(queries[0]!, /^SELECT \* FROM records WHERE owner=\? AND kind=\? AND id=\?/);
  });

  test(`explicit ${provider} sync preserves owner, internal and sites guards`, { concurrency: false }, async t => {
    const { db, calls, queries, snapshot } = directFixture(t);
    const before = snapshot();
    await assert.rejects(syncSource('other-owner', 'direct'), (error: unknown) => error instanceof HttpError && error.status === 404);
    assert.deepEqual(snapshot(), before);
    db.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify({ ...initial, internalOnly: true }), 'direct');
    const internal = snapshot();
    await assert.rejects(syncSource(owner, 'direct'), (error: unknown) => error instanceof HttpError && error.status === 404);
    assert.deepEqual(snapshot(), internal);
    db.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify({ ...initial, connectionMode: 'sites' }), 'direct');
    const sites = snapshot();
    await assert.rejects(syncSource(owner, 'direct'), (error: unknown) => error instanceof HttpError && error.status === 409 && /connected app/i.test(error.message));
    assert.deepEqual(snapshot(), sites);
    assert.equal(queries.length, 3);
    assert.deepEqual(calls, []);
  });

  test(`explicit ${provider} sync still completes pending forget`, { concurrency: false }, async t => {
    const { calls, db } = directFixture(t, { ...initial, status: 'revoked', accessStatus: 'revoked', forgetRequested: 1, content: '' });
    await assert.rejects(syncSource(owner, 'direct'), (error: unknown) => error instanceof HttpError && error.status === 404);
    assert.equal(await get(owner, 'source', 'direct'), null);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='watch'").get()?.count, 1);
    assert.deepEqual(calls, []);
  });

  for (const automatic of [false, true]) test(`explicit ${provider} sync resumes revocation cleanup before ${automatic ? 'automatic return' : 'watch conflict'}`, { concurrency: false }, async t => {
    const { calls } = directFixture(t, { ...initial, status: 'revoking', accessStatus: 'revoked', revision: 2, revokedConnectionId: null, content: '' });
    if (automatic) assert.equal((await syncSource(owner, 'direct', { automatic })).status, 'revoked');
    else await assert.rejects(syncSource(owner, 'direct'), isWatchConflict);
    const source = await get(owner, 'source', 'direct');
    assert.equal(source?.status, 'revoked');
    assert.equal(source?.accessStatus, 'revoked');
    assert.equal(source?.content, '');
    assert.deepEqual(calls, []);
  });

  test(`previously corrupted ${provider} error does not recover through bulk or a due watch`, { concurrency: false }, async t => {
    const db = new LocalD1();
    runtimeEnv.DB = db as unknown as D1Database;
    runtimeEnv.TELEGRAM_BOT_TOKEN = '12345:synthetic-token';
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => { calls.push(String(input)); throw new Error('Unexpected network request'); }) as typeof fetch;
    t.after(() => { globalThis.fetch = originalFetch; delete runtimeEnv.DB; delete runtimeEnv.TELEGRAM_BOT_TOKEN; db.sqlite.close(); });
    const now = zonedTimeToUtc(localDateTime(Date.now(), 'Europe/London').date, '12:00', 'Europe/London');
    const errorSource = { ...initial, status: 'error', error: 'Unsupported source provider.', syncError: 'Unsupported source provider.' };
    db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('direct', owner, 'source', JSON.stringify(errorSource), 1, 1);
    db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('direct-watch', owner, 'watch', JSON.stringify({ kind: 'watch', condition: provider === 'mastodon-account' ? 'mastodon_account' : 'bluesky_account', username, ...(provider === 'bluesky-account' ? { did, blueskyPostHashes: [] } : { mastodonStatusHashes: [] }), sourceId: 'direct', sourceUrl: url, status: 'active', monitorState: 'watching', intervalMinutes: 60, dueAt: now - 1 }), 1, 1);
    const before = await get(owner, 'source', 'direct');
    for (const automatic of [true, false]) {
      const result = await syncAllSources(owner, undefined, { automatic });
      assert.equal(result.total, 0);
      assert.equal(result.attempted, 0);
      assert.deepEqual(await get(owner, 'source', 'direct'), before);
    }
    assert.deepEqual(await checkDuePublicWatches(owner, now), { checked: 0, notified: 0 });
    assert.deepEqual(await get(owner, 'source', 'direct'), before);
    const watch = await get(owner, 'watch', 'direct-watch');
    assert.equal(watch?.status, 'active');
    assert.equal(watch?.monitorState, 'source_check_failed');
    assert.equal(watch?.lastCheckAttemptAt, now);
    assert.equal(watch?.dueAt, now + 60 * 60_000);
    assert.equal(watch?.lastCheckedAt, undefined);
    assert.deepEqual(calls, []);
  });

  test(`manual ${provider} sync during Telegram delivery cannot disturb watch progress or duplicate alerts`, { concurrency: false }, async t => {
    const db = new LocalD1();
    runtimeEnv.DB = db as unknown as D1Database;
    runtimeEnv.TELEGRAM_BOT_TOKEN = '12345:synthetic-token';
    const now = zonedTimeToUtc(localDateTime(Date.now(), 'Europe/London').date, '12:00', 'Europe/London');
    await keySet(`settings:${owner}`, JSON.stringify({ telegramChatId: 'synthetic-chat', briefEnabled: false }));
    db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('direct', owner, 'source', JSON.stringify(initial), now - 1000, now - 1000);
    db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('direct-watch', owner, 'watch', JSON.stringify({ kind: 'watch', condition: provider === 'mastodon-account' ? 'mastodon_account' : 'bluesky_account', username, ...(provider === 'bluesky-account' ? { did, blueskyPostHashes: [] } : { mastodonStatusHashes: [] }), sourceId: 'direct', sourceUrl: url, status: 'active', monitorState: 'watching', intervalMinutes: 60, dueAt: now - 1 }), now - 1000, now - 1000);
    const calls: string[] = [];
    let telegrams = 0;
    let guardChecked = false;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const request = new URL(input instanceof Request ? input.url : String(input));
      calls.push(request.href);
      if (request.hostname === 'api.telegram.org') {
        telegrams++;
        const before = db.sqlite.prepare('SELECT * FROM records ORDER BY id').all();
        const keysBefore = db.sqlite.prepare('SELECT * FROM keys ORDER BY key').all();
        const callsBefore = calls.length;
        await assert.rejects(syncSource(owner, 'direct'), isWatchConflict);
        assert.deepEqual(db.sqlite.prepare('SELECT * FROM records ORDER BY id').all(), before);
        assert.deepEqual(db.sqlite.prepare('SELECT * FROM keys ORDER BY key').all(), keysBefore);
        assert.equal(calls.length, callsBefore);
        guardChecked = true;
        return Response.json({ ok: true, result: { message_id: telegrams } });
      }
      if (request.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /\n');
      if (request.pathname === '/api/v2/search') return Response.json({ accounts: [{ id: '1', acct: 'alice', url, locked: false, indexable: true }] });
      if (request.pathname === '/api/v1/accounts/1') return Response.json({ id: '1', acct: 'alice', url, locked: false, indexable: true });
      if (request.pathname === '/api/v1/accounts/1/statuses') return Response.json([{ id: '101', created_at: new Date(now).toISOString(), url: `${url}/101`, visibility: 'public', content: '<p>new public post</p>' }]);
      if (request.pathname === '/xrpc/app.bsky.actor.getProfile') return Response.json({ did, handle: username });
      if (request.pathname === '/xrpc/app.bsky.feed.getAuthorFeed') return Response.json({ feed: [{ post: { uri: `at://${did}/app.bsky.feed.post/3knew`, author: { did, handle: username }, record: { text: 'new public post', createdAt: new Date(now).toISOString() } } }] });
      throw new Error(`Unexpected mocked request: ${request.href}`);
    }) as typeof fetch;
    t.after(() => { globalThis.fetch = originalFetch; delete runtimeEnv.DB; delete runtimeEnv.TELEGRAM_BOT_TOKEN; db.sqlite.close(); });
    const first = await runPublicWatchNow(owner, 'direct-watch', { sendDigest: true }, now);
    assert.equal(first.notified, true, first.reason);
    assert.equal(guardChecked, true);
    const saved = await get(owner, 'watch', 'direct-watch');
    assert.ok(saved?.lastCheckedAt);
    const second = await runPublicWatchNow(owner, 'direct-watch', { sendDigest: true }, now);
    assert.equal(second.notified, false);
    assert.equal(telegrams, 1);
  });
}

for (const provider of ['mastodon-account', 'bluesky-account'] as const) {
  for (const automatic of [true, false]) {
    for (const lifecycle of ['forget-boolean', 'forget-number', 'forget-revoking', 'revoking'] as const) {
      test(`${automatic ? 'automatic' : 'manual'} bulk resumes ${lifecycle} cleanup for ${provider}`, { concurrency: false }, async t => {
        const db = new LocalD1();
        runtimeEnv.DB = db as unknown as D1Database;
        const captures = new Map<string, string>([
          [`captures/${owner}/target/r1/old.txt`, 'old'],
          [`captures/${owner}/target/legacy.txt`, 'legacy'],
          [`captures/${owner}/target/r3/newer.txt`, 'newer'],
          [`captures/${owner}/other-source/r1/other.txt`, 'other source'],
          ['captures/other-owner/target/r1/foreign.txt', 'other owner'],
        ]);
        const listed: string[] = [];
        const deleted: string[] = [];
        runtimeEnv.BUCKET = {
          put: async () => { throw new Error('Unexpected capture write'); },
          list: async ({ prefix }: { prefix: string }) => {
            listed.push(prefix);
            return { objects: [...captures.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false };
          },
          delete: async (keys: string | string[]) => {
            for (const key of Array.isArray(keys) ? keys : [keys]) { deleted.push(key); captures.delete(key); }
          },
        };
        const calls: string[] = [];
        const originalFetch = globalThis.fetch;
        globalThis.fetch = (async (input: RequestInfo | URL) => { calls.push(String(input)); throw new Error('Unexpected network request'); }) as typeof fetch;
        t.after(() => { globalThis.fetch = originalFetch; delete runtimeEnv.DB; delete runtimeEnv.BUCKET; db.sqlite.close(); });

        const insert = (id: string, kind: string, data: unknown, recordOwner = owner) => db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id, recordOwner, kind, JSON.stringify(data), 1, 1);
        const revoking = lifecycle === 'revoking' || lifecycle === 'forget-revoking';
        const forget = lifecycle !== 'revoking';
        insert('target', 'source', { provider, title: 'Interrupted source', status: revoking ? 'revoking' : 'ready', accessStatus: revoking ? 'revoked' : 'available', revision: revoking ? 2 : 1, revokedConnectionId: null, syncAttemptAt: Date.now(), content: revoking ? '' : 'private', ...(forget ? { forgetRequested: lifecycle === 'forget-boolean' ? true : 1 } : {}) });
        insert('target-document', 'source-document', { sourceId: 'target', sourceIds: ['target'], content: 'private document' });
        insert('target-memory', 'memory', { sourceIds: ['target'], content: 'private derived memory' });
        insert('target-version', 'memory-version', { memoryId: 'target-memory', content: 'private derived version' });
        insert('target-message', 'message', { conversationId: 'target-chat', sourceIds: ['target'], content: 'private message' });
        insert('target-chat', 'conversation', { title: 'Private chat', preview: 'private preview', messageCount: 1 });
        insert('other-source', 'source', { provider, title: 'Ordinary social', status: 'ready', accessStatus: 'available', revision: 1, content: 'keep' });
        insert('other-memory', 'memory', { sourceIds: ['other-source'], content: 'keep' });
        insert('foreign-source', 'source', { provider, status: 'revoking', accessStatus: 'revoked', revision: 2, content: '' }, 'other-owner');
        insert('foreign-memory', 'memory', { sourceIds: ['target'], content: 'foreign owner' }, 'other-owner');
        insert('guard-internal', 'source', { provider, status: 'revoking', internalOnly: true, revision: 2 });
        insert('guard-sites', 'source', { provider, status: 'revoking', connectionMode: 'sites', revision: 2 });
        for (const managed of fiveManaged) insert(`guard-${managed}`, 'source', { provider: managed, status: 'revoking', forgetRequested: 1, revision: 2 });
        db.sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('unrelated-key', 'unchanged', 1);
        const allRows = () => db.sqlite.prepare('SELECT * FROM records ORDER BY id').all();
        const before = allRows();
        const keysBefore = db.sqlite.prepare('SELECT * FROM keys ORDER BY key').all();
        const { listSourceMetadata } = await import('../lib/oron/store.ts');
        const metadata = (await listSourceMetadata(owner, 200)).find(source => source.id === 'target');
        assert.equal(metadata?.status, revoking ? 'revoking' : 'ready');
        assert.equal(metadata?.forgetRequested, forget ? lifecycle === 'forget-boolean' ? true : 1 : undefined);
        assert.equal(metadata?.content, undefined);

        const result = await syncAllSources(owner, undefined, { automatic });
        assert.deepEqual({ total: result.total, attempted: result.attempted, remaining: result.remaining, ids: result.results.map(item => item.id) }, { total: 1, attempted: 1, remaining: 0, ids: ['target'] });
        assert.equal(result.results[0]?.ok, !forget && automatic);
        if (forget) assert.match(result.results[0]?.error ?? '', /Source not found/);
        else if (!automatic) assert.match(result.results[0]?.error ?? '', /refresh.*watch/i);
        const target = await get(owner, 'source', 'target');
        if (forget) assert.equal(target, null);
        else { assert.equal(target?.status, 'revoked'); assert.equal(target?.accessStatus, 'revoked'); assert.equal(target?.revision, 2); assert.equal(target?.content, ''); }
        const chat = await get(owner, 'conversation', 'target-chat');
        assert.equal(chat?.title, 'Conversation'); assert.equal(chat?.preview, ''); assert.equal(chat?.messageCount, 0);
        const after = allRows();
        const changedIds = new Set(['target', 'target-document', 'target-memory', 'target-version', 'target-message', 'target-chat']);
        assert.deepEqual(after.filter(row => !changedIds.has(String(row.id)) && row.kind !== 'event' && row.kind !== 'privacy-revision'), before.filter(row => !changedIds.has(String(row.id))), 'all unrelated records, including other owners and guarded sources, are unchanged');
        for (const id of ['target-document', 'target-memory', 'target-version', 'target-message']) assert.ok(!after.some(row => row.id === id), `${id} must be purged`);
        assert.equal(after.filter(row => row.kind === 'privacy-revision' && row.owner === owner).length, 1);
        const events = after.filter(row => row.kind === 'event');
        assert.equal(events.length, 1);
        assert.ok(events.every(row => row.owner === owner && JSON.parse(String(row.data)).type === 'source.revision.changed'));
        assert.deepEqual(db.sqlite.prepare('SELECT * FROM keys ORDER BY key').all(), keysBefore);
        assert.deepEqual(listed, [`captures/${owner}/target/`]);
        assert.deepEqual(new Set(deleted), new Set([`captures/${owner}/target/r1/old.txt`, `captures/${owner}/target/legacy.txt`]));
        assert.deepEqual([...captures.keys()].sort(), [`captures/${owner}/target/r3/newer.txt`, `captures/${owner}/other-source/r1/other.txt`, 'captures/other-owner/target/r1/foreign.txt'].sort());
        assert.deepEqual(calls, []);
      });
    }
  }

  test(`automatic cooldown still applies to ${provider} forget intent outside revoking status`, { concurrency: false }, async t => {
    const db = new LocalD1();
    runtimeEnv.DB = db as unknown as D1Database;
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => { calls.push(String(input)); throw new Error('Unexpected network request'); }) as typeof fetch;
    t.after(() => { globalThis.fetch = originalFetch; delete runtimeEnv.DB; db.sqlite.close(); });
    db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('cooling', owner, 'source', JSON.stringify({ provider, title: 'Cooling', status: 'ready', accessStatus: 'revoked', forgetRequested: 1, revision: 1, syncAttemptAt: Date.now(), content: 'private' }), 1, 1);
    const before = db.sqlite.prepare('SELECT * FROM records ORDER BY id').all();
    const automatic = await syncAllSources(owner, undefined, { automatic: true });
    assert.equal(automatic.attempted, 0);
    assert.deepEqual(db.sqlite.prepare('SELECT * FROM records ORDER BY id').all(), before);
    const manual = await syncAllSources(owner, undefined, { automatic: false });
    assert.equal(manual.attempted, 1);
    assert.equal(await get(owner, 'source', 'cooling'), null);
    assert.deepEqual(calls, []);
  });
}

for (const provider of ['mastodon-account', 'bluesky-account'] as const) {
  for (const automatic of [true, false]) for (const forget of [true, false]) {
    test(`${automatic ? 'automatic' : 'manual'} ${provider} ${forget ? 'Forget' : 'revocation'} resumes after capture deletion fails`, { concurrency: false }, async t => {
      const db = new LocalD1();
      runtimeEnv.DB = db as unknown as D1Database;
      const captureKey = `captures/${owner}/retry/r1/private.txt`;
      const captures = new Map([[captureKey, 'private']]);
      let failDelete = true;
      runtimeEnv.BUCKET = {
        list: async ({ prefix }: { prefix: string }) => ({ objects: [...captures.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false }),
        delete: async (keys: string | string[]) => {
          if (failDelete) { failDelete = false; throw new Error('synthetic capture outage'); }
          for (const key of Array.isArray(keys) ? keys : [keys]) captures.delete(key);
        },
        put: async () => { throw new Error('Unexpected capture write'); },
      };
      const calls: string[] = [];
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => { calls.push(String(input)); throw new Error('Unexpected network request'); }) as typeof fetch;
      t.after(() => { globalThis.fetch = originalFetch; delete runtimeEnv.DB; delete runtimeEnv.BUCKET; db.sqlite.close(); });
      const insert = db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
      insert.run('retry', owner, 'source', JSON.stringify({ provider, title: 'Interrupted', status: 'revoking', accessStatus: 'revoked', revision: 2, revokedConnectionId: null, syncAttemptAt: Date.now(), content: '', ...(forget ? { forgetRequested: 1 } : {}) }), 1, 1);
      insert.run('retry-memory', owner, 'memory', JSON.stringify({ sourceIds: ['retry'], content: 'private derived content' }), 1, 1);
      insert.run('keep', 'other-owner', 'memory', JSON.stringify({ sourceIds: ['retry'], content: 'other owner' }), 1, 1);
      const foreignBefore = db.sqlite.prepare("SELECT * FROM records WHERE id='keep'").get();
      const first = await syncAllSources(owner, undefined, { automatic });
      assert.equal(first.attempted, 1);
      assert.equal(first.failed, 1);
      assert.match(first.results[0]?.error ?? '', /synthetic capture outage/);
      assert.equal((await get(owner, 'source', 'retry'))?.status, 'revoking');
      assert.equal(captures.has(captureKey), true);
      const second = await syncAllSources(owner, undefined, { automatic });
      assert.equal(second.attempted, 1);
      if (forget) { assert.equal(await get(owner, 'source', 'retry'), null); assert.match(second.results[0]?.error ?? '', /Source not found/); }
      else { assert.equal((await get(owner, 'source', 'retry'))?.status, 'revoked'); assert.equal(second.results[0]?.ok, automatic); }
      assert.equal(await get(owner, 'memory', 'retry-memory'), null);
      assert.equal(captures.size, 0);
      assert.deepEqual(db.sqlite.prepare("SELECT * FROM records WHERE id='keep'").get(), foreignBefore);
      assert.deepEqual(calls, []);
    });
  }
}

for (const provider of ['mastodon-account', 'bluesky-account'] as const) for (const automatic of [true, false]) {
  test(`${automatic ? 'automatic' : 'manual'} bulk removes already-revoked ${provider} with pending Forget`, { concurrency: false }, async t => {
    const db = new LocalD1();
    runtimeEnv.DB = db as unknown as D1Database;
    const originalFetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => { calls.push(String(input)); throw new Error('Unexpected network request'); }) as typeof fetch;
    t.after(() => { globalThis.fetch = originalFetch; delete runtimeEnv.DB; db.sqlite.close(); });
    const insert = db.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
    insert.run('finished-revocation', owner, 'source', JSON.stringify({ provider, title: 'Pending removal', status: 'revoked', accessStatus: 'revoked', revision: 2, forgetRequested: 1, syncAttemptAt: 1, content: '' }), 1, 1);
    insert.run('other', 'other-owner', 'memory', JSON.stringify({ sourceIds: ['finished-revocation'], content: 'untouched' }), 1, 1);
    const foreignBefore = db.sqlite.prepare("SELECT * FROM records WHERE id='other'").get();
    const result = await syncAllSources(owner, undefined, { automatic });
    assert.equal(result.attempted, 1);
    assert.match(result.results[0]?.error ?? '', /Source not found/);
    assert.equal(await get(owner, 'source', 'finished-revocation'), null);
    assert.deepEqual(db.sqlite.prepare('SELECT * FROM records ORDER BY id').all(), [foreignBefore]);
    assert.deepEqual(db.sqlite.prepare('SELECT * FROM keys').all(), []);
    assert.deepEqual(calls, []);
  });
}
