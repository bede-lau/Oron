/**
 * Account link steps (docs/vercel-runtime/IDENTITY.md). The host decides whether the feature exists: with no
 * link runtime every step is not found. No account, origin or redirect address is read from the request.
 */
import { fencedApi } from "@/lib/host/cutover/runtime";
import { accountLinkRoute } from "@/lib/host/identity-link/http";
import { identityLinkRuntime } from "@/lib/host/identity-link/runtime";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ step: string }> };

// With the cutover write fence on, a step whose write is refused answers 503 and changes nothing.
async function handle(request: Request, { params }: Context) {
  const step = (await params).step;
  return fencedApi((admitted: Request) => accountLinkRoute(admitted, step, () => identityLinkRuntime(admitted)))(request);
}
export { handle as GET, handle as POST };
