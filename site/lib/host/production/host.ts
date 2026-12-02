/**
 * The production host's composition, as a function of its settings and a store connector, so it can be
 * exercised with synthetic stores. `lib/host/vercel/production-composition.ts` binds it to the process
 * environment and the hosted connector; nothing else may.
 *
 * Closed means: no storage, no identity, sign-in and link routes not found. It is closed for an absent or
 * invalid setting, another deployment or host, a store pair without the approved verified restore, another
 * owner than the one named, or no activation record for that restored generation.
 */
import { createGate, gatedD1, gatedR2 } from "../persistence/gate";
import { MigrationError, RESERVED_OBJECT_PREFIX, assertRestoreVerified } from "../persistence/rehearsal";
import type { HostedConfig } from "../persistence/hosted";
import { OIDC_PATHS } from "../oidc/config";
import { keySetCache, safeReturnPath } from "../oidc/flow";
import { requestIdentity, type HostAuthRuntime } from "../oidc/http";
import { linkedIdentityHeaders, type NewHostRuntime } from "../identity-link/http";
import { resolveLinkedAccount } from "../identity-link/new-host";
import type { AccountDirectory } from "../identity-link/new-host";
import { activationGuard, readActivation, readOnlyBucket } from "./control";
import { PRODUCTION, PRODUCTION_ENROLLMENT_CONTRACTS, PRODUCTION_ENV_CONTRACTS, readProductionConfig, type ProductionConfig } from "./config";

export type ProductionPorts = {
  env: Record<string, string | undefined>;
  connect(config: HostedConfig): { db: D1Database; bucket: R2Bucket };
  /** The cutover fence binding (lib/host/cutover/runtime.ts `hostDatabase`), injected to keep this module free of the host alias. */
  fenced(db: D1Database): D1Database;
  requestHeaders(): Promise<Pick<Headers, "get">>;
  directory: AccountDirectory;
  after(work: () => Promise<unknown>): void;
};
const LINKED_DISPLAY = "account@linked.invalid";
const PRIVATE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };
const notFound = () => new Response("Not found.", { status: 404, headers: { ...PRIVATE, "Content-Type": "text/plain; charset=utf-8" } });

export function createProductionHost(ports: ProductionPorts) {
  type Opened = { key: string; config: ProductionConfig; raw: D1Database; gated: D1Database; app: { DB: D1Database; BUCKET: R2Bucket } };
  let opened: Opened | null = null, settled: { key: string; value: Promise<Opened | null> } | null = null;
  const keys = keySetCache();
  const deps = { fetch: (input: string, init: RequestInit) => fetch(input, init), keys };

  async function open(): Promise<Opened | null> {
    const parsed = await readProductionConfig(ports.env);
    if (!parsed.ok) return null;
    const config = parsed.config, key = JSON.stringify([config.stage, config.host, config.owner, config.stores.databaseUrl, config.stores.manifestDigest]);
    if (opened?.key === key) return opened;
    const stores = ports.connect(config.stores);
    // One check in front of every statement and object call: the approved verified pair, the named owner, and an
    // activation record for exactly that generation. A failure is thrown to the caller and checked again next time.
    const gate = createGate(async () => {
      await assertRestoreVerified(stores, config.stores.manifestDigest);
      const owner = await stores.db.prepare("SELECT value FROM keys WHERE key='owner'").first<string>("value");
      if (owner !== config.owner) throw new MigrationError("not_verified", "This store's owner is not the one this host was configured for.");
      const activation = await readActivation(stores.db);
      if (activation?.state.generation !== config.stores.manifestDigest) throw new MigrationError("not_verified", "This store is not staged for the approved export.");
    });
    const gated = gatedD1(stores.db, gate), bucket = gatedR2(stores.bucket, gate, RESERVED_OBJECT_PREFIX);
    // The application's database always requires `active` for a write, whatever the deployment's stage setting
    // says; a `staged` deployment additionally gets a read-only object store.
    const app = { DB: activationGuard(gated, config.stores.manifestDigest), BUCKET: config.stage === "active" ? bucket : readOnlyBucket(bucket) };
    return opened = { key, config, raw: stores.db, gated, app };
  }
  /** Settings are read on every call so a changed environment is seen; the opened stores are reused while they match. */
  function current(): Promise<Opened | null> {
    const key = JSON.stringify(Object.entries(ports.env).filter(([name]) => name.startsWith("ORON_") || name.startsWith("VERCEL_") || name === "SCHEDULER_SECRET").sort());
    if (settled?.key !== key) settled = { key, value: open().catch(() => null) };
    return settled.value;
  }
  let synchronous: Opened | null = null;
  const prime = async () => { synchronous = await current(); return synchronous; };

  function read(name: string | symbol): unknown {
    const host = synchronous;
    if (!host || typeof name !== "string") return undefined;
    if (name === "DB" || name === "BUCKET") return host.app[name];
    // The write fence is always on for this host.
    if (name === "ORON_CUTOVER_FENCE") return "synthetic";
    if (name === "SITE_ORIGIN") return host.config.origin;
    if ((PRODUCTION_ENROLLMENT_CONTRACTS as readonly string[]).includes(name)) return ports.env[name];
    // Provider credentials and the scheduler receiver key exist for the application only on an active deployment.
    if (host.config.stage !== "active") return undefined;
    if (name === "SCHEDULER_SECRET") return host.config.receiverSecret ?? undefined;
    if ((PRODUCTION_ENV_CONTRACTS as readonly string[]).includes(name)) return ports.env[name];
    return undefined;
  }
  const env = new Proxy({}, { get: (_target, name) => read(name), has: (_target, name) => read(name) !== undefined, set: () => false, defineProperty: () => false, deleteProperty: () => false }) as Cloudflare.Env;

  /** Sign-in and link rows: the gated store behind the fence, not behind the activation guard, so they work while staged. */
  async function auth(): Promise<(HostAuthRuntime & { host: Opened }) | null> {
    const host = await prime();
    return host ? { settings: host.config.oidc, store: ports.fenced(host.gated), deps, host } : null;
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
    const link = rt.host.config.link;
    return { role: "new-host", config: link.config, store: rt.store, targetId: link.targetId, keys: link.keys, directory: ports.directory,
      session: async request => { const identity = await requestIdentity(rt, request.headers.get("cookie")); return identity ? { identity } : null; } };
  }
  async function trustedIdentityHeaders(): Promise<Headers> {
    const request = await ports.requestHeaders(), rt = await auth();
    if (!rt || (request.get("host") ?? "").toLowerCase() !== rt.host.config.host) return new Headers();
    const identity = await requestIdentity(rt, request.get("cookie"));
    return linkedIdentityHeaders({ store: rt.store, config: rt.host.config.link.config }, identity ? { identity } : null, LINKED_DISPLAY);
  }
  async function accessRoute(request: Request, action: string): Promise<Response> {
    const rt = await hostAuth() as (HostAuthRuntime & { host: Opened }) | null;
    if (!rt || (action !== "signin" && action !== "signout")) return notFound();
    const returnTo = new URL(request.url).searchParams.get("return_to"), query = returnTo ? `?return_to=${encodeURIComponent(returnTo)}` : "";
    let location = `${action === "signin" ? OIDC_PATHS.signin : OIDC_PATHS.signout}${query}`;
    const identity = action === "signin" ? await requestIdentity(rt, request.headers.get("cookie")) : null;
    if (identity) location = await resolveLinkedAccount(rt.store, rt.host.config.link.config, identity, Date.now()) ? safeReturnPath(returnTo) : "/account-link/begin";
    return new Response(null, { status: 303, headers: { ...PRIVATE, Location: location } });
  }
  /**
   * The owner a signed scheduler lane runs for. Called only after the lane's exact-path signature check. It is
   * the store's own owner, and only on an active deployment whose store is active; it never consults the Sites
   * service flags. Null means the lane is closed.
   */
  async function signedLaneOwner(): Promise<string | null> {
    const host = await prime();
    if (!host || host.config.stage !== "active" || !host.config.receiverSecret) return null;
    try {
      const activation = await readActivation(host.gated);
      return activation?.state.state === "active" && activation.state.generation === host.config.stores.manifestDigest ? host.config.owner : null;
    } catch { return null; }
  }
  return { HOST_KIND: "vercel" as const, PRODUCTION_HOST: true as const, env, waitUntil: (promise: Promise<unknown>) => ports.after(() => promise), hostAuth, identityLink, trustedIdentityHeaders, accessRoute, signedLaneOwner, prime, settingNames: PRODUCTION };
}
