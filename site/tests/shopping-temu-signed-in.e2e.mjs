// Temu seller flow in real Chromium with the real companion and the running app, against a FIXTURE of www.temu.com:
// the browser resolves that host (and every other name) to a local HTTPS server started here, so no Temu server
// can be contacted and no account exists.
// signed-out catalogue lead -> item page asks for a sign-in (nothing read) -> the owner is "signed in" (a fixture
// flag, no credentials) -> the owner opens the item and presses "Read this shop page" -> option, GBP price and
// delivery are normalised -> choose -> recheck -> review with a manual hand-off. No basket write is ever sent.
// Run: npm run dev, then
//   ORON_E2E_ORIGIN=http://127.0.0.1:5173 ORON_E2E_PACKAGED=1 node --test tests/shopping-temu-signed-in.e2e.mjs
import assert from "node:assert/strict";
import { mkdtemp, cp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { execFileSync } from "node:child_process";
import https from "node:https";

const require = createRequire(import.meta.url);
const origin = process.env.ORON_E2E_ORIGIN || "http://127.0.0.1:5173";
const out = process.env.ORON_E2E_SHOTS || "";
const SENTINEL = "SENTINEL-TEMU-ACCOUNT-7731";
const TEMU = "https://www.temu.com";
const ITEM_A = `${TEMU}/uk/2x-bath-towel-set-pack-of-2-100-cotton-70x140-cm-g-603763599330734.html`;
const ITEM_B = `${TEMU}/uk/bath-towel-100-cotton-70x140-cm-500-gsm-g-603675015660628.html`;
const ITEM_C = `${TEMU}/uk/bath-towel-cotton-feel-quick-dry-g-603675015660999.html`;

const html = body => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>Temu fixture</title></head><body>${body}</body></html>`;
const card = (url, title, price) => `<a href="${url}" style="display:block;width:300px;height:120px"><h3>${title}</h3><span data-type="price">${price}</span></a>`;
const catalogue = html(`<main><h1>Bath Towels</h1>${card(ITEM_A, "2x Bath Towel Set Pack of 2 100% Cotton Towels 70x140 cm", "£8.99")}${card(ITEM_B, "Bath Towel 100% Cotton 70x140 cm 500 GSM", "£10.49")}${card(ITEM_C, "Bath Towel Cotton Feel Quick Dry", "£3.33")}</main>`);
const item = ({ title, price, was, delivery, details }) => html(`<main>
  <h1>${title}</h1>
  <div class="goodsPrice">${price}</div><div class="linePrice" style="text-decoration:line-through">${was}</div>
  <div class="installment">4 interest-free payments of £2.25 with Klarna</div>
  <div class="shipping">${delivery}</div><div class="stock">In stock</div>
  <fieldset><legend>Colour</legend>
    <label><input type="radio" name="colour" value="white" checked> White</label>
    <label><input type="radio" name="colour" value="grey"> Grey</label></fieldset>
  <div class="goodsDetail">${details}</div>
  <button aria-label="Add to cart" class="addCart">Add to cart</button></main>`);
const pages = {
  [new URL(ITEM_A).pathname]: item({ title: "2x Bath Towel Set Pack of 2 100% Cotton Towels 70x140 cm", price: "£8.99", was: "£19.99", delivery: "Delivery: £2.99", details: "Material: 100% cotton. Size: 70x140 cm. Pack of 2 bath towels, 500 GSM, machine washable." }),
  [new URL(ITEM_B).pathname]: item({ title: "Bath Towel 100% Cotton 70x140 cm 500 GSM", price: "£10.49", was: "£21.00", delivery: "Free delivery", details: "Material: 100% cotton. Size: 70x140 cm. One bath towel, 500 GSM, machine washable." }),
};

test("Temu fixture: catalogue lead, signed-in item capture, review and manual hand-off with no basket write", { timeout: 240_000 }, async () => {
  let playwright;
  try { playwright = require("playwright"); } catch { playwright = require(process.env.ORON_PLAYWRIGHT_MODULE || join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright")); }
  const extensionDir = await mkdtemp(join(tmpdir(), "oron-temu-extension-")), profileDir = await mkdtemp(join(tmpdir(), "oron-temu-profile-"));
  if (out) await mkdir(out, { recursive: true });
  let context, server; const otherHosts = [];
  try {
    const packaged = process.env.ORON_E2E_PACKAGED === "1", extensionRoot = packaged ? join(extensionDir, "oron-browser-companion") : extensionDir;
    if (packaged) execFileSync("unzip", ["-q", join(process.cwd(), "public/downloads/oron-browser-companion.zip"), "-d", extensionDir]);
    else await cp(join(process.cwd(), "browser-companion"), extensionDir, { recursive: true });
    const manifestPath = join(extensionRoot, "manifest.json"), manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    // Only the local app and Temu: the access a person grants from the popup is granted up front in this disposable copy.
    manifest.host_permissions = [`${origin}/*`, `${TEMU}/*`]; manifest.optional_host_permissions = [];
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    // The fixture store: a local HTTPS server. Chromium maps every host name to it, so the real site is unreachable.
    // Anything that is not a plain page read is recorded and refused.
    let signedIn = false; const temuRequests = [], writes = [];
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(extensionDir, "fixture.key"), "-out", join(extensionDir, "fixture.crt"), "-days", "1", "-subj", "/CN=www.temu.com"], { stdio: "ignore" });
    server = https.createServer({ key: await readFile(join(extensionDir, "fixture.key")), cert: await readFile(join(extensionDir, "fixture.crt")) }, (request, response) => {
      const url = new URL(request.url, TEMU), host = request.headers.host || "";
      const send = (status, body, headers = {}) => { response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers }); response.end(body); };
      if (host !== "www.temu.com") { otherHosts.push(`${request.method} ${host}${url.pathname}`); return send(404, html("<h1>Not found</h1>")); }
      temuRequests.push(`${request.method} ${url.pathname}`);
      if (request.method !== "GET" || /cart|basket|checkout|order|pay/i.test(url.pathname)) { writes.push(`${request.method} ${url.pathname}`); return send(403, html("<h1>Refused</h1>")); }
      const toSignIn = () => send(302, "", { location: `${TEMU}/login.html?from=${encodeURIComponent(url.pathname)}` });
      if (url.pathname === "/login.html") return send(200, html(`<main><h1>Sign in</h1><p>${SENTINEL}</p><input type="email" name="email" value="${SENTINEL}@example.test"><input type="password" name="password"></main>`));
      if (/-s\.html$/.test(url.pathname)) {
        // As observed live: a new profile's first visit goes to the sign-in, the next one shows the cards.
        const first = !temuRequests.slice(0, -1).some(entry => entry === `GET ${url.pathname}`);
        return first && !signedIn ? toSignIn() : send(200, catalogue);
      }
      if (pages[url.pathname]) return signedIn ? send(200, pages[url.pathname]) : toSignIn();
      return send(404, html("<h1>Not found</h1>"));
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    context = await playwright.chromium.launchPersistentContext(profileDir, { headless: false, viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true, args: [`--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`, `--host-resolver-rules=MAP * 127.0.0.1:${port}, EXCLUDE 127.0.0.1, EXCLUDE localhost`, "--ignore-certificate-errors"] });

    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const extensionId = new URL(worker.url()).host;
    const deviceCalls = [];
    context.on("request", request => { if (/\/api\/browser\/device\/shop-/.test(request.url())) deviceCalls.push(request.postData() || ""); });
    const snap = async (page, name) => { if (out) await page.screenshot({ path: join(out, `${name}.png`), fullPage: true }); };
    const app = await context.newPage();
    await app.goto(origin, { waitUntil: "domcontentloaded" });
    const api = (path, body) => app.evaluate(async ({ path, body }) => { const response = await fetch(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, json: await response.json() }; }, { path, body });
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.locator("#device").filter({ hasText: /Device: \S+/ }).waitFor();
    const deviceId = (await popup.locator("#device").textContent()).replace("Device: ", "");
    const pairing = await api("/api/browser/pairing", { deviceId, extensionId, label: "Temu fixture Chromium" });
    assert.equal(pairing.status, 200, JSON.stringify(pairing.json));
    const press = async selector => {
      const before = await popup.locator("#status").textContent();
      await popup.locator(selector).click();
      for (let attempt = 0; attempt < 600; attempt++) { const text = await popup.locator("#status").textContent(); if (text !== before && text !== "Working…") return text; await new Promise(resolve => setTimeout(resolve, 100)); }
      throw new Error("The companion did not finish.");
    };
    await popup.locator("#code").fill(pairing.json.code);
    assert.match(await press("#pair"), /paired/i);
    const session = async id => (await api(`/api/shopping/session?id=${id}`)).json;
    const drain = async id => { for (let round = 0; round < 6; round++) { if (!(await session(id)).pendingBrowser?.length) break; await press("#shop-run"); } return session(id); };
    const brief = view => view.offers.map(item => ({ title: item.title.slice(0, 60), price: item.price, priceSource: item.priceSource, listPrice: item.listPrice, instalment: item.instalment, delivery: item.delivery, availability: item.availability, verdict: item.verdict.status, selected: item.selected, rank: item.rank?.rank ?? null, total: item.rank?.total ?? null }));
    const report = { at: new Date().toISOString(), fixture: "www.temu.com resolved to a local HTTPS server; no Temu server reachable, no account, no credentials" };

    // 1. Signed out: catalogue leads only.
    const started = await api("/api/shopping/start", { message: "cheap cotton bath towels on Temu", assume: true });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    const id = started.json.id;
    let view = await drain(id);
    report.signedOut = { summary: view.ranking.summary, shortlist: view.ranking.ranked.length, offers: brief(view) };
    assert.equal(view.ranking.ranked.length, 0, "catalogue cards are not confirmed matches");
    assert.match(view.ranking.summary, /^No confirmed match yet\. Lowest catalogue listing price of \d Temu lead\(s\): £3\.33 for Bath Towel Cotton Feel/, view.ranking.summary);
    assert.ok(view.offers.length >= 2 && view.offers.every(item => item.priceSource === "catalog_card" && item.verdict.status !== "suitable" && item.delivery.state === "unknown" && item.availability === "unknown"));

    // 2. Signed out: the item page goes to the sign-in. Nothing from that page is sent.
    const shop = await context.newPage();
    await shop.goto(ITEM_B, { waitUntil: "domcontentloaded" });
    assert.match(shop.url(), /\/login\.html/);
    const before = deviceCalls.length;
    await shop.bringToFront();
    report.signInPage = await press("#shop-read");
    assert.match(report.signInPage, /sign-in|sign in|Nothing was read/i, report.signInPage);
    for (const body of deviceCalls.slice(before)) assert.ok(!body.includes(SENTINEL) && !/"text":"[^"]/.test(body), "nothing on a sign-in page is sent");
    await snap(shop, "temu-01-sign-in-halt");

    // 3. The owner has signed in (fixture flag) and opens each item, then presses "Read this shop page".
    signedIn = true; report.reads = [];
    for (const url of [ITEM_A, ITEM_B]) { await shop.goto(url, { waitUntil: "domcontentloaded" }); await shop.bringToFront(); report.reads.push(await press("#shop-read")); }
    await snap(shop, "temu-02-item-page");
    view = await session(id);
    const confirmed = view.offers.filter(item => item.priceSource !== "catalog_card");
    report.signedIn = { summary: view.ranking.summary, winner: view.ranking.winner, caveats: view.ranking.caveats, shortlist: view.ranking.ranked.length, offers: brief(view) };
    const a = confirmed.find(item => item.url === ITEM_A), b = confirmed.find(item => item.url === ITEM_B);
    assert.ok(a && b, JSON.stringify(report.signedIn));
    for (const [offer, amount] of [[a, 8.99], [b, 10.49]]) {
      assert.deepEqual(offer.price, { amount, currency: "GBP" });
      assert.equal(offer.verdict.status, "suitable", offer.verdict.reasons.join("; "));
      assert.equal(offer.availability, "in_stock");
      assert.ok(offer.listPrice && offer.listPrice.amount > amount, "the crossed-out price is kept apart from the price");
      assert.ok(offer.selected.some(option => /white/i.test(option.value)), JSON.stringify(offer.selected));
    }
    assert.equal(a.delivery.state, "known"); assert.equal(a.delivery.amount, 2.99);
    assert.equal(b.delivery.state, "free");
    assert.equal(view.ranking.cheapestKnownTotalId, b.id, "£10.49 delivered beats £8.99 + £2.99");

    // 4. Choose, recheck through the companion, review: a manual hand-off, never a basket write.
    await app.bringToFront();
    await app.getByRole("button", { name: /^Shop(ping)?$/ }).first().click();
    await app.getByRole("heading", { name: "Shopping", level: 1 }).waitFor();
    await app.locator(".shopping-recent__item").first().click();
    await app.getByTestId("shopping-summary").waitFor();
    await snap(app, "temu-03-compare");
    await app.locator(`[data-testid="shopping-offer"][data-item="603675015660628"]`).filter({ hasNot: app.getByText("item page not read") }).getByTestId("shopping-choose").click();
    await app.getByTestId("shopping-checkout").waitFor();
    view = await drain(id);
    await app.getByRole("button", { name: "Refresh" }).click();
    await app.locator(".shopping-handoff").waitFor({ timeout: 20_000 });
    // A read-only store has no "add" approval: the rechecked review goes straight to the manual hand-off.
    assert.equal(await app.getByTestId("shopping-approve").count(), 0, "no add-to-basket approval is offered for Temu");
    report.review = { state: view.checkout.state, expected: view.checkout.expected, review: view.checkout.review, changes: view.checkout.changes, unknowns: view.checkout.unknowns, text: (await app.getByTestId("shopping-checkout").innerText()).replace(/\s+/g, " ") };
    report.handoff = { note: view.checkout.note, url: view.checkout.handoffUrl, link: (await app.locator(".shopping-handoff").innerText()).trim(), href: await app.locator(".shopping-handoff").getAttribute("href"), pendingBrowser: view.pendingBrowser?.length ?? 0, cart: view.checkout.cart };
    assert.equal(view.checkout.state, "manual_cart");
    assert.deepEqual(view.checkout.review.price, { amount: 10.49, currency: "GBP" });
    assert.deepEqual(view.checkout.review.variant, [{ name: "Colour", value: "White" }]);
    assert.equal(view.checkout.review.delivery.state, "free");
    assert.equal(view.checkout.review.availability, "in_stock");
    assert.deepEqual(view.checkout.changes, []);
    assert.equal(view.checkout.handoffUrl, ITEM_B);
    assert.equal(view.checkout.cart, null, "Oron never read or wrote a Temu basket");
    assert.match(view.checkout.note, /Temu is a read-only store for Oron: add it to the basket and pay there yourself/);
    assert.match(report.handoff.link, /Open the product page to add it to your basket and pay yourself/);
    await snap(app, "temu-04-review-and-handoff");

    report.temuRequests = temuRequests; report.basketWrites = writes; report.otherHostRequests = [...new Set(otherHosts)];
    assert.deepEqual(writes, [], "no basket, checkout or other write was sent to the store");
    assert.ok(temuRequests.every(entry => entry.startsWith("GET ")));
    if (out) await writeFile(join(out, "temu-signed-in-fixture.json"), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 1));
  } finally {
    await context?.close();
    server?.close();
    await Promise.all([rm(extensionDir, { recursive: true, force: true }), rm(profileDir, { recursive: true, force: true })]);
  }
});
