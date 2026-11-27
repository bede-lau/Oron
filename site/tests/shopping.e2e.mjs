// Whole shopping path in real Chromium against the running app and its local D1:
// Shopping page -> search -> choose -> the real MV3 companion rechecks -> owner approval -> one add to basket ->
// basket read back -> the owner places the simulated order -> the receipt is read back. No real store, no charge.
// Run: npm run dev (with the local D1 migrated), then
//   ORON_E2E_ORIGIN=http://127.0.0.1:5173 node --test tests/shopping.e2e.mjs
import assert from "node:assert/strict";
import { mkdtemp, cp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = require(process.env.ORON_PLAYWRIGHT_MODULE || join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright")); }
const { chromium } = playwright;
const origin = process.env.ORON_E2E_ORIGIN || "http://127.0.0.1:5173";
const shots = process.env.ORON_E2E_SHOTS || "";
const SENTINEL = "SENTINEL-4929-1234-5678-9012";

test("Shopping page, paired companion and simulated shop: search to test receipt", { timeout: Number(process.env.ORON_E2E_TIMEOUT_MS) || 180_000 }, async () => {
  const extensionDir = await mkdtemp(join(tmpdir(), "oron-shop-extension-"));
  const profileDir = await mkdtemp(join(tmpdir(), "oron-shop-profile-"));
  if (shots) await mkdir(shots, { recursive: true });
  let context;
  try {
    // ORON_E2E_PACKAGED=1 loads the exact bytes Oron serves for download instead of the source folder.
    const packaged = process.env.ORON_E2E_PACKAGED === "1", extensionRoot = packaged ? join(extensionDir, "oron-browser-companion") : extensionDir;
    if (packaged) execFileSync("unzip", ["-q", join(process.cwd(), "public/downloads/oron-browser-companion.zip"), "-d", extensionDir]);
    else await cp(join(process.cwd(), "browser-companion"), extensionDir, { recursive: true });
    const manifestPath = join(extensionRoot, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    // Disposable package: only the local app origin, which also hosts the simulated shop. No real store is reachable.
    manifest.host_permissions = [`${origin}/*`]; manifest.optional_host_permissions = [];
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    context = await chromium.launchPersistentContext(profileDir, { headless: false, viewport: { width: 1280, height: 900 }, args: [`--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`] });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const extensionId = new URL(worker.url()).host;
    const deviceCalls = [];
    context.on("request", request => { if (/\/api\/browser\/device\/shop-/.test(request.url())) deviceCalls.push({ url: request.url(), body: request.postData() || "" }); });
    const snap = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };

    // The app, signed in through the local development sign-in.
    const app = await context.newPage();
    await app.goto(origin, { waitUntil: "domcontentloaded" });
    const ownerApi = (path, body) => app.evaluate(async ({ path, body }) => { const response = await fetch(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, json: await response.json() }; }, { path, body });
    await ownerApi("/shop-fixture/scenario", { reset: true });

    // Pair the companion.
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    const deviceId = (await popup.locator("#device").textContent()).replace("Device: ", "");
    const pairing = await ownerApi("/api/browser/pairing", { deviceId, extensionId, label: "Shopping E2E Chromium" });
    assert.equal(pairing.status, 200, JSON.stringify(pairing.json));
    const popupAction = async selector => {
      const before = await popup.locator("#status").textContent();
      await popup.locator(selector).click();
      // Polled from here: the extension page's content security policy does not allow injected waiters.
      for (let attempt = 0; attempt < 600; attempt++) { const text = await popup.locator("#status").textContent(); if (text !== before && text !== "Working…") return text; await new Promise(resolve => setTimeout(resolve, 100)); }
      throw new Error("The companion did not finish.");
    };
    await popup.locator("#code").fill(pairing.json.code);
    assert.match(await popupAction("#pair"), /paired/i);

    // Ordinary chat starts a shopping search too: the reply is grounded and the search appears in the Shopping page.
    await app.bringToFront();
    const known = new Set((await ownerApi("/api/shopping/sessions")).json.sessions.map(session => session.id));
    const composer = app.locator("textarea").first();
    await composer.fill("find cheap cotton bath towels on Oron Test Shop");
    await composer.press("Enter");
    await app.getByText(/Cheapest with a known delivered total so far: Everyday 100% Cotton Bath Towels, Pack of 2/).first().waitFor({ timeout: 30_000 });
    await snap(app, "00-chat-starts-shopping");
    const fromChat = (await ownerApi("/api/shopping/sessions")).json.sessions.filter(session => !known.has(session.id));
    assert.equal(fromChat.length, 1, "the chat message created one shopping search");
    assert.equal(fromChat[0].query, "cotton bath towels");

    // Search from the Shopping page with a described, negated request.
    await app.bringToFront();
    await app.getByRole("button", { name: /^Shop(ping)?$/ }).first().click();
    await app.getByRole("heading", { name: "Shopping", level: 1 }).waitFor();
    const ask = app.getByLabel("What are you looking for?");
    await ask.fill("a towel for the gym that dries quickly, no cotton on Oron Test Shop");
    await app.getByRole("button", { name: "Search stores" }).click();
    await app.getByTestId("shopping-summary").waitFor();
    await snap(app, "01-described-search");
    const cards = app.getByTestId("shopping-offer");
    assert.ok(await cards.count() >= 1);
    assert.equal(await app.locator('[data-testid="shopping-offer"][data-item="B0FIXGYM02"]').count(), 0, "the cotton towel is ruled out and hidden by default");
    assert.match(await app.locator('[data-testid="shopping-offer"][data-item="B0FIXGYM01"]').innerText(), /Matches/);

    // The towel comparison the task describes.
    await ask.fill("find cheap cotton bath towels on Oron Test Shop");
    await app.getByRole("button", { name: "Search stores" }).click();
    await app.locator('[data-testid="shopping-offer"][data-item="B0FIXCT2PK"]').first().waitFor();
    assert.match(await app.getByTestId("shopping-summary").innerText(), /Cheapest with a known delivered total so far: £9\.50 \+ £2\.99 delivery = £12\.49/);
    await snap(app, "02-towel-comparison");
    const offer = app.locator('[data-testid="shopping-offer"][data-item="B0FIXCT2PK"]').filter({ hasText: "Bath towel 70x140cm" }).first();
    assert.match(await offer.locator("a").first().getAttribute("href"), /\/shop-fixture\/p\/B0FIXCT2PK/);
    await offer.getByTestId("shopping-choose").click();
    await app.getByTestId("shopping-browser").waitFor();
    const cartBefore = (await ownerApi("/shop-fixture/state")).json.cart;
    assert.equal(cartBefore.length, 0);

    // The companion rechecks the product page in the real browser. Nothing is added yet.
    const first = await popupAction("#shop-run");
    assert.match(first, /recheck|approv|price/i, first);
    await app.bringToFront();
    await app.getByTestId("shopping-approve").waitFor({ timeout: 15_000 });
    assert.match(await app.getByTestId("shopping-approve").innerText(), /Add to basket at £9\.50/);
    assert.equal((await ownerApi("/shop-fixture/state")).json.cart.length, 0, "nothing is in the basket before approval");
    await snap(app, "03-awaiting-approval");
    await app.getByTestId("shopping-approve").click();
    await app.getByText("Approved, waiting for your browser").waitFor();

    // One click on the shop's own button, then the basket is read back.
    const second = await popupAction("#shop-run");
    assert.match(second, /basket/i, second);
    await app.bringToFront();
    await app.locator('[data-testid="shopping-checkout"][data-state="in_cart"]').waitFor({ timeout: 15_000 });
    assert.match(await app.getByTestId("shopping-note").innerText(), /In your .* basket at £9\.50 \(Bath towel 70x140cm\), quantity 1\. Open the basket and pay there yourself/);
    const state = (await ownerApi("/shop-fixture/state")).json;
    assert.deepEqual(state.cart.map(line => [line.sku, line.variant, line.quantity]), [["B0FIXCT2PK", "bath", 1]]);
    assert.equal(state.orders.length, 0, "Oron does not place the order");
    await snap(app, "04-in-basket");
    // Running the steps again does not click again.
    await popupAction("#shop-run");
    assert.equal((await ownerApi("/shop-fixture/state")).json.cart[0].quantity, 1);

    // The owner goes to the shop's checkout and presses its button themselves. A card-number-like value typed
    // on that page must never reach Oron.
    const shop = await context.newPage();
    await shop.goto(`${origin}/shop-fixture/checkout`);
    await shop.evaluate(value => { const input = document.createElement("input"); input.name = "cardnumber"; input.autocomplete = "cc-number"; input.value = value; document.querySelector("form").append(input); }, SENTINEL);
    await snap(shop, "05-shop-checkout");
    const beforeRead = deviceCalls.length;
    await shop.bringToFront();
    const blocked = await popupAction("#shop-read");
    assert.match(blocked, /payment|checkout|Nothing was read/i, blocked);
    for (const call of deviceCalls.slice(beforeRead)) { assert.ok(!call.body.includes(SENTINEL), "payment page content is never sent"); assert.ok(!/"text":"[^"]/.test(call.body), "no page text from a payment page"); }
    await shop.locator('[data-shop="place-order"]').click();
    await shop.waitForURL(/\/shop-fixture\/order\/TEST-[A-Z0-9]{8}$/);
    await snap(shop, "06-test-receipt");
    await shop.bringToFront();
    const receipt = await popupAction("#shop-read");
    assert.match(receipt, /Test order TEST-[A-Z0-9]{8} is confirmed in the simulated shop for £12\.49\. No payment was taken/, receipt);
    await app.bringToFront();
    await app.getByRole("button", { name: "Refresh" }).click();
    await app.getByTestId("shopping-order").waitFor({ timeout: 15_000 });
    assert.match(await app.getByTestId("shopping-order").innerText(), /Receipt TEST-[A-Z0-9]{8}: £12\.49, confirmed\. No payment was taken/);
    await snap(app, "07-receipt-in-oron");
    assert.ok(deviceCalls.every(call => !call.body.includes(SENTINEL)));

    // Price-only difference: the basket shows a higher price than the product page. Oron stops, the owner approves
    // the basket price, and the basket is read again. The item is added once only.
    await ownerApi("/shop-fixture/scenario", { reset: true });
    await ownerApi("/shop-fixture/scenario", { cartMarkup: 1.2 });
    await ask.fill("find cheap cotton bath towels on Oron Test Shop");
    await app.getByRole("button", { name: "Search stores" }).click();
    const marked = app.locator('[data-testid="shopping-offer"][data-item="B0FIXCT2PK"]').filter({ hasText: "Bath towel 70x140cm" }).first();
    await marked.getByTestId("shopping-choose").click();
    await app.getByTestId("shopping-browser").waitFor();
    await popupAction("#shop-run");
    await app.bringToFront();
    await app.getByTestId("shopping-approve").click();
    await app.getByText("Approved, waiting for your browser").waitFor();
    await popupAction("#shop-run");
    await app.bringToFront();
    await app.locator('[data-testid="shopping-checkout"][data-state="cart_mismatch"]').waitFor({ timeout: 15_000 });
    assert.match(await app.getByTestId("shopping-note").innerText(), /at £11\.40, not the £9\.50 you approved/);
    assert.match(await app.getByTestId("shopping-approve-basket-price").innerText(), /Approve the basket price of £11\.40 \(was £9\.50\)/);
    await snap(app, "07b-basket-price-review");
    const addsBefore = deviceCalls.length;
    await app.getByTestId("shopping-approve-basket-price").click();
    await app.locator('[data-testid="shopping-checkout"][data-state="cart_rechecking"]').waitFor({ timeout: 15_000 });
    await popupAction("#shop-run");
    await app.bringToFront();
    await app.locator('[data-testid="shopping-checkout"][data-state="in_cart"]').waitFor({ timeout: 15_000 });
    assert.match(await app.getByTestId("shopping-note").innerText(), /basket at £11\.40 \(Bath towel 70x140cm\), quantity 1/);
    assert.deepEqual((await ownerApi("/shop-fixture/state")).json.cart.map(line => [line.sku, line.quantity, line.price]), [["B0FIXCT2PK", 1, 11.4]], "one add only");
    assert.ok(!deviceCalls.slice(addsBefore).some(call => /"phase":"post"/.test(call.body)), "no second add step ran");
    await snap(app, "07c-basket-price-verified");
    await ownerApi("/shop-fixture/scenario", { reset: true });

    // A changed basket is caught: the shop swaps the variant, and Oron reports a mismatch instead of success.
    await ownerApi("/shop-fixture/scenario", { cartSwap: true });
    await ask.fill("find cheap cotton bath towels on Oron Test Shop");
    await app.getByRole("button", { name: "Search stores" }).click();
    const again = app.locator('[data-testid="shopping-offer"][data-item="B0FIXCT2PK"]').filter({ hasText: "Bath towel 70x140cm" }).first();
    await again.getByTestId("shopping-choose").click();
    await app.getByTestId("shopping-browser").waitFor();
    await popupAction("#shop-run");
    await app.bringToFront();
    await app.getByTestId("shopping-approve").click();
    await app.getByText("Approved, waiting for your browser").waitFor();
    await popupAction("#shop-run");
    await app.bringToFront();
    await app.locator('[data-testid="shopping-checkout"][data-state="cart_mismatch"]').waitFor({ timeout: 15_000 });
    await snap(app, "08-basket-mismatch");

    // A verification page stops the companion and sends no page content.
    await ownerApi("/shop-fixture/scenario", { challenge: ["product"] });
    await again.getByTestId("shopping-choose").click();
    await app.getByTestId("shopping-browser").waitFor();
    const mark = deviceCalls.length;
    const stopped = await popupAction("#shop-run");
    assert.match(stopped, /verif|check|robot|sign/i, stopped);
    for (const call of deviceCalls.slice(mark).filter(item => item.url.endsWith("shop-report"))) assert.ok(!/"text":"[^"]/.test(call.body), "no page text from a challenge page");
    await app.bringToFront();
    await app.getByRole("button", { name: "Refresh" }).click();
    await snap(app, "09-challenge-stopped");
    assert.equal(await app.getByTestId("shopping-approve").count(), 0);
    await ownerApi("/shop-fixture/scenario", { reset: true });
  } finally {
    await context?.close();
    await Promise.all([rm(extensionDir, { recursive: true, force: true }), rm(profileDir, { recursive: true, force: true })]);
  }
});
