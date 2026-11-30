import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium, type Browser, type BrowserServer } from 'playwright';
import { playwrightProvider, type PlaywrightRuntime } from './playwright-provider.ts';
import { configuredPlaywrightRuntime } from './playwright-runtime.ts';
import { DEFAULT_LIMITS, type ListedSandbox } from '../site/lib/oron/computer/contracts.ts';
import { memoryJobStore } from '../site/lib/oron/computer/memory-store.ts';
import { createOrchestrator } from '../site/lib/oron/computer/orchestrator.ts';
import { createProviderRegistry } from '../site/lib/oron/computer/registry.ts';
import { createResponsesClient } from '../site/lib/oron/computer/responses-loop.ts';
import { createService } from '../site/lib/oron/computer/service.ts';
import { computerApi } from '../site/lib/oron/computer/site-api.ts';
import { computerCall, happyScript, report, scriptedOpenAI } from '../site/tests/computer-harness.mjs';

test('Chromium observes and follows an exact link, blocks stale targets and redirects, and releases the browser', async t => {
  const calls: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? '/';
    calls.push(`${request.method} ${path}`);
    response.setHeader('content-type', 'text/html');
    if (path === '/redirect') { response.writeHead(302, { location: '/forbidden' }).end(); return; }
    if (path === '/product') { response.end('<h1>Fixture towel</h1>'); return; }
    response.end(`<!doctype html>
      <a style="position:absolute;left:20px;top:20px;width:200px;height:35px" href="/product" onclick="fetch('/write',{method:'POST'})">Towel</a>
      <a style="position:absolute;left:20px;top:85px;width:200px;height:35px" href="/redirect">Elsewhere</a>
      <button style="position:absolute;left:20px;top:150px">Basket</button>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const leases = new Map<string, { leaseId: string; server: BrowserServer }>();
  const runtime: PlaywrightRuntime = {
    async create(spec) {
      assert.equal(spec.origin, origin);
      const browser = await chromium.launchServer();
      leases.set('fixture', { leaseId: spec.leaseId, server: browser });
      return { id: 'fixture', endpoint: browser.wsEndpoint() };
    },
    async destroy(id) {
      const record = leases.get(id);
      if (record) await record.server.close();
      leases.delete(id);
    },
    async list() {
      return Array.from(leases, ([externalId, { leaseId }]): ListedSandbox => ({ externalId, leaseId, startedAt: null }));
    },
  };
  t.after(async () => { await runtime.destroy('fixture', new AbortController().signal); });
  let browser!: Browser;
  const provider = playwrightProvider({ runtime, connect: async endpoint => browser = await chromium.connect(endpoint) });
  const signal = new AbortController().signal;
  const spec = { leaseId: 'lease_fixture', ttlMs: 30_000, startUrl: origin + '/', screen: { width: 1024, height: 768 } };
  const driver = await provider.create(spec, signal);
  assert.ok(driver.guard);
  const guard = driver.guard;
  const page = browser.contexts()[0].pages()[0];
  const action = { type: 'click', x: 30, y: 30 } as const;
  assert.deepEqual(await guard.hitTest(action, signal), { kind: 'other' }, 'click needs a screenshot');
  assert.ok((await driver.screenshot(signal)).byteLength > 100);
  assert.deepEqual(await guard.hitTest({ x: 30, y: 155 }, signal), { kind: 'control' });
  assert.deepEqual(await guard.hitTest(action, signal), { kind: 'link', href: origin + '/product' });
  await page.locator('a').first().evaluate(link => link.setAttribute('href', '/changed'));
  await assert.rejects(driver.act(action, signal), /link changed/);
  await page.locator('a').first().evaluate(link => link.setAttribute('href', '/product'));
  await driver.screenshot(signal);
  const redirect = { type: 'click', x: 30, y: 95 } as const;
  assert.equal((await guard.hitTest(redirect, signal)).kind, 'link');
  await assert.rejects(driver.act(redirect, signal));
  assert.ok(!calls.includes('GET /forbidden'), 'redirect was not followed');
  await provider.destroy(driver.externalId, signal);
  assert.equal((await provider.list(signal)).length, 0);

  const second = await provider.create(spec, signal);
  await second.screenshot(signal);
  assert.equal((await second.guard?.hitTest(action, signal))?.kind, 'link');
  await second.act(action, signal);
  assert.equal(await second.guard?.location(signal), origin + '/product');
  assert.ok(!calls.includes('POST /write'), 'no page click handler ran');
  await provider.destroy(second.externalId, signal);
  assert.deepEqual(await provider.list(signal), []);

  const work: Promise<unknown>[] = [];
  const script = scriptedOpenAI(happyScript([
    [computerCall([{ type: 'screenshot' }])],
    [computerCall([{ ...action, button: 'left' }])],
    [report([{ url: origin + '/product', title: 'Fixture towel', price: '£4.00' }])],
  ]));
  const orchestrator = createOrchestrator({
    store: memoryJobStore(), registry: createProviderRegistry([provider]), provider: provider.id,
    policy: { limits: DEFAULT_LIMITS, hosts: ['127.0.0.1'], allowHttpHosts: [new URL(origin).host] },
    client: createResponsesClient({
      apiKey: 'fixture-key', model: 'fixture-model', fetcher: script.fetcher as typeof fetch,
      timeoutMs: 1_000, requestBytes: 3_500_000, responseBytes: 400_000,
    }),
  });
  const secret = 'fixture-signed-request-secret-0001';
  const service = createService({ secret, orchestrator, background: pending => { work.push(pending); } });
  const api = computerApi({ COMPUTER_EXECUTOR: 'on', COMPUTER_EXECUTOR_SECRET: secret, COMPUTER_EXECUTOR_URL: 'https://executor.example' }, {
    fetcher: (url, init) => service(new Request(url, init)),
  });
  const started = await api.start('owner', { startUrl: spec.startUrl, instruction: 'Find a fixture towel.', kind: 'shopping_discovery', key: 'fixture-key' });
  await Promise.all(work);
  const job = await api.get('owner', started.id);
  assert.equal(job.status, 'done');
  assert.equal(job.result?.leads[0].observed, true);
  assert.equal(job.cleanup.status, 'released');
  await assert.rejects(api.get('other-owner', started.id), /not found/);
  assert.deepEqual(await provider.list(signal), []);
});

test('isolation runtime rejects a different browser host and requires confirmed removal', async () => {
  const signal = new AbortController().signal;
  const calls: string[] = [];
  const runtime = configuredPlaywrightRuntime('https://worker.example', 'x'.repeat(32), async (url, init) => {
    calls.push(`${init?.method} ${url}`);
    if (init?.method === 'POST') return Response.json({ id: 'lease1', endpoint: 'wss://elsewhere.example/socket' });
    return new Response(null, { status: calls.length === 2 ? 202 : 404 });
  });
  await assert.rejects(runtime.create({ leaseId: 'lease1', ttlMs: 1000, origin: 'https://shop.example' }, signal), { externalId: 'lease1' });
  await assert.rejects(runtime.destroy('lease1', signal), /did not confirm removal/);
  await runtime.destroy('lease1', signal);
  assert.equal(calls.length, 3);
});
