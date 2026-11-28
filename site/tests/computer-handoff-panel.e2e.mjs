// The owner hand-off in real Chromium against the running app and its local D1: chat starts a job -> it stops at the
// simulated sign-in page and waits for the owner -> the panel gets a private window link (failure, spinner, click-through,
// single use) -> "sign in" in the window -> resume and reading -> Shopping checks the reading -> checkout window reaching
// the test shop's basket -> release -> the fixture provider confirms the sandbox is gone.
// The executor is tests/computer-fixture-service.mjs with FIXTURE_HANDOFF=on. The "private window" is a loopback page and
// "signed in" is a fixture flag: no cloud VM, stream, model, account, credential, payment or real store. Fixture evidence only.
// Run: npm run dev with COMPUTER_EXECUTOR=on, COMPUTER_HANDOFF=on, COMPUTER_EXECUTOR_URL=http://127.0.0.1:8799,
// COMPUTER_EXECUTOR_SECRET and SITE_ORIGIN=http://127.0.0.1:5173 in .dev.vars, the fixture service with the same secret
// and FIXTURE_HANDOFF=on, then: node --test tests/computer-handoff-panel.e2e.mjs
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = require(process.env.ORON_PLAYWRIGHT_MODULE || join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright")); }
const { chromium } = playwright;
const origin = process.env.ORON_E2E_ORIGIN || "http://127.0.0.1:5173", windowOrigin = process.env.ORON_E2E_WINDOW || "http://127.0.0.1:8798";
const shots = process.env.ORON_E2E_SHOTS || "";

test("Cloud computer hand-off: wait for owner, private window link, reading, Shopping check, checkout window, release, confirmed removal", { timeout: 240_000 }, async () => {
  const profileDir = await mkdtemp(join(tmpdir(), "oron-handoff-profile-"));
  if (shots) await mkdir(shots, { recursive: true });
  let context;
  try {
    context = await chromium.launchPersistentContext(profileDir, { headless: true, viewport: { width: 1280, height: 900 } });
    const app = context.pages()[0] || await context.newPage();
    const snap = async name => { if (shots) await app.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };
    await app.goto(origin, { waitUntil: "domcontentloaded" });
    const api = (path, body) => app.evaluate(async ({ path, body }) => { const response = await fetch(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, json: await response.json().catch(() => null) }; }, { path, body });
    const state = async () => (await fetch(`${windowOrigin}/state`)).json();
    await api("/shop-fixture/scenario", { reset: true });
    const jobs = async () => (await api("/api/computer/jobs")).json.jobs;
    for (const job of await jobs()) if (["queued", "running", "awaiting_owner"].includes(job.status)) await api("/api/computer/cancel", { id: job.id });
    const before = (await jobs()).length, sandboxesBefore = (await state()).created;
    const stored = () => app.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), location.href, document.cookie]));

    const composer = app.locator("textarea").first();
    // The composer can be filled before the app has hydrated, and an earlier run leaves the same reply in the thread:
    // the proof that this message started a job is the job list, so send again until one more job exists.
    for (let i = 0; i < 6 && (await jobs()).length === before; i++) {
      await composer.fill("Use a cloud VM to find cotton bath towels on Oron Test Shop"); await composer.press("Enter");
      for (let j = 0; j < 20 && (await jobs()).length === before; j++) await app.waitForTimeout(250);
    }
    assert.equal((await jobs()).length, before + 1, "the chat message started exactly one cloud job");
    await app.getByRole("button", { name: /^Shop(ping)?$/ }).first().click(); await app.getByRole("heading", { name: "Shopping", level: 1 }).waitFor();
    const panel = app.getByTestId("computer-panel");
    await panel.locator('[data-testid="computer-job"][data-status="awaiting_owner"]').first().waitFor({ timeout: 30_000 });
    const job = panel.locator('[data-testid="computer-job"]').first(), handoff = job.getByTestId("computer-handoff");
    const jobId = (await jobs())[0].id;
    assert.equal((await jobs()).length, before + 1);
    assert.equal(await handoff.getAttribute("data-phase"), "waiting");
    assert.match(await handoff.innerText(), /takes no screenshots and sends nothing to a model/);
    await snap("h0-waiting");

    // Failure: the request for a window fails. An error is shown, no link appears, and the one window is not spent.
    await app.route("**/api/computer/handoff-open", route => route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "The private window could not be opened." }) }), { times: 1 });
    await job.getByTestId("handoff-open").click();
    await app.getByText(/The private window could not be opened/).first().waitFor({ timeout: 10_000 });
    assert.equal(await job.getByTestId("handoff-link").count(), 0);
    assert.equal((await jobs())[0].handoff.opens, 0);
    await snap("h1-open-failed");

    // Spinner while the window is being prepared, then a link the owner clicks. No tab opens by itself.
    await app.route("**/api/computer/handoff-open", async route => { await new Promise(resolve => setTimeout(resolve, 1200)); await route.continue(); }, { times: 1 });
    const pagesBefore = context.pages().length;
    await job.getByTestId("handoff-open").click();
    await job.locator('[data-testid="handoff-open"] svg, [data-testid="handoff-open"] [class*="spin"]').first().waitFor({ timeout: 1000 });
    assert.ok(await job.getByTestId("handoff-open").isDisabled(), "the button cannot be pressed twice while it works");
    const link = job.getByTestId("handoff-link");
    await link.waitFor({ timeout: 15_000 });
    assert.equal(context.pages().length, pagesBefore, "nothing opened without the owner's click");
    assert.equal(await link.getAttribute("rel"), "noopener noreferrer"); assert.equal(await link.getAttribute("target"), "_blank");
    const address = await link.getAttribute("href");
    assert.ok(address.startsWith(`${windowOrigin}/window/fx_`));
    assert.ok(!(await stored()).includes("/window/"), "the window address is not in storage, the app address or a cookie");
    assert.ok(!JSON.stringify(await jobs()).includes("/window/"), "the window address is not on the job");
    await snap("h2-link");
    const [signIn] = await Promise.all([context.waitForEvent("page"), link.click()]);
    await signIn.waitForLoadState("domcontentloaded");
    assert.equal(await signIn.getByTestId("window-mode").innerText(), "sign_in");
    assert.equal(await signIn.evaluate(() => window.opener), null, "the window cannot reach the app");
    assert.equal(await signIn.evaluate(() => document.referrer), "", "the app address is not sent to the window");
    await link.waitFor({ state: "detached", timeout: 5000 });
    // The address works once: a second visit, as from history or a copied link, is refused.
    const again = await context.newPage(); assert.equal((await again.goto(address)).status(), 404); await again.close();
    // The person signs in inside the window (a fixture flag: no account or credential exists).
    await signIn.getByTestId("window-sign-in").click(); await signIn.getByTestId("window-signed-in").waitFor();
    assert.equal(await job.getByTestId("computer-projection").count(), 0, "nothing is read while the window is open");

    // Resume: the window closes, read-only rules return, and only then is the product page read.
    await job.getByTestId("handoff-resume").click();
    const reading = job.getByTestId("computer-projection");
    await reading.waitFor({ timeout: 15_000 });
    assert.match(await reading.innerText(), /Unverified reading/); assert.match(await reading.innerText(), /Everyday 100% Cotton Bath Towels, Pack of 2: £9\.50 \(Colour: White\), In stock/);
    assert.equal((await signIn.reload()).status(), 404, "the sign-in window is closed after resume"); await signIn.close();
    await snap("h3-reading");

    // Shopping judges the reading with its own reader; it becomes an offer there, not in the panel.
    const [read] = await Promise.all([app.waitForResponse(response => response.url().endsWith("/api/computer/handoff-read")), job.getByTestId("handoff-read").click()]);
    assert.equal(read.status(), 200); assert.equal((await read.json()).ok, true);
    const offer = app.locator('[data-testid="shopping-offer"][data-item="B0FIXCT2PK"]').first();
    await offer.waitFor({ timeout: 30_000 });
    assert.match(await app.getByTestId("shopping-session").innerText(), /£9\.50/);
    await snap("h4-shopping");

    // Checkout window: same sandbox, once, for the owner alone. It reaches the test shop's basket; no payment exists there.
    await panel.locator('[data-testid="computer-job"]').first().getByTestId("handoff-checkout").click();
    const checkoutLink = panel.locator('[data-testid="computer-job"]').first().getByTestId("handoff-link");
    await checkoutLink.waitFor({ timeout: 15_000 });
    const [checkout] = await Promise.all([context.waitForEvent("page"), checkoutLink.click()]);
    await checkout.waitForLoadState("domcontentloaded");
    assert.equal(await checkout.getByTestId("window-mode").innerText(), "checkout");
    await checkout.getByTestId("window-checkout").click(); await checkout.waitForURL(/\/shop-fixture\/cart/);
    assert.equal((await jobs())[0].handoff.checkoutUsed, true);
    assert.equal(await panel.locator('[data-testid="computer-job"]').first().getByTestId("handoff-checkout").count(), 0, "the checkout window is offered once");
    await snap("h5-checkout");
    await checkout.close();

    // Release: the job ends, the sandbox is destroyed and the provider itself no longer has it.
    await panel.locator('[data-testid="computer-job"]').first().getByTestId("handoff-release").click();
    await panel.locator('[data-testid="computer-job"][data-status="done"]').first().waitFor({ timeout: 30_000 });
    const cleanup = await panel.locator('[data-testid="computer-job"]').first().getByTestId("computer-cleanup").innerText();
    assert.match(cleanup, /Cloud computer removed, confirmed by the provider/);
    await snap("h6-released");
    const after = await state(), view = (await api(`/api/computer/job?id=${jobId}`)).json.job;
    assert.deepEqual(after.alive, [], "no fixture sandbox is left"); assert.equal(after.created, sandboxesBefore + 1, "one sandbox for the whole job");
    const events = after.events[after.destroyed.at(-1)];
    assert.deepEqual(events.filter(event => event === "screenshot" || event === "act"), [], "no capture or action after the sign-in stop");
    assert.deepEqual(events, ["open:sign_in", "human:sign_in", "close", "project", "open:checkout", "human:checkout", "close"]);
    assert.deepEqual(view.cleanup, { status: "released", error: null, verified: true });
    assert.ok(!JSON.stringify(view).match(/own_|fx_|\/window\//), "no owner reference, provider handle or window address in the view");
    assert.equal((await api("/api/computer/handoff-open", { id: jobId })).status, 409);
  } finally {
    await context?.close();
    await rm(profileDir, { recursive: true, force: true });
  }
});
