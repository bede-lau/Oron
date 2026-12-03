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
function fake(options: { gateAfter?: string; token?: string | null; projectPages?: string[]; gatemodeFails?: { exitCode: number; stderr: string }; networkHangs?: boolean; streamThrows?: Error } = {}) {
  // The launcher is the one background command and the only one without a deadline; every other command is bounded.
  const launches: { background?: boolean; timeoutMs?: number }[] = [], unbounded: string[] = [];
  const log: string[] = [], files = new Map<string, string>(), created: Record<string, unknown>[] = [], alive = new Set<string>(); let mode = 'gate';
  class SandboxNotFoundError extends Error {}
  const sdk: DesktopSdk = { SandboxNotFoundError, Sandbox: {
    async create(opts) {
      created.push(opts); alive.add('sbx_1');
      const desktop: Desktop = {
        sandboxId: 'sbx_1', ...(options.token === null ? {} : { trafficAccessToken: options.token ?? 'traffic-token-value' }),
        async screenshot() { log.push('screenshot'); return new Uint8Array(1); }, async leftClick() { log.push('click'); }, async moveMouse() {}, async scroll() {},
        files: { async write(path, data) { files.set(path, data); } },
        commands: { async run(command, runOptions) {
          if (command.includes('/launch.py ')) launches.push({ background: runOptions?.background, timeoutMs: runOptions?.timeoutMs }); else if (runOptions?.background || !(Number(runOptions?.timeoutMs) > 0)) unbounded.push(command);
          const gatemode = command.match(/cdp\.py gatemode (\w+)/);
          if (gatemode && options.gatemodeFails && gatemode[1] !== 'gate') return { exitCode: options.gatemodeFails.exitCode, stdout: '', stderr: options.gatemodeFails.stderr };
          if (gatemode) { mode = gatemode[1]; log.push(`gatemode:${mode}`); return { exitCode: 0, stdout: JSON.stringify({ sets: [mode] }), stderr: '' }; }
          if (command.includes('cdp.py gatecheck')) { log.push('gatecheck'); return { exitCode: 0, stdout: mode === 'gate' ? options.gateAfter ?? GATE_OK : JSON.stringify({ sets: [mode] }), stderr: '' }; }
          if (command.includes('cdp.py location')) return { exitCode: 0, stdout: JSON.stringify({ pages: options.projectPages ?? ['https://shop.example/p/1'] }), stderr: '' };
          if (command.includes('cdp.py project')) { log.push(`project@${mode}`); return { exitCode: 0, stdout: JSON.stringify({ url: 'https://shop.example/p/1', title: 'Towel', priceText: '£8.99' }), stderr: '' }; }
          return { exitCode: 0, stdout: '', stderr: '' };
        } },
        stream: { async start(o) { if (options.streamThrows) throw options.streamThrows; log.push(`stream.start:auth=${o.requireAuth}`); }, async stop() { log.push('stream.stop'); }, getUrl: o => `https://6080-sbx_1.e2b.app/vnc.html?autoconnect=true${o.authKey ? `&password=${o.authKey}` : ''}`, getAuthKey: () => 'vnc-password-value' },
        async updateNetwork(network) { if (options.networkHangs && network.allowOut.length > 2) await new Promise(() => undefined); log.push(`network:${network.allowOut.join(',')}|deny=${network.denyOut.join(',')}`); },
      };
      return desktop;
    },
    async kill(id) { return alive.delete(id); },
    async getInfo(id) { if (alive.has(id)) return {}; throw new SandboxNotFoundError('gone'); },
    list() { let done = false; return { get hasNext() { return !done; }, async nextItems() { done = true; return [...alive].map(sandboxId => ({ sandboxId, metadata: { oron: 'oron-computer', oron_lease: 'lease_cj_1' }, startedAt: new Date(0) })); } }; },
  } };
  const issued: { upstream: string; headers: Record<string, string>; secret: string; ttlMs: number }[] = []; let revoked = 0;
  const relay = { issue(target: (typeof issued)[number]) { issued.push(target); log.push('relay.issue'); return { url: `http://127.0.0.1:1/w/ticket${issued.length}`, revoke() { revoked++; log.push('relay.revoke'); } }; } };
  return { sdk, log, files, created, alive, relay, issued, launches, unbounded, revoked: () => revoked };
}
const spec = { leaseId: 'lease_cj_1', ttlMs: 420_000, screen: { width: 1024, height: 768 }, startUrl: START, handoff: true };
const config = (f: ReturnType<typeof fake>) => ({ sdk: f.sdk, apiKey: 'e2b-key', assetHosts: { 'shop.example': ['cdn.shop.example'] }, handoff: { relay: f.relay, signInHosts: { 'shop.example': ['login.shop.example'] }, checkoutHosts: { 'shop.example': ['pay.example'] }, profiles: { 'shop.example': { slots: { price: ['.curPrice'] } } } } });

test('e2b hand-off (SDK stand-in): window rules, then network, then an auth-required stream; read-only restored and verified before any read', async () => {
  const f = fake(), provider = e2bProvider(config(f)), driver = await provider.create(spec, live());
  assert.equal((f.created[0].network as Record<string, unknown>).allowPublicTraffic, false, 'public ingress stays off for a hand-off sandbox');
  assert.deepEqual((f.created[0].network as Record<string, unknown>).allowOut, ['shop.example', 'cdn.shop.example'], 'sign-in hosts are not reachable until a window opens');
  assert.equal(f.files.get('/home/user/oron/gate/manifest.json'), gateManifest(true));
  assert.equal(f.files.get('/home/user/oron/gate/sign_in.json'), windowRules('https://shop.example', ['cdn.shop.example'], ['login.shop.example']));
  assert.equal(f.files.get('/home/user/oron/profile.json'), JSON.stringify({ slots: { price: ['.curPrice'] } }));
  // Seen live: with the default command deadline the launcher, and Chrome with it, was ended 15 s after the start.
  assert.deepEqual(f.launches, [{ background: true, timeoutMs: 0 }], 'the browser launcher runs in the background with no command deadline');
  assert.ok(driver.handoff); f.log.length = 0;

  const exposure = await driver.handoff.open('sign_in', 60_000, live());
  assert.deepEqual(f.log, ['gatemode:sign_in', 'network:shop.example,cdn.shop.example,login.shop.example|deny=0.0.0.0/0', 'stream.start:auth=true', 'relay.issue']);
  // The owner gets the relay address only: neither the stream password nor the traffic token is in it.
  assert.equal(exposure.url, 'http://127.0.0.1:1/w/ticket1'); assert.ok(!/vnc-password|traffic-token|e2b\.app/.test(JSON.stringify(exposure)));
  assert.deepEqual([f.issued[0].upstream, f.issued[0].secret], ['https://6080-sbx_1.e2b.app', 'vnc-password-value'], 'the stream password travels apart from any address');
  assert.deepEqual(f.issued[0].headers, { 'e2b-traffic-access-token': 'traffic-token-value' }); assert.equal(f.issued[0].ttlMs, 60_000);

  f.log.length = 0; await driver.handoff.close(live());
  assert.deepEqual(f.log, ['relay.revoke', 'stream.stop', 'network:shop.example,cdn.shop.example|deny=0.0.0.0/0', 'gatemode:gate', 'gatecheck']);
  assert.deepEqual(await driver.handoff.project(live()), { url: 'https://shop.example/p/1', title: 'Towel', priceText: '£8.99' });
  assert.equal(f.log.at(-1), 'project@gate');
  assert.deepEqual(f.unbounded, [], 'every other sandbox command is foreground and has a deadline'); assert.equal(f.launches.length, 1);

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

test('stream relay: single-use ticket, cookie session, password only in the page body, fixed paths, own-origin socket, no upstream redirect', async () => {
  const seen: { url: string; token: string; cookie: string }[] = []; let sockets = 0;
  const upstream = createServer((req, res) => {
    seen.push({ url: req.url ?? '', token: String(req.headers['e2b-traffic-access-token'] ?? ''), cookie: String(req.headers.cookie ?? '') });
    if (req.url === '/core/away.js') { res.writeHead(302, { location: 'https://elsewhere.example/x.js' }).end(); return; }
    res.writeHead(200, { 'content-type': 'text/javascript', 'set-cookie': 'up=1' }).end('export default 1;');
  });
  upstream.on('upgrade', (req, socket) => { sockets++; seen.push({ url: req.url ?? '', token: String(req.headers['e2b-traffic-access-token'] ?? ''), cookie: String(req.headers.cookie ?? '') }); socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); socket.on('data', chunk => socket.write(chunk)); socket.on('error', () => undefined); });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const upPort = (upstream.address() as { port: number }).port, ORIGIN = 'http://127.0.0.1:9';
  assert.throws(() => createStreamRelay({ publicUrl: 'http://relay.example' }), /https/);
  let clock = Date.now(); const relay = createStreamRelay({ publicUrl: ORIGIN, now: () => clock });
  await new Promise<void>(resolve => relay.server.listen(0, '127.0.0.1', resolve));
  const port = (relay.server.address() as { port: number }).port, at = (path: string) => `http://127.0.0.1:${port}${path}`;
  try {
    assert.throws(() => relay.issue({ upstream: 'http://stream.example', headers: {}, secret: 's', ttlMs: 1000 }), /https/);
    assert.throws(() => relay.issue({ upstream: `http://127.0.0.1:${upPort}/vnc.html?password=x`, headers: {}, secret: 's', ttlMs: 1000 }), /origin only/);
    const grant = relay.issue({ upstream: `http://127.0.0.1:${upPort}`, headers: { 'e2b-traffic-access-token': 'tok' }, secret: 'vnc-secret', ttlMs: 60_000 });
    assert.ok(!/vnc-secret|tok/.test(grant.url));
    const ticket = new URL(grant.url).pathname;
    assert.equal((await fetch(at('/'))).status, 404, 'no session, no window');
    assert.equal((await fetch(at('/w/' + 'x'.repeat(43)))).status, 404);
    const first = await fetch(at(ticket), { redirect: 'manual' });
    // The redirect carries no credential: the address bar and history only ever hold the ticket (already dead) and "/".
    assert.equal(first.status, 303); assert.equal(first.headers.get('location'), '/');
    const cookie = String(first.headers.get('set-cookie')); assert.match(cookie, /^oron_window=[\w-]{43}; HttpOnly; SameSite=Strict/);
    assert.ok(!/tok|vnc-secret/.test(cookie)); const session = cookie.split(';')[0];
    assert.equal((await fetch(at(ticket), { redirect: 'manual' })).status, 404, 'the ticket works once');
    const entry = await fetch(at('/'), { headers: { cookie: session } }), html = await entry.text();
    assert.ok(html.includes('"vnc-secret"') && !html.includes('tok') && !html.includes(String(upPort)), 'the password is in the page body only; the token and the sandbox address are not');
    assert.equal(entry.headers.get('cache-control'), 'no-store'); assert.match(String(entry.headers.get('content-security-policy')), /default-src 'none'.*frame-ancestors 'none'/);
    const script = await fetch(at('/core/rfb.js'), { headers: { cookie: session, authorization: 'Bearer owner' } });
    assert.equal(await script.text(), 'export default 1;'); assert.equal(script.headers.get('set-cookie'), null);
    assert.deepEqual(seen.at(-1), { url: '/core/rfb.js', token: 'tok', cookie: '' }, 'the token is added upstream and the owner cookie is not passed on');
    // Only the stream client's files: no other path, no query, no write, no upstream redirect.
    for (const path of ['/vnc.html', '/vnc.html?password=vnc-secret', '/core/rfb.js?x=1', '/core/../secret.js', '/?password=x', '/app/ui.js']) assert.equal((await fetch(at(path), { headers: { cookie: session } })).status, 404, path);
    assert.equal((await fetch(at('/core/rfb.js'), { method: 'POST', headers: { cookie: session } })).status, 404);
    const away = await fetch(at('/core/away.js'), { headers: { cookie: session }, redirect: 'manual' });
    assert.equal(away.status, 502); assert.equal(away.headers.get('location'), null);
    assert.equal((await fetch(at('/'), { headers: { cookie: 'oron_window=' + 'y'.repeat(43) } })).status, 404);
    assert.ok(!seen.some(item => /vnc-secret|password/.test(item.url)), 'no credential in any upstream request address');
    // The stream socket: needs the session, the relay's own page as Origin and the one path; cut when the grant is revoked.
    const ws = (headers: string, path = '/websockify') => new Promise<{ data: string; closed: Promise<void>; write(text: string): void }>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1'); let data = ''; let done: () => void; const closed = new Promise<void>(r => { done = r; });
      socket.on('connect', () => socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${headers}\r\n`));
      socket.on('data', chunk => { data += chunk; if (data.includes('\r\n\r\n')) resolve({ get data() { return data; }, closed, write: text => socket.write(text) }); });
      socket.on('close', () => { done(); if (!data) reject(new Error('closed')); }); socket.on('error', () => undefined);
    });
    await assert.rejects(ws(`Origin: ${ORIGIN}\r\n`));
    await assert.rejects(ws(`Cookie: ${session}\r\n`), 'no Origin');
    await assert.rejects(ws(`Cookie: ${session}\r\nOrigin: https://evil.example\r\n`), 'another site');
    await assert.rejects(ws(`Cookie: ${session}\r\nOrigin: ${ORIGIN}\r\n`, '/other'));
    assert.equal(sockets, 0);
    const open = await ws(`Cookie: ${session}\r\nOrigin: ${ORIGIN}\r\n`);
    assert.match(open.data, /101 Switching Protocols/); assert.deepEqual(seen.at(-1), { url: '/websockify', token: 'tok', cookie: '' }); assert.equal(sockets, 1);
    open.write('ping'); await new Promise(resolve => setTimeout(resolve, 50)); assert.ok(open.data.endsWith('ping'));
    grant.revoke(); await open.closed;
    assert.equal((await fetch(at('/'), { headers: { cookie: session } })).status, 404, 'revoked');
    // Expiry ends an unused ticket and a live session alike.
    const short = relay.issue({ upstream: `http://127.0.0.1:${upPort}`, headers: {}, secret: 's', ttlMs: 1_000 });
    clock += 2_000; assert.equal((await fetch(at(new URL(short.url).pathname), { redirect: 'manual' })).status, 404); assert.equal(relay.active(), 0);
  } finally { relay.server.closeAllConnections(); relay.server.close(); upstream.closeAllConnections(); upstream.close(); }
});

test('e2b hand-off stages (SDK stand-in): each stage is timed and named, a failure names its stage, and no text, address or secret is reported', async () => {
  const run = async (options: Parameters<typeof fake>[0], act: (driver: Awaited<ReturnType<ReturnType<typeof e2bProvider>['create']>>) => Promise<unknown>) => {
    const f = fake(options), stages: Record<string, unknown>[] = [];
    const driver = await e2bProvider({ ...config(f), onStage: stage => stages.push(stage) }).create(spec, live());
    const outcome = await act(driver).then(() => 'ok', () => 'failed');
    return { stages, outcome, names: stages.map(stage => `${stage.step}.${stage.stage}:${stage.ok ? 'ok' : stage.error}`) };
  };
  const whole = await run({}, async driver => { await driver.handoff?.open('sign_in', 60_000, live()); await driver.handoff?.close(live()); await driver.handoff?.project(live()); });
  assert.deepEqual(whole.names, ['open.gate_mode:ok', 'open.gate_mode_check:ok', 'open.network:ok', 'open.stream_start:ok', 'open.stream_address:ok', 'open.grant:ok', 'close.stream_stop:ok', 'close.network:ok', 'close.gate_mode:ok', 'close.gate_check:ok', 'project.location:ok', 'project.read:ok']);
  assert.ok(whole.stages.every(stage => stage.leaseId === 'lease_cj_1' && stage.sandboxId === 'sbx_1' && typeof stage.ms === 'number'));
  assert.ok(!/vnc-password|traffic-token|ticket|e2b\.app|127\.0\.0\.1|shop\.example/.test(JSON.stringify(whole.stages)), 'no password, token, ticket or address in a stage report');

  // The gate worker's own short error word is kept; the open stops there.
  const worker = await run({ gatemodeFails: { exitCode: 1, stderr: 'RuntimeError:timeout\n' } }, driver => driver.handoff!.open('sign_in', 60_000, live()));
  assert.equal(worker.outcome, 'failed'); assert.deepEqual(worker.names, ['open.gate_mode:exit']);
  assert.deepEqual([worker.stages[0].exitCode, worker.stages[0].word], [1, 'RuntimeError:timeout']);
  // Anything that is not exactly that shape is dropped whole.
  const noisy = await run({ gatemodeFails: { exitCode: 1, stderr: 'URLError:https://user:secret-token-123@host/path?key=abc\n' } }, driver => driver.handoff!.open('sign_in', 60_000, live()));
  assert.deepEqual(noisy.names, ['open.gate_mode:exit']); assert.equal(noisy.stages[0].word, undefined); assert.ok(!/secret|token|host|abc/.test(JSON.stringify(noisy.stages)));

  // A vendor error is reported by class only.
  class VendorStreamError extends Error {}
  const stream = await run({ streamThrows: new VendorStreamError('could not start https://6080-sbx_1.e2b.app password=vnc-password-value') }, driver => driver.handoff!.open('sign_in', 60_000, live()));
  assert.deepEqual(stream.names, ['open.gate_mode:ok', 'open.gate_mode_check:ok', 'open.network:ok', 'open.stream_start:VendorStreamError']);
  assert.ok(!/password|e2b\.app|could not/.test(JSON.stringify(stream.stages)));

  // A stage that never answers is the one reported when the step is abandoned.
  const abandon = new AbortController();
  const hung = await run({ networkHangs: true }, driver => { setTimeout(() => abandon.abort(new Error('step deadline')), 30); return driver.handoff!.open('sign_in', 60_000, abandon.signal); });
  assert.equal(hung.outcome, 'failed'); assert.deepEqual(hung.names, ['open.gate_mode:ok', 'open.gate_mode_check:ok', 'open.network:aborted']);
  assert.ok(Number(hung.stages[2].ms) >= 20);
});
