import assert from "node:assert/strict";
import test from "node:test";
import { openSandboxProvider } from "../lib/sandbox.mjs";
import { egressPolicy, sandboxTags } from "../../sandbox-browser.mjs";

/**
 * The real installed SDK driven through the adapter, with every HTTP request intercepted. No sandbox is
 * created and nothing leaves the process. The answers are synthetic but must pass the SDK's own response
 * validators, so this pins the request shapes the installed version sends; it says nothing about what the
 * hosted service enforces.
 */
function fakeApi() {
  const calls = [], state = { status: "running", stopPolls: 0, list: [] };
  const session = () => ({ id: "sess_1", memory: 4096, vcpus: 2, region: "iad1", timeout: 60_000, status: state.status,
    requestedAt: 1, createdAt: 1, updatedAt: 1, cwd: "/vercel/sandbox" });
  const sandbox = (name = "sbx_1", status = state.status, createdAt = 1) => ({ name, persistent: false, createdAt, updatedAt: 1,
    currentSessionId: "sess_1", status, tags: { ...sandboxTags } });
  const command = (exitCode) => ({ id: "cmd_1", name: "node", args: [], cwd: "/", sessionId: "sess_1", exitCode, startedAt: 1 });
  const lines = (...items) => new Response(items.map((item) => JSON.stringify(item) + "\n").join(""), { headers: { "content-type": "application/x-ndjson" } });
  const fetch = async (input, init = {}) => {
    const request = new Request(input, { ...init, duplex: "half" }), url = new URL(request.url);
    const raw = request.body ? Buffer.from(await request.arrayBuffer()) : Buffer.alloc(0);
    const type = request.headers.get("content-type") ?? "";
    const call = { method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams),
      authorization: request.headers.get("authorization"), json: type.includes("json") && raw.length ? JSON.parse(raw.toString()) : null, bytes: raw.length };
    calls.push(call);
    assert.equal(url.origin, "https://api.vercel.com");
    const route = `${call.method} ${call.path}`;
    if (route === "POST /v3/sandboxes") return Response.json({ sandbox: sandbox(), session: session(), routes: [] });
    if (route === "POST /v2/sandboxes/sessions/sess_1/fs/write") return Response.json({});
    if (route === "POST /v2/sandboxes/sessions/sess_1/cmd") return lines({ command: command(null) }, { stream: "stdout", data: "{\"ok\":true}\n" }, { command: command(0) });
    if (route === "GET /v2/sandboxes/sessions/sess_1/cmd/cmd_1/logs") return lines({ stream: "stdout", data: "{\"ok\":true}\n" });
    if (route === "POST /v2/sandboxes/sessions/sess_1/stop") { state.status = "stopping"; return Response.json({ session: session() }); }
    if (route === "GET /v2/sandboxes") return Response.json({ sandboxes: state.list, pagination: { count: state.list.length, next: null } });
    if (call.method === "GET" && call.path.startsWith("/v2/sandboxes/sbx_")) {
      if (state.status === "stopping" && (state.stopPolls += 1) >= 2) state.status = "stopped";
      return Response.json({ sandbox: sandbox(call.path.split("/").pop()), session: session(), routes: [] });
    }
    return Response.json({ error: { code: "not_found", message: route } }, { status: 404 });
  };
  return { calls, state, sandbox, client: { fetch, token: "synthetic-token", teamId: "team_fixture", projectId: "prj_fixture" } };
}

test("installed @vercel/sandbox sends the adapter's create, write, run and stop as drafted", async () => {
  const api = fakeApi(), provider = await openSandboxProvider(api.client), signal = AbortSignal.timeout(20_000);
  const lease = await provider.create({ snapshotId: "snap_fixture", timeoutMs: 60_000, networkPolicy: egressPolicy("shop.example.com"), tags: sandboxTags, signal });
  assert.equal(lease.id, "sbx_1");
  await lease.write([{ path: "/tmp/oron-reader.mjs", content: "export {};" }], signal);
  const run = await lease.run({ cmd: "node", args: ["/tmp/oron-reader.mjs", "https://shop.example.com/a"], timeoutMs: 18_000, signal });
  assert.deepEqual(run, { exitCode: 0, stdout: "{\"ok\":true}\n" });
  // One stop request answers "stopping"; the adapter waits for the provider to report "stopped".
  assert.equal(await lease.stop(signal), "stopped");

  const [create] = api.calls.filter((call) => call.path === "/v3/sandboxes");
  assert.deepEqual(create.query, { teamId: "team_fixture" });
  assert.equal(create.authorization, "Bearer synthetic-token");
  const policy = egressPolicy("shop.example.com");
  assert.deepEqual(create.json, { projectId: "prj_fixture", ports: [], source: { type: "snapshot", snapshotId: "snap_fixture" }, timeout: 60_000,
    resources: { vcpus: 2 }, persistent: false, networkPolicy: policy, tags: { oron: "agent-runtime-browser" } });
  // Nothing but the exact host with GET/HEAD, a catch-all 403, and the denied ranges; no environment for the guest.
  assert.deepEqual(Object.keys(create.json.networkPolicy.allow), ["shop.example.com"]);
  assert.ok(!("env" in create.json));
  const [exec] = api.calls.filter((call) => call.path.endsWith("/cmd"));
  assert.deepEqual(exec.json, { command: "node", args: ["/tmp/oron-reader.mjs", "https://shop.example.com/a"], env: {}, sudo: false, wait: true, logs: true, timeout: 18_000 });
  const [write] = api.calls.filter((call) => call.path.endsWith("/fs/write"));
  assert.ok(write.bytes > 0);
  assert.equal(api.calls.filter((call) => call.path.endsWith("/stop")).length, 1);
  const polls = api.calls.filter((call) => call.method === "GET" && call.path === "/v2/sandboxes/sbx_1");
  assert.equal(polls.length, 2);
  assert.ok(polls.every((call) => call.query.resume === "false" && call.query.projectId === "prj_fixture"));
  assert.ok(!JSON.stringify(api.calls.map((call) => call.json)).includes("synthetic-token"));
});

test("installed @vercel/sandbox lists by the one scoped tag and stops a listed sandbox without resuming it", async () => {
  const api = fakeApi(), provider = await openSandboxProvider(api.client), signal = AbortSignal.timeout(20_000);
  api.state.list = [api.sandbox("sbx_old", "running", 5), api.sandbox("sbx_done", "stopped", 6), api.sandbox("sbx_stopping", "stopping", 7)];
  const found = await provider.list(sandboxTags, signal);
  assert.deepEqual(found.map(({ id, createdAt }) => [id, createdAt]), [["sbx_old", 5], ["sbx_stopping", 7]]);
  const [list] = api.calls;
  assert.deepEqual([list.method, list.path, list.query], ["GET", "/v2/sandboxes", { teamId: "team_fixture", project: "prj_fixture", tags: "oron:agent-runtime-browser" }]);
  assert.equal(await found[0].stop(signal), "stopped");
  assert.deepEqual(api.calls.slice(1).map((call) => `${call.method} ${call.path}`), ["GET /v2/sandboxes/sbx_old", "POST /v2/sandboxes/sessions/sess_1/stop",
    "GET /v2/sandboxes/sbx_old", "GET /v2/sandboxes/sbx_old"]);
  assert.ok(api.calls.slice(1).filter((call) => call.method === "GET").every((call) => call.query.resume === "false"));
});

test("installed @vercel/sandbox refuses a malformed egress rule before any request, and never reports a stop it did not see", async () => {
  const api = fakeApi(), provider = await openSandboxProvider(api.client), signal = AbortSignal.timeout(20_000);
  await assert.rejects(provider.create({ snapshotId: "snap_fixture", timeoutMs: 60_000, tags: sandboxTags, signal,
    networkPolicy: { allow: { "shop.example.com": [{ response: { statusCode: 403 }, transform: [{}] }] } } }));
  assert.equal(api.calls.length, 0);
  // A stop that never leaves "stopping" ends with the cleanup signal, not a false "stopped".
  api.state.stopPolls = -1e9;
  const lease = await provider.create({ snapshotId: "snap_fixture", timeoutMs: 60_000, networkPolicy: egressPolicy("shop.example.com"), tags: sandboxTags, signal });
  await assert.rejects(lease.stop(AbortSignal.timeout(1_200)));
});
