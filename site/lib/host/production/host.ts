/**
 * The production host's composition, as a function of its settings and a store connector, so it can be
 * exercised with synthetic stores. `lib/host/vercel/production-composition.ts` binds it to the process
 * environment and the hosted connector; nothing else may.
 *
 * Closed means: no storage, no identity, sign-in and link routes not found. It is closed for an absent or
 * invalid setting, another deployment or host, a store pair without the approved verified restore, another
 * owner than the one named, or no activation record for that restored generation.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createGate, gatedD1, gatedR2 } from "../persistence/gate";
import { MigrationError, RESERVED_OBJECT_PREFIX, assertRestoreVerified } from "../persistence/rehearsal";
import type { HostedConfig } from "../persistence/hosted";
import { OIDC_PATHS } from "../oidc/config";
import { keySetCache, safeReturnPath } from "../oidc/flow";
import { requestIdentity, type HostAuthRuntime } from "../oidc/http";
import { linkedIdentityHeaders, type NewHostRuntime } from "../identity-link/http";
import { resolveLinkedAccount } from "../identity-link/new-host";
import type { LinkSettings } from "../oidc/link-settings";
import { activationGuard, activeCheck, guardedBucket, readActivation } from "./control";
import { PRODUCTION, PRODUCTION_ENROLLMENT_CONTRACTS, PRODUCTION_ENV_CONTRACTS, readProductionConfig, readProductionLink, type ProductionConfig } from "./config";

export type ProductionPorts = {
  env: Record<string, string | undefined>;
  connect(config: HostedConfig): { db: D1Database; bucket: R2Bucket };
  /** The cutover fence binding (lib/host/cutover/runtime.ts `hostDatabase`), injected to keep this module free of the host alias. */
  fenced(db: D1Database): D1Database;
  requestHeaders(): Promise<Pick<Headers, "get">>;
  directory: NewHostRuntime["directory"];
  after(work: () => Promise<unknown>): void;
};
const LINKED_DISPLAY = "account@linked.invalid";
const PRIVATE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };
const notFound = () => new Response("Not found.", { status: 404, headers: { ...PRIVATE, "Content-Type": "text/plain; charset=utf-8" } });

export function createProductionHost(ports: ProductionPorts) {
  type Opened = { observedActive: boolean; key: string; config: ProductionConfig; link: Promise<LinkSettings | null>; gated: D1Database; bucket: R2Bucket; guards: WeakMap<D1Database, D1Database>; requireActive: () => Promise<void> };
  let opened: Opened | null = null;
  const keys = keySetCache();
  /** Set only around this host's own code-for-token exchange, so that one request can be told from application traffic. */
  const signIn = new AsyncLocalStorage<string>();
  const deps = { fetch: (input: string, init: RequestInit) => signIn.run(input, () => fetch(input, init)), keys };

  /** Settings are read on every call, so a changed environment is seen; the connection is reused while they match. */
  function open(): Opened | null {
    const parsed = readProductionConfig(ports.env);
    if (!parsed.ok) { opened = null; return null; }
    const config = parsed.config;
    const key = JSON.stringify([config, ports.env["ORON_IDENTITY_LINK_CONFIG"], ports.env["ORON_IDENTITY_LINK_KEYS"], ports.env["ORON_IDENTITY_LINK_TARGET"]]);
    if (opened?.key === key) return opened;
    const stores = ports.connect(config.stores);
    const link = readProductionLink(ports.env, config).catch(() => null);
    // One check in front of every statement and object call: valid link settings, the approved verified pair, the
    // named owner, and an activation record for exactly that generation. A failure is thrown and checked again next time.
    const gate = createGate(async () => {
      if (!await link) throw new MigrationError("not_verified", "This host's account-link settings are absent or invalid.");
      await assertRestoreVerified(stores, config.stores.manifestDigest);
      const owner = await stores.db.prepare("SELECT value FROM keys WHERE key='owner'").first<string>("value");
      if (owner !== config.owner) throw new MigrationError("not_verified", "This store's owner is not the one this host was configured for.");
      const activation = await readActivation(stores.db);
      if (activation?.state.generation !== config.stores.manifestDigest) throw new MigrationError("not_verified", "This store is not staged for the approved export.");
    });
    const gated = gatedD1(stores.db, gate), bucket = gatedR2(stores.bucket, gate, RESERVED_OBJECT_PREFIX);
    // Application writes require a deployment set to `active` and a store that is `active` for this generation.
    const check = activeCheck(gated, config.stores.manifestDigest, config.stage === "active");
    const host: Opened = { observedActive: false, key, config, link, gated, bucket, guards: new WeakMap(),
      // Every check also records what it saw, which is what decides whether provider settings are readable.
      requireActive: async () => { try { await check(); host.observedActive = true; } catch (error) { host.observedActive = false; throw error; } } };
    host.bucket = guardedBucket(bucket, host.requireActive);
    return opened = host;
  }

  function read(name: string | symbol): unknown {
    const host = open();
    if (!host || typeof name !== "string") return undefined;
    if (name === "DB") return host.gated;
    if (name === "BUCKET") return host.bucket;
    // The write fence is always on for this host.
    if (name === "ORON_CUTOVER_FENCE") return "synthetic";
    if (name === "SITE_ORIGIN") return host.config.origin;
    if ((PRODUCTION_ENROLLMENT_CONTRACTS as readonly string[]).includes(name)) return ports.env[name];
    // Provider credentials and the scheduler receiver key exist for the application only on an active deployment
    // whose store was active when this request began (`prepareRequest`) or at its last write.
    if (host.config.stage !== "active" || !host.observedActive) return undefined;
    if (name === "SCHEDULER_SECRET") return host.config.receiverSecret ?? undefined;
    if ((PRODUCTION_ENV_CONTRACTS as readonly string[]).includes(name)) return ports.env[name];
    return undefined;
  }
  const env = new Proxy({}, { get: (_target, name) => read(name), has: (_target, name) => read(name) !== undefined, set: () => false, defineProperty: () => false, deleteProperty: () => false }) as Cloudflare.Env;

  /**
   * The binding the application writes through (lib/host/cutover/runtime.ts `applicationDatabase`): the guard
   * over the host's database or a pass-through wrapper of it. `env.DB` itself is unguarded so the fence's own
   * rows and the sign-in and link rows can be written while staged; nothing else is given that binding.
   */
  function applicationDatabase(binding: D1Database): D1Database {
    const host = open();
    if (!host) throw new Error("Storage is not ready.");
    let guard = host.guards.get(binding);
    if (!guard) { guard = activationGuard(binding, host.requireActive); host.guards.set(binding, guard); }
    return guard;
  }
  /** Reads the store's activation at the start of a request, so a deactivated store closes provider settings at once. */
  async function prepareRequest(): Promise<void> {
    const host = open();
    if (host) await host.requireActive().catch(() => undefined);
  }
  /**
   * Checked under the cutover admission before any mutating outbound request (lib/host/cutover/runtime.ts). The
   * one request allowed without an active store is this host's own code exchange: made by the sign-in flow, to
   * exactly the configured token endpoint. Storage clients use the host-private transport and never reach here.
   */
  async function outboundCondition(input: RequestInfo | URL): Promise<void> {
    const host = open();
    if (!host) throw new Error("Storage is not ready.");
    const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (signIn.getStore() === address && address === host.config.oidc.config.tokenEndpoint) return;
    await host.requireActive();
  }
  /** Sign-in and link rows: the gated store behind the fence, not behind the activation guard, so they work while staged. */
  async function auth(): Promise<(HostAuthRuntime & { host: Opened; link: LinkSettings }) | null> {
    const host = open(), link = host && await host.link;
    return host && link ? { settings: host.config.oidc, store: ports.fenced(host.gated), deps, host, link } : null;
  }
  /** True when the request was addressed to the production host. A request for any other name is not served an identity. */
  async function addressed(host: Opened) { return ((await ports.requestHeaders()).get("host") ?? "").toLowerCase() === host.config.host; }

  async function hostAuth(): Promise<HostAuthRuntime | null> {
    const rt = await auth();
    return rt && await addressed(rt.host) ? rt : null;
  }
  async function identityLink(): Promise<NewHostRuntime | null> {
    const rt = await auth();
    if (!rt || !await addressed(rt.host)) return null;
    const link = rt.link;
    return { role: "new-host", config: link.config, store: rt.store, targetId: link.targetId, keys: link.keys, directory: ports.directory,
      session: async request => { const identity = await requestIdentity(rt, request.headers.get("cookie")); return identity ? { identity } : null; } };
  }
  async function trustedIdentityHeaders(): Promise<Headers> {
    await prepareRequest();
    const request = await ports.requestHeaders(), rt = await auth();
    if (!rt || (request.get("host") ?? "").toLowerCase() !== rt.host.config.host) return new Headers();
    const identity = await requestIdentity(rt, request.get("cookie"));
    return linkedIdentityHeaders({ store: rt.store, config: rt.link.config }, identity ? { identity } : null, LINKED_DISPLAY);
  }
  async function accessRoute(request: Request, action: string): Promise<Response> {
    const rt = await auth();
    if (!rt || !await addressed(rt.host) || (action !== "signin" && action !== "signout")) return notFound();
    const returnTo = new URL(request.url).searchParams.get("return_to"), query = returnTo ? `?return_to=${encodeURIComponent(returnTo)}` : "";
    let location = `${action === "signin" ? OIDC_PATHS.signin : OIDC_PATHS.signout}${query}`;
    const identity = action === "signin" ? await requestIdentity(rt, request.headers.get("cookie")) : null;
    if (identity) location = await resolveLinkedAccount(rt.store, rt.link.config, identity, Date.now()) ? safeReturnPath(returnTo) : "/account-link/begin";
    return new Response(null, { status: 303, headers: { ...PRIVATE, Location: location } });
  }
  /**
   * The owner a signed scheduler lane runs for. Called only after the lane's exact-path signature check. It is
   * the store's own owner, and only on an active deployment whose store is active; it never consults the Sites
   * service flags. Null means the lane is closed.
   */
  async function signedLaneOwner(): Promise<string | null> {
    const host = open();
    if (!host || host.config.stage !== "active" || !host.config.receiverSecret) return null;
    try {
      const activation = await readActivation(host.gated);
      return activation?.state.state === "active" && activation.state.generation === host.config.stores.manifestDigest ? host.config.owner : null;
    } catch { return null; }
  }
  return { HOST_KIND: "vercel" as const, PRODUCTION_HOST: true as const, env, waitUntil: (promise: Promise<unknown>) => ports.after(() => promise), hostAuth, identityLink, trustedIdentityHeaders, accessRoute, signedLaneOwner, applicationDatabase, outboundCondition, prepareRequest, settingNames: PRODUCTION };
}
