// Vercel host candidate: fixture evidence only. Disposable SQLite files, stubbed OpenAI and public sites,
// a fake sandbox provider and synthetic payloads. Nothing here contacts a hosted service.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { durableStore, nonceRetentionMs, schema, transferLimits } from "./durable-store.mjs";
import { createAgentRuntime } from "./index.mjs";
import { egressPolicy, reconcileSandboxes, sandboxBrowserRead, sandboxLimits, sandboxTags } from "./sandbox-browser.mjs";
import { guestRead, guestSource, playwrightVersion } from "./sandbox-guest.mjs";
import { openFixtureSql } from "./vercel/lib/fixture-sql.mjs";
import { composeVercelRuntime, readRuntimeConfig } from "./vercel-composition.mjs";
import { createWebRuntime } from "./web-runtime.mjs";

const secret = "s".repeat(40);
const origin = "https://runtime.invalid";
const terra = { role: "action_preparation", response: { model: "gpt-6.1-terra", store: true, input: "fixture",
  tools: [{ name: "get_action_capabilities", type: "function", strict: true }] } };

function tempStore(t) {
  const directory = mkdtempSync(join(tmpdir(), "oron-runtime-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "store.sqlite");
}
async function openSql(path) {
  const sql = await openFixtureSql({ path });
  for (const statement of schema) await sql.execute(statement, []);
  return sql;
}
/** One "instance": its own connection and handler over the shared store file. */
async function instance(path, options = {}) {
  const sql = options.sql ?? await openSql(path);
  const now = options.now ?? Date.now;
  const handle = createWebRuntime({ secret, openAIKey: "fixture-key", website: async () => ({}),
    store: durableStore(sql, now), now, ...options });
  return { handle, sql };
}
function signed(path, body, { timestamp = String(Date.now()), nonce = randomUUID(), key = secret, signal } = {}) {
  const bytes = typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body);
  const signature = createHmac("sha256", key).update(`${timestamp}.${nonce}.POST.${path}.`).update(bytes).digest("hex");
  return new Request(origin + path, { method: "POST", body: bytes, signal,
    headers: { "content-type": "application/json", "x-oron-timestamp": timestamp, "x-oron-nonce": nonce, "x-oron-signature": signature } });
}
const code = async (response) => (await response.json()).error?.code;
const count = async (sql, table) => Number((await sql.execute(`SELECT COUNT(*) AS n FROM ${table}`, [])).rows[0].n);

test("a replay is rejected by another instance and after a cold start", async (t) => {
  const path = tempStore(t);
  let calls = 0;
  const request = async (url, init) => {
    calls += 1;
    assert.equal(String(url), "https://api.openai.com/v1/responses");
    assert.equal(init.headers.Authorization, "Bearer fixture-key");
    assert.equal(init.redirect, "error");
    assert.equal(JSON.parse(init.body).store, false);
    return Response.json({ output: [{ type: "function_call", name: "get_action_capabilities" }] });
  };
  const first = await instance(path, { request }), second = await instance(path, { request });
  const fixed = { timestamp: String(Date.now()), nonce: randomUUID() };
  const response = await first.handle(signed("/v1/interpretation", terra, fixed));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((await response.json()).output[0].name, "get_action_capabilities");
  assert.equal((await second.handle(signed("/v1/interpretation", terra, fixed))).status, 401);
  const cold = await instance(path, { request });
  assert.equal((await cold.handle(signed("/v1/interpretation", terra, fixed))).status, 401);
  assert.equal(calls, 1);
});

test("the same signed request racing on two instances reaches the provider once", async (t) => {
  const path = tempStore(t);
  let calls = 0;
  const request = async () => { calls += 1; return Response.json({ output: [] }); };
  const instances = await Promise.all([instance(path, { request }), instance(path, { request }), instance(path, { request })]);
  for (let round = 0; round < 20; round += 1) {
    const fixed = { timestamp: String(Date.now()), nonce: randomUUID() };
    const statuses = await Promise.all(instances.map(({ handle }) => handle(signed("/v1/interpretation", terra, fixed)).then((r) => r.status)));
    assert.deepEqual(statuses.sort(), [200, 401, 401]);
  }
  assert.equal(calls, 20);
});

test("an unsigned, stale or tampered request claims nothing, and a failed store fails closed", async (t) => {
  const path = tempStore(t);
  let calls = 0;
  const request = async () => { calls += 1; return Response.json({}); };
  const { handle, sql } = await instance(path, { request });
  const body = JSON.stringify(terra);
  const tampered = signed("/v1/interpretation", body);
  assert.equal((await handle(new Request(tampered.url, { method: "POST", headers: tampered.headers, body: body + " " }))).status, 401);
  assert.equal((await handle(signed("/v1/interpretation", body, { key: "w".repeat(40) }))).status, 401);
  assert.equal((await handle(signed("/v1/interpretation", body, { timestamp: String(Date.now() - 61_000) }))).status, 401);
  assert.equal((await handle(signed("/v1/interpretation", body, { timestamp: String(Date.now() + 61_000) }))).status, 401);
  assert.equal((await handle(signed("/v1/website", body))).status, 200); // the one valid request: signed for its own path
  const moved = signed("/v1/website", body);
  assert.equal((await handle(new Request(origin + "/v1/interpretation", { method: "POST", headers: moved.headers, body }))).status, 401);
  assert.equal((await handle(new Request(origin + "/v1/interpretation", { method: "POST", body }))).status, 401);
  assert.equal(await count(sql, "runtime_nonces"), 1);
  assert.equal(calls, 0);

  const broken = await instance(path, { request, sql: { execute: async () => { throw new Error("store down"); } } });
  const refused = await broken.handle(signed("/v1/interpretation", body));
  assert.equal(refused.status, 503);
  assert.equal(await code(refused), "runtime_unavailable");
  assert.equal(calls, 0);
});

test("a claim is retained while any instance could still accept it, then swept", async (t) => {
  const path = tempStore(t);
  let clock = 1_800_000_000_000;
  const now = () => clock;
  const request = async () => Response.json({});
  const { handle, sql } = await instance(path, { request, now });
  const late = await instance(path, { request, now: () => clock - 59_000 }); // an instance whose clock runs behind
  const fixed = { timestamp: String(clock), nonce: randomUUID() };
  assert.equal((await handle(signed("/v1/interpretation", terra, fixed))).status, 200);
  const expiry = Number((await sql.execute("SELECT expires_at FROM runtime_nonces", [])).rows[0].expires_at);
  assert.equal(expiry, clock + nonceRetentionMs);
  assert.ok(nonceRetentionMs >= 2 * 60_000);

  clock += 119_000; // the slow instance still sees the timestamp inside its window
  const store = durableStore(sql, now);
  await store.sweep(true);
  assert.equal(await count(sql, "runtime_nonces"), 1);
  assert.equal((await late.handle(signed("/v1/interpretation", terra, fixed))).status, 401);

  clock = expiry + 1;
  await store.sweep(true);
  assert.equal(await count(sql, "runtime_nonces"), 0);
  assert.equal((await handle(signed("/v1/interpretation", terra, fixed))).status, 401); // far outside the window
});

test("the sweep is bounded, periodic and never fails a request", async (t) => {
  const path = tempStore(t);
  let clock = 1_800_000_000_000;
  const sql = await openSql(path);
  for (let index = 0; index < 700; index += 1) await sql.execute("INSERT INTO runtime_nonces VALUES (?, ?)", [`old-${index}`, clock - 1 - index]);
  const store = durableStore(sql, () => clock);
  assert.equal(await store.claimNonce({ nonce: randomUUID(), timestamp: clock }), true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await count(sql, "runtime_nonces"), 700 - 512 + 1);
  assert.equal(await store.claimNonce({ nonce: randomUUID(), timestamp: clock }), true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await count(sql, "runtime_nonces"), 700 - 512 + 2); // not again inside the interval
  clock += 30_001;
  assert.equal(await store.claimNonce({ nonce: randomUUID(), timestamp: clock }), true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await count(sql, "runtime_nonces"), 3);

  let statements = 0;
  const flaky = { execute: async (text, args) => { statements += 1; if (/^DELETE/.test(text)) throw new Error("sweep down"); return sql.execute(text, args); } };
  const guarded = durableStore(flaky, () => clock);
  assert.equal(await guarded.claimNonce({ nonce: randomUUID(), timestamp: clock }), true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(statements >= 2);
});

test("interpretation keeps the role and model allow lists, limits and disabled storage", async (t) => {
  const path = tempStore(t);
  let calls = 0;
  let upstream = () => Response.json({ output: [] });
  const { handle } = await instance(path, { request: async () => { calls += 1; return upstream(); } });
  for (const input of [
    { ...terra, role: "unknown_role" },
    { ...terra, response: { ...terra.response, model: "gpt-6.1" } },
    { ...terra, response: { ...terra.response, model: "gpt-6.1-terra-latest" } },
    { ...terra, response: { ...terra.response, stream: true } },
    { ...terra, response: { ...terra.response, background: true } },
    { ...terra, response: { ...terra.response, previous_response_id: "resp_1" } },
    { ...terra, response: { ...terra.response, tools: [{ type: "web_search" }] } },
    { ...terra, response: { ...terra.response, tools: Array.from({ length: 33 }, () => ({ type: "function" })) } },
  ]) {
    const refused = await handle(signed("/v1/interpretation", input));
    assert.equal(refused.status, 400);
    assert.equal(await code(refused), "unsupported_interpretation");
  }
  assert.equal(await code(await handle(signed("/v1/interpretation", "[1]"))), "invalid_request");
  assert.equal(await code(await handle(signed("/v1/interpretation", "{"))), "invalid_json");
  assert.equal(calls, 0);
  assert.equal((await handle(signed("/v1/interpretation", { ...terra, response: { ...terra.response, model: "gpt-6.1-terra-2026-10-01" } }))).status, 200);

  const large = JSON.stringify({ ...terra, pad: "x".repeat(512 * 1024) });
  const tooLarge = await handle(signed("/v1/interpretation", large));
  assert.equal(tooLarge.status, 413);
  assert.equal(await code(tooLarge), "payload_too_large");
  upstream = () => new Response("x".repeat(2 * 1024 * 1024 + 1));
  assert.equal((await handle(signed("/v1/interpretation", terra))).status, 413);
  upstream = () => Response.json({ error: { message: "limit" } }, { status: 429 });
  assert.equal((await handle(signed("/v1/interpretation", terra))).status, 429);
  upstream = () => { throw new Error("network"); };
  assert.equal((await handle(signed("/v1/interpretation", terra))).status, 502);

  for (const [method, path2] of [["GET", "/v1/interpretation"], ["POST", "/v1/unknown"], ["POST", "/v1/openai/"], ["POST", "/v1/interpretation?x=1"], ["PUT", "/v1/openai"]]) {
    assert.equal((await handle(new Request(origin + path2, { method, body: method === "GET" ? undefined : "{}" }))).status, 404);
  }
  const health = await handle(new Request(origin + "/healthz"));
  assert.deepEqual([health.status, await health.json()], [200, { status: "ok" }]);
});

test("the relay keeps its route allow list, fixed destination and forwarded headers", async (t) => {
  const path = tempStore(t);
  const seen = [];
  const { handle } = await instance(path, { request: async (url, init) => {
    seen.push({ url: String(url), method: init.method, headers: Object.fromEntries(init.headers), body: init.body, redirect: init.redirect });
    return new Response('{"id":"resp_fixture"}', { status: 201, headers: { "content-type": "application/json", "x-request-id": "req_1", "retry-after": "3", "set-cookie": "a=b", "x-secret": "no" } });
  } });
  const send = (input) => handle(signed("/v1/openai", input));
  for (const input of [
    { path: "/v1/models", method: "GET" },
    { path: "/v1/responses", method: "GET" },
    { path: "/v1/responses?x=1", method: "POST", contentType: "application/json", body: "{}" },
    { path: "https://example.invalid/v1/responses", method: "POST", contentType: "application/json", body: "{}" },
    { path: "//example.invalid/v1/responses", method: "POST", contentType: "application/json", body: "{}" },
    { path: "/v1/../v1/responses", method: "POST", contentType: "application/json", body: "{}" },
    { path: "/v1/responses", method: "POST", contentType: "text/plain", body: "{}" },
    { path: "/v1/responses", method: "POST", contentType: "application/json", body: "{}", accept: "text/html" },
    { path: "/v1/responses", method: "POST", contentType: "application/json", body: "{}", idempotencyKey: "a b" },
    { path: "/v1/agents/sessions/s_1/items?after=a&after=b", method: "GET" },
    { path: "/v1/agents/sessions/s_1/items?cursor=a", method: "GET" },
    { path: "/v1/agents/sessions/s_1", method: "POST", contentType: "application/json", body: "{}" },
    { path: "/v1/agents/sessions/s_1", method: "GET", body: "{}" },
    { path: "/v1/audio/transcriptions", method: "POST", contentType: "multipart/form-data; boundary=short", body: "AAAA" },
    { path: "/v1/audio/transcriptions", method: "POST", contentType: "multipart/form-data; boundary=fixture-boundary", body: "not base64!" },
  ]) {
    const refused = await send(input);
    assert.equal(refused.status, 400, JSON.stringify(input));
    assert.equal(await code(refused), "unsupported_operation");
  }
  assert.equal(seen.length, 0);

  const created = await send({ path: "/v1/responses", method: "POST", contentType: "application/json", body: '{"model":"fixture"}', accept: "text/event-stream", idempotencyKey: "key-1" });
  assert.equal(created.status, 201);
  assert.deepEqual([created.headers.get("x-request-id"), created.headers.get("retry-after"), created.headers.get("set-cookie"), created.headers.get("x-secret"), created.headers.get("cache-control")],
    ["req_1", "3", null, null, "no-store"]);
  assert.equal(await created.text(), '{"id":"resp_fixture"}');
  const audio = Buffer.from("--fixture-boundary\r\nsynthetic audio\r\n--fixture-boundary--");
  await send({ path: "/v1/audio/transcriptions", method: "POST", contentType: "multipart/form-data; boundary=fixture-boundary", body: audio.toString("base64") });
  await send({ path: "/v1/agents/sessions", method: "POST", contentType: "application/json", body: "{}" });
  await send({ path: "/v1/agents/sessions/s_1/items?after=a&limit=5&order=asc", method: "GET" });
  await send({ path: "/v1/agents/sessions/s_1/events", method: "GET", accept: "text/event-stream" });
  await send({ path: "/v1/agents/sessions/s_1", method: "DELETE" });
  await send({ path: "/v1/decisions", method: "POST", contentType: "application/json", body: "{}" });
  assert.deepEqual(seen.map((call) => `${call.method} ${call.url}`), [
    "POST https://api.openai.com/v1/responses", "POST https://api.openai.com/v1/audio/transcriptions",
    "POST https://api.openai.com/v1/agents/sessions", "GET https://api.openai.com/v1/agents/sessions/s_1/items?after=a&limit=5&order=asc",
    "GET https://api.openai.com/v1/agents/sessions/s_1/events", "DELETE https://api.openai.com/v1/agents/sessions/s_1",
    "POST https://api.openai.com/v1/decisions"]);
  for (const call of seen) {
    assert.equal(call.headers.authorization, "Bearer fixture-key");
    assert.equal(call.redirect, "manual");
    assert.ok(new URL(call.url).origin === "https://api.openai.com");
  }
  assert.deepEqual([seen[0].headers.accept, seen[0].headers["idempotency-key"], seen[0].body], ["text/event-stream", "key-1", '{"model":"fixture"}']);
  assert.ok(Buffer.from(seen[1].body).equals(audio));
  assert.equal(seen[2].headers["openai-beta"], "agents=v1");
  assert.equal(seen[0].headers["openai-beta"], undefined);
});

test("the relay streams each chunk as it arrives and a client cancel aborts the provider call", async (t) => {
  const path = tempStore(t);
  let release, upstreamSignal, cancelled = false;
  const gate = new Promise((resolve) => { release = resolve; });
  const { handle } = await instance(path, { request: async (_url, init) => {
    upstreamSignal = init.signal;
    let step = 0;
    return new Response(new ReadableStream({
      async pull(controller) {
        step += 1;
        if (step === 1) return controller.enqueue(new TextEncoder().encode("data: one\n\n"));
        if (step === 2) { await gate; return controller.enqueue(new TextEncoder().encode("data: two\n\n")); }
        await new Promise(() => {}); // an open stream
      },
      cancel() { cancelled = true; },
    }), { headers: { "content-type": "text/event-stream" } });
  } });
  const response = await handle(signed("/v1/openai", { path: "/v1/responses", method: "POST", contentType: "application/json", body: "{}", accept: "text/event-stream" }));
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.equal(new TextDecoder().decode(first.value), "data: one\n\n"); // delivered while the second chunk is still withheld
  const second = reader.read();
  assert.equal(await Promise.race([second.then(() => "early"), new Promise((resolve) => setTimeout(() => resolve("waiting"), 30))]), "waiting");
  release();
  assert.equal(new TextDecoder().decode((await second).value), "data: two\n\n");
  assert.equal(upstreamSignal.aborted, false);
  await reader.cancel();
  assert.equal(upstreamSignal.aborted, true);
  assert.equal(cancelled, true);
});

test("a request aborted before the provider answers cancels the provider call, and the response cap ends the stream", async (t) => {
  const path = tempStore(t);
  let upstreamSignal;
  const first = await instance(path, { request: (_url, init) => new Promise((_resolve, reject) => {
    upstreamSignal = init.signal;
    init.signal.addEventListener("abort", () => reject(init.signal.reason));
  }) });
  const client = new AbortController();
  const pending = first.handle(signed("/v1/openai", { path: "/v1/responses", method: "POST", contentType: "application/json", body: "{}" }, { signal: client.signal }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  client.abort();
  assert.equal((await pending).status, 504);
  assert.equal(upstreamSignal.aborted, true);

  let cancelled = false;
  const chunk = new Uint8Array(1024 * 1024);
  const second = await instance(path, { request: async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(chunk); }, cancel() { cancelled = true; },
  })) });
  const response = await second.handle(signed("/v1/openai", { path: "/v1/responses", method: "POST", contentType: "application/json", body: "{}" }));
  let received = 0;
  await assert.rejects(async () => { for await (const part of response.body) received += part.byteLength; }, /response_limit/);
  assert.equal(received, 16 * 1024 * 1024);
  assert.equal(cancelled, true);
});

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function envelope(bytes) {
  const body = JSON.stringify({ model: "fixture", input: randomBytes(Math.ceil(bytes * 3 / 4)).toString("base64").slice(0, bytes) });
  return Buffer.from(JSON.stringify({ path: "/v1/responses", method: "POST", contentType: "application/json", body }));
}
const slices = (bytes, size) => Array.from({ length: Math.ceil(bytes.byteLength / size) }, (_, index) => bytes.subarray(index * size, (index + 1) * size));

test("a relay request above one platform request arrives as signed parts and is forwarded once, byte for byte", async (t) => {
  const path = tempStore(t);
  const received = [];
  const request = async (url, init) => { received.push({ url: String(url), body: init.body }); return Response.json({ id: "resp_large" }); };
  const first = await instance(path, { request }), second = await instance(path, { request });
  const whole = envelope(9 * 1024 * 1024); // about the largest chat attachment request
  const parts = slices(whole, 3 * 1024 * 1024);
  assert.ok(parts.every((part) => part.byteLength < 4_500_000));
  const transfer = randomUUID();
  for (const [index, part] of parts.entries()) {
    const stored = await (index % 2 ? second : first).handle(signed(`/v1/openai/parts/${transfer}/${index}`, part));
    assert.deepEqual([stored.status, await stored.json()], [200, { received: index }]);
  }
  // A retried part with the same bytes is accepted; different bytes are not.
  assert.equal((await second.handle(signed(`/v1/openai/parts/${transfer}/0`, parts[0]))).status, 200);
  assert.equal(await code(await second.handle(signed(`/v1/openai/parts/${transfer}/0`, Buffer.from("other")))), "transfer_conflict");
  const summary = { parts: parts.length, bytes: whole.byteLength, sha256: digest(whole) };
  const commits = await Promise.all([first, second].map(({ handle }) => handle(signed(`/v1/openai/commit/${transfer}`, summary))));
  assert.deepEqual(commits.map((response) => response.status).sort(), [200, 409]);
  assert.equal(received.length, 1);
  assert.equal(received[0].url, "https://api.openai.com/v1/responses");
  assert.equal(received[0].body, JSON.parse(whole).body);
  assert.equal(await count(first.sql, "runtime_transfer_parts"), 0);
  assert.equal(await code(await first.handle(signed(`/v1/openai/commit/${transfer}`, summary))), "transfer_committed");
  // A part sent after the commit is refused and not stored.
  assert.equal(await code(await first.handle(signed(`/v1/openai/parts/${transfer}/0`, parts[0]))), "transfer_conflict");
  assert.equal(await count(first.sql, "runtime_transfer_parts"), 0);
});

test("a transfer that does not match its signed commit is discarded and nothing is forwarded", async (t) => {
  const path = tempStore(t);
  let calls = 0, clock = Date.now();
  const { handle, sql } = await instance(path, { request: async () => { calls += 1; return Response.json({}); }, now: () => clock });
  const whole = envelope(200_000), parts = slices(whole, 80_000);
  const upload = async (transfer, chosen = parts) => { for (const [index, part] of chosen.entries()) assert.equal((await handle(signed(`/v1/openai/parts/${transfer}/${index}`, part, { timestamp: String(clock) }))).status, 200); };
  const commit = (transfer, summary) => handle(signed(`/v1/openai/commit/${transfer}`, summary, { timestamp: String(clock) }));
  const good = { parts: parts.length, bytes: whole.byteLength, sha256: digest(whole) };

  for (const [wrong, chosen] of [
    [{ ...good, sha256: digest(Buffer.from("other")) }, parts],
    [{ ...good, bytes: good.bytes + 1 }, parts],
    [{ ...good, parts: good.parts + 1 }, parts],
    [good, parts.slice(0, 2)],                    // a missing part
    [good, [parts[1], parts[0], parts[2]]],       // reordered
  ]) {
    const transfer = randomUUID();
    await upload(transfer, chosen);
    const refused = await commit(transfer, wrong);
    assert.deepEqual([refused.status, await code(refused)], [400, "invalid_transfer"]);
    assert.equal(await count(sql, "runtime_transfer_parts"), 0);
    assert.equal(await code(await commit(transfer, good)), "transfer_committed"); // not retried into validity
  }
  // A gap in the indexes.
  const gap = randomUUID();
  await handle(signed(`/v1/openai/parts/${gap}/0`, parts[0], { timestamp: String(clock) }));
  await handle(signed(`/v1/openai/parts/${gap}/2`, parts[2], { timestamp: String(clock) }));
  assert.equal(await code(await commit(gap, { ...good, parts: 2 })), "invalid_transfer");
  // Expired parts are not assembled, and the sweep removes them.
  const slow = randomUUID();
  await upload(slow);
  clock += transferLimits.ttlMs + 1;
  assert.equal(await code(await commit(slow, good)), "invalid_transfer");
  const idle = randomUUID();
  clock += 1;
  await upload(idle);
  clock += transferLimits.ttlMs + nonceRetentionMs + 60_000;
  await durableStore(sql, () => clock).sweep(true);
  assert.deepEqual([await count(sql, "runtime_transfer_parts"), await count(sql, "runtime_transfer_commits")], [0, 0]);
  // The assembled bytes still pass the unchanged relay validation.
  const hostile = Buffer.from(JSON.stringify({ path: "/v1/models", method: "GET" }));
  const transfer = randomUUID();
  await handle(signed(`/v1/openai/parts/${transfer}/0`, hostile, { timestamp: String(clock) }));
  assert.equal(await code(await commit(transfer, { parts: 1, bytes: hostile.byteLength, sha256: digest(hostile) })), "unsupported_operation");
  assert.equal(calls, 0);
});

test("parts are bounded per part, per transfer and across live transfers, and need a signature", async (t) => {
  const path = tempStore(t);
  const { handle, sql } = await instance(path, { request: async () => Response.json({}) });
  const transfer = randomUUID();
  assert.equal((await handle(signed(`/v1/openai/parts/${transfer}/0`, new Uint8Array(transferLimits.partBytes + 1)))).status, 413);
  assert.equal((await handle(signed(`/v1/openai/parts/${transfer}/8`, "x"))).status, 404);
  assert.equal((await handle(signed(`/v1/openai/parts/not-a-transfer/0`, "x"))).status, 404);
  assert.equal((await handle(signed(`/v1/openai/parts/${transfer}/0`, ""))).status, 400);
  assert.equal((await handle(signed(`/v1/openai/parts/${transfer}/0`, "x", { key: "w".repeat(40) }))).status, 401);
  const unsignedPath = signed(`/v1/openai/parts/${transfer}/1`, "x"); // a signature binds the transfer and index
  assert.equal((await handle(new Request(origin + `/v1/openai/parts/${transfer}/2`, { method: "POST", headers: unsignedPath.headers, body: "x" }))).status, 401);
  for (const summary of [{ parts: 9, bytes: 1, sha256: "a".repeat(64) }, { parts: 1, bytes: 16 * 1024 * 1024 + 1, sha256: "a".repeat(64) }, { parts: 1, bytes: 1, sha256: "A" }]) {
    assert.equal(await code(await handle(signed(`/v1/openai/commit/${randomUUID()}`, summary))), "invalid_request");
  }
  assert.equal(await count(sql, "runtime_transfer_parts"), 0);
  // Eight full parts exceed the 16 MiB request bound at commit.
  const full = new Uint8Array(transferLimits.partBytes).fill(120);
  for (let index = 0; index < 5; index += 1) assert.equal((await handle(signed(`/v1/openai/parts/${transfer}/${index}`, full))).status, 200);
  assert.equal(await code(await handle(signed(`/v1/openai/commit/${transfer}`, { parts: 5, bytes: 16 * 1024 * 1024, sha256: "a".repeat(64) }))), "invalid_transfer");
  // Live capacity across transfers.
  let stored = 0, refused;
  for (let round = 0; round < 4 && !refused; round += 1) {
    const other = randomUUID();
    for (let index = 0; index < 8; index += 1) {
      const response = await handle(signed(`/v1/openai/parts/${other}/${index}`, full));
      if (response.status === 200) stored += 1; else { refused = response; break; }
    }
  }
  assert.equal(stored, Math.floor(transferLimits.liveBytes / transferLimits.partBytes));
  assert.deepEqual([refused.status, await code(refused)], [503, "transfer_capacity"]);
});

test("the web handler and the Node server give the same answers to the same signed requests", async (t) => {
  const path = tempStore(t);
  const request = async (url, init) => String(url).endsWith("/v1/responses") && init.redirect === "error"
    ? Response.json({ output: [{ type: "message" }] }, { status: 200 })
    : new Response("data: fixture\n\n", { status: 200, headers: { "content-type": "text/event-stream", "x-request-id": "req_p" } });
  const website = async (url) => { if (url !== "https://github.com/oron/fixture") throw new Error("no"); return { transport: "api", evidence: { url, title: "oron/fixture", text: "" } }; };
  const server = createAgentRuntime({ secret, openAIKey: "fixture-key", website, request });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const { handle } = await instance(path, { request, website });
  for (const [route, body, key] of [
    ["/v1/interpretation", terra], ["/v1/interpretation", { ...terra, role: "nope" }], ["/v1/interpretation", "{"], ["/v1/interpretation", "[]"],
    ["/v1/interpretation", terra, "w".repeat(40)],
    ["/v1/openai", { path: "/v1/responses", method: "POST", contentType: "application/json", body: "{}", accept: "text/event-stream" }],
    ["/v1/openai", { path: "/v1/models", method: "GET" }],
    ["/v1/website", { url: "https://github.com/oron/fixture" }], ["/v1/website", { url: "https://example.invalid/" }],
    ["/v1/unknown", {}],
  ]) {
    const web = await handle(signed(route, body, { key }));
    const node = await fetch(base + route, (({ method, headers }) => ({ method, headers, body: typeof body === "string" ? body : JSON.stringify(body) }))(signed(route, body, { key })));
    assert.deepEqual([web.status, web.headers.get("content-type"), web.headers.get("cache-control"), web.headers.get("x-request-id"), await web.text()],
      [node.status, node.headers.get("content-type"), node.headers.get("cache-control"), node.headers.get("x-request-id"), await node.text()], `${route} ${JSON.stringify(body).slice(0, 60)}`);
  }
});

// ---- website reader and the sandbox browser ----

const settings = (path, extra = {}) => ({ ORON_AGENT_RUNTIME_HOST: "vercel", ORON_AGENT_RUNTIME_SECRET: secret, OPENAI_API_KEY: "fixture-key",
  ORON_AGENT_RUNTIME_FIXTURE_STORE: path, ORON_AGENT_RUNTIME_FIXTURE: "local-only", ...extra });
const adapters = (extra = {}) => ({ openFixtureSql, openHostedSql: async () => { throw new Error("no hosted store in tests"); },
  openSandboxProvider: async () => { throw new Error("no sandbox in tests"); }, ...extra });

function fakeProvider(script = {}) {
  const events = [], live = new Map();
  let serial = 0;
  return { events, live,
    async create(options) {
      if (script.create) await script.create(options);
      const id = `sbx_${serial += 1}`;
      live.set(id, { createdAt: script.createdAt ?? Date.now() });
      events.push({ type: "create", id, options });
      return { id,
        async write(files) { events.push({ type: "write", id, files }); },
        async run(command) { events.push({ type: "run", id, command }); return script.run ? script.run(command) : { exitCode: 0, stdout: "" }; },
        async stop() { events.push({ type: "stop", id }); if (script.stop) return script.stop(id); live.delete(id); return "stopped"; } };
    },
    async list(tags) {
      events.push({ type: "list", tags });
      return [...live].map(([id, { createdAt }]) => ({ id, createdAt, stop: async () => { events.push({ type: "stop", id }); live.delete(id); return "stopped"; } }));
    } };
}
const publicResolve = async () => [{ address: "93.184.216.34", family: 4 }];
const evidence = (url, extra = {}) => ({ exitCode: 0, stdout: JSON.stringify({ ok: true, playwright: playwrightVersion, evidence: { url, title: "Fixture", text: "Public text", ...extra } }) + "\n" });

test("the sandbox browser gets one URL, provider-enforced egress and no credentials, and is always stopped", async () => {
  const address = new URL("https://shop.example.com/menu");
  const provider = fakeProvider({ run: () => evidence(address.href) });
  const read = sandboxBrowserRead({ provider, snapshotId: "snap_fixture_0001", resolve: publicResolve });
  assert.deepEqual(await read(address, new AbortController().signal), { url: address.href, title: "Fixture", text: "Public text" });
  const [create, write, run, stop] = provider.events;
  assert.deepEqual(provider.events.map((event) => event.type), ["create", "write", "run", "stop"]);
  assert.deepEqual(Object.keys(create.options).sort(), ["networkPolicy", "signal", "snapshotId", "tags", "timeoutMs"]); // no env, ports or credentials
  assert.equal(create.options.snapshotId, "snap_fixture_0001");
  assert.equal(create.options.timeoutMs, sandboxLimits.ttlMs);
  assert.deepEqual(create.options.tags, sandboxTags);
  assert.deepEqual(create.options.networkPolicy, egressPolicy("shop.example.com"));
  assert.deepEqual(Object.keys(create.options.networkPolicy.allow), ["shop.example.com"]);
  assert.deepEqual(create.options.networkPolicy.allow["shop.example.com"][0].match, { method: ["GET", "HEAD"] });
  assert.equal(create.options.networkPolicy.allow["shop.example.com"].at(-1).response.statusCode, 403);
  for (const range of ["10.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10"]) {
    assert.ok(create.options.networkPolicy.subnets.deny.includes(range), range);
  }
  assert.deepEqual(write.files, [{ path: "/tmp/oron-reader.mjs", content: guestSource }]);
  assert.deepEqual([run.command.cmd, run.command.args, run.command.timeoutMs], ["node", ["/tmp/oron-reader.mjs", address.href], sandboxLimits.runMs]);
  assert.equal(run.command.env, undefined);
  for (const forbidden of ["fixture-key", secret, "OPENAI", "process.env", "Authorization"]) assert.ok(!guestSource.includes(forbidden), forbidden);
  assert.equal(stop.id, create.id);
  assert.equal(provider.live.size, 0);
});

test("the sandbox is stopped on every failure, and a failed stop is reported and fails the read", async () => {
  const address = new URL("https://shop.example.com/menu");
  const signal = () => new AbortController().signal;
  for (const [name, run] of [
    ["non-zero exit", () => ({ exitCode: 1, stdout: '{"ok":false}\n' })],
    ["throws", () => { throw new Error("command failed"); }],
    ["not json", () => ({ exitCode: 0, stdout: "<html>" })],
    ["oversized", () => ({ exitCode: 0, stdout: "x".repeat(sandboxLimits.stdoutChars + 1) })],
    ["other origin", () => evidence("https://evil.example.net/menu")],
    ["wrong package", () => ({ exitCode: 0, stdout: JSON.stringify({ ok: true, playwright: "1.0.0", evidence: { url: address.href, title: "", text: "" } }) })],
    ["long title", () => evidence(address.href, { title: "t".repeat(513) })],
    ["long text", () => evidence(address.href, { text: "t".repeat(16_001) })],
  ]) {
    const provider = fakeProvider({ run });
    await assert.rejects(sandboxBrowserRead({ provider, snapshotId: "snap_fixture_0001", resolve: publicResolve })(address, signal()), undefined, name);
    assert.deepEqual([provider.events.at(-1).type, provider.live.size], ["stop", 0], name);
  }
  // Private or mixed resolution never creates a sandbox.
  for (const answers of [[{ address: "10.0.0.5", family: 4 }], [{ address: "93.184.216.34", family: 4 }, { address: "127.0.0.1", family: 4 }], []]) {
    const provider = fakeProvider();
    await assert.rejects(sandboxBrowserRead({ provider, snapshotId: "snap_fixture_0001", resolve: async () => answers })(address, signal()));
    assert.equal(provider.events.length, 0);
  }
  // Cancelled before creation: nothing is created. Cancelled during the run: stopped.
  const before = fakeProvider(), cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(sandboxBrowserRead({ provider: before, snapshotId: "snap_fixture_0001", resolve: publicResolve })(address, cancelled.signal));
  assert.equal(before.events.length, 0);
  const during = new AbortController();
  const running = fakeProvider({ run: ({ signal: runSignal }) => new Promise((_resolve, reject) => { runSignal.addEventListener("abort", () => reject(runSignal.reason)); during.abort(); }) });
  await assert.rejects(sandboxBrowserRead({ provider: running, snapshotId: "snap_fixture_0001", resolve: publicResolve })(address, during.signal));
  assert.deepEqual([running.events.at(-1).type, running.live.size], ["stop", 0]);
  // A stop that does not confirm is logged and fails the read even when evidence was returned.
  const logged = [], info = console.info;
  console.info = (line) => logged.push(JSON.parse(line));
  try {
    for (const stop of [() => "stopping", () => { throw new Error("provider down"); }]) {
      const stuck = fakeProvider({ run: () => evidence(address.href), stop });
      await assert.rejects(sandboxBrowserRead({ provider: stuck, snapshotId: "snap_fixture_0001", resolve: publicResolve })(address, signal()), /still running/);
    }
  } finally { console.info = info; }
  assert.deepEqual(logged.map((entry) => entry.event), ["sandbox_cleanup_failed", "sandbox_cleanup_failed"]);
  assert.throws(() => sandboxBrowserRead({ provider: fakeProvider(), snapshotId: "" }), /snapshot/);
});

test("reconciliation stops only tagged sandboxes that outlived their lease", async () => {
  const provider = fakeProvider();
  const clock = 1_800_000_000_000;
  provider.live.set("sbx_old", { createdAt: clock - sandboxLimits.ttlMs - 1 });
  provider.live.set("sbx_live", { createdAt: clock - 1_000 });
  assert.deepEqual(await reconcileSandboxes(provider, () => clock), { stopped: 1, failed: 0 });
  assert.deepEqual([...provider.live.keys()], ["sbx_live"]);
  assert.deepEqual(provider.events[0], { type: "list", tags: sandboxTags });
});

function fakeChromium(pageOptions = {}) {
  const state = { launched: [], closed: 0, routed: [], sockets: 0 };
  const chromium = { async launch(options) {
    state.launched.push(options);
    return {
      async newContext(params) {
        state.context = params;
        let handler;
        return {
          async route(_pattern, callback) { handler = callback; },
          async routeWebSocket(_pattern, callback) { callback({ close() { state.sockets += 1; } }); },
          async newPage() {
            return {
              async goto(href) {
                for (const attempt of pageOptions.requests ?? [{ url: href, method: "GET" }]) {
                  const outcome = { url: attempt.url };
                  await handler({
                    request: () => ({ url: () => attempt.url, method: () => attempt.method }),
                    abort: async () => { outcome.result = "abort"; },
                    fetch: async (options) => { outcome.fetch = options; return { status: () => attempt.status ?? 200, body: async () => Buffer.alloc(attempt.size ?? 10) }; },
                    fulfill: async () => { outcome.result = "fulfill"; },
                  });
                  state.routed.push(outcome);
                }
                if (pageOptions.gotoError) throw new Error("navigation failed");
                return { ok: () => pageOptions.ok ?? true };
              },
              url: () => pageOptions.finalUrl ?? "https://shop.example.com/menu",
              evaluate: async () => ({ title: "Fixture", text: "Public text" }),
            };
          },
        };
      },
      async close() { state.closed += 1; },
    };
  } };
  return { chromium, state };
}

test("the guest program keeps the same-origin, read-only, bounded request policy and always closes Chromium", async () => {
  const href = "https://shop.example.com/menu";
  const requests = [
    { url: href, method: "GET" },
    { url: "https://shop.example.com/app.js", method: "GET" },
    { url: "https://cdn.example.net/app.js", method: "GET" },
    { url: "https://shop.example.com/api?x=1", method: "GET" },
    { url: "https://shop.example.com/form", method: "POST" },
    { url: "https://user:pw@shop.example.com/a", method: "GET" },
    { url: "https://shop.example.com/moved", method: "GET", status: 302 },
    { url: "https://shop.example.com/huge", method: "GET", size: 1024 * 1024 + 1 },
    ...Array.from({ length: 24 }, (_, index) => ({ url: `https://shop.example.com/r${index}`, method: "HEAD" })),
  ];
  const { chromium, state } = fakeChromium({ requests });
  assert.deepEqual(await guestRead(href, { chromium, version: playwrightVersion, expected: playwrightVersion }), { url: href, title: "Fixture", text: "Public text" });
  assert.deepEqual(state.routed.slice(0, 8).map((entry) => entry.result), ["fulfill", "fulfill", "abort", "abort", "abort", "abort", "abort", "abort"]);
  assert.equal(state.routed.filter((entry) => entry.result === "fulfill").length, 2 + 20); // 24 same-origin requests in total, including the four above
  assert.ok(state.routed.filter((entry) => entry.fetch).every((entry) => entry.fetch.maxRedirects === 0));
  assert.deepEqual([state.launched[0].headless, state.launched[0].chromiumSandbox, state.context, state.sockets, state.closed],
    [true, true, { acceptDownloads: false, serviceWorkers: "block" }, 1, 1]);
  assert.ok(!state.launched[0].args.some((flag) => flag.includes("no-sandbox")));

  for (const options of [{ ok: false }, { finalUrl: "https://evil.example.net/" }, { gotoError: true }]) {
    const failing = fakeChromium(options);
    await assert.rejects(guestRead(href, { chromium: failing.chromium, version: playwrightVersion, expected: playwrightVersion }));
    assert.equal(failing.state.closed, 1);
  }
  const unpinned = fakeChromium();
  await assert.rejects(guestRead(href, { chromium: unpinned.chromium, version: "1.66.0", expected: playwrightVersion }), /version/);
  assert.equal(unpinned.state.launched.length, 0);
});

test("the exact guest source runs as a standalone program with an empty environment", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "oron-guest-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const fake = join(directory, "node_modules", "playwright-core");
  mkdirSync(fake, { recursive: true });
  const write = (version) => {
    writeFileSync(join(fake, "package.json"), JSON.stringify({ name: "playwright-core", version, main: "index.js" }));
    writeFileSync(join(fake, "index.js"), `exports.chromium = { launch: async () => ({
      newContext: async () => ({ route: async () => {}, routeWebSocket: async () => {}, newPage: async () => ({
        goto: async () => ({ ok: () => true }), url: () => process.argv[2], evaluate: async () => ({ title: "Guest", text: Object.keys(process.env).join(",") }) }) }),
      close: async () => {} }) };`);
  };
  writeFileSync(join(directory, "reader.mjs"), guestSource);
  const run = (version) => { write(version); return promisify(execFile)(process.execPath, [join(directory, "reader.mjs"), "https://shop.example.com/menu"], { env: {}, cwd: directory }); };
  const { stdout } = await run(playwrightVersion);
  const printed = JSON.parse(stdout);
  assert.deepEqual([printed.ok, printed.playwright, printed.evidence.url, printed.evidence.title], [true, playwrightVersion, "https://shop.example.com/menu", "Guest"]);
  assert.ok(!/OPENAI|ORON|SECRET|TOKEN/.test(printed.evidence.text));
  const failed = await run("1.64.0").catch((error) => error);
  assert.equal(failed.code, 1);
  assert.deepEqual(JSON.parse(failed.stdout), { ok: false });
});

test("the composed website route: API reader first, registered origins only, browser closed unless explicitly gated", async (t) => {
  const path = tempStore(t);
  const request = async (url) => {
    assert.equal(String(url), "https://api.github.com/repos/oron/fixture");
    return Response.json({ private: false, full_name: "oron/fixture", description: "Synthetic repository" });
  };
  const send = (runtime, url) => runtime.handle(signed("/v1/website", { url }));
  const closedBrowser = composeVercelRuntime(settings(path, { ORON_PLAYWRIGHT_ORIGINS: "https://shop.example.com" }), adapters({ request }));
  const api = await send(closedBrowser, "https://github.com/oron/fixture");
  assert.deepEqual([api.status, await api.json()], [200, { transport: "api", evidence: { url: "https://github.com/oron/fixture", title: "oron/fixture", text: "Synthetic repository" } }]);
  for (const url of ["https://shop.example.com/menu", "https://other.example.com/", "http://shop.example.com/", "https://shop.example.com/?q=1",
    "https://127.0.0.1/", "https://shop.example.com:8443/", "https://user:pw@shop.example.com/", "https://localhost/", 7]) {
    const refused = await send(closedBrowser, url);
    assert.deepEqual([refused.status, await code(refused)], [422, "website_unavailable"], String(url));
  }
  // Only the snapshot or only the switch leaves the browser closed and never loads the provider.
  for (const partial of [{ ORON_AGENT_RUNTIME_BROWSER: "vercel-sandbox" }, { ORON_AGENT_RUNTIME_SANDBOX_SNAPSHOT: "snap_fixture_0001" }]) {
    const runtime = composeVercelRuntime(settings(path, { ORON_PLAYWRIGHT_ORIGINS: "https://shop.example.com", ...partial }), adapters({ request }));
    assert.equal(runtime.config.browser, null);
    assert.equal((await send(runtime, "https://shop.example.com/menu")).status, 422);
  }
});

test("the Vercel composition is closed by default and refuses unsafe settings", async (t) => {
  const path = tempStore(t);
  const probe = async (env, extra) => {
    const runtime = composeVercelRuntime(env, adapters(extra));
    const statuses = [];
    for (const req of [new Request(origin + "/healthz"), signed("/v1/interpretation", terra), signed("/v1/openai", {}), signed("/v1/website", {}), new Request(origin + "/")]) statuses.push((await runtime.handle(req)).status);
    return { statuses, config: runtime.config };
  };
  const all404 = [404, 404, 404, 404, 404];
  const warn = console.warn, warnings = [];
  console.warn = (line) => warnings.push(line);
  t.after(() => { console.warn = warn; });
  assert.deepEqual((await probe({})).statuses, all404);
  const { ORON_AGENT_RUNTIME_HOST: _off, ...withoutSwitch } = settings(path);
  assert.deepEqual((await probe(withoutSwitch)).statuses, all404);
  assert.deepEqual((await probe(settings(path, { ORON_AGENT_RUNTIME_HOST: "railway" }))).statuses, all404);
  for (const [bad, problem] of [
    [{ ORON_AGENT_RUNTIME_SECRET: "short" }, "secret"],
    [{ OPENAI_API_KEY: "" }, "openai_key"],
    [{ ORON_AGENT_RUNTIME_FIXTURE: "" }, "database"],
    [{ VERCEL: "1", VERCEL_ENV: "production" }, "database"],                       // the fixture store is refused on the platform
    [{ ORON_AGENT_RUNTIME_DATABASE_URL: "libsql://db.invalid" }, "database"],      // no token
    [{ ORON_AGENT_RUNTIME_DATABASE_URL: "http://db.invalid", ORON_AGENT_RUNTIME_DATABASE_TOKEN: "t" }, "database"],
    [{ ORON_AGENT_RUNTIME_DATABASE_URL: "https://u:p@db.invalid", ORON_AGENT_RUNTIME_DATABASE_TOKEN: "t" }, "database"],
    [{ VERCEL: "1", VERCEL_ENV: "preview", ORON_AGENT_RUNTIME_DATABASE_URL: "libsql://db.invalid", ORON_AGENT_RUNTIME_DATABASE_TOKEN: "t" }, "environment"],
    [{ ORON_PLAYWRIGHT_ORIGINS: "https://shop.example.com/path" }, "browser_origins"],
    [{ ORON_PLAYWRIGHT_ORIGINS: "http://shop.example.com" }, "browser_origins"],
  ]) {
    const result = await probe(settings(path, bad));
    assert.deepEqual(result.statuses, all404, problem);
    assert.ok(result.config.problems.includes(problem), problem);
  }
  assert.ok(warnings.every((line) => !line.includes(secret) && !line.includes("fixture-key")));
  assert.deepEqual(readRuntimeConfig(settings(path)).problems, []);
  assert.deepEqual(readRuntimeConfig({ ...settings(path), VERCEL: "1", VERCEL_ENV: "preview", ORON_AGENT_RUNTIME_ENV: "preview",
    ORON_AGENT_RUNTIME_DATABASE_URL: "libsql://db.invalid", ORON_AGENT_RUNTIME_DATABASE_TOKEN: "t" }).problems, []);

  // Open: health answers, and a store that cannot be opened fails closed and is retried.
  const open = await probe(settings(path));
  assert.deepEqual(open.statuses.slice(0, 1), [200]);
  let attempts = 0;
  const hosted = { ...settings(path), ORON_AGENT_RUNTIME_DATABASE_URL: "libsql://db.invalid", ORON_AGENT_RUNTIME_DATABASE_TOKEN: "t" };
  const runtime = composeVercelRuntime(hosted, adapters({ openHostedSql: async (store) => {
    attempts += 1;
    assert.deepEqual(store, { kind: "hosted", url: "libsql://db.invalid", token: "t" });
    if (attempts === 1) throw new Error("unreachable");
    return openFixtureSql({ path });
  } }));
  assert.equal((await runtime.handle(signed("/v1/website", { url: "https://x.invalid/" }))).status, 503);
  assert.equal((await runtime.handle(signed("/v1/website", { url: "https://x.invalid/" }))).status, 422);
  assert.equal(attempts, 2);
});

test("with the gate set, the composed route reads through the sandbox provider and reconciles first", async (t) => {
  const path = tempStore(t);
  const provider = fakeProvider({ run: ({ args }) => evidence(args[1]) });
  provider.live.set("sbx_stale", { createdAt: Date.now() - sandboxLimits.ttlMs - 5_000 });
  let opened = 0;
  const runtime = composeVercelRuntime(settings(path, { ORON_PLAYWRIGHT_ORIGINS: "https://example.com",
    ORON_AGENT_RUNTIME_BROWSER: "vercel-sandbox", ORON_AGENT_RUNTIME_SANDBOX_SNAPSHOT: "snap_fixture_0001" }),
  adapters({ openSandboxProvider: async () => { opened += 1; return provider; } }));
  // example.com resolves publicly on most machines; skip rather than depend on live DNS.
  const response = await runtime.handle(signed("/v1/website", { url: "https://example.com/" }));
  if (response.status === 422 && !provider.events.some((event) => event.type === "create")) return t.skip("no public DNS in this environment");
  assert.deepEqual([response.status, await response.json()], [200, { transport: "playwright", evidence: { url: "https://example.com/", title: "Fixture", text: "Public text" } }]);
  assert.equal(opened, 1);
  assert.deepEqual(provider.events.map((event) => event.type), ["list", "stop", "create", "write", "run", "stop"]);
  assert.equal(provider.live.size, 0);
});
