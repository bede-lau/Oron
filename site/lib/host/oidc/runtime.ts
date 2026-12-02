/**
 * Where a host says whether it has provider sign-in. A composition root that replaces `cloudflare:workers`
 * exports `hostAuth(request)` and returns its runtime or null. Sites exports nothing of the kind (its platform
 * signs people in), so there the routes do not exist.
 */
import * as host from 'cloudflare:workers';
import type { HostAuthRuntime } from './http';

type Composition = { hostAuth?: (request: Request) => HostAuthRuntime | null | Promise<HostAuthRuntime | null> };

export async function hostAuthRuntime(request: Request): Promise<HostAuthRuntime | null> {
  const composition = host as unknown as Composition;
  return typeof composition.hostAuth === 'function' ? (await composition.hostAuth(request)) ?? null : null;
}
