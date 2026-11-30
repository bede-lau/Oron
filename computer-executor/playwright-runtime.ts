import { SandboxCreateError, type ListedSandbox } from '../site/lib/oron/computer/contracts.ts';
import type { PlaywrightRuntime } from './playwright-provider.ts';

const safeId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value);
const MAX_RESPONSE_BYTES = 64 * 1024;

/** Configuration is private to the executor and never supplied by a job or the model. */
export function configuredPlaywrightRuntime(endpoint: string | undefined, token: string | undefined, fetcher = fetch): PlaywrightRuntime {
  let base: URL;
  try { base = new URL(endpoint ?? ''); } catch { throw new Error('The Playwright isolation service is not configured.'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/' || (token?.length ?? 0) < 32) {
    throw new Error('The Playwright isolation service requires an HTTPS origin and a private token.');
  }

  async function call(method: string, path: string, signal: AbortSignal, body?: object) {
    const response = await fetcher(new URL(path, base), {
      method, redirect: 'error', signal,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok && !(method === 'DELETE' && response.status === 404)) {
      await response.body?.cancel();
      throw new Error('The isolated browser service refused the request.');
    }
    if (method === 'DELETE') {
      await response.body?.cancel();
      if (response.status !== 204 && response.status !== 404) throw new Error('The isolated browser service did not confirm removal.');
      return null;
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('The isolated browser service did not return a reply.');
    let size = 0, text = '';
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) throw new Error('The isolated browser service reply was too large.');
        text += decoder.decode(value, { stream: true });
      }
      return JSON.parse(text + decoder.decode()) as unknown;
    } finally { await reader.cancel().catch(() => undefined); }
  }

  return {
    async create(spec, signal) {
      let id: string | null = null;
      try {
        const lease = await call('POST', '/leases', signal, spec) as Partial<{ id: string; endpoint: string }>;
        if (safeId(lease?.id)) id = lease.id;
        const ws = new URL(lease?.endpoint ?? '');
        if (!id || ws.protocol !== 'wss:' || ws.host !== base.host || ws.username || ws.password || ws.hash) throw new Error('Invalid lease.');
        return { id, endpoint: ws.href };
      } catch {
        // If allocation may have happened without a reply, provider enumeration and TTL handle it.
        throw new SandboxCreateError('The isolated browser lease could not be established.', id);
      }
    },
    async destroy(id, signal) {
      if (!safeId(id)) throw new Error('The browser lease identity was invalid.');
      await call('DELETE', `/leases/${id}`, signal);
    },
    async list(signal) {
      const values = await call('GET', '/leases', signal);
      if (!Array.isArray(values)) throw new Error('The isolated browser service did not return its leases.');
      return values.map((item: Partial<ListedSandbox>) => {
        if (!safeId(item?.externalId) || !safeId(item?.leaseId)) throw new Error('The isolated browser service returned an invalid lease.');
        return { externalId: item.externalId, leaseId: item.leaseId, startedAt: typeof item.startedAt === 'number' ? item.startedAt : null };
      });
    },
  };
}
