/**
 * Cutover write freeze: durable admission, drain and quiescence on one database shared by several fences, as
 * several host instances would share it. Fixture stores and invented data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ADMISSION_PREFIX, FREEZE_KEY, FreezeError, admit, awaitDrain, beginFreeze, confirmQuiescent, extendDrain, freezeStatus, isFreezeRefusal, listAdmissions, removeAdmission, sourceDigest, thaw } from '../lib/host/cutover/admission';
import { createFence, fencedD1, fencedR2, isReadStatement } from '../lib/host/cutover/fence';
import { createMemoryArchive, exportSnapshot } from '../lib/host/persistence/rehearsal';
import { SYNTHETIC_OWNER, seedSyntheticDataset } from '../lib/host/persistence/synthetic-dataset';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';

const fails = (code: string) => (error: unknown) => { assert.ok(error instanceof FreezeError, String(error)); assert.equal(error.code, code, error.message); return true; };
const ok = () => new Response('ok');
const paused = () => new Response('paused', { status: 503 });
async function source() {
  const stores = { db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() };
  await seedSyntheticDataset(stores);
  const instance = (name: string) => { const fence = createFence(stores.db, name); return { fence, db: fencedD1(stores.db, fence), bucket: fencedR2(stores.bucket, fence) }; };
  return { stores, instance };
}
const insert = (db: D1Database, id: string) => db.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,1,1)').bind(id, SYNTHETIC_OWNER, 'note', '{}').run();
const has = async (db: D1Database, id: string) => Boolean(await db.prepare('SELECT 1 AS found FROM records WHERE id=?').bind(id).first('found'));
const never = () => new Promise<void>(() => {});
function clock(start = 1000) { let now = start; return { now: () => now, sleep: async (ms: number) => { now += ms; } }; }
function gate() { let open!: () => void; const wait = new Promise<void>(resolve => { open = resolve; }); return { wait, open }; }

test('statements are classified conservatively: only a single plain SELECT is a read', () => {
  for (const sql of ['SELECT 1', '  select value FROM keys WHERE key=?']) assert.equal(isReadStatement(sql), true, sql);
  for (const sql of ['INSERT INTO keys VALUES (1,2,3)', 'UPDATE keys SET value=1 RETURNING key', 'DELETE FROM keys', 'WITH x AS (SELECT 1) SELECT * FROM x', 'SELECT 1; DELETE FROM keys', 'PRAGMA user_version=1', 'REPLACE INTO keys VALUES (1,2,3)']) assert.equal(isReadStatement(sql), false, sql);
});

test('with no freeze, writes are admitted and leave no admission behind; reads take none', async () => {
  const { stores, instance } = await source(), a = instance('a');
  assert.equal(await a.db.prepare("SELECT value FROM keys WHERE key='owner'").first('value'), SYNTHETIC_OWNER);
  await insert(a.db, 'w1');
  await a.db.batch([a.db.prepare('UPDATE records SET updated_at=2 WHERE id=?').bind('w1'), a.db.prepare('SELECT 1')]);
  await a.bucket.put(`captures/${SYNTHETIC_OWNER}/w1`, 'x');
  await a.bucket.delete(`captures/${SYNTHETIC_OWNER}/w1`);
  const response = await a.fence.scoped('http', async () => { await insert(a.db, 'w2'); assert.equal((await listAdmissions(stores.db)).length, 1, 'one admission for the whole request'); await insert(a.db, 'w3'); return ok(); }, paused);
  assert.equal(await response.text(), 'ok');
  assert.deepEqual(await listAdmissions(stores.db), []);
  assert.ok(await has(stores.db, 'w1') && await has(stores.db, 'w2') && await has(stores.db, 'w3'));
});

test('a freeze refuses every later write on every instance, in or out of a request, and leaves reads open', async () => {
  const { stores, instance } = await source(), a = instance('a'), b = instance('b'), time = clock();
  const freeze = await beginFreeze(stores.db, { now: time.now(), drainMs: 1000 });
  for (const item of [a, b]) {
    await assert.rejects(insert(item.db, 'late'), isFreezeRefusal);
    await assert.rejects(item.db.batch([item.db.prepare('SELECT 1'), item.db.prepare('DELETE FROM records')]), isFreezeRefusal);
    await assert.rejects(item.db.exec('DELETE FROM records'), isFreezeRefusal);
    await assert.rejects(item.db.prepare('UPDATE records SET updated_at=9 RETURNING id').all(), isFreezeRefusal);
    await assert.rejects(item.bucket.put('captures/late', 'x'), isFreezeRefusal);
    await assert.rejects(item.bucket.delete('captures/late'), isFreezeRefusal);
    assert.equal(await item.db.prepare("SELECT value FROM keys WHERE key='owner'").first('value'), SYNTHETIC_OWNER);
    assert.equal((await item.bucket.list()).objects.length, 2);
    // A handler that swallows the refusal still cannot report success.
    const swallowed = await item.fence.scoped('http', async () => { try { await insert(item.db, 'late'); } catch { /* swallowed */ } return ok(); }, paused);
    assert.equal(swallowed.status, 503);
    const thrown = await item.fence.scoped('http', async () => { await insert(item.db, 'late'); return ok(); }, paused);
    assert.equal(thrown.status, 503);
    assert.equal((await item.fence.scoped('http', async () => { await item.db.prepare('SELECT 1').first(); return ok(); }, paused)).status, 200);
  }
  assert.equal(await has(stores.db, 'late'), false);
  assert.deepEqual(await listAdmissions(stores.db), [], 'a refused writer holds nothing');
  const drained = await awaitDrain(stores, { token: freeze.token, ...time });
  assert.equal(drained.epoch, 1);
  await assert.rejects(beginFreeze(stores.db, { now: time.now(), drainMs: 1 }), fails('already_frozen'));
});

test('a writer admitted before the freeze finishes its writes; the drain counts it per instance and completes only when it releases', async () => {
  const { stores, instance } = await source(), a = instance('a'), b = instance('b'), time = clock();
  const hold = gate(), started = gate(), holdB = gate(), startedB = gate();
  const inflight = a.fence.scoped('http', async () => { await insert(a.db, 'a1'); started.open(); await hold.wait; await insert(a.db, 'a2'); await a.bucket.put('captures/a2', 'x'); return ok(); }, paused);
  const second = b.fence.scoped('scheduler', async () => { await insert(b.db, 'b1'); startedB.open(); await holdB.wait; return ok(); }, paused);
  const third = b.fence.scoped('telegram', async () => { await insert(b.db, 'b2'); await holdB.wait; return ok(); }, paused);
  await started.wait; await startedB.wait;
  const freeze = await beginFreeze(stores.db, { now: time.now(), drainMs: 10_000 });
  // The freeze and the admissions are rows in the same table: a count after the freeze sees every admitted writer.
  const status = await freezeStatus(stores.db);
  assert.deepEqual(status.byInstance, { a: 1, b: 2 });
  assert.deepEqual(status.admissions.map(item => item.kind).sort(), ['http', 'scheduler', 'telegram']);
  assert.equal(status.freeze?.token, '', 'the status carries no token');
  await assert.rejects(confirmQuiescent(stores, { epoch: freeze.epoch, now: time.now() }), fails('not_drained'));

  let polls = 0;
  const draining = awaitDrain(stores, { token: freeze.token, now: time.now, pollMs: 100, sleep: async ms => { await time.sleep(ms); polls += 1; if (polls === 2) holdB.open(); if (polls === 4) hold.open(); await new Promise(resolve => setImmediate(resolve)); } });
  const drained = await draining;
  assert.equal((await inflight).status, 200);
  assert.equal((await second).status, 200); assert.equal((await third).status, 200);
  assert.ok(polls >= 4, 'the drain waited for the last admitted writer');
  assert.ok(await has(stores.db, 'a2'), 'the admitted writer was not cut off');
  assert.ok(await stores.bucket.head('captures/a2'));
  assert.deepEqual(await listAdmissions(stores.db), []);
  // The digest was taken after the last writer released, so it includes that writer's rows and object.
  assert.equal(drained.digest, await sourceDigest(stores, time.now()));
  assert.deepEqual(await confirmQuiescent(stores, { epoch: freeze.epoch, now: time.now() }), drained);
});

test('handed-off work starts only after its admission is held, is tracked before the request lets go, and keeps the admission until it settles', async () => {
  const { stores, instance } = await source(), a = instance('a'), time = clock();
  const hold = gate(), order: string[] = [];
  let dispatched = 0;
  const provider = a.fence.outbound((async () => { dispatched += 1; order.push(`dispatch:${(await listAdmissions(stores.db)).length}`); return new Response('{}'); }) as typeof fetch);
  let background!: Promise<void>;
  const response = await a.fence.scoped('telegram', async () => {
    // No storage write has happened. The work begins with a provider call, and only then writes.
    background = a.fence.handOff(async () => { order.push('started'); await provider('https://provider.example.test/send', { method: 'POST' }); await hold.wait; await insert(a.db, 'bg'); });
    order.push('handed-off');
    return ok();
  }, paused);
  assert.equal(response.status, 200);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['handed-off', 'started', 'dispatch:1'], 'the provider call was dispatched under a durable admission, after the hand-off');
  assert.deepEqual((await listAdmissions(stores.db)).map(item => [item.kind, item.background]), [['telegram', true]], 'the response is done and the admission is still held');

  const freeze = await beginFreeze(stores.db, { now: time.now(), drainMs: 500 });
  // The drain reaches its deadline with the admitted work still running: failed, still frozen, nothing removed.
  await assert.rejects(awaitDrain(stores, { token: freeze.token, ...time, pollMs: 100 }), fails('drain_timeout'));
  assert.equal((await freezeStatus(stores.db)).freeze?.status, 'failed');
  assert.equal((await listAdmissions(stores.db)).length, 1);
  await assert.rejects(insert(a.db, 'late'), isFreezeRefusal);
  await assert.rejects(confirmQuiescent(stores, { epoch: freeze.epoch, now: time.now() }), fails('not_drained'));
  await assert.rejects(awaitDrain(stores, { token: freeze.token, ...time }), fails('drain_timeout'));

  // The work was admitted before the freeze, so it still finishes; then the same epoch drains, and its write is in the digest.
  hold.open(); await background; await new Promise(resolve => setImmediate(resolve));
  assert.ok(await has(stores.db, 'bg'));
  await extendDrain(stores.db, { token: freeze.token, now: time.now(), drainMs: 500 });
  const drained = await awaitDrain(stores, { token: freeze.token, ...time });
  assert.equal(drained.epoch, freeze.epoch);
  assert.equal(drained.digest, await sourceDigest(stores, time.now()));

  // During the freeze: handed-off work never starts, in or out of a request, and nothing is dispatched.
  const before = dispatched;
  let started = 0, lateWork!: Promise<unknown>;
  const start = async () => { started += 1; await provider('https://provider.example.test/send', { method: 'POST' }); await insert(a.db, 'late-bg'); };
  const late = await a.fence.scoped('http', async () => { lateWork = a.fence.handOff(start); lateWork.catch(() => undefined); return ok(); }, paused);
  await assert.rejects(lateWork, isFreezeRefusal);
  await assert.rejects(a.fence.handOff(start), isFreezeRefusal);
  assert.equal(late.status, 503, 'a request whose hand-off was refused does not report success');
  assert.deepEqual([started, dispatched - before, await has(stores.db, 'late-bg')], [0, 0, false]);
  assert.deepEqual(await listAdmissions(stores.db), []);
});

test('outbound requests: a mutating one is dispatched only under an admission taken first; none is dispatched during a freeze; reads pass', async () => {
  const { stores, instance } = await source(), a = instance('a'), b = instance('b'), time = clock();
  const seen: Array<[string, number]> = [], hold = gate(), reached = gate();
  const dispatch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    seen.push([method, (await listAdmissions(stores.db)).length]);
    if (String(input instanceof Request ? input.url : input).endsWith('/slow')) { reached.open(); await hold.wait; }
    return new Response('{}');
  }) as typeof fetch;
  const fetchA = a.fence.outbound(dispatch), fetchB = b.fence.outbound(dispatch);
  await fetchA('https://provider.example.test/read');
  await fetchA('https://provider.example.test/write', { method: 'POST' });
  await fetchA(new Request('https://provider.example.test/write', { method: 'DELETE' }));
  assert.deepEqual(seen, [['GET', 0], ['POST', 1], ['DELETE', 1]], 'each mutating dispatch saw its own admission already stored');
  assert.deepEqual(await listAdmissions(stores.db), []);

  // An operation admitted before the freeze is mid provider call when the freeze starts. The drain waits for it to settle.
  const operation = a.fence.scoped('http', async () => { await fetchA('https://provider.example.test/slow', { method: 'POST' }); await insert(a.db, 'receipt'); return ok(); }, paused);
  await reached.wait;
  const freeze = await beginFreeze(stores.db, { now: time.now(), drainMs: 10_000 });
  seen.length = 0;
  for (const outbound of [fetchA, fetchB]) {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) await assert.rejects(outbound('https://provider.example.test/write', { method }), isFreezeRefusal);
    await assert.rejects(outbound(new Request('https://provider.example.test/write', { method: 'POST', body: 'x' })), isFreezeRefusal);
    assert.equal((await outbound('https://provider.example.test/read')).status, 200);
    assert.equal((await outbound('https://provider.example.test/read', { method: 'head' })).status, 200);
    const refused = await a.fence.scoped('http', async () => { try { await outbound('https://provider.example.test/write', { method: 'POST' }); } catch { /* swallowed */ } return ok(); }, paused);
    assert.equal(refused.status, 503);
  }
  assert.deepEqual(seen.map(([method]) => method), ['GET', 'HEAD', 'GET', 'HEAD'], 'zero mutating dispatches during the freeze');

  let polls = 0;
  const draining = awaitDrain(stores, { token: freeze.token, now: time.now, pollMs: 100, sleep: async ms => { await time.sleep(ms); polls += 1; if (polls === 3) hold.open(); await new Promise(resolve => setImmediate(resolve)); } });
  const drained = await draining;
  assert.ok(polls >= 3, 'the drain did not complete while the admitted operation was still running');
  assert.equal((await operation).status, 200);
  assert.ok(await has(stores.db, 'receipt'), 'the admitted operation recorded its provider result');
  assert.equal(drained.digest, await sourceDigest(stores, time.now()));
});

test('a streamed answer holds its admission until the body ends', async () => {
  const { stores, instance } = await source(), a = instance('a');
  const response = await a.fence.scoped('http', async () => {
    await insert(a.db, 's1');
    let step = 0;
    return new Response(new ReadableStream<Uint8Array>({ async pull(controller) { step += 1; if (step === 1) controller.enqueue(new TextEncoder().encode('part')); else { await insert(a.db, 's2'); controller.close(); } } }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
  }, paused);
  assert.ok((await listAdmissions(stores.db)).some(item => item.kind === 'http'), 'the request admission is still held');
  assert.equal(await response.text(), 'part');
  assert.ok(await has(stores.db, 's2'));
  assert.deepEqual(await listAdmissions(stores.db), []);
});

test('a crashed writer is never assumed stopped: its admission outlasts any wait, and only an operator attestation removes it', async () => {
  const { stores, instance } = await source(), time = clock();
  // An instance that took an admission and then vanished: the row is all that is left of it.
  await admit(stores.db, { id: 'crashed', instance: 'gone', kind: 'http', admittedAt: 1, background: false });
  void instance; void never;
  const freeze = await beginFreeze(stores.db, { now: time.now(), drainMs: 1000 });
  await assert.rejects(awaitDrain(stores, { token: freeze.token, ...time }), fails('drain_timeout'));
  // A year later it is still there and the source is still frozen.
  await time.sleep(365 * 24 * 3600 * 1000);
  await extendDrain(stores.db, { token: freeze.token, now: time.now(), drainMs: 1000 });
  await assert.rejects(awaitDrain(stores, { token: freeze.token, ...time }), fails('drain_timeout'));
  assert.deepEqual((await listAdmissions(stores.db)).map(item => item.id), ['crashed']);
  await assert.rejects(removeAdmission(stores.db, { id: 'crashed', processConfirmedStopped: false }), fails('not_attested'));
  assert.deepEqual(await removeAdmission(stores.db, { id: 'crashed', processConfirmedStopped: true }), { removed: true });
  await extendDrain(stores.db, { token: freeze.token, now: time.now(), drainMs: 1000 });
  assert.equal((await awaitDrain(stores, { token: freeze.token, ...time })).epoch, 1);
});

test('an admission whose outcome is unknown does not let the write through', async () => {
  const { stores } = await source();
  let fail = true;
  const flaky = new Proxy(stores.db, { get(target, property) {
    const value = Reflect.get(target, property);
    if (property !== 'prepare') return typeof value === 'function' ? value.bind(target) : value;
    return (sql: string) => { if (fail && sql.includes('WHERE NOT EXISTS')) throw new Error('synthetic database outage'); return target.prepare(sql); };
  } }) as D1Database;
  const fence = createFence(flaky, 'a'), db = fencedD1(stores.db, fence);
  await assert.rejects(insert(db, 'unknown'), /synthetic database outage/);
  assert.equal(await has(stores.db, 'unknown'), false);
  fail = false;
  await insert(db, 'known');
  assert.ok(await has(stores.db, 'known'));
});

test('cancelling a freeze readmits writers; each freeze takes a new epoch, and an old epoch or token proves nothing', async () => {
  const { stores, instance } = await source(), a = instance('a'), time = clock();
  const first = await beginFreeze(stores.db, { now: time.now(), drainMs: 1000 });
  await assert.rejects(insert(a.db, 'during'), isFreezeRefusal);
  await assert.rejects(thaw(stores.db, { token: 'not-the-token' }), fails('stale_freeze'));
  await thaw(stores.db, { token: first.token });
  await insert(a.db, 'after-thaw');
  await assert.rejects(awaitDrain(stores, { token: first.token, ...time }), fails('not_frozen'));
  await assert.rejects(confirmQuiescent(stores, { epoch: first.epoch, now: time.now() }), fails('stale_freeze'));

  const second = await beginFreeze(stores.db, { now: time.now(), drainMs: 1000 });
  assert.deepEqual([first.epoch, second.epoch], [1, 2]);
  await assert.rejects(awaitDrain(stores, { token: first.token, ...time }), fails('stale_freeze'));
  await assert.rejects(thaw(stores.db, { token: first.token }), fails('stale_freeze'));
  const drained = await awaitDrain(stores, { token: second.token, ...time });
  await assert.rejects(confirmQuiescent(stores, { epoch: first.epoch, now: time.now() }), fails('stale_freeze'));
  assert.deepEqual(await confirmQuiescent(stores, { epoch: 2, now: time.now() }), drained);
  await thaw(stores.db, { token: second.token });
  assert.equal((await beginFreeze(stores.db, { now: time.now(), drainMs: 1 })).epoch, 3);
});

test('a drained source gives the same digests on repeated exports, the freeze rows are in none of them, and a change behind the fence is detected', async () => {
  const { stores, instance } = await source(), a = instance('a'), time = clock();
  const before = await exportSnapshot({ ...stores, archive: createMemoryArchive(), now: time.now });
  await insert(a.db, 'last-write');
  const freeze = await beginFreeze(stores.db, { now: time.now(), drainMs: 1000 });
  const drained = await awaitDrain(stores, { token: freeze.token, ...time });
  const exports = [];
  for (let run = 0; run < 3; run += 1) {
    await confirmQuiescent(stores, { epoch: freeze.epoch, now: time.now() });
    await time.sleep(60_000);
    exports.push(await exportSnapshot({ ...stores, archive: createMemoryArchive(), now: time.now }));
    assert.deepEqual(await confirmQuiescent(stores, { epoch: freeze.epoch, now: time.now() }), drained);
  }
  const shape = (manifest: typeof before) => JSON.stringify([manifest.schemaDigest, manifest.tables.map(table => [table.name, table.rows, table.digest]), manifest.objects.count, manifest.objects.digest]);
  assert.equal(new Set(exports.map(shape)).size, 1);
  assert.notEqual(shape(exports[0]), shape(before), 'the last admitted write is in the export');
  const keys = exports[0].tables.find(table => table.name === 'keys')!;
  assert.equal(keys.rows, before.tables.find(table => table.name === 'keys')!.rows, 'no freeze, epoch or admission row is exported');
  assert.ok(await stores.db.prepare('SELECT 1 AS found FROM keys WHERE key=?').bind(FREEZE_KEY).first('found'));
  assert.equal(ADMISSION_PREFIX.startsWith('migration:'), true);

  // A write that bypasses the fence (the raw binding) is outside what the fence can stop; quiescence proof catches it.
  await insert(stores.db, 'bypass');
  await assert.rejects(confirmQuiescent(stores, { epoch: freeze.epoch, now: time.now() }), fails('source_changed'));
});

test('the application reaches storage only through the two fenced accessors', () => {
  // `db()` and `runtime()` in lib/oron/store.ts are where the fence is applied. Any other use of the raw bindings would bypass it.
  const root = new URL('../', import.meta.url).pathname, offenders: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { if (!path.endsWith('lib/host')) walk(path); continue; }
      if (!/\.(ts|tsx|mts)$/.test(entry.name)) continue;
      const text = readFileSync(path, 'utf8');
      if (/\benv\s*(\.|\?\.)\s*(DB|BUCKET)\b|\benv\s*\[\s*['"](DB|BUCKET)['"]/.test(text)) offenders.push(path.slice(root.length));
    }
  };
  walk(join(root, 'lib')); walk(join(root, 'app'));
  assert.deepEqual(offenders, ['lib/oron/store.ts']);
  // The host-private transport is reachable only from the module that opens a hosted store and from the fence itself.
  const importers: string[] = [];
  const find = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { if (!/node_modules|\.next|dist$/.test(path)) find(path); continue; }
      if (/\.(ts|tsx|mts|mjs)$/.test(entry.name) && /cutover\/transport['"]/.test(readFileSync(path, 'utf8'))) importers.push(path.slice(root.length));
    }
  };
  for (const directory of ['lib', 'app', 'build', 'scripts']) find(join(root, directory));
  assert.deepEqual(importers.sort(), ['lib/host/vercel/hosted-connect.ts']);
  assert.match(readFileSync(join(root, 'lib/host/cutover/runtime.ts'), 'utf8'), /from "\.\/transport"/);
  const store = readFileSync(join(root, 'lib/oron/store.ts'), 'utf8');
  assert.match(store, /export const runtime=\(\)=>hostEnvironment\(\) as OronEnv;/);
  // `db()` goes through applicationDatabase, which always ends in hostDatabase: a composition root can add a write
  // condition under the fence but cannot remove the fence.
  assert.match(store, /return applicationDatabase\(/);
  assert.match(readFileSync(join(root, 'lib/host/cutover/runtime.ts'), 'utf8'), /export function applicationDatabase\(binding: D1Database\): D1Database \{[\s\S]{0,240}?return hostDatabase\(/);
});
