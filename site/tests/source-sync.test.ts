import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { env } from 'cloudflare:workers';
import { syncAllSources,syncSource } from '../lib/oron/sources.ts';
import { isRevokedSourceCoolingDown,REVOKED_SOURCE_RETRY_MS } from '../lib/oron/source-sync.ts';

test('bulk sync selects source metadata without loading bodies or internal sources', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)');
  const insert = sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  insert.run('note-1', 'owner', 'source', JSON.stringify({ provider: 'note', title: 'Saved note', content: 'x'.repeat(60_000), captureKey: 'captures/private' }), 1, 1);
  insert.run('managed-1', 'owner', 'source', JSON.stringify({ provider: 'public-page', title: 'Managed watch', content: 'managed body' }), 2, 2);
  insert.run('internal-1', 'owner', 'source', JSON.stringify({ provider: 'github', title: 'Private provenance', content: 'private body', internalOnly: true }), 3, 3);

  const queries: string[] = [];
  const database = {
    prepare(sql: string) {
      queries.push(sql);
      return { bind: (...values: (string | number)[]) => ({ all: async () => ({ results: sqlite.prepare(sql).all(...values) }) }) };
    },
  } as unknown as D1Database;
  const previous = (env as { DB?: D1Database }).DB;
  (env as { DB?: D1Database }).DB = database;
  t.after(() => {
    if (previous) (env as { DB?: D1Database }).DB = previous;
    else delete (env as { DB?: D1Database }).DB;
  });

  const result = await syncAllSources('owner');
  assert.deepEqual({ total: result.total, attempted: result.attempted, synced: result.synced, failed: result.failed, notes: result.notes }, {
    total: 0, attempted: 0, synced: 0, failed: 0, notes: 1,
  });
  assert.equal(queries.length, 1);
  assert.match(queries[0]!, /json_remove\(data,'\$\.content','\$\.captureKey'\)/);
  assert.match(queries[0]!, /COALESCE\(json_extract\(data,'\$\.internalOnly'\),0\)<>1/);
  assert.doesNotMatch(queries[0]!, /SELECT \*/);
});

test('automatic bulk sync cools down revoked sources, but a changed connection generation or elapsed retry window makes them eligible', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  const now = Date.now();
  const revoked = { provider: 'notion', title: 'Private source', status: 'revoked', accessStatus: 'revoked', revision: 3150, syncAttemptAt: now - 60_000, revokedConnectionId: 'notion-connection-a', selection: { limit: 50 }, content: '' };
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('revoked-source', 'owner', 'source', JSON.stringify(revoked), now - 1_000, now - 1_000);
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('settings:owner', JSON.stringify({ notionConnectionId: 'notion-connection-a' }), now);
  const queries: string[] = [];
  const database = {
    prepare(sql: string) {
      queries.push(sql);
      return { bind: (...values: (string | number)[]) => {
        const statement = sqlite.prepare(sql);
        return {
          all: async () => ({ results: statement.all(...values) }),
          first: async () => statement.get(...values) ?? null,
          run: async () => ({ meta: { changes: Number(statement.run(...values).changes) } }),
        };
      } };
    },
  } as unknown as D1Database;
  const previous = (env as { DB?: D1Database }).DB;
  (env as { DB?: D1Database }).DB = database;
  t.after(() => { if (previous) (env as { DB?: D1Database }).DB = previous; else delete (env as { DB?: D1Database }).DB; });

  const automatic = await syncAllSources('owner', undefined, { automatic: true });
  assert.equal(automatic.total, 0);
  assert.equal(automatic.attempted, 0);
  assert.equal(queries.length, 2, 'one bounded metadata select plus one settings lookup; no provider call, invalidation, or source write');
  assert.match(queries[0]!, /json_remove\(data,'\$\.content','\$\.captureKey'\)/);
  assert.match(queries[1]!, /SELECT value FROM keys WHERE key=\?/);

  assert.equal(isRevokedSourceCoolingDown(revoked, 'notion-connection-a', now), true);
  assert.equal(isRevokedSourceCoolingDown(revoked, 'notion-connection-b', now), false, 'a newly persisted credential generation gets an immediate automatic retry');
  assert.equal(isRevokedSourceCoolingDown(revoked, 'notion-connection-a', now + REVOKED_SOURCE_RETRY_MS), false, 'same-connection re-shares are retried after the bounded cooldown');
  assert.equal(isRevokedSourceCoolingDown({ ...revoked, status: 'revoking' }, 'notion-connection-a', now), false, 'incomplete privacy cleanup bypasses the retry cooldown');
});

test('direct source sync cannot mutate internal-only owner metadata', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)');
  const now = Date.now();
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('private-source', 'owner', 'source', JSON.stringify({ provider: 'owner-supplied', internalOnly: true, status: 'ready', accessStatus: 'available' }), now, now);
  const queries: string[] = [];
  const database = {
    prepare(sql: string) {
      queries.push(sql);
      return { bind: (...values: (string | number)[]) => ({ first: async () => sqlite.prepare(sql).get(...values) ?? null }) };
    },
  } as unknown as D1Database;
  const previous = (env as { DB?: D1Database }).DB;
  (env as { DB?: D1Database }).DB = database;
  t.after(() => { if (previous) (env as { DB?: D1Database }).DB = previous; else delete (env as { DB?: D1Database }).DB; });
  await assert.rejects(syncSource('owner', 'private-source'), /Source not found/);
  assert.equal(queries.length, 1, 'the guard runs before settings or provider work');
});
