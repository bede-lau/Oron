// Telegram webhook. On Sites this path is reached only through the relay Site and the platform edge, and the
// existing handler answers it unchanged. On the Vercel host Telegram calls it directly, so the relay's checks
// run first (lib/host/vercel/telegram-ingress.ts).
import { DELETE as apiDelete, GET as apiGet, PATCH as apiPatch, POST as apiPost } from "@/app/api/[...path]/route";
import { telegramIngress, telegramIngressHost } from "@/lib/host/vercel/telegram-ingress";

export const dynamic = "force-dynamic";
// The handler answers after generation and delivery; the relay allows 180 seconds for it.
export const maxDuration = 300;

const route = (sites: (request: Request) => Promise<Response>) => (request: Request) => telegramIngressHost() ? telegramIngress(request) : sites(request);
export const GET = route(apiGet);
export const POST = route(apiPost);
export const DELETE = route(apiDelete);
export const PATCH = route(apiPatch);
