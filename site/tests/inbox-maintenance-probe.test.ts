import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'probe-test:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'probe-test:identity', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'probe-test:env') return { format: 'module', source: 'export const env={};', shortCircuit: true };
    if (url === 'probe-test:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});
const { inboxStore } = await import('../lib/oron/inbox.ts');

const DAY = 24 * 60 * 60 * 1000, RETENTION = 7 * DAY, OWNER = 'owner';
const content = (status = 'approved') => JSON.stringify({ text: 'reply', event: { text: 'contact', senderName: 'name' }, status, evidence: ['e'], citations: ['c'], connectionGuards: [], sourceIds: [], memoryIds: [], wikiIds: [], review: { nonce: 'n' } });
const scrubbed = JSON.stringify({ text: '', event: { text: '', senderName: '', image: null }, status: 'superseded', evidence: [], citations: [], connectionGuards: [], sourceIds: [], memoryIds: [], wikiIds: [] });

/** A D1-shaped wrapper over node:sqlite that records every statement and can fail chosen ones. */
function harness(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE INDEX records_owner_kind ON records(owner,kind,updated_at); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);');
  const log: string[] = []; let failing: ((sql: string) => boolean) | null = null;
  const prepare = (sql: string, values: SQLInputValue[] = []) => ({
    bind: (...bound: SQLInputValue[]) => prepare(sql, bound),
    first: async () => { log.push(sql); if (failing?.(sql)) throw new Error('D1 DB is overloaded. Too many resources consumed within a 10 second window'); return (sqlite.prepare(sql).get(...values) as Record<string, unknown> | undefined) ?? null; },
    all: async () => { log.push(sql); if (failing?.(sql)) throw new Error('D1 DB is overloaded. Too many resources consumed within a 10 second window'); return { results: sqlite.prepare(sql).all(...values) }; },
    run: async () => { log.push(sql); if (failing?.(sql)) throw new Error('D1 DB is overloaded. Too many resources consumed within a 10 second window'); return { meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }; },
  });
  let clock = Date.UTC(2026, 10, 4, 12, 0, 0);
  const store = (nowFn = () => clock) => inboxStore({ prepare } as unknown as D1Database, { now: nowFn, generate: async () => { throw new Error('not used'); } });
  const insert = sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');
  const seed = (id: string, createdAt: number, data = content()) => insert.run(id, OWNER, 'inbox-draft', data, createdAt, createdAt);
  const data = (id: string) => (sqlite.prepare('SELECT data FROM records WHERE id=?').get(id) as { data: string }).data;
  const watermark = () => sqlite.prepare("SELECT value,updated_at FROM keys WHERE key='inbox-retention-through:owner'").get() as { value: string; updated_at: number } | undefined;
  return { sqlite, log, store, seed, data, watermark, get clock() { return clock; }, set clock(v: number) { clock = v; }, fail: (fn: ((sql: string) => boolean) | null) => { failing = fn; } };
}
const UPDATE = /^UPDATE records SET data=json_remove/;

test('per-poll semantics: a row that crosses the cutoff is scrubbed on the very next call; between crossings a poll costs one marker read, one bounded probe and the keys delete', async t => {
  const h = harness(t); const store = h.store();
  for (let i = 0; i < 300; i++) h.seed(`fresh${i}`, h.clock - (i % 6) * DAY);
  for (let i = 0; i < 40; i++) h.seed(`aged${i}`, h.clock - RETENTION - (i + 1) * 1000);
  await store.maintain(OWNER);
  for (let i = 0; i < 40; i++) assert.equal(h.data(`aged${i}`), scrubbed, `aged${i} scrubbed on the first call`);
  assert.equal(h.data('fresh0'), content());
  assert.equal(h.log.filter(s => UPDATE.test(s)).length, 1, 'the first call ran one unbounded pass');
  h.log.length = 0;
  for (let poll = 0; poll < 24; poll++) { h.clock += 2_500; await store.maintain(OWNER); }
  assert.equal(h.log.filter(s => UPDATE.test(s)).length, 0, 'no draft rewalk while nothing crossed the cutoff');
  assert.equal(h.log.length, 24 * 3, 'marker read + probe + keys delete per poll');
  const plan = (h.sqlite.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM records WHERE owner=? AND kind='inbox-draft' AND created_at>=? AND created_at<? LIMIT 1").all(OWNER, 0, 1) as { detail: string }[]).map(r => r.detail).join(' | ');
  assert.match(plan, /SEARCH records USING (?:COVERING )?INDEX records_owner_kind \(owner=\? AND kind=\?\)/, plan);
  // fresh5 was created 5 days ago; move the clock so it crosses the cutoff, then one poll later it is scrubbed.
  h.clock += 2 * DAY + 1;
  h.log.length = 0; await store.maintain(OWNER);
  assert.equal(h.data('fresh5'), scrubbed, 'crossing scrubbed on the next poll');
  assert.equal(h.data('fresh0'), content(), 'younger rows untouched');
  assert.equal(h.log.filter(s => UPDATE.test(s)).length, 1);
  assert.equal(h.watermark()!.value, String(h.clock - RETENTION), 'watermark advanced to the cutoff of the completed pass');
});

test('crashes between probe, update and stamp are repeated on the next call and never advance the watermark early', async t => {
  const h = harness(t); const store = h.store();
  await store.maintain(OWNER); const stamped = h.watermark()!;
  h.clock += 60_000; h.seed('late', h.clock - RETENTION - 1);
  h.fail(sql => UPDATE.test(sql));
  await assert.rejects(store.maintain(OWNER), /overloaded/);
  assert.equal(h.data('late'), content(), 'content survives the failed pass');
  assert.deepEqual(h.watermark(), stamped, 'watermark unchanged after a failed update');
  h.fail(sql => /^INSERT INTO keys/.test(sql));
  await assert.rejects(store.maintain(OWNER), /overloaded/);
  assert.equal(h.data('late'), scrubbed, 'the update ran before the failed stamp');
  assert.deepEqual(h.watermark(), stamped, 'a crash before the stamp leaves the watermark behind');
  h.fail(null); h.log.length = 0;
  await store.maintain(OWNER);
  assert.equal(h.log.filter(s => UPDATE.test(s)).length, 1, 'the unstamped range is rewalked (idempotent) and then stamped');
  assert.equal(h.watermark()!.value, String(h.clock - RETENTION));
});

test('overlapping workers and a clock rollback: both pollers stay correct, the watermark never moves past content, and rows crossing later are still scrubbed on the next poll', async t => {
  const h = harness(t);
  const a = h.store(), b = h.store(() => h.clock - 400);
  h.seed('x', h.clock - RETENTION - 5_000);
  await Promise.all([a.maintain(OWNER), b.maintain(OWNER)]);
  assert.equal(h.data('x'), scrubbed);
  const mark = Number(h.watermark()!.value);
  assert.ok(mark === h.clock - RETENTION || mark === h.clock - 400 - RETENTION, 'the watermark is one of the two workers\' cutoffs');
  h.seed('y', mark + 1); h.clock += 2 * DAY; // y crosses only once the clock moves on
  h.clock -= 3 * DAY; // rollback: cutoff is now below the watermark
  h.log.length = 0; await a.maintain(OWNER);
  assert.equal(h.log.filter(s => UPDATE.test(s)).length, 0, 'an inverted range is empty, not an error');
  assert.equal(Number(h.watermark()!.value), mark, 'the watermark does not regress on rollback');
  h.clock += 3 * DAY; await a.maintain(OWNER);
  assert.equal(h.data('y'), scrubbed, 'after the clock recovers the crossing is scrubbed on the next poll');
});

test('watermark limits, stated as regressions: a row backfilled with created_at below the watermark, or content written back onto an aged row by direct SQL, is not scrubbed by the bounded probe; the write paths never do either (created_at is always now(), update() is a full-record CAS)', async t => {
  const h = harness(t); const store = h.store();
  await store.maintain(OWNER);
  h.clock += 10_000;
  h.seed('backfill', Number(h.watermark()!.value) - DAY);
  h.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('old', OWNER, 'inbox-draft', scrubbed, Number(h.watermark()!.value) - 2 * DAY, 1);
  h.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(content(), 'old');
  await store.maintain(OWNER);
  assert.equal(h.data('backfill'), content(), 'REGRESSION vs per-poll full pass: below-watermark backfill is not seen by the probe');
  assert.equal(h.data('old'), content(), 'REGRESSION vs per-poll full pass: reintroduced content on an aged row is not seen by the probe');
  h.clock += 60 * 60_000;
  await store.maintain(OWNER);
  assert.equal(h.data('backfill'), scrubbed, 'the hourly unbounded pass clears both, bounding the exposure to one hour');
  assert.equal(h.data('old'), scrubbed);
});
