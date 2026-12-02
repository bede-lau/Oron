// Fixture only: a SandboxProvider whose "VMs" live in a local mock server reached over HTTP, so several
// compiled instances can share one set of them in tests. It is never a real cloud VM and the binding
// refuses it in production.
import { SandboxCreateError, type HitTarget, type ListedSandbox, type SandboxDriver, type SandboxProvider } from '../../site/lib/oron/computer/contracts.ts';

export function fixtureVm(origin: string, fetcher: typeof fetch = (...args) => globalThis.fetch(...args)): SandboxProvider {
  const call = async (method: string, path: string, body: unknown, signal: AbortSignal) => {
    const response = await fetcher(origin + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal });
    const data = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) throw Object.assign(new Error(String(data.error ?? `mock VM answered ${response.status}`)), { externalId: typeof data.externalId === 'string' ? data.externalId : null });
    return data;
  };
  return {
    id: 'fixture',
    async create(spec, signal) {
      let created: Record<string, unknown>;
      try { created = await call('POST', '/vm', spec, signal); }
      catch (error) { if (signal.aborted) throw signal.reason; throw new SandboxCreateError('The fixture VM did not start.', (error as { externalId?: string | null }).externalId ?? null); }
      const externalId = String(created.externalId), at = `/vm/${encodeURIComponent(externalId)}`;
      const driver: SandboxDriver = {
        externalId,
        async screenshot(inner) { return Uint8Array.from(atob(String((await call('POST', `${at}/screenshot`, {}, inner)).png)), char => char.charCodeAt(0)); },
        async act(action, inner) { await call('POST', `${at}/act`, action, inner); },
        guard: {
          async location(inner) { return String((await call('GET', `${at}/location`, undefined, inner)).url); },
          async hitTest(point, inner) { return (await call('POST', `${at}/hit`, point, inner)).target as HitTarget; },
        },
      };
      return driver;
    },
    async destroy(externalId, signal) { await call('DELETE', `/vm/${encodeURIComponent(externalId)}`, undefined, signal); },
    async list(signal) { return (await call('GET', '/vm', undefined, signal)).sandboxes as ListedSandbox[]; },
  };
}
