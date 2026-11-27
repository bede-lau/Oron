// Site side of the cloud computer executor: the owner-authenticated entry point. It holds no provider or model key;
// it signs requests to the executor service. With the feature off every operation reports that and nothing is sent.
import { ComputerError } from './contracts.ts';
import { ownerRef, sign, type JobView } from './wire.ts';

export type ComputerEnv = { COMPUTER_EXECUTOR?: string; COMPUTER_EXECUTOR_URL?: string; COMPUTER_EXECUTOR_SECRET?: string };
export type ComputerConfig = { url: string; secret: string };
/** Null unless the gate is `on` and the service address and secret are set. A service address must be https, or loopback http for local development. */
export function computerConfig(env: ComputerEnv): ComputerConfig | null {
  if (env.COMPUTER_EXECUTOR !== 'on' || !env.COMPUTER_EXECUTOR_URL || (env.COMPUTER_EXECUTOR_SECRET ?? '').length < 32) return null;
  let url: URL; try { url = new URL(env.COMPUTER_EXECUTOR_URL); } catch { return null; }
  const loopback = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !loopback) || url.username || url.password) return null;
  return { url: url.origin, secret: env.COMPUTER_EXECUTOR_SECRET as string };
}
/** Words that explicitly ask for the cloud computer. Ordinary chat and shopping never match. */
export const asksForCloudComputer = (message: string) => /\b(?:use|using|with|on|via|through)\s+(?:the|a|your|oron'?s)\s+cloud (?:computer|browser)\b/i.test(message);
export const stripCloudComputerPhrase = (message: string) => message.replace(/[,;:]?\s*\b(?:use|using|with|on|via|through)\s+(?:the|a|your|oron'?s)\s+cloud (?:computer|browser)\b\s*(?:to|and|for|,|:)?\s*/i, ' ').replace(/\s+/g, ' ').trim();

export type ComputerDeps = { fetcher?: typeof fetch; now?: () => number; timeoutMs?: number };
export function computerApi(env: ComputerEnv, deps: ComputerDeps = {}) {
  const config = computerConfig(env), fetcher = deps.fetcher ?? fetch, now = deps.now ?? Date.now;
  async function call(method: 'GET' | 'POST', path: string, owner: string, data?: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!config) throw new ComputerError(503, 'The cloud computer is switched off.', 'disabled');
    const ref = await ownerRef(config.secret, owner);
    const target = method === 'GET' ? `${path}${path.includes('?') ? '&' : '?'}owner=${ref}` : path;
    const body = method === 'POST' ? JSON.stringify({ owner: ref, ...data }) : '', timestamp = String(now());
    let response: Response;
    try {
      response = await fetcher(config.url + target, { method, redirect: 'manual', headers: { 'content-type': 'application/json', 'x-oron-timestamp': timestamp, 'x-oron-signature': await sign(config.secret, timestamp, method, target, body) }, ...(body ? { body } : {}), signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000) });
    } catch { throw new ComputerError(502, 'The cloud computer service could not be reached.', 'unavailable'); }
    const text = (await response.text().catch(() => '')).slice(0, 200_000);
    let parsed: Record<string, unknown> | null = null; try { parsed = JSON.parse(text); } catch { parsed = null; }
    if (!response.ok || !parsed) {
      // Only the service's own short, user-safe message is passed on for client errors.
      const status = response.status >= 400 && response.status < 500 && response.status !== 401 ? response.status : 502;
      throw new ComputerError(status, status === 502 ? 'The cloud computer service failed.' : String(parsed?.error ?? 'The request was refused.').slice(0, 200), String(parsed?.code ?? 'unavailable').slice(0, 40));
    }
    return parsed;
  }
  const start = async (owner: string, input: { instruction: string; startUrl: string; kind: 'general' | 'shopping_discovery'; key?: string }) => (await call('POST', '/jobs', owner, { input })).job as JobView;
  const get = async (owner: string, id: string) => (await call('GET', `/job?id=${encodeURIComponent(id)}`, owner)).job as JobView;

  async function ownerRequest(owner: string, request: Request, action: string) {
    const url = new URL(request.url);
    if (request.method === 'GET' && action === 'status') return { enabled: !!config };
    if (request.method === 'GET' && action === 'jobs') return call('GET', '/jobs', owner);
    if (request.method === 'GET' && action === 'job') return { job: await get(owner, url.searchParams.get('id') ?? '') };
    if (request.method !== 'POST') throw new ComputerError(405, 'Use a supported cloud computer operation.', 'method');
    let input: Record<string, unknown>;
    try { const parsed = JSON.parse((await request.text()).slice(0, 8_000)); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(); input = parsed; } catch { throw new ComputerError(400, 'Send a JSON object.', 'invalid_input'); }
    // Only these fields cross to the service; the service validates them again.
    if (action === 'start') return { job: await start(owner, { instruction: String(input.instruction ?? ''), startUrl: String(input.startUrl ?? ''), kind: input.kind === 'shopping_discovery' ? 'shopping_discovery' : 'general', ...(typeof input.key === 'string' ? { key: input.key } : {}) }) };
    if (action === 'cancel') return call('POST', '/cancel', owner, { id: String(input.id ?? '') });
    throw new ComputerError(404, 'Cloud computer operation not found.', 'not_found');
  }
  return { enabled: !!config, ownerRequest, start, get };
}
/** Leads a person may be handed: on the task's site and actually opened by the cloud computer. Still unverified until Shopping reads the page. */
export const handoffLeads = (job: JobView) => (job.result?.leads ?? []).filter(lead => lead.allowed && lead.observed);
