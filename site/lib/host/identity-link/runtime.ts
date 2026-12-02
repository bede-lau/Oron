/**
 * Where a host says whether it has the account link, and in which role. A composition root that replaces
 * `cloudflare:workers` exports `identityLink(request)` and returns its runtime or null. Sites cannot export
 * from the platform module, so it reads its own settings (sites.ts). Anything else has no link feature.
 */
import * as host from 'cloudflare:workers';
import type { IdentityLinkRuntime } from './http';
import { sitesRuntime } from './sites';

type Composition = { identityLink?: (request: Request) => IdentityLinkRuntime | null | Promise<IdentityLinkRuntime | null>; trustedIdentityHeaders?: unknown };

export async function identityLinkRuntime(request: Request): Promise<IdentityLinkRuntime | null> {
  const composition = host as unknown as Composition;
  if (typeof composition.identityLink === 'function') return (await composition.identityLink(request)) ?? null;
  // A composed host that names no link runtime has none. It is never treated as Sites.
  if ('trustedIdentityHeaders' in host || 'identityLink' in host) return null;
  return sitesRuntime();
}
