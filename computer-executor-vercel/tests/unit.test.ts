// Durable claims, generations and reconciliation, with the existing fixture provider and scripted model.
// Each "instance" is its own orchestrator over one shared database, as separate function processes would be.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_LIMITS, leaseIdFor } from '../../site/lib/oron/computer/contracts.ts';
import { fixtureProvider } from '../../site/lib/oron/computer/adapters/fixture-provider.ts';
import { createProviderRegistry } from '../../site/lib/oron/computer/registry.ts';
import { createResponsesClient } from '../../site/lib/oron/computer/responses-loop.ts';
import { createService } from '../../site/lib/oron/computer/service.ts';
import { ownerRef, sign } from '../../site/lib/oron/computer/wire.ts';
// @ts-expect-error The Site's offline harness is plain JavaScript.
import { PRODUCTS, START, computerCall, fnCall, happyScript, scriptedOpenAI } from '../../site/tests/computer-harness.mjs';
import { createDurableOrchestrator } from '../lib/durable-orchestrator.ts';
import { CLAIM_TTL_MS, SCHEMA, durableStore, type SqlPort } from '../lib/durable-store.ts';
import { onceOnly } from '../lib/replay.ts';
import { executorConfig } from '../lib/binding.ts';
import { storeConfig } from '../lib/sql.ts';

const SECRET = 'test-secret-test-secret-test-secret-0001', CLOCK = '(SELECT at FROM clock)';
function database() {
  const sqlite = new DatabaseSync(':memory:');
  for (const statement of SCHEMA) sqlite.exec(statement);
  sqlite.exec('CREATE TABLE clock (at INTEGER NOT NULL); INSERT INTO clock VALUES (1000000)');
  const db: SqlPort = { prepare: sql => ({ bind: (...values) => ({
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values as never[]).changes) } }),
    first: async <T>() => (sqlite.prepare(sql).get(...values as never[]) ?? null) as T | null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...values as never[]) as T[] }),
  }) }) };
  return { sqlite, db, advance: (ms: number) => { sqlite.prepare('UPDATE clock SET at=at+?').run(ms); } };
}
type World = ReturnType<typeof database> & { fixture: ReturnType<typeof fixtureProvider> };
/** One function instance: its own orchestrator and model script over the shared database and VM provider. */
function instance(world: World, steps: unknown[] = happyScript(), options: { heartbeatMs?: number; /** The model call (counted from 1) that never answers until aborted. */ hangAt?: number; /** A model call that waits for a promise first. */ pauseAt?: number; until?: Promise<void> } = {}) {
  const openai = scriptedOpenAI(steps); let calls = 0;
  const scripted = openai.fetcher as (url: string, init: { signal?: AbortSignal }) => Promise<Response>;
  const fetcher = async (url: string, init: { signal?: AbortSignal }) => {
    calls += 1;
    if (calls === options.hangAt) await new Promise((_, reject) => { if (init.signal?.aborted) reject(init.signal.reason); init.signal?.addEventListener('abort', () => reject(init.signal!.reason)); });
    if (calls === options.pauseAt) await options.until;
    return scripted(url, init);
  };
  const store = durableStore(world.db, { now: CLOCK }), events: { type: string; jobId?: string; detail?: string }[] = [], work: Promise<unknown>[] = [];
  const orchestrator = createDurableOrchestrator({
    store, registry: createProviderRegistry([world.fixture]), provider: 'fixture', policy: { limits: DEFAULT_LIMITS, hosts: ['shop.example'] }, heartbeatMs: options.heartbeatMs ?? 20, resume: job => { work.push(job); },
    client: createResponsesClient({ apiKey: 'model-key', model: 'm', fetcher: fetcher as unknown as typeof fetch, timeoutMs: 60_000, requestBytes: 3_500_000, responseBytes: 400_000 }), onEvent: event => { events.push(event); },
  });
  return { orchestrator, store, openai, events, work };
}
const world = (options: Parameters<typeof fixtureProvider>[0] = { products: PRODUCTS }): World => ({ ...database(), fixture: fixtureProvider(options) });
const task = (key?: string) => ({ instruction: 'Find a cotton towel', startUrl: START, kind: 'shopping_discovery', ...(key ? { key } : {}) });

test('a job runs to done under one claim, on the existing orchestrator, and leaves nothing claimed or alive', async () => {
  const w = world(), a = instance(w);
  const { job } = await a.orchestrator.submit('own_a', task());
  const done = await a.orchestrator.run(job.id);
  assert.equal(done.status, 'done');
  assert.equal(done.result?.leads.length, 1);
  assert.deepEqual([w.fixture.created.length, w.fixture.destroyed.length, w.fixture.alive().length], [1, 1, 0]);
  assert.equal((await a.orchestrator.leaseFor(done))?.status, 'released');
  const row = w.sqlite.prepare('SELECT generation, claim, claimed_until FROM computer_jobs WHERE id=?').get(job.id) as { generation: number; claim: string | null };
  assert.deepEqual([row.generation, row.claim], [1, null]);
  // Running it again, here or elsewhere, does nothing.
  assert.equal((await instance(w).orchestrator.run(job.id)).status, 'done');
  assert.equal(w.fixture.created.length, 1);
});

test('admission is atomic across instances: caps, the stored bound, and one job per owner and key', async () => {
  const w = world();
  const many = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => instance(w).orchestrator.submit(`own_${index}`, task())));
  assert.equal(many.filter(item => item.status === 'fulfilled').length, DEFAULT_LIMITS.maxConcurrent, 'two in total, whoever asks');
  for (const refused of many.filter(item => item.status === 'rejected')) assert.equal((refused as PromiseRejectedResult).reason.code, 'busy');
  const w2 = world();
  const same = await Promise.all(Array.from({ length: 6 }, () => instance(w2).orchestrator.submit('own_a', task('same-key-0001'))));
  assert.equal(new Set(same.map(item => item.job.id)).size, 1);
  assert.equal(same.filter(item => item.created).length, 1, 'created once; the others are repeats');
  assert.equal(w2.sqlite.prepare('SELECT COUNT(*) AS n FROM computer_jobs').get()!.n, 1);
  await assert.rejects(instance(w2).orchestrator.submit('own_a', { ...task('same-key-0001'), instruction: 'Something else' }), { code: 'key_conflict' });
  await assert.rejects(instance(w2).orchestrator.submit('own_a', task()), { code: 'busy' }, 'one active job per owner');
  // Another owner cannot see or cancel it.
  await assert.rejects(instance(w2).orchestrator.get('own_b', same[0].job.id), { code: 'not_found' });
  await assert.rejects(instance(w2).orchestrator.cancel('own_b', same[0].job.id), { code: 'not_found' });
});

test('overlap: many instances start the same job, one VM is requested and one model conversation runs', async () => {
  const w = world(), submitter = instance(w);
  const { job } = await submitter.orchestrator.submit('own_a', task());
  const instances = Array.from({ length: 5 }, () => instance(w));
  const results = await Promise.all(instances.map(item => item.orchestrator.run(job.id)));
  assert.equal(w.fixture.created.length, 1, 'no duplicate provider dispatch');
  assert.equal(instances.filter(item => item.openai.requests.length > 0).length, 1, 'one instance talked to the model');
  assert.equal(instances.filter(item => item.events.some(event => event.type === 'job_claimed')).length, 1);
  assert.equal((await submitter.orchestrator.get('own_a', job.id)).status, 'done');
  assert.ok(results.every(item => ['queued', 'running', 'done'].includes(item.status)));
  assert.equal(w.fixture.alive().length, 0);
});

test('stale generation: a paused runner that was superseded cannot write the job, request a VM or act, and still destroys its own VM', async () => {
  const w = world();
  let resume: () => void = () => {};
  const paused = new Promise<void>(resolve => { resume = resolve; });
  // The first runner creates its VM, then stalls inside its second model call. Its heartbeat is off, as if the process were frozen.
  const stalled = instance(w, [(_: unknown, c: { jobId: string }) => [fnCall('create_sandbox_vm', { job_id: c.jobId })], (_: unknown, c: { jobId: string; leaseId: string }) => [fnCall('run_computer_task', { job_id: c.jobId, lease_id: c.leaseId, instruction: 'Look' })], [computerCall([{ type: 'screenshot' }])]], { heartbeatMs: 1_000_000, pauseAt: 2, until: paused });
  const first = stalled.orchestrator, store = stalled.store;
  const { job } = await first.submit('own_a', task());
  const running = first.run(job.id);
  while (w.fixture.alive().length === 0) await new Promise(resolve => setTimeout(resolve, 5));
  const vm = w.fixture.alive()[0];
  // Its claim expires on the store's clock; another instance reconciles.
  w.advance(CLAIM_TTL_MS + 1);
  const b = instance(w), outcome = await b.orchestrator.reconcile();
  assert.deepEqual(outcome, { destroyed: [vm], failed: [] }, 'exactly the recorded VM');
  const failed = await b.orchestrator.get('own_a', job.id);
  assert.deepEqual([failed.status, failed.error], ['failed', 'The executor stopped while this task was running.']);
  const generation = (w.sqlite.prepare('SELECT generation FROM computer_jobs WHERE id=?').get(job.id) as { generation: number }).generation;
  assert.equal(generation, 2);
  // The old runner wakes up.
  const before = { created: w.fixture.created.length, record: w.sqlite.prepare('SELECT record,status FROM computer_jobs WHERE id=?').get(job.id) };
  resume();
  await running;
  assert.equal(w.fixture.created.length, before.created, 'no second VM');
  assert.deepEqual(w.sqlite.prepare('SELECT record,status FROM computer_jobs WHERE id=?').get(job.id), before.record, 'the job was not rewritten');
  assert.equal((await b.orchestrator.get('own_a', job.id)).status, 'failed');
  assert.equal(w.fixture.alive().length, 0);
  // The job is not run again by anyone.
  await b.orchestrator.reconcile(); await Promise.all(b.work);
  assert.equal(w.fixture.created.length, 1);
  // The fenced store refuses directly as well.
  const stale = store.runner({ jobId: job.id, generation: 1, token: 'old' });
  await assert.rejects(stale.putJob({ ...failed, status: 'running' }), { code: 'stale_generation' });
  await assert.rejects(stale.insertLease({ id: leaseIdFor(job.id), jobId: job.id, owner: 'own_a', provider: 'fixture', externalId: null, status: 'creating', control: 'model', createdAt: 0, expiresAt: 1, releasedAt: null, cleanupError: null, cleanupAttempts: 0 }), { code: 'stale_generation' });
});

test('cross-job handles are refused by the store, by the provider handle and by the tool scope', async () => {
  const w = world(), a = instance(w);
  const one = (await a.orchestrator.submit('own_a', task())).job, two = (await a.orchestrator.submit('own_b', task())).job;
  const held = await a.store.claim(one.id, 'token-one');
  assert.ok(held);
  const mine = a.store.runner(held);
  await assert.rejects(mine.getJob(two.id), { code: 'cross_job' });
  await assert.rejects(mine.putJob({ ...two, status: 'running' }), { code: 'cross_job' });
  await assert.rejects(mine.getLease(leaseIdFor(two.id)), { code: 'cross_job' });
  await assert.rejects(mine.insertLease({ id: leaseIdFor(two.id), jobId: two.id, owner: 'own_b', provider: 'fixture', externalId: null, status: 'creating', control: 'model', createdAt: 0, expiresAt: 1, releasedAt: null, cleanupError: null, cleanupAttempts: 0 }), { code: 'cross_job' });
  await assert.rejects(mine.insertLease({ id: leaseIdFor(one.id), jobId: two.id, owner: 'own_a', provider: 'fixture', externalId: null, status: 'creating', control: 'model', createdAt: 0, expiresAt: 1, releasedAt: null, cleanupError: null, cleanupAttempts: 0 }), { code: 'cross_job' });
  assert.equal(await a.store.claim(one.id, 'token-two'), null, 'a held job cannot be claimed again');
  await a.store.release(held);
  // A model that names the other job's lease gets a tool error and no VM is touched for it.
  const w2 = world(), other = instance(w2), victim = (await other.orchestrator.submit('own_b', task())).job;
  const thief = instance(w2, [(_: unknown, c: { jobId: string }) => [fnCall('create_sandbox_vm', { job_id: c.jobId })], (_: unknown, c: { jobId: string }) => [fnCall('run_computer_task', { job_id: c.jobId, lease_id: leaseIdFor(victim.id), instruction: 'Look' })], (_: unknown, c: { jobId: string }) => [fnCall('destroy_sandbox_vm', { job_id: victim.id, lease_id: leaseIdFor(victim.id) })], [{ type: 'message', content: [{ type: 'output_text', text: 'Done' }] }]]);
  const job = (await thief.orchestrator.submit('own_a', task())).job, ended = await thief.orchestrator.run(job.id);
  assert.equal(ended.status, 'failed');
  assert.equal(ended.usage.toolErrors, 2);
  assert.deepEqual([w2.fixture.created.length, w2.fixture.alive().length], [1, 0], 'only its own VM, and it is gone');
  assert.equal((await other.orchestrator.get('own_b', victim.id)).status, 'queued', 'the other job is untouched');
});

test('cancel reaches a run in another instance, and a queued job nobody runs is cancelled at once', async () => {
  const w = world(), runner = instance(w, [(_: unknown, c: { jobId: string }) => [fnCall('create_sandbox_vm', { job_id: c.jobId })], (_: unknown, c: { jobId: string; leaseId: string }) => [fnCall('run_computer_task', { job_id: c.jobId, lease_id: c.leaseId, instruction: 'Look' })]], { hangAt: 3 });
  const { job } = await runner.orchestrator.submit('own_a', task());
  const running = runner.orchestrator.run(job.id);
  while (w.fixture.alive().length === 0) await new Promise(resolve => setTimeout(resolve, 5));
  const elsewhere = instance(w);
  const asked = await elsewhere.orchestrator.cancel('own_a', job.id);
  assert.deepEqual([asked.status, asked.cancelRequested], ['running', true]);
  const ended = await running;
  assert.equal(ended.status, 'cancelled');
  assert.deepEqual([w.fixture.alive().length, w.fixture.destroyed.length], [0, 1], 'its VM was destroyed');
  assert.equal((await elsewhere.orchestrator.leaseFor(ended))?.status, 'released');
  // Queued and unclaimed.
  const queued = (await elsewhere.orchestrator.submit('own_a', task())).job;
  assert.equal((await instance(w).orchestrator.cancel('own_a', queued.id)).status, 'cancelled');
  assert.equal((await instance(w).orchestrator.run(queued.id)).status, 'cancelled');
  assert.equal(w.fixture.created.length, 1);
});

test('restart: a queued job whose trigger was lost is started by reconciliation; a dead claim blocks until it expires', async () => {
  const w = world(), a = instance(w);
  const { job } = await a.orchestrator.submit('own_a', task());
  // The instance died after claiming and before doing anything.
  const dead = await a.store.claim(job.id, 'dead-runner');
  assert.ok(dead);
  const b = instance(w);
  await b.orchestrator.reconcile(); await Promise.all(b.work);
  assert.equal((await b.orchestrator.get('own_a', job.id)).status, 'queued', 'not while the claim is live');
  w.advance(CLAIM_TTL_MS - 1);
  await b.orchestrator.reconcile(); await Promise.all(b.work);
  assert.equal(w.fixture.created.length, 0);
  w.advance(2);
  // A newer generation holds the job while it is still unfinished: the dead runner's generation writes nothing.
  const newer = await a.store.claim(job.id, 'newer-runner');
  assert.deepEqual([dead.generation, newer?.generation], [1, 2]);
  const old = a.store.runner(dead), snapshot = w.sqlite.prepare('SELECT status,record,lease_id FROM computer_jobs WHERE id=?').get(job.id);
  await assert.rejects(old.putJob({ ...job, status: 'running', startedAt: 1 }), { code: 'stale_generation' });
  await assert.rejects(old.insertLease({ id: leaseIdFor(job.id), jobId: job.id, owner: 'own_a', provider: 'fixture', externalId: null, status: 'creating', control: 'model', createdAt: 0, expiresAt: 1, releasedAt: null, cleanupError: null, cleanupAttempts: 0 }), { code: 'stale_generation' });
  assert.deepEqual(w.sqlite.prepare('SELECT status,record,lease_id FROM computer_jobs WHERE id=?').get(job.id), snapshot);
  assert.equal(w.sqlite.prepare('SELECT COUNT(*) AS n FROM computer_leases').get()!.n, 0);
  await a.store.release(newer!);
  const both = [instance(w), instance(w)];
  await Promise.all(both.map(item => item.orchestrator.reconcile()));
  await Promise.all(both.flatMap(item => item.work));
  assert.equal((await b.orchestrator.get('own_a', job.id)).status, 'done');
  assert.equal(w.fixture.created.length, 1, 'two reconcilers, one run');
  assert.equal(w.fixture.alive().length, 0);
});

test('reconciliation: an orphan VM is destroyed, a live job\'s VM is not, and a failed cleanup stays visible until it succeeds', async () => {
  const w = world({ products: PRODUCTS, failDestroy: 1 }), a = instance(w, [(_: unknown, c: { jobId: string }) => [fnCall('create_sandbox_vm', { job_id: c.jobId })], (_: unknown, c: { jobId: string; leaseId: string }) => [fnCall('run_computer_task', { job_id: c.jobId, lease_id: c.leaseId, instruction: 'Look' })]], { hangAt: 3 });
  const { job } = await a.orchestrator.submit('own_a', task());
  void a.orchestrator.run(job.id);
  while (w.fixture.alive().length === 0) await new Promise(resolve => setTimeout(resolve, 5));
  const orphan = (await w.fixture.create({ leaseId: 'lease_unknown', ttlMs: 1000, screen: { width: 1024, height: 768 }, startUrl: START }, new AbortController().signal)).externalId;
  const b = instance(w), first = await b.orchestrator.reconcile();
  assert.deepEqual(first, { destroyed: [], failed: [orphan] }, 'the provider failed once; the live VM was not touched');
  assert.equal(w.fixture.alive().length, 2);
  assert.deepEqual(await b.orchestrator.reconcile(), { destroyed: [orphan], failed: [] });
  assert.equal(w.fixture.alive().length, 1);
  assert.equal((await b.orchestrator.get('own_a', job.id)).status, 'running');
  await b.orchestrator.cancel('own_a', job.id);
  while (w.fixture.alive().length) await new Promise(resolve => setTimeout(resolve, 5));
});

test('a signed POST is accepted once; GETs and unsigned requests claim nothing; the wire format is the Site\'s', async () => {
  const w = world(), a = instance(w);
  const service = createService({ orchestrator: a.orchestrator, secret: SECRET, background: job => { a.work.push(job); } });
  const handle = onceOnly({ secret: SECRET, service, claimSignature: a.store.claimSignature });
  const owner = await ownerRef(SECRET, 'owner-1');
  const signed = async (method: string, path: string, data?: unknown, at = Date.now()) => { const body = data === undefined ? '' : JSON.stringify(data), timestamp = String(at); return new Request(`http://executor${path}`, { method, headers: { 'content-type': 'application/json', 'x-oron-timestamp': timestamp, 'x-oron-signature': await sign(SECRET, timestamp, method, path, body) }, ...(body ? { body } : {}) }); };
  const submit = await signed('POST', '/jobs', { owner, input: task('once-only-key-1') });
  const replay = submit.clone();
  const accepted = await handle(submit);
  assert.equal(accepted.status, 202);
  const id = (await accepted.json() as { job: { id: string } }).job.id;
  const again = await handle(replay);
  assert.deepEqual([again.status, await again.json()], [401, { error: 'Unauthorized.', code: 'unauthenticated' }]);
  // The Site's own retry signs a new timestamp and is a repeat of the same job.
  const retry = await handle(await signed('POST', '/jobs', { owner, input: task('once-only-key-1') }, Date.now() + 1));
  assert.deepEqual([retry.status, (await retry.json() as { job: { id: string } }).job.id], [200, id]);
  await Promise.all(a.work);
  for (let poll = 0; poll < 3; poll++) assert.equal((await handle(await signed('GET', `/job?id=${id}&owner=${owner}`, undefined, 1_700_000_000_000 + 0 * poll).then(request => new Request(request, { headers: request.headers }))) ).status, 401, 'an old GET is refused by the window, not by replay');
  const poll = await signed('GET', `/job?id=${id}&owner=${owner}`);
  assert.equal((await handle(poll.clone())).status, 200);
  assert.equal((await handle(poll)).status, 200, 'a GET may be repeated');
  const claimed = () => (w.sqlite.prepare('SELECT COUNT(*) AS n FROM computer_replay').get() as { n: number }).n;
  const count = claimed();
  for (const bad of [new Request('http://executor/jobs', { method: 'POST', body: '{}' }), new Request('http://executor/cancel', { method: 'POST', headers: { 'x-oron-timestamp': String(Date.now()), 'x-oron-signature': 'f'.repeat(64) }, body: '{}' })]) assert.equal((await handle(bad)).status, 401);
  assert.equal(claimed(), count, 'nothing unauthenticated is stored');
  assert.equal((await handle(new Request('http://executor/jobs', { method: 'POST', body: 'x'.repeat(16_001) }))).status, 413);
  assert.equal((await handle(new Request('http://executor/health'))).status, 200);
  // Another owner's reference cannot read the job.
  const stranger = await ownerRef(SECRET, 'owner-2');
  assert.equal((await handle(await signed('GET', `/job?id=${id}&owner=${stranger}`))).status, 404);
});

test('approved configuration only, and the executor\'s own database', () => {
  const ok = { ORON_COMPUTER_EXECUTOR: 'vercel', COMPUTER_EXECUTOR_SECRET: SECRET, OPENAI_API_KEY: 'synthetic', OPENAI_COMPUTER_MODEL: 'synthetic-model', COMPUTER_ALLOWED_HOSTS: 'shop.example', E2B_API_KEY: 'synthetic', ORON_COMPUTER_STORE_URL: 'libsql://oron-computer.invalid', ORON_COMPUTER_STORE_TOKEN: 'synthetic-store-token-0123456789abcdef' };
  assert.equal(executorConfig(ok)?.provider, 'e2b');
  for (const change of [{ ORON_COMPUTER_EXECUTOR: undefined }, { ORON_COMPUTER_EXECUTOR: 'on' }, { COMPUTER_EXECUTOR_SECRET: 'short' }, { OPENAI_API_KEY: undefined }, { OPENAI_COMPUTER_MODEL: undefined }, { COMPUTER_ALLOWED_HOSTS: ' ' }, { E2B_API_KEY: undefined }, { COMPUTER_PROVIDER: 'other' }, { COMPUTER_ASSET_HOSTS: '{' },
    { ORON_COMPUTER_STORE_URL: undefined }, { ORON_COMPUTER_STORE_TOKEN: 'short' }, { ORON_COMPUTER_STORE_URL: 'http://oron-computer.invalid' }, { ORON_PERSISTENCE_DATABASE_URL: 'https://oron-computer.invalid/' }, { ORON_PERSISTENCE_DATABASE_TOKEN: ok.ORON_COMPUTER_STORE_TOKEN },
    { COMPUTER_PROVIDER: 'fixture' }, { COMPUTER_PROVIDER: 'fixture', ORON_COMPUTER_FIXTURE_VM: 'http://127.0.0.1:1' }, { COMPUTER_PROVIDER: 'fixture', ORON_COMPUTER_FIXTURE: '1', ORON_COMPUTER_FIXTURE_VM: 'http://127.0.0.1:1', VERCEL_ENV: 'production' }]) assert.equal(executorConfig({ ...ok, ...change }), null, JSON.stringify(change));
  assert.equal(executorConfig({ ...ok, COMPUTER_PROVIDER: 'fixture', ORON_COMPUTER_FIXTURE: '1', ORON_COMPUTER_FIXTURE_VM: 'http://127.0.0.1:1' })?.provider, 'fixture');
  assert.ok(storeConfig(ok));
});
