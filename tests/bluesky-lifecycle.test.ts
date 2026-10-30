import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';

const runtimeEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronBlueskyLifecycleEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronBlueskyLifecycleEnv', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'data:text/javascript,export const getChatGPTUser=async()=>null', shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../${specifier.slice(2)}${specifier.endsWith('.ts') ? '' : '.ts'}`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
});

type SqlValue = string | number | null | Uint8Array;
class D1Statement {
  private database: DatabaseSync;
  private sql: string;
  private values: SqlValue[];
  constructor(database: DatabaseSync, sql: string, values: SqlValue[] = []) { this.database = database; this.sql = sql; this.values = values; }
  bind(...values: SqlValue[]) { return new D1Statement(this.database, this.sql, values); }
  async first<T>() { return (this.database.prepare(this.sql).get(...this.values) as T | undefined) || null; }
  async all<T>() { return { results: this.database.prepare(this.sql).all(...this.values) as T[] }; }
  async run() { const result = this.database.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: Number(result.changes) } }; }
}
class D1Fixture {
  sqlite = new DatabaseSync(':memory:');
  constructor() { this.sqlite.exec(`CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL);
    CREATE INDEX records_owner_kind ON records(owner,kind,updated_at);`); }
  prepare(sql: string) { return new D1Statement(this.sqlite, sql); }
  async batch(statements: D1Statement[]) { this.sqlite.exec('BEGIN'); try { const results=[]; for (const statement of statements) results.push(await statement.run()); this.sqlite.exec('COMMIT'); return results; } catch (error) { this.sqlite.exec('ROLLBACK'); throw error; } }
  close() { this.sqlite.close(); }
}

const { get, keySet } = await import('../lib/oron/store.ts');
const { confirmPublicWatch, refreshPublicWatchSource } = await import('../lib/oron/public-watch-store.ts');
const { runPublicWatchNow, checkDuePublicWatches } = await import('../lib/oron/followups.ts');
const { localDateTime, zonedTimeToUtc } = await import('../lib/oron/schedule-time.ts');
const owner = 'bluesky-owner';
const did = 'did:plc:fgxcknpm4lhmzizgyqq73bo6';
const handle = 'nasa.bsky.social';
const messages: string[] = [];
let feed: Record<string, unknown>[] = [];
let denyRobots = false;
let calls: string[] = [];
let feedGate: Promise<void> | null = null;
const sha256 = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
const post = (rkey: string, text: string) => ({ post: { uri: `at://${did}/app.bsky.feed.post/${rkey}`, author: { did, handle }, record: { text, createdAt: '2026-10-29T12:00:00Z' } } });

async function fixture(t: { after(callback: () => void): void }) {
  const fake = new D1Fixture();
  runtimeEnv.DB = fake as unknown as D1Database;
  runtimeEnv.TELEGRAM_BOT_TOKEN = '12345:test-token';
  messages.length = 0; calls = []; feed = []; denyRobots = false; feedGate = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push(`${init?.method || 'GET'} ${url.href}`);
    if (url.hostname === 'api.telegram.org') {
      messages.push(String(JSON.parse(String(init?.body || '{}')).text || ''));
      return Response.json({ ok: true, result: { message_id: messages.length } });
    }
    assert.equal(url.hostname, 'public.api.bsky.app', `unexpected request: ${url.href}`);
    if (url.pathname === '/robots.txt') return new Response(denyRobots ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nAllow: /\n', { headers: { 'content-type': 'text/plain' } });
    if (url.pathname === '/xrpc/app.bsky.actor.getProfile') return Response.json({ did, handle });
    if (url.pathname === '/xrpc/app.bsky.feed.getAuthorFeed') { if (feedGate) await feedGate; return Response.json({ feed }); }
    throw new Error(`Unexpected Bluesky endpoint: ${url.href}`);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; fake.close(); });
  const now = Date.now();
  await keySet(`settings:${owner}`, JSON.stringify({ telegramChatId: 'private-chat', briefEnabled: false }));
  const insert = (id: string, kind: string, data: unknown, createdAt = now) => fake.sqlite.prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, owner, kind, JSON.stringify(data), createdAt, now);
  const proposal = { id: '11111111-1111-4111-8111-111111111111', expiresAt: now + 60_000, condition: 'bluesky_account' as const, username: handle, intervalMinutes: 60 };
  const confirm = async () => {
    insert('current', 'conversation', { status: 'active' });
    insert('turn-1', 'agent-run', { conversationId: 'current', status: 'pending', fence: 1, leaseUntil: now + 60_000, privacyRevision: 0 });
    insert('proposal-message', 'message', { role: 'assistant', conversationId: 'current', watchProposal: proposal });
    return confirmPublicWatch(owner, 'current', 'proposal-message', proposal, { id: 'turn-1', conversationId: 'current', fence: 1 });
  };
  return { fake, now, insert, confirm };
}

test('confirmation stores the exact public account DID and baseline without sending a message', { concurrency: false }, async t => {
  const { now, confirm } = await fixture(t);
  feed = [post('3kold', 'existing public post')];
  const watch = await confirm();
  assert.equal(watch.condition, 'bluesky_account');
  assert.equal(watch.username, handle);
  assert.equal(watch.did, did);
  assert.deepEqual(watch.blueskyPostHashes.map((row: string[]) => row[0]), [`at://${did}/app.bsky.feed.post/3kold`]);
  const source = await get(owner, 'source', watch.sourceId);
  assert.equal(source?.provider, 'bluesky-account');
  assert.equal(source?.did, did);
  assert.equal(messages.length, 0);
  assert.ok(calls.every(call => call.startsWith('GET https://public.api.bsky.app/')));
  assert.ok(watch.dueAt >= now + 60 * 60_000);
});

test('manual current-post digest is explicitly requested and deduplicated by its receipt', { concurrency: false }, async t => {
  const { now, confirm } = await fixture(t);
  feed = [post('3kold', 'existing public post')];
  const watch = await confirm();
  feed = [post('3knew', 'new public post')];
  const first = await runPublicWatchNow(owner, watch.id, { sendDigest: true }, now + 100);
  assert.equal(first.notified, true, `manual digest failed: ${first.reason}; requests=${JSON.stringify(calls)}`);
  assert.equal(first.matchCount, 1);
  assert.match(messages[0]!, /Current Bluesky posts/u);
  assert.match(messages[0]!, /new public post/u);
  assert.match(messages[0]!, new RegExp(`https://bsky\\.app/profile/${did.replaceAll(':', '\\:')}/post/3knew`));
  const duplicate = await runPublicWatchNow(owner, watch.id, { sendDigest: true }, now + 100);
  assert.equal(duplicate.notified, false);
  assert.equal(messages.length, 1);
});

test('scheduled check sends only new Bluesky posts and uses the dedicated monitor route', { concurrency: false }, async t => {
  const { fake, now, confirm } = await fixture(t);
  feed = [];
  const watch = await confirm();
  const { date } = localDateTime(now, 'Europe/London');
  const daytime = zonedTimeToUtc(date, '12:00', 'Europe/London');
  fake.sqlite.prepare("UPDATE records SET data=json_set(data,'$.dueAt',?) WHERE owner=? AND kind='watch' AND id=?").run(daytime - 1, owner, watch.id);
  feed = [post('3knew', 'scheduled public post')];
  const result = await checkDuePublicWatches(owner, daytime);
  assert.deepEqual(result, { checked: 1, notified: 1 }, `scheduled result ${JSON.stringify(result)}; requests=${JSON.stringify(calls)}`);
  assert.match(messages[0]!, /New or edited Bluesky posts/u);
  assert.match(messages[0]!, /scheduled public post/u);
  const saved = await get(owner, 'watch', watch.id);
  assert.deepEqual(saved?.blueskyPostHashes, [[`at://${did}/app.bsky.feed.post/3knew`, await sha256('scheduled public post')]]);
  assert.equal((await get(owner, 'source', watch.sourceId))?.revision, 2);
});

test('robots denial and an empty current window preserve the last non-empty Bluesky baseline', { concurrency: false }, async t => {
  const { confirm } = await fixture(t);
  feed = [post('3kold', 'existing public post')];
  const watch = await confirm();
  const source = await get(owner, 'source', watch.sourceId);
  const before = source?.content;
  denyRobots = true;
  await assert.rejects(refreshPublicWatchSource(owner, source!), /robots policy does not allow/u);
  assert.equal((await get(owner, 'source', watch.sourceId))?.content, before);
  denyRobots = false;
  feed = [];
  await assert.rejects(refreshPublicWatchSource(owner, source!), /empty post window/u);
  assert.equal((await get(owner, 'source', watch.sourceId))?.content, before);
  assert.equal(messages.length, 0);
});

test('automatic checks defer at both 01:00 and 23:00 London and resume at 07:00', { concurrency: false }, async t => {
  for (const time of ['01:00', '23:00']) await t.test(time, async st => {
    const { fake, confirm } = await fixture(st);
    feed = [];
    const watch = await confirm();
    const date = localDateTime(Date.now(), 'Europe/London').date;
    const quietAt = zonedTimeToUtc(date, time, 'Europe/London');
    fake.sqlite.prepare("UPDATE records SET data=json_set(data,'$.dueAt',?) WHERE owner=? AND kind='watch' AND id=?").run(quietAt - 1, owner, watch.id);
    const callsBeforeCheck = calls.length;
    const result = await checkDuePublicWatches(owner, quietAt);
    assert.deepEqual(result, { checked: 1, notified: 0 });
    assert.equal(messages.length, 0);
    assert.ok(calls.slice(callsBeforeCheck).every(call => !call.includes('/xrpc/')));
    const saved = await get(owner, 'watch', watch.id);
    const nextDate = time === '23:00' ? (await import('../lib/oron/schedule-time.ts')).addLocalDays(date, 1) : date;
    assert.equal(saved?.dueAt, zonedTimeToUtc(nextDate, '07:00', 'Europe/London'));
  });
});

test('a Telegram-accepted digest stays deduplicated when the final watch progress write fails', { concurrency: false }, async t => {
  const { fake, now, confirm } = await fixture(t);
  feed = [];
  const watch = await confirm();
  const { date } = localDateTime(now, 'Europe/London');
  const daytime = zonedTimeToUtc(date, '12:00', 'Europe/London');
  fake.sqlite.prepare("UPDATE records SET data=json_set(data,'$.dueAt',?) WHERE owner=? AND kind='watch' AND id=?").run(daytime - 1, owner, watch.id);
  fake.sqlite.exec(`CREATE TRIGGER fail_bluesky_progress BEFORE UPDATE ON records WHEN NEW.owner='${owner}' AND NEW.kind='watch' AND instr(NEW.data,'\"lastNotifiedHash\"')>0 BEGIN SELECT RAISE(FAIL,'simulated progress write failure'); END`);
  feed = [post('3knew', 'accepted once')];
  const first = await checkDuePublicWatches(owner, daytime);
  assert.deepEqual(first, { checked: 0, notified: 1 });
  assert.equal(messages.length, 1);
  const sentReceipt = fake.sqlite.prepare("SELECT value FROM keys WHERE key LIKE 'watch-delivery:%'").get() as { value: string };
  assert.equal(JSON.parse(sentReceipt.value).status, 'sent');
  const second = await checkDuePublicWatches(owner, daytime);
  assert.deepEqual(second, { checked: 1, notified: 0 });
  assert.equal(messages.length, 1);
});

test('pause and delete during an in-flight Bluesky read prevent delivery and stale progress writes', { concurrency: false }, async t => {
  const { stopFollowup, deleteFollowup } = await import('../lib/oron/followups.ts');
  for (const action of ['pause', 'delete'] as const) await t.test(action, async st => {
    const { confirm: create } = await fixture(st);
    feed = [];
    const current = await create();
    feed = [post(`3krace${action}`, `must not send after ${action}`)];
    let reachedFeed!: () => void;
    let releaseFeed!: () => void;
    const reached = new Promise<void>(resolve => { reachedFeed = resolve; });
    feedGate = new Promise<void>(resolve => { releaseFeed = resolve; });
    const pending = runPublicWatchNow(owner, current.id, { sendDigest: true }, Date.now() + 100);
    await new Promise<void>(resolve => {
      const poll = () => calls.some(call => call.includes('/xrpc/app.bsky.feed.getAuthorFeed')) ? (reachedFeed(), resolve()) : setTimeout(poll, 0);
      poll();
    });
    await reached;
    if (action === 'pause') await stopFollowup(owner, current.id);
    else await deleteFollowup(owner, current.id);
    releaseFeed(); feedGate = null;
    const result = await pending;
    assert.equal(result.notified, false);
    assert.equal(messages.length, 0);
  });
});
