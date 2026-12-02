/**
 * Provider sign-in steps for a composed host (docs/vercel-runtime/OIDC.md). The host decides whether the
 * feature exists: with no sign-in runtime every step is not found.
 */
import { hostAuthRoute } from "@/lib/host/oidc/http";
import { hostAuthRuntime } from "@/lib/host/oidc/runtime";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ action: string }> };

async function handle(request: Request, { params }: Context) {
  return hostAuthRoute(request, (await params).action, () => hostAuthRuntime(request));
}

export { handle as GET, handle as POST };
