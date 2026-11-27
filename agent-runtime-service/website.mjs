import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { launchChromiumLease } from "./chromium-lease.mjs";

const denied = new BlockList();
for (const [address, mask] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
]) denied.addSubnet(address, mask);

function publicAddress(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password ||
      parsed.search || parsed.hash || isIP(parsed.hostname) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(parsed.hostname)) {
    throw new Error("Only a registered public HTTPS address is supported");
  }
  return parsed;
}

export function approvedBrowserOrigins(value = "") {
  return new Set(value.split(",").map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const address = publicAddress(entry);
    if (address.pathname !== "/") throw new Error("Browser registration requires an exact origin");
    return address.origin;
  }));
}

export function websiteReader({ apiReaders, browserOrigins, browserRead }) {
  return async (url, signal) => {
    if (typeof url !== "string" || url.length > 2048) throw new Error("Invalid website address");
    const address = publicAddress(url);
    signal.throwIfAborted();
    const api = apiReaders.get(address.origin);
    if (api) return { transport: "api", evidence: await api(address, signal) };
    if (!browserOrigins.has(address.origin)) throw new Error("Website is not registered");
    return { transport: "playwright", evidence: await browserRead(address, signal) };
  };
}

function fetchPinnedResource(url, ip, method, signal) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, {
      method, signal, family: 4, agent: false,
      lookup: (_host, _options, callback) => callback(null, ip, 4),
    }, async (response) => {
      try {
        if (response.statusCode >= 300 && response.statusCode < 400) throw new Error("Browser redirects require a new reviewed address");
        const chunks = [];
        let bytes = 0;
        for await (const chunk of response) {
          bytes += chunk.length;
          if (bytes > 1024 * 1024) throw new Error("Website resource exceeds byte limit");
          chunks.push(chunk);
        }
        const headers = Object.fromEntries(["content-type", "content-encoding", "content-security-policy"]
          .filter((name) => typeof response.headers[name] === "string").map((name) => [name, response.headers[name]]));
        resolve({ status: response.statusCode, headers, body: Buffer.concat(chunks) });
      } catch (error) {
        response.destroy();
        reject(error);
      }
    });
    request.once("error", reject);
    request.end();
  });
}

export async function readWithPlaywright(address, signal, {
  resolve = lookup,
  launch = launchChromiumLease,
  fetchResource = fetchPinnedResource,
} = {}) {
  const addresses = await resolve(address.hostname, { all: true, family: 4 });
  if (!addresses.length || addresses.some(({ address: ip }) => isIP(ip) !== 4 || denied.check(ip))) {
    throw new Error("Browser target did not resolve to public IPv4 addresses");
  }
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
