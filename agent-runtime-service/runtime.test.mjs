import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { createAgentRuntime } from "./index.mjs";
import { publicApiReaders } from "./public-apis.mjs";
import { approvedBrowserOrigins, readWithPlaywright, websiteReader } from "./website.mjs";

const secret = "x".repeat(40);
const terra = { role: "action_preparation", response: {
  model: "gpt-6.1-terra", store: true, input: "fixture",
  tools: [{ name: "get_action_capabilities", type: "function", strict: true }],
} };
const ok = (data) => Response.json(data);

async function service(t, options) {
  const server = createAgentRuntime({ secret, openAIKey: "fixture-key", website: async () => ({}), ...options });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function signed(path, data, { timestamp = String(Date.now()), nonce = randomUUID() } = {}) {
  const body = JSON.stringify(data);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${nonce}.POST.${path}.${body}`).digest("hex");
  return { method: "POST", body, headers: {
    "content-type": "application/json", "x-oron-timestamp": timestamp, "x-oron-nonce": nonce, "x-oron-signature": signature,
  } };
}

test("signed Terra relay preserves OpenAI function calls and rejects replay", async (t) => {
  const output = [{ type: "function_call", name: "get_action_capabilities", call_id: "fixture_1", arguments: "{}" }];
  const base = await service(t, { request: async (url, init) => {
    assert.equal(String(url), "https://api.openai.com/v1/responses");
    assert.equal(init.headers.Authorization, "Bearer fixture-key");
    assert.equal(JSON.parse(init.body).store, false);
    assert.deepEqual(JSON.parse(init.body).tools, terra.response.tools);
    return ok({ output });
  } });
  const path = "/v1/interpretation";
  const params = signed(path, terra);
  const response = await fetch(base + path, params);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).output, output);
  assert.equal((await fetch(base + path, params)).status, 401);
});

test("the relay rejects unsigned, tampered, expired, alternate-model and built-in tool requests", async (t) => {
  const base = await service(t, { request: async () => assert.fail("unexpected model request") });
  const path = "/v1/interpretation";
  const stale = signed(path, terra, { timestamp: String(Date.now() - 70_000) });
  const tampered = signed(path, terra);
  tampered.body = "{}";
  for (const params of [{ method: "POST", body: "{}" }, stale, tampered]) {
    assert.equal((await fetch(base + path, params)).status, 401);
  }
  for (const response of [{ ...terra.response, model: "gpt-6.2-sol" }, { ...terra.response, tools: [{ type: "computer" }] }]) {
    assert.equal((await fetch(base + path, signed(path, { ...terra, response }))).status, 400);
  }
});

test("the signed website endpoint prefers a native API and never falls back after an API denial", async (t) => {
  let browserRuns = 0;
  let deny = false;
  const apiReaders = publicApiReaders(async (url) => {
    assert.equal(String(url), "https://api.github.com/repos/owner/repo");
    return deny ? new Response("", { status: 403 }) : ok({ full_name: "owner/repo", description: "Fixture repo", private: false });
  });
  const website = websiteReader({
    apiReaders, browserOrigins: approvedBrowserOrigins("https://github.com,https://example.com"),
    browserRead: async (address) => {
      browserRuns++;
      return { url: address.href, title: "Example", text: "Fixture" };
    },
  });
  const base = await service(t, { website });
  const path = "/v1/website";
  const read = (url) => fetch(base + path, signed(path, { url }));
  assert.equal((await (await read("https://github.com/owner/repo")).json()).transport, "api");
  deny = true;
  assert.equal((await read("https://github.com/owner/repo")).status, 422);
  assert.equal((await read("https://unregistered.example.com/")).status, 422);
  assert.equal((await (await read("https://example.com/")).json()).transport, "playwright");
  assert.equal(browserRuns, 1);
});

test("Playwright blocks unsafe requests and closes its browser before returning", async () => {
  const origin = new URL("https://example.com/");
  const trace = [];
  let handle;
  const makeRoute = (url, method) => ({
    request: () => ({ url: () => url, method: () => method }),
    abort: async () => trace.push("abort"),
    fulfill: async () => trace.push("fulfill"),
  });
  const result = await readWithPlaywright(origin, new AbortController().signal, {
    resolve: async () => [{ address: "93.184.215.14" }],
    fetchResource: async (url, ip, method) => {
      assert.equal(url.href, origin.href);
      assert.equal(ip, "93.184.215.14");
      assert.equal(method, "GET");
      return { status: 200 };
    },
    launch: async (options) => {
      assert.equal(options.headless, true);
      assert.equal(options.chromiumSandbox, true);
      return {
        close: async () => trace.push("close"),
        newContext: async (params) => {
          assert.equal(params.serviceWorkers, "block");
          return {
            route: async (_matcher, callback) => { handle = callback; },
            routeWebSocket: async () => {},
            newPage: async () => ({
              goto: async () => {
                await handle(makeRoute("https://example.com/", "GET"));
                await handle(makeRoute("https://example.com/submit", "POST"));
                await handle(makeRoute("https://example.com/?private=1", "GET"));
                await handle(makeRoute("http://127.0.0.1/metadata", "GET"));
                return { ok: () => true };
              },
              url: () => origin.href,
              evaluate: async () => ({ title: "Example", text: "Fixture" }),
            }),
          };
        },
      };
    },
  });
  assert.equal(result.title, "Example");
  assert.deepEqual(trace, ["fulfill", "abort", "abort", "abort", "close"]);
});

test("a registered DNS address that resolves privately cannot launch a browser", async () => {
  await assert.rejects(readWithPlaywright(new URL("https://example.com/"), new AbortController().signal, {
    resolve: async () => [{ address: "169.254.169.254" }],
    launch: async () => assert.fail("unexpected browser allocation"),
  }), /public IPv4/);
});
