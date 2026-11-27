import assert from "node:assert/strict";
import { mkdtemp, cp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir,homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { createBrowserFixtureServer } from "./browser-fixture-server.mjs";

const require = createRequire(import.meta.url);
let playwright;
try { playwright=require('playwright'); }catch { playwright=require(process.env.ORON_PLAYWRIGHT_MODULE||join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
const { chromium } = playwright;

let origin;
const ownerHeaders = { "content-type": "application/json", "X-Fixture-Owner": "owner" };

const api = async (path, body) => {
  const response = await fetch(`${origin}${path}`, { method: "POST", headers: ownerHeaders, body: JSON.stringify(body) });
  const json = await response.json();
  assert.equal(response.ok, true, `${path}: ${JSON.stringify(json)}`);
  return json;
};
const apiResponse = (path, body) => fetch(`${origin}${path}`, { method: "POST", headers: ownerHeaders, body: JSON.stringify(body) });
const popupInfo = async popup => ({
  deviceId: (await popup.locator("#device").textContent()).replace("Device: ", ""),
  extensionId: new URL(popup.url()).host,
});
const activate = (popup, tabId) => popup.evaluate(async id => new Promise(resolve => chrome.tabs.update(id, { active: true }, resolve)), tabId);
const tabForUrl = (popup, url, excluded = []) => popup.evaluate(async ({ url: target, excluded: omit }) => (await new Promise(resolve => chrome.tabs.query({ url: target }, resolve))).find(tab => !omit.includes(tab.id)).id, { url, excluded });
const inspectionId = async popup => (await popup.locator("#inspection").textContent()).replace("Inspection: ", "");
const approve = (id, operation, fields) => api("/api/browser/approve", { inspectionId: id, operation, fields: fields.map(([fieldId, value]) => ({ id: fieldId, value, evidence: { kind: "owner" } })) });
const runPopupAction = async (popup, selector) => {
  const before = await popup.locator("#status").textContent();
  await popup.locator(selector).click();
  // Polled from the test: the extension page's content security policy refuses injected string waiters.
  for (let attempt = 0; ; attempt++) { const text = await popup.locator("#status").textContent(); if (text !== before && text !== "Working…") break; if (attempt >= 50) throw new Error("The companion status did not change."); await new Promise(resolve => setTimeout(resolve, 100)); }
  return popup.locator("#status").textContent();
};
const inspectFromPopup = async popup => {
  const before = await popup.locator("#inspection").textContent();
  const outcome = await runPopupAction(popup, "#inspect");
  if (!outcome.startsWith("Inspection ")) throw new Error(outcome);
  for (let attempt = 0; ; attempt++) { const text = await popup.locator("#inspection").textContent(); if (text !== before && text.startsWith("Inspection: ")) break; if (attempt >= 300) throw new Error("The inspection did not finish."); await new Promise(resolve => setTimeout(resolve, 100)); }
  return inspectionId(popup);
};

test("MV3 companion pairs, fills native DOM controls, blocks automatic submit, and releases only the owned fixture", { timeout: Number(process.env.ORON_E2E_TIMEOUT_MS)||(process.env.ORON_LIVE_FORM_TEST==='1'?45_000:25_000) }, async () => {
  const extensionDir = await mkdtemp(join(tmpdir(), "oron-companion-extension-"));
  const profileDir = await mkdtemp(join(tmpdir(), "oron-companion-profile-"));
  const fixtureServer = await createBrowserFixtureServer();
  origin = fixtureServer.origin;
  let context;
  try {
    await cp(join(process.cwd(), "browser-companion"), extensionDir, { recursive: true });
    const manifestPath = join(extensionDir, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    // Disposable test package: neither this profile nor the production manifest uses
    // a wildcard host permission. The second exact HTTPS origin is a routed synthetic
    // external form used to prove the DOM path never submits it; this does not prove
    // the toolbar's activeTab permission grant.
    manifest.host_permissions = [`${origin}/*`, "https://example.test/*", "https://mutation.test/*", "https://luma.com/*", "https://www.sevenrooms.com/*", ...["login", "captcha", "payment", "otp", "required-unsupported"].map(host => `https://${host}.test/*`)];
    if(process.env.ORON_LIVE_FORM_TEST==='1')manifest.host_permissions.push('https://httpbin.org/*');
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    context = await chromium.launchPersistentContext(profileDir, { headless: false, args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`] });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const extensionId = new URL(worker.url()).host;
    const formPage = await context.newPage();
    await formPage.goto(`${origin}/browser-fixture`);
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    const { deviceId } = await popupInfo(popup);
    const pairing = await api("/api/browser/pairing", { deviceId, extensionId, label: "Disposable Playwright Chromium" });
    await popup.locator("#code").fill(pairing.code);
    assert.match(await runPopupAction(popup, "#pair"), /paired/i);

    // Find the fixture tab via the extension's privileged API, then make it active before every popup command.
    const fixtureTabId = await tabForUrl(popup, `${origin}/browser-fixture`);
    assert.ok(fixtureTabId, "the owned form tab is available independently of the relay tab");
    await activate(popup, fixtureTabId);
    // B8 read-only observation: the popup can record what the page is without creating an inspection, proposal or grant.
    assert.match(await runPopupAction(popup, "#observe"), /Observed .*Nothing was filled or approved/);
    const observed = await fetch(`${origin}/api/browser/observations`, { headers: ownerHeaders }).then(response => response.json());
    assert.equal(observed.observations.length, 1);
    assert.equal(observed.observations[0].readOnly, true);
    assert.equal(observed.observations[0].url, `${origin}/browser-fixture`);
    assert.ok(observed.observations[0].fieldCount >= 3, "the fixture form fields are counted, not captured");
    const stateBeforeInspect = await fetch(`${origin}/api/browser/state`, { headers: ownerHeaders }).then(response => response.json());
    assert.equal(stateBeforeInspect.inspections.length, 0, "observation never creates an inspection");
    await formPage.evaluate(() => document.querySelector("#fixture").addEventListener("input", () => {
      const form = document.querySelector("#fixture");
      form.requestSubmit();
      void fetch("/unexpected-submit", { method: "POST", body: "must not leave the paused tab" }).catch(() => {});
      navigator.sendBeacon("/unexpected-beacon", "must not leave the paused tab");
      const image=new Image();image.src="/unexpected-image?must-not-leave-paused-tab";
      const socket=new WebSocket(`ws://${location.host}/unexpected-websocket`);socket.onerror=()=>{};
    }));
    const firstInspection = await inspectFromPopup(popup);
    assert.ok(firstInspection);
    const descriptors = await formPage.evaluate(() => [...document.querySelectorAll("[data-oron-field-id]")].map(element => ({ id: element.dataset.oronFieldId, name: element.name })));
    const byName = Object.fromEntries(descriptors.map(field => [field.name, field.id]));
    await approve(firstInspection, "browser.form.fill", [[byName.name, "Ada Lovelace"], [byName.email, "ada@example.test"], [byName.message, "Native setter proof"]]);
    // Killing the real extension worker before the owner grant is applied verifies that
    // only the session-persisted inspection binding is restored; no values are stored.
    const cdp = await context.newCDPSession(popup);
    const targets = await cdp.send("Target.getTargets");
    const workerTarget = targets.targetInfos.find(target => target.type === "service_worker" && target.url.startsWith(`chrome-extension://${extensionId}/`));
    assert.ok(workerTarget, "extension service worker target is available");
    await cdp.send("Target.closeTarget", { targetId: workerTarget.targetId });
    await popup.waitForTimeout(100);
    await activate(popup, fixtureTabId);
    await runPopupAction(popup, "#refresh");
    await popup.locator("#grant").selectOption({ index: 1 });
    assert.match(await runPopupAction(popup, "#apply"), /filled/i);
    await formPage.waitForTimeout(250);
    assert.equal(formPage.url(), `${origin}/browser-fixture`);
    assert.deepEqual(await formPage.locator("#fixture").evaluate(form => [form.elements.name.value, form.elements.email.value, form.elements.message.value]), ["Ada Lovelace", "ada@example.test", "Native setter proof"]);
    assert.equal(fixtureServer.stats.requests.filter(request => ["/unexpected-submit", "/unexpected-beacon", "/unexpected-image", "/unexpected-websocket"].includes(request.path)).length, 0);

    // Claimed grants are consumed. Running the same chosen grant cannot replay fields.
    await activate(popup, fixtureTabId);
    await runPopupAction(popup, "#apply");
    assert.match(await popup.locator("#status").textContent(), /claim|grant|consum|already|cannot/i);

    // Navigation makes an otherwise reviewed grant stale; the companion checks it again
    // in the real document and returns a failed receipt instead of changing the new page.
    const stalePage = await context.newPage();
    await stalePage.goto(`${origin}/browser-fixture`);
    const staleTabId = await tabForUrl(popup, `${origin}/browser-fixture*`, [fixtureTabId]);
    await activate(popup, staleTabId);
    const staleInspection = await inspectFromPopup(popup);
    const staleDescriptors = await stalePage.evaluate(() => [...document.querySelectorAll("[data-oron-field-id]")].map(element => ({ id: element.dataset.oronFieldId, name: element.name })));
    const staleByName = Object.fromEntries(staleDescriptors.map(field => [field.name, field.id]));
    await approve(staleInspection, "browser.form.fill", [[staleByName.name, "Stale document"]]);
    await stalePage.reload();
    await activate(popup, staleTabId);
    await runPopupAction(popup, "#refresh");
    await popup.locator("#grant").selectOption({ index: 1 });
    await runPopupAction(popup, "#apply");
    assert.equal(stalePage.url(), `${origin}/browser-fixture`);
    assert.match(await popup.locator("#status").textContent(), /navigated|no longer|changed|review at least/i);

    // An expired review is rejected by the device claim endpoint and never reaches DOM fill.
    const expiryPage = await context.newPage();
    await expiryPage.goto(`${origin}/browser-fixture`);
    const expiryTabId = await tabForUrl(popup, `${origin}/browser-fixture*`, [fixtureTabId, staleTabId]);
    await activate(popup, expiryTabId);
    const expiryInspection = await inspectFromPopup(popup);
    const expiryDescriptors = await expiryPage.evaluate(() => [...document.querySelectorAll("[data-oron-field-id]")].map(element => ({ id: element.dataset.oronFieldId, name: element.name })));
    const expiryByName = Object.fromEntries(expiryDescriptors.map(field => [field.name, field.id]));
    const expiring = await approve(expiryInspection, "browser.form.fill", [[expiryByName.name, "Expired review"]]);
    fixtureServer.sqlite.prepare("UPDATE records SET data=json_set(data, '$.expiresAt', 0) WHERE kind='browser-grant' AND id=?").run(expiring.id);
    await runPopupAction(popup, "#refresh");
    assert.equal(await popup.locator("#grant option").count(), 1);

    // The temporary test package grants this exact routed HTTPS fixture host. This
    // proves DOM behavior only; it does not substitute for a toolbar activeTab grant.
    const externalHtml = '<!doctype html><form id="external" method="post" action="https://example.test/submit"><label>Name<input name="name"></label><label>Email<input type="email" name="email"></label><label>Plan<select name="plan"><option value="basic">Basic</option><option value="pro">Pro</option></select></label><label>Vegetarian meal<input type="checkbox" name="vegetarian"></label><label>I agree to the terms<input type="checkbox" name="terms"></label><input type="file" name="upload"><input type="hidden" name="hidden" value="keep"><input name="api_credential" value="not-a-card"><button>Submit</button></form>';
    const externalPage = await context.newPage();
    await externalPage.route("https://example.test/**", route => route.fulfill({ contentType: "text/html", body: externalHtml }));
    await externalPage.goto("https://example.test/form");
    const externalTabId = await tabForUrl(popup, "https://example.test/*");
    await activate(popup, externalTabId);
    const externalInspection = await inspectFromPopup(popup);
    const externalDescriptors = await externalPage.evaluate(() => [...document.querySelectorAll("[data-oron-field-id]")].map(element => ({ id: element.dataset.oronFieldId, name: element.name })));
    const externalByName = Object.fromEntries(externalDescriptors.map(field => [field.name, field.id]));
    // A terms box can be inspected but never approved for fill, even with an explicit owner value.
    const termsRefused = await apiResponse("/api/browser/approve", { inspectionId: externalInspection, operation: "browser.form.fill", fields: [{ id: externalByName.terms, value: "true", evidence: { kind: "owner" } }] });
    assert.equal(termsRefused.status, 403, await termsRefused.clone().text());
    await approve(externalInspection, "browser.form.fill", [[externalByName.name, "External proof"], [externalByName.email, "external@example.test"], [externalByName.plan, "pro"], [externalByName.vegetarian, "true"]]);
    await activate(popup, externalTabId);
    await runPopupAction(popup, "#refresh");
    await popup.locator("#grant").selectOption({ index: 1 });
    assert.match(await runPopupAction(popup, "#apply"), /filled/i);
    assert.equal(externalPage.url(), "https://example.test/form");
    assert.deepEqual(await externalPage.locator("#external").evaluate(form => [form.elements.name.value, form.elements.email.value, form.elements.plan.value, form.elements.vegetarian.checked, form.elements.upload.files.length, form.elements.hidden.value, form.elements.api_credential.value]), ["External proof", "external@example.test", "pro", true, 0, "keep", "not-a-card"]);

    // External handoff. The filled tab is a locked preview: the owner's own click on the page's button sends
    // nothing. The owner finishes in a fresh tab opened from the popup, where the companion fills nothing and
    // the page's own submit works.
    assert.match(await popup.locator("#status").textContent(), /locked preview\. This tab cannot submit or load anything\. To send the form, open a fresh tab and enter the values yourself/);
    assert.equal(await popup.locator("#handoff").isHidden(), false);
    assert.equal(await popup.locator("#submit").isHidden(), true);
    let lockedPosts = 0; const handoffPosts = [];
    await externalPage.route("https://example.test/submit", route => { lockedPosts++; return route.fulfill({ contentType: "text/html", body: "sent" }); });
    await context.route("https://example.test/**", route => {
      if (route.request().method() === "POST") { handoffPosts.push(route.request().postData() || ""); return route.fulfill({ contentType: "text/html", body: "<!doctype html><p id=received>received</p>" }); }
      return route.fulfill({ contentType: "text/html", body: externalHtml });
    });
    await externalPage.locator("#external button").click();
    await externalPage.evaluate(() => { document.querySelector("#external").requestSubmit(); try { document.querySelector("#external").submit(); } catch { /* guarded */ } });
    await externalPage.waitForTimeout(500);
    assert.equal(externalPage.url(), "https://example.test/form", "the locked preview tab does not navigate on the owner's click");
    assert.equal(lockedPosts, 0, "the locked preview tab sends nothing, including on the owner's own click");
    const freshPromise = context.waitForEvent("page");
    assert.match(await runPopupAction(popup, "#handoff"), /Opened the form in a fresh tab\. Nothing is filled there/);
    const freshPage = await freshPromise;
    await freshPage.waitForLoadState("domcontentloaded");
    // The tab the companion opened is a different tab, pointed at exactly the inspected address.
    const freshTab = await popup.evaluate(async omit => (await new Promise(resolve => chrome.tabs.query({ active: true, lastFocusedWindow: true }, resolve))).filter(tab => !omit.includes(tab.id)).map(tab => ({ id: tab.id, url: tab.pendingUrl || tab.url }))[0], [externalTabId]);
    assert.equal(freshTab.url, "https://example.test/form");
    // example.test is synthetic: a tab opened by the extension can start loading before the test's routing
    // attaches, so load the same address again under routing. No companion action runs in this tab.
    if (freshPage.url() !== "https://example.test/form") await freshPage.goto("https://example.test/form");
    assert.deepEqual(await freshPage.locator("#external").evaluate(form => [form.elements.name.value, form.elements.email.value, Boolean(window.__oronSubmitGuard)]), ["", "", false], "the fresh tab is not filled or guarded by the companion");
    // The owner types the copy-ready reviewed values and presses the page's own button.
    await freshPage.locator('[name="name"]').fill("External proof");
    await freshPage.locator('[name="email"]').fill("external@example.test");
    await freshPage.locator('[name="plan"]').selectOption("pro");
    await Promise.all([freshPage.waitForURL("https://example.test/submit"), freshPage.locator("#external button").click()]);
    assert.equal(await freshPage.locator("#received").textContent(), "received");
    assert.equal(handoffPosts.length, 1);
    assert.match(handoffPosts[0], /name=External\+proof&email=external%40example\.test&plan=pro/);
    assert.equal(lockedPosts, 0);
    await freshPage.close();
    await context.unroute("https://example.test/**");
    // Read-only table times on a venue page: the companion reads what the page shows and changes nothing.
    const venueHtml = '<!doctype html><h1>Blue Heron</h1><form id="search" method="post" action="https://example.test/venue-submit"><label>Location<select name="location"><option>Leeds</option><option selected>Sheffield</option></select></label><label>Date<input type="date" name="date" value="2026-12-04"></label><label>Guests<select name="guests"><option>2</option><option selected>4</option></select></label><button type="button" class="slot">7:00 pm</button><button type="button" class="slot">19:30</button><button type="button" class="slot" disabled>20:15</button><button type="button" class="slot" style="display:none">21:00</button><button id="reserve">Reserve</button></form><script>window.__events=0;for(const type of ["click","input","change","submit","focus"])document.addEventListener(type,()=>{window.__events++},true);</script>';
    const venuePage = await context.newPage();
    let venueWrites = 0;
    await venuePage.route("https://example.test/**", route => { if (route.request().method() !== "GET") venueWrites++; return route.fulfill({ contentType: "text/html", body: venueHtml }); });
    await venuePage.goto("https://example.test/venue");
    const venueBefore = await venuePage.content();
    await activate(popup, await tabForUrl(popup, "https://example.test/venue"));
    assert.match(await runPopupAction(popup, "#availability"), /Read 2 time\(s\) for 4 on 2026-12-04 at Sheffield: 19:00, 19:30\. Nothing was changed or booked/);
    assert.equal(await venuePage.evaluate(() => window.__events), 0, "reading dispatches no page events");
    assert.equal(await venuePage.content(), venueBefore, "reading leaves the page unchanged");
    assert.equal(venuePage.url(), "https://example.test/venue"); assert.equal(venueWrites, 0);
    const readings = (await (await fetch(`${origin}/api/browser/availability`, { headers: ownerHeaders })).json()).readings;
    assert.deepEqual([readings[0].url, readings[0].venue, readings[0].branch, readings[0].date, readings[0].partySize, readings[0].slots], ["https://example.test/venue", "Blue Heron", "Sheffield", "2026-12-04", 4, ["19:00", "19:30"]]);
    assert.equal(readings[0].soldOut, false);
    // A page with no readable times is not reported as full unless it says so in words.
    await venuePage.evaluate(() => { for (const slot of document.querySelectorAll(".slot")) slot.remove(); });
    assert.match(await runPopupAction(popup, "#availability"), /Couldn't find any times on this page\. That does not mean it is full/);
    await venuePage.evaluate(() => { const note = document.createElement("p"); note.textContent = "Sorry, we are fully booked for this date."; document.body.append(note); });
    assert.match(await runPopupAction(popup, "#availability"), /The page says it has no tables for 4 on 2026-12-04/);
    await venuePage.close();
    // SevenRooms-shaped venue page, served by this test (no request reaches SevenRooms): guests, date and times are
    // buttons. Only the selected day's grid is read, with the year from the address; other dates are ignored.
    const slotButtons = times => times.map(time => `<button type="button" data-test="reservation-timeslot-button-${time}" data-time="${time}"><span data-test="time-slot-label">${time}</span><span data-test="time-slot-description">Dinner</span></button>`).join("");
    const sevenHtml = `<!doctype html><h1 data-test="reservation-widget-title">Blue Heron Harbour Row - Reservations</h1><div role="search" aria-label="Search for reservations"><button aria-controls="search-pill-guest-popover"><p>Guests</p><span>2 Guests</span></button><button aria-controls="search-pill-date-popover"><p>Date</p><span>26 Nov</span></button><button aria-controls="search-pill-time-popover"><p>Time</p><span>All Times</span></button></div><div data-test="reservation-availability-grid-primary">${slotButtons(["16:45", "21:30"])}</div><div data-test="other-reservation-availability"><p>Other dates with availability</p><button type="button" data-time="17:00">17:00</button></div><p data-test="venue-information-name">Blue Heron Harbour Row</p><script>window.__events=0;for(const type of ["click","input","change","submit","focus","keydown"])addEventListener(type,()=>window.__events++,true)</script>`;
    const sevenPage = await context.newPage();
    let sevenWrites = 0;
    await sevenPage.route("https://www.sevenrooms.com/**", route => { if (route.request().method() !== "GET") sevenWrites++; return route.request().method() === "GET" ? route.fulfill({ contentType: "text/html", body: sevenHtml }) : route.abort(); });
    const sevenUrl = "https://www.sevenrooms.com/explore/blueheronharbourrow/reservations/create/search/";
    await sevenPage.goto(`${sevenUrl}?date=2026-11-26`);
    await activate(popup, await tabForUrl(popup, "https://www.sevenrooms.com/*"));
    assert.match(await runPopupAction(popup, "#availability"), /Read 2 time\(s\) for 2 on 2026-11-26 at Blue Heron Harbour Row: 16:45, 21:30\. Nothing was changed or booked/);
    assert.equal(await sevenPage.evaluate(() => window.__events), 0); assert.equal(sevenWrites, 0);
    const sevenRead = (await (await fetch(`${origin}/api/browser/availability`, { headers: ownerHeaders })).json()).readings[0];
    assert.deepEqual([sevenRead.url, sevenRead.provider, sevenRead.venue, sevenRead.branch, sevenRead.date, sevenRead.partySize, sevenRead.slots], [sevenUrl, "sevenrooms", "Blue Heron Harbour Row", "Blue Heron Harbour Row", "2026-11-26", 2, ["16:45", "21:30"]]);
    // An address date that disagrees with the day the widget shows gives no date, so nothing can be matched.
    await sevenPage.goto(`${sevenUrl}?date=2027-11-27`);
    assert.doesNotMatch(await runPopupAction(popup, "#availability"), /Read 2 time/);
    await sevenPage.close();
    const externalSubmitPage = await context.newPage();
    await externalSubmitPage.route("https://example.test/**", route => route.fulfill({ contentType: "text/html", body: externalHtml }));
    await externalSubmitPage.goto("https://example.test/form");
    const externalSubmitTabId = await tabForUrl(popup, "https://example.test/*", [externalTabId]);
    await activate(popup, externalSubmitTabId);
    const externalSubmitInspection = await inspectFromPopup(popup);
    const externalSubmitDescriptors = await externalSubmitPage.evaluate(() => [...document.querySelectorAll("[data-oron-field-id]")].map(element => ({ id: element.dataset.oronFieldId, name: element.name })));
    const externalSubmitByName = Object.fromEntries(externalSubmitDescriptors.map(field => [field.name, field.id]));
    const externalResponse = await apiResponse("/api/browser/approve", { inspectionId: externalSubmitInspection, operation: "browser.form.submit_owned", fields: [{ id: externalSubmitByName.name, value: "Never submitted", evidence: { kind: "owner" } }] });
    assert.equal(externalResponse.status, 403);

    // Sign-in, payment, one-time code, captcha and required controls Oron cannot review: each is reported by the
    // inspection, no grant can be made for the page, and nothing on it is changed.
    const blocked = {
      login: '<label>Password<input type="password" name="pw"></label>',
      payment: '<label>Card number<input name="number" autocomplete="cc-number"></label>',
      otp: '<label>Code<input name="code" autocomplete="one-time-code"></label>',
      captcha: '<div class="g-recaptcha" data-sitekey="synthetic"></div>',
      required_unsupported: '<label>CV<input type="file" name="cv" required></label><label>Guests<input type="number" name="guests" required></label><div role="combobox" aria-required="true" aria-label="Profession" style="width:80px;height:20px"></div>',
    };
    let blockedTabs = [];
    for (const [kind, extra] of Object.entries(blocked)) {
      const host = `${kind.replace("_", "-")}.test`, page = await context.newPage();
      await page.route(`https://${host}/**`, route => route.request().method() === "GET" ? route.fulfill({ contentType: "text/html", body: `<!doctype html><form id="blocked" method="post" action="https://${host}/submit"><label>Name<input name="name"></label><label>Phone<input type="tel" name="phone" required></label><label>LinkedIn<input type="url" name="linkedin" aria-required="true"></label>${extra}<button>Register</button></form>` }) : route.abort());
      await page.goto(`https://${host}/form`);
      const tabId = await tabForUrl(popup, `https://${host}/*`); blockedTabs.push(tabId);
      await activate(popup, tabId);
      const inspectionId = await inspectFromPopup(popup);
      const state = await (await fetch(`${origin}/api/browser/state`, { headers: ownerHeaders })).json();
      const snapshot = state.inspections.find(item => item.id === inspectionId).snapshot;
      assert.deepEqual([...new Set(snapshot.blockers.map(item => item.kind))], [kind]);
      if (kind === "required_unsupported") assert.deepEqual(snapshot.blockers.map(item => item.label), ["CV", "Guests", "Profession"]);
      assert.deepEqual(snapshot.fields.map(field => [field.name, field.required === true]), [["name", false], ["phone", true], ["linkedin", true]]);
      const ids = Object.fromEntries((await page.evaluate(() => [...document.querySelectorAll("[data-oron-field-id]")].map(element => [element.name, element.dataset.oronFieldId]))));
      const refused = await apiResponse("/api/browser/approve", { inspectionId, operation: "browser.form.fill", fields: [{ id: ids.name, value: "Never written", evidence: { kind: "owner" } }] });
      assert.equal(refused.status, 409, `${kind}: ${await refused.clone().text()}`);
      assert.equal(await page.locator("[name=name]").inputValue(), ""); assert.equal(page.url(), `https://${host}/form`);
      await page.close();
    }

    // Luma-shaped event page, served by this test for luma.com (no request reaches Luma): no form until the owner opens
    // the Request to Join dialog, React-controlled inputs, a phone field labelled only by its wrapper, and a script-built menu.
    const lumaData = JSON.stringify({ props: { pageProps: { initialData: { data: { registration_questions: [{ label: "What is your LinkedIn profile?", question_type: "linkedin" }, { label: "Would you like to share a demo at this event?", question_type: "dropdown", options: ["Yes", "No"] }] } } } } });
    const lumaHtml = `<!doctype html><h1>Synthetic event</h1><button id="join">Request to Join</button><script id="__NEXT_DATA__" type="application/json">${lumaData}</script><script>
      const controlled = input => { let state = ""; const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value");
        Object.defineProperty(input, "value", { configurable: true, get: () => own.get.call(input), set: value => own.set.call(input, state === value ? value : state) });
        input.addEventListener("input", () => { state = own.get.call(input); input.dataset.state = state; }); };
      document.querySelector("#join").onclick = () => { const host = document.createElement("div");
        host.innerHTML = '<div role="dialog" aria-modal="true"><form action="#"><label for="n">Name *</label><input id="n" name="name" required><label for="e">Email *</label><input id="e" type="email" name="email" required><div class="w"><label>Phone Number</label><div><input type="tel" autocomplete="tel"></div></div><label for="l">What is your LinkedIn profile? *</label><input id="l" type="text" aria-required="true"><label for="d"><div>Would you like to share a demo at this event?&nbsp;*</div></label><input id="d" type="text" role="combobox" aria-haspopup="listbox" aria-autocomplete="list" aria-required="true" autocomplete="off" placeholder="Select an option"><label for="t">Describe your demo</label><textarea id="t"></textarea><button type="submit">Request to Join</button></form></div>';
        document.body.append(host); host.querySelectorAll("input:not([role]), textarea").forEach(controlled); };
    </script>`;
    const lumaPage = await context.newPage(); let lumaWrites = 0;
    await lumaPage.route("https://luma.com/**", route => { if (route.request().method() !== "GET") lumaWrites++; return route.request().method() === "GET" ? route.fulfill({ contentType: "text/html", body: lumaHtml }) : route.abort(); });
    await lumaPage.goto("https://luma.com/synthetic");
    const lumaTabId = await tabForUrl(popup, "https://luma.com/*");
    await activate(popup, lumaTabId);
    // The page script's own error reaches the popup, not the old "at most 30 fields" message.
    assert.equal(await runPopupAction(popup, "#inspect"), "No supported visible form was found in this tab.");
    await lumaPage.locator("#join").click();
    await activate(popup, lumaTabId);
    const lumaInspection = await inspectFromPopup(popup);
    const lumaState = await (await fetch(`${origin}/api/browser/state`, { headers: ownerHeaders })).json();
    const lumaSnapshot = lumaState.inspections.find(item => item.id === lumaInspection).snapshot;
    assert.deepEqual(lumaSnapshot.fields.map(field => [field.label, field.type, field.required === true, field.manual === true]), [["Name *", "text", true, false], ["Email *", "email", true, false], ["Phone Number", "tel", false, false], ["What is your LinkedIn profile? *", "text", true, false], ["Would you like to share a demo at this event? *", "select", true, true], ["Describe your demo", "textarea", false, false]]);
    assert.deepEqual(lumaSnapshot.fields[4].options, [{ value: "Yes", label: "Yes" }, { value: "No", label: "No" }]);
    assert.equal(lumaSnapshot.blockers, undefined);
    const lumaIds = lumaSnapshot.fields.map(field => field.id);
    // The menu is the owner's choice on the page: approval for it is refused, the rest is approved without it.
    const menuRefused = await apiResponse("/api/browser/approve", { inspectionId: lumaInspection, operation: "browser.form.fill", fields: [{ id: lumaIds[4], value: "No", evidence: { kind: "owner" } }] });
    assert.equal(menuRefused.status, 403);
    await approve(lumaInspection, "browser.form.fill", [[lumaIds[0], "Ada Lovelace"], [lumaIds[2], "+44 20 7946 0000"], [lumaIds[5], "A short line"]]);
    await activate(popup, lumaTabId);
    await runPopupAction(popup, "#refresh");
    await popup.locator("#grant").selectOption({ index: 1 });
    assert.match(await runPopupAction(popup, "#apply"), /fill|preview|locked/i);
    // Controlled inputs kept the values (their own state saw the input event), the menu and unapproved fields are untouched, nothing was sent.
    assert.deepEqual(await lumaPage.evaluate(() => [...document.querySelectorAll("form input, form textarea")].map(element => [element.value, element.dataset.state || ""])), [["Ada Lovelace", "Ada Lovelace"], ["", ""], ["+44 20 7946 0000", "+44 20 7946 0000"], ["", ""], ["", ""], ["A short line", "A short line"]]);
    assert.equal(lumaWrites, 0); assert.equal(lumaPage.url(), "https://luma.com/synthetic");
    // A second open dialog with fields is ambiguous and refused.
    await lumaPage.evaluate(() => { const extra = document.createElement("div"); extra.setAttribute("role", "dialog"); extra.innerHTML = '<form><label>Code<input name="code"></label></form>'; document.body.append(extra); });
    await activate(popup, lumaTabId);
    assert.match(await runPopupAction(popup, "#inspect"), /More than one open dialog/);
    await lumaPage.close();

    // Replacing a reviewed control with a password field that reuses its ID, and moving
    // another reviewed control outside the form, prevents claim/fill before any value
    // reaches either the replacement or unsafe controls.
    const mutationPage = await context.newPage();
    await mutationPage.route("https://mutation.test/**", route => route.fulfill({ contentType: "text/html", body: externalHtml.replaceAll("example.test", "mutation.test") }));
    await mutationPage.goto("https://mutation.test/form");
    const mutationTabId = await tabForUrl(popup, "https://mutation.test/*");
    await activate(popup, mutationTabId);
    const mutationInspection = await inspectFromPopup(popup);
    const mutationDescriptors = await mutationPage.evaluate(() => [...document.querySelectorAll("[data-oron-field-id]")].map(element => ({ id: element.dataset.oronFieldId, name: element.name })));
    const mutationByName = Object.fromEntries(mutationDescriptors.map(field => [field.name, field.id]));
    await approve(mutationInspection, "browser.form.fill", [[mutationByName.name, "Must never leak"], [mutationByName.plan, "pro"]]);
    await mutationPage.evaluate(() => {
      const form = document.querySelector("#external"), name = form.elements.name, replacement = document.createElement("input");
      replacement.type = "password"; replacement.name = "name"; replacement.dataset.oronFieldId = name.dataset.oronFieldId; name.replaceWith(replacement);
      document.body.append(form.elements.plan);
    });
    await activate(popup, mutationTabId);
    await runPopupAction(popup, "#refresh");
    await popup.locator("#grant").selectOption({ index: 1 });
    await runPopupAction(popup, "#apply");
    assert.match(await popup.locator("#status").textContent(), /schema changed|inspect and review|unsafe/i);
    assert.deepEqual(await mutationPage.locator("#external").evaluate(form => [form.elements.name.value, form.elements.hidden.value, form.elements.api_credential.value, form.elements.upload.files.length]), ["", "keep", "not-a-card", 0]);
    if(process.env.ORON_LIVE_FORM_TEST==='1'){
      const livePage=await context.newPage();let externalPosts=0;
      await livePage.route('https://httpbin.org/**',route=>{if(route.request().method()==='POST'){externalPosts++;return route.abort();}return route.continue();});
      await livePage.goto('https://httpbin.org/forms/post');
      const liveTabId=await tabForUrl(popup,'https://httpbin.org/*');await activate(popup,liveTabId);
      const liveInspection=await inspectFromPopup(popup);
      const controls=await livePage.evaluate(()=>[...document.querySelectorAll('[data-oron-field-id]')].map(element=>({id:element.dataset.oronFieldId,name:element.name})));
      const ids=Object.fromEntries(controls.map(control=>[control.name,control.id]));assert.ok(ids.custname&&ids.custemail);
      await approve(liveInspection,'browser.form.fill',[[ids.custname,'Oron synthetic visitor'],[ids.custemail,'oron-fixture@example.invalid']]);
      await runPopupAction(popup,'#refresh');await popup.locator('#grant').selectOption({index:1});
      assert.match(await runPopupAction(popup,'#apply'),/filled/i);
      assert.equal(await livePage.locator('[name=custname]').inputValue(),'Oron synthetic visitor');
      assert.equal(await livePage.locator('[name=custemail]').inputValue(),'oron-fixture@example.invalid');
      assert.equal(externalPosts,0,'a real HTTPS form is filled without any submission attempt');
      assert.equal(livePage.url(),'https://httpbin.org/forms/post');
      await livePage.screenshot({path:join(tmpdir(),'oron-httpbin-fill-20261024.png'),fullPage:true});
    }
    // Reinspect for the separately reviewed owned fixture submission. It is still paused after fill.
    const ownedPage = await context.newPage();
    await ownedPage.goto(`${origin}/browser-fixture`);
    const ownedTabId = await tabForUrl(popup, `${origin}/browser-fixture*`, [fixtureTabId, staleTabId, expiryTabId]);
    await activate(popup, ownedTabId);
    const ownedInspection = await inspectFromPopup(popup);
    const ownedDescriptors = await ownedPage.evaluate(() => [...document.querySelectorAll("[data-oron-field-id]")].map(element => ({ id: element.dataset.oronFieldId, name: element.name })));
    const ownedByName = Object.fromEntries(ownedDescriptors.map(field => [field.name, field.id]));
    await approve(ownedInspection, "browser.form.submit_owned", [[ownedByName.name, "Grace Hopper"], [ownedByName.email, "grace@example.test"], [ownedByName.message, "Owned fixture submit"]]);
    await activate(popup, ownedTabId);
    await runPopupAction(popup, "#refresh");
    await popup.locator("#grant").selectOption({ index: 1 });
    await runPopupAction(popup, "#apply");
    assert.equal(ownedPage.url(), `${origin}/browser-fixture`);
    await runPopupAction(popup, "#submit");
    await ownedPage.waitForURL(/\/api\/browser\/fixture-submit|browser-fixture\?submitted/, { timeout: 10_000 });
  } finally {
    await context?.close();
    await fixtureServer.close();
    await rm(extensionDir, { recursive: true, force: true });
    await rm(profileDir, { recursive: true, force: true });
  }
});
