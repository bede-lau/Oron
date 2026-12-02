/**
 * Host seam for the trusted account identity. On Sites the platform strips and injects the
 * `oai-authenticated-user-*` request headers, so the request headers are the identity. A host composition
 * root that replaces `cloudflare:workers` (lib/host/vercel/composition.ts) supplies its own verified
 * identity, and request headers are then never consulted.
 */
import { headers } from "next/headers";
import * as host from "cloudflare:workers";

type HostIdentity = {
  trustedIdentityHeaders?: () => Promise<Pick<Headers, "get">>;
  accessRoute?: (request: Request, action: string) => Promise<Response>;
};
const composition = host as unknown as HostIdentity;

export async function trustedIdentityHeaders(): Promise<Pick<Headers, "get">> {
  return composition.trustedIdentityHeaders ? composition.trustedIdentityHeaders() : headers();
}

/** Host-owned sign-in and sign-out. Sites handles these before the application, so this is not found there. */
export async function hostAccessRoute(request: Request, action: string): Promise<Response> {
  return composition.accessRoute ? composition.accessRoute(request, action) : new Response(null, { status: 404 });
}
