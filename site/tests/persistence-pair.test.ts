/**
 * Pair binding: a verified database opens only with the object store that was verified with it. The databases are
 * the libSQL adapter on the real engine in memory; the object stores are Blob adapters on separate fake ports.
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@libsql/client';
import { createLibsqlD1, type SqlPort } from '../lib/host/persistence/libsql-d1';
import { createBlobR2, blobPathname } from '../lib/host/persistence/blob-r2';
import { gatedHostedStores } from '../lib/host/persistence/hosted';
import { MigrationError, PAIR_MARKER_KEY, RESTORE_STATE_KEY, assertRestoreVerified, createMemoryArchive, exportSnapshot, manifestDigest, restoreSnapshot, verifyRestore } from '../lib/host/persistence/rehearsal';
import { SYNTHETIC_OWNER, seedSyntheticDataset } from '../lib/host/persistence/synthetic-dataset';
import { hostedStatus, restoreHostedSynthetic } from '../lib/host/persistence/workflow';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';
import { createFakeBlobPort } from './vercel-blob-port-fake';

const SCHEMA = FIXTURE_SCHEMA.replaceAll('--> statement-breakpoint', '');
const MARKER = blobPathname(PAIR_MARKER_KEY);
const fails = (code: string) => (error: unknown) => { assert.ok(error instanceof MigrationError, String(error)); assert.equal(error.code, code, error.message); return true; };
const database = async () => { const db = createLibsqlD1(createClient({ url: ':memory:' }) as unknown as SqlPort); await db.exec(SCHEMA); return db; };
const blobStore = () => { const fake = createFakeBlobPort(); return { bucket: createBlobR2(fake.port), fake }; };
const state = async (db: D1Database) => JSON.parse(String(await db.prepare('SELECT value FROM keys WHERE key=?').bind(RESTORE_STATE_KEY).first('value'))) as { status: string; pair: string };
const closed = async (stores: { db: D1Database; bucket: R2Bucket }, digest: string, code: string) => {
  const gated = gatedHostedStores(stores, digest);
  await assert.rejects(gated.DB.prepare('SELECT 1').first(), fails(code));
  await assert.rejects(gated.BUCKET.list(), fails(code));
  await assert.rejects(gated.BUCKET.put(`captures/${SYNTHETIC_OWNER}/wrong-store`, 'x'), fails(code));
  await assert.rejects(assertRestoreVerified(stores, digest), fails(code));
  assert.equal((await hostedStatus(stores, digest)).bindable, false);
};
async function synthetic() {
  const source = { db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() }, archive = createMemoryArchive();
  await seedSyntheticDataset(source);
  const manifest = await exportSnapshot({ ...source, archive, now: () => 1 });
  return { archive, manifest, expectedDigest: await manifestDigest(manifest) };
}
/** A bucket whose marker writes or reads misbehave; everything else passes through. */
function faulty(bucket: R2Bucket, fault: { put?: () => Promise<void>; lose?: boolean; truncate?: boolean }): R2Bucket {
  return new Proxy(bucket, { get(target, property) {
    const value = Reflect.get(target, property) as (...args: unknown[]) => unknown;
    if (property === 'put') return async (key: string, body: unknown, options: unknown) => {
      if (key !== PAIR_MARKER_KEY) return value.call(target, key, body, options);
      if (fault.put) await fault.put();
      if (fault.lose) return undefined;
      return value.call(target, key, fault.truncate ? String(body).slice(0, 20) : body, options);
    };
    return typeof value === 'function' ? value.bind(target) : value;
  } }) as R2Bucket;
}

test('a verified database opens only with the Blob store verified with it: an empty store, or one verified with another database for the same digest, is refused', async () => {
  const export1 = await synthetic(), digest = export1.expectedDigest;
  const db1 = await database(), db2 = await database(), a = blobStore(), b = blobStore(), empty = blobStore();
  assert.equal((await restoreHostedSynthetic({ db: db1, bucket: a.bucket, ...export1, now: () => 1 })).report.ok, true);
  assert.equal((await restoreHostedSynthetic({ db: db2, bucket: b.bucket, ...export1, now: () => 1 })).report.ok, true);
  assert.notEqual((await state(db1)).pair, (await state(db2)).pair, 'each restore has its own pair identity');
  assert.ok(a.fake.blobs.has(MARKER) && b.fake.blobs.has(MARKER));

  await closed({ db: db1, bucket: empty.bucket }, digest, 'pair_mismatch');
  await closed({ db: db1, bucket: b.bucket }, digest, 'pair_mismatch');
  await closed({ db: db2, bucket: a.bucket }, digest, 'pair_mismatch');
  assert.equal(empty.fake.blobs.size, 0, 'nothing was written to the wrong store');
  assert.equal(b.fake.blobs.size, 3);

  // Ordinary reads and writes on the verified pairs.
  for (const stores of [{ db: db1, bucket: a.bucket }, { db: db2, bucket: b.bucket }]) {
    assert.deepEqual(await hostedStatus(stores, digest), { bindable: true });
    const gated = gatedHostedStores(stores, digest);
    assert.equal(await gated.DB.prepare("SELECT value FROM keys WHERE key='owner'").first('value'), SYNTHETIC_OWNER);
    const capture = String(JSON.parse(String(await gated.DB.prepare("SELECT data FROM records WHERE id='synthetic-source'").first('data'))).captureKey);
    assert.equal(await (await gated.BUCKET.get(capture))!.text(), 'Synthetic capture text for a restore rehearsal.');
    await gated.BUCKET.put(`captures/${SYNTHETIC_OWNER}/new`, 'new');
    // The marker is not part of the application's namespace.
    assert.deepEqual((await gated.BUCKET.list()).objects.map(item => item.key).filter(key => key.startsWith('.')), []);
    assert.equal((await gated.BUCKET.list()).objects.length, 3);
    for (const attempt of [() => gated.BUCKET.get(PAIR_MARKER_KEY), () => gated.BUCKET.head(PAIR_MARKER_KEY), () => gated.BUCKET.put(PAIR_MARKER_KEY, '{}'), () => gated.BUCKET.delete(PAIR_MARKER_KEY), () => gated.BUCKET.delete([`captures/${SYNTHETIC_OWNER}/new`, PAIR_MARKER_KEY])]) await assert.rejects(attempt(), /not available/);
    assert.equal(await (await gated.BUCKET.get(`captures/${SYNTHETIC_OWNER}/new`))!.text(), 'new');
  }
  // A marker removed or altered after certification closes the pair again.
  const saved = a.fake.blobs.get(MARKER)!;
  a.fake.blobs.delete(MARKER);
  await closed({ db: db1, bucket: a.bucket }, digest, 'pair_mismatch');
  a.fake.blobs.set(MARKER, { ...saved, bytes: new TextEncoder().encode('not json') });
  await closed({ db: db1, bucket: a.bucket }, digest, 'pair_mismatch');
  a.fake.blobs.set(MARKER, saved);
  assert.deepEqual(await hostedStatus({ db: db1, bucket: a.bucket }, digest), { bindable: true });
});

test('the marker is outside the export inventory and the comparison, and a store bound to another restore is never restored into', async () => {
  const export1 = await synthetic(), db1 = await database(), a = blobStore();
  await restoreHostedSynthetic({ db: db1, bucket: a.bucket, ...export1, now: () => 1 });
  const again = await exportSnapshot({ db: db1, bucket: a.bucket, archive: createMemoryArchive(), now: () => 1 });
  assert.deepEqual(again.objects.items.map(item => item.key), export1.manifest.objects.items.map(item => item.key));
  assert.equal(again.objects.digest, export1.manifest.objects.digest);
  assert.deepEqual(again.tables.map(table => table.digest), export1.manifest.tables.map(table => table.digest), 'the restore record is not exported either');

  // A fresh database with the already-bound store, and a half-restored database switched to it.
  const fresh = await database();
  await assert.rejects(restoreSnapshot({ db: fresh, bucket: a.bucket, ...export1, now: () => 1 }), fails('target_not_empty'));
  assert.equal(await fresh.prepare('SELECT COUNT(*) AS total FROM keys').first('total'), 0);
  const half = await database(), own = blobStore();
  let clock = 1;
  await restoreSnapshot({ db: half, bucket: own.bucket, ...export1, now: () => clock, leaseMs: 10 });
  clock += 1000;
  const before = a.fake.blobs.size;
  await assert.rejects(restoreSnapshot({ db: half, bucket: a.bucket, ...export1, now: () => clock }), fails('pair_mismatch'));
  assert.equal(a.fake.blobs.size, before);
  // Verification against the wrong, already-bound store never certifies and never replaces its marker.
  const resumed = await restoreSnapshot({ db: half, bucket: own.bucket, ...export1, now: () => clock });
  const marker = a.fake.blobs.get(MARKER)!.etag;
  await assert.rejects(verifyRestore({ db: half, bucket: a.bucket, manifest: export1.manifest, expectedDigest: export1.expectedDigest, token: resumed.token, now: () => clock, accept: ['contentDisposition'] }), fails('pair_mismatch'));
  assert.equal(a.fake.blobs.get(MARKER)!.etag, marker);
  assert.equal((await state(half)).status, 'restoring');
  assert.deepEqual(await hostedStatus({ db: db1, bucket: a.bucket }, export1.expectedDigest), { bindable: true }, 'the original pair is untouched');
});

test('an unavailable, lost or partial marker write never certifies, and a rerun completes the same pair', async () => {
  const export1 = await synthetic(), digest = export1.expectedDigest;
  const faults: Array<[string, Parameters<typeof faulty>[1], boolean]> = [
    ['unavailable', { put: async () => { throw new Error('synthetic object store outage'); } }, false],
    ['lost', { lose: true }, false],
    ['partial', { truncate: true }, true],
  ];
  for (const [name, fault, leavesMarker] of faults) {
    const db = await database(), store = blobStore();
    let clock = 1;
    const restored = await restoreSnapshot({ db, bucket: store.bucket, ...export1, now: () => clock, leaseMs: 1000 });
    await assert.rejects(verifyRestore({ db, bucket: faulty(store.bucket, fault), manifest: export1.manifest, expectedDigest: digest, token: restored.token, now: () => clock, accept: ['contentDisposition'] }), fails('pair_mismatch'), name);
    assert.equal((await state(db)).status, 'restoring', name);
    assert.equal(store.fake.blobs.has(MARKER), leavesMarker, name);
    await closed({ db, bucket: store.bucket }, digest, 'not_verified');
    if (leavesMarker) {
      // A damaged marker is never taken for this restore's own: it stops the rerun until an operator removes it.
      clock += 2000;
      await assert.rejects(restoreSnapshot({ db, bucket: store.bucket, ...export1, now: () => clock }), fails('pair_mismatch'));
      store.fake.blobs.delete(MARKER);
    }
    clock += 2000;
    const pair = (await state(db)).pair;
    const rerun = await restoreHostedSynthetic({ db, bucket: store.bucket, ...export1, now: () => clock });
    assert.deepEqual([rerun.report.ok, rerun.summary.rowsWritten, rerun.summary.objectsWritten], [true, 0, 0], name);
    assert.equal((await state(db)).pair, pair, 'the pair identity survives the lease takeover');
    assert.deepEqual(await hostedStatus({ db, bucket: store.bucket }, digest), { bindable: true }, name);
  }
});

test('a marker written just before the lease expires leaves the pair closed, and a rerun certifies it with the same marker', async () => {
  const export1 = await synthetic(), digest = export1.expectedDigest, db = await database(), store = blobStore();
  let clock = 1;
  const restored = await restoreSnapshot({ db, bucket: store.bucket, ...export1, now: () => clock, leaseMs: 1000 });
  // The marker reaches the store, then the lease runs out before the certifying statement.
  const slow = faulty(store.bucket, { put: async () => { clock += 5000; } });
  await assert.rejects(verifyRestore({ db, bucket: slow, manifest: export1.manifest, expectedDigest: digest, token: restored.token, now: () => clock, accept: ['contentDisposition'] }), fails('stale_lease'));
  assert.ok(store.fake.blobs.has(MARKER));
  assert.equal((await state(db)).status, 'restoring');
  await closed({ db, bucket: store.bucket }, digest, 'not_verified');
  // The stale holder cannot certify later either.
  await assert.rejects(verifyRestore({ db, bucket: store.bucket, manifest: export1.manifest, expectedDigest: digest, token: restored.token, now: () => clock, accept: ['contentDisposition'] }), fails('stale_lease'));

  const etag = store.fake.blobs.get(MARKER)!.etag, puts = store.fake.calls.put;
  const rerun = await restoreHostedSynthetic({ db, bucket: store.bucket, ...export1, now: () => clock });
  assert.equal(rerun.report.ok, true);
  assert.equal(store.fake.blobs.get(MARKER)!.etag, etag, 'the existing marker is this restore\'s own and is kept');
  assert.equal(store.fake.calls.put, puts);
  assert.deepEqual(await hostedStatus({ db, bucket: store.bucket }, digest), { bindable: true });
  // A second holder that lost the lease during verification does not write a marker at all.
  const db2 = await database(), store2 = blobStore();
  const first = await restoreSnapshot({ db: db2, bucket: store2.bucket, ...export1, now: () => clock, leaseMs: 1000 });
  let scans = 0;
  const late = new Proxy(db2, { get(target, property) {
    const value = Reflect.get(target, property);
    if (property !== 'prepare') return typeof value === 'function' ? value.bind(target) : value;
    return (sql: string) => { if (/FROM "records"/.test(sql) && (scans += 1) === 2) clock += 5000; return target.prepare(sql); };
  } }) as D1Database;
  await assert.rejects(verifyRestore({ db: late, bucket: store2.bucket, manifest: export1.manifest, expectedDigest: digest, token: first.token, now: () => clock, accept: ['contentDisposition'] }), fails('stale_lease'));
  assert.equal(store2.fake.blobs.has(MARKER), false);
});
