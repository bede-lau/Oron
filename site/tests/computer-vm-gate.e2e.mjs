// Local Chromium check of the files the E2B adapter writes into a VM: the request gate extension and the page inspector.
// It runs the real gate rules and the real cdp.py against a real browser and a local HTTPS stand-in for a shop.
// It is not an E2B run: no cloud VM, no desktop input driver and no VM network policy are exercised.
// Run: node --experimental-strip-types tests/computer-vm-gate.e2e.mjs
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { CDP_SCRIPT, GATE_CONTROL, GATE_WORKER, gateManifest, gateRules } from '../../computer-executor/vm-files.ts';
import { gateVerified } from '../../computer-executor/e2b-provider.ts';

const require = createRequire(import.meta.url);
let playwright; try { playwright = require('playwright'); } catch { playwright = require(process.env.ORON_PLAYWRIGHT_MODULE || join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
const { chromium } = playwright;
const dir = mkdtempSync(join(tmpdir(), 'oron-gate-')), seen = [];
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=shop.example'], { stdio: 'ignore' });
const { readFileSync } = await import('node:fs');
const box = (id, top, inner) => `<div id="${id}" style="position:absolute;left:100px;top:${top}px;width:400px;height:40px">${inner}</div>`;
const PAGE = `<!doctype html><title>Shop</title><body style="margin:0">
${box('good', 50, '<a href="/p/1" style="display:block;height:40px">Cotton towel £9.50</a>')}
${box('evil', 100, '<a href="https://evil.example/landing" style="display:block;height:40px">Win a prize</a>')}
${box('redir', 150, '<a href="/promo" style="display:block;height:40px">Promo</a>')}
${box('blank', 200, '<a href="/p/2" target="_blank" style="display:block;height:40px">New tab</a>')}
${box('add', 250, '<button onclick="fetch(\'/cart/add\',{method:\'POST\',body:\'sku=1\'}).catch(()=>{})" style="width:400px;height:40px">Add to basket</button>')}
${box('pay', 300, '<form method="post" action="/checkout/pay"><input type="submit" value="Pay now" style="width:400px;height:40px"></form>')}
${box('sneaky', 350, '<a id="s" href="/p/3" style="display:block;height:40px">Looks like a link</a>')}
${box('plain', 400, 'Just text')}
<img id="i1" src="https://evil.example/pixel.gif"><img id="i2" src="https://cdn.shop.example/logo.gif"><script>document.getElementById('s').addEventListener('click',e=>{e.preventDefault();fetch('/cart/add',{method:'POST',body:'sku=3'}).catch(()=>{});navigator.sendBeacon('/track','x');});</script>`;
const server = createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
  seen.push(`${req.method} ${req.headers.host}${req.url}`);
  if (req.url === '/promo') { res.writeHead(302, { location: 'https://evil.example/landing' }); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(req.headers.host?.startsWith('shop.example') ? PAGE : '<title>Evil</title>evil');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
mkdirSync(join(dir, 'gate')); writeFileSync(join(dir, 'gate/manifest.json'), gateManifest()); writeFileSync(join(dir, 'gate/rules.json'), gateRules('https://shop.example', ['cdn.shop.example'])); writeFileSync(join(dir, 'gate/gate.js'), GATE_WORKER); writeFileSync(join(dir, 'gate/control.html'), GATE_CONTROL); writeFileSync(join(dir, 'start-url.txt'), 'https://shop.example/'); writeFileSync(join(dir, 'cdp.py'), CDP_SCRIPT);
const chrome = spawn(chromium.executablePath(), ['--headless=new', '--no-sandbox', '--kiosk', '--no-first-run', `--user-data-dir=${join(dir, 'profile')}`, '--remote-debugging-port=9222', '--remote-debugging-address=127.0.0.1',
  '--disable-features=DisableLoadExtensionCommandLineSwitch', `--load-extension=${join(dir, 'gate')}`, '--window-size=1024,768', '--ignore-certificate-errors',
  `--host-resolver-rules=MAP shop.example 127.0.0.1:${port}, MAP evil.example 127.0.0.1:${port}, MAP cdn.shop.example 127.0.0.1:${port}, MAP gate-probe.invalid 127.0.0.1:${port}`, 'about:blank'], { stdio: 'ignore' });
const cdp = (...args) => JSON.parse(execFileSync('python3', [join(dir, 'cdp.py'), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = {};

try {
  // Readiness: the loaded extension reports its own rule outcomes. Nothing has been requested from any site yet.
  out.gate = cdp('gatecheck', 'https://shop.example');
  assert.ok(gateVerified(out.gate), JSON.stringify(out.gate));
  assert.deepEqual(seen, [], 'the readiness probe sent no request');
  await promisify(execFile)('python3', [join(dir, 'cdp.py'), 'navigate', join(dir, 'start-url.txt')]);
  await settle(1500);
  out.location = cdp('location');
  assert.deepEqual(out.location, { pages: ['https://shop.example/'] });
  // Headless Chromium sometimes exposes host window insets in kiosk mode. Set
  // the synthetic viewport explicitly so the test exercises the matching real-VM screen contract.
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const page = browser.contexts()[0].pages()[0];
  await page.setViewportSize({ width: 1024, height: 768 });
  out.pageSize = await page.evaluate(() => [innerWidth, innerHeight]);
  assert.deepEqual(out.pageSize, [1024, 768]);
  // Screen is 1024x768; the fixture places each target at x=300 in page pixels at scale 1.
  out.hits = Object.fromEntries([['good', 70], ['evil', 120], ['redir', 170], ['blank', 220], ['add', 270], ['pay', 320], ['sneaky', 370], ['plain', 420]].map(([name, y]) => [name, cdp('hit', '300', String(y), '1024', '768')]));
  assert.deepEqual(out.hits, {
    good: { kind: 'link', href: 'https://shop.example/p/1' }, evil: { kind: 'link', href: 'https://evil.example/landing' }, redir: { kind: 'link', href: 'https://shop.example/promo' },
    blank: { kind: 'control' }, add: { kind: 'control' }, pay: { kind: 'control' }, sneaky: { kind: 'link', href: 'https://shop.example/p/3' }, plain: { kind: 'other' },
  });
  // Even if a click did land on a write control or a script-driven link, the gate stops the request before it leaves the browser.
  out.assets = await page.evaluate(() => ({ offList: document.getElementById('i1').naturalWidth, onList: document.getElementById('i2').complete }));
  for (const y of [270, 370, 320]) { await page.mouse.click(300, y); await settle(500); }
  out.afterWrites = cdp('location');
  // A same-site link whose server redirects off-site, then a direct off-site link: neither reaches the other site.
  await page.goto('https://shop.example/').catch(() => undefined);
  await page.mouse.click(300, 170); await settle(800);
  out.afterRedirect = cdp('location');
  await page.goto('https://shop.example/').catch(() => undefined);
  await page.mouse.click(300, 120); await settle(800);
  out.afterOffsite = cdp('location');
  await browser.close();
  out.requests = [...new Set(seen)].sort();
  assert.deepEqual(seen.filter(line => !line.startsWith('GET ') && !line.startsWith('HEAD ')), [], 'no write left the browser');
  assert.deepEqual(seen.filter(line => /evil\.example|gate-probe/.test(line)), [], 'no request reached another site');
  assert.ok(seen.some(line => line.startsWith('GET cdn.shop.example/logo.gif')), 'a listed asset host is honoured');
  // The blocked pages keep their address with an error page, so the executor's location check stops the job.
  assert.equal(out.afterWrites.pages[0], 'https://shop.example/checkout/pay'); assert.equal(out.afterRedirect.pages[0], 'https://evil.example/landing');
  console.log(JSON.stringify(out, null, 1)); console.log('PASS');
} finally { chrome.kill('SIGKILL'); server.close(); await settle(300); rmSync(dir, { recursive: true, force: true }); }
