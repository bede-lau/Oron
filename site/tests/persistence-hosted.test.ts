/**
 * The hosted synthetic path, offline: explicit configuration, the restore gate in front of the D1 and R2
 * bindings, the durable directory archive, the operator workflow and the private CLI. The target is the libSQL
 * adapter on the real engine in memory and the Blob adapter on a fake port. No hosted store is contacted.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createClient } from '@libsql/client';
import { createLibsqlD1, type SqlPort } from '../lib/host/persistence/libsql-d1';
import { createBlobR2 } from '../lib/host/persistence/blob-r2';
import { openFileArchive } from '../lib/host/persistence/file-archive';
import { HOSTED_ENV, gatedHostedStores, readHostedConfig } from '../lib/host/persistence/hosted';
import { MigrationError, RESTORE_STATE_KEY, createMemoryArchive, exportSnapshot, manifestDigest } from '../lib/host/persistence/rehearsal';
import { SYNTHETIC_OWNER, seedSyntheticDataset } from '../lib/host/persistence/synthetic-dataset';
import { hostedStatus, restoreHostedSynthetic } from '../lib/host/persistence/workflow';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';
import { createFakeBlobPort } from './vercel-blob-port-fake';

const run = promisify(execFile);
const SCHEMA = FIXTURE_SCHEMA.replaceAll('--> statement-breakpoint', '');
const BLOB_TOKEN = 'vercel_blob_rw_synthetic_0123456789';
const configured = { [HOSTED_ENV.databaseUrl]: 'libsql://synthetic-store.example.test', [HOSTED_ENV.databaseToken]: 'synthetic-database-token', [HOSTED_ENV.blobToken]: BLOB_TOKEN, [HOSTED_ENV.manifestDigest]: 'a'.repeat(64) };
const fails = (code: string) => (error: unknown) => { assert.ok(error instanceof MigrationError, String(error)); assert.equal(error.code, code, error.message); return true; };

function emptyTarget() {
  const fake = createFakeBlobPort();
  return { db: createLibsqlD1(createClient({ url: ':memory:' }) as unknown as SqlPort), bucket: createBlobR2(fake.port), fake };
}
async function syntheticExport(mutate?: (source: { db: D1Database; bucket: R2Bucket }) => Promise<void>) {
  const source = { db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() }, archive = createMemoryArchive();
  await seedSyntheticDataset(source);
  await mutate?.(source);
  const manifest = await exportSnapshot({ ...source, archive, now: () => 1 });
  return { archive, manifest, digest: await manifestDigest(manifest) };
}
async function cli(args: string[], env: Record<string, string> = {}) {
  try {
    const done = await run(process.execPath, ['--experimental-loader', './tests/node-loader.mjs', 'scripts/persistence-cli.ts', ...args], { cwd: new URL('..', import.meta.url), env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_NO_WARNINGS: '1', ...env } as unknown as NodeJS.ProcessEnv });
    return { code: 0, stdout: done.stdout, stderr: done.stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

test('hosted configuration is explicit: every missing or unsafe setting closes the store', () => {
  assert.equal(readHostedConfig(configured).ok, true);
  assert.equal(readHostedConfig({ ...configured, [HOSTED_ENV.databaseUrl]: 'https://synthetic-store.example.test' }).ok, true);
  assert.equal(readHostedConfig({}).ok, false);
  for (const url of ['', 'file:local.db', ':memory:', 'http://synthetic-store.example.test', 'ws://synthetic-store.example.test', 'libsql://user:secret@synthetic-store.example.test', 'libsql://synthetic-store.example.test?authToken=x', 'not a url']) {
    assert.equal(readHostedConfig({ ...configured, [HOSTED_ENV.databaseUrl]: url }).ok, false, url);
  }
  for (const [name, value] of [[HOSTED_ENV.databaseToken, ''], [HOSTED_ENV.blobToken, ''], [HOSTED_ENV.blobToken, 'vercel_blob_client_abc'], [HOSTED_ENV.manifestDigest, ''], [HOSTED_ENV.manifestDigest, 'A'.repeat(64)], [HOSTED_ENV.manifestDigest, 'a'.repeat(63)]]) {
    const result = readHostedConfig({ ...configured, [name]: value });
    assert.equal(result.ok, false, `${name}=${value}`);
    if (!result.ok) assert.ok(result.problems.every(problem => !problem.includes(BLOB_TOKEN) && !problem.includes('synthetic-database-token')), 'a problem names the setting, never a value');
  }
  assert.equal(readHostedConfig({ ...configured, [HOSTED_ENV.manifestDigest]: '' }, { requireDigest: false }).ok, true);
});

test('the gate keeps every D1 and R2 call closed until a verified restore of the configured digest exists', async () => {
  const { archive, manifest, digest } = await syntheticExport(), to = emptyTarget();
  const gated = gatedHostedStores(to, digest);
  const closed = async (stores: { DB: D1Database; BUCKET: R2Bucket }, code = 'not_verified') => {
    const statement = stores.DB.prepare('SELECT COUNT(*) AS total FROM records');
    for (const attempt of [
      () => statement.first('total'), () => statement.all(), () => statement.run(), () => statement.raw(),
      () => stores.DB.batch([stores.DB.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('gate','open',1)")]),
      () => stores.DB.exec("INSERT INTO keys (key,value,updated_at) VALUES ('gate','open',1)"),
      () => stores.DB.withSession('first-primary').prepare('SELECT 1').first(),
      () => stores.BUCKET.put('captures/x', 'x'), () => stores.BUCKET.get('captures/x'), () => stores.BUCKET.head('captures/x'), () => stores.BUCKET.list(), () => stores.BUCKET.delete('captures/x'),
    ]) await assert.rejects(attempt(), fails(code));
  };
  await to.db.exec(SCHEMA);
  await closed(gated);
  assert.equal(to.fake.calls.put + to.fake.calls.get + to.fake.calls.list + to.fake.calls.del, 0, 'no object call reached the store');
  assert.equal(await to.db.prepare("SELECT COUNT(*) AS total FROM keys WHERE key='gate'").first('total'), 0);

  // Restored but not verified is still closed.
  const { restoreSnapshot } = await import('../lib/host/persistence/rehearsal');
  let clock = 1000;
  await restoreSnapshot({ ...to, archive, manifest, expectedDigest: digest, now: () => clock, leaseMs: 10 });
  await closed(gated);
  clock += 1000;
  const result = await restoreHostedSynthetic({ ...to, archive, manifest, expectedDigest: digest, now: () => clock });
  assert.equal(result.report.ok, true);
  assert.deepEqual([result.summary.rowsWritten, result.summary.rowsSkipped, result.summary.objectsSkipped, result.schemaCreated], [0, 15, 2, false]);

  // The same gated bindings now open, without being rebuilt: a failed check is not remembered.
  assert.equal(await gated.DB.prepare('SELECT value FROM keys WHERE key=?').bind('owner').first('value'), SYNTHETIC_OWNER);
  const [inserted, counted] = await gated.DB.batch([gated.DB.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('after-gate', SYNTHETIC_OWNER, 'note', '{}', 1, 1), gated.DB.prepare('SELECT COUNT(*) AS total FROM records')]);
  assert.equal(inserted.meta.changes, 1);
  assert.deepEqual(counted.results, [{ total: 15 }]);
  await assert.rejects(gated.DB.batch([to.db.prepare('SELECT 1')]), /prepared by this database/);
  await gated.BUCKET.put(`captures/${SYNTHETIC_OWNER}/after-gate`, 'ok');
  assert.equal(await (await gated.BUCKET.get(`captures/${SYNTHETIC_OWNER}/after-gate`))!.text(), 'ok');
  assert.deepEqual(await hostedStatus(to, digest), { bindable: true });

  // Another digest, or a verified store that holds a non-synthetic identity, stays closed.
  await closed(gatedHostedStores(to, 'b'.repeat(64)));
  assert.equal((await hostedStatus(to, 'b'.repeat(64))).bindable, false);
  await to.db.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('real', 'user-real-account', 'note', '{}', 1, 1).run();
  await closed(gatedHostedStores(to, digest));
  await to.db.prepare("DELETE FROM records WHERE id='real'").run();
  await to.db.prepare("UPDATE keys SET value='user-real-account' WHERE key='owner'").run();
  await closed(gatedHostedStores(to, digest));
  assert.equal((await hostedStatus(to, digest)).bindable, false);
  // A database with no schema at all is closed with the driver's error, never opened.
  await assert.rejects(gatedHostedStores(emptyTarget(), digest).DB.prepare('SELECT 1').first());
});

test('the workflow refuses a non-synthetic export before it touches the target, and creates the schema only on an empty database', async () => {
  const real = await syntheticExport(async ({ db }) => { await db.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('real', 'user-real-account', 'note', '{}', 1, 1).run(); });
  const realOwner = await syntheticExport(async ({ db }) => { await db.prepare("UPDATE keys SET value='user-real-account' WHERE key='owner'").run(); });
  for (const { archive, manifest, digest } of [real, realOwner]) {
    const to = emptyTarget();
    await assert.rejects(restoreHostedSynthetic({ ...to, archive, manifest, expectedDigest: digest, now: () => 1, schema: SCHEMA }), fails('not_verified'));
    assert.equal(await to.db.prepare('SELECT COUNT(*) AS total FROM sqlite_master').first('total'), 0, 'not even the schema was created');
    assert.equal(to.fake.calls.put + to.fake.calls.list, 0);
  }
  const good = await syntheticExport(), to = emptyTarget();
  await assert.rejects(restoreHostedSynthetic({ ...to, ...good, expectedDigest: 'c'.repeat(64), now: () => 1, schema: SCHEMA }), fails('digest_mismatch'));
  await assert.rejects(restoreHostedSynthetic({ ...to, ...good, expectedDigest: good.digest, now: () => 1 }), 'without --init-schema an empty database is not restored into');
  const first = await restoreHostedSynthetic({ ...to, ...good, expectedDigest: good.digest, now: () => 1, schema: SCHEMA });
  assert.deepEqual([first.schemaCreated, first.report.ok, first.summary.rowsWritten, first.summary.objectsWritten, first.report.notPreserved.length], [true, true, 15, 2, 2]);
  assert.equal('token' in first.summary, false, 'the lease token is not returned');
  await assert.rejects(restoreHostedSynthetic({ ...to, ...good, expectedDigest: good.digest, now: () => 10 ** 7, schema: SCHEMA }), fails('already_verified'));
  // A database that already has other tables is never given the schema.
  const foreign = emptyTarget();
  await foreign.db.exec('CREATE TABLE something_else (id text PRIMARY KEY)');
  await assert.rejects(restoreHostedSynthetic({ ...foreign, ...good, expectedDigest: good.digest, now: () => 1, schema: SCHEMA }), fails('unknown_table'));
  assert.equal(await foreign.db.prepare("SELECT COUNT(*) AS total FROM sqlite_master WHERE type='table'").first('total'), 1);
});

test('the private CLI writes a durable archive offline, and that archive restores and verifies; an altered file writes nothing', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'oron-synthetic-archive-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const exported = await cli(['synthetic-export', '--archive', directory]);
  assert.equal(exported.code, 0, exported.stderr);
  const summary = JSON.parse(exported.stdout) as { manifestDigest: string; rows: number; objects: number };
  assert.deepEqual([summary.rows, summary.objects], [15, 2]);
  assert.equal((await stat(join(directory, 'manifest.json'))).mode & 0o077, 0, 'archive files are private to the operator');
  assert.equal((await cli(['synthetic-export', '--archive', directory])).code, 1, 'an existing archive is never written over');

  const archive = await openFileArchive(directory, { create: false }), manifest = await archive.readManifest();
  assert.equal(await manifestDigest(manifest), summary.manifestDigest);
  const to = emptyTarget();
  const restored = await restoreHostedSynthetic({ ...to, archive, manifest, expectedDigest: summary.manifestDigest, now: Date.now, schema: SCHEMA });
  assert.deepEqual([restored.report.ok, restored.summary.rowsWritten, restored.summary.objectsWritten], [true, 15, 2]);
  assert.deepEqual(await hostedStatus(to, summary.manifestDigest), { bindable: true });
  assert.equal(JSON.parse(String(await to.db.prepare('SELECT value FROM keys WHERE key=?').bind(RESTORE_STATE_KEY).first('value'))).status, 'verified');

  // One object body altered on disk after the export.
  const body = (await readdir(join(directory, 'objects'))).find(name => name.endsWith('.bin'))!;
  await writeFile(join(directory, 'objects', body), 'altered');
  const fresh = emptyTarget();
  await assert.rejects(restoreHostedSynthetic({ ...fresh, archive, manifest, expectedDigest: summary.manifestDigest, now: Date.now, schema: SCHEMA }), fails('digest_mismatch'));
  assert.equal(await fresh.db.prepare('SELECT COUNT(*) AS total FROM keys').first('total'), 0);
  assert.equal(fresh.fake.blobs.size, 0);
  assert.ok((await readFile(join(directory, 'manifest.json'), 'utf8')).includes(manifest.epoch));
});

test('the private CLI refuses a hosted command without the synthetic scope, against production, or with incomplete settings, and prints no token', async () => {
  const digest = 'd'.repeat(64), settings = { [HOSTED_ENV.databaseUrl]: 'libsql://synthetic-store.example.test', [HOSTED_ENV.databaseToken]: 'synthetic-database-token-value', [HOSTED_ENV.blobToken]: BLOB_TOKEN };
  const cases: Array<[string[], Record<string, string>, RegExp]> = [
    [['status', '--digest', digest], settings, /ORON_PERSISTENCE_SCOPE=hosted-synthetic/],
    [['status', '--digest', digest], { ...settings, ORON_PERSISTENCE_SCOPE: 'hosted-synthetic', VERCEL_ENV: 'production' }, /does not run against production/],
    [['status', '--digest', digest], { ORON_PERSISTENCE_SCOPE: 'hosted-synthetic', [HOSTED_ENV.databaseToken]: 'synthetic-database-token-value' }, /not configured: ORON_PERSISTENCE_DATABASE_URL .*ORON_PERSISTENCE_BLOB_TOKEN/],
    [['status', '--digest', digest], { ...settings, ORON_PERSISTENCE_SCOPE: 'hosted-synthetic', [HOSTED_ENV.databaseUrl]: 'file:local.db' }, /must be a libsql:\/\/ or https:\/\/ URL/],
    [['status', '--digest', 'short'], { ...settings, ORON_PERSISTENCE_SCOPE: 'hosted-synthetic' }, /--digest/],
    [['restore', '--digest', digest], { ...settings, ORON_PERSISTENCE_SCOPE: 'hosted-synthetic' }, /--archive/],
    [['freeze', '--token-file', '/nonexistent/token'], settings, /ORON_PERSISTENCE_SCOPE=hosted-synthetic/],
    [['freeze', '--token-file', '/nonexistent/token'], { ...settings, ORON_PERSISTENCE_SCOPE: 'hosted-synthetic', VERCEL_ENV: 'production' }, /does not run against production/],
    [['freeze'], { ...settings, ORON_PERSISTENCE_SCOPE: 'hosted-synthetic' }, /--token-file/],
    [['freeze', '--token-file', '/nonexistent/token', '--drain-seconds', '0'], { ...settings, ORON_PERSISTENCE_SCOPE: 'hosted-synthetic' }, /--drain-seconds/],
    [['freeze-status'], settings, /ORON_PERSISTENCE_SCOPE=hosted-synthetic/],
    [['thaw'], { ...settings, ORON_PERSISTENCE_SCOPE: 'hosted-synthetic' }, /--token-file/],
    [['release-admission'], { ...settings, ORON_PERSISTENCE_SCOPE: 'hosted-synthetic' }, /--id/],
    [['copy-production'], settings, /Commands:/],
  ];
  for (const [args, env, message] of cases) {
    const result = await cli(args, env);
    assert.equal(result.code, 2, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, message);
    assert.ok(!(result.stdout + result.stderr).includes('synthetic-database-token-value') && !(result.stdout + result.stderr).includes(BLOB_TOKEN));
  }
  // A store that cannot be reached is an error, not a reason to use anything else, and the error names no store.
  const unreachable = await cli(['status', '--digest', digest], { ...settings, ORON_PERSISTENCE_SCOPE: 'hosted-synthetic', [HOSTED_ENV.databaseUrl]: 'https://127.0.0.1:1' });
  assert.equal(unreachable.code, 1);
  assert.ok(!unreachable.stderr.includes('127.0.0.1') && !unreachable.stderr.includes('synthetic-database-token-value'), unreachable.stderr);
});
