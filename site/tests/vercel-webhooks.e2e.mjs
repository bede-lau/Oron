// Compiled-application check for inbound provider ingress on the Vercel host: the real `next start` server on
// the native build (npm run build:vercel). Requests are sent with node:http so the Host header is the one the
// platform edge would route by. Secrets, identities and updates are synthetic. The preview composition
// exposes no bot token or model credential, so nothing here reaches a provider: delivery, deduplication and
// retry states are fixture evidence in tests/telegram-ingress.test.ts, never claimed from this file.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as netServer } from "node:net";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { signInboxReceipt, signInboxRequest } from "../scripts/personal-inbox-bridge/core.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const SITE = "https://oron-preview.invalid", HOST = new URL(SITE).host;
const TELEGRAM_SECRET = "synthetic-telegram-secret-0123456789", INBOX_SECRET = "synthetic-inbox-ingress-secret-0123456789abcdef", OWNER = "vercel-preview-synthetic:owner";
const freePort = () => new Promise((resolve, reject) => { const probe = netServer(); probe.once("error", reject); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });

async function start(t, settings) {
  assert.ok(existsSync(new URL("../.next/BUILD_ID", import.meta.url)), "Run npm run build:vercel first.");
  const port = await freePort();
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", ORON_HOST: "vercel", SITE_ORIGIN: SITE, VERCEL_ENV: "preview", ORON_VERCEL_STORAGE: "synthetic-fixture", ORON_PREVIEW_IDENTITY_SECRET: "synthetic-preview-identity-secret-0123456789", ...settings };
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { output += chunk; });
  t.after(() => new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once("exit", resolve); child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5000).unref(); }));
  const send = (path, { method = "POST", headers = {}, body, host = HOST } = {}) => new Promise((resolve, reject) => {
    const bytes = body === undefined ? undefined : Buffer.from(body);
    const outgoing = httpRequest({ host: "127.0.0.1", port, method, path, headers: { ...headers, host, ...(bytes ? { "content-length": bytes.length } : {}) } }, response => {
      const chunks = []; response.on("data", chunk => chunks.push(chunk)); response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    outgoing.on("error", reject); outgoing.end(bytes);
  });
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`next start exited:\n${output}`);
    try { await send("/api/state", { method: "GET" }); return { send, output: () => output }; } catch { await new Promise(resolve => setTimeout(resolve, 250)); }
  }
  throw new Error(`next start did not answer:\n${output}`);
}
const update = id => JSON.stringify({ update_id: id, message: { message_id: 1, date: Math.floor(Date.now() / 1000), text: "hello", chat: { id: 900, type: "private" }, from: { id: 900, is_bot: false } } });
const telegram = (secret = TELEGRAM_SECRET) => ({ "content-type": "application/json", ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}) });

test("compiled Telegram webhook: off by default; with settings, the relay's gates and an ignored update", async t => {
  const off = await start(t, {});
  const closed = await off.send("/api/telegram/webhook", { headers: telegram(), body: update(1) });
  assert.deepEqual([closed.status, closed.body.toString()], [503, "Request unavailable."]);
  // The secret alone, without the switch, opens nothing either.
  const half = await start(t, { TELEGRAM_WEBHOOK_SECRET: TELEGRAM_SECRET });
  assert.equal((await half.send("/api/telegram/webhook", { headers: telegram(), body: update(1) })).status, 503);

  const on = await start(t, { ORON_TELEGRAM_INGRESS: "direct", TELEGRAM_WEBHOOK_SECRET: TELEGRAM_SECRET });
  const path = "/api/telegram/webhook";
  const cases = [
    ["wrong secret", { headers: telegram("synthetic-telegram-secret-012345678X"), body: update(2) }, 401],
    ["no secret", { headers: telegram(""), body: update(2) }, 401],
    ["another host", { headers: { ...telegram(), "x-forwarded-host": HOST }, body: update(2), host: "oron-alias.invalid" }, 404],
    ["the bound address as host", { headers: telegram(), body: update(2), host: "127.0.0.1" }, 404],
    ["text/plain", { headers: { ...telegram(), "content-type": "text/plain" }, body: update(2) }, 415],
    ["over 150,000 bytes", { headers: telegram(), body: JSON.stringify({ update_id: 2, pad: "x".repeat(150_000) }) }, 413],
    ["not JSON", { headers: telegram(), body: "{" }, 400],
    ["no update id", { headers: telegram(), body: "{}" }, 400],
    ["GET", { method: "GET", headers: telegram() }, 405],
  ];
  for (const [label, request, status] of cases) {
    const answer = await on.send(path, request);
    assert.deepEqual([answer.status, answer.body.toString()], [status, "Request unavailable."], label);
  }
  assert.equal((await on.send(`${path}?x=1`, { headers: telegram(), body: update(2) })).status, 404);
  // A well-formed update from an unpaired sender is acknowledged and ignored, twice.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const answer = await on.send(path, { headers: telegram(), body: update(3) });
    assert.deepEqual([answer.status, answer.body.toString(), answer.headers["cache-control"]], [200, "OK", "no-store"]);
  }
  assert.ok(!on.output().includes(TELEGRAM_SECRET));
});

test("compiled WhatsApp sidecar ingress: the signed inbox path verifies proofs and receipts", async t => {
  const off = await start(t, {});
  const proof = (operation, body, { host = HOST, secret = INBOX_SECRET } = {}) => {
    const timestamp = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(16).toString("hex"), bytes = Buffer.from(body);
    const signature = signInboxRequest({ secret, audience: `https://${host}`, path: `/api/service/inbox/${operation}`, operation, timestamp, nonce, contentType: "application/json", body: bytes });
    return { nonce, headers: { "content-type": "application/json", authorization: `Oron-Inbox-HMAC-v1 ${signature}`, "x-oron-timestamp": timestamp, "x-oron-nonce": nonce } };
  };
  const outbox = JSON.stringify({ provider: "whatsapp", accountId: "synthetic-account", generation: "synthetic-generation" });
  const closed = proof("outbox", outbox);
  assert.equal((await off.send("/api/service/inbox/outbox", { headers: closed.headers, body: outbox })).status, 403, "off without settings");

  const on = await start(t, { ORON_INBOX_INGRESS: "signed", ORON_INBOX_INGRESS_SECRET: INBOX_SECRET, ORON_INBOX_INGRESS_OWNER: OWNER });
  const receipted = (answer, nonce, operation = "outbox") => answer.headers["x-oron-inbox-receipt"] === signInboxReceipt({ secret: INBOX_SECRET, operation, nonce, status: answer.status, body: answer.body });
  assert.equal((await on.send("/api/service/inbox/outbox", { headers: { "content-type": "application/json", "oai-sites-authorization": "Bearer synthetic" }, body: outbox })).status, 401, "the Sites bearer");
  assert.equal((await on.send("/api/service/inbox/outbox", { headers: proof("outbox", outbox, { secret: "another-synthetic-secret-0123456789abcdef" }).headers, body: outbox })).status, 401, "wrong secret");
  const alias = proof("outbox", outbox, { host: "oron-alias.invalid" });
  assert.equal((await on.send("/api/service/inbox/outbox", { headers: alias.headers, body: outbox, host: "oron-alias.invalid" })).status, 421, "another host");
  const moved = proof("outbox", outbox);
  assert.equal((await on.send("/api/service/inbox/ack", { headers: moved.headers, body: outbox })).status, 401, "moved to another operation");
  // A valid proof reaches the inbox operation as the configured owner. No bridge is connected in this
  // store, so the operation itself refuses; the refusal is the application's, and it is receipted.
  const valid = proof("outbox", outbox);
  const first = await on.send("/api/service/inbox/outbox", { headers: valid.headers, body: outbox });
  assert.ok(![401, 409, 421, 500].includes(first.status), `the operation ran (${first.status} ${first.body})`);
  assert.ok(receipted(first, valid.nonce), "the answer is receipted");
  const replay = await on.send("/api/service/inbox/outbox", { headers: valid.headers, body: outbox });
  assert.equal(replay.status, 401, "a proof is used once");
  assert.ok(receipted(replay, valid.nonce));
  // An enrollment for another account than the store's owner is refused before dispatch.
  const other = await start(t, { ORON_INBOX_INGRESS: "signed", ORON_INBOX_INGRESS_SECRET: INBOX_SECRET, ORON_INBOX_INGRESS_OWNER: "vercel-preview-synthetic:other" });
  const mismatched = proof("outbox", outbox);
  assert.equal((await other.send("/api/service/inbox/outbox", { headers: mismatched.headers, body: outbox })).status, 409);
  console.log(`signed outbox with no connected bridge: ${first.status}`);
});
