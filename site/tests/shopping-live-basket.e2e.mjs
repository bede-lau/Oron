// LIVE Amazon UK buying-assistance smoke in a brand new, signed-out, disposable Chromium profile with the packaged
// companion. It searches, selects a cheap towel, lets Oron recheck it, approves "add one" in the Shopping page and
// reads the guest basket back. It never opens a checkout, never signs in, never answers a verification page and
// never places an order. The profile (and its guest basket) is deleted afterwards. Outcomes are recorded as they are.
// Run: npm run dev, then
//   ORON_LIVE_AMAZON_BASKET=1 ORON_E2E_SHOTS=<dir> node --test tests/shopping-live-basket.e2e.mjs
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);
const origin = process.env.ORON_E2E_ORIGIN || "http://127.0.0.1:5173";
const out = process.env.ORON_E2E_SHOTS || "";
const product = process.env.ORON_LIVE_PRODUCT || "cheap cotton bath towel";
const FORBIDDEN = /\/ap\/signin|\/gp\/buy|\/checkout|\/gp\/cart\/desktop\/go-to-checkout|\/errors\/validateCaptcha/i;

test("live Amazon UK guest basket smoke", { skip: process.env.ORON_LIVE_AMAZON_BASKET !== "1" && "set ORON_LIVE_AMAZON_BASKET=1 to add one item to a disposable guest basket", timeout: 900_000 }, async () => {
  let playwright;
  try { playwright = require("playwright"); } catch { playwright = require(process.env.ORON_PLAYWRIGHT_MODULE || join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright")); }
  const extensionDir = await mkdtemp(join(tmpdir(), "oron-basket-extension-")), profileDir = await mkdtemp(join(tmpdir(), "oron-basket-profile-"));
  if (out) await mkdir(out, { recursive: true });
  const report = { at: new Date().toISOString(), profile: "new disposable signed-out Chromium profile, deleted after the run", companion: [], boundary: "" };
  let context;
  const forbidden = [], basketWrites = [];
  try {
    // Always the exact bytes Oron serves for download.
    execFileSync("unzip", ["-q", join(process.cwd(), "public/downloads/oron-browser-companion.zip"), "-d", extensionDir]);
    const extensionRoot = join(extensionDir, "oron-browser-companion"), manifestPath = join(extensionRoot, "manifest.json"), manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    // Only Amazon UK access is granted in this disposable copy, as a person would from the popup.
    manifest.host_permissions = [`${origin}/*`, "https://www.amazon.co.uk/*"]; manifest.optional_host_permissions = [];
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    context = await playwright.chromium.launchPersistentContext(profileDir, { headless: false, viewport: { width: 1280, height: 900 }, args: [`--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`] });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const extensionId = new URL(worker.url()).host;
    context.on("request", request => {
      const url = new URL(request.url()); if (url.host !== "www.amazon.co.uk") return;
      if (request.isNavigationRequest() && FORBIDDEN.test(url.pathname)) forbidden.push(`${request.method()} ${url.pathname}`);
      if (request.method() !== "GET" && /cart|basket|add-to/i.test(url.pathname)) basketWrites.push(`${request.method()} ${url.pathname}`);
    });
    const app = await context.newPage();
    await app.goto(origin, { waitUntil: "domcontentloaded" });
    const api = (path, body) => app.evaluate(async ({ path, body }) => { const response = await fetch(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, json: await response.json() }; }, { path, body });
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    const deviceId = (await popup.locator("#device").textContent()).replace("Device: ", "");
    const pairing = await api("/api/browser/pairing", { deviceId, extensionId, label: "Disposable guest basket Chromium" });
    assert.equal(pairing.status, 200, JSON.stringify(pairing.json));
    const press = async selector => {
      const before = await popup.locator("#status").textContent();
      await popup.locator(selector).click();
      for (let attempt = 0; attempt < 1500; attempt++) { const text = await popup.locator("#status").textContent(); if (text !== before && text !== "Working…") return text; await new Promise(resolve => setTimeout(resolve, 100)); }
      return "The companion did not finish in time.";
    };
    await popup.locator("#code").fill(pairing.json.code);
    assert.match(await press("#pair"), /paired/i);
    const session = async id => (await api(`/api/shopping/session?id=${id}`)).json;
    const drain = async id => { for (let round = 0; round < 6; round++) { const view = await session(id); if (!view.pendingBrowser?.length) return view; report.companion.push(await press("#shop-run")); } return session(id); };
    const snap = async name => { if (out) await app.screenshot({ path: join(out, `basket-${name}.png`), fullPage: true }); };

    // The guest basket starts empty.
    const amazon = await context.newPage();
    await amazon.goto("https://www.amazon.co.uk/gp/cart/view.html", { waitUntil: "domcontentloaded" });
    report.basketBefore = { url: amazon.url().split("?")[0], lines: await amazon.locator("[data-asin].sc-list-item").count() };
    await amazon.close();

    // Search in the currency Amazon actually shows this session: ask in pounds, and ask again in the shown currency if it differs.
    const search = async currency => { const started = await api("/api/shopping/start", { message: `${product} on Amazon in ${currency}`, assume: true }); assert.equal(started.status, 200, JSON.stringify(started.json)); return drain(started.json.id); };
    let view = await search("GBP");
    const shown = view.offers.find(offer => offer.price)?.price.currency;
    report.currencyShown = shown ?? null;
    if (shown && shown !== view.currency) view = await search(shown);
    report.request = { query: view.query, currency: view.currency };
    report.offers = view.offers.map(offer => ({ title: offer.title.slice(0, 90), url: offer.url, price: offer.price, availability: offer.availability, verdict: offer.verdict.status, options: offer.options.length, selected: offer.selected }));
    const pick = view.offers.filter(offer => offer.price && offer.verdict.status !== "unsuitable" && offer.availability === "in_stock" && offer.addsToBasket).sort((a, b) => a.price.amount - b.price.amount)[0];
    if (!pick) { report.boundary = `No in-stock priced Amazon offer was readable. ${view.blockedBrowser.map(item => item.note).join(" ")}`.trim(); return; }
    report.chosen = { title: pick.title, url: pick.url, itemId: pick.itemId, price: pick.price, selected: pick.selected };

    // Ordinary review in the Shopping page: choose, Oron rechecks in the browser, then the owner approves adding one.
    await app.bringToFront();
    await app.reload({ waitUntil: "domcontentloaded" });
    for (let attempt = 0; attempt < 20 && !(await app.getByRole("heading", { name: "Shopping", level: 1 }).count()); attempt++) { await app.getByRole("button", { name: /^Shop(ping)?$/ }).first().click().catch(() => {}); await app.waitForTimeout(1500); }
    await app.getByRole("heading", { name: "Shopping", level: 1 }).waitFor();
    await app.locator(".shopping-recent__item").first().click();
    const card = app.locator(`[data-testid="shopping-offer"][data-item="${pick.itemId}"]`).first();
    await app.waitForTimeout(3000); await snap("0-session");
    await card.waitFor({ timeout: 20_000 });
    await card.getByTestId("shopping-choose").click();
    await app.getByText(/Waiting for your paired browser/).first().waitFor({ timeout: 20_000 }).catch(() => {});
    view = await drain(view.id);
    report.afterRecheck = { state: view.checkout?.state, note: view.checkout?.note, review: view.checkout?.review, changes: view.checkout?.changes };
    await app.bringToFront();
    if (view.checkout?.state !== "awaiting_approval") { report.boundary = `Stopped before approval in state ${view.checkout?.state}: ${view.checkout?.note || view.blockedBrowser.map(item => item.note).join(" ")}`; await snap("stopped-before-approval"); return; }
    await app.getByTestId("shopping-approve").waitFor({ timeout: 20_000 });
    report.reviewButton = (await app.getByTestId("shopping-approve").innerText()).trim();
    await snap("1-review");
    report.basketWritesBeforeApproval = [...basketWrites];
    assert.deepEqual(basketWrites.filter(item => !/enforcement|bannerAlert/.test(item)), [], "nothing was added before the approval");
    await app.getByTestId("shopping-approve").click();
    await app.getByText(/Waiting for your paired browser/).first().waitFor({ timeout: 20_000 }).catch(() => {});
    view = await drain(view.id);
    await app.bringToFront();
    await app.waitForTimeout(5000);
    await snap("2-after-add");
    report.afterAdd = { state: view.checkout?.state, note: view.checkout?.note, cart: view.checkout?.cart, unknowns: view.checkout?.unknowns, handoffUrl: view.checkout?.handoffUrl };
    report.blocked = view.blockedBrowser;

    // Price-only difference: the ordinary review of the price the basket shows. Nothing is added again.
    if (view.checkout?.state === "cart_mismatch" && view.checkout.priceReview) {
      report.priceReview = view.checkout.priceReview;
      const button = app.getByTestId("shopping-approve-basket-price");
      await button.waitFor({ timeout: 20_000 });
      report.priceReviewButton = (await button.innerText()).trim();
      await snap("2b-price-review");
      await button.click();
      await app.getByText(/Waiting for your paired browser/).first().waitFor({ timeout: 20_000 }).catch(() => {});
      view = await drain(view.id);
      await app.bringToFront();
      await app.waitForTimeout(5000);
      await snap("2c-after-price-approval");
      report.afterPriceApproval = { state: view.checkout?.state, note: view.checkout?.note, cart: view.checkout?.cart, unknowns: view.checkout?.unknowns };
    }

    // Independent look at the real guest basket, read only.
    const basket = await context.newPage();
    await basket.goto("https://www.amazon.co.uk/gp/cart/view.html", { waitUntil: "domcontentloaded" });
    await basket.waitForTimeout(2500);
    report.basketAfter = await basket.locator("[data-asin].sc-list-item").evaluateAll(rows => rows.map(row => ({ asin: row.getAttribute("data-asin"), quantity: row.getAttribute("data-quantity"), price: row.getAttribute("data-price"), title: (row.querySelector(".sc-product-title, .a-truncate-full")?.textContent || "").trim().slice(0, 90) })));
    report.basketPriceNodes = await basket.locator("[data-asin].sc-list-item").first().evaluate(row => [...row.querySelectorAll("*")].filter(node => !node.children.length && /[£$€]\s?\d/.test(node.textContent || "")).slice(0, 8).map(node => `${node.tagName.toLowerCase()}.${node.className} < ${node.parentElement?.className}: ${(node.textContent || "").trim().slice(0, 20)}`)).catch(() => []);
    if (out) await basket.screenshot({ path: join(out, "basket-3-amazon-basket.png") });
    await basket.close();
    report.addRequests = basketWrites.filter(item => /add-to-cart/.test(item)).length;
    report.verified = view.checkout?.state === "in_cart" && report.addRequests === 1 && report.basketAfter.length === 1 && report.basketAfter[0].asin === pick.itemId && report.basketAfter[0].quantity === "1";
    assert.ok(report.addRequests <= 1, "at most one add request reached Amazon");
    if (view.checkout?.state !== "in_cart") report.boundary = `After approval the checkout is ${view.checkout?.state}: ${view.checkout?.note}`;
  } finally {
    report.basketWrites = basketWrites; report.forbiddenNavigations = forbidden;
    await context?.close();
    await Promise.all([rm(extensionDir, { recursive: true, force: true }), rm(profileDir, { recursive: true, force: true })]);
    report.profileDeleted = true;
    if (out) await writeFile(join(out, "live-amazon-basket.json"), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 1));
  }
  assert.deepEqual(forbidden, [], "no sign-in, checkout or verification page was opened");
});
