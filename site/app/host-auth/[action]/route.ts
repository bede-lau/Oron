/**
 * Provider sign-in steps for a composed host (docs/vercel-runtime/OIDC.md). The host decides whether the
 * feature exists: with no sign-in runtime every step is not found.
 */
import { fencedApi } from "@/lib/host/cutover/runtime";
import { hostAuthRoute } from "@/lib/host/oidc/http";
import { hostAuthRuntime } from "@/lib/host/oidc/runtime";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ action: string }> };

// With the cutover write fence off (the default) the step runs as it is. With it on, the provider's redirect
// (GET .../callback) is admitted before it runs, so a frozen host never spends an attempt or a provider code,
// and any step whose write is refused answers 503 instead of reporting a result.
async function handle(request: Request, { params }: Context) {
  const action = (await params).action;
  return fencedApi((admitted: Request) => hostAuthRoute(admitted, action, () => hostAuthRuntime(admitted)))(request);
}

export { handle as GET, handle as POST };
