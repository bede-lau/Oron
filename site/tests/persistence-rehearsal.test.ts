/**
 * Export, protected restore and verification rehearsal. The source is the in-memory D1 and R2 fixture standing in
 * for the Sites bindings; the target is the libSQL adapter (real engine, in memory) and the Blob adapter (fake port).
 * Every row, object and identity is synthetic.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@libsql/client';
import { createLibsqlD1, type SqlPort } from '../lib/host/persistence/libsql-d1';
import { createBlobR2 } from '../lib/host/persistence/blob-r2';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';
import { MigrationError, RESTORE_STATE_KEY, assertRestoreVerified, createMemoryArchive, exportSnapshot, manifestDigest, restoreSnapshot, verifyRestore, type Archive } from '../lib/host/persistence/rehearsal';
import { createFakeBlobPort } from './vercel-blob-port-fake';

const A = 'synthetic-owner:a', B = 'synthetic-owner:b';
const captureA = `captures/${A}/source-1/r1/1-a.txt`, captureB = `captures/${B}/source-1/r1/1-b.txt`, attachmentA = `chat-attachments/${encodeURIComponent(A)}/conversation-1/file-1`;
const record = (db: D1Database, id: string, owner: string, kind: string, data: unknown, at = 1) => db.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(id, owner, kind, JSON.stringify(data), at, at).run();

async function source(rows = 23) {
  const db = createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket = createFixtureR2();
  await db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?),(?,?,?)').bind('owner', A, 1, 'scheduler:tick-lock', '0', 2).run();
  for (let index = 0; index < rows; index += 1) await record(db, `message-${String(index).padStart(3, '0')}`, index % 2 ? B : A, 'message', { conversationId: 'conversation-1', text: `synthetic ${index} "quoted" é` }, 10 + index);
  await record(db, 'source-a', A, 'source', { revision: 1, captureKey: captureA });
  await record(db, 'source-b', B, 'source', { revision: 1, nested: [{ captureKey: captureB }] });
  await db.prepare('INSERT INTO telegram_updates (id,status,updated_at,payload,attempts) VALUES (?,?,?,?,?),(?,?,?,?,CAST(? AS INTEGER))').bind(7, 'done', 3, null, 0, 8, 'done', 4, '{"synthetic":true}', '9007199254740993').run();
  await bucket.put(captureA, 'capture for a', { httpMetadata: { contentType: 'text/plain' } });
  await bucket.put(captureB, 'capture for b', { httpMetadata: { contentType: 'text/plain' } });
  await bucket.put(attachmentA, new Uint8Array([0, 1, 2, 255]), { httpMetadata: { contentType: 'application/pdf', contentDisposition: 'attachment; filename="synthetic.pdf"' } });
  return { db, bucket };
}
async function target() {
  const client = createClient({ url: ':memory:' }), db = createLibsqlD1(client as unknown as SqlPort), fake = createFakeBlobPort();
  await db.exec(FIXTURE_SCHEMA.replaceAll('--> statement-breakpoint', ''));
  return { db, bucket: createBlobR2(fake.port), fake };
}
function clock(start = 1_000_000) { let value = start; const now = () => value; now.advance = (ms: number) => { value += ms; }; return now; }
async function exported(pageSize = 5) {
  const from = await source(), archive = createMemoryArchive(), now = clock();
  const manifest = await exportSnapshot({ ...from, archive, now, pageSize });
  return { from, archive, now, manifest, digest: await manifestDigest(manifest) };
}
const fails = (code: string) => (error: unknown) => { assert.ok(error instanceof MigrationError, String(error)); assert.equal(error.code, code, error.message); return true; };
const appRows = async (db: D1Database) => Number(await db.prepare("SELECT (SELECT COUNT(*) FROM keys WHERE key NOT LIKE 'migration:%')+(SELECT COUNT(*) FROM records)+(SELECT COUNT(*) FROM telegram_updates) AS total").first('total'));

test('export reads bounded pages and produces row and object manifests with digests, without writing to the source', async () => {
  const { from, manifest, digest, archive } = await exported(5);
  assert.deepEqual(manifest.tables.map(table => [table.name, table.rows, table.chunks.length]), [['keys', 2, 1], ['records', 25, 5], ['telegram_updates', 2, 1]]);
  assert.deepEqual(manifest.tables[2].columns, ['id', 'status', 'updated_at', 'payload', 'reply', 'attempts']);
  for (const table of manifest.tables) { assert.match(table.digest, /^[0-9a-f]{64}$/); for (const chunk of table.chunks) assert.match(chunk, /^[0-9a-f]{64}$/); }
  assert.deepEqual(manifest.objects.items.map(item => [item.key, item.size, item.contentType, item.contentDisposition]), [
    [captureA, 13, 'text/plain', null], [captureB, 13, 'text/plain', null], [attachmentA, 4, 'application/pdf', 'attachment; filename="synthetic.pdf"'],
  ].sort((left, right) => (String(left[0]) < String(right[0]) ? -1 : 1)));
  assert.equal(await from.db.prepare('SELECT COUNT(*) AS total FROM keys WHERE key=?').bind(RESTORE_STATE_KEY).first('total'), 0);
  assert.ok(!JSON.stringify(manifest).includes('synthetic 3'), 'the manifest holds digests, not row values');
  const big = (await archive.readChunk('telegram_updates', 0))!.rows[1];
  assert.deepEqual(big[5], ['integer', '9007199254740993'], 'integers are carried as exact text');
  // The same source gives the same digests; a changed row changes them.
  const again = await exportSnapshot({ ...from, archive: createMemoryArchive(), now: clock(), pageSize: 5, epoch: manifest.epoch });
  assert.equal(await manifestDigest({ ...again, createdAt: manifest.createdAt }), digest);
  await from.db.prepare("UPDATE records SET data=json_set(data,'$.text','changed') WHERE id='message-012'").run();
  const changed = await exportSnapshot({ ...from, archive: createMemoryArchive(), now: clock(), pageSize: 5 });
  assert.notEqual(changed.tables[1].chunks[2], manifest.tables[1].chunks[2]);
  assert.equal(changed.tables[1].chunks[0], manifest.tables[1].chunks[0]);
});

test('restore then verification reproduces every row and object, is idempotent, and protects a verified target', async () => {
  const { archive, now, manifest, digest } = await exported(5), to = await target();
  await assert.rejects(assertRestoreVerified(to, digest), fails('not_verified'));
  const first = await restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now, leaseMs: 1000 });
  assert.deepEqual([first.rowsWritten, first.rowsSkipped, first.objectsWritten, first.objectsSkipped], [29, 0, 3, 0]);
  await assert.rejects(assertRestoreVerified(to, digest), fails('not_verified'), 'restored is not yet verified');
  await assert.rejects(restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now }), fails('restore_in_progress'));

  // A rerun after the lease lapses writes nothing.
  now.advance(2000);
  const second = await restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now, leaseMs: 1000 });
  assert.deepEqual([second.rowsWritten, second.rowsSkipped, second.objectsWritten, second.objectsSkipped], [0, 29, 0, 3]);
  await assert.rejects(verifyRestore({ ...to, manifest, expectedDigest: digest, token: first.token, now }), fails('stale_lease'), 'the first lease is stale');

  const strict = await verifyRestore({ ...to, manifest, expectedDigest: digest, token: second.token, now });
  assert.equal(strict.ok, false, 'a metadata field the store dropped is reported, not ignored');
  assert.deepEqual(strict.notPreserved.map(item => item.key), [captureA, captureB, attachmentA], 'the store derives its own disposition for every object');
  await assert.rejects(assertRestoreVerified(to, digest), fails('not_verified'));
  const report = await verifyRestore({ ...to, manifest, expectedDigest: digest, token: second.token, now, accept: ['contentDisposition'] });
  assert.deepEqual([report.ok, report.findings, report.rows, report.objects], [true, [], 29, 3]);
  await assertRestoreVerified(to, digest);
  await assert.rejects(assertRestoreVerified(to, 'f'.repeat(64)), fails('not_verified'));

  assert.equal(await to.db.prepare('SELECT CAST(attempts AS TEXT) AS attempts FROM telegram_updates WHERE id=8').first('attempts'), '9007199254740993');
  assert.equal(await to.db.prepare("SELECT data ->> '$.text' AS text FROM records WHERE owner=? AND id='message-004'").bind(A).first('text'), 'synthetic 4 "quoted" é');
  assert.deepEqual(new Uint8Array(await (await to.bucket.get(attachmentA))!.arrayBuffer()), new Uint8Array([0, 1, 2, 255]));
  now.advance(5000);
  await assert.rejects(restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now }), fails('already_verified'));
});

test('a manifest the operator did not approve, or an altered archive, writes nothing', async () => {
  const { archive, now, manifest, digest } = await exported(5), to = await target();
  await assert.rejects(restoreSnapshot({ ...to, archive, manifest, expectedDigest: '0'.repeat(64), now }), fails('digest_mismatch'));
  const chunk = (await archive.readChunk('records', 1))!;
  chunk.rows[0][1] = ['text', 'someone-else'];
  await archive.writeChunk(chunk);
  await assert.rejects(restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now }), fails('digest_mismatch'));
  assert.equal(await appRows(to.db), 0);
  assert.equal(await to.db.prepare('SELECT COUNT(*) AS total FROM keys').first('total'), 0, 'not even a restore record');
  assert.equal(to.fake.blobs.size, 0);
});

test('mixed epochs are refused: a chunk or object from another export, and a target holding another restore', async () => {
  const one = await exported(5), two = await exported(5);
  assert.notEqual(one.manifest.epoch, two.manifest.epoch);
  const to = await target();
  // Identical bytes from another export still carry the wrong epoch.
  const mixed: Archive = { ...one.archive, readChunk: (table, index) => (table === 'records' && index === 3 ? two.archive : one.archive).readChunk(table, index) };
  await assert.rejects(restoreSnapshot({ ...to, archive: mixed, manifest: one.manifest, expectedDigest: one.digest, now: one.now }), fails('mixed_epochs'));
  assert.equal(await to.db.prepare('SELECT COUNT(*) AS total FROM keys').first('total'), 0);
  const mixedObjects: Archive = { ...one.archive, readObject: key => (key === captureB ? two.archive : one.archive).readObject(key) };
  await assert.rejects(restoreSnapshot({ ...to, archive: mixedObjects, manifest: one.manifest, expectedDigest: one.digest, now: one.now }), fails('mixed_epochs'));
  assert.equal(await to.db.prepare('SELECT COUNT(*) AS total FROM keys').first('total'), 0, 'an object from another export stops the restore before any row, object or restore record is written');
  assert.equal(to.fake.blobs.size, 0);
  // An object that changes epoch after the first check is caught again at the moment of use.
  let objectReads = 0;
  const late: Archive = { ...one.archive, readObject: key => (key === captureB && (objectReads += 1) > 1 ? two.archive : one.archive).readObject(key) };
  await assert.rejects(restoreSnapshot({ ...to, archive: late, manifest: one.manifest, expectedDigest: one.digest, now: one.now, leaseMs: 1000 }), fails('mixed_epochs'));
  assert.equal(await to.bucket.get(captureB), null);
  one.now.advance(2000);
  await assert.rejects(restoreSnapshot({ ...to, archive: two.archive, manifest: two.manifest, expectedDigest: two.digest, now: one.now }), fails('mixed_epochs'));
  const done = await restoreSnapshot({ ...to, archive: one.archive, manifest: one.manifest, expectedDigest: one.digest, now: one.now });
  await assert.rejects(verifyRestore({ ...to, manifest: two.manifest, expectedDigest: two.digest, token: done.token, now: one.now }), fails('mixed_epochs'));
  assert.equal((await verifyRestore({ ...to, manifest: one.manifest, expectedDigest: one.digest, token: done.token, now: one.now, accept: ['contentDisposition'] })).ok, true);
});

test('a stale restore lease cannot write: the guard rolls its batch back', async () => {
  const { archive, now, manifest, digest } = await exported(5), to = await target();
  // The lease expires while the first restore is between batches; a second operator takes over.
  let reads = 0, takeover: Promise<unknown> | undefined;
  const slow: Archive = { ...archive, async readChunk(table, index) {
    reads += 1;
    if (table === 'records' && index === 2 && reads > 8 && !takeover) { now.advance(2000); takeover = restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now, leaseMs: 60_000 }); await takeover; }
    return archive.readChunk(table, index);
  } };
  await assert.rejects(restoreSnapshot({ ...to, archive: slow, manifest, expectedDigest: digest, now, leaseMs: 1000 }), fails('stale_lease'));
  const winner = await takeover as { token: string };
  assert.equal((await verifyRestore({ ...to, manifest, expectedDigest: digest, token: winner.token, now, accept: ['contentDisposition'] })).ok, true);

  // Directly: a batch carrying an expired or unknown lease changes nothing.
  const other = await target(), fresh = await exported(5);
  const state = { epoch: fresh.manifest.epoch, manifest: fresh.digest, token: 'held-by-someone-else', expiresAt: fresh.now() + 60_000, status: 'restoring' };
  await other.db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(RESTORE_STATE_KEY, JSON.stringify(state), 1).run();
  await assert.rejects(restoreSnapshot({ ...other, archive: fresh.archive, manifest: fresh.manifest, expectedDigest: fresh.digest, now: fresh.now }), fails('restore_in_progress'));
  await assert.rejects(verifyRestore({ ...other, manifest: fresh.manifest, expectedDigest: fresh.digest, token: 'a-stale-token', now: fresh.now }), fails('stale_lease'));
  assert.equal(await appRows(other.db), 0);
});

test('a failed batch leaves no partial chunk, and the restore resumes to the same verified result', async () => {
  const { archive, now, manifest, digest } = await exported(5), to = await target();
  let batches = 0;
  const flaky = new Proxy(to.db, { get(db, property) {
    if (property !== 'batch') { const value = Reflect.get(db, property); return typeof value === 'function' ? value.bind(db) : value; }
    return async (statements: D1PreparedStatement[]) => {
      batches += 1;
      // The fourth batch carries a statement that fails after earlier rows of the same batch were written.
      return db.batch(batches === 4 ? [...statements, db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (NULL,?,?)').bind('x', 1)] : statements);
    };
  } }) as D1Database;
  await assert.rejects(restoreSnapshot({ ...to, db: flaky, archive, manifest, expectedDigest: digest, now, leaseMs: 1000 }), fails('batch_failed'));
  assert.equal(await appRows(to.db), 2 + 10, 'the keys chunk and two record chunks, and nothing of the failed chunk');
  await assert.rejects(assertRestoreVerified(to, digest), fails('not_verified'));
  now.advance(2000);
  const resumed = await restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now });
  assert.deepEqual([resumed.rowsWritten, resumed.rowsSkipped, resumed.objectsWritten], [17, 12, 3]);
  assert.equal((await verifyRestore({ ...to, manifest, expectedDigest: digest, token: resumed.token, now, accept: ['contentDisposition'] })).ok, true);
});

test('a missing object fails closed in the archive, in the target and in a record link', async () => {
  const { archive, now, manifest, digest } = await exported(5), to = await target();
  const gap: Archive = { ...archive, readObject: async key => (key === captureB ? null : archive.readObject(key)) };
  await assert.rejects(restoreSnapshot({ ...to, archive: gap, manifest, expectedDigest: digest, now }), fails('missing_object'));
  const short: Archive = { ...archive, readObject: async key => { const item = await archive.readObject(key); return item && key === attachmentA ? { ...item, bytes: item.bytes.slice(0, 2) } : item; } };
  await assert.rejects(restoreSnapshot({ ...to, archive: short, manifest, expectedDigest: digest, now }), fails('digest_mismatch'));
  assert.equal(await to.db.prepare('SELECT COUNT(*) AS total FROM keys').first('total'), 0, 'missing or short object bytes stop the restore before any row, object or restore record is written');
  assert.equal(await appRows(to.db), 0);
  assert.equal(to.fake.blobs.size, 0);
  const done = await restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now });
  await to.bucket.delete(captureA);
  const report = await verifyRestore({ ...to, manifest, expectedDigest: digest, token: done.token, now, accept: ['contentDisposition'] });
  assert.equal(report.ok, false);
  assert.deepEqual(report.findings.map(item => item.code).sort(), ['missing_object', 'missing_object'], 'the object itself and the record that refers to it');
  await assert.rejects(assertRestoreVerified(to, digest), fails('not_verified'));

  const dangling = await source();
  await dangling.bucket.delete(captureB);
  await assert.rejects(exportSnapshot({ ...dangling, archive: createMemoryArchive(), now }), fails('missing_object'));
});

test('a cross-owner link, a conflicting target and an altered target are refused', async () => {
  const crossed = await source();
  await record(crossed.db, 'source-crossed', B, 'source', { revision: 1, captureKey: captureA });
  await assert.rejects(exportSnapshot({ ...crossed, archive: createMemoryArchive(), now: clock() }), fails('cross_owner_link'));
  const stray = await source();
  await stray.bucket.put('unowned/file', 'x');
  await assert.rejects(exportSnapshot({ ...stray, archive: createMemoryArchive(), now: clock() }), fails('unclassified_object'));

  const { archive, now, manifest, digest } = await exported(5);
  const occupied = await target();
  await record(occupied.db, 'existing', A, 'message', { text: 'already here' });
  await assert.rejects(restoreSnapshot({ ...occupied, archive, manifest, expectedDigest: digest, now }), fails('target_not_empty'));
  const occupiedObjects = await target();
  await occupiedObjects.bucket.put(captureA, 'already here');
  await assert.rejects(restoreSnapshot({ ...occupiedObjects, archive, manifest, expectedDigest: digest, now }), fails('target_not_empty'));

  const to = await target();
  const done = await restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now, leaseMs: 1000 });
  // After the restore, a row is re-pointed at another owner's object and one row changes owner.
  await to.db.prepare("UPDATE records SET data=json_set(data,'$.captureKey',?) WHERE id='source-b'").bind(captureA).run();
  await to.db.prepare("UPDATE records SET owner=? WHERE id='message-000'").bind(B).run();
  const report = await verifyRestore({ ...to, manifest, expectedDigest: digest, token: done.token, now, accept: ['contentDisposition'] });
  assert.equal(report.ok, false);
  assert.ok(report.findings.some(item => item.code === 'cross_owner_link' && item.detail.includes('source-b')));
  assert.ok(report.findings.some(item => item.code === 'digest_mismatch' && item.detail.startsWith('table records')));
  await assert.rejects(assertRestoreVerified(to, digest), fails('not_verified'));
  now.advance(2000);
  await assert.rejects(restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now }), fails('conflict'), 'a differing row is never overwritten');
});

test('a writer during the export, an unknown table, a differing schema and an inexact value stop the run', async () => {
  const busy = await source(), now = clock();
  let written = false;
  const archive = createMemoryArchive(), racing: Archive = { ...archive, async writeChunk(chunk) { if (!written) { written = true; await record(busy.db, 'late-write', A, 'message', { text: 'written during export' }, 999); } return archive.writeChunk(chunk); } };
  await assert.rejects(exportSnapshot({ ...busy, archive: racing, now }), fails('source_changed'));
  const extra = await source();
  await extra.db.exec('CREATE TABLE surprise (id text PRIMARY KEY)');
  await assert.rejects(exportSnapshot({ ...extra, archive: createMemoryArchive(), now }), fails('unknown_table'));
  const real = await source();
  await real.db.prepare('UPDATE keys SET updated_at=1.5 WHERE key=?').bind('owner').run();
  await assert.rejects(exportSnapshot({ ...real, archive: createMemoryArchive(), now }), fails('unsupported_value'));

  const good = await exported(5), drifted = await target();
  await drifted.db.exec('CREATE INDEX extra_index ON records (kind)');
  await assert.rejects(restoreSnapshot({ ...drifted, archive: good.archive, manifest: good.manifest, expectedDigest: good.digest, now: good.now }), fails('schema_mismatch'));
  await assert.rejects(exportSnapshot({ ...(await source()), archive: createMemoryArchive(), now, pageSize: 501 }), /Page size/);
});

test('a lease replaced between batches makes the next batch roll back inside the database', async () => {
  const { archive, now, manifest, digest } = await exported(5), to = await target();
  let stolen = false;
  const slow: Archive = { ...archive, async readChunk(table, index) {
    const state = await to.db.prepare('SELECT value FROM keys WHERE key=?').bind(RESTORE_STATE_KEY).first<string>('value');
    if (state && table === 'records' && index === 2 && !stolen) { stolen = true; await to.db.prepare('UPDATE keys SET value=? WHERE key=?').bind(JSON.stringify({ ...JSON.parse(state), token: 'another-holder' }), RESTORE_STATE_KEY).run(); }
    return archive.readChunk(table, index);
  } };
  await assert.rejects(restoreSnapshot({ ...to, archive: slow, manifest, expectedDigest: digest, now }), fails('stale_lease'));
  assert.equal(stolen, true);
  assert.equal(await appRows(to.db), 2 + 10, 'the batch that carried the replaced lease wrote nothing');
});

test('a lease that expires while verification scans does not certify the target, with no competing runner', async () => {
  const { archive, now, manifest, digest } = await exported(5), to = await target();
  const done = await restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now, leaseMs: 1000 });
  // Time passes inside the scans: the lease is valid when verification starts and expired when it would certify.
  let scans = 0;
  const slow = new Proxy(to.db, { get(db, property) {
    const value = Reflect.get(db, property);
    if (property !== 'prepare') return typeof value === 'function' ? value.bind(db) : value;
    return (sql: string) => { if (/FROM "records"/.test(sql) && (scans += 1) === 2) now.advance(1500); return db.prepare(sql); };
  } }) as D1Database;
  await assert.rejects(verifyRestore({ ...to, db: slow, manifest, expectedDigest: digest, token: done.token, now, accept: ['contentDisposition'] }), fails('stale_lease'));
  assert.ok(scans >= 2);
  assert.equal(JSON.parse(String(await to.db.prepare('SELECT value FROM keys WHERE key=?').bind(RESTORE_STATE_KEY).first('value'))).status, 'restoring');
  await assert.rejects(assertRestoreVerified(to, digest), fails('not_verified'));
  // A fresh lease over the same, unchanged target then verifies.
  const again = await restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now, leaseMs: 60_000 });
  assert.deepEqual([again.rowsWritten, again.objectsWritten], [0, 0]);
  assert.equal((await verifyRestore({ ...to, manifest, expectedDigest: digest, token: again.token, now, accept: ['contentDisposition'] })).ok, true);
});

test('a row chunk replaced after the first check is refused at use, and its rows never land', async () => {
  const one = await exported(5), two = await exported(5);
  for (const swap of ['rows', 'epoch', 'place'] as const) {
    const to = await target();
    let reads = 0;
    // The first read of records/3 (the check before any write) is genuine; the read at use is not.
    const late: Archive = { ...one.archive, async readChunk(table, index) {
      const chunk = (await one.archive.readChunk(table, index))!;
      if (table !== 'records' || index !== 3 || (reads += 1) === 1) return chunk;
      if (swap === 'epoch') return two.archive.readChunk(table, index);
      if (swap === 'place') return { ...(await one.archive.readChunk(table, 4))!, index: 4 };
      chunk.rows[0] = chunk.rows[0].map((cell, position) => (position === 0 ? ['text', 'message-999-unexpected'] : position === 1 ? ['text', B] : cell)) as typeof chunk.rows[0];
      return chunk;
    } };
    await assert.rejects(restoreSnapshot({ ...to, archive: late, manifest: one.manifest, expectedDigest: one.digest, now: one.now, leaseMs: 1000 }), fails(swap === 'epoch' ? 'mixed_epochs' : 'digest_mismatch'));
    assert.equal(reads, 2, swap);
    assert.equal(await appRows(to.db), 2 + 15, 'the chunks before it, and nothing of the replaced chunk');
    assert.equal(await to.db.prepare("SELECT COUNT(*) AS total FROM records WHERE id='message-999-unexpected'").first('total'), 0);
    assert.deepEqual([...to.fake.blobs.keys()], ['.oron-migration/restore-pair.json'], 'only the pair claim, no application object');
    await assert.rejects(assertRestoreVerified(to, one.digest), fails('not_verified'));
  }
});
