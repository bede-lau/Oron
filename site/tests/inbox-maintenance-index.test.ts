import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'maintenance-test:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'maintenance-test:identity', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'maintenance-test:env') return { format: 'module', source: 'export const env={};', shortCircuit: true };
    if (url === 'maintenance-test:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});
const { inboxStore } = await import('../lib/oron/inbox.ts');

type Statement = { bind: (...values: SQLInputValue[]) => Statement; first: () => Promise<Record<string, unknown> | null>; run: () => Promise<{ meta: { changes: number } }> };

test('maintenance uses indexed literal ranges and preserves expiration and redaction', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  const deletions: { sql: string; values: SQLInputValue[] }[] = [];
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async () => (sqlite.prepare(sql).get(...values) as Record<string, unknown> | undefined) ?? null,
    run: async () => {
      if (sql.startsWith('DELETE FROM keys')) deletions.push({ sql, values });
      return { meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } };
    },
  });
  const now = 1_000_000_000;
  const store = inboxStore({ prepare } as unknown as D1Database, { now: () => now, generate: async () => { throw new Error('not used'); } });
  const owner = `長${'x'.repeat(100)}%_:'); DROP TABLE keys;--:😀`;
  const insert = sqlite.prepare('INSERT INTO keys VALUES(?,?,?)');
  const expired = JSON.stringify({ expiresAt: now - 1 });
  const atBoundary = JSON.stringify({ expiresAt: now });
  const future = JSON.stringify({ expiresAt: now + 1 });
  const review = `inbox-review:${owner}:`, edit = `inbox-edit:${owner}:`;
  for (const [key, value] of [
    [review + 'expired', expired], [review + 'boundary', atBoundary], [edit + 'expired', expired],
    [review + 'future', future], [edit + 'future', future], [review + 'invalid', '{invalid'],
    [edit + 'missing', '{}'], [review.slice(0, -1) + ';adjacent', expired],
    [review.slice(0, -1) + '9adjacent', expired], [`inbox-review:${owner.replace('%_', 'ZZ')}:other`, expired],
    [`inbox-other:${owner}:expired`, expired],
  ]) insert.run(key, value, 1);
  const old = { text: 'reply', event: { text: 'contact', senderName: 'name', image: { data: 'secret' } }, status: 'approved', evidence: ['secret'], citations: ['secret'], connectionGuards: ['secret'], sourceIds: ['secret'], memoryIds: ['secret'], wikiIds: ['secret'], review: { nonce: 'secret' }, lease: {}, calendarCheck: {}, imageKey: 'secret', needsInput: 'secret' };
  const cutoff = now - 7 * 24 * 60 * 60 * 1000;
  const record = sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');
  record.run('old', owner, 'inbox-draft', JSON.stringify(old), cutoff - 1, 1);
  record.run('boundary', owner, 'inbox-draft', JSON.stringify(old), cutoff, 1);
  record.run('other', 'other-owner', 'inbox-draft', JSON.stringify(old), cutoff - 1, 1);
  await store.maintain(owner);
  const remaining = (sqlite.prepare('SELECT key FROM keys ORDER BY key').all() as { key: string }[]).map(row => row.key).filter(key => !key.startsWith('inbox-retention-through:'));
  assert.equal(remaining.length, 8);
  for (const key of [review + 'expired', review + 'boundary', edit + 'expired']) assert.ok(!remaining.includes(key));
  for (const key of [review + 'future', edit + 'future', review + 'invalid', edit + 'missing', review.slice(0, -1) + ';adjacent', review.slice(0, -1) + '9adjacent', `inbox-review:${owner.replace('%_', 'ZZ')}:other`, `inbox-other:${owner}:expired`]) assert.ok(remaining.includes(key));
  const rows = sqlite.prepare('SELECT id,data,updated_at FROM records ORDER BY id').all() as { id: string; data: string; updated_at: number }[];
  const redacted = JSON.parse(rows.find(row => row.id === 'old')!.data);
  assert.equal(redacted.text, ''); assert.deepEqual(redacted.event, { text: '', senderName: '', image: null });
  assert.equal(redacted.status, 'superseded');
  for (const field of ['evidence', 'citations', 'connectionGuards', 'sourceIds', 'memoryIds', 'wikiIds']) assert.deepEqual(redacted[field], []);
  for (const field of ['review', 'lease', 'calendarCheck', 'imageKey', 'needsInput']) assert.equal(field in redacted, false);
  assert.equal(rows.find(row => row.id === 'old')!.updated_at, now);
  for (const id of ['boundary', 'other']) assert.deepEqual(JSON.parse(rows.find(row => row.id === id)!.data), old);
  assert.equal(deletions.length, 1);
  const plan = sqlite.prepare('EXPLAIN QUERY PLAN ' + deletions[0].sql).all(...deletions[0].values) as { detail: string }[];
  assert.equal(plan.filter(row => /SEARCH keys USING COVERING INDEX sqlite_autoindex_keys_1 \(key>\? AND key<\?\)/.test(row.detail)).length, 2, JSON.stringify(plan));
  assert.ok(!plan.some(row => /SCAN keys/.test(row.detail)), JSON.stringify(plan));
  const oldPlan = sqlite.prepare('EXPLAIN QUERY PLAN DELETE FROM keys WHERE (substr(key,1,length(?))=? OR substr(key,1,length(?))=?) AND CASE WHEN json_valid(value) THEN CAST(json_extract(value,\'$.expiresAt\') AS REAL)<=? ELSE 0 END').all(review, review, edit, edit, now) as { detail: string }[];
  assert.ok(oldPlan.some(row => /SCAN keys/.test(row.detail)));
});


test('indexed deletion matches original substr deletion for opaque owners and key storage classes', async () => {
  for (const owner of ['a\0hidden', 'wild%_:長😀:x', 'plain']) {
    const sqlite = new DatabaseSync(':memory:');
    try {
      sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE baseline (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
      const now = 1_000_000_000, review = `inbox-review:${owner}:`, edit = `inbox-edit:${owner}:`;
      const insert = sqlite.prepare('INSERT INTO keys VALUES(?,?,1)');
      for (const [key, value] of [
        [review + 'expired', '{"expiresAt":1}'], [edit + 'boundary', `{"expiresAt":${now}}`],
        [review + 'nul\0tail', '{"expiresAt":1}'], [edit + 'future', `{"expiresAt":${now + 1}}`],
        [edit + 'invalid', '{invalid'], [review + 'missing', '{}'],
        [review.slice(0, -1) + ';adjacent', '{"expiresAt":1}'], ['unrelated', '{"expiresAt":1}'],
        [Buffer.from(review + 'blob'), '{"expiresAt":1}'],
      ] as [string | Uint8Array, string][]) insert.run(key, value);
      sqlite.exec('INSERT INTO baseline SELECT * FROM keys');
      sqlite.prepare("DELETE FROM baseline WHERE (substr(key,1,length(?))=? OR substr(key,1,length(?))=?) AND CASE WHEN json_valid(value) THEN CAST(json_extract(value,'$.expiresAt') AS REAL)<=? ELSE 0 END").run(review, review, edit, edit, now);
      const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
        bind: (...bound) => prepare(sql, bound),
        first: async () => (sqlite.prepare(sql).get(...values) as Record<string, unknown> | undefined) ?? null,
        run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
      });
      const store = inboxStore({ prepare } as unknown as D1Database, { now: () => now, generate: async () => { throw new Error('not used'); } });
      await store.maintain(owner);
      const rows = (table: string) => sqlite.prepare(`SELECT typeof(key) AS type, hex(key) AS key, value FROM ${table} WHERE CAST(key AS TEXT) NOT LIKE 'inbox-retention-through:%' ORDER BY type,key`).all();
      assert.deepEqual(rows('keys'), rows('baseline'), `owner ${JSON.stringify(owner)}`);
    } finally { sqlite.close(); }
  }
});
