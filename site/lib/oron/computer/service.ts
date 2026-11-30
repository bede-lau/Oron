// HTTP surface of the executor service, as a plain Request -> Response handler so it runs under any Node server and in tests.
// Every route needs a signed request from the Site; there is no unauthenticated route except a bare health check.
import { ComputerError } from './contracts.ts';
import type { Orchestrator } from './orchestrator.ts';
import { MAX_BODY_BYTES, jobView, verify } from './wire.ts';

export type ServiceOptions = { orchestrator: Orchestrator; secret: string; now?: () => number; /** Runs the job after the response; rejections are already recorded on the job. */ background?: (work: Promise<unknown>) => void };
const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export function createService(options: ServiceOptions) {
  const { orchestrator } = options;
  return async function handle(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url), path = url.pathname;
      if (request.method === 'GET' && path === '/health') return json(200, { ok: true });
      const declared = Number(request.headers.get('content-length') ?? 0);
      if (declared > MAX_BODY_BYTES) throw new ComputerError(413, 'The request is too large.', 'too_large');
      const body = request.method === 'POST' ? await request.text() : '';
      if (body.length > MAX_BODY_BYTES) throw new ComputerError(413, 'The request is too large.', 'too_large');
      await verify(options.secret, { timestamp: request.headers.get('x-oron-timestamp'), signature: request.headers.get('x-oron-signature'), method: request.method, path: path + url.search, body }, options.now?.());
      let data: Record<string, unknown> = {};
      if (request.method === 'POST') { try { const parsed = JSON.parse(body); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed; else throw new Error(); } catch { throw new ComputerError(400, 'Send a JSON object.', 'invalid_input'); } }
      const owner = request.method === 'POST' ? data.owner : url.searchParams.get('owner');
      if (typeof owner !== 'string' || !/^own_[a-f0-9]{40}$/.test(owner)) throw new ComputerError(400, 'The owner reference is missing.', 'invalid_input');
      const view = async (job: Awaited<ReturnType<Orchestrator['get']>>) => jobView(job, await orchestrator.leaseFor(job));
      if (request.method === 'POST' && path === '/jobs') {
        const { job, created } = await orchestrator.submit(owner, data.input);
        if (created) (options.background ?? (work => void work.catch(() => undefined)))(orchestrator.run(job.id));
        return json(created ? 202 : 200, { job: await view(job) });
      }
      if (request.method === 'GET' && path === '/jobs') return json(200, { jobs: await Promise.all((await orchestrator.list(owner)).map(view)) });
      if (request.method === 'GET' && path === '/job') return json(200, { job: await view(await orchestrator.get(owner, url.searchParams.get('id') ?? '')) });
      if (request.method === 'POST' && path === '/cancel') return json(200, { job: await view(await orchestrator.cancel(owner, String(data.id ?? ''))) });
      // Owner hand-off marks. The exposure is returned in this one response and kept nowhere.
      if (request.method === 'POST' && path.startsWith('/handoff/')) {
        const id = String(data.id ?? ''), mark = path.slice('/handoff/'.length);
        const extra = mark === 'open' ? { exposure: await orchestrator.handoff.open(owner, id, request.signal) } : mark === 'resume' ? await orchestrator.handoff.resume(owner, id) : mark === 'checkout' ? { exposure: await orchestrator.handoff.checkout(owner, id, request.signal) } : mark === 'release' ? (await orchestrator.handoff.release(owner, id), {}) : null;
        if (!extra) throw new ComputerError(404, 'Not found.', 'not_found');
        const job = await view(await orchestrator.get(owner, id));
        // A window address nobody is there to receive is revoked with its sandbox rather than left open and unreachable.
        if ('exposure' in extra && request.signal.aborted) { await orchestrator.handoff.release(owner, id); throw new ComputerError(499, 'The request ended before the window could be returned.', 'requester_gone'); }
        return json(200, { ...extra, job });
      }
      if (request.method === 'POST' && path === '/reconcile') return json(200, await orchestrator.reconcile());
      throw new ComputerError(404, 'Not found.', 'not_found');
    } catch (error) {
      if (error instanceof ComputerError) return json(error.status === 499 ? 400 : error.status, { error: error.message, code: error.code });
      return json(500, { error: 'The executor failed.', code: 'internal' });
    }
  };
}
