import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';

const runtimeEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronMastodonLifecycleEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronMastodonLifecycleEnv', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'data:text/javascript,export const getChatGPTUser=async()=>null', shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../${specifier.slice(2)}${specifier.endsWith('.ts') ? '' : '.ts'}`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});

type SqlValue = string | number | null | Uint8Array;
let failWatchUpdateAfterTelegram = false;
let failNextWatchProgressUpdate = false;
class D1Statement {
  private database: DatabaseSync;
  private sql: string;
  private values: SqlValue[];
  constructor(database: DatabaseSync, sql: string, values: SqlValue[] = []) { this.database = database; this.sql = sql; this.values = values; }
  bind(...values: SqlValue[]) { return new D1Statement(this.database, this.sql, values); }
  async first<T>() { return (this.database.prepare(this.sql).get(...this.values) as T | undefined) || null; }
  async all<T>() { return { results: this.database.prepare(this.sql).all(...this.values) as T[] }; }
  async run() {
    if (failNextWatchProgressUpdate && this.sql.startsWith('UPDATE records SET data=?') && this.values[3] === 'mastodon-watch') { failNextWatchProgressUpdate = false; throw new Error('fixture post-send watch write failure'); }
    const result = this.database.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: Number(result.changes) } };
  }
}
class D1Fixture {
  sqlite = new DatabaseSync(':memory:');
  constructor() { this.sqlite.exec(`CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL);
    CREATE INDEX records_owner_kind ON records(owner,kind,updated_at);`); }
  prepare(sql: string) { return new D1Statement(this.sqlite, sql); }
  async batch(statements: D1Statement[]) { this.sqlite.exec('BEGIN'); try { const results = []; for (const statement of statements) results.push(await statement.run()); this.sqlite.exec('COMMIT'); return results; } catch (error) { this.sqlite.exec('ROLLBACK'); throw error; } }
  close() { this.sqlite.close(); }
}

const { get, keySet } = await import('../lib/oron/store.ts');
const { confirmPublicWatch, refreshPublicWatchSource } = await import('../lib/oron/public-watch-store.ts');
const { runPublicWatchNow, checkDuePublicWatches } = await import('../lib/oron/followups.ts');
const { localDateTime, addLocalDays, zonedTimeToUtc } = await import('../lib/oron/schedule-time.ts');
const owner = 'mastodon-owner';
const telegramMessages: string[] = [];
let statuses: Record<string, unknown>[] = [];
let requests: string[] = [];
let raceAction: (() => void) | null = null;
let robotsDeny = false;
const account = { id: '1', acct: 'alice', url: 'https://mastodon.social/@alice', locked: false, indexable: true };
const status = (id: string, content: string) => ({ id, created_at: '2026-10-29T12:00:00Z', url: `https://mastodon.social/@alice/${id}`, visibility: 'public', content: `<p>${content}</p>` });
const hash = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');

async function fixture(t: { after(callback: () => void): void }) {
  const fake = new D1Fixture();
  runtimeEnv.DB = fake as unknown as D1Database;
  runtimeEnv.TELEGRAM_BOT_TOKEN = '12345:test-token';
  telegramMessages.length = 0; requests = []; raceAction = null; robotsDeny = false; failWatchUpdateAfterTelegram = false; failNextWatchProgressUpdate = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(`${init?.method || 'GET'} ${url.href}`);
    if (url.hostname === 'api.telegram.org') {
      telegramMessages.push(String(JSON.parse(String(init?.body || '{}')).text || ''));
      if (failWatchUpdateAfterTelegram) { failWatchUpdateAfterTelegram = false; failNextWatchProgressUpdate = true; }
      return Response.json({ ok: true, result: { message_id: telegramMessages.length } });
    }
    assert.equal(url.hostname, 'mastodon.social', `unexpected request: ${url.href}`);
    if (url.pathname === '/robots.txt') return new Response(robotsDeny ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nDisallow: /api/v1/instance/domain_blocks\n', { headers: { 'content-type': 'text/plain' } });
    if (url.pathname === '/api/v2/search') return Response.json({ accounts: [account], statuses: [], hashtags: [] });
    if (url.pathname === '/api/v1/accounts/1') return Response.json(account);
    if (url.pathname === '/api/v1/accounts/1/statuses') { raceAction?.(); raceAction = null; return Response.json(statuses); }
    throw new Error(`Unexpected Mastodon endpoint: ${url.href}`);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; fake.close(); });
  const now = Date.now();
  await keySet(`settings:${owner}`, JSON.stringify({ telegramChatId: 'private-chat', briefEnabled: false }));
  const insert = (id: string, kind: string, data: unknown, createdAt = now) => fake.sqlite.prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, owner, kind, JSON.stringify(data), createdAt, now);
  const initialItem = async (id: string, text: string) => ({ id, createdAt: '2026-10-29T12:00:00.000Z', url: `https://mastodon.social/@alice/${id}`, summary: text, contentHash: await hash(text) });
  const seed = async (items: Array<{id:string;contentHash:string}> = [], dueAt = now - 1) => {
    const sourceContent = JSON.stringify({ account: { handle: '@alice@mastodon.social', url: 'https://mastodon.social/@alice' }, items, coverage: 'fixture coverage' });
    const source = { provider: 'mastodon-account', username: 'alice', title: 'Mastodon @alice@mastodon.social', url: 'https://mastodon.social/@alice', content: sourceContent, status: 'ready', accessStatus: 'available', revision: 1, syncedAt: now - 60_000, coverage: 'fixture coverage' };
    const watch = { title: source.title, detail: source.coverage, kind: 'watch', condition: 'mastodon_account', username: 'alice', sourceId: 'mastodon-source', sourceUrl: source.url, mastodonStatusHashes: items.map(item => [item.id, item.contentHash]), observedHash: 'fixture-baseline', intervalMinutes: 60, status: 'active', monitorState: 'watching', dueAt };
    insert('mastodon-source', 'source', source, now - 120_000);
    insert('mastodon-watch', 'watch', watch, now - 120_000);
    return { source, watch, initialItem };
  };
  return { fake, now, insert, seed, initialItem };
}

test('confirmation reads only the chosen local public account and persists the exact canonical baseline', { concurrency: false }, async t => {
  const { now, insert } = await fixture(t);
  statuses = [status('100', 'existing post')];
  const proposal = { id: '11111111-1111-4111-8111-111111111111', expiresAt: now + 60_000, condition: 'mastodon_account' as const, username: 'alice', intervalMinutes: 1440 };
  const conversationId = 'conversation-1', turnId = 'turn-1';
  insert(conversationId, 'conversation', { status: 'active' });
  insert(turnId, 'agent-run', { conversationId, status: 'pending', fence: 1, leaseUntil: now + 60_000, privacyRevision: 0 });
  insert('proposal-message', 'message', { role: 'assistant', conversationId, watchProposal: proposal });
  const saved = await confirmPublicWatch(owner, conversationId, 'proposal-message', proposal, { id: turnId, conversationId, fence: 1 });
  assert.equal(saved.condition, 'mastodon_account');
  assert.equal(saved.username, 'alice');
  assert.deepEqual(saved.mastodonStatusHashes.map((item: string[]) => item[0]), ['100']);
  assert.equal(telegramMessages.length, 0);
  assert.ok(requests.every(request => request.startsWith('GET https://mastodon.social/')));
});

test('manual current digest sends the current statuses once and ordinary preview remains send-free', { concurrency: false }, async t => {
  const { now, seed, initialItem } = await fixture(t);
  const item = await initialItem('101', 'new public post');
  const sourceItems = [item];
  await seed(sourceItems);
  statuses = [status('101', 'new public post')];
  const preview = await runPublicWatchNow(owner, 'mastodon-watch', {}, now);
  assert.equal(preview.checked, true, `preview failed: ${preview.reason}; requests=${JSON.stringify(requests)}; source=${JSON.stringify(await get(owner,'source','mastodon-source'))}; watch=${JSON.stringify(await get(owner,'watch','mastodon-watch'))}`);
  assert.equal(preview.notified, false);
  assert.equal(telegramMessages.length, 0);
  const result = await runPublicWatchNow(owner, 'mastodon-watch', { sendDigest: true }, now + 1);
  assert.equal(result.notified, true, `manual digest failed: ${result.reason}; requests=${JSON.stringify(requests)}`);
  assert.match(telegramMessages[0]!, /Current Mastodon statuses/u);
  assert.match(telegramMessages[0]!, /new public post/u);
  assert.match(telegramMessages[0]!, /https:\/\/mastodon\.social\/@alice\/101/u);
  const duplicate = await runPublicWatchNow(owner, 'mastodon-watch', { sendDigest: true }, now + 1);
  assert.equal(duplicate.notified, false);
  assert.equal(telegramMessages.length, 1);
});

test('successful Telegram delivery remains deduplicated when post-send watch persistence fails', { concurrency: false }, async t => {
  const { now, seed } = await fixture(t);
  await seed([], now - 1);
  statuses = [status('107', 'delivered before persistence failure')];
  failWatchUpdateAfterTelegram = true;
  const first = await runPublicWatchNow(owner, 'mastodon-watch', { sendDigest: true }, now + 1);
  assert.equal(first.notified, true);
  assert.match(first.reason, /sent receipt prevents duplicate/u);
  assert.equal(telegramMessages.length, 1);
  const retry = await runPublicWatchNow(owner, 'mastodon-watch', { sendDigest: true }, now + 1);
  assert.equal(retry.notified, false);
  assert.match(retry.reason, /already sent|uncertain/u);
  assert.equal(telegramMessages.length, 1, 'a successful send receipt must never be downgraded to failed');
});

test('scheduled checks send a new status once and preserve unknown timestamp semantics', { concurrency: false }, async t => {
  const daytimeAt = Date.parse('2026-11-16T12:00:00Z');
  t.mock.method(Date, 'now', () => daytimeAt);
  const { fake, now, seed } = await fixture(t);
  await seed([], now - 1);
  statuses = [status('102', 'scheduled update')];
  const first = await checkDuePublicWatches(owner, daytimeAt);
  assert.deepEqual(first, { checked: 1, notified: 1 }, `scheduled check result: ${JSON.stringify(first)}; requests=${JSON.stringify(requests)}`);
  assert.match(telegramMessages[0]!, /New or edited Mastodon statuses/u);
  assert.match(telegramMessages[0]!, /Published: 2026-10-29T12:00:00\.000Z/u);
  const saved = await get(owner, 'watch', 'mastodon-watch');
  assert.deepEqual(saved?.mastodonStatusHashes, [[ '102', await hash('scheduled update') ]]);
  assert.equal((await get(owner, 'source', 'mastodon-source'))?.revision, 2);
  const duplicateWindow = await checkDuePublicWatches(owner, daytimeAt + 61 * 60_000);
  assert.equal(duplicateWindow.notified, 0);
  assert.equal(telegramMessages.length, 1);
  const raw = fake.sqlite.prepare('SELECT data FROM records WHERE id=?').get('mastodon-watch') as { data: string };
  assert.equal(JSON.parse(raw.data).monitorState, 'watching');
});

test('automatic checks defer at 01:00 and 23:00 London without fetching or advancing lastCheckedAt', { concurrency: false }, async t => {
  const { fake, seed } = await fixture(t);
  const { date } = localDateTime(Date.now(), 'Europe/London');
  await seed([], Date.now() - 1);
  const priorChecked = 123456;
  fake.sqlite.prepare("UPDATE records SET data=json_set(data,'$.lastCheckedAt',?) WHERE id=?").run(priorChecked, 'mastodon-watch');
  for (const [localTime, expectedDate] of [['01:00', date], ['23:00', addLocalDays(date, 1)]] as const) {
    const instant = zonedTimeToUtc(date, localTime, 'Europe/London');
    fake.sqlite.prepare("UPDATE records SET data=json_set(data,'$.dueAt',?) WHERE id=?").run(instant - 1, 'mastodon-watch');
    const before = requests.length;
    const result = await checkDuePublicWatches(owner, instant);
    assert.equal(result.checked, 1, `quiet check result: ${JSON.stringify(result)}; requests=${JSON.stringify(requests)}`);
    assert.equal(result.notified, 0);
    assert.equal(requests.length, before, 'quiet-hour automatic checks do not touch Mastodon or Telegram');
    const saved = await get(owner, 'watch', 'mastodon-watch');
    assert.equal(saved?.lastCheckedAt, priorChecked);
    assert.equal(saved?.lastCheckAttemptAt, instant);
    assert.equal(saved?.dueAt, zonedTimeToUtc(expectedDate, '07:00', 'Europe/London'));
  }
  assert.equal(telegramMessages.length, 0);
});

test('an empty status window preserves an existing nonempty source baseline', { concurrency: false }, async t => {
  const { seed } = await fixture(t);
  await seed([await (async () => ({ id: '103', createdAt: null, url: 'https://mastodon.social/@alice/103', summary: 'stored post', contentHash: await hash('stored post') }))()]);
  statuses = [];
  const source = await get(owner, 'source', 'mastodon-source');
  const before = source?.content;
  await assert.rejects(refreshPublicWatchSource(owner, source!), /empty status window/u);
  assert.equal((await get(owner, 'source', 'mastodon-source'))?.content, before);
  assert.equal(telegramMessages.length, 0);
});

test('robots denial is surfaced and preserves the existing Mastodon baseline', { concurrency: false }, async t => {
  const { now, seed } = await fixture(t);
  const item = { id: '105', createdAt: null, url: 'https://mastodon.social/@alice/105', summary: 'stored post', contentHash: await hash('stored post') };
  await seed([item]);
  robotsDeny = true;
  const before = (await get(owner, 'source', 'mastodon-source'))?.content;
  const result = await runPublicWatchNow(owner, 'mastodon-watch', { sendDigest: true }, now + 1);
  assert.equal(result.checked, false);
  assert.match(result.reason, /robots policy does not allow/u);
  assert.equal((await get(owner, 'source', 'mastodon-source'))?.content, before);
  assert.equal(telegramMessages.length, 0);
});

test('a paused watch racing a refresh does not send a digest', { concurrency: false }, async t => {
  const { fake, now, seed } = await fixture(t);
  const item = await (async () => ({ id: '104', createdAt: null, url: 'https://mastodon.social/@alice/104', summary: 'racing post', contentHash: await hash('racing post') }))();
  await seed([item]);
  statuses = [status('104', 'racing post')];
  raceAction = () => { fake.sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','stopped') WHERE id=?").run('mastodon-watch'); };
  const result = await runPublicWatchNow(owner, 'mastodon-watch', { sendDigest: true }, now + 1);
  assert.equal(result.notified, false);
  assert.match(result.reason, /changed during its check/u);
  assert.equal(telegramMessages.length, 0);
});

test('deleting a watch during its refresh prevents source recreation and Telegram delivery', { concurrency: false }, async t => {
  const { fake, now, seed } = await fixture(t);
  const item = { id: '106', createdAt: null, url: 'https://mastodon.social/@alice/106', summary: 'delete race', contentHash: await hash('delete race') };
  await seed([item]);
  statuses = [status('106', 'delete race')];
  raceAction = () => { fake.sqlite.prepare("DELETE FROM records WHERE id IN ('mastodon-watch','mastodon-source')").run(); };
  const result = await runPublicWatchNow(owner, 'mastodon-watch', { sendDigest: true }, now + 1);
  assert.equal(result.notified, false);
  assert.equal(await get(owner, 'watch', 'mastodon-watch'), null);
  assert.equal(await get(owner, 'source', 'mastodon-source'), null);
  assert.equal(telegramMessages.length, 0);
});
