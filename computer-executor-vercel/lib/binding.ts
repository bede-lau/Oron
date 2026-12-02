// Composition root of the candidate. The routes exist only under approved configuration:
//   ORON_COMPUTER_EXECUTOR=vercel
//   COMPUTER_EXECUTOR_SECRET (32+ characters, the Site's), OPENAI_API_KEY, OPENAI_COMPUTER_MODEL,
//   COMPUTER_ALLOWED_HOSTS, COMPUTER_PROVIDER (e2b or playwright) and that provider's settings,
//   exactly as `computer-executor/server.ts` names them
//   ORON_COMPUTER_STORE_URL, ORON_COMPUTER_STORE_TOKEN (the executor's own database)
// Anything missing: every path answers 404, as if nothing were deployed. A store that cannot be reached
// answers 503 and is tried again on the next request.
import { DEFAULT_LIMITS, type SandboxProvider } from '../../site/lib/oron/computer/contracts.ts';
import type { PolicyConfig } from '../../site/lib/oron/computer/policy.ts';
import { createProviderRegistry } from '../../site/lib/oron/computer/registry.ts';
import { createResponsesClient } from '../../site/lib/oron/computer/responses-loop.ts';
import { createService } from '../../site/lib/oron/computer/service.ts';
import { createDurableOrchestrator } from './durable-orchestrator.ts';
import { durableStore } from './durable-store.ts';
import { fixtureVm } from './fixture-vm.ts';
import { REPLAY_WINDOW_MS, onceOnly } from './replay.ts';
import { hostedStore, storeConfig } from './sql.ts';

type Env = Record<string, string | undefined>;
export type ExecutorConfig = { secret: string; apiKey: string; model: string; hosts: string[]; provider: 'e2b' | 'playwright' | 'fixture'; assetHosts: Record<string, string[]>; store: { url: string; token: string }; fixtureOrigin?: string };

export function executorConfig(env: Env = process.env): ExecutorConfig | null {
  if (env.ORON_COMPUTER_EXECUTOR !== 'vercel') return null;
  const secret = env.COMPUTER_EXECUTOR_SECRET ?? '', store = storeConfig(env);
  const hosts = String(env.COMPUTER_ALLOWED_HOSTS ?? '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
  if (secret.length < 32 || !env.OPENAI_API_KEY || !env.OPENAI_COMPUTER_MODEL || !hosts.length || !store) return null;
  let assetHosts: Record<string, string[]> = {};
  try { assetHosts = env.COMPUTER_ASSET_HOSTS ? JSON.parse(env.COMPUTER_ASSET_HOSTS) : {}; } catch { return null; }
  const provider = env.COMPUTER_PROVIDER ?? 'e2b', base = { secret, apiKey: env.OPENAI_API_KEY, model: env.OPENAI_COMPUTER_MODEL, hosts, assetHosts, store };
  if (provider === 'fixture') {
    // Fixture evidence only, never in a production deployment.
    let origin: URL;
    try { origin = new URL(env.ORON_COMPUTER_FIXTURE_VM ?? ''); } catch { return null; }
    if (env.ORON_COMPUTER_FIXTURE !== '1' || env.VERCEL_ENV === 'production') return null;
    return { ...base, provider, fixtureOrigin: origin.origin };
  }
  if (provider !== 'e2b' && provider !== 'playwright') return null;
  const template = provider === 'playwright' ? env.COMPUTER_PLAYWRIGHT_E2B_TEMPLATE : undefined;
  const needed = provider === 'e2b' || template ? ['E2B_API_KEY'] : ['COMPUTER_PLAYWRIGHT_RUNTIME_ORIGIN', 'COMPUTER_PLAYWRIGHT_RUNTIME_TOKEN'];
  if (needed.some(name => !env[name])) return null;
  return { ...base, provider };
}

/** The provider, composed as in `computer-executor/server.ts`. Provider SDKs are loaded only when that provider is configured. */
async function providerFor(config: ExecutorConfig, env: Env): Promise<SandboxProvider> {
  if (config.provider === 'fixture') return fixtureVm(String(config.fixtureOrigin));
  const { e2bProvider } = await import('../../computer-executor/e2b-provider.ts');
  const template = config.provider === 'playwright' ? env.COMPUTER_PLAYWRIGHT_E2B_TEMPLATE : undefined, tag = env.COMPUTER_PLAYWRIGHT_LEASE_TAG ?? 'oron-playwright';
  const e2b = config.provider === 'e2b' || template
    ? e2bProvider({ sdk: await import('@e2b/desktop') as never, apiKey: String(env.E2B_API_KEY), assetHosts: config.assetHosts, ...(template ? { tag } : {}) })
    : undefined;
  if (config.provider === 'e2b' && e2b) return e2b;
  const { playwrightProvider } = await import('../../computer-executor/playwright-provider.ts');
  const { configuredPlaywrightRuntime } = await import('../../computer-executor/playwright-runtime.ts');
  const runtime = template && e2b
    ? (await import('../../computer-executor/e2b-playwright-runtime.ts')).e2bPlaywrightRuntime({ apiKey: String(env.E2B_API_KEY), template, tag, lifecycle: e2b })
    : configuredPlaywrightRuntime(env.COMPUTER_PLAYWRIGHT_RUNTIME_ORIGIN, env.COMPUTER_PLAYWRIGHT_RUNTIME_TOKEN);
  return playwrightProvider({
    runtime,
    async connect(endpoint, signal, headers) { signal.throwIfAborted(); const { chromium } = await import('playwright'); return chromium.connect(endpoint, { timeout: 10_000, headers }); },
  });
}

const closed = (status: number, code: string) => new Response(JSON.stringify({ error: status === 404 ? 'Not found.' : 'The executor is unavailable.', code }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...(status === 503 ? { 'retry-after': '5' } : {}) } });
let bound: Promise<((request: Request) => Promise<Response>) | null> | undefined;

/** `background` keeps the invocation alive for work started after the response (the platform's `after`). */
export function route(background: (work: Promise<unknown>) => void, env: Env = process.env) {
  return async (request: Request): Promise<Response> => {
    const config = executorConfig(env);
    if (!config) return closed(404, 'not_found');
    bound ??= (async () => {
      try {
        const store = durableStore(await hostedStore(config.store));
        const limits = DEFAULT_LIMITS;
        const policy: PolicyConfig = { limits, hosts: config.hosts, ...(config.provider === 'fixture' ? { allowHttpHosts: config.hosts.filter(host => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) } : {}) };
        const orchestrator = createDurableOrchestrator({
          store, registry: createProviderRegistry([await providerFor(config, env)]), provider: config.provider, policy, resume: background, replayWindowMs: REPLAY_WINDOW_MS,
          client: createResponsesClient({ apiKey: config.apiKey, model: config.model, timeoutMs: limits.modelTimeoutMs, requestBytes: limits.requestBytes, responseBytes: limits.responseBytes }),
          // Events carry ids, states and short provider messages only: no screenshots, page text, instructions or keys.
          onEvent: event => console.log(JSON.stringify({ at: new Date().toISOString(), ...event })),
        });
        return onceOnly({ secret: config.secret, claimSignature: store.claimSignature, service: createService({ orchestrator, secret: config.secret, background }) });
      } catch { bound = undefined; return null; }
    })();
    const handle = await bound;
    if (!handle) return closed(503, 'unavailable');
    // The service is addressed by path only, as behind the Railway server.
    const url = new URL(request.url);
    return handle(new Request(`http://executor${url.pathname}${url.search}`, { method: request.method, headers: request.headers, ...(request.method === 'POST' ? { body: request.body, duplex: 'half' } as RequestInit : {}) }));
  };
}
