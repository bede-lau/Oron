/**
 * The owner-run rehearsal: pinned origin, no redirect followed, secrets from private files only, and an
 * archive sealed under an owner-held key. Fixture hosts and invented data only; no network is reached.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, copyFile, mkdtemp, readFile, readdir, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { operatorRequest } from '../lib/host/cutover/operator';
import { sha256Hex } from '../lib/host/cutover/operator-crypto';
import { runOwnerRehearsal, type RehearsalIo } from '../lib/host/cutover/owner-rehearsal';
import { createOwnerSend, pinnedOrigin } from '../lib/host/cutover/owner-transport';
import { manifestDigest, restoreSnapshot, verifyRestore } from '../lib/host/persistence/rehearsal';
import type { Delta, HostLocalBackup } from '../lib/host/persistence/reverse';
import { ArchiveError, openSealedArchive } from '../lib/host/persistence/sealed-archive';
import { SYNTHETIC_OWNER, SYNTHETIC_STUDENT, seedSyntheticDataset } from '../lib/host/persistence/synthetic-dataset';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';
import { readPrivateFile, writePrivateFile } from '../scripts/owner-rehearsal-cli';

const slots = globalThis as unknown as { __oronPersistenceEnv: Record<string, unknown> };
slots.__oronPersistenceEnv = {};
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronPersistenceEnv;export const waitUntil=()=>{};', shortCircuit: true };
  return nextResolve(specifier, context);
} });
globalThis.fetch = (async () => { throw new Error('No outbound request is allowed in this test.'); }) as typeof fetch;

type Stores = { db: D1Database; bucket: R2Bucket };
const SITES = 'https://sites-fixture.example.test', VERCEL = 'https://vercel-fixture.example.test';
const SESSION = 'oron_session=synthetic-owner-session-0123456789abcdef', GRANT = 'synthetic-operator-grant-secret-0123456789abcdefghij';
const START = 1_800_000_000_000;
const stores = (): Stores => ({ db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() });
const CONVERSATION = 'synthetic-conversation', NAMED = `chat-attachments/${encodeURIComponent(SYNTHETIC_OWNER)}/${CONVERSATION}/synthetic-named`, LATER = `chat-attachments/${encodeURIComponent(SYNTHETIC_OWNER)}/${CONVERSATION}/synthetic-later`;
const MAPPING = JSON.stringify({ v: 1, subject: 'synthetic-subject-digest' });
/** Words that would show if anything were stored or printed in the clear. */
const PLAINTEXT = /synthetic|vercel-preview|records|captures|chat-attachments|identity-link|manifest|"epoch"|telegram/i;

/** A fixture world: two hosts behind one fake network, a private directory, and the CLI's io. */
async function world(t: { after(fn: () => unknown): void }) {
  const directory = await mkdtemp(join(tmpdir(), 'oron-owner-rehearsal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let clock = START;
  const grant = `v1.${START / 1000 - 60}.${START / 1000 + 900}.${await sha256Hex(GRANT)}`;
  const hosts = new Map<string, Stores>([[SITES, stores()], [VERCEL, stores()]]);
  await seedSyntheticDataset(hosts.get(SITES)!);
  const sites = hosts.get(SITES)!;
  await sites.bucket.put(NAMED, 'synthetic,csv\n1,2\n', { httpMetadata: { contentType: 'text/csv', contentDisposition: 'attachment; filename="synthetic report.csv"' } });
  await sites.db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('identity-link:issued:synthetic-legacy','{\"v\":1}',3)").run();
  const calls: Array<{ url: string; redirect: unknown; cookie: string | null; authorization: string | null }> = [];
  let fail: null | ((count: number) => Response | Error | null) = null;
  const fetcher = (async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    calls.push({ url, redirect: init.redirect, cookie: headers.get('cookie'), authorization: headers.get('authorization') });
    const injected = fail?.(calls.length);
    if (injected instanceof Error) throw injected;
    if (injected) return injected;
    const target = hosts.get(new URL(url).origin);
    if (!target || new URL(url).pathname !== '/api/operator-cutover') return new Response('not found', { status: 404 });
    // The platform's session check, in miniature: only the owner's cookie on this origin is the owner.
    if (headers.get('cookie') !== SESSION || headers.get('origin') !== new URL(url).origin) return Response.json({ error: 'Sign in.' }, { status: 401 });
    return operatorRequest(new Request(url, { method: 'POST', headers: { authorization: headers.get('authorization') ?? '', 'content-type': 'application/json' }, body: init.body as string }), { stores: target, grant, now: () => clock });
  }) as unknown as typeof fetch;
  const lines: string[] = [], rehearsed: Stores[] = [];
  const file = async (name: string, value: string) => { const path = join(directory, name); await writeFile(path, value + '\n', { mode: 0o600 }); return path; };
  const io = (env: Record<string, string | undefined> = { ORON_OWNER_REHEARSAL: 'synthetic' }): RehearsalIo => ({
    env, readPrivateFile, writePrivateFile, fetch: fetcher, now: () => clock, sleep: async () => { clock += 1000; }, randomBytes: size => new Uint8Array(randomBytes(size)),
    fixtureStores: () => { const made = stores(); rehearsed.push(made); return made; }, out: line => { lines.push(line); },
  });
  const sessionFile = await file('session', SESSION), grantFile = await file('grant', GRANT), keyFile = join(directory, 'archive.key');
  const run = async (argv: string[], env?: Record<string, string | undefined>) => { lines.length = 0; const code = await runOwnerRehearsal(argv, io(env)); return { code, out: lines.join('\n'), json: JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown> }; };
  const credentials = ['--session-file', sessionFile, '--grant-file', grantFile, '--key-file', keyFile];
  const forward = (origin: string, archive: string) => run(['forward', '--origin', origin, '--archive', join(directory, archive), ...credentials]);
  return { directory, hosts, sites, calls, run, forward, credentials, keyFile, sessionFile, grantFile, rehearsed, file, setFail: (value: typeof fail) => { fail = value; }, key: async () => new Uint8Array(Buffer.from((await readFile(keyFile, 'utf8')).trim(), 'base64')) };
}
const sealedFiles = async (directory: string) => (await readdir(directory)).filter(name => name.endsWith('.sealed')).sort();
const noSecrets = (out: string, key: string) => { for (const secret of [SESSION, GRANT, key, 'synthetic-owner-session', 'synthetic-operator-grant']) assert.ok(!out.includes(secret), 'no secret in the transcript'); };

test('closed by default; secrets are refused as arguments; the origin is exact https', async t => {
  const w = await world(t);
  for (const env of [{}, { ORON_OWNER_REHEARSAL: 'true' }, { ORON_OWNER_REHEARSAL: 'production' }]) {
    const closed = await w.run(['forward', '--origin', SITES, '--archive', join(w.directory, 'a'), ...w.credentials], env);
    assert.equal(closed.code, 1);
    assert.match(String(closed.json.refused), /Closed/);
  }
  for (const argument of ['--session=' + SESSION, '--grant', '--secret=x', '--key=abc', '--cookie', '--token=1', '--authorization=Bearer']) {
    const refused = await w.run(['status', '--origin', SITES, argument]);
    assert.equal(refused.code, 1);
    assert.match(String(refused.json.refused), /never passed as arguments/);
    assert.ok(!refused.out.includes(SESSION));
  }
  assert.equal((await w.run(['keygen', '--key-file', w.keyFile])).code, 0);
  for (const origin of ['http://sites-fixture.example.test', SITES + '/', SITES + '/api', 'https://owner:pass@sites-fixture.example.test', SITES + '?next=1', 'sites-fixture.example.test', 'HTTPS://SITES-FIXTURE.EXAMPLE.TEST']) {
    assert.throws(() => pinnedOrigin(origin));
    assert.equal((await w.forward(origin, 'a')).code, 1);
  }
  assert.equal(w.calls.length, 0, 'nothing was sent in any refused case');
  // An unknown option or an unknown command says nothing about its value.
  const unknown = await w.run(['forward', '--origin', SITES, '--unknown-option', SESSION]);
  assert.equal(unknown.code, 1);
  assert.ok(!unknown.out.includes(SESSION));
});

test('secret files must be private regular files; the key is generated locally, written once and never printed', async t => {
  const w = await world(t);
  const made = await w.run(['keygen', '--key-file', w.keyFile]);
  assert.deepEqual(made.json, { command: 'keygen', written: true });
  const key = (await readFile(w.keyFile, 'utf8')).trim();
  assert.equal(Buffer.from(key, 'base64').byteLength, 32);
  assert.equal((await stat(w.keyFile)).mode & 0o777, 0o600);
  assert.ok(!made.out.includes(key));
  assert.equal((await w.run(['keygen', '--key-file', w.keyFile])).code, 1, 'an existing key is never replaced');
  assert.equal((await readFile(w.keyFile, 'utf8')).trim(), key);

  await chmod(w.sessionFile, 0o644);
  assert.equal((await w.forward(SITES, 'a')).code, 1, 'a session file others can read is refused');
  await chmod(w.sessionFile, 0o600);
  const linked = join(w.directory, 'grant-link');
  await symlink(w.grantFile, linked);
  assert.equal((await w.run(['status', '--origin', SITES, '--session-file', w.sessionFile, '--grant-file', linked])).code, 1, 'a link is refused');
  assert.equal(w.calls.length, 0);
  const short = await w.file('short-key', 'c2hvcnQ=');
  assert.equal((await w.run(['forward', '--origin', SITES, '--archive', join(w.directory, 'a'), '--session-file', w.sessionFile, '--grant-file', w.grantFile, '--key-file', short])).code, 1);
  assert.equal(w.calls.length, 0);
});

test('a redirect is refused and never followed; credentials go to the pinned origin only', async t => {
  const w = await world(t);
  await w.run(['keygen', '--key-file', w.keyFile]);
  for (const status of [301, 302, 303, 307, 308]) {
    w.calls.length = 0;
    w.setFail(() => new Response(null, { status, headers: { location: 'https://elsewhere.example.test/api/operator-cutover' } }));
    const result = await w.run(['status', '--origin', SITES, '--session-file', w.sessionFile, '--grant-file', w.grantFile]);
    assert.equal(result.code, 1);
    assert.deepEqual(result.json, { refused: 'The operator surface refused the request.', status: 502 });
    assert.deepEqual(w.calls.map(call => [call.url, call.redirect]), [[SITES + '/api/operator-cutover', 'manual']], 'one request, to the pinned origin, with redirects off');
    assert.ok(!result.out.includes('elsewhere'));
  }
  // A transport that followed a redirect anyway is caught by where the answer came from.
  const followed = new Response('{}', { status: 200 });
  Object.defineProperty(followed, 'url', { value: 'https://elsewhere.example.test/api/operator-cutover' });
  await assert.rejects(createOwnerSend({ origin: SITES, session: SESSION, fetch: (async () => followed) as unknown as typeof fetch })({ authorization: 'Oron-Operator x', body: '{}' }), /pinned origin/);
  assert.throws(() => createOwnerSend({ origin: SITES, session: 'a\r\nx-injected: 1', fetch: globalThis.fetch }));
  // Without the owner's session the host answers 401 and the CLI reports only the status.
  w.setFail(null);
  w.calls.length = 0;
  const other = await w.file('other-session', 'oron_session=synthetic-someone-else-0123456789');
  const refused = await w.run(['status', '--origin', SITES, '--session-file', other, '--grant-file', w.grantFile]);
  assert.deepEqual(refused.json, { refused: 'The operator surface refused the request.', status: 401 });
  const ok = await w.run(['status', '--origin', SITES, '--session-file', w.sessionFile, '--grant-file', w.grantFile]);
  assert.equal(ok.code, 0);
  assert.ok(w.calls.every(call => call.url === SITES + '/api/operator-cutover' && call.redirect === 'manual'));
});

test('forward: a complete sealed archive, nothing readable on disk, restart and reopen, tamper refused', async t => {
  const w = await world(t);
  await w.run(['keygen', '--key-file', w.keyFile]);
  const key = await w.key(), keyText = (await readFile(w.keyFile, 'utf8')).trim(), archive = join(w.directory, 'baseline');

  // The first run loses its connection part way. Nothing is completed, nothing is in the clear.
  let seen = 0;
  w.setFail(() => (++seen === 14 ? new Error('synthetic connection loss') : null));
  const broken = await w.forward(SITES, 'baseline');
  assert.equal(broken.code, 1);
  noSecrets(broken.out, keyText);
  assert.doesNotMatch(broken.out, /connection loss|synthetic-/);
  await assert.rejects(openSealedArchive(archive, { key, mode: 'read' }), (error: unknown) => error instanceof ArchiveError && error.code === 'incomplete');
  const partway = (await sealedFiles(archive)).length;
  assert.ok(partway >= 3, `records were already written when the run stopped: ${partway}`);
  // A write cut off mid-file leaves a partial; it is removed and never read.
  await writeFile(join(archive, '.0123456789abcdef.partial'), randomBytes(64), { mode: 0o600 });
  w.setFail(null);
  const done = await w.forward(SITES, 'baseline');
  assert.equal(done.code, 0, done.out);
  assert.equal(done.json.complete, true);
  assert.equal(done.json.resumed, false);
  assert.equal(done.json.hostLocalRows, 1);
  assert.ok((await sealedFiles(archive)).length > partway, 'the restart kept what was written and added the rest');
  noSecrets(done.out, keyText);
  assert.ok(!done.out.includes(SYNTHETIC_OWNER) && !/captures\/|identity-link/.test(done.out), 'digests and counts only');
  assert.ok(w.calls.length > 5 && w.calls.every(call => call.url === SITES + '/api/operator-cutover' && call.redirect === 'manual' && call.cookie === SESSION));

  // On disk: the header and sealed records only, private, with no readable name or content.
  const names = await readdir(archive);
  assert.deepEqual(names.filter(name => !name.endsWith('.sealed')), ['archive.json']);
  for (const name of names) {
    assert.equal((await stat(join(archive, name))).mode & 0o777, 0o600);
    if (name === 'archive.json') continue;
    assert.match(name, /^[0-9a-f]{64}\.sealed$/);
    assert.doesNotMatch((await readFile(join(archive, name))).toString('latin1'), PLAINTEXT);
  }
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(archive, 'archive.json'), 'utf8')) as object).sort(), ['check', 'format', 'id', 'salt', 'version']);
  assert.deepEqual((await readdir(w.directory)).sort(), ['archive.key', 'baseline', 'grant', 'session'], 'no temporary file beside the archive');

  // Reopen: the completed archive reads back, equals the source, and a second run does no work.
  const reopened = await openSealedArchive(archive, { key, mode: 'read' }), manifest = await reopened.readManifest();
  assert.equal(await manifestDigest(manifest), done.json.manifest);
  const target = stores(), restored = await restoreSnapshot({ ...target, archive: reopened, manifest, expectedDigest: String(done.json.manifest), now: () => START });
  assert.equal((await verifyRestore({ ...target, manifest, expectedDigest: String(done.json.manifest), token: restored.token, now: () => START })).ok, true);
  assert.equal(await (await target.bucket.get(NAMED))!.text(), 'synthetic,csv\n1,2\n');
  const backup = await reopened.readRecord<HostLocalBackup>('host-local-backup');
  assert.deepEqual(backup!.rows.map(row => row[0][1]), ['identity-link:issued:synthetic-legacy']);
  w.calls.length = 0;
  const again = await w.forward(SITES, 'baseline');
  assert.deepEqual([again.code, again.json.resumed, again.json.manifest, w.calls.length], [0, true, done.json.manifest, 0]);
  await assert.rejects(reopened.writeRecord('late', {}), (error: unknown) => error instanceof ArchiveError && error.code === 'sealed');
  const writable = await openSealedArchive(archive, { key, mode: 'resume' });
  await assert.rejects(writable.writeRecord('late', {}), (error: unknown) => error instanceof ArchiveError && error.code === 'sealed');

  // Refusals. Each starts from a fresh copy of the completed archive.
  const refusedAs = (code: string) => (error: unknown) => { assert.ok(error instanceof ArchiveError, String(error)); assert.equal(error.code, code); return true; };
  const copy = async (name: string) => { const to = join(w.directory, name); await openSealedArchive(to, { key, mode: 'create' }).then(() => rm(to, { recursive: true })); const { cp } = await import('node:fs/promises'); await cp(archive, to, { recursive: true }); return to; };
  const readAll = async (directory: string, with_ = key) => { const opened = await openSealedArchive(directory, { key: with_, mode: 'read' }), m = await opened.readManifest(); for (const table of m.tables) for (let index = 0; index < table.chunks.length; index += 1) await opened.readChunk(table.name, index); for (const item of m.objects.items) await opened.readObject(item.key); };
  await readAll(archive);
  await assert.rejects(readAll(archive, new Uint8Array(randomBytes(32))), refusedAs('wrong_key'));
  const flipped = await copy('flipped'), files = await sealedFiles(flipped);
  let caught = 0;
  for (const name of files) {
    const path = join(flipped, name), bytes = await readFile(path), original = Buffer.from(bytes);
    bytes[bytes.byteLength >> 1] ^= 1;
    await writeFile(path, bytes);
    await assert.rejects(readAll(flipped), refusedAs('tampered'));
    await writeFile(path, original);
    caught += 1;
  }
  assert.equal(caught, files.length, 'a changed byte in any record is refused');
  await readAll(flipped);
  const removed = await copy('removed');
  await unlink(join(removed, (await sealedFiles(removed))[0]));
  await assert.rejects(readAll(removed), refusedAs('tampered'));
  const added = await copy('added');
  await copyFile(join(added, (await sealedFiles(added))[0]), join(added, 'f'.repeat(64) + '.sealed'));
  await assert.rejects(readAll(added), refusedAs('tampered'));
  const swapped = await copy('swapped'), [first, second] = await sealedFiles(swapped);
  await rename(join(swapped, first), join(swapped, 'hold'));
  await rename(join(swapped, second), join(swapped, first));
  await rename(join(swapped, 'hold'), join(swapped, second));
  await assert.rejects(readAll(swapped), refusedAs('tampered'));
  const header = await copy('header'), headerPath = join(header, 'archive.json'), parsed = JSON.parse(await readFile(headerPath, 'utf8')) as { id: string };
  await writeFile(headerPath, JSON.stringify({ ...parsed, id: 'a'.repeat(32) }));
  await assert.rejects(readAll(header), refusedAs('wrong_key'));
  // The CLI reports a tampered archive by code, with no content.
  const plan = await w.run(['reverse-plan', '--baseline', removed, '--current', archive, '--plan', join(w.directory, 'plan-x'), '--key-file', w.keyFile, '--source-epoch', '1', '--source-digest', 'a'.repeat(64), '--target-epoch', '1']);
  assert.deepEqual([plan.code, plan.json.code], [1, 'tampered']);
});

test('forward and reverse: both sides exported, a sealed plan with the sign-in backup kept apart, a verified offline reverse, and the same downloads', async t => {
  const w = await world(t);
  await w.run(['keygen', '--key-file', w.keyFile]);
  const key = await w.key(), keyText = (await readFile(w.keyFile, 'utf8')).trim();
  const baseline = await w.forward(SITES, 'baseline');
  assert.equal(baseline.code, 0, baseline.out);

  // The cutover: the baseline is restored on the other host from the sealed archive, which then accepts writes.
  const vercel = w.hosts.get(VERCEL)!, opened = await openSealedArchive(join(w.directory, 'baseline'), { key, mode: 'read' }), manifest = await opened.readManifest();
  const restored = await restoreSnapshot({ ...vercel, archive: opened, manifest, expectedDigest: String(baseline.json.manifest), now: () => START });
  assert.equal((await verifyRestore({ ...vercel, manifest, expectedDigest: String(baseline.json.manifest), token: restored.token, now: () => START, accept: ['contentDisposition'] })).ok, true);
  const attachment = (id: string, name: string, size: number) => vercel.db.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,5,5)').bind(`synthetic-attachment-${id}`, SYNTHETIC_OWNER, 'attachment', JSON.stringify({ name, objectKey: `chat-attachments/${encodeURIComponent(SYNTHETIC_OWNER)}/${CONVERSATION}/${id}`, size }));
  await vercel.db.batch([
    attachment('synthetic-named', 'synthetic report.csv', 18), attachment('synthetic-later', 'synthetic later.csv', 12),
    vercel.db.prepare("UPDATE records SET data=?,updated_at=9 WHERE id='synthetic-note-01'").bind(JSON.stringify({ text: 'Edited after the cutover' })),
    vercel.db.prepare("DELETE FROM records WHERE id='synthetic-note-02'"),
    vercel.db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('identity-link:map:synthetic-digest',?,8)").bind(MAPPING),
    vercel.db.prepare("DELETE FROM keys WHERE key='identity-link:issued:synthetic-legacy'"),
  ]);
  // This store keeps no contentDisposition, as Blob does not.
  await vercel.bucket.put(NAMED, 'synthetic,csv\n1,2\n', { httpMetadata: { contentType: 'text/csv' } });
  await vercel.bucket.put(LATER, 'later,csv\n3\n', { httpMetadata: { contentType: 'text/csv' } });
  const current = await w.forward(VERCEL, 'current');
  assert.equal(current.code, 0, current.out);

  const sides = ['--baseline', join(w.directory, 'baseline'), '--current', join(w.directory, 'current'), '--plan', join(w.directory, 'plan'), '--key-file', w.keyFile];
  w.calls.length = 0;
  const plan = await w.run(['reverse-plan', ...sides, '--source-epoch', String(current.json.freeze), '--source-digest', String(current.json.seal), '--target-epoch', String(baseline.json.freeze), '--not-kept', 'contentDisposition']);
  assert.equal(plan.code, 0, plan.out);
  assert.deepEqual([plan.json.hostLocalRows, plan.json.dispositionKept, plan.json.dispositionAbsent], [1, 1, 1], 'one mapping row kept apart; one disposition kept on Sites, one object created without');
  noSecrets(plan.out, keyText);
  assert.doesNotMatch(plan.out, /identity-link|synthetic-subject|chat-attachments|vercel-preview/);
  const planFiles = await readdir(join(w.directory, 'plan'));
  assert.equal(planFiles.length, 4, 'header, delta, backup, completion');
  for (const name of planFiles) if (name !== 'archive.json') assert.doesNotMatch((await readFile(join(w.directory, 'plan', name))).toString('latin1'), PLAINTEXT);
  const sealedPlan = await openSealedArchive(join(w.directory, 'plan'), { key, mode: 'read' });
  const delta = await sealedPlan.readRecord<Delta>('delta'), backup = await sealedPlan.readRecord<HostLocalBackup>('host-local-backup');
  assert.doesNotMatch(JSON.stringify(delta), /identity-link:(map|issued)|synthetic-subject/, 'the mapping is not in the delta');
  assert.deepEqual(backup!.rows.map(row => [row[0][1], row[1][1]]), [['identity-link:map:synthetic-digest', MAPPING]], 'the last known mapping is kept as its own record');
  assert.equal(backup!.of, plan.json.to);

  const rehearse = await w.run(['reverse-rehearse', ...sides]);
  assert.equal(rehearse.code, 0, rehearse.out);
  assert.equal(rehearse.json.verified, true);
  assert.equal(rehearse.json.plan, plan.json.delta);
  assert.equal(w.calls.length, 0, 'the plan and the reverse rehearsal are offline');
  // A plan for other exports, or an altered one, is refused.
  const elsewhere = await w.run(['reverse-rehearse', '--baseline', join(w.directory, 'current'), '--current', join(w.directory, 'current'), '--plan', join(w.directory, 'plan'), '--key-file', w.keyFile]);
  assert.equal(elsewhere.code, 1);

  // The store after the reverse: Sites kept its own sign-in row and its contentDisposition, and took no mapping.
  const [after] = w.rehearsed;
  assert.equal(await after.db.prepare("SELECT value FROM keys WHERE key='identity-link:issued:synthetic-legacy'").first('value'), '{"v":1}');
  assert.equal(Number(await after.db.prepare("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'identity-link:map:%'").first('total')), 0);
  assert.equal((await after.bucket.get(NAMED))!.httpMetadata?.contentDisposition, 'attachment; filename="synthetic report.csv"');
  assert.equal((await after.bucket.get(LATER))!.httpMetadata?.contentDisposition ?? null, null, 'recorded as absent, and absent');

  // What a person downloads is the same on the store that took over and on the store after the reverse.
  const { fetchChatAttachment } = await import('../lib/oron/attachments');
  const download = async (side: Stores, id: string, name: string, size: number) => {
    Object.assign(slots.__oronPersistenceEnv, { DB: side.db, BUCKET: side.bucket });
    const response = await fetchChatAttachment(SYNTHETIC_OWNER, CONVERSATION, { id, name, mimeType: 'text/csv', size, url: '' });
    return [response.headers.get('content-disposition'), response.headers.get('content-type'), await response.text()];
  };
  for (const [id, name, size] of [['synthetic-named', 'synthetic report.csv', 18], ['synthetic-later', 'synthetic later.csv', 12]] as const) {
    const before = await download(vercel, id, name, size), reversed = await download(after, id, name, size);
    assert.deepEqual(reversed, before);
    assert.match(String(reversed[0]), new RegExp(`^attachment; filename="${name}"`));
  }
  assert.ok(!SYNTHETIC_STUDENT.includes('@'));
});
