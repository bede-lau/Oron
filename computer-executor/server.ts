// Composition root of the executor service. Run with Node 22.19 or newer: `node server.ts`.
// Environment (never logged): COMPUTER_EXECUTOR_SECRET, OPENAI_API_KEY, OPENAI_COMPUTER_MODEL, COMPUTER_ALLOWED_HOSTS,
// Owner sign-in hand-off (off unless COMPUTER_HANDOFF=on): COMPUTER_HANDOFF_URL (where the owner's browser reaches the relay: loopback or private https),
// COMPUTER_HANDOFF_SIGNIN_HOSTS and optional COMPUTER_HANDOFF_CHECKOUT_HOSTS (JSON like COMPUTER_ASSET_HOSTS), HANDOFF_PORT, HANDOFF_HOST.
// COMPUTER_PROVIDER (e2b), E2B_API_KEY, optional COMPUTER_ASSET_HOSTS (JSON: {"host": ["asset-host"]}; applied to both the VM network policy and the browser gate), PORT, HOST.
import { createServer } from 'node:http';
import { DEFAULT_HANDOFF, DEFAULT_LIMITS } from '../site/lib/oron/computer/contracts.ts';
import { memoryJobStore } from '../site/lib/oron/computer/memory-store.ts';
import { createOrchestrator } from '../site/lib/oron/computer/orchestrator.ts';
import { createProviderRegistry } from '../site/lib/oron/computer/registry.ts';
import { createResponsesClient } from '../site/lib/oron/computer/responses-loop.ts';
import { createService } from '../site/lib/oron/computer/service.ts';
import { playwrightProvider } from './playwright-provider.ts';
import { configuredPlaywrightRuntime } from './playwright-runtime.ts';
import { e2bPlaywrightRuntime } from './e2b-playwright-runtime.ts';
import { e2bProvider, type DesktopSdk, type HandoffStage } from './e2b-provider.ts';
import { createStreamRelay } from './stream-relay.ts';
// The same store profiles the Browser Companion reads with: one source for where a store shows its price.
import { MERCHANTS } from '../site/browser-companion/shopping.mjs';

const env = process.env;
const provider = env.COMPUTER_PROVIDER ?? 'e2b';
if (provider !== 'e2b' && provider !== 'playwright') { console.error('Not starting: unknown computer provider.'); process.exit(1); }
const required = ['COMPUTER_EXECUTOR_SECRET', 'OPENAI_API_KEY', 'OPENAI_COMPUTER_MODEL', 'COMPUTER_ALLOWED_HOSTS'];
const vmTemplate = provider === 'playwright' ? env.COMPUTER_PLAYWRIGHT_E2B_TEMPLATE : undefined;
required.push(...(provider === 'e2b' || vmTemplate ? ['E2B_API_KEY'] : ['COMPUTER_PLAYWRIGHT_RUNTIME_ORIGIN', 'COMPUTER_PLAYWRIGHT_RUNTIME_TOKEN']));
const missing = required.filter(name => !env[name]);
if (missing.length) { console.error(`Not starting: missing ${missing.join(', ')}.`); process.exit(1); }
const hosts = String(env.COMPUTER_ALLOWED_HOSTS).split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
let assetHosts: Record<string, string[]> = {};
try { assetHosts = env.COMPUTER_ASSET_HOSTS ? JSON.parse(env.COMPUTER_ASSET_HOSTS) : {}; } catch { console.error('Not starting: COMPUTER_ASSET_HOSTS is not JSON.'); process.exit(1); }

const hostMap = (name: string): Record<string, string[]> => { try { return env[name] ? JSON.parse(String(env[name])) : {}; } catch { console.error(`Not starting: ${name} is not JSON.`); process.exit(1); } };
// Hand-off is all or nothing: on, with a relay address and sign-in hosts, or absent.
const handoffOn = env.COMPUTER_HANDOFF === 'on';
if (handoffOn && provider !== 'e2b') { console.error('Not starting: COMPUTER_HANDOFF=on needs the e2b provider.'); process.exit(1); }
if (handoffOn && (!env.COMPUTER_HANDOFF_URL || !env.COMPUTER_HANDOFF_SIGNIN_HOSTS)) { console.error('Not starting: COMPUTER_HANDOFF=on needs COMPUTER_HANDOFF_URL and COMPUTER_HANDOFF_SIGNIN_HOSTS.'); process.exit(1); }
const relay = handoffOn ? createStreamRelay({ publicUrl: String(env.COMPUTER_HANDOFF_URL) }) : null;
const e2b = provider === 'e2b' || vmTemplate
  ? e2bProvider({
    sdk: await import('@e2b/desktop') as unknown as DesktopSdk, apiKey: String(env.E2B_API_KEY), assetHosts,
    ...(vmTemplate ? { tag: env.COMPUTER_PLAYWRIGHT_LEASE_TAG ?? 'oron-playwright' } : {}),
    // Stage reports are fixed words, numbers and ids: no message text, address, token or password.
    ...(relay ? { onStage: (stage: HandoffStage) => console.log(JSON.stringify({ at: new Date().toISOString(), type: 'handoff_stage', ...stage })), handoff: { relay, signInHosts: hostMap('COMPUTER_HANDOFF_SIGNIN_HOSTS'), checkoutHosts: hostMap('COMPUTER_HANDOFF_CHECKOUT_HOSTS'), profiles: Object.fromEntries((MERCHANTS as { hosts: string[]; slots: Record<string, string[]> }[]).flatMap(merchant => merchant.hosts.map(host => [host, { slots: merchant.slots }]))) } } : {}),
  })
  : undefined;
const runtime = vmTemplate && e2b ? e2bPlaywrightRuntime({
  apiKey: String(env.E2B_API_KEY), template: vmTemplate, tag: env.COMPUTER_PLAYWRIGHT_LEASE_TAG ?? 'oron-playwright', lifecycle: e2b,
}) : undefined;
// New providers are registered here and nowhere else.
const registry = createProviderRegistry([provider === 'e2b' && e2b
  ? e2b
  : playwrightProvider({
    runtime: runtime ?? configuredPlaywrightRuntime(env.COMPUTER_PLAYWRIGHT_RUNTIME_ORIGIN, env.COMPUTER_PLAYWRIGHT_RUNTIME_TOKEN),
    async connect(endpoint, signal, headers) {
      signal.throwIfAborted();
      const { chromium } = await import('playwright');
      return chromium.connect(endpoint, { timeout: 10_000, headers });
    },
  })]);
const limits = DEFAULT_LIMITS;
const orchestrator = createOrchestrator({
  store: memoryJobStore(), registry, provider, policy: { limits, hosts },
  client: createResponsesClient({ apiKey: String(env.OPENAI_API_KEY), model: String(env.OPENAI_COMPUTER_MODEL), timeoutMs: limits.modelTimeoutMs, requestBytes: limits.requestBytes, responseBytes: limits.responseBytes }),
  // Events carry ids, states and short provider messages only: no screenshots, page text, instructions or keys.
  ...(relay ? { handoff: DEFAULT_HANDOFF } : {}),
  onEvent: event => console.log(JSON.stringify({ at: new Date().toISOString(), ...event })),
});
const handle = createService({ orchestrator, secret: String(env.COMPUTER_EXECUTOR_SECRET) });

// Jobs live in memory, so after a restart every tagged sandbox is an orphan: destroy them, then keep sweeping.
const sweep = () => orchestrator.reconcile().then(result => { if (result.destroyed.length || result.failed.length) console.log(JSON.stringify({ at: new Date().toISOString(), type: 'reconciled', destroyed: result.destroyed.length, failed: result.failed.length })); }, () => undefined);
await sweep(); setInterval(sweep, 60_000).unref();

createServer(async (req, res) => {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 16_000) { res.writeHead(413).end(); return; } chunks.push(chunk); }
  const headers = new Headers(); for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value);
  const method = req.method ?? 'GET';
  // If the Site hangs up before the answer is written, the handler learns it: an undeliverable window is revoked, not left open.
  const gone = new AbortController(); res.on('close', () => { if (!res.writableFinished) gone.abort(); });
  const response = await handle(new Request(`http://executor${req.url ?? '/'}`, { method, headers, signal: gone.signal, ...(method === 'POST' ? { body: Buffer.concat(chunks) } : {}) }));
  if (gone.signal.aborted) return;
  res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text());
}).listen(Number(env.PORT ?? 8787), env.HOST ?? '127.0.0.1', () => console.log(JSON.stringify({ type: 'listening', provider })));
relay?.server.listen(Number(env.HANDOFF_PORT ?? 8788), env.HANDOFF_HOST ?? '127.0.0.1', () => console.log(JSON.stringify({ type: 'handoff_relay_listening' })));
