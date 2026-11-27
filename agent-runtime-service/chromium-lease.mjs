import { setTimeout as sleep } from "node:timers/promises";

const gracefulCloseMs = 1_000;

/** Own the Chromium process separately from the Playwright connection. */
export async function launchChromiumLease(options, signal) {
  const { chromium } = await import("playwright");
  const env = Object.fromEntries(["PATH", "HOME", "LANG", "TMPDIR"].flatMap((key) =>
    process.env[key] ? [[key, process.env[key]]] : []));
  const server = await chromium.launchServer({ ...options, env, host: "127.0.0.1" });
  const child = server.process();
  let cleanup;
  const close = () => cleanup ??= (async () => {
    const started = performance.now();
    const grace = new AbortController();
    try {
      const stopped = await Promise.race([
        server.close().then(() => true, () => false),
        sleep(gracefulCloseMs, false, { signal: grace.signal, ref: false }),
      ]);
      if (!stopped) await server.kill();
      if (child.exitCode === null && child.signalCode === null) throw new Error("Chromium is still running");
      console.info(JSON.stringify({ event: "chromium_terminated", elapsedMs: Math.ceil(performance.now() - started) }));
    } finally {
      grace.abort();
      signal.removeEventListener("abort", onAbort);
    }
  })();
  const onAbort = () => void close().catch(() => {});
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    signal.throwIfAborted();
    const browser = await chromium.connect(server.wsEndpoint(), { timeout: options.timeout });
    signal.throwIfAborted();
    return { newContext: (params) => browser.newContext(params), close };
  } catch (error) {
    await close();
    throw error;
  }
}
