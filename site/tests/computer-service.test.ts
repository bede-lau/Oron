import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_LIMITS } from '../lib/oron/computer/contracts.ts';
import { fixtureProvider } from '../lib/oron/computer/adapters/fixture-provider.ts';
import { memoryJobStore } from '../lib/oron/computer/memory-store.ts';
import { createOrchestrator } from '../lib/oron/computer/orchestrator.ts';
import { createProviderRegistry } from '../lib/oron/computer/registry.ts';
import { createResponsesClient } from '../lib/oron/computer/responses-loop.ts';
import { createService } from '../lib/oron/computer/service.ts';
import { asksForCloudComputer, computerApi, computerConfig, discoveryInstruction, discoveryQuery, handoffLeads, stripCloudComputerPhrase } from '../lib/oron/computer/site-api.ts';
import { ownerRef, sign } from '../lib/oron/computer/wire.ts';
import { e2bProvider, type Desktop, type DesktopSdk } from '../../computer-executor/e2b-provider.ts';
import { gateRules } from '../../computer-executor/vm-files.ts';
import { ORIGIN, PRODUCTS, START, happyScript, scriptedOpenAI } from './computer-harness.mjs';
import type { ComputerReadReceipt } from '../lib/oron/computer/verification.ts';
import { normalizeModelReply } from '../lib/oron/format.ts';
import { computerReadTask, telegramComputerReadTask } from '../lib/oron/computer/chat.ts';
import type { ShopMerchant } from '../lib/oron/shopping.ts';

test('owner chat starts a public read only with one explicit HTTPS link without session data', () => {
  const merchant = {} as ShopMerchant;
  const valid = 'Use the cloud computer to read the main heading at https://www.iana.org/domains/reserved';
  assert.equal(asksForCloudComputer(valid), true);
  assert.deepEqual(computerReadTask(valid, merchant), {
    siteName: 'www.iana.org', instruction: 'read the main heading at https://www.iana.org/domains/reserved',
    startUrl: 'https://www.iana.org/domains/reserved', kind: 'general',
  });
  for (const address of ['http://www.iana.org/', 'https://name:password@www.iana.org/', 'https://www.iana.org/?session=1',
    'https://www.iana.org/#account', 'https://www.iana.org/ https://example.com/']) {
    assert.equal(computerReadTask(`Use the cloud computer to read ${address}`, merchant), null, address);
  }
});

test('public browser reads separate sentence punctuation from the exact page in web and Telegram', () => {
  const merchant = {} as ShopMerchant;
  const prose = 'Use the cloud browser to read https://www.iana.org/help/example-domains. What are example domains for?';
  const exact = 'https://www.iana.org/help/example-domains';
  for (const task of [computerReadTask(prose, merchant), telegramComputerReadTask(prose)]) {
    assert.equal(task?.startUrl, exact);
    assert.equal(task?.instruction, `read <${exact}>. What are example domains for?`);
  }
  const marked = `Use the cloud browser to inspect <${exact}.> and report its heading.`;
  assert.equal(computerReadTask(marked, merchant)?.startUrl, exact + '.');
  assert.equal(telegramComputerReadTask(marked)?.startUrl, exact + '.');
  assert.equal(telegramComputerReadTask(`Use the cloud browser to read ${exact}?session=value.`), null);
  assert.equal(telegramComputerReadTask(`Use the cloud browser to read ${exact}#section.`), null);
  assert.equal(computerReadTask(`Use the cloud browser to read ${exact}. And https://example.com/.`, merchant), null);
});

/* Offline: Site entry point -> signed request -> service -> orchestrator -> scripted model -> fixture provider. */
const SECRET = 'test-secret-test-secret-test-secret-0001';
const ENV = { COMPUTER_EXECUTOR: 'on', COMPUTER_EXECUTOR_URL: 'https://executor.internal', COMPUTER_EXECUTOR_SECRET: SECRET };
function stack(steps = happyScript(), extra: Partial<Parameters<typeof computerApi>[1]> = {}) {
  const openai = scriptedOpenAI(steps), fixture = fixtureProvider({ products: PRODUCTS }), work: Promise<unknown>[] = [], seen: { text(): Promise<string> }[] = [];
  const orchestrator = createOrchestrator({ store: memoryJobStore(), registry: createProviderRegistry([fixture]), provider: 'fixture', policy: { limits: DEFAULT_LIMITS, hosts: ['shop.example'] }, client: createResponsesClient({ apiKey: 'model-key', model: 'm', fetcher: openai.fetcher as typeof fetch, timeoutMs: 1000, requestBytes: 3_500_000, responseBytes: 400_000 }) });
  const service = createService({ orchestrator, secret: SECRET, background: job => { work.push(job); } });
  const fetcher = (async (url: string, init: RequestInit) => { const request = new Request(url, init); seen.push(request.clone() as never); return service(request as never); }) as typeof fetch;
  const api = computerApi(ENV, { fetcher, ...extra });
  const post = (action: string, body: unknown, owner = 'owner-1') => api.ownerRequest(owner, new Request(`https://oron.test/api/computer/${action}`, { method: 'POST', body: JSON.stringify(body) }), action);
  const read = (action: string, owner = 'owner-1') => api.ownerRequest(owner, new Request(`https://oron.test/api/computer/${action}`), action.split('?')[0]);
  return { api, service, fixture, work, seen, post, read, openai };
}

test('a Telegram public read signs and dispatches the exact address from a sentence', async () => {
  const s = stack();
  const exact = ORIGIN + '/shop-fixture/';
  const task = telegramComputerReadTask(`Use the cloud browser to read ${exact}. What is the main heading?`);
  assert.ok(task);
  const inputs = { kind: task.kind, startUrl: task.startUrl, instruction: task.instruction, key: 'telegram-public-read' };
  const job = await s.api.start('telegram-owner', inputs);
  await Promise.all(s.work);
  assert.match(job.id, /^cj_/);
  assert.equal(s.seen.length, 1);
  const sent = JSON.parse(await s.seen[0].text());
  assert.equal(sent.input.startUrl, exact);
  assert.equal(sent.input.instruction, `read <${exact}>. What is the main heading?`);
});

test('independent verification checks the visited product once and preserves the first owner receipt', async () => {
  let reads = 0;
  const receipts = new Map<string, ComputerReadReceipt>();
  const url = ORIGIN + PRODUCTS[0].path;
  const s = stack(happyScript(), {
    async readProduct(_owner, _site, address) {
      reads++;
      assert.equal(address, url);
      return { observedUrl: address, offer: { url, itemId: 'B0FIXCT2PK', title: PRODUCTS[0].title, price: { amount: 9.50, currency: 'GBP' },
        options: [], selected: [], priceSource: 'page_slot', checkedAt: 1200 } };
    },
    async readReceipt(owner, id) { return receipts.get(owner + id) ?? null; },
    async saveReceipt(owner, receipt) { receipts.set(owner + receipt.jobId, receipt); return receipt; },
  });
  const startInput = { instruction: 'Find a cotton bath towel', startUrl: START, kind: 'shopping_discovery', key: 'receipt-fixture-key' };
  const start = await s.post('start', startInput) as { job: { id: string } };
  await Promise.all(s.work);
  const id = start.job.id;
  await assert.rejects(s.post('verify-read', { id }, 'owner-2'), /not found/);
  assert.equal(reads, 0);
  const first = await s.post('verify-read', { id }) as { receipt: ComputerReadReceipt };
  assert.deepEqual(first.receipt.checks, [{ state: 'verified', url, title: PRODUCTS[0].title, price: { amount: 9.50, currency: 'GBP' }, selected: [], checkedAt: 1200 }]);
  assert.deepEqual(await s.post('verify-read', { id }), first);
  assert.equal(reads, 1);

  const disabled = computerApi({ ...ENV, COMPUTER_EXECUTOR: 'off' }, { fetcher: async () => { throw new Error('Feature off reached the executor'); } });
  await assert.rejects(disabled.start('owner-1', { startUrl: START, instruction: 'Look', kind: 'shopping_discovery' }), /switched off/);
  await assert.rejects(disabled.ownerRequest('owner-1', new Request('https://oron.test/verify-read', { method: 'POST', body: JSON.stringify({ id }) }), 'verify-read'), /switched off/);
  assert.equal(normalizeModelReply({ summary: 'Result', sections: [], sources: [], followUp: null, computerJobId: id }).computerJobId, undefined);
});

test('owner entry point: start, poll to done, cleanup visible, nothing private in the view', async () => {
  const s = stack();
  const started = await s.post('start', { instruction: 'Find a cotton bath towel', startUrl: START, kind: 'shopping_discovery', key: 'start-key-0001', provider: 'other', ttl: 9 }) as { job: { id: string; status: string } };
  assert.match(started.job.id, /^cj_/);
  await Promise.all(s.work);
  const { job } = await s.read(`job?id=${started.job.id}`) as { job: Parameters<typeof handoffLeads>[0] };
  assert.equal(job.status, 'done'); assert.deepEqual(job.cleanup, { status: 'released', error: null, verified: true });
  assert.deepEqual(handoffLeads(job).map(lead => lead.url), [`${ORIGIN}${PRODUCTS[0].path}`]);
  const view = JSON.stringify(job);
  for (const hidden of ['owner-1', 'own_', 'fx_1', 'start-key-0001', SECRET]) assert.ok(!view.includes(hidden), hidden);
  // The same key returns the same job and creates nothing new.
  const again = await s.post('start', { instruction: 'Find a cotton bath towel', startUrl: START, kind: 'shopping_discovery', key: 'start-key-0001' }) as { job: { id: string } };
  assert.equal(again.job.id, started.job.id); assert.equal(s.fixture.created.length, 1);
  // The owner id never crosses to the service, and the forwarded body holds only the allowed fields.
  const sent = await s.seen[0].text();
  assert.ok(!sent.includes('owner-1')); assert.deepEqual(Object.keys(JSON.parse(sent).input).sort(), ['instruction', 'key', 'kind', 'startUrl']);
  // Another owner cannot see or cancel it.
  await assert.rejects(s.read(`job?id=${started.job.id}`, 'owner-2'), /not found/);
  await assert.rejects(s.post('cancel', { id: started.job.id }, 'owner-2'), /not found/);
  assert.deepEqual((await s.read('jobs', 'owner-2') as { jobs: unknown[] }).jobs, []);
  await assert.rejects(s.post('start', { instruction: 'x', startUrl: 'https://evil.example/' }), /not on the list/);
  await assert.rejects(s.post('shell', {}), /not found/);
});

test('service refuses unsigned, stale, tampered and oversized requests', async () => {
  const s = stack(), owner = await ownerRef(SECRET, 'owner-1'), now = String(Date.now());
  const body = JSON.stringify({ owner, input: { instruction: 'x', startUrl: START } });
  const send = (headers: Record<string, string>, payload = body) => s.service(new Request('https://executor.internal/jobs', { method: 'POST', headers, body: payload }));
  assert.equal((await send({})).status, 401);
  assert.equal((await send({ 'x-oron-timestamp': now, 'x-oron-signature': await sign('wrong-secret-wrong-secret-wrong-secret-1', now, 'POST', '/jobs', body) })).status, 401);
  const old = String(Date.now() - 10 * 60_000);
  assert.equal((await send({ 'x-oron-timestamp': old, 'x-oron-signature': await sign(SECRET, old, 'POST', '/jobs', body) })).status, 401);
  assert.equal((await send({ 'x-oron-timestamp': now, 'x-oron-signature': await sign(SECRET, now, 'POST', '/jobs', body) }, body.replace('"x"', '"y"'))).status, 401);
  assert.equal((await send({ 'x-oron-timestamp': now, 'x-oron-signature': 'x' }, 'a'.repeat(9000))).status, 413);
  assert.equal((await s.service(new Request('https://executor.internal/jobs?owner=' + owner))).status, 401);
  assert.equal(s.fixture.created.length, 0);
});

test('feature gate: off unless on, with a safe service address and a real secret; explicit phrase only', async () => {
  for (const env of [{}, { ...ENV, COMPUTER_EXECUTOR: 'off' }, { ...ENV, COMPUTER_EXECUTOR: undefined }, { ...ENV, COMPUTER_EXECUTOR_SECRET: 'short' }, { ...ENV, COMPUTER_EXECUTOR_URL: 'http://executor.internal' }, { ...ENV, COMPUTER_EXECUTOR_URL: 'https://u:p@executor.internal' }, { ...ENV, COMPUTER_EXECUTOR_URL: '' }]) {
    assert.equal(computerConfig(env), null);
    let called = 0; const api = computerApi(env, { fetcher: (async () => { called++; return new Response('{}'); }) as typeof fetch });
    assert.deepEqual(await api.ownerRequest('o', new Request('https://oron.test/api/computer/status'), 'status'), { enabled: false });
    await assert.rejects(api.start('o', { instruction: 'x', startUrl: START, kind: 'general' }), /switched off/);
    assert.equal(called, 0);
  }
  assert.ok(computerConfig({ ...ENV, COMPUTER_EXECUTOR_URL: 'http://127.0.0.1:8787' }));
  for (const text of ['Use the cloud computer to find cheap cotton bath towels on Amazon', 'find towels on Temu using your cloud browser']) assert.ok(asksForCloudComputer(text), text);
  for (const text of ['Buy cheap cotton bath towels from Amazon', 'What is cloud computing?', 'Is my computer in the cloud?', 'Compare Gmail and Outlook']) assert.ok(!asksForCloudComputer(text), text);
  assert.equal(stripCloudComputerPhrase('Use the cloud computer to find cheap cotton bath towels on Amazon'), 'find cheap cotton bath towels on Amazon');
  // A failing or hostile service never leaks its body to the owner.
  const api = computerApi(ENV, { fetcher: (async () => new Response('stack trace with sk-secret', { status: 500 })) as typeof fetch });
  await assert.rejects(api.start('o', { instruction: 'x', startUrl: START, kind: 'general' }), (error: Error) => !error.message.includes('sk-secret'));
});

test('explicit phrases only: natural VM and sandbox wording, never ordinary chat', () => {
  for (const text of ['Use a cloud VM to find cheap cotton bath towels on Amazon', 'find cotton towels on Amazon in a sandbox', 'Spin up a sandbox VM and look for cotton bath towels on Temu', 'buy a kettle from Amazon using a remote browser', 'Launch a virtual machine to shop for towels on Amazon', 'shop for towels on Amazon with a disposable desktop'])
    assert.ok(asksForCloudComputer(text), text);
  for (const text of ['What is a cloud VM?', 'How do I use a sandbox in Python?', 'Buy a sandbox for the kids from Amazon', 'Compare cloud storage plans', 'Should I use a VM for this course?', 'Buy cheap towels from Amazon', 'My computer is slow', 'Book a meeting about the cloud migration', 'Find a vm tutorial'])
    assert.ok(!asksForCloudComputer(text), text);
  assert.equal(stripCloudComputerPhrase('find cotton towels on Amazon in a sandbox'), 'find cotton towels on Amazon');
  assert.equal(discoveryQuery(discoveryInstruction('cotton bath towel')), 'cotton bath towel');
});

test('verify: only opened, on-site leads of a finished shopping search go to Shopping', async () => {
  const sent: { query: string; site: string; urls: string[] }[] = [];
  const s = stack();
  const api = computerApi(ENV, { fetcher: ((url: string, init: RequestInit) => s.service(new Request(url, init) as never)) as typeof fetch, verifyLeads: async (_owner, input) => { sent.push(input); return { sessionId: 'shop_1', results: input.urls.map(url => ({ url, ok: true, note: '' })) }; } });
  const call = (action: string, body: unknown, owner = 'owner-1') => api.ownerRequest(owner, new Request(`https://oron.test/api/computer/${action}`, { method: 'POST', body: JSON.stringify(body) }), action);
  const { job } = await call('start', { instruction: discoveryInstruction('cotton bath towel'), startUrl: START, kind: 'shopping_discovery' }) as { job: { id: string } };
  await Promise.all(s.work);
  await assert.rejects(call('verify', { id: job.id }, 'owner-2'), /not found/);
  assert.deepEqual(await call('verify', { id: job.id }), { sessionId: 'shop_1', results: [{ url: `${ORIGIN}${PRODUCTS[0].path}`, ok: true, note: '' }] });
  assert.deepEqual(sent, [{ query: 'cotton bath towel', site: 'shop.example', urls: [`${ORIGIN}${PRODUCTS[0].path}`] }]);
});

test('store is bounded and a request key names one task', async () => {
  let clock = 1_000;
  const store = memoryJobStore({ maxJobs: 3, retentionMs: 1_000, now: () => clock });
  const job = (id: string, status: 'done' | 'running', at: number) => ({ id, owner: 'o', key: id, provider: 'fixture', input: { instruction: 'x', startUrl: START, allowedHosts: ['shop.example'], kind: 'general' as const }, status, createdAt: at, startedAt: at, finishedAt: status === 'done' ? at : null, cancelRequested: false, result: null, error: null, usage: { outerTurns: 0, computerTurns: 0, actions: 0, screenshotBytes: 0, toolErrors: 0 }, leaseId: null });
  await store.putJob(job('a', 'done', 1)); await store.putJob(job('b', 'running', 2)); await store.putJob(job('c', 'done', 3));
  await store.putJob(job('d', 'done', 4));
  assert.equal(await store.getJob('a'), null, 'the oldest finished job is evicted first'); assert.ok(await store.getJob('b'));
  // A finished job whose sandbox is not confirmed gone is never forgotten.
  await store.putJob({ ...job('c', 'done', 3), leaseId: 'lease_c' });
  await store.insertLease({ id: 'lease_c', jobId: 'c', owner: 'o', provider: 'fixture', externalId: 'fx_9', status: 'cleanup_failed', control: 'model', createdAt: 0, expiresAt: 0, releasedAt: null, cleanupError: 'x', cleanupAttempts: 1 });
  await store.putJob(job('e', 'running', 5));
  assert.ok(await store.getJob('c')); assert.equal(await store.getJob('d'), null);
  await assert.rejects(store.putJob(job('f', 'running', 6)), /too many tasks/);
  clock = 10_000; await store.putJob({ ...job('b', 'done', 2) }); await store.putJob({ ...job('e', 'done', 5) });
  await store.putJob(job('g', 'running', 7));
  assert.equal(await store.getJob('b'), null, 'finished jobs past retention are dropped');
  const s = stack();
  const first = await s.post('start', { instruction: 'towels', startUrl: START, key: 'same-key-0001' }) as { job: { id: string } };
  await assert.rejects(s.post('start', { instruction: 'kettles', startUrl: START, key: 'same-key-0001' }), /different task/);
  assert.equal(((await s.post('start', { instruction: 'towels', startUrl: START, key: 'same-key-0001' })) as { job: { id: string } }).job.id, first.job.id);
});

/* E2B adapter against an SDK stand-in. This proves the adapter's calls and failure handling, not a real E2B sandbox. */
const GOOD_GATE = JSON.stringify({ sets: ['gate'], read: [3], write: [1], form: [1], offsite: [1], offsiteData: [1], asset: [1] });
function fakeSdk(options: { gate?: string; createFails?: boolean; hit?: string; pages?: string[]; keepAlive?: boolean } = {}) {
  const calls: string[] = [], launch: string[] = [], created: Record<string, unknown>[] = [], alive = new Map<string, Record<string, string>>(), files = new Map<string, string>();
  class SandboxNotFoundError extends Error {}
  const sdk: DesktopSdk = { SandboxNotFoundError, Sandbox: {
    async create(opts) {
      if (options.createFails) throw new Error('quota');
      created.push(opts); const sandboxId = `sbx_${created.length}`; alive.set(sandboxId, opts.metadata as Record<string, string>);
      const desktop: Desktop = {
        sandboxId, display: ':0', async screenshot() { return new Uint8Array([1, 2, 3]); },
        async leftClick(x, y) { calls.push(`click ${x} ${y}`); }, async moveMouse(x, y) { calls.push(`move ${x} ${y}`); }, async scroll(direction, amount) { calls.push(`scroll ${direction} ${amount}`); },
        files: { async write(path, data) { files.set(path, data); } },
        commands: { async run(command) {
          calls.push(command.split(' --')[0]); if (command.includes('/launch.py ')) launch.push(command);
          if (command.includes('gatecheck')) return { exitCode: 0, stdout: options.gate ?? GOOD_GATE, stderr: '' };
          if (command.includes('cdp.py location')) return { exitCode: 0, stdout: JSON.stringify({ pages: options.pages ?? [START] }), stderr: '' };
          if (command.includes('cdp.py hit')) return { exitCode: 0, stdout: options.hit ?? '{"kind":"link","href":"https://shop.example/p/1"}', stderr: '' };
          return { exitCode: 0, stdout: '', stderr: '' };
        } },
      };
      return desktop;
    },
    async kill(id) { calls.push(`kill ${id}`); return !options.keepAlive && alive.delete(id); },
    async getInfo(id) { calls.push(`getInfo ${id}`); if (!alive.has(id)) throw new SandboxNotFoundError(); return {}; },
    list() { let done = false; return { get hasNext() { return !done; }, async nextItems() { done = true; return [...alive].map(([sandboxId, metadata]) => ({ sandboxId, metadata, startedAt: new Date(0) })); } }; },
  } };
  return { sdk, calls, launch, created, alive, files };
}
const spec = { leaseId: 'lease_cj_1', ttlMs: 420_000, screen: { width: 1024, height: 768 }, startUrl: START }, live = () => new AbortController().signal;

test('e2b adapter (SDK stand-in): scoped create, guarded driver, idempotent destroy, tagged list', async () => {
  const fake = fakeSdk(), provider = e2bProvider({ sdk: fake.sdk, apiKey: 'e2b-key', assetHosts: { 'shop.example': ['cdn.shop.example'] } });
  const driver = await provider.create(spec, live());
  const opts = fake.created[0];
  assert.deepEqual(opts.lifecycle, { onTimeout: 'kill', autoResume: false });
  assert.deepEqual(opts.network, { allowOut: ['shop.example', 'cdn.shop.example'], denyOut: ['0.0.0.0/0'], allowPublicTraffic: false });
  assert.deepEqual([opts.timeoutMs, opts.resolution, opts.metadata], [420_000, [1024, 768], { oron: 'oron-computer', oron_lease: 'lease_cj_1' }]);
  // The key goes to the SDK only: never into a file, a command or the VM environment.
  assert.ok(![...fake.files.values(), ...fake.calls].join('\n').includes('e2b-key'));
  assert.ok(fake.files.get('/home/user/oron/start-url.txt') === START);
  // The browser starts blank, the gate is verified, and only then is the store opened.
  const order = ['launch.py', 'cdp.py gatecheck https://shop.example', 'cdp.py navigate'].map(part => fake.calls.findIndex(call => call.includes(part)));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], String(order));
  assert.equal(fake.launch[0], 'python3 /home/user/oron/launch.py 1024 768');
  const launcher = fake.files.get('/home/user/oron/launch.py') ?? '';
  assert.match(launcher, /about:blank/);
  assert.match(launcher, /Extensions.loadUnpacked/);
  assert.doesNotMatch(launcher, /shop\.example/);
  assert.deepEqual(JSON.parse(fake.files.get('/home/user/oron/gate/rules.json') ?? '[]')[1].condition.requestDomains, ['cdn.shop.example']);
  assert.equal(await driver.guard?.location(live()), START);
  assert.deepEqual(await driver.guard?.hitTest({ x: 10.4, y: 20 }, live()), { kind: 'link', href: 'https://shop.example/p/1' });
  assert.equal(fake.calls.at(-1), 'python3 /home/user/oron/cdp.py hit 10 20 1024 768');
  await assert.rejects(driver.guard!.hitTest({ x: Number.NaN, y: 1 }, live()));
  await driver.act({ type: 'scroll', x: 5, y: 6, dx: 0, dy: 300 }, live()); await driver.act({ type: 'click', x: 7, y: 8 }, live());
  assert.deepEqual(fake.calls.slice(-3), ['move 5 6', 'scroll down 3', 'click 7 8']);
  assert.deepEqual(await provider.list(live()), [{ externalId: 'sbx_1', leaseId: 'lease_cj_1', startedAt: 0 }]);
  await provider.destroy('sbx_1', live()); await provider.destroy('sbx_1', live());
  assert.equal(fake.alive.size, 0);
  assert.deepEqual(fake.calls.slice(-4), ['kill sbx_1', 'getInfo sbx_1', 'kill sbx_1', 'getInfo sbx_1']);
  // Two open pages (a pop-up) are reported as out of scope, never as the first page.
  const popup = fakeSdk({ pages: [START, 'https://evil.example/'] });
  assert.match(await (await e2bProvider({ sdk: popup.sdk, apiKey: 'k' }).create(spec, live())).guard!.location(live()), /^about:blank/);
});

test('e2b adapter (SDK stand-in): an unverified gate fails closed and reports the sandbox for cleanup', async () => {
  for (const gate of [GOOD_GATE.replace('"write":[1]', '"write":[3]'), GOOD_GATE.replace('"offsite":[1]', '"offsite":[]'), GOOD_GATE.replace('["gate"]', '[]'), '{}']) {
    const fake = fakeSdk({ gate });
    await assert.rejects(e2bProvider({ sdk: fake.sdk, apiKey: 'k' }).create(spec, live()), (error: { name: string; externalId: string }) => error.name === 'SandboxCreateError' && error.externalId === 'sbx_1');
  }
  await assert.rejects(e2bProvider({ sdk: fakeSdk({ createFails: true }).sdk, apiKey: 'k' }).create(spec, live()), (error: { externalId: unknown }) => error.externalId === null);
  assert.throws(() => e2bProvider({ sdk: fakeSdk().sdk, apiKey: '' }));
  const rules = JSON.parse(gateRules('https://shop.example'));
  assert.equal(rules[0].action.type, 'block');
  assert.equal(rules.length, 2, 'no asset rule unless asset hosts are configured');
  assert.throws(() => gateRules('https://shop.example', ['*.evil', 'a b']));
  assert.ok(rules.slice(1).every((rule: { condition: { requestMethods: string[] } }) => rule.condition.requestMethods.every(method => ['get', 'head'].includes(method))));
  assert.equal(rules[1].condition.urlFilter, '|https://shop.example/');
  assert.throws(() => gateRules('http://shop.example')); assert.throws(() => gateRules('https://shop.example/path'));
});

test('e2b adapter does not declare cleanup when the provider still finds the VM', async () => {
  const fake = fakeSdk({ keepAlive: true });
  const provider = e2bProvider({ sdk: fake.sdk, apiKey: 'fixture' });
  const driver = await provider.create(spec, live());
  await assert.rejects(provider.destroy(driver.externalId, live()), /still reports the sandbox/);
  assert.equal(fake.alive.has(driver.externalId), true);
  assert.deepEqual(fake.calls.slice(-4), ['kill sbx_1', 'getInfo sbx_1', 'getInfo sbx_1', 'getInfo sbx_1']);
});

test('cancellation during allocation retains the returned sandbox ID for verified teardown', async () => {
  const fake = fakeSdk();
  const originalCreate = fake.sdk.Sandbox.create;
  const controller = new AbortController();
  fake.sdk.Sandbox.create = async options => {
    const desktop = await originalCreate(options);
    controller.abort();
    return desktop;
  };
  const provider = e2bProvider({ sdk: fake.sdk, apiKey: 'fixture' });
  await assert.rejects(provider.create(spec, controller.signal), (error: { name: string; externalId: string }) =>
    error.name === 'SandboxCreateError' && error.externalId === 'sbx_1');
  assert.equal(fake.launch.length, 0, 'cancellation stops before launching Chrome');
  await provider.destroy('sbx_1', live());
  assert.equal(fake.alive.size, 0);
});
