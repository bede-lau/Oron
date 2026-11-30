import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_LIMITS, ComputerError, type Limits, type SandboxProvider } from '../lib/oron/computer/contracts.ts';
import { fixtureProvider, FIXTURE_LAYOUT as L, type FixtureOptions } from '../lib/oron/computer/adapters/fixture-provider.ts';
import { memoryJobStore } from '../lib/oron/computer/memory-store.ts';
import { createOrchestrator } from '../lib/oron/computer/orchestrator.ts';
import { checkActions, cleanUrl, linkProblem, locationProblem, validateJobInput } from '../lib/oron/computer/policy.ts';
import { createProviderRegistry } from '../lib/oron/computer/registry.ts';
import { createResponsesClient, OUTER_TOOLS } from '../lib/oron/computer/responses-loop.ts';
import { ORIGIN, PRODUCTS, START, computerCall, fnCall, happyScript, report, say, scriptedOpenAI } from './computer-harness.mjs';

/* Offline: a scripted OpenAI-shaped endpoint and the fixture provider. Nothing here is a real cloud VM or a live model. */
type Step = Parameters<typeof scriptedOpenAI>[0];
function world(steps: Step, options: { fixture?: Partial<FixtureOptions>; limits?: Partial<Limits>; delayMs?: number; providers?: SandboxProvider[]; provider?: string } = {}) {
  const limits = { ...DEFAULT_LIMITS, ...options.limits }, openai = scriptedOpenAI(steps, { delayMs: options.delayMs });
  const fixture = fixtureProvider({ products: PRODUCTS, ...options.fixture }), store = memoryJobStore(), events: string[] = [];
  const orchestrator = createOrchestrator({
    store, registry: createProviderRegistry([fixture, ...(options.providers ?? [])]), provider: options.provider ?? 'fixture', policy: { limits, hosts: ['shop.example'] },
    client: createResponsesClient({ apiKey: 'test-key', model: 'test-computer-model', fetcher: openai.fetcher as typeof fetch, timeoutMs: limits.modelTimeoutMs, requestBytes: limits.requestBytes, responseBytes: limits.responseBytes }),
    onEvent: event => events.push(event.type),
  });
  const start = async (extra: Record<string, unknown> = {}) => (await orchestrator.submit('owner-1', { instruction: 'Find a cheap cotton bath towel', startUrl: START, kind: 'shopping_discovery', ...extra })).job;
  return { orchestrator, openai, fixture, store, events, start, limits };
}
const input = { instruction: 'x', startUrl: START, allowedHosts: ['shop.example'], kind: 'shopping_discovery' as const };
const inner = (...steps: unknown[]) => happyScript(steps as never);

test('acceptance: application -> three strict function tools -> built-in computer calls -> mock merchant -> cleanup', async () => {
  const script = happyScript();
  script[script.length - 2] = (_, context) => {
    assert.deepEqual(w.fixture.alive(), [], 'the VM is gone before the outer model sees the completed task');
    return [fnCall('destroy_sandbox_vm', { job_id: context.jobId, lease_id: context.leaseId })];
  };
  const w = world(script);
  const job = await w.orchestrator.run((await w.start()).id);
  assert.equal(job.status, 'done');
  assert.deepEqual(job.result?.leads, [{ title: PRODUCTS[0].title, price: '£9.50', url: `${ORIGIN}${PRODUCTS[0].path}`, allowed: true, observed: true }]);
  assert.equal(w.openai.remaining(), 0);
  const [outer, , first, second] = w.openai.requests.map(item => item.body);
  assert.equal(outer.model, 'test-computer-model');
  assert.deepEqual(outer.tools.map((tool: { name: string; strict: boolean; parameters: { additionalProperties: boolean } }) => [tool.name, tool.strict, tool.parameters.additionalProperties]), [['create_sandbox_vm', true, false], ['run_computer_task', true, false], ['destroy_sandbox_vm', true, false]]);
  assert.deepEqual(first.tools, [{ type: 'computer' }]);
  assert.equal(second.previous_response_id, 'resp_3');
  assert.equal(second.input[0].type, 'computer_call_output');
  assert.equal(second.input[0].output.type, 'computer_screenshot');
  assert.match(second.input[0].output.image_url, /^data:image\/png;base64,/);
  // No key, provider handle or owner id reaches a prompt; the model only sees the job and lease ids.
  const sent = JSON.stringify(w.openai.requests.map(item => item.body));
  for (const secret of ['test-key', 'fx_1', 'owner-1']) assert.ok(!sent.includes(secret), secret);
  assert.deepEqual([w.fixture.created.length, w.fixture.destroyed, w.fixture.alive()], [1, ['fx_1'], []]);
  assert.equal((await w.orchestrator.leaseFor(job))?.status, 'released');
  assert.ok(OUTER_TOOLS.length === 3);
});

test('policy: only scoped read-only actions exist', () => {
  for (const action of [{ type: 'type', text: 'towel' }, { type: 'keypress', keys: ['ENTER'] }, { type: 'keypress', keys: ['CTRL', 'L'] }, { type: 'drag', path: [[1, 1], [2, 2]] }, { type: 'double_click', x: 1, y: 1 }, { type: 'click', x: 1, y: 1, button: 'right' }, { type: 'click', x: 1, y: 1, keys: ['CTRL'] }, { type: 'click', x: 5000, y: 1 }, { type: 'exec', command: 'ls' }, { type: 'vnc' }])
    assert.equal(checkActions([action], DEFAULT_LIMITS, 0).ok, false, JSON.stringify(action));
  assert.equal(checkActions(Array(9).fill({ type: 'wait' }), DEFAULT_LIMITS, 0).ok, false);
  assert.equal(checkActions([{ type: 'wait' }], DEFAULT_LIMITS, DEFAULT_LIMITS.actions).ok, false);
  assert.equal(linkProblem(`${ORIGIN}/shop-fixture/p/B0FIXCT2PK`, input), null);
  for (const href of ['https://shop.example:8443/p/1', 'http://shop.example/p/1', 'https://evil.example/p/1', 'https://shop.example.evil.example/p', `${ORIGIN}/p/1?session=abc`, `${ORIGIN}/out?redirect=https://evil.example`, `${ORIGIN}/cart/add/1`, `${ORIGIN}/checkout`, `${ORIGIN}/login`, 'https://user:pw@shop.example/p/1', 'javascript:alert(1)'])
    assert.ok(linkProblem(href, input), href);
  assert.equal(locationProblem('https://evil.example/', input)?.blocker, 'off_scope');
  assert.equal(locationProblem(`${ORIGIN}/login`, input)?.blocker, 'login');
  assert.equal(locationProblem(`${ORIGIN}/checkout/pay`, input)?.blocker, 'payment');
  assert.equal(cleanUrl(`${ORIGIN}/p/1?colour=white&token=abc#x`), `${ORIGIN}/p/1?colour=white`);
  const config = { limits: DEFAULT_LIMITS, hosts: ['shop.example'] };
  for (const bad of [null, [], {}, { instruction: 'x' }, { instruction: 'x', startUrl: 'https://evil.example/' }, { instruction: 'x', startUrl: 'http://shop.example/' }, { instruction: 'x', startUrl: START, provider: 'e2b' }, { instruction: 'my password is hunter2', startUrl: START }, { instruction: 'card 4111 1111 1111 1111', startUrl: START }, { instruction: 'a'.repeat(1001), startUrl: START }, { instruction: 'x', startUrl: 'https://u:p@shop.example/' }, { instruction: 'x', startUrl: START, kind: 'purchase' }])
    assert.throws(() => validateJobInput(bad, config), ComputerError, JSON.stringify(bad)?.slice(0, 60));
});

for (const [name, point, reason] of [
  ['a hostile off-site link', L.external, /leaves the site/],
  ['a link with a session parameter', L.tracked, /session, credential or redirect/],
  ['a non-link area', { x: 20, y: 400 }, /not on a link/],
] as const) test(`safe clicks: ${name} is refused before any input is sent`, async () => {
  const w = world(inner([computerCall([{ type: 'click', x: point.x, y: point.y }])]));
  const job = await w.orchestrator.run((await w.start()).id);
  assert.equal(job.status, 'blocked'); assert.equal(job.result?.blocker, 'policy');
  assert.match(job.result?.observations.join(' ') ?? '', reason);
  assert.equal(job.usage.actions, 0);
  assert.deepEqual(w.fixture.alive(), []);
});

test('safe clicks: an add-to-basket or payment control is never pressed', async () => {
  for (const point of [L.addToBasket, L.payNow]) {
    let basket = -1;
    const w = world(inner([computerCall([{ type: 'click', x: L.firstResult.x, y: L.firstResult.y }])], (): unknown[] => { basket = w.fixture.describe('fx_1')?.basket ?? -1; return [computerCall([{ type: 'click', x: point.x, y: point.y }])]; }));
    const job = await w.orchestrator.run((await w.start()).id);
    assert.equal(job.status, 'blocked'); assert.match(job.result?.observations.join(' ') ?? '', /button, form field or other control/);
    assert.equal(basket, 0); assert.equal(job.usage.actions, 1, 'only the product link was clicked');
  }
});

test('a same-site link that redirects off-site stops the task and nothing more is captured', async () => {
  const w = world(inner([computerCall([{ type: 'click', x: L.redirect.x, y: L.redirect.y }, { type: 'click', x: L.firstResult.x, y: L.firstResult.y }])]));
  const job = await w.orchestrator.run((await w.start()).id);
  assert.equal(job.status, 'blocked'); assert.equal(job.result?.blocker, 'off_scope');
  assert.equal(job.usage.actions, 1); assert.equal(job.usage.screenshotBytes, 0);
});

test('sign-in page: stops as blocked without capturing it', async () => {
  const w = world(inner([computerCall([{ type: 'screenshot' }])], [computerCall([{ type: 'click', x: L.signIn.x, y: L.signIn.y }])]));
  const job = await w.orchestrator.run((await w.start()).id);
  assert.equal(job.status, 'blocked'); assert.equal(job.result?.blocker, 'policy', 'the sign-in link itself is refused');
  const w2 = world(inner([say(JSON.stringify({ status: 'blocked', blocker: 'challenge', summary: 'A verification page appeared.', items: [] }))]));
  const blocked = await w2.orchestrator.run((await w2.start()).id);
  assert.equal(blocked.status, 'blocked'); assert.equal(blocked.result?.blocker, 'challenge'); assert.deepEqual(w2.fixture.alive(), []);
});

test('fails closed without a page guard or when inspection fails', async () => {
  for (const fixture of [{ noGuard: true }, { guardFails: true }]) {
    const w = world(inner([computerCall([{ type: 'screenshot' }])]), { fixture });
    const job = await w.orchestrator.run((await w.start()).id);
    assert.equal(job.status, 'blocked'); assert.equal(job.result?.blocker, 'policy');
    assert.equal(job.usage.actions, 0); assert.equal(job.usage.screenshotBytes, 0); assert.deepEqual(w.fixture.alive(), []);
  }
});

test('pending safety check is never acknowledged', async () => {
  const w = world(inner([computerCall([{ type: 'click', x: L.firstResult.x, y: L.firstResult.y }], { pending_safety_checks: [{ id: 'sc_1', code: 'malicious_instructions' }] })]));
  const job = await w.orchestrator.run((await w.start()).id);
  assert.equal(job.status, 'blocked'); assert.equal(job.result?.blocker, 'safety_check'); assert.equal(job.usage.actions, 0);
  assert.ok(!JSON.stringify(w.openai.requests).includes('acknowledged_safety_checks'));
});

test('leads: unobserved, off-site and parameter-laden claims are marked, not trusted', async () => {
  const w = world(inner([report([{ title: 'Never opened', price: '£1', url: `${ORIGIN}/shop-fixture/p/B0FIXMF1PK?token=abc` }, { title: 'Elsewhere', price: '£1', url: 'https://evil.example/p' }, { title: 'bad', price: '', url: 'not a url' }])]));
  const job = await w.orchestrator.run((await w.start()).id);
  assert.deepEqual(job.result?.leads.map(lead => [lead.url, lead.allowed, lead.observed]), [[`${ORIGIN}/shop-fixture/p/B0FIXMF1PK`, true, false], ['https://evil.example/p', false, false]]);
});

test('one lease per job: duplicate and mis-scoped tool calls never create a second VM', async () => {
  const w = world([
    (_: unknown, c: { jobId: string }) => [fnCall('create_sandbox_vm', { job_id: c.jobId }), fnCall('create_sandbox_vm', { job_id: c.jobId })],
    () => [fnCall('create_sandbox_vm', { job_id: 'cj_other' })],
    (_: unknown, c: { jobId: string }) => [fnCall('run_computer_task', { job_id: c.jobId, lease_id: 'lease_other', instruction: 'x' })],
    (_: unknown, c: { jobId: string; leaseId: string }) => [fnCall('create_sandbox_vm', { job_id: c.jobId, provider: 'e2b', image: 'x' }), fnCall('shell', { command: 'ls' }), fnCall('destroy_sandbox_vm', '{bad json')],
  ] as Step);
  const job = await w.orchestrator.run((await w.start()).id);
  assert.equal(job.status, 'failed'); assert.match(job.error ?? '', /tools incorrectly/);
  assert.equal(w.fixture.created.length, 1); assert.deepEqual(w.fixture.alive(), []); assert.ok(job.usage.toolErrors >= 3);
});

test('idempotent start, per-owner concurrency cap, owner isolation and re-run safety', async () => {
  const w = world(happyScript());
  const first = await w.orchestrator.submit('owner-1', { instruction: 'towels', startUrl: START, key: 'request-key-1' });
  const again = await w.orchestrator.submit('owner-1', { instruction: 'towels', startUrl: START, key: 'request-key-1' });
  assert.equal(again.job.id, first.job.id); assert.equal(again.created, false);
  await assert.rejects(w.start(), /already running/);
  await assert.rejects(w.orchestrator.get('owner-2', first.job.id), /not found/);
  await assert.rejects(w.orchestrator.cancel('owner-2', first.job.id), /not found/);
  const [a, b] = await Promise.all([w.orchestrator.run(first.job.id), w.orchestrator.run(first.job.id)]);
  assert.ok([a.status, b.status].includes('done')); assert.equal(w.fixture.created.length, 1);
  assert.equal((await w.orchestrator.run(first.job.id)).status, 'done'); assert.equal(w.fixture.created.length, 1);
});

test('partial creation failure destroys the half-made sandbox; a plain failure leaves nothing', async () => {
  for (const failCreate of ['after_start', 'before'] as const) {
    const w = world([(_: unknown, c: { jobId: string }) => [fnCall('create_sandbox_vm', { job_id: c.jobId })]] as Step, { fixture: { failCreate } });
    const job = await w.orchestrator.run((await w.start()).id);
    assert.equal(job.status, 'failed'); assert.match(job.error ?? '', /could not be started/); assert.deepEqual(w.fixture.alive(), []);
    assert.deepEqual(w.fixture.destroyed, failCreate === 'after_start' ? ['fx_1'] : []);
  }
});

test('timeout and cancel both tear down; teardown has its own clock', async () => {
  const slow = world(happyScript(), { delayMs: 40, limits: { runtimeMs: 100 } });
  const timed = await slow.orchestrator.run((await slow.start()).id);
  assert.equal(timed.status, 'timed_out'); assert.deepEqual(slow.fixture.alive(), []);
  const w = world(happyScript(), { delayMs: 40 });
  const job = await w.start(), runningJob = w.orchestrator.run(job.id);
  await new Promise(resolve => setTimeout(resolve, 100));
  await w.orchestrator.cancel('owner-1', job.id);
  const cancelled = await runningJob;
  assert.equal(cancelled.status, 'cancelled'); assert.deepEqual(w.fixture.alive(), []);
  assert.equal((await w.orchestrator.cancel('owner-1', job.id)).status, 'cancelled', 'cancelling again is a no-op');
  const queued = world([]); const waiting = await queued.start();
  assert.equal((await queued.orchestrator.cancel('owner-1', waiting.id)).status, 'cancelled');
  assert.equal((await queued.orchestrator.run(waiting.id)).status, 'cancelled'); assert.equal(queued.fixture.created.length, 0);
});

test('cleanup failure stays visible and reconciliation retries it', async () => {
  const w = world(happyScript(), { fixture: { failDestroy: 3 } });
  const job = await w.orchestrator.run((await w.start()).id);
  assert.equal(job.status, 'done');
  let lease = await w.orchestrator.leaseFor(job);
  assert.equal(lease?.status, 'cleanup_failed'); assert.match(lease?.cleanupError ?? '', /failed to destroy/); assert.ok(w.events.includes('lease_cleanup_failed'));
  assert.deepEqual(w.fixture.alive(), ['fx_1']);
  assert.deepEqual(await w.orchestrator.reconcile(), { destroyed: ['fx_1'], failed: [] });
  lease = await w.orchestrator.leaseFor(job);
  assert.equal(lease?.status, 'released'); assert.deepEqual(w.fixture.alive(), []);
  const stuck = world(happyScript(), { fixture: { slowDestroyMs: 200 }, limits: { teardownMs: 30 } });
  const late = await stuck.orchestrator.run((await stuck.start()).id);
  assert.equal((await stuck.orchestrator.leaseFor(late))?.status, 'cleanup_failed', 'a hung destroy is cut off by the teardown clock');
});

test('reconciliation after a crash destroys orphans and fails the lost job', async () => {
  const w = world([]);
  // A sandbox the provider still has, with no lease in the store (the executor process died).
  await w.fixture.create({ leaseId: 'lease_gone', ttlMs: 1000, screen: { width: 1024, height: 768 }, startUrl: START }, new AbortController().signal);
  const job = await w.start();
  await w.store.putJob({ ...job, status: 'running', leaseId: `lease_${job.id}` });
  await w.store.insertLease({ id: `lease_${job.id}`, jobId: job.id, owner: 'owner-1', provider: 'fixture', externalId: 'fx_1', status: 'active', control: 'model', createdAt: 0, expiresAt: 1, releasedAt: null, cleanupError: null, cleanupAttempts: 0 });
  assert.deepEqual(await w.orchestrator.reconcile(), { destroyed: ['fx_1'], failed: [] });
  assert.deepEqual(w.fixture.alive(), []);
  assert.equal((await w.orchestrator.get('owner-1', job.id)).status, 'failed');
});

test('model errors, turn limits and oversized payloads end the job and still clean up', async () => {
  const cases: [Step, Partial<Limits>, RegExp][] = [
    [[(_: unknown, c: { jobId: string }) => [fnCall('create_sandbox_vm', { job_id: c.jobId })], 'http_error'] as Step, {}, /HTTP 500/],
    [happyScript(), { computerTurns: 1 }, /turn limit/],
    [happyScript(), { outerTurns: 1 }, /turn limit/],
    [happyScript(), { requestBytes: 200 }, /larger than the limit/],
    [[[say('I will not use tools')]] as Step, {}, /without doing/],
  ];
  for (const [steps, limits, expected] of cases) {
    const w = world(steps, { limits });
    const job = await w.orchestrator.run((await w.start()).id);
    assert.equal(job.status, 'failed', String(expected)); assert.match(job.error ?? '', expected); assert.deepEqual(w.fixture.alive(), []);
  }
});

test('open/closed: a second compatible adapter is added by registration alone', async () => {
  // A new adapter: same contract, different id and behaviour. No stable module is edited to add it.
  const second = fixtureProvider({ id: 'fixture-two', products: [{ path: '/shop-fixture/p/B0SECOND01', title: 'Linen Towel', price: '£12.00' }] });
  const w = world(inner([computerCall([{ type: 'click', x: L.firstResult.x, y: L.firstResult.y }])], [report([{ title: 'Linen Towel', price: '£12.00', url: `${ORIGIN}/shop-fixture/p/B0SECOND01` }])]), { providers: [second], provider: 'fixture-two' });
  const job = await w.orchestrator.run((await w.start()).id);
  assert.equal(job.status, 'done'); assert.equal(job.provider, 'fixture-two'); assert.equal(job.result?.leads[0].observed, true);
  assert.deepEqual([second.created.length, second.alive(), w.fixture.created.length], [1, [], 0]);
  assert.throws(() => createProviderRegistry([second, second]), /already registered/);
  assert.throws(() => createProviderRegistry().get('e2b'), /not configured/);
});
