// Compiled-application check for the Vercel host: runs the real `next start` server on the native build
// (npm run build:vercel) and drives it over HTTP. Identities, secrets and data are synthetic.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { SignJWT } from "jose";

const root = fileURLToPath(new URL("../", import.meta.url));
const SECRET = "synthetic-preview-identity-secret-0123456789";
const COOKIE = "__Host-oron-preview-session";
const spoofed = { "oai-authenticated-user-id": "vercel-preview-synthetic:owner", "oai-authenticated-user-email": "owner@oron-preview.invalid" };

async function token(name = "owner") {
  const issuedAt = Math.floor(Date.now() / 1000);
  return new SignJWT({ email: `${name}@oron-preview.invalid` }).setProtectedHeader({ alg: "HS256" }).setSubject(`vercel-preview-synthetic:${name}`)
    .setIssuer("oron-vercel-preview").setAudience("oron-vercel-preview-session").setIssuedAt(issuedAt).setExpirationTime(issuedAt + 600).sign(new TextEncoder().encode(SECRET));
}
const freePort = () => new Promise((resolve, reject) => { const server = createServer(); server.once("error", reject); server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); }); });

async function start(t, hostEnv) {
  assert.ok(existsSync(new URL("../.next/BUILD_ID", import.meta.url)), "Run npm run build:vercel first.");
  const port = await freePort();
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", ORON_HOST: "vercel", SITE_ORIGIN: `http://127.0.0.1:${port}`, ...hostEnv };
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", chunk => { log += chunk; });
  child.stderr.on("data", chunk => { log += chunk; });
  t.after(() => new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once("exit", resolve); child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5000).unref(); }));
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + Number(process.env.ORON_E2E_TIMEOUT_MS || 60000);
  for (;;) {
    if (child.exitCode !== null) throw new Error(`next start exited early:\n${log}`);
    try { await fetch(`${origin}/host-access/other`, { redirect: "manual" }); break; } catch { if (Date.now() > deadline) throw new Error(`next start did not answer:\n${log}`); await new Promise(resolve => setTimeout(resolve, 250)); }
  }
  return (path, init = {}) => fetch(origin + path, { redirect: "manual", ...init, headers: { ...(init.headers ?? {}) } }).then(response => ({ response, origin }));
}

test("preview fixture host: spoofed headers rejected, signed synthetic session served from fixture storage", async t => {
  const request = await start(t, { VERCEL_ENV: "preview", ORON_VERCEL_STORAGE: "synthetic-fixture", ORON_PREVIEW_IDENTITY_SECRET: SECRET, OPENAI_API_KEY: "synthetic-not-readable", SCHEDULER_SECRET: "synthetic-scheduler-secret-0123456789abcdef", SITE_OWNER_PRIVATE: "true" });
  assert.equal((await request("/api/state", { headers: spoofed })).response.status, 401);
  const home = (await request("/", { headers: spoofed })).response;
  assert.equal(home.status, 307);
  assert.match(home.headers.get("location") ?? "", /^\/signin-with-chatgpt\?return_to=/);
  for (const path of ["/browser", "/compositions"]) {
    const page = (await request(path, { headers: spoofed })).response;
    assert.ok([302, 303, 307].includes(page.status), `${path} without a session answered ${page.status}`);
  }

  const { response: form, origin } = await request("/signin-with-chatgpt?return_to=%2F");
  assert.equal(form.status, 200);
  assert.match(await form.text(), /Oron private preview/);
  const post = body => request("/signin-with-chatgpt?return_to=%2F", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin }, body: new URLSearchParams(body).toString() });
  assert.equal((await post({ token: "not-a-token" })).response.status, 401);
  const signedIn = (await post({ token: await token() })).response;
  assert.equal(signedIn.status, 303);
  const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0];
  assert.ok(cookie.startsWith(`${COOKIE}=`));

  const state = (await request("/api/state", { headers: { cookie } })).response;
  assert.equal(state.status, 200);
  assert.equal(typeof await state.json(), "object");
  for (const path of ["/", "/browser", "/compositions"]) assert.equal((await request(path, { headers: { cookie } })).response.status, 200, `${path} with the owner session`);
  // A record written through one route is read through the same fixture database by the next request.
  const saved = (await request("/api/memory/learning", { method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) })).response;
  assert.equal(saved.status, 200, await saved.clone().text());
  const other = (await request("/api/state", { headers: { cookie: `${COOKIE}=${await token("student-1")}`, ...spoofed } })).response;
  assert.equal(other.status, 403, "another synthetic identity is not the owner, whatever headers it sends");

  const tick = (await request("/api/scheduler/tick", { method: "POST" })).response;
  assert.ok([401, 403, 503].includes(tick.status), `scheduler tick answered ${tick.status}`);
  const rpc = (await request("/mcp", { method: "POST", headers: { ...spoofed, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "oron_status", arguments: {} } }) })).response;
  assert.equal(rpc.status, 403);
  const signedOut = (await request("/signout-with-chatgpt", { headers: { cookie } })).response;
  assert.equal(signedOut.status, 302);
  assert.match(signedOut.headers.get("set-cookie") ?? "", /Max-Age=0/);
});

test("the same build is closed as a production deployment or without the fixture mode", async t => {
  for (const hostEnv of [
    { VERCEL_ENV: "production", ORON_VERCEL_STORAGE: "synthetic-fixture", ORON_PREVIEW_IDENTITY_SECRET: SECRET },
    { VERCEL_ENV: "preview", ORON_PREVIEW_IDENTITY_SECRET: SECRET },
  ]) {
    const request = await start(t, hostEnv);
    const cookie = `${COOKIE}=${await token()}`;
    assert.equal((await request("/api/state", { headers: { cookie, ...spoofed } })).response.status, 401, JSON.stringify(hostEnv));
    assert.equal((await request("/signin-with-chatgpt")).response.status, 503);
    assert.equal((await request("/", { headers: { cookie, ...spoofed } })).response.status, 307);
  }
});

test("hosted synthetic mode under next start: closed without settings, an error when the store is unreachable, never the fixture", async t => {
  const settings = { ORON_PERSISTENCE_DATABASE_URL: "https://127.0.0.1:1", ORON_PERSISTENCE_DATABASE_TOKEN: "synthetic-database-token", ORON_PERSISTENCE_BLOB_TOKEN: "vercel_blob_rw_synthetic_0123456789", ORON_PERSISTENCE_MANIFEST_DIGEST: "a".repeat(64) };
  for (const hostEnv of [
    { VERCEL_ENV: "preview", ORON_VERCEL_STORAGE: "hosted-synthetic", ORON_PREVIEW_IDENTITY_SECRET: SECRET },
    { VERCEL_ENV: "preview", ORON_VERCEL_STORAGE: "hosted-synthetic", ORON_PREVIEW_IDENTITY_SECRET: SECRET, ...settings },
  ]) {
    const request = await start(t, hostEnv);
    const cookie = `${COOKIE}=${await token()}`;
    assert.equal((await request("/signin-with-chatgpt")).response.status, 200, "the synthetic sign-in is available in this mode");
    assert.equal((await request("/api/state", { headers: spoofed })).response.status, 401);
    const state = (await request("/api/state", { headers: { cookie } })).response;
    assert.ok(state.status >= 500, `storage must be closed, got ${state.status}`);
    const body = await state.text();
    assert.ok(!body.includes("127.0.0.1") && !body.includes("synthetic-database-token"), body);
  }
  const production = await start(t, { VERCEL_ENV: "production", ORON_VERCEL_STORAGE: "hosted-synthetic", ORON_PREVIEW_IDENTITY_SECRET: SECRET, ...settings });
  assert.equal((await production("/api/state", { headers: { cookie: `${COOKIE}=${await token()}` } })).response.status, 401);
  assert.equal((await production("/signin-with-chatgpt")).response.status, 503);
});

test("cutover write fence under next start: with the fence on and no freeze, signed-in reads and writes are admitted and served as before", async t => {
  const request = await start(t, { VERCEL_ENV: "preview", ORON_VERCEL_STORAGE: "synthetic-fixture", ORON_PREVIEW_IDENTITY_SECRET: SECRET, SITE_OWNER_PRIVATE: "true", ORON_CUTOVER_FENCE: "synthetic" });
  const { origin } = await request("/host-access/other");
  const signedIn = (await request("/signin-with-chatgpt?return_to=%2F", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin }, body: new URLSearchParams({ token: await token() }).toString() })).response;
  assert.equal(signedIn.status, 303);
  const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0];
  assert.equal((await request("/api/state", { headers: spoofed })).response.status, 401, "the fence changes no authentication answer");
  // Reading state writes lazily, and saving a setting writes: both pass through an admission in the fixture database.
  assert.equal((await request("/api/state", { headers: { cookie } })).response.status, 200);
  const saved = (await request("/api/memory/learning", { method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) })).response;
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal((await request("/", { headers: { cookie } })).response.status, 200);
  assert.equal((await request("/api/state", { headers: { cookie } })).response.status, 200);
});
