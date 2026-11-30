// Test-only executor service for the browser test of the Shopping panel: the real service, orchestrator, policy and
// Responses loop, with the fixture provider and a scripted OpenAI-shaped endpoint. No cloud VM, no model, no network.
// Fixture evidence only. Run: COMPUTER_EXECUTOR_SECRET=<32+ chars> SHOP_ORIGIN=http://127.0.0.1:5173 node --experimental-strip-types tests/computer-fixture-service.mjs
import { createServer } from 'node:http';
import { DEFAULT_HANDOFF, DEFAULT_LIMITS } from '../lib/oron/computer/contracts.ts';
import { createProviderRegistry } from '../lib/oron/computer/registry.ts';
import { createOrchestrator } from '../lib/oron/computer/orchestrator.ts';
import { createResponsesClient } from '../lib/oron/computer/responses-loop.ts';
import { memoryJobStore } from '../lib/oron/computer/memory-store.ts';
import { createService } from '../lib/oron/computer/service.ts';
import { fixtureProvider } from '../lib/oron/computer/adapters/fixture-provider.ts';
import { computerCall, fnCall, report, say } from './computer-harness.mjs';

const origin = new URL(process.env.SHOP_ORIGIN ?? 'http://127.0.0.1:5173'), secret = String(process.env.COMPUTER_EXECUTOR_SECRET ?? '');
if (secret.length < 32 || !['127.0.0.1', 'localhost'].includes(origin.hostname)) { console.error('Needs COMPUTER_EXECUTOR_SECRET and a loopback SHOP_ORIGIN.'); process.exit(1); }
// What the fixture screen shows: the first is a real page of the app's simulated shop, with a reported title and price
// that Shopping must not trust. The second is reported without being opened and the third is on another site.
const PRODUCTS = [{ path: '/shop-fixture/p/B0FIXCT2PK', title: 'Cotton bath towels as reported by the cloud computer', price: '£1.00' }, { path: '/shop-fixture/p/B0FIXCT001', title: 'Soft cotton bath towels', price: '£6.00' }];
const EXACT_PRODUCT = { path: '/shop-fixture/p/B0FIXCT2PK?v=bath', title: 'Everyday 100% Cotton Bath Towels, Pack of 2', price: '£9.50' };
const script = (slow, exact) => [
  (_, c) => [fnCall('create_sandbox_vm', { job_id: c.jobId })],
  (_, c) => [fnCall('run_computer_task', { job_id: c.jobId, lease_id: c.leaseId, instruction: 'Open the first result and note its price.' })],
  [computerCall([{ type: 'screenshot' }])],
  ...(slow ? ['hang'] : []),
  [computerCall([{ type: 'click', button: 'left', x: 400, y: 220 }])],
  [report([exact ? EXACT_PRODUCT : PRODUCTS[0], PRODUCTS[1]].map(item => ({ ...item, url: origin.origin + item.path })).concat({ title: 'Elsewhere towel', price: '£0.10', url: 'https://evil.example/towel' }))],
  (_, c) => [fnCall('destroy_sandbox_vm', { job_id: c.jobId, lease_id: c.leaseId })],
  [say('Done')],
];
// One job at a time (the owner cap), so one cursor is enough. A search for "slow" hangs mid-task until cancelled.
let steps = [], index = 0; const context = { jobId: '', leaseId: '' };
const fetcher = async (_url, init) => {
  const body = JSON.parse(init.body);
  if (typeof body.input === 'string' && body.input.startsWith('{')) { const first = JSON.parse(body.input); context.jobId = first.job_id; context.leaseId = `lease_${first.job_id}`; steps = script(/slow/i.test(body.input), /verified/i.test(body.input)); index = 0; }
  const step = steps[index++];
  if (step === 'hang') await new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal.reason)));
  if (!step) return new Response('{}', { status: 500 });
  return new Response(JSON.stringify({ id: `resp_${index}`, output: typeof step === 'function' ? step(body, context) : step }), { status: 200, headers: { 'content-type': 'application/json' } });
};
const limits = DEFAULT_LIMITS;
// FIXTURE_HANDOFF=on: every sandbox starts at the simulated sign-in page and the fixture offers the owner hand-off.
// The "private window" is a loopback page standing in for a desktop stream: no account, credential, cookie or real store exists.
const handoffOn = process.env.FIXTURE_HANDOFF === 'on', windowPort = Number(process.env.WINDOW_PORT ?? 8798);
const SIGNED_IN = { url: `${origin.origin}/shop-fixture/p/B0FIXCT2PK`, title: 'Everyday 100% Cotton Bath Towels, Pack of 2', variant: [{ name: 'Colour', value: 'White' }], priceText: '£9.50', listPriceText: '', stockText: 'In stock', deliveryText: '', basketTotalText: '', minimumText: '' };
const provider = fixtureProvider({ products: [...PRODUCTS, { ...EXACT_PRODUCT, title: 'Verified cotton bath towels' }], ...(handoffOn ? { startAtSignIn: true, handoff: { signedIn: SIGNED_IN, exposureBase: `http://127.0.0.1:${windowPort}/window`, failOpen: process.env.FIXTURE_FAIL_OPEN === 'on' } } : {}) });
const orchestrator = createOrchestrator({
  store: memoryJobStore(), registry: createProviderRegistry([provider]), provider: 'fixture', policy: { limits, hosts: [origin.hostname], allowHttpHosts: [origin.host] },
  client: createResponsesClient({ apiKey: 'no-key', model: 'scripted', fetcher, timeoutMs: limits.modelTimeoutMs, requestBytes: limits.requestBytes, responseBytes: limits.responseBytes }),
  ...(handoffOn ? { handoff: { ...DEFAULT_HANDOFF, ...(process.env.FIXTURE_WAIT_MS ? { waitMs: Number(process.env.FIXTURE_WAIT_MS) } : {}) } } : {}),
  onEvent: event => console.log(JSON.stringify(event)),
});
const handle = createService({ orchestrator, secret });
createServer(async (req, res) => {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const headers = new Headers(); for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value);
  const response = await handle(new Request(`http://executor${req.url ?? '/'}`, { method: req.method, headers, ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}) }));
  res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text());
}).listen(Number(process.env.PORT ?? 8799), '127.0.0.1', () => console.log(JSON.stringify({ type: 'listening', provider: 'fixture' })));
// The fixture's private window: usable once per address and only while that window is open; it shows which rule set is in force.
// In the checkout window it links to the simulated shop's own basket, whose test order takes no payment.
if (handoffOn) {
  const used = new Set();
  createServer((req, res) => {
    // Test observation, independent of the job view: which fixture sandboxes still exist and what happened to each.
    if (req.url === '/state') { res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); return res.end(JSON.stringify({ alive: provider.alive(), created: provider.created.length, destroyed: provider.destroyed, events: Object.fromEntries(provider.destroyed.map(id => [id, provider.events(id)])) })); }
    const match = /^\/window\/(fx_\d+)\/(\d+)(\/sign-in)?$/.exec(req.url ?? ''), mode = match ? provider.network(match[1]) : null;
    const send = (status, html) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(`<!doctype html><title>Fixture private window</title>${html}`); };
    if (!match || !mode || mode === 'read_only') return send(404, '<p data-testid="window-closed">This private window is closed.</p>');
    if (match[3] && req.method === 'POST') { provider.human(match[1], 'sign_in'); return send(200, `<p data-testid="window-signed-in">Fixture sign-in recorded. Now showing the product page.</p>`); }
    if (used.has(req.url)) return send(404, '<p data-testid="window-closed">This private window link was already used.</p>');
    used.add(req.url);
    if (mode === 'checkout') provider.human(match[1], 'checkout');
    send(200, `<p data-testid="window-mode">${mode}</p>` + (mode === 'sign_in' ? `<form method="post" action="${req.url}/sign-in"><button data-testid="window-sign-in">Sign in (fixture, no account)</button></form>` : `<a data-testid="window-checkout" href="${origin.origin}/shop-fixture/cart">Go to the test shop basket (no payment is taken)</a>`));
  }).listen(windowPort, '127.0.0.1');
}
