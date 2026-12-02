/**
 * The only program run inside the browser sandbox. It receives one public URL as its argument and no
 * environment, credentials or files beyond this script. It prints one JSON line and exits.
 * `guestSource` is the exact text written into the guest; `guestRead` is the same code, importable for tests.
 */
export const playwrightVersion = "1.65.1";

export async function guestRead(href, { chromium, version, expected }) {
  if (version !== expected) throw new Error("Unexpected Playwright version");
  const address = new URL(href);
  const browser = await chromium.launch({
    headless: true, chromiumSandbox: true, timeout: 10_000,
    args: ["--no-proxy-server", "--disable-background-networking", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
  });
  try {
    const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: "block" });
    let requestCount = 0;
    await context.route("**/*", async (route) => {
      const request = route.request();
      const target = new URL(request.url());
      if (target.origin !== address.origin || target.username || target.password ||
          target.search || !["GET", "HEAD"].includes(request.method()) || ++requestCount > 24) return route.abort();
      try {
        const response = await route.fetch({ maxRedirects: 0, timeout: 10_000 });
        if (response.status() >= 300 && response.status() < 400) return await route.abort();
        const body = await response.body();
        if (body.byteLength > 1024 * 1024) return await route.abort();
        return await route.fulfill({ response, body });
      } catch {
        return route.abort().catch(() => {});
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
    await browser.close();
  }
}

export const guestSource = `import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
${guestRead.toString()}
try {
  const { chromium } = require("playwright-core");
  const { version } = require("playwright-core/package.json");
  const evidence = await guestRead(process.argv[2], { chromium, version, expected: ${JSON.stringify(playwrightVersion)} });
  process.stdout.write(JSON.stringify({ ok: true, playwright: version, evidence }) + "\\n");
} catch {
  process.stdout.write(JSON.stringify({ ok: false }) + "\\n");
  process.exitCode = 1;
}
`;
