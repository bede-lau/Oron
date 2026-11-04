import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { env } from 'cloudflare:workers';
import { syncAllSources } from '../lib/oron/sources.ts';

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
