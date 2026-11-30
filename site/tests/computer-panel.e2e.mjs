// The cloud computer path in real Chromium against the running app and its local D1: chat starts a job -> the Shopping
// panel shows status, unverified leads and cleanup -> the opened lead goes through ordinary Shopping link reading ->
// a second job is cancelled from the panel. The executor is tests/computer-fixture-service.mjs (fixture provider and a
// scripted model), so this is fixture evidence: no cloud VM, no model and no real store.
// Run: npm run dev with COMPUTER_EXECUTOR=on, COMPUTER_EXECUTOR_URL=http://127.0.0.1:8799, COMPUTER_EXECUTOR_SECRET and
// SITE_ORIGIN=http://127.0.0.1:5173 in .dev.vars, the fixture service with the same secret, then
//   node --test tests/computer-panel.e2e.mjs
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
const origin = process.env.ORON_E2E_ORIGIN || "http://127.0.0.1:5173";
const shots = process.env.ORON_E2E_SHOTS || "";

test("Cloud computer: chat start, Shopping panel status and leads, Shopping verification, cancel", { timeout: 180_000 }, async () => {
  const profileDir = await mkdtemp(join(tmpdir(), "oron-computer-profile-"));
  if (shots) await mkdir(shots, { recursive: true });
  let context;
  try {
    context = await chromium.launchPersistentContext(profileDir, { headless: true, viewport: { width: 1280, height: 900 } });
    const app = context.pages()[0] || await context.newPage();
    const snap = async name => { if (shots) await app.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };
    await app.goto(origin, { waitUntil: "domcontentloaded" });
    const api = (path, body) => app.evaluate(async ({ path, body }) => { const response = await fetch(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, json: await response.json().catch(() => null) }; }, { path, body });
    await api("/shop-fixture/scenario", { reset: true });
    assert.deepEqual((await api("/api/computer/status")).json, { enabled: true });
    const jobs = async () => (await api("/api/computer/jobs")).json.jobs;
    const sessions = async () => (await api("/api/shopping/sessions")).json.sessions;
    const say = async text => { const composer = app.locator("textarea").first(); await composer.fill(text); await composer.press("Enter"); };
    const openShopping = async () => { await app.getByRole("button", { name: /^Shop(ping)?$/ }).first().click(); await app.getByRole("heading", { name: "Shopping", level: 1 }).waitFor(); };
    // A job left running by an interrupted earlier run would hold the one-job-per-owner cap.
    for (const job of await jobs()) if (["queued", "running"].includes(job.status)) await api("/api/computer/cancel", { id: job.id });
    const before = (await jobs()).length;

    // An ordinary shopping message is not taken over by the cloud computer.
    await say("find cheap cotton bath towels on Oron Test Shop");
    await app.getByText(/Cheapest with a known delivered total so far/).first().waitFor({ timeout: 30_000 });
    assert.equal((await jobs()).length, before, "ordinary shopping chat started no cloud job");

    // An explicit request starts one read-only job.
    await say("Use a cloud VM to find cotton bath towels on Oron Test Shop");
    await app.getByText(/I started looking on Oron test shop/i).first().waitFor({ timeout: 30_000 });
    const chatJob = app.getByTestId("chat-computer-job").last();
    await chatJob.getByText(/couldn’t confirm a product and price/i).waitFor({ timeout: 30_000 });
    assert.equal(await chatJob.getByRole("link").count(), 0, "a fabricated result does not become a verified chat result");
    await snap("c0-chat-start");
    const started = await jobs();
    assert.equal(started.length, before + 1);
    const jobId = started[0].id;
    assert.equal(started[0].kind, "shopping_discovery");

    // The panel shows the job, its leads as unverified, and that the sandbox is gone.
    await openShopping();
    const panel = app.getByTestId("computer-panel"), job = panel.locator('[data-testid="computer-job"]').first();
    await panel.locator('[data-testid="computer-job"][data-status="done"]').first().waitFor({ timeout: 30_000 });
    await snap("c1-panel-done");
    const leads = job.getByTestId("computer-lead");
    assert.equal(await leads.count(), 3);
    for (let index = 0; index < 3; index++) assert.match(await leads.nth(index).innerText(), /Unverified lead/);
    assert.match(await leads.nth(0).innerText(), /as reported by the cloud computer \(£1\.00 reported\)/);
    assert.match(await leads.nth(0).locator("a").getAttribute("href"), /\/shop-fixture\/p\/B0FIXCT2PK$/);
    assert.match(await leads.nth(1).innerText(), /Page not opened by the cloud computer/);
    assert.match(await leads.nth(2).innerText(), /not shown/);
    assert.equal(await leads.nth(2).locator("a").count(), 0, "an off-site lead has no link");
    assert.doesNotMatch(await panel.innerText(), /evil\.example/);
    assert.match(await job.getByTestId("computer-cleanup").innerText(), /Cloud computer removed/);
    assert.match(await job.getByTestId("computer-verify").innerText(), /Check this page in Shopping/);

    // Only the opened lead goes to Shopping, which reads the page itself: its own title and price, not the reported ones.
    const known = new Set((await sessions()).map(session => session.id));
    const [verified] = await Promise.all([app.waitForResponse(response => response.url().endsWith("/api/computer/verify")), job.getByTestId("computer-verify").click()]);
    const sent = (await verified.json()).results;
    assert.equal(sent.length, 1, "only the opened, on-site lead was sent"); assert.ok(sent[0].ok); assert.match(sent[0].url, /\/shop-fixture\/p\/B0FIXCT2PK$/);
    const offer = app.locator('[data-testid="shopping-offer"][data-item="B0FIXCT2PK"]').first();
    await offer.waitFor({ timeout: 30_000 });
    await snap("c2-verified-in-shopping");
    const text = await app.getByTestId("shopping-session").innerText();
    assert.match(text, /Everyday 100% Cotton Bath Towels, Pack of 2/); assert.match(text, /£9\.50/);
    assert.doesNotMatch(text, /as reported by the cloud computer|£1\.00/);
    assert.equal((await sessions()).filter(session => !known.has(session.id)).length, 1);
    const view = (await api(`/api/computer/job?id=${jobId}`)).json.job;
    assert.ok(!JSON.stringify(view).match(/own_|fx_|chat_/), "no owner reference, provider handle or key in the view");

    // An exact lead is independently confirmed, shown in chat and replayed from the same receipt.
    await app.getByRole("button", { name: /^Chat$/ }).first().click();
    await say("Use a cloud VM to find verified cotton bath towels on Oron Test Shop");
    const verifiedCard = app.getByTestId("chat-computer-job").last();
    await verifiedCard.getByRole("link", { name: /Everyday 100% Cotton Bath Towels, Pack of 2/i }).waitFor({ timeout: 30_000 });
    assert.match(await verifiedCard.innerText(), /£9\.50/);
    const exactId = (await jobs())[0].id;
    const saved = (await api(`/api/computer/job?id=${exactId}`)).json.receipt;
    const replay = (await api("/api/computer/verify-read", { id: exactId })).json.receipt;
    assert.equal(saved.checks[0].state, "verified");
    assert.deepEqual(replay, saved);

    // A second job is cancelled from the panel while it runs.
    await app.getByRole("button", { name: /^Chat$/ }).first().click();
    const count = (await jobs()).length;
    await say("Spin up a sandbox to find slow cotton towels on Oron Test Shop");
    await assert.doesNotReject(async () => { for (let attempt = 0; attempt < 150; attempt++) { if ((await jobs()).length === count + 1) return; await new Promise(resolve => setTimeout(resolve, 200)); } throw new Error("the sandbox phrase started no job"); });
    await openShopping();
    const running = app.locator('[data-testid="computer-job"][data-status="running"]').first();
    await running.waitFor({ timeout: 30_000 }).catch(async error => { throw new Error(`${error.message}\n${JSON.stringify((await jobs())[0])}`); });
    await snap("c3-running");
    await running.getByTestId("computer-cancel").click();
    await app.locator('[data-testid="computer-job"][data-status="cancelled"]').first().waitFor({ timeout: 30_000 });
    const cancelled = app.locator('[data-testid="computer-job"]').first();
    assert.match(await cancelled.getByTestId("computer-cleanup").innerText(), /Cloud computer removed|No cloud computer/);
    assert.equal(await cancelled.getByTestId("computer-verify").count(), 0);
    await snap("c4-cancelled");
    const last = (await jobs())[0];
    assert.equal(last.status, "cancelled"); assert.ok(["released", "none"].includes(last.cleanup.status));

    // A retried native web turn preserves the in-chat handle and cannot dispatch twice.
    const conversation = (await api("/api/conversations", {})).json;
    const requestId = crypto.randomUUID();
    const payload = { conversationId: conversation.id, requestId, message: "Use a cloud VM to find cotton bath towels on Oron Test Shop" };
    const jobCount = (await jobs()).length;
    const first = await api("/api/chat", payload);
    const repeated = await api("/api/chat", payload);
    assert.equal(first.status, 200);
    assert.equal(repeated.status, 200);
    assert.equal(repeated.json.replayed, true);
    assert.match(first.json.reply.computerJobId, /^cj_/);
    assert.equal(repeated.json.reply.computerJobId, first.json.reply.computerJobId);
    assert.equal((await jobs()).length, jobCount + 1);
    assert.equal((await fetch(`${origin}/api/computer/job?id=${first.json.reply.computerJobId}`)).status, 401);
  } finally {
    await context?.close();
    await rm(profileDir, { recursive: true, force: true });
  }
});
