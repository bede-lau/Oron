import { durableStore, schema } from "./durable-store.mjs";
import { publicApiReaders } from "./public-apis.mjs";
import { approvedBrowserOrigins, websiteReader } from "./public-address.mjs";
import { reconcileSandboxes, sandboxBrowserRead } from "./sandbox-browser.mjs";
import { createWebRuntime } from "./web-runtime.mjs";

/**
 * Composition root for the Vercel host. Closed unless every named setting is present and valid.
 * Host adapters (hosted SQL client, sandbox SDK, local fixture store) are injected by the route,
 * so this module and everything it imports stay free of host packages.
 */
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

  return { enabled, problems, secret: text("ORON_AGENT_RUNTIME_SECRET"), openAIKey: text("OPENAI_API_KEY"), store, browserOrigins, browser };
}

export function composeVercelRuntime(env, { openHostedSql, openFixtureSql, openSandboxProvider, request = fetch, now = Date.now }) {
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
    if (config.browser) {
      const provider = await openSandboxProvider();
      const read = sandboxBrowserRead({ provider, snapshotId: config.browser.snapshotId });
      browserRead = async (address, signal) => {
        await reconcileSandboxes(provider, now).catch(() => {});
        return read(address, signal);
      };
    }
    const website = websiteReader({ apiReaders: publicApiReaders(request), browserOrigins: config.browserOrigins, browserRead });
    return createWebRuntime({ secret: config.secret, openAIKey: config.openAIKey, website, store: durableStore(sql, now), request, now });
  };
  return {
    config,
    async handle(req) {
      let runtime;
      try {
        runtime = await (ready ??= start());
      } catch {
        ready = undefined;
        console.warn(JSON.stringify({ event: "agent_runtime_store_unavailable" }));
        return new Response('{"error":{"code":"runtime_unavailable"}}',
          { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      }
      return runtime(req);
    },
  };
}
