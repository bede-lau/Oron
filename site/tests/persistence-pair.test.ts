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

const appRows = async (db: D1Database) => Number(await db.prepare("SELECT (SELECT COUNT(*) FROM keys WHERE key NOT LIKE 'migration:%')+(SELECT COUNT(*) FROM records)+(SELECT COUNT(*) FROM telegram_updates) AS total").first('total'));
const appObjects = (store: ReturnType<typeof blobStore>) => [...store.fake.blobs.keys()].filter(name => name !== MARKER);

test('two databases racing into one empty Blob store: one create-if-absent claim wins, the loser writes no application row or object, the winner certifies', async () => {
  const export1 = await synthetic(), digest = export1.expectedDigest;
  const dbs = [await database(), await database()], shared = blobStore();
  // Both runs pass the empty-target checks and claim their own database, then reach the object-store claim together.
  let arrived = 0, release!: () => void;
  const both = new Promise<void>(resolve => { release = resolve; });
  const writes = [0, 0];
  const racer = (index: number) => new Proxy(shared.bucket, { get(target, property) {
    const value = Reflect.get(target, property) as (...args: unknown[]) => unknown;
    if (property !== 'put') return typeof value === 'function' ? value.bind(target) : value;
    return async (key: string, body: unknown, options: { onlyIf?: unknown }) => {
      if (key === PAIR_MARKER_KEY) {
        assert.deepEqual(options.onlyIf, { etagDoesNotMatch: '*' }, 'the claim is the store\'s conditional write');
        if ((arrived += 1) === 2) release();
        await both;
      } else writes[index] += 1;
      return value.call(target, key, body, options);
    };
  } }) as R2Bucket;
  const clock = 1;
  const results = await Promise.allSettled(dbs.map((db, index) => restoreSnapshot({ db, bucket: racer(index), ...export1, now: () => clock, leaseMs: 1000 })));
  assert.equal(arrived, 2, 'both runs reached the claim before either finished it');
  const winner = results.findIndex(result => result.status === 'fulfilled'), loser = 1 - winner;
  assert.ok(winner >= 0 && results[loser].status === 'rejected', JSON.stringify(results.map(result => result.status)));
  assert.ok(fails('pair_mismatch')((results[loser] as PromiseRejectedResult).reason));

  assert.equal(await appRows(dbs[loser]), 0, 'the loser wrote no application row');
  assert.equal(writes[loser], 0, 'the loser wrote no application object');
  assert.equal(writes[winner], 2);
  assert.equal(appObjects(shared).length, 2);
  assert.equal(JSON.parse(new TextDecoder().decode(shared.fake.blobs.get(MARKER)!.bytes)).pair, (await state(dbs[winner])).pair, 'the marker is the winner\'s and was not replaced');

  const token = (results[winner] as PromiseFulfilledResult<{ token: string }>).value.token;
  assert.equal((await verifyRestore({ db: dbs[winner], bucket: shared.bucket, manifest: export1.manifest, expectedDigest: digest, token, now: () => clock, accept: ['contentDisposition'] })).ok, true);
  assert.deepEqual(await hostedStatus({ db: dbs[winner], bucket: shared.bucket }, digest), { bindable: true });
  await closed({ db: dbs[loser], bucket: shared.bucket }, digest, 'not_verified');

  // The loser can never take the store, during or after its lease, and never certifies against it.
  const etag = shared.fake.blobs.get(MARKER)!.etag;
  await assert.rejects(restoreSnapshot({ db: dbs[loser], bucket: shared.bucket, ...export1, now: () => clock + 5000 }), fails('pair_mismatch'));
  assert.equal(shared.fake.blobs.get(MARKER)!.etag, etag);
  assert.equal(await appRows(dbs[loser]), 0);
  assert.deepEqual(await hostedStatus({ db: dbs[winner], bucket: shared.bucket }, digest), { bindable: true });
  // With a store of its own, the loser's database completes as a separate pair.
  const own = blobStore();
  assert.equal((await restoreHostedSynthetic({ db: dbs[loser], bucket: own.bucket, ...export1, now: () => clock + 5000 })).report.ok, true);
  await closed({ db: dbs[loser], bucket: shared.bucket }, digest, 'pair_mismatch');
});

test('a claim that fails, loses its response or lands damaged: nothing is written without a proven claim, and a retry keeps the same pair', async () => {
  const export1 = await synthetic(), digest = export1.expectedDigest;
  // Unavailable: the conditional write never reaches the store.
  {
    const db = await database(), store = blobStore();
    let clock = 1;
    await assert.rejects(restoreSnapshot({ db, bucket: faulty(store.bucket, { put: async () => { throw new Error('synthetic object store outage'); } }), ...export1, now: () => clock, leaseMs: 1000 }), fails('pair_mismatch'));
    assert.equal(store.fake.blobs.size, 0);
    assert.equal(await appRows(db), 0);
    await closed({ db, bucket: store.bucket }, digest, 'not_verified');
    const pair = (await state(db)).pair;
    clock += 2000;
    const rerun = await restoreHostedSynthetic({ db, bucket: store.bucket, ...export1, now: () => clock });
    assert.deepEqual([rerun.report.ok, rerun.summary.rowsWritten, rerun.summary.objectsWritten], [true, 15, 2]);
    assert.equal((await state(db)).pair, pair, 'the retry claims with the same pair identity');
  }
  // Lost response: the store accepted the claim, the caller saw an error. The stored marker proves the claim.
  {
    const db = await database(), store = blobStore();
    const lostResponse = new Proxy(store.bucket, { get(target, property) {
      const value = Reflect.get(target, property) as (...args: unknown[]) => unknown;
      if (property !== 'put') return typeof value === 'function' ? value.bind(target) : value;
      return async (key: string, ...rest: unknown[]) => { const result = await value.call(target, key, ...rest); if (key === PAIR_MARKER_KEY) throw new Error('synthetic timeout after the write'); return result; };
    } }) as R2Bucket;
    const result = await restoreHostedSynthetic({ db, bucket: lostResponse, ...export1, now: () => 1 });
    assert.deepEqual([result.report.ok, result.summary.rowsWritten, result.summary.objectsWritten], [true, 15, 2]);
    assert.deepEqual(await hostedStatus({ db, bucket: store.bucket }, digest), { bindable: true });
  }
  // Silently dropped: the store reported success and kept nothing.
  {
    const db = await database(), store = blobStore();
    await assert.rejects(restoreSnapshot({ db, bucket: faulty(store.bucket, { lose: true }), ...export1, now: () => 1 }), fails('pair_mismatch'));
    assert.equal(store.fake.blobs.size, 0);
    assert.equal(await appRows(db), 0);
  }
  // Damaged: a marker that is not readable as this restore's is never adopted, replaced or removed by a rerun.
  {
    const db = await database(), store = blobStore();
    let clock = 1;
    await assert.rejects(restoreSnapshot({ db, bucket: faulty(store.bucket, { truncate: true }), ...export1, now: () => clock, leaseMs: 1000 }), fails('pair_mismatch'));
    assert.equal(await appRows(db), 0);
    assert.deepEqual(appObjects(store), []);
    const etag = store.fake.blobs.get(MARKER)!.etag;
    clock += 2000;
    await assert.rejects(restoreSnapshot({ db, bucket: store.bucket, ...export1, now: () => clock }), fails('pair_mismatch'));
    assert.equal(store.fake.blobs.get(MARKER)!.etag, etag, 'cleanup is an operator decision, never automatic');
    assert.equal(await appRows(db), 0);
  }
});

test('a resumed restore keeps its claim, certification never writes the marker, and a marker removed before certification stops it', async () => {
  const export1 = await synthetic(), digest = export1.expectedDigest, db = await database(), store = blobStore();
  let clock = 1;
  const first = await restoreSnapshot({ db, bucket: store.bucket, ...export1, now: () => clock, leaseMs: 1000 });
  const etag = store.fake.blobs.get(MARKER)!.etag;
  await closed({ db, bucket: store.bucket }, digest, 'not_verified');
  clock += 2000;
  await assert.rejects(verifyRestore({ db, bucket: store.bucket, manifest: export1.manifest, expectedDigest: digest, token: first.token, now: () => clock, accept: ['contentDisposition'] }), fails('stale_lease'));
  const second = await restoreSnapshot({ db, bucket: store.bucket, ...export1, now: () => clock, leaseMs: 1000 });
  assert.equal(store.fake.blobs.get(MARKER)!.etag, etag, 'the claim is kept, not rewritten');
  // Without its claim the target is not certified, and verification does not put one back.
  const saved = store.fake.blobs.get(MARKER)!;
  store.fake.blobs.delete(MARKER);
  await assert.rejects(verifyRestore({ db, bucket: store.bucket, manifest: export1.manifest, expectedDigest: digest, token: second.token, now: () => clock, accept: ['contentDisposition'] }), fails('pair_mismatch'));
  assert.equal(store.fake.blobs.has(MARKER), false);
  assert.equal((await state(db)).status, 'restoring');
  store.fake.blobs.set(MARKER, saved);
  const puts = store.fake.calls.put;
  assert.equal((await verifyRestore({ db, bucket: store.bucket, manifest: export1.manifest, expectedDigest: digest, token: second.token, now: () => clock, accept: ['contentDisposition'] })).ok, true);
  assert.equal(store.fake.calls.put, puts);
  assert.deepEqual(await hostedStatus({ db, bucket: store.bucket }, digest), { bindable: true });
});
