/**
 * Contract for the production-shaped persistence adapters: the D1 contract over a real libSQL engine (in memory)
 * and the R2 contract over a private Blob port. The same D1 cases also run on the phase 1 preview fixture.
 * The application store and the scheduler lock then run on the adapters through a test composition.
 * Synthetic data only; no hosted Turso database or Blob store is involved.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createClient } from '@libsql/client';
import { createLibsqlD1, type SqlPort } from '../lib/host/persistence/libsql-d1';
import { createBlobR2, blobKey, blobPathname } from '../lib/host/persistence/blob-r2';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';
import { createFakeBlobPort } from './vercel-blob-port-fake';

const slots = globalThis as unknown as { __oronPersistenceEnv: Record<string, unknown> };
slots.__oronPersistenceEnv = {};
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronPersistenceEnv;export const waitUntil=()=>{};', shortCircuit: true };
  return nextResolve(specifier, context);
} });

const schema = FIXTURE_SCHEMA.replaceAll('--> statement-breakpoint', '');
async function libsql() {
  const db = createLibsqlD1(createClient({ url: ':memory:' }) as unknown as SqlPort);
  await db.exec(schema);
  return db;
}
const databases: Array<[string, () => Promise<D1Database>]> = [
  ['preview fixture (node:sqlite)', async () => createFixtureD1(FIXTURE_SCHEMA, () => {})],
  ['libSQL adapter', libsql],
];
const A = 'synthetic-owner-a', B = 'synthetic-owner-b';

for (const [name, open] of databases) {
  test(`${name}: atomic batch, per-statement changes, compare-and-swap and RETURNING`, async () => {
    const db = await open();
    const insert = (id: string, owner = A) => db.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(id, owner, 'contract', '{"n":1}', 1, 1);
    await assert.rejects(db.batch([insert('a'), insert('b'), insert('a')]));
    assert.equal(await db.prepare('SELECT COUNT(*) AS total FROM records').first('total'), 0, 'a failed batch leaves nothing');
    const mixed = await db.batch([insert('a'), insert('b', B), db.prepare("UPDATE records SET updated_at=2 WHERE kind='contract'"), db.prepare('SELECT id FROM records ORDER BY id'), db.prepare("UPDATE records SET updated_at=3 WHERE id='none'")]);
    assert.deepEqual(mixed.map(result => result.meta.changes), [1, 1, 2, 0, 0]);
    assert.deepEqual(mixed[3].results, [{ id: 'a' }, { id: 'b' }]);
    assert.deepEqual(await db.batch([]), []);

    await db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind('cas', 'v1', 1).run();
    const cas = (from: string, to: string) => db.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(to, 2, 'cas', from).run();
    assert.equal((await cas('v0', 'v9')).meta.changes, 0);
    assert.equal((await cas('v1', 'v2')).meta.changes, 1);
    assert.equal((await db.prepare('SELECT value FROM keys WHERE key=?').bind('cas').run()).meta.changes, 0, 'a read after a write reports no change');
    const once = await Promise.all([1, 2, 3].map(index => db.prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind('once', String(index), 1).run()));
    assert.equal(once.reduce((total, result) => total + result.meta.changes, 0), 1);

    const claim = () => db.prepare("UPDATE keys SET value=json_set(value,'$.state','claimed'),updated_at=? WHERE key=? AND json_extract(value,'$.state')='queued' RETURNING value").bind(3, 'job').run<{ value: string }>();
    await db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind('job', '{"state":"queued"}', 1).run();
    const won = await claim(), lost = await claim();
    assert.equal(won.meta.changes, 1);
    assert.equal(JSON.parse(won.results[0].value).state, 'claimed');
    assert.deepEqual([lost.meta.changes, lost.results.length], [0, 0]);
    const counter = "INSERT INTO keys(key,value,updated_at) VALUES(?, '1', ?) ON CONFLICT(key) DO UPDATE SET value=CAST(keys.value AS INTEGER)+1,updated_at=excluded.updated_at RETURNING value";
    assert.equal(String(await db.prepare(counter).bind('sequence', 1).first('value')), '1');
    assert.equal(String(await db.prepare(counter).bind('sequence', 2).first('value')), '2');

    assert.equal(await db.prepare("SELECT data ->> '$.n' AS n FROM records WHERE owner=? AND json_extract(data,'$.n')=1").bind(A).first('n'), 1);
    assert.deepEqual(await db.prepare('SELECT id, owner FROM records ORDER BY id').raw(), [['a', A], ['b', B]]);
    assert.equal(await db.prepare('SELECT id FROM records WHERE id=?').bind('none').first(), null);
    await assert.rejects(async () => db.prepare('SELECT id FROM records').first('missing'), /Column not found/);
    await assert.rejects(async () => db.prepare('SELECT ?').bind(undefined).run(), /D1_TYPE_ERROR/);
    assert.equal(db.withSession('first-primary'), db);
  });
}

test('libSQL adapter: an integer beyond 2^53 is refused, never rounded', async () => {
  const db = await libsql();
  await db.prepare('INSERT INTO telegram_updates (id,status,updated_at) VALUES (CAST(? AS INTEGER),?,?)').bind('9007199254740993', 'done', 1).run();
  await assert.rejects(db.prepare('SELECT id FROM telegram_updates').all(), (error: Error) => /cannot be safely represented/.test(error.message) && !(error instanceof RangeError), 'a plain error, so the application reports a failure and not a bad request');
  assert.equal(await db.prepare('SELECT CAST(id AS TEXT) AS id FROM telegram_updates').first('id'), '9007199254740993');
});

test('Blob adapter: private objects, exact keys, overwrite, uncached reads, bounded pages, batch delete', async () => {
  const { port, blobs } = createFakeBlobPort(), bucket = createBlobR2(port);
  const key = `captures/vercel-preview-synthetic:owner/source 1/r2/1-é.txt`;
  assert.equal(blobKey(blobPathname(key)), key);
  assert.ok(blobPathname(key).startsWith(blobPathname('captures/vercel-preview-synthetic:owner/')), 'a key prefix stays a pathname prefix');
  assert.equal(blobPathname('chat-attachments/a%3Ab/c'), 'chat-attachments/a~253Ab/c');
  assert.throws(() => blobKey('captures/~zz'));

  await bucket.put(key, 'first', { httpMetadata: { contentType: 'text/plain', contentDisposition: 'attachment; filename="x.txt"' } });
  assert.equal(await (await bucket.get(key))!.text(), 'first');
  await bucket.put(key, new Uint8Array([104, 105]), { httpMetadata: { contentType: 'text/plain' } });
  const read = (await bucket.get(key))!;
  assert.equal(await read.text(), 'hi', 'a read after an overwrite is not served from a cache');
  assert.equal(await new Response(read.body).text(), 'hi');
  assert.equal(read.httpMetadata?.contentType, 'text/plain');
  assert.notEqual(read.httpMetadata?.contentDisposition, 'attachment; filename="x.txt"', 'contentDisposition is documented as not preserved');
  assert.equal((await bucket.head(key))?.size, 2);
  assert.equal(await bucket.head('captures/none'), null);
  assert.equal(await bucket.get('captures/none'), null);
  await assert.rejects(bucket.put('captures/x', 'x', { customMetadata: { owner: A } }), /Custom object metadata/);
  assert.deepEqual([...blobs.keys()], [blobPathname(key)]);

  // Create-if-absent is the store's own conditional write; an ordinary put still overwrites; other conditions are refused.
  const once = 'captures/create-once';
  await bucket.put(once, 'first', { onlyIf: { etagDoesNotMatch: '*' } });
  await assert.rejects(bucket.put(once, 'second', { onlyIf: { etagDoesNotMatch: '*' } }), /already exists/);
  assert.equal(await (await bucket.get(once))!.text(), 'first');
  await bucket.put(once, 'third');
  assert.equal(await (await bucket.get(once))!.text(), 'third');
  for (const onlyIf of [{ etagMatches: 'x' }, { etagDoesNotMatch: 'x' }, { etagDoesNotMatch: '*', uploadedBefore: new Date() }, new Headers({ 'if-none-match': '*' }), null]) await assert.rejects(bucket.put(once, 'x', { onlyIf: onlyIf as R2Conditional }), /only the create-if-absent condition/);
  assert.equal(await (await bucket.get(once))!.text(), 'third');
  await bucket.delete(once);
  const memory = createFixtureR2();
  assert.ok(await memory.put(once, 'first', { onlyIf: { etagDoesNotMatch: '*' } }));
  assert.equal(await memory.put(once, 'second', { onlyIf: { etagDoesNotMatch: '*' } }), null, 'as on R2, a refused create returns null');
  assert.equal(await (await memory.get(once))!.text(), 'first');
  await memory.put(once, 'third');
  assert.equal(await (await memory.get(once))!.text(), 'third');
  await assert.rejects(memory.put(once, 'x', { onlyIf: { etagMatches: 'x' } }), /only the create-if-absent condition/);

  for (let index = 0; index < 5; index += 1) await bucket.put(`chat-attachments/${encodeURIComponent(A)}/c/${index}`, String(index));
  await bucket.put(`chat-attachments/${encodeURIComponent(B)}/c/0`, 'other');
  const seen: string[] = [];
  let cursor: string | undefined, pages = 0;
  do {
    const page = await bucket.list({ prefix: `chat-attachments/${encodeURIComponent(A)}/`, limit: 2, cursor });
    assert.ok(page.objects.length <= 2);
    seen.push(...page.objects.map(item => item.key));
    cursor = page.truncated ? page.cursor : undefined;
    pages += 1;
  } while (cursor);
  assert.equal(pages, 3);
  assert.deepEqual(seen, [0, 1, 2, 3, 4].map(index => `chat-attachments/${encodeURIComponent(A)}/c/${index}`));
  assert.equal((await bucket.list({ limit: 5000 })).objects.length, 7, 'an oversized limit is capped, not passed through');
  await bucket.delete(seen);
  await bucket.delete([]);
  await bucket.delete('captures/none');
  assert.deepEqual((await bucket.list({ prefix: 'chat-attachments/' })).objects.map(item => item.key), [`chat-attachments/${encodeURIComponent(B)}/c/0`]);
});

test('the application store keeps owner isolation, leases and idempotence on the adapters', async () => {
  const db = await libsql(), { port } = createFakeBlobPort();
  Object.assign(slots.__oronPersistenceEnv, { DB: db, BUCKET: createBlobR2(port) });
  const store = await import('../lib/oron/store');
  const { withTickLock } = await import('../lib/oron/scheduler-ingress');
  const { saveChatAttachments, deleteConversationAttachments, fetchChatAttachment } = await import('../lib/oron/attachments');

  const first = await store.capture(A, 'source-1', 'owner a, revision 1', 1), second = await store.capture(A, 'source-1', 'owner a, revision 2', 2), other = await store.capture(B, 'source-1', 'owner b');
  assert.ok(first && second && other);
  await store.deleteCaptures(A, 'source-1', 1);
  const bucket = store.runtime().BUCKET!;
  assert.equal(await bucket.get(first), null);
  assert.equal(await (await bucket.get(second))!.text(), 'owner a, revision 2');
  await store.deleteCaptures(A, 'source-1');
  await store.deleteCaptures(A, 'source-1');
  assert.equal(await (await bucket.get(other))!.text(), 'owner b', 'another owner keeps its objects');

  const [saved] = await saveChatAttachments(A, 'conversation-1', [new File(['synthetic,csv\n1,2\n'], 'synthetic report.csv', { type: 'text/csv' })]);
  const attachment = { id: saved.id, name: saved.name, mimeType: saved.mimeType, size: saved.size, url: saved.url };
  const download = await fetchChatAttachment(A, 'conversation-1', attachment);
  assert.equal(await download.text(), 'synthetic,csv\n1,2\n');
  assert.match(download.headers.get('content-disposition') ?? '', /^attachment; filename="synthetic report.csv"/, 'the download header comes from the record, not the object store');
  await assert.rejects(fetchChatAttachment(B, 'conversation-1', attachment), /Attachment not found/);
  await deleteConversationAttachments(A, 'conversation-1');
  await assert.rejects(fetchChatAttachment(A, 'conversation-1', attachment), /Attachment not found/);

  await store.keySet('contract:key', 'one');
  await store.keySet('contract:key', 'two');
  assert.equal(await store.keyGet('contract:key'), 'two');
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const running = withTickLock(Date.now(), async () => { await held; return 'ran'; });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(await withTickLock(Date.now(), async () => 'overlap'), { duplicate: true });
  release();
  assert.deepEqual(await running, { duplicate: false, result: 'ran' });
  assert.deepEqual(await withTickLock(Date.now(), async () => 'next'), { duplicate: false, result: 'next' });
});
