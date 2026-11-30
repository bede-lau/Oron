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

const { checkIntegrations, googleConnectionView } = await import("../lib/oron/integrations.ts");
const { saveSettings, seal } = await import("../lib/oron/store.ts");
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

test("a Google refresh verification exchanges the saved refresh token even when access is still current", async t => {
  fixture(t);
  testEnv.TOKEN_ENCRYPTION_KEY = btoa("g".repeat(32));
  testEnv.GOOGLE_CLIENT_ID = "fixture-google-client";
  testEnv.GOOGLE_CLIENT_SECRET = "fixture-google-secret";
  await saveSettings("owner", {
    googleAccessToken: await seal("current-access", "owner"),
    googleRefreshToken: await seal("saved-refresh", "owner"),
    googleExpires: Date.now() + 3_600_000,
    googleConnectionId: "current-connection",
  });
  let refreshed = 0;
  globalThis.fetch = (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.href === "https://oauth2.googleapis.com/token") {
      refreshed++;
      const body = new URLSearchParams(String(init?.body));
      assert.equal(body.get("grant_type"), "refresh_token");
      assert.equal(body.get("refresh_token"), "saved-refresh");
      return Response.json({ access_token: "refreshed-access", expires_in: 3600 });
    }
    assert.ok(["https://gmail.googleapis.com", "https://www.googleapis.com"].includes(url.origin));
    assert.equal(new Headers(init?.headers).get("authorization"), refreshed ? "Bearer refreshed-access" : "Bearer current-access");
    return Response.json({ kind: "verified" });
  }) as typeof fetch;
  const basic = (await checkIntegrations("owner")).integrations.find(item => item.provider === "google");
  assert.equal(basic?.status, "connected");
  assert.equal(refreshed, 0);
  const checked = (await checkIntegrations("owner", { verifyGoogleRefresh: true })).integrations.find(item => item.provider === "google");
  assert.equal(checked?.status, "connected");
  assert.match(checked.detail, /Google access refreshed successfully/);
  assert.equal(refreshed, 1);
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

test("a saved Google token that fails the live refresh is recorded separately from token presence", async t => {
  const { sqlite } = fixture(t);
  await saveSettings("owner", { googleAccessToken: "sealed-fixture-token", googleClientId: "PRIVATE_SAVED_CLIENT_ID", googleLive: { status: "connected", detail: "stale success", checkedAt: "2000-01-01T00:00:00.000Z" } });
  const failed = (await checkIntegrations("owner")).integrations.find(item => item.provider === "google")!;
  assert.equal(failed.status, "needs_attention");
  assert.match(failed.detail, /Reconnect Google/);
  const stored = JSON.parse(String(sqlite.prepare("SELECT value FROM keys WHERE key=?").get("settings:owner")?.value)) as Data;
  assert.equal(stored.googleAccessToken, "sealed-fixture-token");
  assert.equal((stored.googleLive as Data).status, "needs_attention");
  assert.match(String((stored.googleLive as Data).detail), /Reconnect Google/);
  assert.doesNotMatch(JSON.stringify(stored.googleLive), /sealed-fixture-token|PRIVATE_/);
  const view = googleConnectionView(true, stored.googleLive);
  assert.equal(view.status, "needs_attention");
  assert.equal(view.badge, "error");
  assert.equal(googleConnectionView(true, null).status, "unverified");
  assert.equal(googleConnectionView(false, stored.googleLive).status, "not_connected");
  await saveSettings("owner", { googleClientId: "PRIVATE_SAVED_CLIENT_ID", googleLive: stored.googleLive });
  await checkIntegrations("owner");
  const cleared = JSON.parse(String(sqlite.prepare("SELECT value FROM keys WHERE key=?").get("settings:owner")?.value)) as Data;
  assert.equal(cleared.googleLive, undefined);
});

for (const status of [200, 401]) {
  test(`a delayed Google health response (${status}) cannot overwrite a replacement connection`, { timeout: 5000 }, async t => {
    const { sqlite } = fixture(t);
    testEnv.TOKEN_ENCRYPTION_KEY = btoa("\0".repeat(32));
    const oldToken = await seal("old-access-token", "owner");
    await saveSettings("owner", { googleAccessToken: oldToken, googleExpires: Date.now() + 3_600_000, googleConnectionId: "old-connection" });
    let started!: () => void;
    let release!: () => void;
    const requested = new Promise<void>(resolve => { started = resolve; });
    const responseGate = new Promise<void>(resolve => { release = resolve; });
    globalThis.fetch = (async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      assert.ok(["https://gmail.googleapis.com", "https://www.googleapis.com"].includes(url.origin));
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer old-access-token");
      started();
      await responseGate;
      return Response.json(status === 200 ? { kind: "verified" } : { error: { message: "Old access expired" } }, { status });
    }) as typeof fetch;
    const pending = checkIntegrations("owner");
    await requested;
    const replacement = await seal("replacement-access-token", "owner");
    const newerLive = { status: "connected", detail: "The replacement was independently checked.", checkedAt: "2026-10-26T20:00:00.000Z" };
    await saveSettings("owner", { googleAccessToken: replacement, googleExpires: Date.now() + 3_600_000, googleConnectionId: "replacement-connection", googleLive: newerLive, theme: "dark" });
    release();
    const result = (await pending).integrations.find(item => item.provider === "google")!;
    const stored = JSON.parse(String(sqlite.prepare("SELECT value FROM keys WHERE key=?").get("settings:owner")?.value)) as Data;
    assert.equal(stored.googleConnectionId, "replacement-connection");
    assert.equal(stored.googleAccessToken, replacement);
    assert.deepEqual(stored.googleLive, newerLive);
    assert.equal(stored.theme, "dark");
    assert.equal(result.status, "needs_attention");
    assert.match(result.detail, /connection changed during this check/);
  });
}

test('a Google health 401 cannot revoke sources when reconnect happens after the health comparison',async t=>{
  const {sqlite}=fixture(t);testEnv.TOKEN_ENCRYPTION_KEY=btoa("\0".repeat(32));t.after(()=>{delete testEnv.TOKEN_ENCRYPTION_KEY;});
  const token=await seal('old-health-token','owner');await saveSettings('owner',{googleAccessToken:token,googleExpires:Date.now()+3_600_000,googleConnectionId:'google-old'});
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run('health-source','owner','source',JSON.stringify({provider:'gmail',status:'ready',accessStatus:'available',revision:5,content:'saved source'}));
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run('health-derived','owner','memory',JSON.stringify({sourceIds:['health-source'],content:'saved derived'}));
  const database=testEnv.DB as {prepare:(sql:string)=>Statement},prepare=database.prepare.bind(database);let rotated=false;
  database.prepare=(sql:string)=>{const original=prepare(sql);const wrap=(statement:Statement):Statement=>({bind:(...values:SQLInputValue[])=>wrap(statement.bind(...values)),first:()=>statement.first(),all:async()=>{const result=await statement.all();if(!rotated&&sql.startsWith("SELECT id,data FROM records WHERE owner=? AND kind='source'")){rotated=true;sqlite.prepare("UPDATE keys SET value=json_set(value,'$.googleConnectionId','google-new') WHERE key='settings:owner'").run();}return result;},run:()=>statement.run()});return wrap(original);};t.after(()=>{database.prepare=prepare;});
  globalThis.fetch=(async()=>Response.json({error:{message:'Old grant revoked'}},{status:401})) as typeof fetch;
  const result=(await checkIntegrations('owner')).integrations.find(item=>item.provider==='google')!;
  assert.equal(rotated,true,'the reconnect occurs after the check accepted its captured connection');assert.equal(result.status,'needs_attention');
  const source=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=?').get('health-source')?.data)) as Data;assert.equal(source.status,'ready');assert.equal(source.accessStatus,'available');assert.equal(source.content,'saved source');
  const derived=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=?').get('health-derived')?.data)) as Data;assert.equal(derived.content,'saved derived');
});
