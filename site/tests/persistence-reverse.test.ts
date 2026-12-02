/**
 * Reverse recovery: a populated, frozen store that was cut over from takes back the writes the other store
 * accepted, as a digest-bound delta with per-change guards. Fixture stores and invented data only; every
 * outbound request would fail the run.
 */
import { IDENTITY_MAPPING_PREFIXES, identityBackupOf, identityMappingPage } from '../lib/host/persistence/identity-backup';
import { HOST_LOCAL_KEY_PREFIXES, isHostLocalKey } from '../lib/host/host-local';
import { KEY_PREFIX, storeKey } from '../lib/host/identity-link/contract';
import assert from 'node:assert/strict';
import test from 'node:test';
import { FreezeError, awaitDrain, beginFreeze, thaw } from '../lib/host/cutover/admission';
import { MigrationError, createMemoryArchive, exportSnapshot, manifestDigest, restoreSnapshot, verifyRestore, type Manifest } from '../lib/host/persistence/rehearsal';
import { applyDelta, buildDelta, deltaDigest, holdSource, NotDispatchedError, holdStatus, invertDelta, openObjectOperations, settleObjectOperation, releaseTarget, summarize, verifyReverse, type Delta } from '../lib/host/persistence/reverse';
import { SYNTHETIC_OWNER, SYNTHETIC_STUDENT, seedSyntheticDataset } from '../lib/host/persistence/synthetic-dataset';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';

type Stores = { db: D1Database; bucket: R2Bucket };
let clock = 1_800_000_000_000, outbound = 0;
const now = () => clock;
globalThis.fetch = (async () => { outbound += 1; throw new Error('No outbound request is allowed in a recovery.'); }) as typeof fetch;
const fails = (code: string) => (error: unknown) => { assert.ok(error instanceof MigrationError || error instanceof FreezeError, String(error)); assert.equal((error as MigrationError).code, code, (error as Error).message); return true; };
const stores = (): Stores => ({ db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() });
const freeze = async (side: Stores) => { const started = await beginFreeze(side.db, { now: now(), drainMs: 1000 }); return { ...started, ...await awaitDrain(side, { token: started.token, now, sleep: async () => {} }) }; };
const state = async (side: Stores) => { const manifest = await exportSnapshot({ ...side, archive: createMemoryArchive(), now: () => 0, epoch: 'state' }); return JSON.stringify([manifest.tables, manifest.objects]); };
const record = (db: D1Database, id: string, owner: string, kind: string, data: unknown, at = 5) => db.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(id, owner, kind, JSON.stringify(data), at, at).run();
const ENCRYPTED = 'enc:v1:' + Buffer.from(new Uint8Array(96).map((_, index) => (index * 37 + 11) % 256)).toString('base64');
const CAPTURE = `captures/${SYNTHETIC_OWNER}/synthetic-source/r1/1700000000000-synthetic.txt`;
const ATTACHMENT = `chat-attachments/${encodeURIComponent(SYNTHETIC_STUDENT)}/synthetic-conversation/synthetic-file`;
const ADDED = `captures/${SYNTHETIC_OWNER}/synthetic-after-cutover`;

/** Sites is frozen and exported, the export is restored and verified on the other store, which then accepts writes and is frozen. */
async function cutOver(options: { extra?: number } = {}) {
  const sites = stores(), vercel = stores();
  await seedSyntheticDataset(sites);
  const sitesFreeze = await freeze(sites);
  const baseline = { archive: createMemoryArchive(), manifest: null as unknown as Manifest };
  baseline.manifest = await exportSnapshot({ ...sites, archive: baseline.archive, now, epoch: 'cutover-baseline' });
  const baselineDigest = await manifestDigest(baseline.manifest);
  const restored = await restoreSnapshot({ ...vercel, archive: baseline.archive, manifest: baseline.manifest, expectedDigest: baselineDigest, now });
  assert.equal((await verifyRestore({ ...vercel, manifest: baseline.manifest, expectedDigest: baselineDigest, token: restored.token, now })).ok, true);

  // Writes the other store accepted after the cutover: adds, updates and deletes of rows and objects.
  const { db, bucket } = vercel;
  await record(db, 'synthetic-added-owner', SYNTHETIC_OWNER, 'note', { text: 'Added after the cutover', captureKey: ADDED });
  await record(db, 'synthetic-added-student', SYNTHETIC_STUDENT, 'note', { text: 'A student note added after the cutover' });
  await record(db, 'synthetic-action', SYNTHETIC_OWNER, 'action', { status: 'done', receipt: 'synthetic-provider-receipt', sentAt: 4 });
  for (let index = 0; index < (options.extra ?? 0); index += 1) await record(db, `synthetic-bulk-${String(index).padStart(3, '0')}`, SYNTHETIC_OWNER, 'note', { text: `Bulk ${index}` });
  await db.prepare("UPDATE records SET data=?,updated_at=9 WHERE id='synthetic-note-01'").bind(JSON.stringify({ text: 'Edited after the cutover' })).run();
  await db.prepare("DELETE FROM records WHERE id IN ('synthetic-note-02','synthetic-attachment')").run();
  await db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('synthetic-provider-token',?,6)").bind(ENCRYPTED).run();
  await db.prepare("INSERT INTO telegram_updates (id,status,payload,reply,attempts,updated_at) VALUES (9001,'done','{\"synthetic\":true}','Synthetic reply',1,7)").run();
  await bucket.put(ADDED, 'Bytes added after the cutover.', { httpMetadata: { contentType: 'text/plain' } });
  await bucket.put(CAPTURE, 'Capture text replaced after the cutover.', { httpMetadata: { contentType: 'text/plain; charset=utf-8' } });
  await bucket.delete(ATTACHMENT);

  const vercelFreeze = await freeze(vercel);
  const current = { archive: createMemoryArchive(), manifest: null as unknown as Manifest };
  current.manifest = await exportSnapshot({ ...vercel, archive: current.archive, now, epoch: 'after-cutover' });
  const generations = { source: { epoch: vercelFreeze.epoch, digest: vercelFreeze.digest }, target: { epoch: sitesFreeze.epoch } };
  const delta = await buildDelta({ baseline, current, generations }), expectedDigest = await deltaDigest(delta);
  const apply = (target: Stores = sites, overrides: Partial<Parameters<typeof applyDelta>[0]> = {}) => applyDelta({ ...target, delta, expectedDigest, baseline, current, now, ...overrides });
  const verify = (token: string, target: Stores = sites) => verifyReverse({ ...target, delta, expectedDigest, baseline, current: current.manifest, token, now });
  const hold = () => holdSource({ ...vercel, delta, expectedDigest, baselineDigest, current: current.manifest, now });
  return { sites, vercel, sitesFreeze, vercelFreeze, baseline, baselineDigest, current, delta, expectedDigest, generations, apply, verify, hold };
}
/** The same store with one method replaced. */
const patched = <T extends object>(target: T, method: string, replacement: (original: (...args: unknown[]) => Promise<unknown>) => (...args: unknown[]) => Promise<unknown>): T => new Proxy(target, { get(inner, property) {
  const value = Reflect.get(inner, property);
  if (typeof value !== 'function') return value;
  const bound = value.bind(inner) as (...args: unknown[]) => Promise<unknown>;
  return property === method ? replacement(bound) : bound;
} });

test('accepted adds, updates and deletes return to the populated store; both writers stay closed until both sides are verified', async () => {
  const run = await cutOver();
  assert.deepEqual(summarize(run.delta), { rows: { added: 5, updated: 1, deleted: 2 }, objects: { added: 1, updated: 1, deleted: 1 } });
  // The store that took over is held first, and can never be thawed again.
  assert.equal((await run.hold()).role, 'source');
  assert.equal((await run.hold()).role, 'source', 'holding again is harmless');
  await assert.rejects(thaw(run.vercel.db, { token: run.vercelFreeze.token }), fails('held'));

  const before = await state(run.sites);
  const summary = await run.apply();
  assert.deepEqual({ ...summary, token: '' }, { token: '', rowsWritten: 8, rowsAlready: 0, objectsWritten: 2, objectsDeleted: 1, objectsAlready: 0 });
  assert.notEqual(await state(run.sites), before);
  // Applied but not verified: the receiving store cannot be thawed or released.
  await assert.rejects(thaw(run.sites.db, { token: run.sitesFreeze.token }), fails('held'));
  await assert.rejects(releaseTarget({ target: run.sites, source: run.vercel, expectedDigest: run.expectedDigest, delta: run.delta, baseline: run.baseline, now }), fails('not_verified'));
  assert.deepEqual(await run.verify(summary.token), { ok: true });
  assert.equal(await state(run.sites), await state(run.vercel), 'the two stores hold the same rows and objects');
  await assert.rejects(run.apply(), fails('already_verified'));
  await assert.rejects(thaw(run.sites.db, { token: run.sitesFreeze.token }), fails('held'));

  // Exact values: SQLite types, encrypted text, receipts, object bytes and metadata.
  const { db, bucket } = run.sites;
  assert.equal(await db.prepare("SELECT value FROM keys WHERE key='synthetic-provider-token'").first('value'), ENCRYPTED);
  assert.deepEqual(await db.prepare("SELECT typeof(id) AS t, status, reply, attempts FROM telegram_updates WHERE id=9001").first(), { t: 'integer', status: 'done', reply: 'Synthetic reply', attempts: 1 });
  assert.equal(await db.prepare("SELECT data FROM records WHERE id='synthetic-action'").first('data'), JSON.stringify({ status: 'done', receipt: 'synthetic-provider-receipt', sentAt: 4 }));
  assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM records WHERE id IN ('synthetic-note-02','synthetic-attachment')").first('total'), 0);
  assert.equal(await (await bucket.get(CAPTURE))!.text(), 'Capture text replaced after the cutover.');
  assert.equal(await (await bucket.get(ADDED))!.text(), 'Bytes added after the cutover.');
  assert.equal(await bucket.get(ATTACHMENT), null);
  // Owner and student rows keep their accounts.
  const owners = (side: Stores) => side.db.prepare('SELECT id,owner FROM records ORDER BY id').all().then(result => JSON.stringify(result.results));
  assert.equal(await owners(run.sites), await owners(run.vercel));
  assert.equal(await db.prepare("SELECT owner FROM records WHERE id='synthetic-added-student'").first('owner'), SYNTHETIC_STUDENT);
  // An update the other store already answered is deduplicated here: the webhook's own insert changes nothing.
  const redelivered = await db.prepare("INSERT OR IGNORE INTO telegram_updates (id,status,payload,updated_at) VALUES (?,?,?,?)").bind(9001, 'pending', '{}', 99).run();
  assert.equal(redelivered.meta.changes, 0);

  // Release needs the other store still held and unchanged; then the receiving store can be thawed, the other never.
  await run.vercel.db.prepare("UPDATE records SET data='{}' WHERE id='synthetic-note-05'").run();
  await assert.rejects(releaseTarget({ target: run.sites, source: run.vercel, expectedDigest: run.expectedDigest, delta: run.delta, baseline: run.baseline, now }), fails('source_changed'));
  await run.vercel.db.prepare("UPDATE records SET data=? WHERE id='synthetic-note-05'").bind(JSON.stringify({ text: 'Synthetic note 5' })).run();
  assert.deepEqual(await releaseTarget({ target: run.sites, source: run.vercel, expectedDigest: run.expectedDigest, delta: run.delta, baseline: run.baseline, now }), { released: true });
  await thaw(run.sites.db, { token: run.sitesFreeze.token });
  await assert.rejects(thaw(run.vercel.db, { token: run.vercelFreeze.token }), fails('held'));
  assert.equal(outbound, 0, 'no external action was replayed');
});

test('a receiving store that diverged from the cutover baseline is quarantined: nothing is written and nothing is overwritten', async () => {
  const run = await cutOver();
  const { db, bucket } = run.sites;
  // Changes made behind the freeze: a row the delta does not touch, a row it updates, a new row, a changed object.
  await db.prepare("UPDATE records SET data='{\"text\":\"Diverged on Sites\"}' WHERE id='synthetic-note-07'").run();
  await db.prepare("UPDATE records SET data='{\"text\":\"Also edited on Sites\"}' WHERE id='synthetic-note-01'").run();
  await record(db, 'synthetic-sites-only', SYNTHETIC_OWNER, 'note', { text: 'Written on Sites after the freeze' });
  await db.prepare("DELETE FROM records WHERE id='synthetic-note-09'").run();
  await bucket.put(CAPTURE, 'Diverged capture bytes.', { httpMetadata: { contentType: 'text/plain; charset=utf-8' } });
  const diverged = await state(run.sites);
  await assert.rejects(run.apply(), (error: unknown) => { fails('quarantined')(error); assert.match((error as Error).message, /^5 items/); assert.doesNotMatch((error as Error).message, /synthetic-|captures\//); return true; });
  assert.equal(await state(run.sites), diverged, 'no row or object was written');
  const held = await holdStatus(db);
  assert.ok(held && held.role === 'target' && held.status === 'quarantined');
  assert.deepEqual(held.conflicts!.map(item => `${item.where}:${item.found}`).sort(), ['objects:changed', 'records:added', 'records:changed', 'records:changed', 'records:removed']);
  assert.doesNotMatch(JSON.stringify(held), /synthetic-note|synthetic-sites|captures\/|vercel-preview-synthetic/, 'the quarantine names no key, account or content');
  await assert.rejects(thaw(db, { token: run.sitesFreeze.token }), fails('held'));
  await assert.rejects(run.apply(), fails('quarantined'));
  assert.equal(await state(run.sites), diverged);

  // Once an operator has resolved every divergence the same delta applies.
  await db.prepare("UPDATE records SET data=? WHERE id='synthetic-note-07'").bind(JSON.stringify({ text: 'Synthetic note 7' })).run();
  await db.prepare("UPDATE records SET data=? WHERE id='synthetic-note-01'").bind(JSON.stringify({ text: 'Synthetic note 1' })).run();
  await db.prepare("DELETE FROM records WHERE id='synthetic-sites-only'").run();
  await record(db, 'synthetic-note-09', SYNTHETIC_STUDENT, 'note', { text: 'Synthetic note 9' }, 1_700_000_000_011);
  await bucket.put(CAPTURE, 'Synthetic capture text for a restore rehearsal.', { httpMetadata: { contentType: 'text/plain; charset=utf-8' } });
  const summary = await run.apply();
  assert.deepEqual(await run.verify(summary.token), { ok: true });
});

test('generations and digests: an unfrozen or re-frozen side, a writer still admitted, another delta or other exports change nothing', async () => {
  const run = await cutOver();
  const before = await state(run.sites);
  await assert.rejects(applyDelta({ ...run.sites, delta: run.delta, expectedDigest: 'f'.repeat(64), baseline: run.baseline, current: run.current, now }), fails('digest_mismatch'));
  const tampered: Delta = structuredClone(run.delta);
  tampered.tables[1].changes[0].after = null;
  await assert.rejects(applyDelta({ ...run.sites, delta: tampered, expectedDigest: run.expectedDigest, baseline: run.baseline, current: run.current, now }), fails('digest_mismatch'));
  await assert.rejects(run.apply(run.sites, { baseline: run.current }), fails('digest_mismatch'));
  // A writer admitted on the receiving store.
  await run.sites.db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('migration:admission:synthetic-writer','{}',1)").run();
  await assert.rejects(run.apply(), fails('not_frozen'));
  await run.sites.db.prepare("DELETE FROM keys WHERE key='migration:admission:synthetic-writer'").run();
  // Thawed, and frozen again in a later epoch.
  await thaw(run.sites.db, { token: run.sitesFreeze.token });
  await assert.rejects(run.apply(), fails('not_frozen'));
  const later = await freeze(run.sites);
  assert.notEqual(later.epoch, run.sitesFreeze.epoch);
  await assert.rejects(run.apply(), fails('not_frozen'));
  assert.equal(await state(run.sites), before);
  assert.equal(await holdStatus(run.sites.db), null, 'nothing was claimed');

  // The store that took over: not from this baseline, changed after it drained, or thawed.
  await assert.rejects(holdSource({ ...run.sites, delta: run.delta, expectedDigest: run.expectedDigest, baselineDigest: run.baselineDigest, current: run.current.manifest, now }), fails('not_verified'));
  await run.vercel.db.prepare("UPDATE records SET data='{}' WHERE id='synthetic-note-05'").run();
  await assert.rejects(run.hold(), fails('not_frozen'));
  await run.vercel.db.prepare("UPDATE records SET data=? WHERE id='synthetic-note-05'").bind(JSON.stringify({ text: 'Synthetic note 5' })).run();
  await thaw(run.vercel.db, { token: run.vercelFreeze.token });
  await assert.rejects(run.hold(), fails('not_frozen'));
  assert.equal(await holdStatus(run.vercel.db), null);
});

test('a crash, a failed batch or a failed object write leaves a recovery that a rerun completes; a live lease and a stale holder are refused', async () => {
  const run = await cutOver({ extra: 70 });
  await run.hold();
  // The object store fails on the second write.
  let puts = 0;
  const failingBucket = patched(run.sites.bucket, 'put', original => async (...args) => { puts += 1; if (puts === 2) throw new NotDispatchedError('synthetic object store failure'); return original(...args); });
  await assert.rejects(run.apply({ db: run.sites.db, bucket: failingBucket }), /synthetic object store failure/);
  await assert.rejects(run.apply(), fails('restore_in_progress'));
  clock += 5 * 60_000 + 1;
  // The database fails on the third batch: earlier batches are in, that one is rolled back whole.
  let batches = 0;
  const failingDb = patched(run.sites.db, 'batch', original => async (...args) => { batches += 1; if (batches === 3) throw new Error('synthetic database failure'); return original(...args); });
  const stale = await run.apply({ db: failingDb, bucket: run.sites.bucket }).then(() => assert.fail('the batch should fail'), error => { fails('batch_failed')(error); return null; });
  assert.equal(stale, null);
  const partial = Number(await run.sites.db.prepare("SELECT COUNT(*) AS total FROM records WHERE id LIKE 'synthetic-bulk-%'").first('total'));
  // Batches hold 20 changes in key order; the first records batch carries four other rows and 16 of these.
  assert.equal(partial, 16, 'the first records batch is in whole, the failed one not at all');
  await assert.rejects(thaw(run.sites.db, { token: run.sitesFreeze.token }), fails('held'));
  // A process that died holding the lease: nothing proceeds until the lease has expired, then a rerun takes over.
  await assert.rejects(run.apply(), fails('restore_in_progress'));
  clock += 5 * 60_000 + 1;
  // This run dies after the rows, before the object deletion.
  const dying = patched(run.sites.bucket, 'delete', () => async () => { throw new NotDispatchedError('synthetic crash'); });
  await assert.rejects(run.apply({ db: run.sites.db, bucket: dying }), /synthetic crash/);
  clock += 5 * 60_000 + 1;
  const summary = await run.apply();
  assert.equal(summary.rowsWritten, 0);
  assert.equal(summary.rowsAlready, 78);
  assert.deepEqual([summary.objectsWritten, summary.objectsAlready, summary.objectsDeleted], [0, 2, 1]);
  // A holder whose lease lapsed cannot certify; the current one can.
  clock += 5 * 60_000 + 1;
  await assert.rejects(run.verify(summary.token), fails('stale_lease'));
  const again = await run.apply();
  await assert.rejects(run.verify(summary.token), fails('stale_lease'));
  assert.deepEqual(await run.verify(again.token), { ok: true });
  assert.equal(await state(run.sites), await state(run.vercel));
  assert.equal(outbound, 0);
});

test('a row that changes between the check and the write fails its whole batch; the divergent value is kept and the rerun quarantines', async () => {
  const run = await cutOver();
  let fired = false;
  const racing = patched(run.sites.db, 'batch', original => async (...args) => {
    if (!fired) { fired = true; await run.sites.db.prepare("UPDATE records SET data='{\"text\":\"Written during the recovery\"}' WHERE id='synthetic-note-01'").run(); }
    return original(...args);
  });
  await assert.rejects(run.apply({ db: racing, bucket: run.sites.bucket }), fails('batch_failed'));
  assert.equal(await run.sites.db.prepare("SELECT data FROM records WHERE id='synthetic-note-01'").first('data'), '{"text":"Written during the recovery"}');
  assert.equal(Number(await run.sites.db.prepare("SELECT COUNT(*) AS total FROM records WHERE id LIKE 'synthetic-added-%' OR id='synthetic-action'").first('total')), 0, 'no other change of that batch landed');
  clock += 5 * 60_000 + 1;
  await assert.rejects(run.apply(), fails('quarantined'));
  assert.equal(await run.sites.db.prepare("SELECT data FROM records WHERE id='synthetic-note-01'").first('data'), '{"text":"Written during the recovery"}');
  // A freeze lost mid-run stops the next batch in the same statement.
  const other = await cutOver();
  let once = false;
  const thawing = patched(other.sites.db, 'batch', original => async (...args) => { if (!once) { once = true; await thaw(other.sites.db, { token: other.sitesFreeze.token }).catch(() => other.sites.db.prepare("DELETE FROM keys WHERE key='migration:freeze'").run()); } return original(...args); });
  await assert.rejects(other.apply({ db: thawing, bucket: other.sites.bucket }), fails('not_frozen'));
  assert.equal(Number(await other.sites.db.prepare("SELECT COUNT(*) AS total FROM records WHERE id LIKE 'synthetic-added-%'").first('total')), 0);
});

test('the delta is recoverable: its inverse returns the verified store to the cutover baseline from the before images', async () => {
  const run = await cutOver();
  const baselineState = await state(run.sites);
  const forward = await run.apply();
  await run.verify(forward.token);
  const inverse = invertDelta(run.delta, run.generations), inverseDigest = await deltaDigest(inverse);
  const back = await applyDelta({ ...run.sites, delta: inverse, expectedDigest: inverseDigest, baseline: run.current, current: run.baseline, now });
  assert.deepEqual([back.rowsWritten, back.objectsWritten, back.objectsDeleted], [8, 2, 1]);
  assert.deepEqual(await verifyReverse({ ...run.sites, delta: inverse, expectedDigest: inverseDigest, baseline: run.current, current: run.baseline.manifest, token: back.token, now }), { ok: true });
  assert.equal(await state(run.sites), baselineState);
  assert.deepEqual(new Uint8Array(await (await run.sites.bucket.get(ATTACHMENT))!.arrayBuffer()), new Uint8Array([83, 89, 78, 84, 72, 0, 255]));
});

test('a delta is never built across accounts or from altered archives', async () => {
  const run = await cutOver();
  // A row that changed owner after the cutover is not carried back as an update.
  const moved = stores();
  const restored = await restoreSnapshot({ ...moved, archive: run.baseline.archive, manifest: run.baseline.manifest, expectedDigest: run.baselineDigest, now });
  assert.ok(restored.rowsWritten > 0);
  await moved.db.prepare("UPDATE records SET owner=? WHERE id='synthetic-note-01'").bind(SYNTHETIC_STUDENT).run();
  const archive = createMemoryArchive(), manifest = await exportSnapshot({ ...moved, archive, now, epoch: 'moved' });
  await assert.rejects(buildDelta({ baseline: run.baseline, current: { archive, manifest }, generations: run.generations }), fails('cross_owner_link'));
  // An archive whose chunk was altered after the export.
  const chunk = (await run.current.archive.readChunk('records', 0))!;
  chunk.rows[0][3] = ['text', '{"text":"altered"}'];
  await run.current.archive.writeChunk(chunk);
  await assert.rejects(buildDelta({ baseline: run.baseline, current: run.current, generations: run.generations }), fails('digest_mismatch'));
});

test('host-local sign-in rows are backed up apart and never carried; a store that cannot keep contentDisposition does not strip it from the receiving store', async () => {
  const sites = stores(), vercel = stores();
  await seedSyntheticDataset(sites);
  const KEPT = `chat-attachments/${encodeURIComponent(SYNTHETIC_STUDENT)}/synthetic-conversation/synthetic-report`, REPLACED = `chat-attachments/${encodeURIComponent(SYNTHETIC_OWNER)}/synthetic-conversation/synthetic-sheet`, NEW = `chat-attachments/${encodeURIComponent(SYNTHETIC_OWNER)}/synthetic-conversation/synthetic-new`;
  const named = (name: string) => ({ httpMetadata: { contentType: 'text/csv', contentDisposition: `attachment; filename="${name}"` } });
  await sites.bucket.put(KEPT, 'synthetic,report', named('synthetic report.csv'));
  await sites.bucket.put(REPLACED, 'synthetic,sheet', named('synthetic sheet.csv'));
  // The legacy host's own link row: it stays as it is.
  await sites.db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('identity-link:issued:synthetic-legacy','{\"v\":1}',3)").run();
  const sitesFreeze = await freeze(sites);
  const baseline = { archive: createMemoryArchive(), manifest: null as unknown as Manifest };
  baseline.manifest = await exportSnapshot({ ...sites, archive: baseline.archive, now, epoch: 'cutover-baseline' });
  const baselineDigest = await manifestDigest(baseline.manifest);
  const restored = await restoreSnapshot({ ...vercel, archive: baseline.archive, manifest: baseline.manifest, expectedDigest: baselineDigest, now });
  await verifyRestore({ ...vercel, manifest: baseline.manifest, expectedDigest: baselineDigest, token: restored.token, now });
  // The store that took over keeps no contentDisposition, as Blob does not.
  const plain = { httpMetadata: { contentType: 'text/csv' } };
  await vercel.bucket.put(KEPT, 'synthetic,report', plain);
  await vercel.bucket.put(REPLACED, 'synthetic,sheet,edited', plain);
  await vercel.bucket.put(NEW, 'synthetic,new', plain);
  // Its sign-in mapping, and a change to the copied legacy row.
  const MAPPING = JSON.stringify({ v: 1, subject: 'synthetic-subject', userId: SYNTHETIC_OWNER });
  await vercel.db.batch([
    vercel.db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('identity-link:map:synthetic-digest',?,8)").bind(MAPPING),
    vercel.db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('identity-link:legacy:synthetic-digest','synthetic-identity-digest',8)"),
    vercel.db.prepare("DELETE FROM keys WHERE key='identity-link:issued:synthetic-legacy'"),
    // Restartable sign-in state and the scheduler's rows: never exported and never backed up.
    ...['identity-link:challenge:synthetic-c', 'identity-link:ticket:synthetic-t', 'identity-link:issued:synthetic-i', 'identity-link:proof:synthetic-p', 'host-session:synthetic-s', 'host-oidc:synthetic-o', 'vercel-scheduler:control'].map(key => vercel.db.prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,'{\"restartable\":\"synthetic-restartable\"}',8)").bind(key)),
    vercel.db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('synthetic-setting','after',8)"),
  ]);
  const vercelFreeze = await freeze(vercel);
  const current = { archive: createMemoryArchive(), manifest: null as unknown as Manifest };
  current.manifest = await exportSnapshot({ ...vercel, archive: current.archive, now, epoch: 'after-cutover' });
  const generations = { source: { epoch: vercelFreeze.epoch, digest: vercelFreeze.digest }, target: { epoch: sitesFreeze.epoch } };

  // Without the declaration the missing field is an ordinary change and would be stripped; with it, it is kept and counted.
  const naive = await buildDelta({ baseline, current, generations });
  assert.equal(naive.objects.find(item => item.key === KEPT)?.after?.contentDisposition, null);
  const delta = await buildDelta({ baseline, current, generations, notKept: ['contentDisposition'] }), expectedDigest = await deltaDigest(delta);
  assert.deepEqual(delta.notCarried.contentDisposition, { kept: 2, absent: 1 });
  assert.deepEqual(summarize(delta), { rows: { added: 1, updated: 0, deleted: 0 }, objects: { added: 1, updated: 1, deleted: 0 } });
  // The integrated export filter: no host-local row is read, digested or archived, so none can be in a delta.
  const archived = JSON.stringify(current.manifest) + JSON.stringify(await Promise.all(current.manifest.tables.flatMap(table => table.chunks.map((_, index) => current.archive.readChunk(table.name, index)))));
  assert.match(archived, /synthetic-setting/);
  assert.doesNotMatch(archived, /identity-link:|host-session:|host-oidc:|vercel-scheduler:|migration:|synthetic-subject|synthetic-restartable/, 'no host-local row or value is in the export');
  assert.doesNotMatch(JSON.stringify(delta), /identity-link:|host-session:|host-oidc:|vercel-scheduler:|synthetic-subject|synthetic-restartable/, 'no host-local row or value is in the delta');
  // The separate backup: only the durable mappings, read from the store itself in bounded pages.
  const page = await identityMappingPage(vercel.db, null, 1), rest = await identityMappingPage(vercel.db, page.rows[0].key, 100);
  assert.deepEqual([page.exhausted, rest.exhausted], [false, true]);
  const backup = await identityBackupOf([...page.rows, ...rest.rows]);
  assert.deepEqual(backup.rows, [{ key: 'identity-link:legacy:synthetic-digest', value: 'synthetic-identity-digest' }, { key: 'identity-link:map:synthetic-digest', value: MAPPING }]);
  assert.deepEqual(backup.kinds, ['legacy', 'map']);
  await assert.rejects(identityBackupOf([{ key: 'identity-link:ticket:synthetic-t', value: '{}' }]), /Only durable identity mappings/);
  // The backup's names are the identity link's and the export filter covers the whole namespace.
  assert.deepEqual([...IDENTITY_MAPPING_PREFIXES], [storeKey('legacy', ''), storeKey('map', '')]);
  assert.ok(IDENTITY_MAPPING_PREFIXES.every(prefix => prefix.startsWith(KEY_PREFIX)) && isHostLocalKey(KEY_PREFIX) && HOST_LOCAL_KEY_PREFIXES.includes(KEY_PREFIX as typeof HOST_LOCAL_KEY_PREFIXES[number]));

  await holdSource({ ...vercel, delta, expectedDigest, baselineDigest, current: current.manifest, now });
  const applied = await applyDelta({ ...sites, delta, expectedDigest, baseline, current, now });
  assert.deepEqual([applied.rowsWritten, applied.objectsWritten], [1, 2]);
  assert.deepEqual(await verifyReverse({ ...sites, delta, expectedDigest, baseline, current: current.manifest, token: applied.token, now }), { ok: true });
  assert.deepEqual(await releaseTarget({ target: sites, source: vercel, expectedDigest, delta, baseline, now }), { released: true });
  // The receiving store: no foreign mapping, its own link row untouched, the application row in.
  assert.equal(Number(await sites.db.prepare("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'identity-link:map:%' OR key LIKE 'identity-link:legacy:%'").first('total')), 0);
  assert.equal(await sites.db.prepare("SELECT value FROM keys WHERE key='identity-link:issued:synthetic-legacy'").first('value'), '{"v":1}');
  assert.equal(await sites.db.prepare("SELECT value FROM keys WHERE key='synthetic-setting'").first('value'), 'after');
  // The store that took over still holds its mapping.
  assert.equal(await vercel.db.prepare("SELECT value FROM keys WHERE key='identity-link:map:synthetic-digest'").first('value'), MAPPING);
  // Object metadata: kept where the receiving store had it, including under replaced bytes; absent on the new object.
  const meta = async (key: string) => { const object = (await sites.bucket.get(key))!; return [await object.text(), object.httpMetadata?.contentDisposition ?? null]; };
  assert.deepEqual(await meta(KEPT), ['synthetic,report', 'attachment; filename="synthetic report.csv"']);
  assert.deepEqual(await meta(REPLACED), ['synthetic,sheet,edited', 'attachment; filename="synthetic sheet.csv"']);
  assert.deepEqual(await meta(NEW), ['synthetic,new', null]);
  // The receiving store's own host-local rows are its own: outside the comparison, left as they are.
  assert.equal(Number(await sites.db.prepare("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'identity-link:%'").first('total')), 1);
});

/** A store whose next `method` call on `key` waits for `release` before it reaches the store. */
function pausing(bucket: R2Bucket, method: 'put' | 'delete', key: string) {
  let release = () => {}, reached = () => {}, used = false;
  const gate = new Promise<void>(resolve => { release = resolve; }), arrived = new Promise<void>(resolve => { reached = resolve; });
  const paused = patched(bucket, method, original => async (...args) => { if (args[0] === key && !used) { used = true; reached(); await gate; } return original(...args); });
  return { bucket: paused, release, arrived };
}
const LEASE = 5 * 60_000 + 1;
const CONFIRMED = { basis: 'provider-confirmed', reference: 'synthetic-provider-request-log-0001' } as const;

test('a put that outlives its lease blocks takeover, verification, release, thaw and the inverse until it returns', async () => {
  const run = await cutOver();
  await run.hold();
  const slow = pausing(run.sites.bucket, 'put', CAPTURE);
  const first = run.apply({ db: run.sites.db, bucket: slow.bucket });
  let firstError: unknown = null;
  first.catch(error => { firstError = error; });
  await slow.arrived;
  const [open] = await openObjectOperations(run.sites.db);
  assert.equal(open.op, 'put');
  assert.doesNotMatch(JSON.stringify(open), /captures\/|synthetic-source|vercel-preview-synthetic/, 'the open call names its object by hash only');
  // The executor is paused past its lease. Nothing else may act on the store.
  clock += LEASE;
  await assert.rejects(run.apply(), fails('object_unsettled'));
  await assert.rejects(run.verify('any-token'), fails('object_unsettled'));
  await assert.rejects(releaseTarget({ target: run.sites, source: run.vercel, expectedDigest: run.expectedDigest, delta: run.delta, baseline: run.baseline, now }), fails('object_unsettled'));
  await assert.rejects(thaw(run.sites.db, { token: run.sitesFreeze.token }), fails('held'));
  const inverse = invertDelta(run.delta, run.generations);
  await assert.rejects(applyDelta({ ...run.sites, delta: inverse, expectedDigest: await deltaDigest(inverse), baseline: run.current, current: run.baseline, now }), fails('object_unsettled'));
  // Even with the hold row removed by hand the freeze does not lift while the call is open.
  const hold = await run.sites.db.prepare("SELECT value FROM keys WHERE key='migration:hold'").first<string>('value');
  await run.sites.db.prepare("DELETE FROM keys WHERE key='migration:hold'").run();
  await assert.rejects(thaw(run.sites.db, { token: run.sitesFreeze.token }), fails('held'));
  await assert.rejects(run.apply(), fails('object_unsettled'));
  await run.sites.db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('migration:hold',?,1)").bind(hold).run();
  // Not closable without the attestation.
  await assert.rejects(settleObjectOperation({ ...run.sites, delta: run.delta, expectedDigest: run.expectedDigest, id: open.id, executorConfirmedStopped: false, now }), fails('object_unsettled'));
  assert.equal(await (await run.sites.bucket.get(CAPTURE))!.text(), 'Synthetic capture text for a restore rehearsal.', 'the paused put has not landed');

  // The call returns: the old run records the outcome, closes its call, and can do nothing further.
  slow.release();
  await first.catch(() => {});
  fails('stale_lease')(firstError);
  assert.equal(await (await run.sites.bucket.get(CAPTURE))!.text(), 'Capture text replaced after the cutover.');
  assert.deepEqual(await openObjectOperations(run.sites.db), []);
  const second = await run.apply();
  assert.deepEqual([second.objectsWritten, second.objectsAlready], [0, 2], 'the late put is found applied, not repeated');
  assert.deepEqual(await run.verify(second.token), { ok: true });
});

test('a delete that outlives its lease: closed only by an attested, reconciled operator step; a second run then completes', async () => {
  const run = await cutOver();
  await run.hold();
  const slow = pausing(run.sites.bucket, 'delete', ATTACHMENT);
  const first = run.apply({ db: run.sites.db, bucket: slow.bucket });
  first.catch(() => {});
  await slow.arrived;
  const [open] = await openObjectOperations(run.sites.db);
  assert.equal(open.op, 'delete');
  const settle = (overrides: Partial<Parameters<typeof settleObjectOperation>[0]> = {}) => settleObjectOperation({ ...run.sites, delta: run.delta, expectedDigest: run.expectedDigest, id: open.id, executorConfirmedStopped: true, settlement: CONFIRMED, now, ...overrides });
  // While the lease is current the run is presumed alive, whatever is attested.
  await assert.rejects(settle(), fails('restore_in_progress'));
  clock += LEASE;
  await assert.rejects(run.apply(), fails('object_unsettled'));
  await assert.rejects(settle({ executorConfirmedStopped: false }), fails('object_unsettled'));
  await assert.rejects(settle({ expectedDigest: 'f'.repeat(64) }), fails('digest_mismatch'));
  // A stored object that is neither image is not reconciled.
  await run.sites.bucket.put(ATTACHMENT, 'unexpected bytes', { httpMetadata: { contentType: 'application/octet-stream' } });
  await assert.rejects(settle(), fails('conflict'));
  assert.equal((await openObjectOperations(run.sites.db)).length, 1);
  await run.sites.bucket.put(ATTACHMENT, new Uint8Array([83, 89, 78, 84, 72, 0, 255]), { httpMetadata: { contentType: 'application/octet-stream' } });
  assert.deepEqual(await settle(), { settled: true, outcome: 'not_applied' });
  assert.deepEqual(await settle(), { settled: false });
  const second = await run.apply();
  assert.equal(second.objectsDeleted, 1);
  assert.deepEqual(await run.verify(second.token), { ok: true });
  assert.equal(await run.sites.bucket.get(ATTACHMENT), null);
  // The old executor was attested stopped. If it was not, its late delete is idempotent here, and it cannot go on.
  slow.release();
  await assert.rejects(first, fails('stale_lease'));
  assert.equal(await state(run.sites), await state(run.vercel));
});

test('a paused create is written create-only: after an attested close and an inverse, the late call cannot replace what is there', async () => {
  const run = await cutOver();
  await run.hold();
  const slow = pausing(run.sites.bucket, 'put', ADDED);
  const first = run.apply({ db: run.sites.db, bucket: slow.bucket });
  first.catch(() => {});
  await slow.arrived;
  const [open] = await openObjectOperations(run.sites.db);
  clock += LEASE;
  assert.deepEqual(await settleObjectOperation({ ...run.sites, delta: run.delta, expectedDigest: run.expectedDigest, id: open.id, executorConfirmedStopped: true, settlement: CONFIRMED, now }), { settled: true, outcome: 'not_applied' });
  const second = await run.apply();
  await run.verify(second.token);
  // A new writer puts other bytes at that key (here: by hand, standing for any later accepted write).
  await run.sites.bucket.put(ADDED, 'Written by a later writer.', { httpMetadata: { contentType: 'text/plain' } });
  slow.release();
  await first.catch(() => {});
  assert.equal(await (await run.sites.bucket.get(ADDED))!.text(), 'Written by a later writer.', 'the late create-only put was refused by the store');
});

/** A store whose next `method` call on `key` fails at once like a timeout, while the operation itself commits only when `commit` is called. */
function deferring(bucket: R2Bucket, method: 'put' | 'delete', key: string) {
  let commit: () => Promise<unknown> = async () => {}, used = false;
  const store = patched(bucket, method, original => async (...args) => {
    if (args[0] !== key || used) return original(...args);
    used = true;
    commit = () => original(...args);
    throw new Error('synthetic timeout: no response from the object store');
  });
  return { bucket: store, commit: () => commit() };
}
const blocked = async (run: Awaited<ReturnType<typeof cutOver>>) => {
  await assert.rejects(run.apply(), fails('object_unsettled'));
  await assert.rejects(run.verify('any-token'), fails('object_unsettled'));
  await assert.rejects(releaseTarget({ target: run.sites, source: run.vercel, expectedDigest: run.expectedDigest, delta: run.delta, baseline: run.baseline, now }), fails('object_unsettled'));
  await assert.rejects(thaw(run.sites.db, { token: run.sitesFreeze.token }), fails('held'));
  const inverse = invertDelta(run.delta, run.generations);
  await assert.rejects(applyDelta({ ...run.sites, delta: inverse, expectedDigest: await deltaDigest(inverse), baseline: run.current, current: run.baseline, now }), fails('object_unsettled'));
};

test('a put that times out stays admitted while the remote write is still pending and after it commits; only provider evidence closes it', async () => {
  const run = await cutOver();
  await run.hold();
  const remote = deferring(run.sites.bucket, 'put', CAPTURE);
  await assert.rejects(run.apply({ db: run.sites.db, bucket: remote.bucket }), fails('object_unsettled'));
  const [open] = await openObjectOperations(run.sites.db);
  assert.equal(open.op, 'put');
  assert.equal(open.ambiguous?.observed, 'before', 'the read straight after the failure still shows the old bytes');
  const settle = (overrides: Partial<Parameters<typeof settleObjectOperation>[0]> = {}) => settleObjectOperation({ ...run.sites, delta: run.delta, expectedDigest: run.expectedDigest, id: open.id, executorConfirmedStopped: true, now, ...overrides });
  // The run has returned and its lease then lapses. The before image and a stopped executor prove nothing.
  await blocked(run);
  clock += LEASE;
  await blocked(run);
  await assert.rejects(settle(), fails('object_unsettled'));
  await assert.rejects(settle({ settlement: { basis: 'provider-confirmed', reference: 'short' } }), fails('object_unsettled'));
  assert.equal((await openObjectOperations(run.sites.db)).length, 1);
  // The remote write commits long after the local failure.
  await remote.commit();
  assert.equal(await (await run.sites.bucket.get(CAPTURE))!.text(), 'Capture text replaced after the cutover.');
  // The after image is there, and the call is still open: nothing in the store says the request has drained.
  await blocked(run);
  await assert.rejects(settle(), fails('object_unsettled'));
  assert.deepEqual(await settle({ settlement: CONFIRMED }), { settled: true, outcome: 'applied' });
  const record = await run.sites.db.prepare("SELECT value FROM keys WHERE key LIKE 'migration:object-settled:%'").first<string>('value');
  assert.match(record!, /"basis":"provider-confirmed"/);
  assert.doesNotMatch(record!, /synthetic-provider-request-log|captures\//, 'the settlement record keeps a hash of the reference and of the item');
  const second = await run.apply();
  assert.deepEqual(await run.verify(second.token), { ok: true });
});

test('a delete that times out stays admitted; a provider operation bound counts from the stopped executor; the deferred delete then lands harmlessly', async () => {
  const run = await cutOver();
  await run.hold();
  const remote = deferring(run.sites.bucket, 'delete', ATTACHMENT);
  await assert.rejects(run.apply({ db: run.sites.db, bucket: remote.bucket }), fails('object_unsettled'));
  const [open] = await openObjectOperations(run.sites.db);
  assert.deepEqual([open.op, open.ambiguous?.observed], ['delete', 'before']);
  clock += LEASE;
  await blocked(run);
  const stoppedAt = clock, bound = { basis: 'provider-operation-bound', reference: 'synthetic-provider-limit-document', boundMs: 60_000, executorStoppedAt: stoppedAt } as const;
  const settle = (settlement?: Parameters<typeof settleObjectOperation>[0]['settlement']) => settleObjectOperation({ ...run.sites, delta: run.delta, expectedDigest: run.expectedDigest, id: open.id, executorConfirmedStopped: true, settlement, now });
  await assert.rejects(settle(), fails('object_unsettled'));
  await assert.rejects(settle(bound), fails('object_unsettled'));
  await assert.rejects(settle({ ...bound, executorStoppedAt: clock + 1 }), fails('object_unsettled'));
  await assert.rejects(settle({ ...bound, boundMs: 0 }), fails('object_unsettled'));
  clock += 59_999;
  await assert.rejects(settle(bound), fails('object_unsettled'));
  await blocked(run);
  // Within the bound the remote delete commits.
  await remote.commit();
  assert.equal(await run.sites.bucket.get(ATTACHMENT), null);
  clock += 1;
  assert.deepEqual(await settle(bound), { settled: true, outcome: 'applied' });
  const second = await run.apply();
  assert.equal(second.objectsDeleted, 0);
  assert.deepEqual(await run.verify(second.token), { ok: true });
});

test('a failure that observed the after image is as open as one that did not; a refusal before dispatch is closed by its own run', async () => {
  const run = await cutOver();
  // The write lands and the response is lost.
  const lost = patched(run.sites.bucket, 'put', original => async (...args) => { await original(...args); throw new Error('synthetic disconnect after the write'); });
  await assert.rejects(run.apply({ db: run.sites.db, bucket: lost }), fails('object_unsettled'));
  const [open] = await openObjectOperations(run.sites.db);
  assert.equal(open.ambiguous?.observed, 'after');
  clock += LEASE;
  await assert.rejects(run.apply(), fails('object_unsettled'));
  await assert.rejects(run.verify('any-token'), fails('object_unsettled'));
  await assert.rejects(thaw(run.sites.db, { token: run.sitesFreeze.token }), fails('held'));

  // Demonstrably before dispatch: nothing was sent, so there is nothing to wait for.
  const other = await cutOver();
  let calls = 0;
  const refusing = patched(other.sites.bucket, 'put', () => async () => { calls += 1; throw new NotDispatchedError('synthetic refusal before any request was built'); });
  await assert.rejects(other.apply({ db: other.sites.db, bucket: refusing }), /synthetic refusal before any request was built/);
  assert.equal(calls, 1);
  assert.deepEqual(await openObjectOperations(other.sites.db), []);
  clock += LEASE;
  const next = await other.apply();
  assert.deepEqual(await other.verify(next.token), { ok: true });
});

test('a call that returns normally to an unknown object stays open', async () => {
  const run = await cutOver();
  const torn = patched(run.sites.bucket, 'put', original => async (...args) => original(args[0], 'torn', {}));
  await assert.rejects(run.apply({ db: run.sites.db, bucket: torn }), fails('object_unsettled'));
  assert.equal((await openObjectOperations(run.sites.db)).length, 1);
  clock += LEASE;
  await assert.rejects(run.apply(), fails('object_unsettled'));
});
