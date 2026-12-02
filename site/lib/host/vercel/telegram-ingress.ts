/**
 * Telegram webhook ingress on the Vercel host, in place of the public relay Site.
 *
 * On Sites the private app cannot be reached by Telegram, so a separate relay Site (`telegram-relay/`) checks
 * Telegram's secret header and a bounded JSON body and forwards the update with the Sites service bearer.
 * Vercel has no private audience: Telegram reaches this function directly, so the relay's checks run here, in
 * the relay's order, before the application's own handler. The answer is the relay's too: `OK` or a generic
 * refusal, never the application's body.
 *
 * Off unless all three settings are present (read from `process.env` here only, on the Vercel host only):
 *   ORON_TELEGRAM_INGRESS=direct, TELEGRAM_WEBHOOK_SECRET (16+ characters, the value registered with
 *   Telegram as `secret_token`), SITE_ORIGIN (HTTPS; the webhook is served on that origin only).
 *
 * Order: settings, path, method, routed origin, secret, content type, bounded body, JSON with an update id,
 * then the write admission, then the application handler (durable insert, claim, provider dispatch).
 * A frozen source therefore refuses with 503 before the update is stored or any provider is called, and
 * Telegram retries it.
 */
import * as host from "cloudflare:workers";
import { fencedApi, retainStarted } from "@/lib/host/cutover/runtime";
import { acceptTelegramUpdate } from "@/lib/oron/telegram";
import { boundedBody, inboxEffectiveOrigin } from "./inbox-ingress";

export const TELEGRAM_INGRESS_PATH = "/api/telegram/webhook";
/** The relay's bound, in bytes. */
export const TELEGRAM_INGRESS_MAX_BYTES = 150_000;
export const TELEGRAM_INGRESS_MIN_SECRET_CHARS = 16;

export function telegramIngressHost() { return (host as unknown as { HOST_KIND?: unknown }).HOST_KIND === "vercel"; }

export function telegramIngressConfig(source: Record<string, string | undefined> = process.env): { secret: string; origin: string } | null {
  if (!telegramIngressHost() || source.ORON_TELEGRAM_INGRESS !== "direct") return null;
  const secret = source.TELEGRAM_WEBHOOK_SECRET ?? "";
  // Telegram's own alphabet for `secret_token`; the length floor is the one registration requires.
  if (secret.length < TELEGRAM_INGRESS_MIN_SECRET_CHARS || !/^[A-Za-z0-9_-]{1,256}$/.test(secret)) return null;
  let site: URL;
  try { site = new URL(source.SITE_ORIGIN ?? ""); } catch { return null; }
  if (site.protocol !== "https:" || site.pathname !== "/" || site.search || site.hash || site.username || site.password) return null;
  return { secret, origin: site.origin };
}

function equal(a: string | null, b: string) {
  if (typeof a !== "string" || !a || a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}
const answer = (status: number) => new Response(status === 200 ? "OK" : "Request unavailable.", { status, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain", "X-Content-Type-Options": "nosniff" } });

export async function telegramIngress(request: Request): Promise<Response> {
  const config = telegramIngressConfig();
  const url = new URL(request.url);
  if (url.pathname !== TELEGRAM_INGRESS_PATH || url.search) return answer(404);
  if (request.method !== "POST") return answer(405);
  if (!config) return answer(503);
  // Served on the canonical origin only; forwarding headers and `request.url` do not decide this.
  if (inboxEffectiveOrigin(request) !== config.origin) return answer(404);
  if (!equal(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), config.secret)) return answer(401);
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "")) return answer(415);
  let update: unknown;
  try {
    if (!request.body) return answer(413);
    const body = await boundedBody(request, TELEGRAM_INGRESS_MAX_BYTES);
    if (!body) return answer(413);
    try { update = JSON.parse(new TextDecoder().decode(body)); } catch { return answer(400); }
    if (!update || !Number.isSafeInteger((update as { update_id?: unknown }).update_id)) return answer(400);
  } catch { return answer(503); }
  // The admission opens before the update is stored or anything is dispatched. A freeze refusal is the
  // fence's own 503, which Telegram retries.
  const admitted = fencedApi(async (_admitted: Request) => {
    void _admitted;
    const workers = host as unknown as { waitUntil(promise: Promise<unknown>): void };
    return acceptTelegramUpdate(update, { waitUntil: promise => workers.waitUntil(retainStarted(promise)) });
  });
  let response: Response;
  try { response = await admitted(request); } catch { return answer(503); }
  if (response.status === 503 && response.headers.get("retry-after")) {
    // The fence's refusal keeps its retry hint; its body is not passed on.
    const refused = answer(503); refused.headers.set("Retry-After", response.headers.get("retry-after")!); await response.body?.cancel(); return refused;
  }
  await response.body?.cancel();
  // As the relay: anything but success from the handler asks Telegram to retry, and no handler body leaves.
  return answer(response.ok ? 200 : 503);
}
