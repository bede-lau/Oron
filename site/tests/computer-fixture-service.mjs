// Test-only executor service for the browser test of the Shopping panel: the real service, orchestrator, policy and
// Responses loop, with the fixture provider and a scripted OpenAI-shaped endpoint. No cloud VM, no model, no network.
// Fixture evidence only. Run: COMPUTER_EXECUTOR_SECRET=<32+ chars> SHOP_ORIGIN=http://127.0.0.1:5173 node --experimental-strip-types tests/computer-fixture-service.mjs
import { createServer } from 'node:http';
import { DEFAULT_LIMITS } from '../lib/oron/computer/contracts.ts';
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
const orchestrator = createOrchestrator({
  store: memoryJobStore(), registry: createProviderRegistry([fixtureProvider({ products: [...PRODUCTS, { ...EXACT_PRODUCT, title: 'Verified cotton bath towels' }] })]), provider: 'fixture', policy: { limits, hosts: [origin.hostname], allowHttpHosts: [origin.host] },
  client: createResponsesClient({ apiKey: 'no-key', model: 'scripted', fetcher, timeoutMs: limits.modelTimeoutMs, requestBytes: limits.requestBytes, responseBytes: limits.responseBytes }),
  onEvent: event => console.log(JSON.stringify(event)),
});
const handle = createService({ orchestrator, secret });
createServer(async (req, res) => {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const headers = new Headers(); for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value);
  const response = await handle(new Request(`http://executor${req.url ?? '/'}`, { method: req.method, headers, ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}) }));
  res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text());
}).listen(Number(process.env.PORT ?? 8799), '127.0.0.1', () => console.log(JSON.stringify({ type: 'listening', provider: 'fixture' })));
