import { lookup } from "node:dns/promises";
import { launchChromiumLease } from "./chromium-lease.mjs";
import { fetchPinnedResource, publicIPv4 } from "./public-address.mjs";

export { approvedBrowserOrigins, websiteReader } from "./public-address.mjs";

export async function readWithPlaywright(address, signal, {
  resolve = lookup,
  launch = launchChromiumLease,
  fetchResource = fetchPinnedResource,
} = {}) {
  const addresses = await publicIPv4(address.hostname, resolve);
  signal.throwIfAborted();
  const browser = await launch({
    headless: true,
    chromiumSandbox: true,
    timeout: 10_000,
    args: ["--host-resolver-rules=MAP * ~NOTFOUND", "--no-proxy-server",
      "--disable-background-networking", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
  }, signal);
  let closePromise;
  const close = () => {
    if (!closePromise) {
      closePromise = browser.close();
      closePromise.catch(() => {});
    }
    return closePromise;
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: "block" });
    let requestCount = 0;
    await context.route("**/*", async (route) => {
      const request = route.request();
      const target = new URL(request.url());
      if (target.origin !== address.origin || target.username || target.password ||
          target.search || !["GET", "HEAD"].includes(request.method()) || ++requestCount > 24) return route.abort();
      try {
        const resource = await fetchResource(target, addresses[0].address, request.method(), signal);
        return await route.fulfill(resource);
      } catch {
        return route.abort();
      }
    });
    await context.routeWebSocket("**/*", (socket) => socket.close());
    const page = await context.newPage();
    const response = await page.goto(address.href, { waitUntil: "domcontentloaded", timeout: 10_000 });
    if (!response?.ok() || new URL(page.url()).origin !== address.origin) throw new Error("Website navigation could not be verified");
    const evidence = await page.evaluate(() => ({
      title: document.title.slice(0, 512),
      text: (document.body?.innerText ?? "").slice(0, 16_000),
    }));
    return { url: page.url(), ...evidence };
  } finally {
    signal.removeEventListener("abort", close);
    await close();
  }
}
