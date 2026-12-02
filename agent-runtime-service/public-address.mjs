import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";

/** Public-only website policy shared by every host and browser adapter. No browser dependency. */
const denied = new BlockList();
export const deniedSubnets = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
];
for (const [address, mask] of deniedSubnets) denied.addSubnet(address, mask);

export function publicAddress(url) {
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

export function fetchPinnedResource(url, ip, method, signal) {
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


/** Every resolved address must be public IPv4, otherwise the read is refused. */
export async function publicIPv4(hostname, resolve = lookup) {
  const addresses = await resolve(hostname, { all: true, family: 4 });
  if (!addresses.length || addresses.some(({ address: ip }) => isIP(ip) !== 4 || denied.check(ip))) {
    throw new Error("Browser target did not resolve to public IPv4 addresses");
  }
  return addresses;
}
