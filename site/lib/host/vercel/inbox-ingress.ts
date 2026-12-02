/**
 * Signed ingress for the personal inbox bridge on the Vercel host.
 *
 * On Sites the platform edge checks the bridge's service bearer before the Worker runs, and `serviceOwner()`
 * only reads two private-Site flags. Vercel has no such edge, so those flags must never open this path there.
 * Here the bridge proves possession of a dedicated secret with an HMAC over the exact request, and the owner
 * it acts for is named in configuration: the first-visitor `owner` key is never read.
 *
 * Off unless all four settings are present (the names are proposals to the core workstream):
 *   ORON_INBOX_INGRESS=signed, ORON_INBOX_INGRESS_SECRET (32+ characters), ORON_INBOX_INGRESS_OWNER, SITE_ORIGIN.
 *
 * Proof, on every request:
 *   Authorization: Oron-Inbox-HMAC-v1 <hex>   X-Oron-Timestamp: <unix seconds>   X-Oron-Nonce: <32 hex>
 *   HMAC-SHA256(secret, lines: version, method, audience origin, path, operation, timestamp, nonce,
 *   content type, SHA-256 of the body bytes)
 * so a proof cannot be moved to another deployment, path, operation or body, or used twice.
 *
 * Order: signature and clock (no store access), then the caller's write admission, then the nonce claim, then
 * the operation. A frozen source therefore refuses before the nonce or any event is consumed. Every answer
 * after a valid signature carries a receipt over operation, nonce, status and the response body.
 */
import * as host from "cloudflare:workers";
import { HttpError } from "@/lib/oron/auth";
import { RecordNotSavedError, db } from "@/lib/oron/store";
import { isFreezeRefusal } from "@/lib/host/cutover/admission";
import { fencedApi } from "@/lib/host/cutover/runtime";
import { VERCEL_FUNCTION_BODY_LIMIT_BYTES } from "@/lib/host/request-limits";

export const INBOX_INGRESS_VERSION = "oron-inbox-ingress-v1";
export const INBOX_RECEIPT_VERSION = "oron-inbox-receipt-v1";
export const INBOX_INGRESS_SCHEME = "Oron-Inbox-HMAC-v1";
export const INBOX_RECEIPT_HEADER = "X-Oron-Inbox-Receipt";
export const INBOX_INGRESS_LIMITS = { skewSeconds: 300, nonceTtlSeconds: 900, minSecretChars: 32, pruneRows: 200 } as const;
/** The operations the bridge uses. Owner setup and status are not service operations on this host. */
export const INBOX_INGRESS_OPERATIONS = ["connect", "events", "image-event", "outbox", "ack", "invalidate", "class-window"] as const;
const NONCE_PREFIX = "inbox-ingress:nonce:";

export type InboxIngressConfig = { secret: string; owner: string; audience: string };

export function inboxIngressHost() { return (host as unknown as { HOST_KIND?: unknown }).HOST_KIND === "vercel"; }

/** Null unless this is the Vercel host and every setting is present and well formed. */
export function inboxIngressConfig(source: Record<string, string | undefined> = process.env): InboxIngressConfig | null {
  if (!inboxIngressHost() || source.ORON_INBOX_INGRESS !== "signed") return null;
  const secret = source.ORON_INBOX_INGRESS_SECRET ?? "", owner = source.ORON_INBOX_INGRESS_OWNER ?? "";
  if (secret.length < INBOX_INGRESS_LIMITS.minSecretChars || !owner || owner.length > 200 || owner !== owner.trim()) return null;
  let audience: URL;
  try { audience = new URL(source.SITE_ORIGIN ?? ""); } catch { return null; }
  // HTTPS only: the proof names this origin, and the platform serves functions over TLS.
  if (audience.protocol !== "https:") return null;
  if (audience.origin === "null" || audience.pathname !== "/" || audience.search || audience.hash || audience.username || audience.password) return null;
  return { secret, owner, audience: audience.origin };
}

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
async function hmac(secret: string, message: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}
function constantTimeEqual(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let index = 0; index < Math.max(x.length, y.length); index += 1) diff |= (x[index] ?? 0) ^ (y[index] ?? 0);
  return diff === 0;
}
const sha256 = async (bytes: Uint8Array) => hex(await crypto.subtle.digest("SHA-256", bytes as BufferSource));

export type InboxProofInput = { secret: string; audience: string; path: string; operation: string; timestamp: string; nonce: string; contentType: string; body: Uint8Array };
export async function signInboxRequest(input: InboxProofInput) {
  return hmac(input.secret, [INBOX_INGRESS_VERSION, "POST", input.audience, input.path, input.operation, input.timestamp, input.nonce, input.contentType, await sha256(input.body)].join("\n"));
}
export async function signInboxReceipt(input: { secret: string; operation: string; nonce: string; status: number; body: Uint8Array }) {
  return hmac(input.secret, [INBOX_RECEIPT_VERSION, input.operation, input.nonce, String(input.status), await sha256(input.body)].join("\n"));
}

const json = (data: unknown, status: number) => Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const unauthorized = () => json({ error: "Unauthorized" }, 401);

/** The body bytes, or null when the declared or actual size is over `limit`. */
export async function boundedBody(request: Request, limit: number) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    size += next.value.byteLength;
    if (size > limit) { await reader.cancel(); return null; }
    chunks.push(next.value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}

/**
 * The origin this request was addressed to, by the host contract: the platform routes a request to this
 * deployment by its `Host` (a domain attached to the project) and serves functions over TLS only. Nothing a
 * caller can add is consulted: not `X-Forwarded-Host`, `X-Forwarded-Proto` or `Forwarded`, and not
 * `request.url`, which the server may build from a bound name. A request without a single plain `Host` has none.
 */
export function inboxEffectiveOrigin(request: Request): string | null {
  const host = request.headers.get("host") ?? "";
  if (!host || host.length > 255 || !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return null;
  try { return new URL(`https://${host}`).origin; } catch { return null; }
}

export type InboxIngressRun = (owner: string, request: Request) => Promise<Response>;

/**
 * Verifies one signed bridge request and runs `run` for the configured owner with the verified body.
 * `operation` is the route's own value, never the client's; `limit` bounds the body before it is hashed.
 */
export async function signedInboxIngress(request: Request, operation: string, run: InboxIngressRun, options: { limit?: number; now?: () => number } = {}): Promise<Response> {
  const config = inboxIngressConfig();
  if (!config) return json({ error: "Signed inbox ingress is not enabled on this host." }, 403);
  if (request.method !== "POST" || !(INBOX_INGRESS_OPERATIONS as readonly string[]).includes(operation)) return json({ error: "Inbox operation not found." }, 404);
  const path = `/api/service/inbox/${operation}`;
  if (new URL(request.url).pathname !== path) return json({ error: "Inbox operation not found." }, 404);
  // Before the body is read: a proof made for the configured origin is not accepted on any other name that
  // reaches these settings (an alias, a generated deployment URL, a second domain).
  if (inboxEffectiveOrigin(request) !== config.audience) return json({ error: "Inbox ingress is not served on this origin." }, 421);
  const timestamp = request.headers.get("x-oron-timestamp") ?? "", nonce = request.headers.get("x-oron-nonce") ?? "";
  const authorization = request.headers.get("authorization") ?? "", contentType = request.headers.get("content-type") ?? "";
  const presented = authorization.startsWith(`${INBOX_INGRESS_SCHEME} `) ? authorization.slice(INBOX_INGRESS_SCHEME.length + 1).trim() : "";
  if (!/^\d{9,11}$/.test(timestamp) || !/^[a-f0-9]{32}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(presented)) return unauthorized();
  const now = (options.now ?? Date.now)();
  const body = await boundedBody(request, Math.min(options.limit ?? VERCEL_FUNCTION_BODY_LIMIT_BYTES, VERCEL_FUNCTION_BODY_LIMIT_BYTES));
  // An oversized body is refused without a receipt: nothing about the caller is established yet.
  if (!body) return json({ error: "The incoming message is too large." }, 413);
  const expected = await signInboxRequest({ secret: config.secret, audience: config.audience, path, operation, timestamp, nonce, contentType, body });
  if (!constantTimeEqual(expected, presented)) return unauthorized();
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > INBOX_INGRESS_LIMITS.skewSeconds) return unauthorized();

  // From here the caller is the bridge. The admission scope opens before the nonce is claimed.
  const admitted = fencedApi(async (_admitted: Request) => {
    void _admitted;
    try {
      // The enrolled owner must be the owner of the store this deployment is attached to. This is a check
      // only: the stored value is never used as the owner, and a store without one is refused.
      const stored = await db().prepare("SELECT value FROM keys WHERE key='owner'").first<{ value: string }>();
      if (!stored || stored.value !== config.owner) return json({ error: "Inbox ingress is not enrolled for this store." }, 409);
      const claimed = await db().prepare("INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)").bind(NONCE_PREFIX + nonce, operation, now).run();
      if (!claimed.meta.changes) return unauthorized();
      await db().prepare("DELETE FROM keys WHERE key IN (SELECT key FROM keys WHERE key>=? AND key<? AND updated_at<? LIMIT ?)")
        .bind(NONCE_PREFIX, NONCE_PREFIX + "\uffff", now - INBOX_INGRESS_LIMITS.nonceTtlSeconds * 1000, INBOX_INGRESS_LIMITS.pruneRows).run();
      const headers = new Headers({ "content-type": contentType });
      return await run(config.owner, new Request(request.url, { method: "POST", headers, body: body as BodyInit }));
    } catch (error) {
      if (isFreezeRefusal(error)) throw error;
      // The same mapping the existing handler applies to an inbox service operation.
      if (error instanceof RecordNotSavedError) return json({ error: error.message, code: error.code }, 409);
      if (error instanceof HttpError) return json({ error: error.message }, error.status >= 400 && error.status <= 599 ? error.status : 502);
      if (error instanceof TypeError || error instanceof RangeError) return json({ error: error.message }, 400);
      console.error("Oron inbox ingress failed", error instanceof Error ? error.name : "unknown");
      return json({ error: "Something went wrong. Please try again." }, 500);
    }
  });
  const response = await admitted(request);
  const answer = new Uint8Array(await response.arrayBuffer());
  const headers = new Headers(response.headers);
  headers.set(INBOX_RECEIPT_HEADER, await signInboxReceipt({ secret: config.secret, operation, nonce, status: response.status, body: answer }));
  return new Response(answer.byteLength ? answer as BodyInit : null, { status: response.status, headers });
}
