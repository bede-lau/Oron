import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';

const env: Data = { TOKEN_ENCRYPTION_KEY: btoa('v'.repeat(32)) };
(globalThis as unknown as Data).__oronCompositionVaultEnv = env;
registerHooks({ resolve(specifier, context, next) { if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronCompositionVaultEnv', shortCircuit: true }; if (specifier.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context); return next(specifier, context); } });
const { seal } = await import('../lib/oron/store');
const vault = await import('../lib/oron/composition-vault');
type Statement = { bind: (...v: SQLInputValue[]) => Statement; first: () => Promise<unknown>; all: () => Promise<{ results: unknown[] }>; run: () => Promise<{ meta: { changes: number } }> };
function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close()); sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({ bind: (...bound) => prepare(sql, bound), first: async () => sqlite.prepare(sql).get(...values) ?? null, all: async () => ({ results: sqlite.prepare(sql).all(...values) }), run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) }); env.DB = { prepare, batch: async (items: Statement[]) => { sqlite.exec('BEGIN'); try { const out = []; for (const item of items) out.push(await item.run()); sqlite.exec('COMMIT'); return out; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } } };
  const insert = (id: string, kind: string, data: unknown) => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, 'owner', kind, JSON.stringify(data), 100, 100);
  insert('parent', 'composition-parent', { cancelled: false, privacyRevision: 0, status: 'awaiting_approval', conversationId: 'conversation', head: null }); insert('child', 'composition-child', { parentId: 'parent', status: 'awaiting_approval', sourceRevisions: [] }); insert('wiki', 'wiki-page', { title: 'Launch', content: 'Approved launch brief', version: 1, sourceIds: [], links: [], reviewed: true });
  return { sqlite };
}
function base64(value: string) { return btoa(value); }
async function configured(t: { after: (fn: () => void) => void }) { const result = fixture(t), sealed = await seal('fixture-token', 'owner'); env.DB.prepare('INSERT INTO keys VALUES(?,?,?)').bind('settings:owner', JSON.stringify({ githubToken: sealed }), 1).run(); return result; }
function remoteFile(content = 'old') { return Response.json({ type: 'file', encoding: 'base64', size: content.length, content: base64(content), sha: 'a'.repeat(40) }); }
async function inspected(owner: string, key: string, fetcher: typeof fetch) { const prepared = await vault.prepareCompositionVault(owner, { parentId: 'parent', id: 'child', idempotencyKey: key }); return { prepared, review: await vault.inspectCompositionVault(owner, prepared.reviewId, { repository: 'acme/vault', branch: 'main', path: 'pages/wiki.md' }, fetcher) }; }
test('composition vault export requires review, writes once, then verifies by read-back', async t => {
  fixture(t); const sealed = await seal('fixture-token', 'owner'); env.DB.prepare('INSERT INTO keys VALUES(?,?,?)').bind('settings:owner', JSON.stringify({ githubToken: sealed }), 1).run();
  let puts = 0, remote = 'old export';
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => { const method = init?.method || 'GET'; if (method === 'PUT') { puts++; const payload = JSON.parse(String(init?.body)); remote = atob(payload.content); return Response.json({ content: { sha: 'b'.repeat(40) }, commit: { sha: 'commit-1' } }); } return Response.json({ type: 'file', encoding: 'base64', size: remote.length, content: base64(remote), sha: 'a'.repeat(40) }); };
  const prepared = await vault.prepareCompositionVault('owner', { parentId: 'parent', id: 'child', idempotencyKey: 'key' });
  await assert.rejects(vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch), /Approve/); assert.equal(puts, 0);
  const inspected = await vault.inspectCompositionVault('owner', prepared.reviewId, { repository: 'acme/vault', branch: 'main', prefix: 'Oron', path: 'pages/wiki.md' }, fetcher as typeof fetch);
  const approved = await vault.approveCompositionVault('owner', prepared.reviewId, { revision: inspected.revision });
  const done = await vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch); assert.equal(done.status, 'verified'); assert.equal(puts, 1); assert.match(remote, /Approved launch brief/);
  await vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch); assert.equal(puts, 1, 'verified replay has no duplicate PUT'); assert.equal(approved.status, 'approved');
});
test('composition vault verified replay survives runner-owned child status and fence updates', async t => {
  const { sqlite } = await configured(t); let remote = 'old', puts = 0;
  const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) => { if (init?.method === 'PUT') { puts++; remote = atob(JSON.parse(String(init.body)).content); return Response.json({ content: { sha: 'b'.repeat(40) }, commit: { sha: 'commit' } }); } return remoteFile(remote); };
  const { prepared, review } = await inspected('owner', 'runner-transition', fetcher as typeof fetch); await vault.approveCompositionVault('owner', prepared.reviewId, { revision: review.revision }); await vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','running','$.parentFence',7,'$.lease.fence',7),updated_at=updated_at+1 WHERE id='child'").run();
  const replay = await vault.prepareCompositionVault('owner', { parentId: 'parent', id: 'child', idempotencyKey: 'runner-transition' }); assert.equal(replay.status, 'verified'); assert.equal(puts, 1);
});
test('composition vault rejects an immutable child context change before PUT', async t => {
  const { sqlite } = await configured(t); let puts = 0;
  const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) => { if (init?.method === 'PUT') puts++; return remoteFile(); };
  const { prepared, review } = await inspected('owner', 'immutable-child', fetcher as typeof fetch); await vault.approveCompositionVault('owner', prepared.reviewId, { revision: review.revision });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.scopeHash','different-scope') WHERE id='child'").run();
  await assert.rejects(vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch), /context is no longer current|changed/); assert.equal(puts, 0);
});
test('composition vault rejects a child source-binding change before PUT', async t => {
  const { sqlite } = await configured(t); let puts = 0;
  const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) => { if (init?.method === 'PUT') puts++; return remoteFile(); };
  const { prepared, review } = await inspected('owner', 'immutable-sources', fetcher as typeof fetch); await vault.approveCompositionVault('owner', prepared.reviewId, { revision: review.revision });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json('[{\"id\":\"replacement\",\"revision\":2}]')) WHERE id='child'").run();
  await assert.rejects(vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch), /context is no longer current|changed/); assert.equal(puts, 0);
});
test('composition vault export fails closed when parent privacy changes before approval', async t => {
  const { sqlite } = fixture(t); const sealed = await seal('fixture-token', 'owner'); env.DB.prepare('INSERT INTO keys VALUES(?,?,?)').bind('settings:owner', JSON.stringify({ githubToken: sealed }), 1).run();
  const fetcher = async () => Response.json({ type: 'file', encoding: 'base64', size: 3, content: base64('old'), sha: 'a'.repeat(40) });
  const prepared = await vault.prepareCompositionVault('owner', { parentId: 'parent', id: 'child', idempotencyKey: 'key-two' }); const inspected = await vault.inspectCompositionVault('owner', prepared.reviewId, { repository: 'acme/vault', branch: 'main', path: 'pages/wiki.md' }, fetcher as typeof fetch);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.privacyRevision',1) WHERE id='parent'").run();
  await assert.rejects(vault.approveCompositionVault('owner', prepared.reviewId, { revision: inspected.revision }), /no longer current/);
});
test('composition vault inspection save atomically rejects current global privacy and conversation-head races', async t => {
  for (const race of ['privacy', 'head'] as const) {
    const { sqlite } = await configured(t); let changed = false;
    const fetcher = async () => { if (!changed) { changed = true; if (race === 'privacy') sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('privacy', 'owner', 'privacy-revision', JSON.stringify({ revision: 1 }), 2, 2); else sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('message', 'owner', 'message', JSON.stringify({ conversationId: 'conversation', role: 'user' }), 2, 2); } return remoteFile(); };
    const prepared = await vault.prepareCompositionVault('owner', { parentId: 'parent', id: 'child', idempotencyKey: `race-${race}` });
    await assert.rejects(vault.inspectCompositionVault('owner', prepared.reviewId, { repository: 'acme/vault', branch: 'main', path: 'pages/wiki.md' }, fetcher as typeof fetch), /private context|current/);
  }
});
test('composition vault inspection save atomically rejects revoked and forgotten source ancestry', async t => {
  for (const race of ['revoked', 'forgotten'] as const) {
    const { sqlite } = await configured(t); sqlite.prepare("UPDATE records SET data=? WHERE id='child'").run(JSON.stringify({ parentId: 'parent', status: 'awaiting_approval', sourceRevisions: [{ id: 'source', revision: 1 }] })); sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('source', 'owner', 'source', JSON.stringify({ status: 'ready', accessStatus: 'connected', revision: 1 }), 1, 1);
    let changed = false; const fetcher = async () => { if (!changed) { changed = true; if (race === 'revoked') sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='source'").run(); else sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('forgot', 'owner', 'forget-tombstone', JSON.stringify({ targetId: 'source', targetKind: 'source' }), 2, 2); } return remoteFile(); };
    const prepared = await vault.prepareCompositionVault('owner', { parentId: 'parent', id: 'child', idempotencyKey: `ancestry-${race}` });
    await assert.rejects(vault.inspectCompositionVault('owner', prepared.reviewId, { repository: 'acme/vault', branch: 'main', path: 'pages/wiki.md' }, fetcher as typeof fetch), /private context/);
  }
});
test('composition vault binds its encrypted credential and never reveals invalidated review content', async t => {
  await configured(t); const { prepared, review } = await inspected('owner', 'credential', (async () => remoteFile()) as typeof fetch);
  const replacement = await seal('replacement-token', 'owner'); env.DB.prepare("UPDATE keys SET value=? WHERE key='settings:owner'").bind(JSON.stringify({ githubToken: replacement })).run();
  await assert.rejects(vault.approveCompositionVault('owner', prepared.reviewId, { revision: review.revision }), /GitHub connection changed/);
  const visible = await vault.getCompositionVaultReview('owner', prepared.reviewId); assert.equal(visible?.status, 'invalidated'); assert.ok(!('file' in (visible || {})));
  const replay = await vault.prepareCompositionVault('owner', { parentId: 'parent', id: 'child', idempotencyKey: 'credential' }); assert.equal(replay.status, 'invalidated');
});
test('composition vault hides inspected content after source revocation', async t => {
  const { sqlite } = await configured(t); sqlite.prepare("UPDATE records SET data=? WHERE id='child'").run(JSON.stringify({ parentId: 'parent', status: 'awaiting_approval', sourceRevisions: [{ id: 'source', revision: 1 }] })); sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('source', 'owner', 'source', JSON.stringify({ status: 'ready', accessStatus: 'connected', revision: 1 }), 1, 1);
  const { prepared } = await inspected('owner', 'source-hide', (async () => remoteFile()) as typeof fetch); sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='source'").run();
  const visible = await vault.getCompositionVaultReview('owner', prepared.reviewId); assert.equal(visible?.status, 'invalidated'); assert.ok(!('file' in (visible || {})));
});
test('composition vault PUT conflict and post-PUT network loss become unknown without resend; reconcile is read-only', async t => {
  await configured(t); let remote = 'old', puts = 0;
  const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) => { if (init?.method === 'PUT') { puts++; remote = atob(JSON.parse(String(init.body)).content); throw new Error('connection lost after provider accepted PUT'); } return remoteFile(remote); };
  const { prepared, review } = await inspected('owner', 'unknown', fetcher as typeof fetch); await vault.approveCompositionVault('owner', prepared.reviewId, { revision: review.revision });
  await assert.rejects(vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch), /connection lost/); assert.equal(puts, 1);
  await assert.rejects(vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch), /unknown/); assert.equal(puts, 1);
  const reconciled = await vault.reconcileCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch); assert.equal(reconciled.status, 'verified'); assert.equal(puts, 1, 'reconciliation never PUTs');
});
test('composition vault never records a verified receipt after cancellation races the dispatched PUT', async t => {
  const { sqlite } = await configured(t); let puts = 0, remote = 'old';
  const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) => { if (init?.method === 'PUT') { puts++; remote = atob(JSON.parse(String(init.body)).content); sqlite.prepare("UPDATE records SET data=json_set(data,'$.cancelled',1,'$.status','cancelled') WHERE id='parent'").run(); return Response.json({ content: { sha: 'b'.repeat(40) }, commit: { sha: 'commit' } }); } return remoteFile(remote); };
  const { prepared, review } = await inspected('owner', 'cancel-race', fetcher as typeof fetch); await vault.approveCompositionVault('owner', prepared.reviewId, { revision: review.revision });
  await assert.rejects(vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch), /no longer current/); assert.equal(puts, 1); const stored = JSON.parse(String((await env.DB.prepare("SELECT data FROM records WHERE id=?").bind(prepared.reviewId).first() as { data?: string } | null)?.data)); assert.equal(stored.status, 'unknown'); assert.equal((await vault.getCompositionVaultReview('owner', prepared.reviewId))?.status, 'invalidated');
});
test('composition vault preserves the remote file on SHA conflict and owner isolation prevents any write', async t => {
  await configured(t); let puts = 0; const remote = 'old';
  const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) => { if (init?.method === 'PUT') { puts++; return new Response('conflict', { status: 409 }); } return remoteFile(remote); };
  const { prepared, review } = await inspected('owner', 'sha-conflict', fetcher as typeof fetch); await vault.approveCompositionVault('owner', prepared.reviewId, { revision: review.revision });
  assert.equal(await vault.getCompositionVaultReview('other-owner', prepared.reviewId), null); await assert.rejects(vault.executeCompositionVault('other-owner', prepared.reviewId, fetcher as typeof fetch), /not found/); assert.equal(puts, 0);
  await assert.rejects(vault.executeCompositionVault('owner', prepared.reviewId, fetcher as typeof fetch), /GitHub vault request failed/); assert.equal(puts, 1); assert.equal(remote, 'old');
});
