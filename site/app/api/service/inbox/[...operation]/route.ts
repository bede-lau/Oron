/**
 * Inbox bridge service operations, `POST /api/service/inbox/{operation}`.
 *
 * Sites: unchanged. The platform edge has checked the service bearer; the request goes to the existing
 * handler, which applies `serviceOwner()`.
 * Vercel: only the signed ingress (lib/host/vercel/inbox-ingress.ts). The existing handler and its
 * private-Site flags are never reached on this host for any path under /api/service/inbox/, so passing those
 * flags through cannot open the inbox. Off by default.
 */
import { DELETE as apiDelete, GET as apiGet, PATCH as apiPatch, POST as apiPost } from "@/app/api/[...path]/route";
import { inboxIngressHost, signedInboxIngress } from "@/lib/host/vercel/inbox-ingress";
import { inboxServiceRequest } from "@/lib/oron/inbox-api";

export const dynamic = "force-dynamic";

const PREFIX = "/api/service/inbox/";
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

async function signed(request: Request) {
  const path = new URL(request.url).pathname;
  // One segment only: a longer path never selects an operation by its first segment.
  const operation = path.startsWith(PREFIX) ? path.slice(PREFIX.length) : "";
  return signedInboxIngress(request, operation === "image-event" ? "" : operation, async (owner, verified) => json(await inboxServiceRequest(owner, verified, operation)));
}

export async function POST(request: Request) { return inboxIngressHost() ? signed(request) : apiPost(request); }
export async function GET(request: Request) { return inboxIngressHost() ? signed(request) : apiGet(request); }
export async function DELETE(request: Request) { return inboxIngressHost() ? signed(request) : apiDelete(request); }
export async function PATCH(request: Request) { return inboxIngressHost() ? signed(request) : apiPatch(request); }
