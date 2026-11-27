// Read-only LIVE smoke of the implemented flow against real stores. It searches and reads public pages through the
// running app and the real companion in Chromium. It never chooses an offer, never adds to a basket, never signs in
// and never answers a verification page. Outcomes are recorded as they are, including blocked stores.
// Run: npm run dev, then
//   ORON_E2E_ORIGIN=http://127.0.0.1:5173 ORON_LIVE_SHOPPING=1 node --test tests/shopping-live.e2e.mjs
import assert from "node:assert/strict";
import { mkdtemp, cp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);
const origin = process.env.ORON_E2E_ORIGIN || "http://127.0.0.1:5173";
const out = process.env.ORON_E2E_SHOTS || "";
const requestText = process.env.ORON_LIVE_REQUEST || "cheap cotton bath towels on Amazon, Temu and Dunelm";
const links = (process.env.ORON_LIVE_LINKS || "https://www.temu.com/uk/2x-bath-towel-set-pack-of-2-100-cotton-towels-for-bathroom--absorbent-quick-drying-premium-towels-for--and-bathroom-towels-set-quick-dry-soft-high-absorbent-500-gsm-bath-towels-70x140-cm-g-603763599330734.html").split(/\s+/).filter(Boolean);

test("live read-only shopping smoke", { skip: process.env.ORON_LIVE_SHOPPING !== "1" && "set ORON_LIVE_SHOPPING=1 to read real stores", timeout: 600_000 }, async () => {
  let playwright;
  try { playwright = require("playwright"); } catch { playwright = require(process.env.ORON_PLAYWRIGHT_MODULE || join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright")); }
  const extensionDir = await mkdtemp(join(tmpdir(), "oron-live-extension-")), profileDir = await mkdtemp(join(tmpdir(), "oron-live-profile-"));
  if (out) await mkdir(out, { recursive: true });
  let context;
  try {
    // ORON_E2E_PACKAGED=1 loads the exact bytes Oron serves for download instead of the source folder.
    const packaged = process.env.ORON_E2E_PACKAGED === "1", extensionRoot = packaged ? join(extensionDir, "oron-browser-companion") : extensionDir;
    if (packaged) execFileSync("unzip", ["-q", join(process.cwd(), "public/downloads/oron-browser-companion.zip"), "-d", extensionDir]);
    else await cp(join(process.cwd(), "browser-companion"), extensionDir, { recursive: true });
    const manifestPath = join(extensionRoot, "manifest.json"), manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    // The store access a person would grant from the popup is granted up front in this disposable copy.
    manifest.host_permissions = [`${origin}/*`, ...(manifest.optional_host_permissions || [])]; manifest.optional_host_permissions = [];
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    context = await playwright.chromium.launchPersistentContext(profileDir, { headless: false, viewport: { width: 1280, height: 900 }, args: [`--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`] });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const extensionId = new URL(worker.url()).host;
    const mutations = [];
    context.on("request", request => { const url = new URL(request.url()); if (url.origin !== origin && !url.protocol.startsWith("chrome") && /cart|basket|checkout|order|buy/i.test(url.pathname) && request.method() !== "GET" && request.isNavigationRequest()) mutations.push(`${request.method()} ${url.origin}${url.pathname}`); });
    const app = await context.newPage();
    await app.goto(origin, { waitUntil: "domcontentloaded" });
    const api = (path, body) => app.evaluate(async ({ path, body }) => { const response = await fetch(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, json: await response.json() }; }, { path, body });
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    const deviceId = (await popup.locator("#device").textContent()).replace("Device: ", "");
    const pairing = await api("/api/browser/pairing", { deviceId, extensionId, label: "Live smoke Chromium" });
    assert.equal(pairing.status, 200, JSON.stringify(pairing.json));
    const press = async selector => {
      const before = await popup.locator("#status").textContent();
      await popup.locator(selector).click();
      for (let attempt = 0; attempt < 1500; attempt++) { const text = await popup.locator("#status").textContent(); if (text !== before && text !== "Working…") return text; await new Promise(resolve => setTimeout(resolve, 100)); }
      return "The companion did not finish in time.";
    };
    await popup.locator("#code").fill(pairing.json.code);
    assert.match(await press("#pair"), /paired/i);

    const companion = [];
    const drain = async id => { for (let round = 0; round < 6; round++) { const view = (await api(`/api/shopping/session?id=${id}`)).json; if (!view.pendingBrowser?.length) return view; companion.push(await press("#shop-run")); } return (await api(`/api/shopping/session?id=${id}`)).json; };
    const started = await api("/api/shopping/start", { message: requestText, assume: true });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    const id = started.json.id;
    const afterServer = started.json.merchants.map(merchant => ({ store: merchant.name, state: merchant.state, discovery: merchant.discovery }));
    let view = await drain(id);
    const linkResults = [];
    for (const url of links) { const linked = await api("/api/shopping/link", { id, revision: view.revision, url }); linkResults.push({ url, status: linked.status, error: linked.json.error || "" }); view = await drain(id); }
    await app.bringToFront();
    await app.getByRole("button", { name: /^Shop(ping)?$/ }).first().click();
    await app.getByRole("heading", { name: "Shopping", level: 1 }).waitFor();
    await app.locator(".shopping-recent__item").first().click();
    await app.getByTestId("shopping-summary").waitFor();
    await app.waitForTimeout(1500);
    const page = { summary: await app.getByTestId("shopping-summary").innerText(), labels: await app.getByTestId("shopping-offer").evaluateAll(nodes => nodes.map(node => ({ item: node.getAttribute("data-item"), tags: [...node.querySelectorAll(".shopping-offer__tags > *")].map(tag => tag.innerText.trim()) }))) };
    // A catalogue card is a lead on the page too: never the "Matches" badge.
    for (const card of page.labels) if (card.tags.some(tag => /item page not read/.test(tag))) assert.ok(!card.tags.includes("Matches") && card.tags.some(tag => /Catalogue lead, suitability not confirmed/.test(tag)), JSON.stringify(card));
    if (out) await app.screenshot({ path: join(out, "live-shopping.png"), fullPage: true });
    const report = {
      at: new Date().toISOString(), request: requestText, page, query: view.query, status: view.status,
      afterServerRead: afterServer,
      merchants: view.merchants.map(merchant => ({ store: merchant.name, state: merchant.state, discovery: merchant.discovery })),
      companion, linkResults, blockedBrowser: view.blockedBrowser, summary: view.ranking?.summary ?? "", cheapestVerified: view.ranking?.cheapestId ?? "",
      offers: view.offers.map(item => ({ store: item.merchantName, via: item.via, title: item.title.slice(0, 90), url: item.url, price: item.price, priceSource: item.priceSource, listPrice: item.listPrice, instalment: item.instalment, delivery: item.delivery.state, deliveryAmount: item.delivery.amount, deliveryEvidence: item.delivery.evidence.slice(0, 120), availability: item.availability, material: item.material, pack: item.pack, options: item.options.map(option => option.name.slice(0, 40)), verdict: item.verdict.status, reasons: item.verdict.reasons.slice(0, 3) })),
      unread: (view.unread || []).slice(0, 12), notInspected: view.notInspected, checkout: view.checkout, externalMutations: mutations, steps: view.steps.map(step => step.text),
    };
    if (out) await writeFile(join(out, "live-shopping.json"), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 1));
    assert.equal(view.checkout, null, "the smoke never chooses or buys");
    assert.deepEqual(mutations, [], "no basket or checkout request was sent to a real store");
  } finally {
    await context?.close();
    await Promise.all([rm(extensionDir, { recursive: true, force: true }), rm(profileDir, { recursive: true, force: true })]);
  }
});
