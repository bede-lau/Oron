/**
 * Binds the write fence to the host's storage. Off unless `ORON_CUTOVER_FENCE` is exactly `synthetic`; when off,
 * every function here returns what it was given and the host behaves as it did before.
 *
 * There is no route that starts, ends or reports a freeze. Those are operator actions against the database.
 */
import * as host from "cloudflare:workers";
import { env } from "cloudflare:workers";
import { createFence, fencedD1, fencedR2, RETRY_AFTER_SECONDS, type Fence, type OutboundCondition } from "./fence";
import type { AdmissionKind } from "./admission";
import { keepHostTransport } from "./transport";

export const CUTOVER_FENCE_ENV = "ORON_CUTOVER_FENCE";
export const CUTOVER_FENCE_MODE = "synthetic";
const PAUSED = "Oron is paused for a moment. Try again shortly.";

type Bound = { fence: Fence; databases: WeakMap<D1Database, D1Database>; buckets: WeakMap<R2Bucket, R2Bucket> };
const bound = new WeakMap<D1Database, Bound>();

export function cutoverFenceEnabled() {
  return (env as unknown as Record<string, unknown>)[CUTOVER_FENCE_ENV] === CUTOVER_FENCE_MODE;
}
function current(): Bound | null {
  if (!cutoverFenceEnabled()) return null;
  const raw = env.DB;
  // No database, no fence to keep: the store's own "not ready" error is the answer.
  if (!raw) return null;
  let item = bound.get(raw);
  if (!item) { item = { fence: createFence(raw), databases: new WeakMap(), buckets: new WeakMap() }; bound.set(raw, item); }
  fenceOutbound();
  return item;
}

type HostHooks = { applicationDatabase?: (binding: D1Database) => D1Database; outboundCondition?: OutboundCondition; prepareRequest?: () => Promise<void> };
/**
 * Optional exports of a composition root. `outboundCondition` is checked under the admission before a mutating
 * provider request is dispatched; `prepareRequest` runs before an API or MCP handler. A host that exports none
 * (Sites, the preview roots) behaves exactly as before.
 */
const hostHooks = () => host as unknown as HostHooks;
const prepare = async () => { const hook = hostHooks().prepareRequest; if (typeof hook === "function") await hook(); };

let outboundFenced = false;
/**
 * Puts outbound `fetch` behind the fence, once, the first time the fence is found on. Providers are called through
 * the global `fetch` across the application, so this is the one boundary every dispatch crosses. The wrapper
 * consults the fence on each call and passes straight through when it is off.
 */
function fenceOutbound() {
  if (outboundFenced) return;
  outboundFenced = true;
  const dispatch = globalThis.fetch.bind(globalThis);
  keepHostTransport(dispatch);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const item = cutoverFenceEnabled() && env.DB ? bound.get(env.DB) : undefined;
    return item ? item.fence.outbound(dispatch, hostHooks().outboundCondition)(input, init) : dispatch(input, init);
  }) as typeof fetch;
}

/**
 * The database binding the application may use. `binding` is the host's database or a pass-through wrapper of
 * it; with the fence on, the fenced form is returned and the fence's own rows go to the host's database.
 */
export function hostDatabase(binding: D1Database): D1Database {
  const item = current();
  if (!item) return binding;
  let fenced = item.databases.get(binding);
  if (!fenced) { fenced = fencedD1(binding, item.fence); item.databases.set(binding, fenced); }
  return fenced;
}

/**
 * The database binding for application data. A composition root may export `applicationDatabase(binding)` to put
 * its own write condition under the fence (the production host: writes only while activated). A host that
 * exports none, including Sites, gets exactly `hostDatabase(binding)`.
 */
export function applicationDatabase(binding: D1Database): D1Database {
  const wrap = hostHooks().applicationDatabase;
  return hostDatabase(typeof wrap === "function" ? wrap(binding) : binding);
}

let fencedEnv: Cloudflare.Env | null = null;
/** The environment the application may read: its object binding is the fenced one when the fence is on. */
export function hostEnvironment(): Cloudflare.Env {
  if (!cutoverFenceEnabled()) return env;
  fencedEnv ??= new Proxy(env, { get(target, name) {
    const value = Reflect.get(target, name);
    if (name !== "BUCKET" || !value) return value;
    const item = current();
    // With the fence on, an object store is never handed out unfenced.
    if (!item) throw new Error("Storage is not ready.");
    let bucket = item.buckets.get(value as R2Bucket);
    if (!bucket) { bucket = fencedR2(value as R2Bucket, item.fence); item.buckets.set(value as R2Bucket, bucket); }
    return bucket;
  } });
  return fencedEnv;
}

const retryable = (body: BodyInit, contentType: string) => () => new Response(body, { status: 503, headers: { "Content-Type": contentType, "Cache-Control": "no-store", "Retry-After": String(RETRY_AFTER_SECONDS), "X-Content-Type-Options": "nosniff" } });
const pausedJson = retryable(JSON.stringify({ error: PAUSED }), "application/json");
const pausedRpc = retryable(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: PAUSED } }), "application/json");
/** A provider redirect is not retried by anyone, so this answer promises nothing: no Retry-After. */
const pausedCallback = () => new Response(`<!doctype html><html lang="en"><title>Oron is paused</title><h1>Oron is paused</h1><p>This connection was not completed. Start it again from Oron in a little while.</p><a href="/">Return to Oron</a></html>`, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" } });

function requestKind(request: Request): AdmissionKind {
  const path = new URL(request.url).pathname;
  if (request.method === "GET" && /\/callback\/?$/.test(path)) return "callback";
  if (path === "/api/telegram/webhook") return "telegram";
  if (path.startsWith("/api/scheduler/")) return "scheduler";
  return "http";
}

/**
 * Wraps the API handler. A request whose write is refused answers 503 with Retry-After, after the handler's own
 * authentication and before the refused write could consume anything. A provider callback is admitted before
 * it runs at all, so a frozen source never spends a provider's one-time code.
 */
export function fencedApi<T extends (request: Request) => Promise<Response>>(handler: T): T {
  return (async (request: Request) => {
    await prepare();
    const item = current();
    if (!item) return handler(request);
    const kind = requestKind(request);
    return item.fence.scoped(kind, () => handler(request), kind === "callback" ? pausedCallback : pausedJson, { admitFirst: kind === "callback" });
  }) as T;
}

export function fencedMcp<T extends (request: Request) => Promise<Response>>(handler: T): T {
  return (async (request: Request) => {
    await prepare();
    const item = current();
    return item ? item.fence.scoped("mcp", () => handler(request), pausedRpc) : handler(request);
  }) as T;
}

/**
 * Starts work that is passed to `waitUntil`. With the fence off this is `start()`. With it on, the work is
 * tracked from this call and `start` runs only once its admission is held; during a freeze it never runs and
 * the returned promise rejects.
 */
export function handOff<T>(start: () => Promise<T>): Promise<T> {
  const item = current();
  return item ? item.fence.handOff(start) : start();
}

/** Only for an interface that passes promises that are already running (the Telegram update context). */
export function retainStarted<T>(work: Promise<T>): Promise<T> {
  const item = current();
  return item ? item.fence.retainStarted(work) : work;
}
