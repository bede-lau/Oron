import { createHash, timingSafeEqual } from "node:crypto";
import { durableStore, schema } from "./durable-store.mjs";
import { publicApiReaders } from "./public-apis.mjs";
import { approvedBrowserOrigins, websiteReader } from "./public-address.mjs";
import { reconcileSandboxes, sandboxBrowserRead } from "./sandbox-browser.mjs";
import { transferKey, transferSeal } from "./transfer-seal.mjs";
import { createWebRuntime } from "./web-runtime.mjs";

/**
 * Composition root for the Vercel host. Closed unless every named setting is present and valid.
 * Host adapters (hosted SQL client, sandbox SDK, local fixture store) are injected by the route,
 * so this module and everything it imports stay free of host packages.
 */
const digest = (value) => createHash("sha256").update(value).digest();
const reply = (status, body) => new Response(JSON.stringify(body),
  { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const closed = () => new Response('{"error":{"code":"not_found"}}',
  { status: 404, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export function readRuntimeConfig(env) {
  const problems = [];
  const text = (name) => typeof env[name] === "string" ? env[name].trim() : "";
  const enabled = text("ORON_AGENT_RUNTIME_HOST") === "vercel";
  const hosted = text("VERCEL") === "1";
  if (hosted && text("VERCEL_ENV") !== (text("ORON_AGENT_RUNTIME_ENV") || "production")) problems.push("environment");
  if (text("ORON_AGENT_RUNTIME_SECRET").length < 32) problems.push("secret");
  if (!text("OPENAI_API_KEY")) problems.push("openai_key");
  // A request is signed for a path, not an origin, and each runtime keeps its own nonce store. A secret
  // shared with the Railway runtime would let one captured request be replayed once on the other origin.
  // A hosted runtime therefore needs the SHA-256 of the Railway secret and stays closed if its own matches.
  const other = text("ORON_AGENT_RUNTIME_RAILWAY_SECRET_SHA256");
  if (other ? !/^[a-f0-9]{64}$/.test(other) || digest(text("ORON_AGENT_RUNTIME_SECRET")).toString("hex") === other : hosted) problems.push("shared_secret");
  // Oversized relay requests are stored only as ciphertext under their own key; without it the part routes are closed.
  let transfers = null;
  if (text("ORON_AGENT_RUNTIME_TRANSFER_KEY")) {
    transfers = transferKey(text("ORON_AGENT_RUNTIME_TRANSFER_KEY"));
    if (!transfers) problems.push("transfer_key");
  }
  // The scheduled cleanup route exists only with the platform cron secret.
  const cleanupSecret = text("CRON_SECRET");
  if (cleanupSecret && cleanupSecret.length < 32) problems.push("cleanup_secret");

  let store = null;
  const databaseUrl = text("ORON_AGENT_RUNTIME_DATABASE_URL"), fixture = text("ORON_AGENT_RUNTIME_FIXTURE_STORE");
  if (databaseUrl) {
    let parsed;
    try { parsed = new URL(databaseUrl); } catch { /* reported below */ }
    if (!parsed || !["libsql:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password ||
        !text("ORON_AGENT_RUNTIME_DATABASE_TOKEN")) problems.push("database");
    else store = { kind: "hosted", url: databaseUrl, token: text("ORON_AGENT_RUNTIME_DATABASE_TOKEN") };
  } else if (fixture && !hosted && text("ORON_AGENT_RUNTIME_FIXTURE") === "local-only") {
    store = { kind: "fixture", path: fixture };
  } else problems.push("database");

  let browserOrigins = new Set();
  try { browserOrigins = approvedBrowserOrigins(text("ORON_PLAYWRIGHT_ORIGINS")); } catch { problems.push("browser_origins"); }
  // Explicit gate: the sandbox browser stays off until hosted qualification sets both values.
  const snapshotId = text("ORON_AGENT_RUNTIME_SANDBOX_SNAPSHOT");
  const browser = text("ORON_AGENT_RUNTIME_BROWSER") === "vercel-sandbox" && snapshotId ? { snapshotId } : null;

  return { enabled, problems, secret: text("ORON_AGENT_RUNTIME_SECRET"), openAIKey: text("OPENAI_API_KEY"), store, browserOrigins, browser, transfers, cleanupSecret };
}

export function composeVercelRuntime(env, { openHostedSql, openFixtureSql, openSandboxProvider, request = fetch, now = Date.now, resolve }) {
  const config = readRuntimeConfig(env);
  if (!config.enabled) return { handle: async () => closed(), config };
  if (config.problems.length) {
    console.warn(JSON.stringify({ event: "agent_runtime_closed", problems: config.problems }));
    return { handle: async () => closed(), config };
  }
  let ready;
  const start = async () => {
    const sql = config.store.kind === "hosted" ? await openHostedSql(config.store) : await openFixtureSql(config.store);
    for (const statement of schema) await sql.execute(statement, []);
    let browserRead = async () => { throw new Error("The browser fallback is not enabled on this host"); };
    let provider = null;
    if (config.browser) {
      provider = await openSandboxProvider();
      const read = sandboxBrowserRead({ provider, snapshotId: config.browser.snapshotId, resolve });
      browserRead = async (address, signal) => {
        await reconcileSandboxes(provider, now).catch(() => {});
        return read(address, signal);
      };
    }
    const store = durableStore(sql, now, config.transfers ? transferSeal(config.transfers) : null);
    const website = websiteReader({ apiReaders: publicApiReaders(request), browserOrigins: config.browserOrigins, browserRead });
    return { store, provider, runtime: createWebRuntime({ secret: config.secret, openAIKey: config.openAIKey, website, store, request, now }) };
  };
  const unavailable = () => {
    console.warn(JSON.stringify({ event: "agent_runtime_store_unavailable" }));
    return reply(503, { error: { code: "runtime_unavailable" } });
  };
  /**
   * Scheduled cleanup, independent of request traffic: expired nonces, abandoned transfer parts and stale
   * browser sandboxes. It only removes what has already expired, so the platform's shared cron secret is
   * enough to call it; it cannot read, extend or create anything. A failure is reported as 500.
   */
  async function cleanup(req) {
    const given = digest(req.headers.get("authorization") ?? ""), expected = digest(`Bearer ${config.cleanupSecret}`);
    if (!config.cleanupSecret || !timingSafeEqual(given, expected)) return closed();
    let parts;
    try { parts = await (ready ??= start()); } catch { ready = undefined; return unavailable(); }
    const result = { store: null, sandboxes: null, failed: [] };
    try { result.store = await parts.store.cleanup(); } catch { result.failed.push("store"); }
    if (parts.provider) {
      try { result.sandboxes = await reconcileSandboxes(parts.provider, now); } catch { result.failed.push("sandboxes"); }
    }
    if (result.failed.length) console.warn(JSON.stringify({ event: "agent_runtime_cleanup_failed", failed: result.failed }));
    return reply(result.failed.length ? 500 : 200, result);
  }
  return {
    config,
    async handle(req) {
      if (req.method === "GET" && new URL(req.url).pathname === "/internal/cleanup") return cleanup(req);
      let parts;
      try {
        parts = await (ready ??= start());
      } catch {
        ready = undefined;
        return unavailable();
      }
      return parts.runtime(req);
    },
  };
}
