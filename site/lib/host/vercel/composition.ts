/**
 * Vercel host composition root. The native Next.js build aliases `cloudflare:workers` to this module
 * (next.config.ts, ORON_HOST=vercel), so application modules keep their existing imports.
 *
 * Scope today: a private preview candidate with synthetic identities and one explicitly named storage mode:
 * `synthetic-fixture` (in memory) or `hosted-synthetic` (a hosted store that holds a verified restore of
 * synthetic data). Everything is closed unless the deployment is a Vercel preview and a mode is named. One mode
 * never stands in for the other, and there is no fallback to production Sites or local files. No provider
 * credential is readable by the application.
 */
import { headers } from "next/headers";
import { after } from "next/server";
import { createFixtureD1 } from "./fixture-d1";
import { createFixtureR2 } from "./fixture-r2";
import { FIXTURE_SCHEMA } from "./fixture-schema";
import { HOSTED_SYNTHETIC_MODE, gatedHostedStores, readHostedConfig } from "../persistence/hosted";
import { connectHostedStores } from "./hosted-connect";
import { PREVIEW_LIMITS, PREVIEW_OWNER_ID, PREVIEW_SESSION_COOKIE, previewSecret, verifyPreviewSession } from "./preview-identity";

export const HOST_KIND = "vercel" as const;
export const FIXTURE_STORAGE_MODE = "synthetic-fixture";
/** Non-secret settings the preview may read. Credentials, signing secrets and the token key are never exposed. */
export const PREVIEW_ENV_ALLOW_LIST = ["SITE_ORIGIN", "ORON_CUTOVER_FENCE"] as const;

type Fixture = { DB: D1Database; BUCKET: R2Bucket };
const FIXTURE_SLOT = Symbol.for("oron.host.vercel.fixture");
const slots = globalThis as unknown as Record<symbol, Fixture | undefined>;

/** True only for a Vercel preview deployment that names the fixture mode. Production is always closed. */
export function previewFixtureEnabled(source: NodeJS.ProcessEnv = process.env) {
  return source.VERCEL_ENV === "preview" && source.ORON_VERCEL_STORAGE === FIXTURE_STORAGE_MODE;
}

function fixture(): Fixture | undefined {
  if (!previewFixtureEnabled()) return undefined;
  return slots[FIXTURE_SLOT] ??= {
    // The synthetic owner is pinned at creation, so no request performs a first-owner transition.
    DB: createFixtureD1(FIXTURE_SCHEMA, database => {
      database.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").run(PREVIEW_OWNER_ID, Date.now());
    }),
    BUCKET: createFixtureR2(),
  };
}

/** True only for a Vercel preview deployment that names the hosted synthetic mode. Production is always closed. */
export function previewHostedEnabled(source: NodeJS.ProcessEnv = process.env) {
  return source.VERCEL_ENV === "preview" && source.ORON_VERCEL_STORAGE === HOSTED_SYNTHETIC_MODE;
}
const previewEnabled = () => previewFixtureEnabled() || previewHostedEnabled();

const HOSTED_SLOT = Symbol.for("oron.host.vercel.hosted");
const hostedSlots = globalThis as unknown as Record<symbol, { key: string; stores: Fixture } | undefined>;

/**
 * The hosted synthetic store, behind the restore gate. Incomplete configuration leaves storage closed; it never
 * selects the fixture. The tokens are read here only and are not readable through `env`.
 */
function hosted(): Fixture | undefined {
  if (!previewHostedEnabled()) return undefined;
  const settings = readHostedConfig(process.env);
  if (!settings.ok) return undefined;
  const key = `${settings.config.databaseUrl}\n${settings.config.manifestDigest}`;
  const held = hostedSlots[HOSTED_SLOT];
  if (held?.key === key) return held.stores;
  const stores = gatedHostedStores(connectHostedStores(settings.config), settings.config.manifestDigest);
  hostedSlots[HOSTED_SLOT] = { key, stores };
  return stores;
}

function read(name: string | symbol): unknown {
  if (name === "DB" || name === "BUCKET") return (fixture() ?? hosted())?.[name];
  if (typeof name === "string" && (PREVIEW_ENV_ALLOW_LIST as readonly string[]).includes(name) && previewEnabled()) return process.env[name];
  return undefined;
}

export const env = new Proxy({}, {
  get: (_target, name) => read(name),
  has: (_target, name) => read(name) !== undefined,
  set: () => false,
  defineProperty: () => false,
  deleteProperty: () => false,
}) as Cloudflare.Env;

/** Keeps the function alive for the work after the response. Outside a request it throws, as on Workers. */
export function waitUntil(promise: Promise<unknown>): void {
  after(() => promise);
}

function sessionSecret() {
  return previewEnabled() ? previewSecret(process.env.ORON_PREVIEW_IDENTITY_SECRET) : null;
}

function sessionCookie(cookieHeader: string | null) {
  const values = (cookieHeader ?? "").split(";").map(part => part.trim()).filter(part => part.startsWith(`${PREVIEW_SESSION_COOKIE}=`)).map(part => part.slice(PREVIEW_SESSION_COOKIE.length + 1));
  return values.length === 1 ? values[0] : null;
}

/**
 * The account identity for this request, in the header shape `app/chatgpt-auth.ts` reads. It is built only
 * from the verified preview session. Request headers named `oai-authenticated-user-*` are never copied.
 */
export async function trustedIdentityHeaders(): Promise<Headers> {
  // Reading the request first keeps every identity-gated page dynamic; none may be prerendered at build time.
  const request = await headers();
  const trusted = new Headers();
  const secret = sessionSecret();
  if (!secret) return trusted;
  const identity = await verifyPreviewSession(sessionCookie(request.get("cookie")), secret);
  if (!identity) return trusted;
  trusted.set("oai-authenticated-user-id", identity.userId);
  trusted.set("oai-authenticated-user-email", identity.email);
  if (identity.fullName) {
    trusted.set("oai-authenticated-user-full-name", encodeURIComponent(identity.fullName));
    trusted.set("oai-authenticated-user-full-name-encoding", "percent-encoded-utf-8");
  }
  return trusted;
}

function safeReturn(value: string | null) {
  if (!value?.startsWith("/") || value.startsWith("//")) return "/";
  try {
    const url = new URL(value, "https://app.local");
    if (url.origin !== "https://app.local" || /^\/(signin-with-chatgpt|signout-with-chatgpt|callback|host-access)(\/|$)/.test(url.pathname)) return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}

const PRIVATE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };
const plain = (status: number, message: string) => new Response(message, { status, headers: { ...PRIVATE, "Content-Type": "text/plain; charset=utf-8" } });
const cookie = (value: string, maxAge: number) => `${PREVIEW_SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

/** Sign-in and sign-out for the private preview. The session token is posted in a form body, never in a URL. */
export async function accessRoute(request: Request, action: string): Promise<Response> {
  const secret = sessionSecret();
  if (!secret) return plain(503, "Preview access is not configured.");
  if (action !== "signin" && action !== "signout") return plain(404, "Not found.");
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  // The server may bind a different name than the one the browser used, so compare against the Host it addressed.
  const host = request.headers.get("host") ?? url.host;
  let sameHost = true;
  if (origin) { try { sameHost = new URL(origin).host === host; } catch { sameHost = false; } }
  if (!sameHost || request.headers.get("sec-fetch-site") === "cross-site") return plain(403, "Open the preview and try again.");
  const returnTo = safeReturn(url.searchParams.get("return_to"));
  if (action === "signout") {
    return new Response(null, { status: request.method === "POST" ? 303 : 302, headers: { ...PRIVATE, Location: returnTo, "Set-Cookie": cookie("", 0) } });
  }
  if (request.method === "GET") {
    const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Oron private preview</title><body style="font:16px system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">Oron private preview</h1><p>Synthetic identities and synthetic data only.</p><form method="post"><label for="token">Preview session token</label><br><textarea id="token" name="token" rows="6" required autocomplete="off" spellcheck="false" style="width:100%;margin:.5rem 0"></textarea><button type="submit">Continue</button></form></body></html>`;
    return new Response(page, { headers: { ...PRIVATE, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" } });
  }
  if (!(request.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) return plain(415, "Use the preview sign-in form.");
  const body = await request.text();
  if (body.length > PREVIEW_LIMITS.maxTokenChars * 2) return plain(413, "The token is too long.");
  const token = (new URLSearchParams(body).get("token") ?? "").trim();
  const identity = await verifyPreviewSession(token, secret);
  if (!identity) return plain(401, "That preview session token is not valid.");
  const maxAge = Math.max(1, Math.floor((identity.expiresAt - Date.now()) / 1000));
  return new Response(null, { status: 303, headers: { ...PRIVATE, Location: returnTo, "Set-Cookie": cookie(token, maxAge) } });
}
