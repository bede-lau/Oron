// Provider registry: adapters are added here at a composition root, never by editing stable modules.
import { ComputerError, type SandboxProvider } from './contracts.ts';

export type ProviderRegistry = { register(provider: SandboxProvider): ProviderRegistry; get(id: string): SandboxProvider; ids(): string[] };
export function createProviderRegistry(providers: SandboxProvider[] = []): ProviderRegistry {
  const byId = new Map<string, SandboxProvider>();
  const registry: ProviderRegistry = {
    register(provider) {
      if (!/^[a-z][a-z0-9-]{1,30}$/.test(provider.id)) throw new ComputerError(500, 'A sandbox provider needs a short lowercase id.', 'provider_id');
      if (byId.has(provider.id)) throw new ComputerError(500, `Sandbox provider ${provider.id} is already registered.`, 'provider_duplicate');
      byId.set(provider.id, provider); return registry;
    },
    get(id) { const provider = byId.get(id); if (!provider) throw new ComputerError(503, 'That sandbox provider is not configured.', 'provider_unavailable'); return provider; },
    ids: () => [...byId.keys()],
  };
  for (const provider of providers) registry.register(provider);
  return registry;
}
