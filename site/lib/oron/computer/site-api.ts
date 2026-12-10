// Site side of the cloud computer executor: the owner-authenticated entry point. It holds no provider or model key;
// it signs requests to the executor service. With the feature off every operation reports that and nothing is sent.
import { ComputerError, handoffCallMs, type HandoffMark, type Projection } from './contracts.ts';
import { ownerRef, sign, type JobView } from './wire.ts';
import { verifyComputerRead, type ComputerReadReceipt, type ProductRead } from './verification.ts';

export type ComputerEnv = { COMPUTER_EXECUTOR?: string; COMPUTER_EXECUTOR_URL?: string; COMPUTER_EXECUTOR_SECRET?: string; /** `on` asks for an owner sign-in hand-off on shopping searches. The executor service must have it on too. */ COMPUTER_HANDOFF?: string };
export type ComputerConfig = { url: string; secret: string };
/** Null unless the gate is `on` and the service address and secret are set. A service address must be https, or loopback http for local development. */
export function computerConfig(env: ComputerEnv): ComputerConfig | null {
  if (env.COMPUTER_EXECUTOR !== 'on' || !env.COMPUTER_EXECUTOR_URL || (env.COMPUTER_EXECUTOR_SECRET ?? '').length < 32) return null;
  let url: URL; try { url = new URL(env.COMPUTER_EXECUTOR_URL); } catch { return null; }
  const loopback = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !loopback) || url.username || url.password) return null;
  return { url: url.origin, secret: env.COMPUTER_EXECUTOR_SECRET as string };
}
// An explicit request for the executor: a verb or preposition, then a cloud or sandbox machine. "What is a cloud VM?",
// "my computer" or "cloud storage" never match, and the chat hook additionally needs a buying request that names a store.
const MACHINE = String.raw`(?:(?:cloud|remote|sandbox(?:ed)?|disposable|virtual)\s+(?:computer|browser|desktop|machine|vm|sandbox)|cloud\s+virtual\s+machine|sandbox\s+vm|vm|sandbox)`;
const PHRASE = new RegExp(String.raw`[,;:]?\s*\b(?:use|using|with|on|in|via|through|spin\s+up|start|launch|open|run)\s+(?:up\s+)?(?:the|a|an|your|oron'?s)\s+${MACHINE}\b\s*(?:to|and|for|,|:)?\s*`, 'i');
export const asksForCloudComputer = (message: string) => !/^\s*(?:what|why|how|when|who|is|are|does|do|can|could|should|explain|define)\b/i.test(message) && PHRASE.test(message);
export const stripCloudComputerPhrase = (message: string) => message.replace(PHRASE, ' ').replace(/\s+/g, ' ').trim();
/** The chat hook's fixed instruction, and its inverse for sending leads to Shopping. */
const SUFFIX = '. Scroll the results, open the best matching products and note each exact title and displayed price';
export const discoveryInstruction = (query: string) => `${query.replace(/\s+/g, ' ').trim().slice(0, 300)}${SUFFIX}`;
export const discoveryQuery = (instruction: string) => instruction.endsWith(SUFFIX) ? instruction.slice(0, -SUFFIX.length) : instruction.slice(0, 300);

/** How verified leads enter ordinary Shopping. Supplied by the composition root so this module does not know Shopping. */
export type LeadVerifier = (owner: string, input: { query: string; site: string; urls: string[] }) => Promise<{ sessionId: string; results: { url: string; ok: boolean; note: string }[] }>;
/** How a hand-off reading enters ordinary Shopping: as a page the owner opened, judged by Shopping's own reader. */
export type ProjectionReader = (owner: string, input: { query: string; site: string; projection: Projection }) => Promise<{ sessionId: string; ok: boolean; note: string }>;
export type ComputerDeps = {
  fetcher?: typeof fetch; now?: () => number; /** Ordinary signed requests. */ timeoutMs?: number; /** Hand-off marks; defaults to the shared contract. */ handoffTimeoutMs?: (mark: HandoffMark) => number; verifyLeads?: LeadVerifier; readProjection?: ProjectionReader;
  readProduct?: (owner: string, site: string, url: string, signal: AbortSignal) => ReturnType<ProductRead>;
  readReceipt?: (owner: string, jobId: string) => Promise<ComputerReadReceipt | null>;
  saveReceipt?: (owner: string, receipt: ComputerReadReceipt) => Promise<ComputerReadReceipt>;
};
export function computerApi(env: ComputerEnv, deps: ComputerDeps = {}) {
  const config = computerConfig(env), fetcher = deps.fetcher ?? fetch, now = deps.now ?? Date.now;
  async function call(method: 'GET' | 'POST', path: string, owner: string, data?: Record<string, unknown>, timeoutMs = deps.timeoutMs ?? 10_000): Promise<Record<string, unknown>> {
    if (!config) throw new ComputerError(503, 'The cloud computer is switched off.', 'disabled');
    const ref = await ownerRef(config.secret, owner);
    const target = method === 'GET' ? `${path}${path.includes('?') ? '&' : '?'}owner=${ref}` : path;
    const body = method === 'POST' ? JSON.stringify({ owner: ref, ...data }) : '', timestamp = String(now());
    let response: Response;
    try {
      response = await fetcher(config.url + target, { method, redirect: 'manual', headers: { 'content-type': 'application/json', 'x-oron-timestamp': timestamp, 'x-oron-signature': await sign(config.secret, timestamp, method, target, body) }, ...(body ? { body } : {}), signal: AbortSignal.timeout(timeoutMs) });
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
  const start = async (owner: string, input: { instruction: string; startUrl: string; kind: 'general' | 'shopping_discovery'; key?: string; handoff?: true }) => (await call('POST', '/jobs', owner, { input: { ...input, ...(env.COMPUTER_HANDOFF === 'on' && input.kind === 'shopping_discovery' ? { handoff: true as const } : {}) } })).job as JobView;
  const get = async (owner: string, id: string) => (await call('GET', `/job?id=${encodeURIComponent(id)}`, owner)).job as JobView;

  async function ownerRequest(owner: string, request: Request, action: string) {
    const url = new URL(request.url);
    if (request.method === 'GET' && action === 'status') return { enabled: !!config };
    if (request.method === 'GET' && action === 'jobs') return call('GET', '/jobs', owner);
    if (request.method === 'GET' && action === 'job') {
      const job = await get(owner, url.searchParams.get('id') ?? '');
      const receipt = await deps.readReceipt?.(owner, job.id);
      return { job, ...(receipt ? { receipt } : {}) };
    }
    if (request.method !== 'POST') throw new ComputerError(405, 'Use a supported cloud computer operation.', 'method');
    let input: Record<string, unknown>;
    try { const parsed = JSON.parse((await request.text()).slice(0, 8_000)); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(); input = parsed; } catch { throw new ComputerError(400, 'Send a JSON object.', 'invalid_input'); }
    // Only these fields cross to the service; the service validates them again.
    if (action === 'start') return { job: await start(owner, { instruction: String(input.instruction ?? ''), startUrl: String(input.startUrl ?? ''), kind: input.kind === 'shopping_discovery' ? 'shopping_discovery' : 'general', ...(typeof input.key === 'string' ? { key: input.key } : {}), ...(input.handoff === true ? { handoff: true as const } : {}) }) };
    if (action === 'cancel') return call('POST', '/cancel', owner, { id: String(input.id ?? '') });
    // Owner hand-off marks. The private window address comes back in this one response to the signed-in owner and is kept nowhere.
    const mark = /^handoff-(open|resume|checkout|release)$/.exec(action)?.[1];
    // A mark waits as long as the service may take for it (shared contract), so a slow open is never dropped with its single-use address.
    if (mark) return call('POST', `/handoff/${mark}`, owner, { id: String(input.id ?? '') }, (deps.handoffTimeoutMs ?? handoffCallMs)(mark as HandoffMark));
    if (action === 'handoff-read') {
      // What the provider read after the hand-off is a claim until Shopping's own reader has judged it.
      const job = await get(owner, String(input.id ?? '')), projection = job.result?.projection;
      if (job.kind !== 'shopping_discovery' || !projection || !['done', 'awaiting_owner'].includes(job.status)) throw new ComputerError(409, 'There is no product reading from a hand-off to check.', 'not_ready');
      if (!deps.readProjection) throw new ComputerError(503, 'Shopping is not available here.', 'unavailable');
      return deps.readProjection(owner, { query: discoveryQuery(job.instruction), site: job.site, projection });
    }
    if (action === 'verify-read') {
      const job = await get(owner, String(input.id ?? ''));
      if (job.kind !== 'shopping_discovery' || job.status !== 'done') {
        throw new ComputerError(409, 'Only a finished shopping search can be verified.', 'not_ready');
      }
      const { readReceipt, saveReceipt, readProduct } = deps;
      if (!readReceipt || !saveReceipt || !readProduct) throw new ComputerError(503, 'Shopping verification is unavailable.', 'unavailable');
      const existing = await readReceipt(owner, job.id);
      if (existing) return { receipt: existing };
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
      const leads = [...new Map(handoffLeads(job).map(lead => [lead.url, lead])).values()].slice(0, MAX_VERIFY);
      const checks = await Promise.all(leads.map(lead => verifyComputerRead(lead, address => readProduct(owner, job.site, address, signal))));
      request.signal.throwIfAborted();
      const receipt = { jobId: job.id, checks, verifiedAt: now() };
      return { receipt: await saveReceipt(owner, receipt) };
    }
    if (action === 'verify') {
      // Leads are claims until Shopping reads the product page itself. Only leads the cloud computer actually opened,
      // on the task's own site, are sent; Shopping then applies its ordinary evidence rules.
      const job = await get(owner, String(input.id ?? '')), leads = handoffLeads(job).slice(0, MAX_VERIFY);
      if (job.kind !== 'shopping_discovery' || !['done', 'blocked'].includes(job.status)) throw new ComputerError(409, 'Only a finished shopping search has product pages to check.', 'not_ready');
      if (!leads.length) throw new ComputerError(409, 'The cloud computer did not open any product page that can be checked.', 'no_leads');
      if (!deps.verifyLeads) throw new ComputerError(503, 'Shopping is not available here.', 'unavailable');
      return deps.verifyLeads(owner, { query: discoveryQuery(job.instruction), site: job.site, urls: leads.map(lead => lead.url) });
    }
    throw new ComputerError(404, 'Cloud computer operation not found.', 'not_found');
  }
  return { enabled: !!config, ownerRequest, start, get };
}
export const MAX_VERIFY = 4;
/** Leads a person may be handed: on the task's site and actually opened by the cloud computer. Still unverified until Shopping reads the page. */
export const handoffLeads = (job: JobView) => (job.result?.leads ?? []).filter(lead => lead.allowed && lead.observed);
