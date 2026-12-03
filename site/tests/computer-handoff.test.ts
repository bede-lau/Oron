import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_HANDOFF, DEFAULT_LIMITS, HANDOFF_STEP_MS, ComputerError, handoffCallMs, type HandoffLimits, type Limits } from '../lib/oron/computer/contracts.ts';
import { fixtureProvider, type FixtureOptions } from '../lib/oron/computer/adapters/fixture-provider.ts';
import { readProjection } from '../lib/oron/computer/handoff.ts';
import { memoryJobStore } from '../lib/oron/computer/memory-store.ts';
import { createOrchestrator } from '../lib/oron/computer/orchestrator.ts';
import { createProviderRegistry } from '../lib/oron/computer/registry.ts';
import { createResponsesClient } from '../lib/oron/computer/responses-loop.ts';
import { createService } from '../lib/oron/computer/service.ts';
import { ownerRef, sign } from '../lib/oron/computer/wire.ts';
import { computerApi, discoveryInstruction } from '../lib/oron/computer/site-api.ts';
import { ORIGIN, PRODUCTS, START, computerCall, happyScript, scriptedOpenAI } from './computer-harness.mjs';

/* Offline: a scripted OpenAI-shaped endpoint and the fixture provider. "Signed in" is a fixture flag: no account, credential,
   cookie, stream or real store exists here, and none of this is evidence about E2B or Temu. */
const SIGNED_IN = { url: `${ORIGIN}/shop-fixture/p/B0FIXCT2PK`, title: 'Cotton Bath Towel 2 Pack', variant: [{ name: 'Colour', value: 'White' }], priceText: '£8.99', listPriceText: '£19.99', stockText: 'In stock', deliveryText: 'Delivery £2.99', basketTotalText: '', minimumText: '£10.00' };
const input = { instruction: 'x', startUrl: START, allowedHosts: ['shop.example'], kind: 'shopping_discovery' as const, handoff: true as const };
function world(options: { fixture?: Partial<FixtureOptions>; limits?: Partial<Limits>; handoff?: Partial<HandoffLimits> | null } = {}) {
  const limits = { ...DEFAULT_LIMITS, teardownMs: 500, ...options.limits }, openai = scriptedOpenAI(happyScript([[computerCall([{ type: 'screenshot' }])]] as never));
  const fixture = fixtureProvider({ products: PRODUCTS, startAtSignIn: true, handoff: { signedIn: SIGNED_IN }, ...options.fixture }), store = memoryJobStore(), events: string[] = [];
  const orchestrator = createOrchestrator({
    store, registry: createProviderRegistry([fixture]), provider: 'fixture', policy: { limits, hosts: ['shop.example'] },
    client: createResponsesClient({ apiKey: 'test-key', model: 'test-computer-model', fetcher: openai.fetcher as typeof fetch, timeoutMs: limits.modelTimeoutMs, requestBytes: limits.requestBytes, responseBytes: limits.responseBytes }),
    onEvent: event => events.push(`${event.type}${event.detail ? `:${event.detail}` : ''}`),
    ...(options.handoff === null ? {} : { handoff: { ...DEFAULT_HANDOFF, ...options.handoff } }),
  });
  const start = async (extra: Record<string, unknown> = {}) => (await orchestrator.submit('owner-1', { instruction: 'Find a cheap cotton bath towel', startUrl: START, kind: 'shopping_discovery', handoff: true, ...extra })).job;
  /** Starts the job and waits until it is held for its owner (or has ended). */
  const held = async (extra: Record<string, unknown> = {}) => {
    const job = await start(extra), done = orchestrator.run(job.id);
    for (let i = 0; i < 400; i++) { const now = await orchestrator.get('owner-1', job.id); if (now.status === 'awaiting_owner' && now.handoff?.windowExpiresAt || ['done', 'blocked', 'failed', 'cancelled', 'timed_out'].includes(now.status)) break; await new Promise(resolve => setTimeout(resolve, 5)); }
    return { id: job.id, done };
  };
  return { orchestrator, openai, fixture, store, events, start, held, limits };
}
const refused = (code: string, status?: number) => (error: unknown) => error instanceof ComputerError && error.code === code && (status === undefined || error.status === status);

test('full fixture smoke: sign-in stop -> owner window -> read-only restored -> projection -> checkout window -> release -> verified destruction', async () => {
  const w = world(), { id, done } = await w.held();
  const waiting = await w.orchestrator.get('owner-1', id);
  assert.equal(waiting.status, 'awaiting_owner'); assert.equal(waiting.handoff?.phase, 'waiting');
  assert.equal((await w.store.getLease(waiting.leaseId as string))?.control, 'human');
  assert.deepEqual(w.fixture.events('fx_1'), [], 'the sign-in page was never captured and no action was sent');
  const modelCalls = w.openai.requests.length;

  // Owner fencing: another owner cannot see or drive the job.
  for (const mark of ['open', 'resume', 'checkout', 'release'] as const) await assert.rejects(w.orchestrator.handoff[mark]('owner-2', id), refused('not_found', 404));
  // Marks out of order are refused and change nothing.
  await assert.rejects(w.orchestrator.handoff.resume('owner-1', id), refused('wrong_phase'));
  await assert.rejects(w.orchestrator.handoff.checkout('owner-1', id), refused('wrong_phase'));

  const exposure = await w.orchestrator.handoff.open('owner-1', id);
  assert.match(exposure.url, /^fixture:\/\/private-window\/fx_1\/1$/); assert.ok(exposure.expiresAt > Date.now());
  assert.equal(w.fixture.network('fx_1'), 'sign_in');
  // Single use: a second window is refused while the first is open, and the first stays as it was.
  await assert.rejects(w.orchestrator.handoff.open('owner-1', id), refused('wrong_phase'));
  assert.equal((await w.orchestrator.get('owner-1', id)).handoff?.opens, 1);
  // The exposure lives only in that response: not on the job, the lease or any event.
  assert.ok(!JSON.stringify([await w.store.getJob(id), await w.store.getLease(waiting.leaseId as string), w.events]).includes('private-window'));

  w.fixture.human('fx_1', 'sign_in');
  const read = await w.orchestrator.handoff.resume('owner-1', id);
  assert.deepEqual(read.projection, { ...SIGNED_IN, url: SIGNED_IN.url });
  assert.equal(w.fixture.network('fx_1'), 'read_only', 'read-only rules were back before the page was read');
  assert.deepEqual(w.fixture.events('fx_1'), ['open:sign_in', 'human:sign_in', 'close', 'project']);
  // Repeating the mark returns the same reading without touching the sandbox again.
  assert.deepEqual((await w.orchestrator.handoff.resume('owner-1', id)).projection, read.projection);
  assert.equal(w.fixture.events('fx_1').length, 4);
  await assert.rejects(w.orchestrator.handoff.open('owner-1', id), refused('wrong_phase'));

  // Checkout hand-off: same sandbox, the owner alone, single use.
  const checkout = await w.orchestrator.handoff.checkout('owner-1', id);
  assert.match(checkout.url, /fx_1\/2$/); assert.equal(w.fixture.network('fx_1'), 'checkout');
  w.fixture.human('fx_1', 'checkout');
  await assert.rejects(w.orchestrator.handoff.checkout('owner-1', id), refused('wrong_phase'));
  await assert.rejects(w.orchestrator.handoff.resume('owner-1', id), refused('wrong_phase'));

  await w.orchestrator.handoff.release('owner-1', id);
  const job = await done;
  assert.equal(job.status, 'done'); assert.equal(job.result?.blocker, null); assert.deepEqual(job.result?.projection, read.projection);
  assert.equal(job.handoff?.phase, 'released'); assert.equal(job.handoff?.checkoutUsed, true);
  // One VM for the whole job, destroyed, and the provider independently confirms it is gone.
  assert.equal(w.fixture.created.length, 1); assert.equal(w.fixture.created[0].handoff, true); assert.deepEqual(w.fixture.alive(), []);
  const lease = await w.orchestrator.leaseFor(job);
  assert.equal(lease?.status, 'released'); assert.equal(lease?.destroyVerified, true);
  // Privacy: after the owner had the sandbox, no screenshot, no action and no model request, ever.
  assert.ok(!w.fixture.events('fx_1').some(event => event === 'screenshot' || event === 'act'));
  assert.equal(w.openai.requests.length, modelCalls, 'no model request after the hand-off started');
  assert.ok(!JSON.stringify(w.openai.requests).includes('8.99'), 'the signed-in price never reached a model');
  // Releasing again is safe; other marks report that it is over.
  await w.orchestrator.handoff.release('owner-1', id);
  await assert.rejects(w.orchestrator.handoff.open('owner-1', id), refused('not_waiting'));
  assert.deepEqual(await w.orchestrator.reconcile(), { destroyed: [], failed: [] });
});

test('off by default and fail closed: no hand-off without the setting, the flag and a provider that offers it', async () => {
  const off = world({ handoff: null });
  // Asked of a service that offers none: the flag is dropped and the job stops at sign-in as before.
  const asked = await off.orchestrator.run((await off.start()).id);
  assert.equal(asked.input.handoff, undefined); assert.equal(asked.status, 'blocked'); assert.equal(asked.handoff, undefined); assert.deepEqual(off.fixture.alive(), []);
  await assert.rejects(off.orchestrator.handoff.open('owner-1', 'cj_x'), refused('handoff_unsupported'));
  // The same job without the flag behaves exactly as before: blocked at sign-in, sandbox destroyed.
  const again = world({ handoff: null }), plain = await again.orchestrator.run((await again.start({ handoff: undefined })).id);
  assert.equal(plain.status, 'blocked'); assert.equal(plain.result?.blocker, 'login'); assert.equal(plain.handoff, undefined); assert.equal(plain.result?.projection, undefined);
  assert.deepEqual(off.fixture.alive(), []); assert.equal(off.fixture.created[0].handoff, undefined);
  // Setting on, flag absent: still the old behaviour.
  const noFlag = world(); const stopped = await noFlag.orchestrator.run((await noFlag.start({ handoff: false })).id);
  assert.equal(stopped.status, 'blocked'); assert.equal(stopped.handoff, undefined); assert.deepEqual(noFlag.fixture.alive(), []);
  // A provider without the capability: the job stops at sign-in and says why.
  const bare = world({ fixture: { handoff: undefined } }); const job = await bare.orchestrator.run((await bare.start()).id);
  assert.equal(job.status, 'blocked'); assert.equal(job.result?.blocker, 'login'); assert.ok(job.result?.observations.some(text => /cannot hand over/.test(text))); assert.deepEqual(bare.fixture.alive(), []);
  // A job that asked for a hand-off but never met a sign-in page finishes normally with no hand-off.
  const open = world({ fixture: { startAtSignIn: false } }); const normal = await open.orchestrator.run((await open.start()).id);
  assert.notEqual(normal.status, 'awaiting_owner'); assert.equal(normal.handoff, undefined); assert.deepEqual(open.fixture.alive(), []);
});

test('expiry: an unopened window, an unfinished sign-in and the hard deadline all destroy the sandbox', async () => {
  const unopened = world({ handoff: { waitMs: 30 } }); const a = await (await unopened.held()).done;
  assert.equal(a.status, 'blocked'); assert.equal(a.result?.blocker, 'login'); assert.equal(a.handoff?.phase, 'expired'); assert.deepEqual(unopened.fixture.alive(), []); assert.deepEqual(unopened.fixture.events('fx_1'), []);

  const unfinished = world({ handoff: { signInMs: 30 } }); const held = await unfinished.held();
  const exposure = await unfinished.orchestrator.handoff.open('owner-1', held.id); assert.ok(exposure.expiresAt <= Date.now() + 30);
  const b = await held.done;
  assert.equal(b.status, 'blocked'); assert.equal(b.handoff?.phase, 'expired'); assert.equal(b.result?.projection, null); assert.deepEqual(unfinished.fixture.alive(), []);
  assert.deepEqual(unfinished.fixture.events('fx_1'), ['open:sign_in', 'close'], 'the window was closed and nothing was read');
  await assert.rejects(unfinished.orchestrator.handoff.resume('owner-1', held.id), refused('not_waiting'));

  // The hard deadline cuts a window short even when each step still has time.
  const hard = world({ handoff: { totalMs: 40 } }); const h = await hard.held();
  const cut = await hard.orchestrator.handoff.open('owner-1', h.id); assert.ok(cut.expiresAt <= Date.now() + 40);
  const c = await h.done; assert.equal(c.status, 'blocked'); assert.deepEqual(hard.fixture.alive(), []);

  // After a reading, an idle sandbox is released on its own and keeps the reading.
  const idle = world({ handoff: { waitMs: 60 } }); const i = await idle.held();
  await idle.orchestrator.handoff.open('owner-1', i.id); idle.fixture.human('fx_1', 'sign_in'); await idle.orchestrator.handoff.resume('owner-1', i.id);
  const d = await i.done; assert.equal(d.status, 'done'); assert.equal(d.result?.projection?.priceText, '£8.99'); assert.deepEqual(idle.fixture.alive(), []);
  // The provider lifetime ends at the job deadline plus the hand-off allowance, counted from the job's start.
  const lifetime = idle.limits.runtimeMs + DEFAULT_HANDOFF.totalMs, ttl = idle.fixture.created[0].ttlMs;
  assert.ok(ttl <= lifetime && ttl > lifetime - 5_000, `provider ttl ${ttl} is not the run plus the hand-off (${lifetime})`);
});

test('cancel during a window and failed hand-off steps destroy the sandbox and read nothing', async () => {
  const w = world(), held = await w.held();
  await w.orchestrator.handoff.open('owner-1', held.id);
  await w.orchestrator.cancel('owner-1', held.id);
  const cancelled = await held.done;
  assert.equal(cancelled.status, 'cancelled'); assert.deepEqual(w.fixture.alive(), []); assert.ok(!w.fixture.events('fx_1').includes('project'));
  assert.equal((await w.orchestrator.leaseFor(cancelled))?.destroyVerified, true);

  const noOpen = world({ fixture: { handoff: { signedIn: SIGNED_IN, failOpen: true } } }), a = await noOpen.held();
  await assert.rejects(noOpen.orchestrator.handoff.open('owner-1', a.id), refused('handoff_failed'));
  const failedOpen = await a.done; assert.equal(failedOpen.status, 'failed'); assert.equal(failedOpen.handoff?.phase, 'failed'); assert.deepEqual(noOpen.fixture.alive(), []);

  // Read-only rules that cannot be restored: nothing is read from the sandbox at all.
  const noClose = world({ fixture: { handoff: { signedIn: SIGNED_IN, failClose: true } } }), b = await noClose.held();
  await noClose.orchestrator.handoff.open('owner-1', b.id); noClose.fixture.human('fx_1', 'sign_in');
  await assert.rejects(noClose.orchestrator.handoff.resume('owner-1', b.id), refused('handoff_failed'));
  const failedClose = await b.done; assert.equal(failedClose.status, 'failed'); assert.equal(failedClose.result?.projection, null);
  assert.ok(!noClose.fixture.events('fx_1').includes('project')); assert.deepEqual(noClose.fixture.alive(), []);

  // A page that cannot be read, or an owner who did not sign in: no reading, no checkout window, blocked as before.
  for (const fixture of [{ handoff: { signedIn: SIGNED_IN, failProject: true } }, { handoff: { signedIn: SIGNED_IN } }]) {
    const none = world({ fixture }), c = await none.held();
    await none.orchestrator.handoff.open('owner-1', c.id);
    if (fixture.handoff.failProject) none.fixture.human('fx_1', 'sign_in');
    assert.equal((await none.orchestrator.handoff.resume('owner-1', c.id)).projection, null);
    await assert.rejects(none.orchestrator.handoff.checkout('owner-1', c.id), refused('wrong_phase'));
    await none.orchestrator.handoff.release('owner-1', c.id);
    const job = await c.done; assert.equal(job.status, 'blocked'); assert.equal(job.result?.blocker, 'login'); assert.equal(job.result?.projection, null); assert.deepEqual(none.fixture.alive(), []);
  }
});

test('deletion evidence: a sandbox the provider still lists is a visible cleanup failure', async () => {
  const ghost = world({ fixture: { ghostAfterDestroy: true } }), g = await ghost.held();
  await ghost.orchestrator.handoff.release('owner-1', g.id);
  const job = await g.done, lease = await ghost.orchestrator.leaseFor(job);
  assert.equal(lease?.status, 'cleanup_failed'); assert.equal(lease?.destroyVerified, false); assert.match(lease?.cleanupError ?? '', /still lists/);
  // A provider that cannot give evidence is reported as unverified, not as verified.
  const silent = world({ fixture: { noDestroyEvidence: true } }), s = await silent.held();
  await silent.orchestrator.handoff.release('owner-1', s.id);
  const quiet = await silent.orchestrator.leaseFor(await s.done);
  assert.equal(quiet?.status, 'released'); assert.equal(quiet?.destroyVerified, undefined);
});

test('projection: strict fields only, on the job\'s own public product page, with personal text dropped', () => {
  assert.deepEqual(readProjection(SIGNED_IN, input), SIGNED_IN);
  const noisy = readProjection({ ...SIGNED_IN, deliveryText: 'Deliver to Bede, SW1A 1AA', stockText: 'Hi Bede, 3 left', cookies: 'sid=1', account: { name: 'B' }, text: 'whole page', basketTotalText: 'Total £20 for bede@example.com', variant: [{ name: 'Colour', value: 'White' }, { name: 'Email', value: 'bede@example.com' }, 'x'] }, input);
  assert.deepEqual(noisy, { ...SIGNED_IN, deliveryText: '', stockText: '', basketTotalText: '' });
  assert.deepEqual(Object.keys(noisy ?? {}).sort(), Object.keys(SIGNED_IN).sort(), 'unknown fields never pass through');
  for (const bad of [null, 'x', [], { ...SIGNED_IN, priceText: '' }, { ...SIGNED_IN, priceText: 'from £8.99 or 3 payments' }, { ...SIGNED_IN, title: '' }, { ...SIGNED_IN, title: 'bede@example.com' },
    { ...SIGNED_IN, url: `${ORIGIN}/login` }, { ...SIGNED_IN, url: `${ORIGIN}/checkout/pay` }, { ...SIGNED_IN, url: `${ORIGIN}/basket` }, { ...SIGNED_IN, url: 'https://elsewhere.example/p/1' }, { ...SIGNED_IN, url: 'not a url' }]) assert.equal(readProjection(bad, input), null);
  assert.equal(readProjection({ ...SIGNED_IN, url: `${SIGNED_IN.url}?session=abc&_x_sessn_id=1#frag` }, input)?.url.includes('session'), false);
});

test('service: hand-off marks are signed, owner-fenced, and the exposure appears in one response only', async () => {
  const w = world(), secret = 's'.repeat(40), handle = createService({ orchestrator: w.orchestrator, secret });
  const call = async (path: string, owner: string, data: Record<string, unknown>, signed = true) => {
    const body = JSON.stringify({ owner: await ownerRef(secret, owner), ...data }), timestamp = String(Date.now());
    const response = await handle(new Request(`http://executor${path}`, { method: 'POST', body, headers: { 'x-oron-timestamp': timestamp, 'x-oron-signature': signed ? await sign(secret, timestamp, 'POST', path, body) : 'bad' } }) as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, data: await response.json() as Record<string, any> };
  };
  const started = await call('/jobs', 'alice', { input: { instruction: 'Find a cheap cotton bath towel', startUrl: START, kind: 'shopping_discovery', handoff: true } });
  assert.equal(started.status, 202); const id = started.data.job.id as string;
  for (let i = 0; i < 400 && !(await w.store.getJob(id))?.handoff?.windowExpiresAt; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await call('/handoff/open', 'alice', { id }, false)).status, 401);
  assert.equal((await call('/handoff/open', 'mallory', { id })).status, 404);
  assert.equal((await call('/handoff/steal', 'alice', { id })).status, 404);
  const opened = await call('/handoff/open', 'alice', { id });
  assert.equal(opened.status, 200); assert.match(opened.data.exposure.url, /private-window/); assert.equal(opened.data.job.status, 'awaiting_owner'); assert.equal(opened.data.job.handoff.phase, 'sign_in');
  assert.equal((await call('/handoff/open', 'alice', { id })).status, 409);
  w.fixture.human('fx_1', 'sign_in');
  const resumed = await call('/handoff/resume', 'alice', { id });
  assert.equal(resumed.data.projection.priceText, '£8.99'); assert.ok(!JSON.stringify(resumed.data).includes('private-window'));
  const released = await call('/handoff/release', 'alice', { id });
  assert.equal(released.status, 200);
  for (let i = 0; i < 400 && (await w.store.getJob(id))?.status === 'awaiting_owner'; i++) await new Promise(resolve => setTimeout(resolve, 5));
  const final = await call('/handoff/release', 'alice', { id });
  assert.equal(final.data.job.status, 'done'); assert.deepEqual(final.data.job.cleanup, { status: 'released', error: null, verified: true }); assert.equal(final.data.job.result.projection.priceText, '£8.99');
  assert.deepEqual(w.fixture.alive(), []);
});

test('Site entry point: the flag is added only when switched on, marks are owner-fenced, and the reading reaches Shopping only through its reader', async () => {
  const secret = 't'.repeat(40), base = { COMPUTER_EXECUTOR: 'on', COMPUTER_EXECUTOR_URL: 'https://executor.internal', COMPUTER_EXECUTOR_SECRET: secret };
  const site = (w: ReturnType<typeof world>, env: Record<string, string>) => {
    const handle = createService({ orchestrator: w.orchestrator, secret }), read: { owner: string; query: string; site: string; projection: unknown }[] = [];
    const api = computerApi(env, { fetcher: ((url: string, init: RequestInit) => handle(new Request(url, init) as never)) as typeof fetch, readProjection: async (owner, input) => { read.push({ owner, ...input }); return { sessionId: 'shop_9', ok: true, note: 'Read' }; } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const call = (action: string, body: unknown, owner = 'owner-1') => api.ownerRequest(owner, new Request(`https://oron.test/api/computer/${action}`, { method: 'POST', body: JSON.stringify(body) }), action) as Promise<any>;
    return { call, read };
  };
  const task = { instruction: discoveryInstruction('cotton bath towel'), startUrl: START, kind: 'shopping_discovery' };
  // Off at the Site: the job carries no flag and ends at the sign-in page as before, with its sandbox removed.
  const off = world(), plain = site(off, base), first = await plain.call('start', task);
  for (let i = 0; i < 400 && !['blocked', 'done', 'failed'].includes((await off.store.getJob(first.job.id))?.status ?? ''); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await off.store.getJob(first.job.id))?.input.handoff, undefined); assert.equal((await off.store.getJob(first.job.id))?.status, 'blocked'); assert.deepEqual(off.fixture.alive(), []);
  await assert.rejects(plain.call('handoff-open', { id: first.job.id }), /already been released/);

  const w = world(), on = site(w, { ...base, COMPUTER_HANDOFF: 'on' }), { job } = await on.call('start', task);
  for (let i = 0; i < 400 && !(await w.store.getJob(job.id))?.handoff?.windowExpiresAt; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await w.store.getJob(job.id))?.input.handoff, true);
  await assert.rejects(on.call('handoff-read', { id: job.id }), /no product reading/);
  await assert.rejects(on.call('handoff-open', { id: job.id }, 'owner-2'), /not found/i);
  const opened = await on.call('handoff-open', { id: job.id });
  assert.match(opened.exposure.url, /private-window/); assert.ok(!JSON.stringify(opened.job).includes('private-window'));
  w.fixture.human('fx_1', 'sign_in');
  const resumed = await on.call('handoff-resume', { id: job.id });
  assert.equal(resumed.job.status, 'awaiting_owner'); assert.equal(resumed.job.result.projection.priceText, '£8.99');
  await assert.rejects(on.call('handoff-read', { id: job.id }, 'owner-2'), /not found/i);
  assert.deepEqual(await on.call('handoff-read', { id: job.id }), { sessionId: 'shop_9', ok: true, note: 'Read' });
  assert.deepEqual(on.read, [{ owner: 'owner-1', query: 'cotton bath towel', site: 'shop.example', projection: SIGNED_IN }]);
  await on.call('handoff-release', { id: job.id });
  for (let i = 0; i < 400 && (await w.store.getJob(job.id))?.status === 'awaiting_owner'; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(w.fixture.alive(), []); assert.equal(w.fixture.created.length, 1);
});

test('deadlines: the Site waits for a hand-off mark as long as the service may take, ordinary requests stay short, and an abandoned open fails closed', async () => {
  // The shared contract: every mark outlasts the provider steps it can wait for; nothing else is lengthened.
  assert.ok(handoffCallMs('open') > HANDOFF_STEP_MS && handoffCallMs('checkout') > HANDOFF_STEP_MS);
  assert.ok(handoffCallMs('resume') > 2 * HANDOFF_STEP_MS, 'resume closes the window and then reads');
  assert.ok(handoffCallMs('release') > 3 * HANDOFF_STEP_MS, 'release may wait behind a resume before its own close');
  const secret = 'd'.repeat(40), env = { COMPUTER_EXECUTOR: 'on', COMPUTER_HANDOFF: 'on', COMPUTER_EXECUTOR_URL: 'https://executor.internal', COMPUTER_EXECUTOR_SECRET: secret };
  const site = (w: ReturnType<typeof world>, deps: Parameters<typeof computerApi>[1] = {}) => {
    const handle = createService({ orchestrator: w.orchestrator, secret }), timeouts: { path: string; aborted: () => boolean }[] = [];
    // Like a real connection: the caller's deadline ends the wait, and the service sees the hang-up through the request's signal.
    const fetcher = ((url: string, init: RequestInit) => { const signal = init.signal as AbortSignal; timeouts.push({ path: new URL(url).pathname, aborted: () => signal.aborted }); return Promise.race([handle(new Request(url, init) as never), new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))]); }) as typeof fetch;
    const api = computerApi(env, { fetcher, ...deps });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const call = (action: string, body: unknown, method = 'POST') => api.ownerRequest('owner-1', new Request(`https://oron.test/api/computer/${action}${method === 'GET' ? `?id=${(body as { id: string }).id}` : ''}`, method === 'GET' ? {} : { method, body: JSON.stringify(body) }), action) as Promise<any>;
    return { call, timeouts };
  };

  const task = { instruction: discoveryInstruction('cotton bath towel'), startUrl: START, kind: 'shopping_discovery' };
  const waitFor = async (w: ReturnType<typeof world>, id: string, ready: (job: NonNullable<Awaited<ReturnType<typeof w.store.getJob>>>) => unknown) => { for (let i = 0; i < 600; i++) { const job = await w.store.getJob(id); if (job && ready(job)) return job; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error('The fixture job did not get there.'); };
  const ended = (job: { status: string }) => ['done', 'blocked', 'failed', 'cancelled', 'timed_out'].includes(job.status);

  // The live mismatch: an open slower than the ordinary request deadline. The mark has its own deadline, so the single-use address arrives.
  const slow = world({ fixture: { handoff: { signedIn: SIGNED_IN, openDelayMs: 150 } } }), a = site(slow, { timeoutMs: 40 }), first = (await a.call('start', task)).job;
  await waitFor(slow, first.id, job => job.handoff?.windowExpiresAt);
  const opened = await a.call('handoff-open', { id: first.id });
  assert.match(opened.exposure.url, /^fixture:\/\/private-window\//); assert.equal(opened.job.handoff.phase, 'sign_in');
  assert.ok(slow.events.some(event => /^handoff_step:open_sign_in ok \d+ms$/.test(event)), 'the step and its time are reported');
  await a.call('handoff-release', { id: first.id }); await waitFor(slow, first.id, ended); assert.deepEqual(slow.fixture.alive(), []);
  // An ordinary request to a service that does not answer still ends at the short deadline.
  const silent = computerApi(env, { timeoutMs: 30, fetcher: ((_: string, init: RequestInit) => new Promise<never>((__, reject) => (init.signal as AbortSignal).addEventListener('abort', () => reject(new Error('aborted')), { once: true }))) as typeof fetch });
  const began = Date.now();
  await assert.rejects(silent.ownerRequest('owner-1', new Request('https://oron.test/api/computer/jobs'), 'jobs'), refused('unavailable', 502)); assert.ok(Date.now() - began < 2_000);

  // The Site gives up before the open ends (a too-short deadline stands in for a dropped connection): nobody can receive the
  // address, so the service abandons the step and removes the computer. A second open is refused; no address was handed out.
  const dropped = world({ fixture: { handoff: { signedIn: SIGNED_IN, openDelayMs: 150 } } }), b = site(dropped, { handoffTimeoutMs: () => 30 }), second = (await b.call('start', task)).job;
  await waitFor(dropped, second.id, job => job.handoff?.windowExpiresAt);
  await assert.rejects(b.call('handoff-open', { id: second.id }), refused('unavailable', 502));
  const after = await waitFor(dropped, second.id, ended);
  assert.equal(after.status, 'failed'); assert.equal(after.handoff?.phase, 'failed'); assert.equal(after.handoff?.opens, 0);
  assert.match(String(after.handoff?.note), /ended before the window could be returned/);
  assert.deepEqual(dropped.fixture.alive(), []); assert.equal((await dropped.orchestrator.leaseFor(after))?.destroyVerified, true);
  assert.ok(dropped.events.some(event => /^handoff_step:open_sign_in requester_gone \d+ms$/.test(event)));
  await assert.rejects(b.call('handoff-open', { id: second.id }), refused('not_waiting', 409));
  assert.ok(!JSON.stringify(await dropped.store.getJob(second.id)).includes('private-window'), 'the undelivered address is stored nowhere');
  assert.ok(!dropped.events.join('\n').includes('private-window'), 'and is in no event');
});
