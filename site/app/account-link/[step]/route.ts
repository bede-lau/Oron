/**
 * Account link steps (docs/vercel-runtime/IDENTITY.md). The host decides whether the feature exists: with no
 * link runtime every step is not found. No account, origin or redirect address is read from the request.
 */
import { accountLinkRoute } from "@/lib/host/identity-link/http";
import { identityLinkRuntime } from "@/lib/host/identity-link/runtime";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ step: string }> };

async function handle(request: Request, { params }: Context) {
  return accountLinkRoute(request, (await params).step, () => identityLinkRuntime(request));
}
export { handle as GET, handle as POST };
