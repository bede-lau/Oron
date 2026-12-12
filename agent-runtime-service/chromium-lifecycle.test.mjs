import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { registerHooks } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";

const realChromium = process.env.ORON_TEST_REAL_CHROMIUM === "1"
  ? (await import("playwright")).chromium : null;

test("the default website reader terminates its process even when the Playwright close stalls", { timeout: 30_000 }, async () => {
  const address = new URL("https://teardown.example/");
  const body = "<!doctype html><title>Owned browser fixture</title><body>Offline fixture</body>";
  const result = { url: address.href, title: "Owned browser fixture", text: "Offline fixture" };
  let owned, realServer, kills = 0, closeAttempts = 0;
  let allowClose;
  const stalled = new Promise(resolve => { allowClose = resolve; });
  const close = () => { closeAttempts++; return stalled; };
  const fakeBrowser = {
    newContext: async () => ({
      route: async () => {},
      routeWebSocket: async () => {},
      newPage: async () => ({
        goto: async () => ({ ok: () => true }),
        url: () => address.href,
        evaluate: async () => ({ title: result.title, text: result.text }),
      }),
    }),
    close,
  };
  async function start(options) {
    assert.equal(options.headless, true);
    assert.equal(options.chromiumSandbox, true);
    if (realChromium) {
      realServer = await realChromium.launchServer(options);
      owned = realServer.process();
    } else {
      owned = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore", env: {} });
      await once(owned, "spawn");
    }
  }
  const alive = () => owned && owned.exitCode === null && owned.signalCode === null;
  async function stop() {
    if (!alive()) return;
    if (realServer) await realServer.kill();
    else {
      const exited = once(owned, "exit");
      owned.kill("SIGKILL");
      await exited;
    }
  }
  const playwright = {
    launch: async (options) => {
      await start(options);
      const browser = realServer ? await realChromium.connect(realServer.wsEndpoint()) : fakeBrowser;
      return { newContext: options => browser.newContext(options), close };
    },
    launchServer: async (options) => {
      await start(options);
      return {
        process: () => owned,
        wsEndpoint: () => realServer?.wsEndpoint() ?? "fixture-owned-child",
        close,
        kill: async () => { kills++; await stop(); },
      };
    },
    connect: async (endpoint, options) => realChromium ? realChromium.connect(endpoint, options) : fakeBrowser,
  };
  globalThis.__oronTestChromium = playwright;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "playwright" && /(?:\/website|\/chromium-lease)\.mjs$/.test(context.parentURL ?? "")) {
        return { url: "data:text/javascript,export const chromium=globalThis.__oronTestChromium", shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  const deadline = new AbortController();
  let read;
  try {
    const { readWithPlaywright } = await import("./website.mjs");
    read = readWithPlaywright(address, new AbortController().signal, {
      resolve: async () => [{ address: "93.184.215.14" }],
      fetchResource: async (url, _ip, method) => {
        assert.equal(url.href, address.href);
        assert.equal(method, "GET");
        return { status: 200, headers: { "content-type": "text/html" }, body: Buffer.from(body) };
      },
    });
    const delivered = await Promise.race([
      read,
      sleep(realChromium ? 12_000 : 3_000, null, { signal: deadline.signal }),
    ]);
    assert.ok(owned?.pid, "the default launcher must own an actual OS child");
    assert.equal(alive(), false, "verified cleanup requires observing the child exit");
    assert.deepEqual(delivered, result, "the stalled close must not prevent the verified result");
    assert.equal(closeAttempts, 1);
    assert.equal(kills, 1);
  } finally {
    deadline.abort();
    try { await stop(); }
    finally {
      allowClose();
      await read?.catch(() => undefined);
      hooks.deregister();
      delete globalThis.__oronTestChromium;
    }
  }
});
