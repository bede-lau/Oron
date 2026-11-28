import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import test from 'node:test';
import { e2bProvider, type Desktop, type DesktopSdk } from '../../computer-executor/e2b-provider.ts';
import { createStreamRelay } from '../../computer-executor/stream-relay.ts';
import { gateManifest, windowRules } from '../../computer-executor/vm-files.ts';

/* SDK stand-in and a local upstream stand-in. Nothing here contacts E2B, a real stream or a store: it checks the order
   of the adapter's own calls and the relay's access rules, and is not evidence that a real E2B hand-off works. */
const START = 'https://shop.example/search?q=towel', live = () => new AbortController().signal;
const GATE_OK = JSON.stringify({ sets: ['gate'], read: [3], write: [1], form: [1], offsite: [1], offsiteData: [1], asset: [1] });
function fake(options: { gateAfter?: string; token?: string | null; projectPages?: string[] } = {}) {
  const log: string[] = [], files = new Map<string, string>(), created: Record<string, unknown>[] = [], alive = new Set<string>(); let mode = 'gate';
  const sdk: DesktopSdk = { Sandbox: {
    async create(opts) {
      created.push(opts); alive.add('sbx_1');
      const desktop: Desktop = {
        sandboxId: 'sbx_1', ...(options.token === null ? {} : { trafficAccessToken: options.token ?? 'traffic-token-value' }),
        async screenshot() { log.push('screenshot'); return new Uint8Array(1); }, async leftClick() { log.push('click'); }, async moveMouse() {}, async scroll() {}, async kill() { alive.delete('sbx_1'); },
        files: { async write(path, data) { files.set(path, data); } },
        commands: { async run(command) {
          const gatemode = command.match(/cdp\.py gatemode (\w+)/);
          if (gatemode) { mode = gatemode[1]; log.push(`gatemode:${mode}`); return { exitCode: 0, stdout: JSON.stringify({ sets: [mode] }), stderr: '' }; }
          if (command.includes('cdp.py gatecheck')) { log.push('gatecheck'); return { exitCode: 0, stdout: mode === 'gate' ? options.gateAfter ?? GATE_OK : JSON.stringify({ sets: [mode] }), stderr: '' }; }
          if (command.includes('cdp.py location')) return { exitCode: 0, stdout: JSON.stringify({ pages: options.projectPages ?? ['https://shop.example/p/1'] }), stderr: '' };
          if (command.includes('cdp.py project')) { log.push(`project@${mode}`); return { exitCode: 0, stdout: JSON.stringify({ url: 'https://shop.example/p/1', title: 'Towel', priceText: '£8.99' }), stderr: '' }; }
          return { exitCode: 0, stdout: '', stderr: '' };
        } },
        stream: { async start(o) { log.push(`stream.start:auth=${o.requireAuth}`); }, async stop() { log.push('stream.stop'); }, getUrl: o => `https://6080-sbx_1.e2b.app/vnc.html?autoconnect=true&password=${o.authKey}`, getAuthKey: () => 'vnc-password-value' },
        async updateNetwork(network) { log.push(`network:${network.allowOut.join(',')}|deny=${network.denyOut.join(',')}`); },
      };
      return desktop;
    },
    async kill(id) { return alive.delete(id); },
    async getInfo(id) { if (alive.has(id)) return {}; const error = new Error('gone'); error.name = 'SandboxNotFoundError'; throw error; },
    list() { let done = false; return { get hasNext() { return !done; }, async nextItems() { done = true; return [...alive].map(sandboxId => ({ sandboxId, metadata: { oron: 'oron-computer', oron_lease: 'lease_cj_1' }, startedAt: new Date(0) })); } }; },
  } };
  const issued: { upstream: string; headers: Record<string, string>; ttlMs: number }[] = []; let revoked = 0;
  const relay = { issue(target: (typeof issued)[number]) { issued.push(target); log.push('relay.issue'); return { url: `http://127.0.0.1:1/w/ticket${issued.length}`, revoke() { revoked++; log.push('relay.revoke'); } }; } };
  return { sdk, log, files, created, alive, relay, issued, revoked: () => revoked };
}
const spec = { leaseId: 'lease_cj_1', ttlMs: 420_000, screen: { width: 1024, height: 768 }, startUrl: START, handoff: true };
const config = (f: ReturnType<typeof fake>) => ({ sdk: f.sdk, apiKey: 'e2b-key', assetHosts: { 'shop.example': ['cdn.shop.example'] }, handoff: { relay: f.relay, signInHosts: { 'shop.example': ['login.shop.example'] }, checkoutHosts: { 'shop.example': ['pay.example'] } } });

test('e2b hand-off (SDK stand-in): window rules, then network, then an auth-required stream; read-only restored and verified before any read', async () => {
  const f = fake(), provider = e2bProvider(config(f)), driver = await provider.create(spec, live());
  assert.equal((f.created[0].network as Record<string, unknown>).allowPublicTraffic, false, 'public ingress stays off for a hand-off sandbox');
  assert.deepEqual((f.created[0].network as Record<string, unknown>).allowOut, ['shop.example', 'cdn.shop.example'], 'sign-in hosts are not reachable until a window opens');
  assert.equal(f.files.get('/home/user/oron/gate/manifest.json'), gateManifest(true));
  assert.equal(f.files.get('/home/user/oron/gate/sign_in.json'), windowRules('https://shop.example', ['cdn.shop.example'], ['login.shop.example']));
  assert.ok(driver.handoff); f.log.length = 0;

  const exposure = await driver.handoff.open('sign_in', 60_000, live());
  assert.deepEqual(f.log, ['gatemode:sign_in', 'network:shop.example,cdn.shop.example,login.shop.example|deny=0.0.0.0/0', 'stream.start:auth=true', 'relay.issue']);
  // The owner gets the relay address only: neither the stream password nor the traffic token is in it.
  assert.equal(exposure.url, 'http://127.0.0.1:1/w/ticket1'); assert.ok(!/vnc-password|traffic-token|e2b\.app/.test(JSON.stringify(exposure)));
  assert.deepEqual(f.issued[0].headers, { 'e2b-traffic-access-token': 'traffic-token-value' }); assert.equal(f.issued[0].ttlMs, 60_000);

  f.log.length = 0; await driver.handoff.close(live());
  assert.deepEqual(f.log, ['relay.revoke', 'stream.stop', 'network:shop.example,cdn.shop.example|deny=0.0.0.0/0', 'gatemode:gate', 'gatecheck']);
  assert.deepEqual(await driver.handoff.project(live()), { url: 'https://shop.example/p/1', title: 'Towel', priceText: '£8.99' });
  assert.equal(f.log.at(-1), 'project@gate');

  f.log.length = 0; await driver.handoff.open('checkout', 60_000, live());
  assert.equal(f.log[1], 'network:shop.example,cdn.shop.example,login.shop.example,pay.example|deny=0.0.0.0/0', 'payment hosts are reachable only in the checkout window');
  // No key, password or token was ever written into the sandbox.
  assert.ok(![...f.files.values()].some(text => /e2b-key|traffic-token|vnc-password/.test(text)));
  assert.ok(!f.log.some(entry => entry === 'screenshot' || entry === 'click'));

  // Deletion evidence: listed and found while alive, absent and not found afterwards.
  assert.equal(await provider.verifyDestroyed?.('sbx_1', live()), false);
  await provider.destroy('sbx_1', live());
  assert.equal(await provider.verifyDestroyed?.('sbx_1', live()), true);
});

test('e2b hand-off fails closed: no capability without config, token or request; an unverified gate after the window is an error', async () => {
  const plain = fake(); assert.equal((await e2bProvider(config(plain)).create({ ...spec, handoff: false }, live())).handoff, undefined);
  assert.equal(plain.files.get('/home/user/oron/gate/manifest.json'), gateManifest(), 'a job that did not ask gets the same sandbox as before');
  const unlisted = fake(); assert.equal((await e2bProvider({ ...config(unlisted), handoff: { relay: unlisted.relay, signInHosts: {} } }).create(spec, live())).handoff, undefined);
  const noRelay = fake(); assert.equal((await e2bProvider({ sdk: noRelay.sdk, apiKey: 'k' }).create(spec, live())).handoff, undefined);
  const noToken = fake({ token: null }); assert.equal((await e2bProvider(config(noToken)).create(spec, live())).handoff, undefined, 'without a traffic token the stream would need public ingress');
  const leaky = fake({ gateAfter: JSON.stringify({ sets: ['gate'], read: [3], write: [3], form: [1], offsite: [1], offsiteData: [1], asset: [1] }) });
  await assert.rejects(e2bProvider(config(leaky)).create(spec, live()));
  const elsewhere = fake({ projectPages: ['https://elsewhere.example/p/1'] }), driver = await e2bProvider(config(elsewhere)).create(spec, live());
  assert.equal(await driver.handoff?.project(live()), null); assert.ok(!elsewhere.log.some(entry => entry.startsWith('project@')));
});

test('stream relay: single-use ticket, cookie-bound session, token added upstream only, cut on revoke and expiry', async () => {
  const seen: { url: string; token: string; cookie: string }[] = []; let sockets = 0;
  const upstream = createServer((req, res) => { seen.push({ url: req.url ?? '', token: String(req.headers['e2b-traffic-access-token'] ?? ''), cookie: String(req.headers.cookie ?? '') }); res.writeHead(200, { 'set-cookie': 'up=1' }).end('stream page'); });
  upstream.on('upgrade', (req, socket) => { sockets++; seen.push({ url: req.url ?? '', token: String(req.headers['e2b-traffic-access-token'] ?? ''), cookie: String(req.headers.cookie ?? '') }); socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); socket.on('data', chunk => socket.write(chunk)); socket.on('error', () => undefined); });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const upPort = (upstream.address() as { port: number }).port;
  assert.throws(() => createStreamRelay({ publicUrl: 'http://relay.example' }), /https/);
  let clock = Date.now(); const relay = createStreamRelay({ publicUrl: 'http://127.0.0.1:0', now: () => clock });
  await new Promise<void>(resolve => relay.server.listen(0, '127.0.0.1', resolve));
  const port = (relay.server.address() as { port: number }).port, at = (path: string) => `http://127.0.0.1:${port}${path}`;
  try {
    assert.throws(() => relay.issue({ upstream: 'http://stream.example/vnc.html', headers: {}, ttlMs: 1000 }), /https/);
    const grant = relay.issue({ upstream: `http://127.0.0.1:${upPort}/vnc.html?password=vnc-secret`, headers: { 'e2b-traffic-access-token': 'tok' }, ttlMs: 60_000 });
    const ticket = new URL(grant.url).pathname;
    assert.equal((await fetch(at('/vnc.html'))).status, 404, 'no session, no stream');
    assert.equal((await fetch(at('/w/' + 'x'.repeat(43)))).status, 404);
    const first = await fetch(at(ticket), { redirect: 'manual' });
    assert.equal(first.status, 303); assert.equal(first.headers.get('location'), '/vnc.html?password=vnc-secret');
    const cookie = String(first.headers.get('set-cookie')); assert.match(cookie, /^oron_window=[\w-]{43}; HttpOnly; SameSite=Strict/);
    assert.ok(!cookie.includes('tok')); const session = cookie.split(';')[0];
    assert.equal((await fetch(at(ticket), { redirect: 'manual' })).status, 404, 'the ticket works once');
    const page = await fetch(at('/vnc.html?x=1'), { headers: { cookie: session, authorization: 'Bearer owner' } });
    assert.equal(await page.text(), 'stream page'); assert.equal(page.headers.get('set-cookie'), null); assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.deepEqual(seen.at(-1), { url: '/vnc.html?x=1', token: 'tok', cookie: '' }, 'the token is added upstream and the owner cookie is not passed on');
    assert.equal((await fetch(at('/vnc.html'), { method: 'POST', headers: { cookie: session } })).status, 404);
    assert.equal((await fetch(at('/vnc.html'), { headers: { cookie: 'oron_window=' + 'y'.repeat(43) } })).status, 404);
    // The stream socket: refused without the session, tunnelled with it, cut when the grant is revoked.
    const ws = (headers: string) => new Promise<{ data: string; closed: Promise<void>; write(text: string): void }>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1'); let data = ''; let done: () => void; const closed = new Promise<void>(r => { done = r; });
      socket.on('connect', () => socket.write(`GET /websockify HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${headers}\r\n`));
      socket.on('data', chunk => { data += chunk; if (data.includes('\r\n\r\n')) resolve({ get data() { return data; }, closed, write: text => socket.write(text) }); });
      socket.on('close', () => { done(); if (!data) reject(new Error('closed')); }); socket.on('error', () => undefined);
    });
    await assert.rejects(ws(''));
    const open = await ws(`Cookie: ${session}\r\n`);
    assert.match(open.data, /101 Switching Protocols/); assert.equal(seen.at(-1)?.token, 'tok'); assert.equal(sockets, 1);
    open.write('ping'); await new Promise(resolve => setTimeout(resolve, 50)); assert.ok(open.data.endsWith('ping'));
    grant.revoke(); await open.closed;
    assert.equal((await fetch(at('/vnc.html'), { headers: { cookie: session } })).status, 404, 'revoked');
    // Expiry ends an unused ticket and a live session alike.
    const short = relay.issue({ upstream: `http://127.0.0.1:${upPort}/vnc.html`, headers: {}, ttlMs: 1_000 });
    clock += 2_000; assert.equal((await fetch(at(new URL(short.url).pathname), { redirect: 'manual' })).status, 404); assert.equal(relay.active(), 0);
  } finally { relay.server.closeAllConnections(); relay.server.close(); upstream.closeAllConnections(); upstream.close(); }
});
