import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { registerHooks } from "node:module";
import type { Data } from "../lib/oron/store";

const testEnv: Data = {};
(globalThis as unknown as Data).__oronIntegrationsTestEnv = testEnv;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return { url: "data:text/javascript,export const env=globalThis.__oronIntegrationsTestEnv", shortCircuit: true };
    }
    if (specifier === "@/app/chatgpt-auth") {
      return { url: "data:text/javascript,export const getChatGPTUser=async()=>null", shortCircuit: true };
    }
    if (specifier.startsWith(".") && !/\.[A-Za-z0-9]+$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { checkIntegrations } = await import("../lib/oron/integrations.ts");
const { saveSettings } = await import("../lib/oron/store.ts");
type Statement = {
  bind: (...values: SQLInputValue[]) => Statement;
  first: () => Promise<Data | null>;
  all: () => Promise<{ results: Data[] }>;
  run: () => Promise<{ meta: { changes: number } }>;
};

function fixture(t: { after: (fn: () => void) => void }) {
  for (const key of Object.keys(testEnv)) delete testEnv[key];
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER); CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER)");
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  testEnv.DB = { prepare };
  const originalFetch = globalThis.fetch;
  const methods: string[] = [];
  globalThis.fetch = (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.origin, "https://api.telegram.org");
    assert.equal(init?.redirect, "manual");
    const method = url.pathname.split("/").at(-1)!;
    methods.push(method);
    assert.equal(method, "getMe", "Health checks must not process updates or send messages");
    return Response.json({ ok: true, result: { username: "fixture_bot" } });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; sqlite.close(); });
  return { sqlite, methods };
}

test("a valid Telegram token requires account linking before health is connected", async t => {
  const { methods } = fixture(t);
  testEnv.TELEGRAM_BOT_TOKEN = "12345:fixture_bot_token";
  const unlinked = (await checkIntegrations("owner")).integrations.find(item => item.provider === "telegram")!;
  assert.equal(unlinked.status, "needs_attention");
  assert.match(unlinked.detail, /link your Telegram account/);
  await saveSettings("owner", { telegramChatId: "fixture-chat", telegramUserId: "fixture-user" });
  const linked = (await checkIntegrations("owner")).integrations.find(item => item.provider === "telegram")!;
  assert.equal(linked.status, "connected");
  assert.match(linked.detail, /your Telegram account is linked/);
  assert.deepEqual(methods, ["getMe", "getMe"]);
});

test("Telegram without a token remains disconnected without provider requests", async t => {
  const { methods } = fixture(t);
  const telegram = (await checkIntegrations("owner")).integrations.find(item => item.provider === "telegram")!;
  assert.equal(telegram.status, "not_connected");
  assert.deepEqual(methods, []);
});

test("Google health distinguishes missing client credentials from missing consent without leaking credentials", async t => {
  const { sqlite, methods } = fixture(t);
  const google = async () => (await checkIntegrations("owner")).integrations.find(item => item.provider === "google")!;
  const missingBoth = await google();
  assert.equal(missingBoth.status, "not_connected");
  assert.match(missingBoth.detail, /client ID and client secret/);
  testEnv.GOOGLE_CLIENT_ID = "PRIVATE_FIXTURE_CLIENT_ID";
  assert.match((await google()).detail, /client secret/);
  assert.doesNotMatch((await google()).detail, /client ID/);
  delete testEnv.GOOGLE_CLIENT_ID;
  testEnv.GOOGLE_CLIENT_SECRET = "PRIVATE_FIXTURE_CLIENT_SECRET";
  assert.match((await google()).detail, /client ID/);
  await saveSettings("owner", { googleClientId: "PRIVATE_SAVED_CLIENT_ID" });
  const consent = await google();
  assert.equal(consent.status, "not_connected");
  assert.match(consent.detail, /credentials are saved.*Connect Google and grant read-only Gmail, Drive and Calendar access/);
  delete testEnv.GOOGLE_CLIENT_SECRET;
  await saveSettings("owner", { googleClientId: "PRIVATE_SAVED_CLIENT_ID", googleClientSecret: "PRIVATE_SEALED_SECRET" });
  sqlite.prepare("INSERT INTO records VALUES('calendar-source','owner','source',?,1,1)").run(JSON.stringify({ provider: "calendar", status: "ready" }));
  const reconnect = await google();
  assert.match(reconnect.detail, /Reconnect Google/);
  for (const result of [missingBoth, consent, reconnect]) assert.doesNotMatch(result.detail, /PRIVATE_/);
  assert.deepEqual(methods, [], "Missing Google consent must not trigger external requests");
});
