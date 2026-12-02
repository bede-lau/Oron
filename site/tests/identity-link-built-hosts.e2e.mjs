// Default-disabled check on the two compiled applications. Needs `npm run build` (Sites Worker) and
// `npm run build:vercel` (Next) first; a missing build skips its test. Run by name:
//
//   node --test tests/identity-link-built-hosts.e2e.mjs
//
// Neither host is given a link configuration, so every account-link step must be 404 on both, signed in or
// not, whatever the caller sends. The Worker runs in local wrangler with temporary local state; the Next
// server runs as the preview fixture host. Identities and secrets are synthetic.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SignJWT } from "jose";

const root = fileURLToPath(new URL("../", import.meta.url));
const SECRET = "synthetic-preview-identity-secret-0123456789";
const STEPS = [["GET", "begin"], ["POST", "begin"], ["GET", "approve"], ["POST", "prepare"], ["POST", "approve"], ["GET", "return"], ["POST", "confirm"]];
const freePort = () => new Promise((resolve, reject) => { const server = createServer(); server.once("error", reject); server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); }); });

async function run(t, args, env, port) {
  const child = spawn(process.execPath, args, { cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", chunk => { log += chunk; });
  child.stderr.on("data", chunk => { log += chunk; });
  t.after(() => new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once("exit", resolve); child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5000).unref(); }));
  const origin = `http://127.0.0.1:${port}`, deadline = Date.now() + Number(process.env.ORON_E2E_TIMEOUT_MS || 90000);
  for (;;) {
    if (child.exitCode !== null) throw new Error(`server exited early:\n${log}`);
    // Both servers print a ready line; a request sent to local wrangler before it can stall the ones after.
    if (!/Ready (on|in) /.test(log)) { if (Date.now() > deadline) throw new Error(`server did not start:\n${log}`); await new Promise(resolve => setTimeout(resolve, 100)); continue; }
    // A connection accepted before the server is ready is abandoned and tried again.
    try { await fetch(`${origin}/account-link/none`, { redirect: "manual", signal: AbortSignal.timeout(3000) }); break; } catch { if (Date.now() > deadline) throw new Error(`server did not answer:\n${log}`); await new Promise(resolve => setTimeout(resolve, 250)); }
  }
  return origin;
}

// One connection per request, and an unanswered request is sent again (three tries): in this harness local
// wrangler leaves some requests unanswered in the first seconds after it reports ready. The cause was not
// established; the same requests sent ten seconds after start were all answered. Only a timeout is retried.
//
// Local wrangler's dev proxy (not the Worker) also answers some POSTs with its own 503, whose body is exactly
// WRANGLER_PROXY_RESTART, when its forward to the Worker fails; it retries only GET and HEAD itself. Measured on
// this build: about a third of POSTs under `wrangler dev`, none in 450 POSTs to the same compiled Worker under
// Miniflare directly (docs/vercel-runtime/CANDIDATE.md). Only that exact answer is sent again (three tries); the
// application's own 503 has another body and fails the test.
const WRANGLER_PROXY_RESTART = "Your worker restarted mid-request. Please try sending the request again. Only GET or HEAD requests are retried automatically.";
export const proxyRetries = { count: 0 };
async function send(origin, method, step, headers) {
  for (let attempt = 1; ; attempt += 1) {
    let response;
    try { response = await once(origin, method, step, headers); } catch (error) { if (attempt === 3 || !/timed out$/.test(error.message)) throw error; continue; }
    if (response.status === 503 && response.text === WRANGLER_PROXY_RESTART && attempt < 3) { proxyRetries.count += 1; continue; }
    return response;
  }
}
function once(origin, method, step, headers) {
  return new Promise((resolve, reject) => {
    const outgoing = request(`${origin}/account-link/${step}`, { method, agent: false, timeout: 5000, headers: { ...headers, ...(method === "POST" ? { origin, "content-type": "application/json", "content-length": "2" } : {}) } }, incoming => {
      let text = "";
      incoming.setEncoding("utf8").on("data", chunk => { text += chunk; }).on("end", () => resolve({ status: incoming.statusCode, headers: incoming.headers, text })).on("error", reject);
    });
    outgoing.on("timeout", () => outgoing.destroy(new Error(`${method} ${step} timed out`))).on("error", reject).end(method === "POST" ? "{}" : undefined);
  });
}

async function allNotFound(origin, headers) {
  for (const [method, step] of STEPS) {
    const response = await send(origin, method, step, headers);
    assert.equal(response.status, 404, `${method} ${step}: ${response.status} ${response.text.slice(0, 200)}`);
    assert.equal(response.headers["cache-control"], "private, no-store", `${method} ${step}`);
    assert.equal(response.headers["referrer-policy"], "no-referrer", `${method} ${step}`);
    assert.equal(response.headers["set-cookie"], undefined, `${method} ${step}`);
    assert.equal(response.text, "Not found.", `${method} ${step}`);
  }
}

test("compiled Next host (preview fixture): account-link steps are not found without a link runtime", { skip: existsSync(join(root, ".next/BUILD_ID")) ? false : "Run npm run build:vercel first." }, async t => {
  const port = await freePort();
  const origin = await run(t, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], { NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", ORON_HOST: "vercel", SITE_ORIGIN: `http://127.0.0.1:${port}`, VERCEL_ENV: "preview", ORON_VERCEL_STORAGE: "synthetic-fixture", ORON_PREVIEW_IDENTITY_SECRET: SECRET }, port);
  await allNotFound(origin, {});
  const issuedAt = Math.floor(Date.now() / 1000);
  const session = await new SignJWT({ email: "owner@oron-preview.invalid" }).setProtectedHeader({ alg: "HS256" }).setSubject("vercel-preview-synthetic:owner").setIssuer("oron-vercel-preview").setAudience("oron-vercel-preview-session").setIssuedAt(issuedAt).setExpirationTime(issuedAt + 600).sign(new TextEncoder().encode(SECRET));
  // Signed in with the synthetic preview session, with link settings named in the environment of the caller's choosing.
  await allNotFound(origin, { cookie: `__Host-oron-preview-session=${session}`, "oai-authenticated-user-id": "vercel-preview-synthetic:owner" });
});

test("compiled Sites Worker (local wrangler): account-link steps are not found without the two settings", { skip: existsSync(join(root, "dist/server/wrangler.json")) ? false : "Run npm run build first." }, async t => {
  const port = await freePort(), state = mkdtempSync(join(tmpdir(), "oron-link-sites-"));
  t.after(() => rmSync(state, { recursive: true, force: true, maxRetries: 5 }));
  const origin = await run(t, ["--import", "./scripts/sites-env.mjs", "./node_modules/wrangler/bin/wrangler.js", "dev", "--config", "dist/server/wrangler.json", "--local", "--persist-to", join(state, "state"), "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0"], { SITES_RUNTIME_ROOT: join(state, "runtime"), CI: "1" }, port);
  await allNotFound(origin, {});
  // With the identity headers the Sites platform would inject for a signed-in owner.
  await allNotFound(origin, { "oai-authenticated-user-id": "synthetic-sites-owner", "oai-authenticated-user-email": "synthetic-sites-owner@sites.invalid" });
  t.diagnostic(`wrangler dev proxy 503 answers sent again: ${proxyRetries.count}`);
});
