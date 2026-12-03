// Local Chromium check of the hand-off files the E2B adapter writes into a VM: the three rule sets of the request gate,
// switching between them, and the product-page projection with the Temu store profile.
// It runs the real extension and the real cdp.py against a real browser and a local HTTPS stand-in for a shop.
// It is not an E2B run and not Temu: no cloud VM, stream, VM network policy, account or real store is involved.
// Run: node --experimental-strip-types tests/computer-handoff-gate.e2e.mjs
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { CDP_SCRIPT, GATE_CONTROL, GATE_ID, GATE_WORKER, gateManifest, gateRules, windowRules } from '../../computer-executor/vm-files.ts';
import { gateVerified } from '../../computer-executor/e2b-provider.ts';
import { readProjection } from '../lib/oron/computer/handoff.ts';
import { MERCHANTS } from '../browser-companion/shopping.mjs';

const require = createRequire(import.meta.url);
let playwright; try { playwright = require('playwright'); } catch { playwright = require(process.env.ORON_PLAYWRIGHT_MODULE || join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
const { chromium } = playwright;
const dir = mkdtempSync(join(tmpdir(), 'oron-handoff-gate-')), seen = [];
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=shop.example'], { stdio: 'ignore' });
// A signed-in item page in the shape the Temu profile reads. In DOM order: a lower finance price, another item's lower price,
// a hidden price of an unselected option, the crossed-out price, then the selected option's payable price. Account text sits beside delivery.
const product = (payable) => `<!doctype html><title>Item</title><body style="margin:0"><main>
<div class="header-account">Hi Jane Doe, jane@example.com</div>
<div class="installmentBox"><span class="curPrice">£2.99</span> x 3 with Klarna</div>
<div class="recommendList"><a href="/x-g-222222.html"><h3>Other towel</h3><span class="curPrice">£1.00</span></a></div>
<h1>Cotton Bath Towel 2 Pack</h1>
<span class="curPrice" style="display:none">£6.49</span>
<span class="linePrice" style="text-decoration:line-through">£19.99</span>
${payable}
<div role="radiogroup" aria-label="Colour"><button role="radio" aria-checked="false">Grey</button><button role="radio" aria-checked="true">White</button></div>
<div class="stockTip">In stock</div>
<div class="shippingInfo">Free delivery<span> Deliver to Jane Doe, 1 High Street, SW1A 1AA</span></div>
<div>Minimum order value £10.00</div>
</main>`;
const PAGES = {
  '/towel-g-111111.html': product('<span class="curPrice">£8.99</span>'),
  '/twoprices-g-333333.html': product('<span class="curPrice">£8.99</span> <span class="curPrice">£9.49</span>'),
  '/': '<!doctype html><title>Shop</title><a href="/towel-g-111111.html">Towel</a>',
};
const server = createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
  seen.push(`${req.method} ${req.headers.host}${req.url}`);
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'access-control-allow-origin': '*' }); res.end(PAGES[req.url] ?? 'ok');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port, ORIGIN = 'https://shop.example', ASSETS = ['cdn.shop.example'], SIGN_IN = ['login.example'], CHECKOUT = ['login.example', 'pay.example'];
mkdirSync(join(dir, 'gate'));
writeFileSync(join(dir, 'gate/manifest.json'), gateManifest(true)); writeFileSync(join(dir, 'gate/rules.json'), gateRules(ORIGIN, ASSETS)); writeFileSync(join(dir, 'gate/gate.js'), GATE_WORKER); writeFileSync(join(dir, 'gate/control.html'), GATE_CONTROL);
writeFileSync(join(dir, 'gate/sign_in.json'), windowRules(ORIGIN, ASSETS, SIGN_IN)); writeFileSync(join(dir, 'gate/checkout.json'), windowRules(ORIGIN, ASSETS, CHECKOUT));
writeFileSync(join(dir, 'profile.json'), JSON.stringify({ slots: MERCHANTS.find(merchant => merchant.id === 'temu').slots }));
writeFileSync(join(dir, 'start-url.txt'), `${ORIGIN}/`); writeFileSync(join(dir, 'cdp.py'), CDP_SCRIPT);
const hosts = ['shop.example', 'cdn.shop.example', 'login.example', 'pay.example', 'evil.example', 'gate-probe.invalid'].map(host => `MAP ${host} 127.0.0.1:${port}`).join(', ');
const chrome = spawn(chromium.executablePath(), ['--headless=new', '--no-sandbox', '--kiosk', '--no-first-run', `--user-data-dir=${join(dir, 'profile')}`, '--remote-debugging-port=9222', '--remote-debugging-address=127.0.0.1',
  '--disable-features=DisableLoadExtensionCommandLineSwitch', `--load-extension=${join(dir, 'gate')}`, '--window-size=1024,768', '--ignore-certificate-errors', `--host-resolver-rules=${hosts}`, 'about:blank'], { stdio: 'ignore' });
const cdp = (...args) => JSON.parse(execFileSync('python3', [join(dir, 'cdp.py'), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = {};
try {
  assert.ok(gateVerified(cdp('gatecheck', ORIGIN)), 'read-only gate verified with the hand-off rule sets installed but off');
  // Not execFileSync: navigate waits for the page, and the page is served by this process.
  await new Promise((resolve, reject) => execFile('python3', [join(dir, 'cdp.py'), 'navigate', join(dir, 'start-url.txt')], error => error ? reject(error) : resolve()));
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222'), page = browser.contexts()[0].pages()[0];
  // What a page in the browser can reach under the rule set in force: a write to the store, the sign-in host, the payment host, another site.
  const reach = async () => { await page.goto(`${ORIGIN}/`).catch(() => undefined); return page.evaluate(async () => { const tryFetch = (url, init) => fetch(url, { mode: 'no-cors', ...init }).then(() => true, () => false); return { storeWrite: await tryFetch('/session', { method: 'POST', body: 'x' }), signIn: await tryFetch('https://login.example/auth', { method: 'POST', body: 'x' }), pay: await tryFetch('https://pay.example/frame'), other: await tryFetch('https://evil.example/x') }; }); };
  out.readOnly = await reach();
  assert.deepEqual(out.readOnly, { storeWrite: false, signIn: false, pay: false, other: false });
  out.signInSets = cdp('gatemode', 'sign_in').sets; out.signIn = await reach();
  assert.deepEqual(out.signInSets, ['sign_in']); assert.deepEqual(out.signIn, { storeWrite: true, signIn: true, pay: false, other: false });
  out.checkoutSets = cdp('gatemode', 'checkout').sets; out.checkout = await reach();
  assert.deepEqual(out.checkoutSets, ['checkout']); assert.deepEqual(out.checkout, { storeWrite: true, signIn: true, pay: true, other: false });
  // Back to read-only: the same readiness proof as at start, then the same refusals as before the window.
  out.restoredSets = cdp('gatemode', 'gate').sets;
  assert.deepEqual(out.restoredSets, ['gate']); assert.ok(gateVerified(cdp('gatecheck', ORIGIN)), 'read-only gate verified again after the windows');
  const before = seen.length; out.restored = await reach();
  assert.deepEqual(out.restored, { storeWrite: false, signIn: false, pay: false, other: false });
  assert.deepEqual(seen.slice(before).filter(line => !line.startsWith('GET shop.example/')), [], 'after restoring, only reads of the store leave the browser');
  assert.ok(!seen.some(line => /evil\.example|gate-probe/.test(line)), 'no request reached another site in any mode');
  assert.throws(() => cdp('gatemode', 'off'), 'only the three named rule sets exist');

  // Chrome may stop the extension's worker during a long owner window (seen on a live E2B desktop: the return to read-only found no worker).
  // Here the worker is stopped by force while a window rule set is in force. The switch back and its proof must still work, through
  // the extension's own control page, and leave exactly the one store page open.
  const CONTROL = `chrome-extension://${GATE_ID}/control.html`;
  const targets = async kind => (await (await fetch('http://127.0.0.1:9222/json')).json()).filter(target => target.type === kind);
  const stopWorker = async () => {
    const session = await browser.newBrowserCDPSession();
    for (const worker of await targets('service_worker')) { assert.equal(worker.url, `chrome-extension://${GATE_ID}/gate.js`, 'the worker is the pinned extension'); await session.send('Target.closeTarget', { targetId: worker.id }); }
    for (let i = 0; i < 50 && (await targets('service_worker')).length; i++) await settle(100);
    assert.deepEqual(await targets('service_worker'), [], 'the gate worker is stopped'); await session.detach();
  };
  assert.deepEqual(cdp('gatemode', 'sign_in').sets, ['sign_in']);
  await stopWorker();
  assert.equal((await reach()).storeWrite, true, 'the window rules stay in force without the worker');
  await stopWorker();
  out.wokenSets = cdp('gatemode', 'gate').sets; out.workerAfterSwitch = (await targets('service_worker')).length;
  assert.deepEqual(out.wokenSets, ['gate'], 'read-only restored with the worker stopped');
  await stopWorker();
  assert.ok(gateVerified(cdp('gatecheck', ORIGIN)), 'and proven with the worker stopped');
  out.pagesAfterWake = cdp('location').pages;
  assert.deepEqual(out.pagesAfterWake, [`${ORIGIN}/`], 'the control page is closed again: exactly the one store page is open');
  out.afterWake = await reach();
  assert.deepEqual(out.afterWake, { storeWrite: false, signIn: false, pay: false, other: false });
  // A store page cannot reach the control page: it is not fetchable, not frameable and not a place it can go.
  out.fromStore = await page.evaluate(async control => {
    const fetched = await fetch(control).then(() => true, () => false);
    const frame = document.createElement('iframe'); frame.src = control; document.body.append(frame);
    await new Promise(resolve => setTimeout(resolve, 500));
    let framed = false; try { framed = typeof frame.contentWindow.oronGateMode === 'function'; } catch { framed = false; }
    return { fetched, framed };
  }, CONTROL);
  assert.deepEqual(out.fromStore, { fetched: false, framed: false });
  assert.ok(!page.frames().some(frame => frame.url().startsWith('chrome-extension://')), 'no frame of the store page shows an extension page');
  await page.evaluate(control => { location.href = control; }, CONTROL).catch(() => undefined); await settle(500);
  // Chrome refuses the navigation and shows its own error page: the extension's functions and API are not there.
  out.afterNavigation = await page.evaluate(() => ({ href: location.href, gate: typeof self.oronGateMode, api: typeof chrome !== 'undefined' && !!chrome.declarativeNetRequest }));
  assert.deepEqual(out.afterNavigation, { href: 'chrome-error://chromewebdata/', gate: 'undefined', api: false }, 'a store page cannot navigate to the control page');
  assert.equal((await targets('page')).length, 1);
  await page.goto(`${ORIGIN}/`);
  // A control page left open is never accepted as the store page: it is closed before the next gate call and the count is checked.
  await (await browser.newBrowserCDPSession()).send('Target.createTarget', { url: CONTROL, background: true });
  assert.equal((await targets('page')).length, 2);
  await stopWorker();
  assert.ok(gateVerified(cdp('gatecheck', ORIGIN))); assert.equal((await targets('page')).length, 1, 'a stray control page is closed');
  await page.goto(`${ORIGIN}/`);

  // Projection, read-only rules in force. The payable price is the selected option's, not the earlier finance, other-item, hidden or crossed-out amounts.
  await page.goto(`${ORIGIN}/towel-g-111111.html`);
  out.projection = cdp('project', join(dir, 'profile.json'));
  assert.deepEqual(out.projection, { url: `${ORIGIN}/towel-g-111111.html`, title: 'Cotton Bath Towel 2 Pack', variant: [{ name: 'Colour', value: 'White' }], priceText: '£8.99', ambiguous: false, listPriceText: '£19.99', stockText: 'In stock', deliveryText: 'Free delivery', basketTotalText: '', minimumText: '£10.00' });
  assert.ok(!/Jane|jane@|SW1A|High Street|2\.99|1\.00|6\.49/.test(JSON.stringify(out.projection)), 'no account text and no other price leaves the page');
  out.accepted = readProjection(out.projection, { instruction: 'x', kind: 'shopping_discovery', allowedHosts: ['shop.example'], startUrl: `${ORIGIN}/`, handoff: true });
  assert.equal(out.accepted?.priceText, '£8.99');
  // Two payable amounts in the store's own price slot: no price is reported, and Oron's reader rejects the reading.
  await page.goto(`${ORIGIN}/twoprices-g-333333.html`);
  out.ambiguous = cdp('project', join(dir, 'profile.json'));
  assert.equal(out.ambiguous.priceText, ''); assert.equal(out.ambiguous.ambiguous, true);
  assert.equal(readProjection(out.ambiguous, { instruction: 'x', kind: 'shopping_discovery', allowedHosts: ['shop.example'], startUrl: `${ORIGIN}/`, handoff: true }), null);
  // Without a store profile nothing is guessed from class names: no structured data here, so no price.
  assert.equal(cdp('project').priceText, '');
  await browser.close();
  console.log(JSON.stringify(out, null, 1)); console.log('PASS');
} finally { chrome.kill('SIGKILL'); server.close(); await settle(300); rmSync(dir, { recursive: true, force: true }); }
