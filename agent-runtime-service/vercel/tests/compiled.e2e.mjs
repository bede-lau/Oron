// Compiled-route check: two real `next start` processes of the production build share one disposable SQLite
// file. OpenAI and GitHub are a local stub (see stub-upstream.mjs); payloads and secrets are synthetic.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const secret = "c".repeat(48), cron = "n".repeat(48);
const freePort = () => new Promise((resolve, reject) => { const server = netServer(); server.once("error", reject); server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function stub(t) {
  const state = { requests: [], closed: 0, release: null };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const entry = { method: req.method, url: req.url, headers: req.headers, bytes: body.byteLength, sha256: createHash("sha256").update(body).digest("hex") };
    state.requests.push(entry);
    res.once("close", () => { if (!res.writableEnded) state.closed += 1; });
    if (req.url === "/github/repos/oron/fixture") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ private: false, full_name: "oron/fixture", description: "Synthetic repository" }));
    if (req.url === "/openai/v1/responses" && req.headers.accept === "text/event-stream") {
      res.writeHead(200, { "content-type": "text/event-stream", "x-request-id": "req_stream" });
      res.write("data: one\n\n");
      await new Promise((resolve) => { state.release = resolve; res.once("close", resolve); });
      if (res.destroyed) return;
      res.write("data: two\n\n");
      return res.end();
    }
    if (req.url.startsWith("/openai/v1/")) return res.writeHead(200, { "content-type": "application/json", "x-request-id": "req_json" }).end(JSON.stringify({ output: [{ type: "function_call", name: "fixture" }], received: entry.sha256 }));
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return { state, origin: `http://127.0.0.1:${server.address().port}` };
}

async function start(t, env) {
  assert.ok(existsSync(new URL("../.next/BUILD_ID", import.meta.url)), "Run npm run build first.");
  const port = await freePort();
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: `--import ${join(root, "tests/stub-upstream.mjs")}`, ...env } });
  let log = "";
  child.stdout.on("data", (chunk) => { log += chunk; });
  child.stderr.on("data", (chunk) => { log += chunk; });
  t.after(() => new Promise((resolve) => { if (child.exitCode !== null) return resolve(); child.once("exit", resolve); child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5000).unref(); }));
  const origin = `http://127.0.0.1:${port}`;
  for (const deadline = Date.now() + 60_000; ;) {
    if (child.exitCode !== null) throw new Error(`next start exited early:\n${log}`);
    try { await fetch(`${origin}/healthz`); break; } catch { if (Date.now() > deadline) throw new Error(`next start did not answer:\n${log}`); await sleep(150); }
  }
  return { origin, log: () => log };
}

function signed(path, body, { timestamp = String(Date.now()), nonce = randomUUID(), signal } = {}) {
  const bytes = typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${nonce}.POST.${path}.`).update(bytes).digest("hex");
  return { method: "POST", body: bytes, signal, headers: { "content-type": "application/json", "x-oron-timestamp": timestamp, "x-oron-nonce": nonce, "x-oron-signature": signature } };
}
const terra = { role: "action_preparation", response: { model: "gpt-6.1-terra", input: "fixture", tools: [{ name: "fixture", type: "function" }] } };

test("compiled route: closed by default", async (t) => {
  const upstream = await stub(t);
  const closed = await start(t, { ORON_TEST_UPSTREAM: upstream.origin, ORON_AGENT_RUNTIME_SECRET: secret, OPENAI_API_KEY: "synthetic-key" }); // no host switch, no store
  for (const [path, init] of [["/healthz", {}], ["/", {}], ["/v1/interpretation", signed("/v1/interpretation", terra)], ["/v1/openai", signed("/v1/openai", {})], ["/v1/website", signed("/v1/website", {})]]) {
    assert.equal((await fetch(closed.origin + path, init)).status, 404, path);
  }
  assert.equal(upstream.state.requests.length, 0);
});

test("compiled route: two instances share replay claims, streaming, cancellation, parts and the website gate", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "oron-runtime-e2e-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const upstream = await stub(t);
  const env = { ORON_TEST_UPSTREAM: upstream.origin, ORON_AGENT_RUNTIME_HOST: "vercel", ORON_AGENT_RUNTIME_SECRET: secret, OPENAI_API_KEY: "synthetic-key",
    ORON_AGENT_RUNTIME_FIXTURE_STORE: join(directory, "store.sqlite"), ORON_AGENT_RUNTIME_FIXTURE: "local-only", ORON_PLAYWRIGHT_ORIGINS: "https://shop.example.com",
    ORON_AGENT_RUNTIME_TRANSFER_KEY: randomBytes(32).toString("base64url"), CRON_SECRET: cron };
  const [a, b] = [await start(t, env), await start(t, env)];
  assert.deepEqual(await (await fetch(a.origin + "/healthz")).json(), { status: "ok" });

  // Interpretation, replay across processes, and a race on one nonce.
  const once = signed("/v1/interpretation", terra);
  const first = await fetch(a.origin + "/v1/interpretation", once);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).output[0].name, "fixture");
  assert.equal((await fetch(b.origin + "/v1/interpretation", once)).status, 401);
  assert.equal((await fetch(a.origin + "/v1/interpretation", once)).status, 401);
  const sent = upstream.state.requests.at(-1);
  assert.deepEqual([sent.url, sent.headers.authorization, sent.headers["x-test-redirect"]], ["/openai/v1/responses", "Bearer synthetic-key", "error"]);
  const before = upstream.state.requests.length;
  for (let round = 0; round < 10; round += 1) {
    const fixed = { timestamp: String(Date.now()), nonce: randomUUID() };
    const statuses = await Promise.all([a, b, a, b].map(({ origin }) => fetch(origin + "/v1/interpretation", signed("/v1/interpretation", terra, fixed)).then((r) => r.status)));
    assert.deepEqual(statuses.sort(), [200, 401, 401, 401]);
  }
  assert.equal(upstream.state.requests.length, before + 10);
  assert.equal((await fetch(a.origin + "/v1/interpretation", signed("/v1/interpretation", { ...terra, role: "nope" }))).status, 400);
  assert.equal((await fetch(a.origin + "/v1/openai", signed("/v1/openai", { path: "/v1/models", method: "GET" }))).status, 400);
  assert.equal((await fetch(a.origin + "/v1/interpretation", { method: "POST", body: "{}" })).status, 401);

  // True streaming: the first event is readable while the provider still withholds the second.
  const relay = { path: "/v1/responses", method: "POST", contentType: "application/json", body: '{"stream":true}', accept: "text/event-stream" };
  const stream = await fetch(b.origin + "/v1/openai", signed("/v1/openai", relay));
  assert.deepEqual([stream.status, stream.headers.get("content-type"), stream.headers.get("x-request-id"), stream.headers.get("cache-control")], [200, "text/event-stream", "req_stream", "no-store"]);
  const reader = stream.body.getReader(), decoder = new TextDecoder();
  assert.equal(decoder.decode((await reader.read()).value), "data: one\n\n");
  const next = reader.read();
  assert.equal(await Promise.race([next.then(() => "early"), sleep(300).then(() => "waiting")]), "waiting");
  upstream.state.release();
  assert.equal(decoder.decode((await next).value), "data: two\n\n");
  assert.equal((await reader.read()).done, true);

  // Cancellation: the caller abandons the stream and the provider connection is closed.
  const abort = new AbortController();
  const abandoned = await fetch(a.origin + "/v1/openai", signed("/v1/openai", relay, { signal: abort.signal }));
  await abandoned.body.getReader().read();
  const closedBefore = upstream.state.closed;
  abort.abort();
  for (const deadline = Date.now() + 5_000; upstream.state.closed === closedBefore && Date.now() < deadline;) await sleep(50);
  assert.equal(upstream.state.closed, closedBefore + 1);

  // A 9 MiB relay envelope as signed parts spread over both processes, committed once.
  const body = JSON.stringify({ model: "fixture", input: randomBytes(7 * 1024 * 1024).toString("base64").slice(0, 9 * 1024 * 1024) });
  const whole = Buffer.from(JSON.stringify({ path: "/v1/responses", method: "POST", contentType: "application/json", body }));
  const size = 3 * 1024 * 1024, transfer = randomUUID();
  const parts = Array.from({ length: Math.ceil(whole.byteLength / size) }, (_, index) => whole.subarray(index * size, (index + 1) * size));
  for (const [index, part] of parts.entries()) {
    const path = `/v1/openai/parts/${transfer}/${index}`;
    assert.equal((await fetch((index % 2 ? a : b).origin + path, signed(path, part))).status, 200);
  }
  const commitPath = `/v1/openai/commit/${transfer}`;
  const summary = { parts: parts.length, bytes: whole.byteLength, sha256: createHash("sha256").update(whole).digest("hex") };
  const commits = await Promise.all([a, b].map(({ origin }) => fetch(origin + commitPath, signed(commitPath, summary))));
  assert.deepEqual(commits.map((response) => response.status).sort(), [200, 409]);
  const forwarded = upstream.state.requests.filter((entry) => entry.bytes === Buffer.byteLength(body));
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].sha256, createHash("sha256").update(body).digest("hex"));
  assert.equal((await commits.find((response) => response.status === 200).json()).received, forwarded[0].sha256);

  // Stored parts are ciphertext: the store file does not contain the uploaded bytes.
  const marker = Buffer.from("AT-REST-MARKER-" + randomUUID());
  const idle = randomUUID(), abandonedPath = `/v1/openai/parts/${idle}/0`;
  assert.equal((await fetch(a.origin + abandonedPath, signed(abandonedPath, Buffer.concat([marker, randomBytes(4096)])))).status, 200);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(env.ORON_AGENT_RUNTIME_FIXTURE_STORE);
  t.after(() => db.close());
  const at = db.prepare("SELECT bytes FROM runtime_transfer_parts WHERE transfer = ?").get(idle);
  assert.ok(at && !Buffer.from(at.bytes).includes(marker));

  // Capacity under real concurrency: both processes are offered far more distinct parts than fit.
  const one = randomBytes(3_900_000);
  const offers = await Promise.all(Array.from({ length: 40 }, (_, index) => {
    const path = `/v1/openai/parts/${randomUUID()}/0`;
    return fetch((index % 2 ? a : b).origin + path, signed(path, one)).then((response) => response.status);
  }));
  const live = Number(db.prepare("SELECT SUM(size) AS n FROM runtime_transfer_parts").get().n);
  assert.ok(live <= 64 * 1024 * 1024, `live ${live}`);
  assert.ok(live + one.byteLength > 64 * 1024 * 1024, "the bound was reached");
  assert.deepEqual([...new Set(offers)].sort(), [200, 503]);
  assert.equal(offers.filter((status) => status === 200).length, Math.floor((64 * 1024 * 1024 - marker.byteLength - 4096) / one.byteLength));

  // The scheduled cleanup route: bearer only, and it leaves unexpired parts alone.
  assert.equal((await fetch(a.origin + "/internal/cleanup")).status, 404);
  assert.equal((await fetch(a.origin + "/internal/cleanup", { headers: { authorization: `Bearer ${secret}` } })).status, 404);
  const swept = await fetch(b.origin + "/internal/cleanup", { headers: { authorization: `Bearer ${cron}` } });
  assert.deepEqual([swept.status, (await swept.json()).store.removed.parts], [200, 0]);
  // Expire every stored part directly in the disposable store; with no signed traffic the cleanup removes them.
  db.prepare("UPDATE runtime_transfer_parts SET expires_at = 1").run();
  for (let call = 0; call < 3; call += 1) assert.equal((await fetch(a.origin + "/internal/cleanup", { headers: { authorization: `Bearer ${cron}` } })).status, 200);
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM runtime_transfer_parts").get().n), 0);

  // Website: the API reader works; a registered browser origin stays closed without the sandbox gate.
  const api = await fetch(a.origin + "/v1/website", signed("/v1/website", { url: "https://github.com/oron/fixture" }));
  assert.deepEqual([api.status, await api.json()], [200, { transport: "api", evidence: { url: "https://github.com/oron/fixture", title: "oron/fixture", text: "Synthetic repository" } }]);
  for (const url of ["https://shop.example.com/menu", "https://other.example.com/", "https://127.0.0.1/"]) {
    assert.equal((await fetch(b.origin + "/v1/website", signed("/v1/website", { url }))).status, 422, url);
  }
  for (const instance of [a, b]) assert.ok(!instance.log().includes(secret) && !instance.log().includes("synthetic-key"));
});
