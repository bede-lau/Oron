/**
 * The Sites operator surface: grant and replay refusals, freeze controls, and a complete export of a frozen
 * source read one bounded, sealed request at a time. Fixture stores and invented data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFence, fencedD1 } from '../lib/host/cutover/fence';
import { NONCE_RETENTION_MS, OPERATOR_LIMITS, OPERATOR_NONCE_PREFIX, operatorRequest, readOperatorGrant } from '../lib/host/cutover/operator';
import { OperatorError, createOperatorClient } from '../lib/host/cutover/operator-client';
import { sha256Hex } from '../lib/host/cutover/operator-crypto';
import { createMemoryArchive, exportSnapshot, manifestDigest, restoreSnapshot, verifyRestore } from '../lib/host/persistence/rehearsal';
import { SYNTHETIC_OWNER, seedSyntheticDataset } from '../lib/host/persistence/synthetic-dataset';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';

const SECRET = 'synthetic-operator-grant-secret-0123456789abcdefghij';
const START = 1_800_000_000_000;
const grantFor = async (secret = SECRET, from = START / 1000 - 60, to = START / 1000 + 900) => `v1.${from}.${to}.${await sha256Hex(secret)}`;
const refused = (status: number, message?: RegExp) => (error: unknown) => { assert.ok(error instanceof OperatorError, String(error)); assert.equal(error.status, status, error.message); if (message) assert.match(error.message, message); return true; };
const BIG = new Uint8Array(2 * 1024 * 1024 + 4321).map((_, index) => (index * 31 + 7) % 251);

async function sourceHost() {
  const stores = { db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() };
  await seedSyntheticDataset(stores);
  // Enough rows to span several requests and several export pages, and an object larger than one range.
  for (let index = 0; index < 260; index += 1) await stores.db.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(`synthetic-note-${String(index).padStart(4, '0')}`, SYNTHETIC_OWNER, 'note', JSON.stringify({ text: `Synthetic note ${index}`, padding: 'p'.repeat(index % 7 === 0 ? 20_000 : 40) }), 1, 1).run();
  await stores.bucket.put(`captures/${SYNTHETIC_OWNER}/large-synthetic-capture`, BIG, { httpMetadata: { contentType: 'application/octet-stream' } });
  let clock = START;
  const wire: Array<{ status: number; bytes: Uint8Array; request: string }> = [];
  let grant = await grantFor(), dropNext = 0;
  const send = async (request: { authorization: string; body: string }) => {
    const response = await operatorRequest(new Request('https://sites-fixture.example.test/api/operator-cutover', { method: 'POST', headers: { authorization: request.authorization, 'content-type': 'application/json' }, body: request.body }), { stores, grant, now: () => clock });
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    wire.push({ status: response.status, bytes, request: request.body });
    if (dropNext > 0) { dropNext -= 1; throw new Error('synthetic lost response'); }
    return response;
  };
  const client = createOperatorClient({ send, secret: SECRET, now: () => clock });
  return { stores, client, send, wire, tick: (ms: number) => { clock += ms; }, now: () => clock, setGrant: (value: string) => { grant = value; }, dropResponses: (count: number) => { dropNext = count; } };
}
async function drained(host: Awaited<ReturnType<typeof sourceHost>>) {
  const freeze = await host.client.freeze(60);
  assert.equal((await host.client.drain(freeze.epoch)).status, 'drained');
  return freeze.epoch;
}
const shape = (manifest: Awaited<ReturnType<typeof exportSnapshot>>) => ({ ...manifest, createdAt: 0 });

test('the grant: only a well-formed, current, short-lived grant is read, and the host holds its hash only', async () => {
  const hash = await sha256Hex(SECRET), at = START / 1000;
  assert.deepEqual(readOperatorGrant(`v1.${at - 10}.${at + 10}.${hash}`, START), { hash });
  for (const value of [undefined, '', SECRET, `v1.${at + 5}.${at + 10}.${hash}`, `v1.${at - 20}.${at - 10}.${hash}`, `v1.${at - 10}.${at}.${hash}`, `v1.${at - 10}.${at + 86_400}.${hash}`, `v1.${at + 10}.${at - 10}.${hash}`, `v2.${at - 10}.${at + 10}.${hash}`, `v1.${at - 10}.${at + 10}.${hash.slice(1)}`, `v1.${at - 10}.${at + 10}.${hash.toUpperCase()}`]) assert.equal(readOperatorGrant(value, START), null, String(value));
});

test('refusals: no grant, a wrong, expired or unprovisioned grant, a replayed or stale request, and reads before the source has drained', async () => {
  const host = await sourceHost();
  const body = () => JSON.stringify({ op: 'status', nonce: crypto.randomUUID(), issuedAt: host.now() });
  const post = async (authorization: string | null, text = body(), method = 'POST') => (await operatorRequest(new Request('https://sites-fixture.example.test/api/operator-cutover', { method, headers: { ...(authorization ? { authorization } : {}), 'content-type': 'application/json' }, ...(method === 'POST' ? { body: text } : {}) }), { stores: host.stores, grant: await grantFor(), now: host.now }));
  assert.equal((await post(null)).status, 403);
  assert.equal((await post('Oron-Operator ' + 'x'.repeat(50))).status, 403);
  assert.equal((await post('Bearer ' + SECRET)).status, 403);
  assert.equal((await post('Oron-Operator ' + SECRET, body(), 'GET')).status, 405);
  assert.equal((await post('Oron-Operator ' + SECRET)).status, 200);
  for (const grant of [undefined, await grantFor('another-synthetic-secret-0123456789abcdefghijklmnop'), await grantFor(SECRET, START / 1000 - 1000, START / 1000 - 10)]) {
    const response = await operatorRequest(new Request('https://sites-fixture.example.test/api/operator-cutover', { method: 'POST', headers: { authorization: 'Oron-Operator ' + SECRET }, body: body() }), { stores: host.stores, grant, now: host.now });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'Not authorized.' }, 'one answer whatever is wrong with the grant');
  }
  // A grant that expires mid-run stops working at that moment.
  host.tick(901_000);
  await assert.rejects(host.client.status(), refused(403));
  host.setGrant(await grantFor(SECRET, host.now() / 1000 - 10, host.now() / 1000 + 900));
  assert.equal((await host.client.status()).freeze, null);

  // Replay and staleness.
  const once = JSON.stringify({ op: 'status', nonce: crypto.randomUUID(), issuedAt: host.now() });
  assert.equal((await host.send({ authorization: 'Oron-Operator ' + SECRET, body: once })).status, 200);
  const replay = await host.send({ authorization: 'Oron-Operator ' + SECRET, body: once });
  assert.equal(replay.status, 409);
  for (const text of [JSON.stringify({ op: 'status', nonce: crypto.randomUUID(), issuedAt: host.now() - OPERATOR_LIMITS.skewMs - 1 }), JSON.stringify({ op: 'status', nonce: crypto.randomUUID(), issuedAt: host.now() + OPERATOR_LIMITS.skewMs + 1 }), JSON.stringify({ op: 'status', nonce: 'not-a-nonce', issuedAt: host.now() }), JSON.stringify({ op: 'status' }), 'not json', JSON.stringify({ op: 'x'.repeat(5000), nonce: crypto.randomUUID(), issuedAt: host.now() })]) {
    const response = await host.send({ authorization: 'Oron-Operator ' + SECRET, body: text });
    assert.ok([400, 413].includes(response.status), `${response.status} for ${text.slice(0, 40)}`);
  }
  await assert.rejects(host.client.ask('drop-everything'), refused(400));

  // Reads need a drained freeze in the named epoch.
  const reads: Array<[string, Record<string, unknown>]> = [['schema', {}], ['pulse', {}], ['rows', { table: 'records', after: null, limit: 10 }], ['objects', { cursor: null }], ['object', { key: `captures/${SYNTHETIC_OWNER}/large-synthetic-capture`, offset: 0, length: 10 }], ['seal', {}]];
  for (const [op, params] of reads) await assert.rejects(host.client.ask(op, { epoch: 1, ...params }), refused(409), `${op} before any freeze`);
  // A writer admitted before the freeze keeps reads closed until it has released.
  const fence = createFence(host.stores.db, 'instance-a'), db = fencedD1(host.stores.db, fence);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const writer = fence.scoped('http', async () => { await db.prepare("UPDATE keys SET updated_at=2 WHERE key='owner'").run(); await held; return new Response('ok'); }, () => new Response('paused', { status: 503 }));
  await new Promise(resolve => setImmediate(resolve));
  const freeze = await host.client.freeze(60);
  assert.deepEqual([(await host.client.drain(freeze.epoch)).status, (await host.client.status()).admitted], ['draining', 1]);
  for (const [op, params] of reads) await assert.rejects(host.client.ask(op, { epoch: freeze.epoch, ...params }), refused(409), `${op} while draining`);
  release(); await writer;
  assert.equal((await host.client.drain(freeze.epoch)).status, 'drained');
  for (const [op, params] of reads) await host.client.ask(op, { epoch: freeze.epoch, ...params });
  // Parameters outside the bounds, unknown tables and reserved objects are refused.
  for (const [op, params] of [['rows', { table: 'sqlite_master', after: null, limit: 10 }], ['rows', { table: 'records', after: null, limit: 501 }], ['rows', { table: 'records', after: 7, limit: 10 }], ['object', { key: '.oron-migration/restore-pair.json', offset: 0, length: 10 }], ['object', { key: 'captures/x', offset: 0, length: OPERATOR_LIMITS.objectBytes + 1 }], ['freeze', { drainSeconds: 0 }]] as Array<[string, Record<string, unknown>]>) await assert.rejects(host.client.ask(op, { epoch: freeze.epoch, ...params }), refused(400), op);
  await assert.rejects(host.client.freeze(60), refused(409, /already_frozen/));
  await assert.rejects(host.client.ask('rows', { epoch: freeze.epoch + 1, table: 'records', after: null, limit: 10 }), refused(409));
});

test('a frozen source is exported completely through bounded sealed requests: the manifest equals a local export, recreates identically, restores and verifies', async () => {
  const host = await sourceHost(), epoch = await drained(host);
  const sealBefore = await host.client.seal(epoch);
  host.wire.length = 0;
  const archive = createMemoryArchive();
  const remote = await exportSnapshot({ source: host.client.source(epoch), archive, now: host.now, epoch: 'synthetic-export-epoch' });
  const first = host.wire.slice();
  assert.deepEqual(await host.client.seal(epoch), sealBefore, 'the source did not change across the export');

  // Complete: identical to an export read straight from the two bindings.
  const local = await exportSnapshot({ ...host.stores, archive: createMemoryArchive(), now: host.now, epoch: 'synthetic-export-epoch' });
  assert.deepEqual(shape(remote), shape(local));
  assert.equal(remote.tables.find(table => table.name === 'records')!.rows > 260, true);
  assert.equal(remote.tables.find(table => table.name === 'records')!.chunks.length, 2);
  assert.equal(remote.objects.items.find(item => item.key.endsWith('large-synthetic-capture'))!.size, BIG.byteLength);
  // Deterministic recreation: a second run gives the same manifest digest and the same bytes on the wire for the same questions.
  host.wire.length = 0;
  const again = await exportSnapshot({ source: host.client.source(epoch), archive: createMemoryArchive(), now: host.now, epoch: 'synthetic-export-epoch' });
  assert.equal(await manifestDigest(again), await manifestDigest(remote));
  assert.equal(host.wire.length, first.length);
  for (let index = 0; index < first.length; index += 1) assert.deepEqual(host.wire[index].bytes, first[index].bytes, `answer ${index} is the same ciphertext`);

  // Bounded: no answer carries more than one object range or one row step plus the seal.
  const largest = Math.max(...first.map(item => item.bytes.byteLength));
  assert.ok(largest <= OPERATOR_LIMITS.objectBytes + 1024, `largest answer ${largest}`);
  assert.ok(first.length > 12, `the export took ${first.length} requests`);
  // Private delivery: every answer is ciphertext. No row text, identity or object key appears on the wire.
  const haystack = Buffer.concat(first.map(item => Buffer.from(item.bytes))).toString('latin1');
  for (const marker of [SYNTHETIC_OWNER, 'Synthetic note', 'Synthetic capture text', 'large-synthetic-capture', 'captures/', '"rows"', 'synthetic-note-0001']) assert.equal(haystack.includes(marker), false, marker);
  assert.ok(first.every(item => item.status === 200));

  // The archive restores into an empty target and verifies.
  const target = { db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() }, expectedDigest = await manifestDigest(remote);
  const restored = await restoreSnapshot({ ...target, archive, manifest: remote, expectedDigest, now: host.now });
  assert.equal((await verifyRestore({ ...target, manifest: remote, expectedDigest, token: restored.token, now: host.now })).ok, true);
  assert.deepEqual(new Uint8Array(await (await target.bucket.get(`captures/${SYNTHETIC_OWNER}/large-synthetic-capture`))!.arrayBuffer()), BIG);
  // The surface's own records are in no export, and teardown removes them.
  assert.ok(Number(await host.stores.db.prepare('SELECT COUNT(*) AS total FROM keys WHERE key LIKE ?').bind(OPERATOR_NONCE_PREFIX + '%').first('total')) > 20);
  assert.equal(Number(await target.db.prepare("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'migration:operator%'").first('total')), 0);
  // Fresh markers survive a teardown; they go once no request could match them any more.
  const kept = await host.client.teardown();
  assert.equal(kept.removed, 0);
  assert.ok(kept.remaining > 20);
  host.tick(NONCE_RETENTION_MS + 1);
  const removed = await host.client.teardown();
  assert.ok(removed.removed > 20);
  assert.equal(removed.remaining, 1, 'only the teardown request itself is still fresh');
});

test('teardown never reopens a replay: a captured request stays refused after a teardown, across a grant rotation, and only ages out with its own timestamp', async () => {
  const host = await sourceHost();
  const authorization = 'Oron-Operator ' + SECRET;
  const captured = JSON.stringify({ op: 'status', nonce: crypto.randomUUID(), issuedAt: host.now() });
  assert.equal((await host.send({ authorization, body: captured })).status, 200);
  assert.deepEqual(await host.client.teardown(), { removed: 0, remaining: 2 });
  assert.equal((await host.send({ authorization, body: captured })).status, 409, 'replayed straight after the teardown');
  // A rotated grant for the same secret, and one for a new secret.
  host.tick(60_000);
  host.setGrant(await grantFor(SECRET, host.now() / 1000 - 5, host.now() / 1000 + 600));
  await host.client.teardown();
  assert.equal((await host.send({ authorization, body: captured })).status, 409, 'replayed under the rotated grant');
  host.setGrant(await grantFor('rotated-synthetic-operator-secret-0123456789abcdefgh', host.now() / 1000 - 5, host.now() / 1000 + 600));
  assert.equal((await host.send({ authorization, body: captured })).status, 403, 'the old secret under a new grant');
  host.setGrant(await grantFor(SECRET, host.now() / 1000 - 5, host.now() / 1000 + 3600));
  // At the last moment the timestamp is still acceptable the marker is still there.
  host.tick(OPERATOR_LIMITS.skewMs - 60_000);
  await host.client.teardown();
  assert.equal((await host.send({ authorization, body: captured })).status, 409, 'replayed at the edge of the skew');
  // Once the marker is prunable the request is refused as stale instead.
  host.tick(NONCE_RETENTION_MS);
  assert.ok((await host.client.teardown()).removed >= 1);
  assert.equal((await host.send({ authorization, body: captured })).status, 400);
});

test('hard wire bounds: multi-byte, escaped and oversized rows are exported exactly with every answer inside the byte limits; the request body is read bounded', async () => {
  const host = await sourceHost();
  const insert = (id: string, data: string) => host.stores.db.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(id, SYNTHETIC_OWNER, 'note', data, 1, 1).run();
  const base64 = Buffer.from(new Uint8Array(900 * 1024).map((_, index) => (index * 13 + 5) % 256)).toString('base64');
  await insert('synthetic-wide-a-base64', base64);                                  // larger than one answer as stored
  await insert('synthetic-wide-b-escaped', '\u0001"\\'.repeat(100 * 1024));           // 300 KiB stored, about 1 MiB once escaped
  await insert('synthetic-wide-c-emoji', '\u{1F9EA}'.repeat(300 * 1024));           // 1.2 MiB of four-byte characters, half that in characters
  for (let index = 0; index < 8; index += 1) await insert(`synthetic-wide-d-${index}`, '\u00e9'.repeat(100 * 1024)); // 200 KiB each as bytes, 100k characters
  const epoch = await drained(host);
  const local = await exportSnapshot({ ...host.stores, archive: createMemoryArchive(), now: host.now, epoch: 'synthetic-export-epoch' });
  host.wire.length = 0;
  const archive = createMemoryArchive();
  const remote = await exportSnapshot({ source: host.client.source(epoch), archive, now: host.now, epoch: 'synthetic-export-epoch' });
  assert.deepEqual(shape(remote), shape(local));
  const ops = host.wire.map(item => ({ op: (JSON.parse(item.request) as { op: string }).op, bytes: item.bytes.byteLength }));
  assert.ok(ops.some(item => item.op === 'cell'), 'the oversized rows went through the ranged path');
  for (const item of ops) assert.ok(item.bytes <= OPERATOR_LIMITS.responseBytes, `${item.op} answered ${item.bytes} bytes`);
  // The row answers hold the documented bound exactly: rows as UTF-8 plus the frame and seal.
  for (const item of ops.filter(entry => entry.op === 'rows')) assert.ok(item.bytes <= OPERATOR_LIMITS.rowBytes + 512, `rows answered ${item.bytes} bytes`);
  for (const item of ops.filter(entry => entry.op === 'cell')) assert.ok(item.bytes <= OPERATOR_LIMITS.cellBytes + 512);
  // Reversible: the restored values are the stored ones.
  const target = { db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() }, expectedDigest = await manifestDigest(remote);
  const restored = await restoreSnapshot({ ...target, archive, manifest: remote, expectedDigest, now: host.now });
  assert.equal((await verifyRestore({ ...target, manifest: remote, expectedDigest, token: restored.token, now: host.now })).ok, true);
  assert.equal(await target.db.prepare("SELECT data FROM records WHERE id='synthetic-wide-a-base64'").first('data'), base64);
  assert.equal(await target.db.prepare("SELECT data FROM records WHERE id='synthetic-wide-b-escaped'").first('data'), '\u0001"\\'.repeat(100 * 1024));
  assert.equal(await target.db.prepare("SELECT data FROM records WHERE id='synthetic-wide-c-emoji'").first('data'), '\u{1F9EA}'.repeat(300 * 1024));
  // A cell range is itself bounded.
  await assert.rejects(host.client.ask('cell', { epoch, table: 'records', pk: 'synthetic-wide-a-base64', column: 'data', offset: 0, length: OPERATOR_LIMITS.cellBytes + 1 }), refused(400));
  await assert.rejects(host.client.ask('cell', { epoch, table: 'records', pk: 'synthetic-wide-a-base64', column: 'no_such_column', offset: 0, length: 10 }), refused(409));

  // The request body: bytes, not characters, and never buffered past the limit.
  const authorization = 'Oron-Operator ' + SECRET, url = 'https://sites-fixture.example.test/api/operator-cutover';
  const padded = (pad: string) => JSON.stringify({ op: 'status', nonce: crypto.randomUUID(), issuedAt: host.now(), pad });
  assert.equal((await host.send({ authorization, body: padded('\u00e9'.repeat(1900)) })).status, 200, '3.9 KiB of two-byte characters');
  assert.equal((await host.send({ authorization, body: padded('\u00e9'.repeat(2100)) })).status, 413, '2100 characters but more than 4096 bytes');
  let pulled = 0, cancelled = false;
  const endless = new ReadableStream<Uint8Array>({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(1024).fill(32)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
  const streamed = await operatorRequest(new Request(url, { method: 'POST', headers: { authorization }, body: endless, duplex: 'half' } as RequestInit), { stores: host.stores, grant: await grantFor(), now: host.now });
  assert.equal(streamed.status, 413);
  assert.ok(cancelled && pulled <= 8, `an endless body was abandoned after ${pulled} KiB`);
  const lying = await operatorRequest(new Request(url, { method: 'POST', headers: { authorization, 'content-length': '999999' }, body: padded('') }), { stores: host.stores, grant: await grantFor(), now: host.now });
  assert.equal(lying.status, 413);
});

test('a seal or a read that overlaps a thaw is refused: the freeze is checked again once the scan is complete', async () => {
  const host = await sourceHost();
  const ask = async (stores: typeof host.stores, question: Record<string, unknown>) => operatorRequest(new Request('https://sites-fixture.example.test/api/operator-cutover', { method: 'POST', headers: { authorization: 'Oron-Operator ' + SECRET }, body: JSON.stringify({ ...question, nonce: crypto.randomUUID(), issuedAt: host.now() }) }), { stores, grant: await grantFor(), now: host.now });
  /** The same stores, with `during` run once in the middle of the next object listing: after the first check, before the answer. */
  const overlapping = (during: () => Promise<void>) => {
    let fired = false;
    const bucket = new Proxy(host.stores.bucket, { get(target, property) {
      const value = Reflect.get(target, property);
      if (property !== 'list') return typeof value === 'function' ? value.bind(target) : value;
      return async (...args: unknown[]) => { const page = await (value as (...input: unknown[]) => Promise<unknown>).apply(target, args); if (!fired) { fired = true; await during(); } return page; };
    } });
    return { db: host.stores.db, bucket };
  };
  let epoch = await drained(host);
  assert.equal((await ask(host.stores, { op: 'seal', epoch })).status, 200);
  // Thawed during the scan: nothing changed, and the seal still must not say the source is held.
  const thawed = await ask(overlapping(async () => { await host.client.thaw(epoch); }), { op: 'seal', epoch });
  assert.equal(thawed.status, 409);
  assert.deepEqual(await thawed.json(), { error: 'The source is not frozen in this epoch.' });
  // Thawed and frozen again during the scan: a different freeze, even if drained.
  epoch = await drained(host);
  let next = 0;
  const refrozen = await ask(overlapping(async () => { await host.client.thaw(epoch); next = await drained(host); }), { op: 'seal', epoch });
  assert.equal(refrozen.status, 409);
  assert.equal((await ask(host.stores, { op: 'seal', epoch: next })).status, 200);
  // A listing that overlaps a thaw is not answered either.
  const listed = await ask(overlapping(async () => { await host.client.thaw(next); }), { op: 'objects', epoch: next, cursor: null });
  assert.equal(listed.status, 409);
  // A writer admitted during the scan (the freeze was replaced by a running source and back) is seen as well.
  epoch = await drained(host);
  const admitted = await ask(overlapping(async () => { await host.stores.db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind('migration:admission:11111111-1111-4111-8111-111111111111', '{"instance":"synthetic","kind":"http","admittedAt":1}', 1).run(); }), { op: 'seal', epoch });
  assert.equal(admitted.status, 409);
});

test('a lost answer is retried harmlessly; a sealed answer opens only for its own question and secret; the surface writes nothing to the console', async t => {
  const host = await sourceHost(), epoch = await drained(host);
  const printed: unknown[][] = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) t.mock.method(console, method, (...args: unknown[]) => { printed.push(args); });
  const before = await exportSnapshot({ ...host.stores, archive: createMemoryArchive(), now: host.now, epoch: 'e' });
  // The host answered, the operator never saw it. Asking again is a new request for the same thing.
  host.dropResponses(1);
  await assert.rejects(host.client.ask('rows', { epoch, table: 'records', after: null, limit: 50 }), /lost response/);
  const retried = await host.client.ask<{ rows: unknown[] }>('rows', { epoch, table: 'records', after: null, limit: 50 });
  assert.equal(retried.header.rows.length, 50);
  assert.deepEqual(host.wire.at(-1)!.bytes, host.wire.at(-2)!.bytes, 'the retry got the same sealed answer');
  // Control operations retried after a lost answer leave one freeze, not two.
  host.dropResponses(1);
  await assert.rejects(host.client.drain(epoch), /lost response/);
  assert.equal((await host.client.drain(epoch)).status, 'drained');
  host.dropResponses(1);
  await assert.rejects(host.client.seal(epoch), /lost response/);
  assert.equal((await host.client.seal(epoch)).unchanged, true);
  const after = await exportSnapshot({ ...host.stores, archive: createMemoryArchive(), now: host.now, epoch: 'e' });
  assert.equal(await manifestDigest(after), await manifestDigest(before), 'retries changed nothing an export carries');

  // An answer is bound to its question and to the grant secret.
  const answer = host.wire.at(-1)!;
  const other = createOperatorClient({ send: async () => new Response(answer.bytes as BodyInit), secret: SECRET, now: host.now });
  await assert.rejects(other.ask('seal', { epoch: epoch + 1 }), /operation|decrypt|unable|authenticate/i);
  const stranger = createOperatorClient({ send: async () => new Response(answer.bytes as BodyInit), secret: 'another-synthetic-secret-0123456789abcdefghijklmnop', now: host.now });
  await assert.rejects(stranger.ask('seal', { epoch }), /operation|decrypt|unable|authenticate/i);
  assert.equal((await other.ask<{ unchanged: boolean }>('seal', { epoch })).header.unchanged, true);
  assert.deepEqual(printed, [], 'nothing was logged');
});

test('epoch binding and change detection: reads die with the thaw, an old epoch reads nothing after a new freeze, and a change behind the fence fails the seal', async () => {
  const host = await sourceHost(), epoch = await drained(host);
  await host.client.ask('rows', { epoch, table: 'keys', after: null, limit: 5 });
  // A write that bypasses the fence is not stopped by it; the seal that brackets an export catches it.
  await host.stores.db.prepare("UPDATE records SET data='{}',updated_at=updated_at+1 WHERE id='synthetic-note-0000'").run();
  await assert.rejects(host.client.seal(epoch), refused(409, /changed after it drained/));
  await host.stores.bucket.put(`captures/${SYNTHETIC_OWNER}/late-object`, 'late');
  await assert.rejects(host.client.seal(epoch), refused(409));

  await host.client.thaw(epoch);
  assert.equal((await host.client.status()).freeze, null);
  await assert.rejects(host.client.ask('rows', { epoch, table: 'keys', after: null, limit: 5 }), refused(409));
  await assert.rejects(host.client.thaw(epoch), refused(409, /stale_freeze/));
  const next = await drained(host);
  assert.equal(next, epoch + 1);
  await assert.rejects(host.client.ask('rows', { epoch, table: 'keys', after: null, limit: 5 }), refused(409));
  await assert.rejects(host.client.seal(epoch), refused(409));
  assert.equal((await host.client.seal(next)).unchanged, true);
  // An admission left by a stopped process is removed only with the operator's attestation.
  await host.client.thaw(next);
  await host.stores.db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('migration:admission:11111111-1111-4111-8111-111111111111','{}',1)").run();
  const third = await host.client.freeze(60);
  assert.equal((await host.client.drain(third.epoch)).status, 'draining');
  await assert.rejects(host.client.releaseAdmission('11111111-1111-4111-8111-111111111111', false), refused(409, /not_attested/));
  assert.deepEqual(await host.client.releaseAdmission('11111111-1111-4111-8111-111111111111', true), { removed: true });
  assert.equal((await host.client.drain(third.epoch)).status, 'drained');
});
