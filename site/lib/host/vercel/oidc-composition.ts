/**
 * Composition root for the Vercel host with provider sign-in. It is `composition.ts` unchanged, plus three
 * things: sign-in with the configured OIDC provider (`hostAuth`), the account link's new-host runtime
 * (`identityLink`), and an identity for application requests that is the canonical Oron ID the verified
 * provider account is linked to, and nothing else.
 *
 * It is selected at build time by `ORON_HOST_AUTH=oidc` (next.config.ts) and does nothing unless the same
 * setting is present at run time. In that mode there is no fallback to the preview session: a missing or
 * malformed setting leaves every request signed out and the sign-in routes not found.
 *
 * An account that is signed in but not linked has no Oron identity. A linked student receives only their own
 * canonical ID; whether that ID may act is still decided, per request, by the existing workspace grant check.
 * This sign-in is not Google connector consent: it grants no access to anyone's data sources.
 */
import { headers } from "next/headers";
import * as base from "./composition";
import { OIDC_PATHS, oidcSettings } from "../oidc/config";
import { keySetCache, safeReturnPath } from "../oidc/flow";
import { requestIdentity, type HostAuthRuntime } from "../oidc/http";
import { linkSettings } from "../oidc/link-settings";
import { linkedIdentityHeaders, type NewHostRuntime } from "../identity-link/http";
import { resolveLinkedAccount } from "../identity-link/new-host";
import { storeAccountDirectory } from "../identity-link/sites";
import { hostDatabase } from "../cutover/runtime";

export * from "./composition";

export const HOST_AUTH_SETTING = "ORON_HOST_AUTH";
export const HOST_AUTH_OIDC = "oidc";
/** Shown where the application displays an address. It is not an address and is never an account key. */
const LINKED_DISPLAY = "account@linked.invalid";

const settings = () => process.env as Record<string, unknown>;
export const hostAuthEnabled = () => process.env[HOST_AUTH_SETTING] === HOST_AUTH_OIDC;

/**
 * The base environment exposes storage and one setting. A student's grant check also needs to know who is
 * enrolled, so in sign-in mode this root passes that one setting through as well. Without it every student is
 * "unavailable" on this host: a student link is refused and a linked student has no workspace.
 */
export const STUDENT_ENROLLMENT_SETTING = "STUDENT_JOURNAL_PARTICIPANTS";
const extra = (name: string | symbol) => name === STUDENT_ENROLLMENT_SETTING && hostAuthEnabled() ? process.env[STUDENT_ENROLLMENT_SETTING] : undefined;
export const env = new Proxy({}, {
  get: (_target, name) => extra(name) ?? (base.env as unknown as Record<string | symbol, unknown>)[name],
  has: (_target, name) => extra(name) !== undefined || name in base.env,
  set: () => false,
  defineProperty: () => false,
  deleteProperty: () => false,
}) as Cloudflare.Env;
const keys = keySetCache();
/** Only the configured token endpoint and key set address are ever passed here (lib/host/oidc/flow.ts). */
const deps = { fetch: (input: string, init: RequestInit) => fetch(input, init), keys };

function auth(): HostAuthRuntime | null {
  if (!hostAuthEnabled()) return null;
  const parsed = oidcSettings(settings()), raw = base.env.DB;
  // The same binding the application stores through: the configured store (fixture or hosted, behind its restore
  // gate), and behind the cutover write fence when that is on. Sign-in and link rows are never written around it.
  return parsed && raw ? { settings: parsed, store: hostDatabase(raw), deps } : null;
}

/** The sign-in runtime for `app/host-auth`, or null (404). */
export async function hostAuth(): Promise<HostAuthRuntime | null> {
  return auth();
}

/** The account link's new-host runtime for `app/account-link`, or null (404). Its session is the OIDC session. */
export async function identityLink(): Promise<NewHostRuntime | null> {
  const rt = auth(), link = rt && await linkSettings(settings());
  if (!rt || !link) return null;
  // The link accepts exactly the provider and client this host signs people in with.
  if (!link.config.providers.some(p => p.issuer === rt.settings.config.issuer && p.audience === rt.settings.config.clientId)) return null;
  if (link.config.targets.find(target => target.id === link.targetId)?.origin !== rt.settings.config.origin) return null;
  return {
    role: "new-host", config: link.config, store: rt.store, targetId: link.targetId, keys: link.keys, directory: storeAccountDirectory,
    session: async request => { const identity = await requestIdentity(rt, request.headers.get("cookie")); return identity ? { identity } : null; },
  };
}

export async function trustedIdentityHeaders(): Promise<Headers> {
  if (!hostAuthEnabled()) return base.trustedIdentityHeaders();
  // Reading the request first keeps every identity-gated page dynamic.
  const request = await headers();
  const rt = auth(), link = rt && await linkSettings(settings());
  if (!rt || !link) return new Headers();
  const identity = await requestIdentity(rt, request.get("cookie"));
  return linkedIdentityHeaders({ store: rt.store, config: link.config }, identity ? { identity } : null, LINKED_DISPLAY);
}

const PRIVATE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };

/**
 * The application's sign-in and sign-out addresses (rewritten here by next.config.ts). They only redirect to
 * fixed local paths: sign-in to the provider sign-in, or to the account link when this browser is signed in
 * but not linked; sign-out to the sign-out page, which needs a deliberate same-origin POST.
 */
export async function accessRoute(request: Request, action: string): Promise<Response> {
  if (!hostAuthEnabled()) return base.accessRoute(request, action);
  const rt = auth();
  if (!rt || (action !== "signin" && action !== "signout")) return new Response("Not found.", { status: 404, headers: { ...PRIVATE, "Content-Type": "text/plain; charset=utf-8" } });
  const returnTo = new URL(request.url).searchParams.get("return_to");
  const query = returnTo ? `?return_to=${encodeURIComponent(returnTo)}` : "";
  let location = `${action === "signin" ? OIDC_PATHS.signin : OIDC_PATHS.signout}${query}`;
  const identity = action === "signin" ? await requestIdentity(rt, request.headers.get("cookie")) : null;
  if (identity) {
    // Already signed in. A linked account goes where it was going; only an account with no mapping is offered the link.
    const link = await linkSettings(settings());
    const account = link && await resolveLinkedAccount(rt.store, link.config, identity, Date.now());
    location = account ? safeReturnPath(returnTo) : (await identityLink()) ? "/account-link/begin" : "/";
  }
  return new Response(null, { status: 303, headers: { ...PRIVATE, Location: location } });
}
