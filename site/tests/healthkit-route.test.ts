import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import { env } from 'cloudflare:workers';
import type { HealthImportView } from '../lib/oron/healthkit-snapshot.ts';

const headers = new Headers();
Object.assign(globalThis, { __oronHealthHeaders: headers });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/headers') return {url: 'data:text/javascript,export const headers = async () => globalThis.__oronHealthHeaders', shortCircuit: true};
    return next(specifier, context);
  },
});
const {GET, POST} = await import('../app/api/[...path]/route.ts');

test('signed-in owner reviews and removes a synthetic file through the normal API; other identities and origins are refused', async t => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER); INSERT INTO keys VALUES('owner','owner',0)");
  const db = { prepare: (sql: string) => ({bind: (...values: SQLInputValue[]) => ({
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    run: async () => ({meta: {changes: sqlite.prepare(sql).run(...values).changes}}),
  })})};
  Object.assign(env, {DB: db, TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString('base64')});
  t.after(() => { sqlite.close(); Object.assign(env, {DB: undefined, TOKEN_ENCRYPTION_KEY: undefined}); });
  const url = 'http://localhost/api/healthkit';
  const read = () => GET(new Request(url));
  const post = (body: unknown, origin = 'http://localhost') => POST(new Request(url, {
    method: 'POST', headers: {origin, 'Content-Type': 'application/json'}, body: JSON.stringify(body),
  }));
  assert.equal((await read()).status, 401);
  headers.set('oai-authenticated-user-email', 'owner@example.test');
  headers.set('oai-authenticated-user-id', 'other');
  assert.equal((await read()).status, 403);
  headers.set('oai-authenticated-user-id', 'owner');
  assert.equal((await post({operation: 'enable', revision: null}, 'https://other.example')).status, 403);
  const prefs = await post({operation: 'enable', revision: null});
  assert.equal(prefs.status, 200);
  const { revision } = await prefs.json() as HealthImportView;
  const file = new URL('./fixtures/reviewed-week.json', import.meta.url);
  const snapshot = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(snapshot.days.length, 7);
  const saved = await post({operation: 'import', reviewed: true, revision, snapshot});
  assert.equal(saved.status, 200);
  const receipt = await saved.json() as HealthImportView;
  const persisted = await read();
  assert.equal(persisted.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await persisted.json() as HealthImportView).snapshot, snapshot);
  assert.equal((await post({operation: 'disconnect', revision: receipt.revision})).status, 200);
  assert.equal((await read().then(result => result.json()) as HealthImportView).snapshot, null);
});
