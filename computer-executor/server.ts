// Composition root of the executor service. Run with Node 22.19 or newer: `node server.ts`.
// Environment (never logged): COMPUTER_EXECUTOR_SECRET, OPENAI_API_KEY, OPENAI_COMPUTER_MODEL, COMPUTER_ALLOWED_HOSTS,
// COMPUTER_PROVIDER (e2b), E2B_API_KEY, optional COMPUTER_ASSET_HOSTS (JSON: {"host": ["asset-host"]}; applied to both the VM network policy and the browser gate), PORT, HOST.
import { createServer } from 'node:http';
import { DEFAULT_LIMITS } from '../site/lib/oron/computer/contracts.ts';
import { memoryJobStore } from '../site/lib/oron/computer/memory-store.ts';
import { createOrchestrator } from '../site/lib/oron/computer/orchestrator.ts';
import { createProviderRegistry } from '../site/lib/oron/computer/registry.ts';
import { createResponsesClient } from '../site/lib/oron/computer/responses-loop.ts';
import { createService } from '../site/lib/oron/computer/service.ts';
import { e2bProvider, type DesktopSdk } from './e2b-provider.ts';
import { playwrightProvider } from './playwright-provider.ts';
import { configuredPlaywrightRuntime } from './playwright-runtime.ts';
import { e2bPlaywrightRuntime } from './e2b-playwright-runtime.ts';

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

const e2b = provider === 'e2b' || vmTemplate
  ? e2bProvider({
    sdk: await import('@e2b/desktop') as unknown as DesktopSdk, apiKey: String(env.E2B_API_KEY), assetHosts,
    ...(vmTemplate ? { tag: env.COMPUTER_PLAYWRIGHT_LEASE_TAG ?? 'oron-playwright' } : {}),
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
  const response = await handle(new Request(`http://executor${req.url ?? '/'}`, { method, headers, ...(method === 'POST' ? { body: Buffer.concat(chunks) } : {}) }));
  res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text());
}).listen(Number(env.PORT ?? 8787), env.HOST ?? '127.0.0.1', () => console.log(JSON.stringify({ type: 'listening', provider })));
