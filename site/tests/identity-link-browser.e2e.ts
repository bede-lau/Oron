/**
 * Account link in a real browser, across two origins. Run it by name (it is not part of the backend glob):
 *
 *   node --experimental-loader ./tests/node-loader.mjs --test tests/identity-link-browser.e2e.ts
 *
 * What is real: the Next route module `app/account-link/[step]/route.ts` and everything under it, loaded
 * twice as two hosts (the same way tests/identity-link-http.test.ts does); a headless Chrome that renders the
 * pages, enforces their content policy and cookie rules, and performs the cross-origin navigations.
 * What is a fixture: the HTTPS server (a temporary self-signed certificate, one local port), which stands in
 * for the Sites platform (it turns a synthetic session cookie into the platform identity headers) and for
 * the new host's composition (it supplies the link runtime); the provider, sessions, accounts, key and both
 * stores. The three host names resolve only inside this Chrome, to 127.0.0.1. Nothing leaves the machine.
 * Chrome is found from ORON_E2E_CHROME or the usual names; with none, the tests are skipped.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type HostName = 'sites' | 'next';
type Runtime = import('../lib/host/identity-link/http').IdentityLinkRuntime;
type VerifiedSession = import('../lib/host/identity-link/http').VerifiedSession;
type ProofVerificationKey = import('../lib/host/identity-link/proof').ProofVerificationKey;
type Route = typeof import('../app/account-link/[step]/route');
const harness = { env: { sites: {} as Record<string, unknown>, next: {} as Record<string, unknown> }, platformHeaders: new AsyncLocalStorage<Headers>(), runtime: (() => null) as (request: Request) => Runtime | null };
(globalThis as unknown as { __oronLinkBrowser: typeof harness }).__oronLinkBrowser = harness;

const workers = (host: HostName) => `data:text/javascript,${encodeURIComponent(`const h=globalThis.__oronLinkBrowser;export const env=new Proxy({},{get:(_,name)=>h.env.${host}[name]});export const waitUntil=()=>{};${host === 'next' ? 'export const trustedIdentityHeaders=async()=>new Headers();export const identityLink=request=>h.runtime(request);' : ''}`)}`;
registerHooks({ resolve(specifier, context, nextResolve) {
  const host = /\?browser-host=(sites|next)$/.exec(context.parentURL ?? '')?.[1] as HostName | undefined;
  if (!host) return nextResolve(specifier, context);
  if (specifier === 'cloudflare:workers') return { url: workers(host), shortCircuit: true };
  if (specifier === 'next/headers') return { url: 'data:text/javascript,export const headers=async()=>globalThis.__oronLinkBrowser.platformHeaders.getStore()??new Headers();', shortCircuit: true };
  const resolved = nextResolve(specifier, context);
  return resolved.url.startsWith('file:') && !resolved.url.includes('/node_modules/') && !resolved.url.includes('?') ? { ...resolved, url: `${resolved.url}?browser-host=${host}` } : resolved;
} });
const load = <T>(path: string, host: HostName) => import(`${path}?browser-host=${host}`) as Promise<T>;

const { createFixtureD1 } = await import('../lib/host/vercel/fixture-d1');
const { FIXTURE_SCHEMA } = await import('../lib/host/vercel/fixture-schema');
const route = { sites: await load<Route>('../app/account-link/[step]/route.ts', 'sites'), next: await load<Route>('../app/account-link/[step]/route.ts', 'next') };
const onNext = {
  contract: await load<typeof import('../lib/host/identity-link/contract')>('../lib/host/identity-link/contract.ts', 'next'),
  http: await load<typeof import('../lib/host/identity-link/http')>('../lib/host/identity-link/http.ts', 'next'),
  bindings: await load<typeof import('../lib/host/identity-link/sites')>('../lib/host/identity-link/sites.ts', 'next'),
};

// Three different sites, as in production: under one registrable domain Chrome would call the requests same-site
// and the SameSite cookie rule would not be exercised.
const HOSTS = { sites: 'oron-sites.test', next: 'oron-new.test', foreign: 'oron-attacker.test' };
const SITES = `https://${HOSTS.sites}`, NEW = `https://${HOSTS.next}`, FOREIGN = `https://${HOSTS.foreign}`;
const OWNER = 'synthetic-sites-owner', STUDENT = 'synthetic-sites-student';
const PROVIDER = { issuer: 'https://issuer.synthetic.invalid', audience: 'synthetic-oron-client' };
const PROVIDER_COOKIE = '__Host-synthetic-provider-session', SITES_COOKIE = '__Host-synthetic-sites-session';
const settings = {
  proofIssuer: `${SITES}/identity-link`, legacyOrigin: SITES, legacyApprovePath: '/account-link/approve', providers: [PROVIDER],
  targets: [{ id: 'new-host', audience: `${NEW}/identity-link`, origin: NEW, returnPath: '/account-link/return' }],
  challengeTtlMs: 600_000, proofTtlMs: 120_000, clockSkewMs: 5_000,
};
const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
const signingSetting = JSON.stringify({ ...await crypto.subtle.exportKey('jwk', pair.privateKey), kid: 'synthetic-browser-1' });

type Seen = { host: string; method: string; url: string; origin: string | null; site: string | null; status: number };
type World = { sites: D1Database; next: D1Database; providerSessions: Map<string, VerifiedSession>; sitesSessions: Map<string, string>; seen: Seen[]; configured: boolean };
let world: World;
function freshWorld(configured = true) {
  const database = () => createFixtureD1(FIXTURE_SCHEMA, db => { db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").run(OWNER, Date.now()); });
  const w: World = { sites: database(), next: database(), providerSessions: new Map(), sitesSessions: new Map(), seen: [], configured };
  const enrollment = { STUDENT_JOURNAL_PARTICIPANTS: JSON.stringify([STUDENT]) };
  harness.env.sites = { DB: w.sites, ...enrollment, ...(configured ? { IDENTITY_LINK_CONFIG: JSON.stringify(settings), IDENTITY_LINK_SIGNING_KEY: signingSetting } : {}) };
  harness.env.next = { DB: w.next, ...enrollment };
  const config = onNext.contract.identityLinkConfig(settings);
  const keys: ProofVerificationKey[] = [{ keyId: 'synthetic-browser-1', key: pair.publicKey, notBefore: Date.now() - 3600_000, notAfter: Date.now() + 3600_000 }];
  harness.runtime = request => !configured ? null : {
    role: 'new-host', config, store: w.next, targetId: 'new-host', keys, directory: onNext.bindings.storeAccountDirectory,
    session: async () => w.providerSessions.get(cookieOf(request.headers.get('cookie'), PROVIDER_COOKIE) ?? '') ?? null,
  };
  world = w;
  return w;
}
const cookieOf = (header: string | null, name: string) => (header ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;
const rows = async (db: D1Database, prefix: string) => (await db.prepare('SELECT key,value FROM keys WHERE key>=? AND key<? ORDER BY key').bind(prefix, `${prefix}\uffff`).all<{ key: string; value: string }>()).results;
const linkedId = async (subject: string) => (await onNext.http.linkedIdentityHeaders({ store: world.next, config: onNext.contract.identityLinkConfig(settings) }, { identity: { ...PROVIDER, subject, sessionId: 'lookup', expiresAt: Date.now() + 60_000 } }, 'display@provider.invalid')).get('oai-authenticated-user-id');

/** The fixture front door for all three names. It adds nothing to a response and decides nothing about the link. */
async function serve(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'oron-link-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=oron-link-e2e', '-addext', `subjectAltName=${Object.values(HOSTS).map(name => `DNS:${name}`).join(',')}`, '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
  const server = createServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }, (incoming, outgoing) => {
    void (async () => {
      const name = (incoming.headers.host ?? '').replace(/:443$/, ''), host = name === HOSTS.sites ? 'sites' : name === HOSTS.next ? 'next' : null;
      const note = (status: number) => world.seen.push({ host: name, method: incoming.method ?? '', url: incoming.url ?? '', origin: incoming.headers.origin ?? null, site: (incoming.headers['sec-fetch-site'] as string | undefined) ?? null, status });
      const step = /^\/account-link\/([^/?#]+)(?:\?.*)?$/.exec(incoming.url ?? '')?.[1];
      if (!host || !step || (incoming.method !== 'GET' && incoming.method !== 'POST')) {
        const page = name === HOSTS.foreign && incoming.method === 'GET';
        note(page ? 200 : 404);
        outgoing.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(page ? '<!doctype html><title>Synthetic foreign site</title><p>Synthetic foreign site.</p>' : 'Not found.');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const headers = new Headers();
      for (const [key, value] of Object.entries(incoming.headers)) if (typeof value === 'string' && !key.startsWith(':')) headers.set(key, value);
      const request = new Request(`https://${name}${incoming.url}`, { method: incoming.method, headers, body: incoming.method === 'POST' ? Buffer.concat(chunks) : undefined });
      // The Sites platform: caller identity headers are dropped, and its own session becomes the injected headers.
      const platform = new Headers(headers);
      for (const key of [...platform.keys()]) if (key.startsWith('oai-authenticated-')) platform.delete(key);
      const sitesUser = host === 'sites' ? world.sitesSessions.get(cookieOf(headers.get('cookie'), SITES_COOKIE) ?? '') : undefined;
      if (sitesUser) { platform.set('oai-authenticated-user-id', sitesUser); platform.set('oai-authenticated-user-email', `${sitesUser}@sites.invalid`); }
      const handler = incoming.method === 'GET' ? route[host].GET : route[host].POST;
      const response = await harness.platformHeaders.run(platform, () => handler(request, { params: Promise.resolve({ step }) }));
      note(response.status);
      const out: Record<string, string | string[]> = {};
      response.headers.forEach((value, key) => { if (key !== 'set-cookie') out[key] = value; });
      if (response.headers.getSetCookie().length) out['set-cookie'] = response.headers.getSetCookie();
      outgoing.writeHead(response.status, out).end(Buffer.from(await response.arrayBuffer()));
    })().catch(() => { outgoing.writeHead(500).end(); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  return (server.address() as { port: number }).port;
}

function chromePath() {
  const named = process.env.ORON_E2E_CHROME;
  if (named) return existsSync(named) ? named : null;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) for (const dir of (process.env.PATH ?? '').split(':')) if (dir && existsSync(join(dir, name))) return join(dir, name);
  return null;
}
const CHROME = chromePath();
const SHOTS = process.env.ORON_E2E_SCREENSHOT_DIR;

/** A minimal DevTools-protocol client over Node's WebSocket: one private Chrome, one browser context per person. */
async function chrome(t: TestContext, port: number) {
  const profile = mkdtempSync(join(tmpdir(), 'oron-link-chrome-'));
  const child = spawn(CHROME!, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
    // The certificate is this test's own, and the three names exist only here. Everything else resolves nowhere.
    '--ignore-certificate-errors', `--host-resolver-rules=${Object.values(HOSTS).map(name => `MAP ${name}:443 127.0.0.1:${port}`).join(', ')}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
    ...(process.env.ORON_E2E_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), 'about:blank'], { stdio: 'ignore' });
  t.after(async () => { child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null) return resolve(null); child.once('exit', resolve); setTimeout(() => child.kill('SIGKILL'), 3000).unref(); }); rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); });
  const portFile = join(profile, 'DevToolsActivePort'), deadline = Date.now() + 20_000;
  while (!existsSync(portFile) || readFileSync(portFile, 'utf8').split('\n').length < 2) { if (Date.now() > deadline || child.exitCode !== null) throw new Error('Chrome did not start.'); await new Promise(resolve => setTimeout(resolve, 50)); }
  const [debugPort, path] = readFileSync(portFile, 'utf8').split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${debugPort}${path}`);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  t.after(() => socket.close());
  let next = 0;
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>(), events: Array<{ sessionId?: string; method: string; params: Record<string, unknown> }> = [];
  socket.onmessage = message => {
    const data = JSON.parse(String(message.data)) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
    if (data.id !== undefined) { const entry = waiting.get(data.id); waiting.delete(data.id); if (data.error) entry?.reject(new Error(data.error.message)); else entry?.resolve(data.result); }
    else if (data.method) events.push({ sessionId: data.sessionId, method: data.method, params: data.params ?? {} });
  };
  const call = <T = Record<string, unknown>>(method: string, params: object = {}, sessionId?: string) => new Promise<T>((resolve, reject) => { const id = next += 1; waiting.set(id, { resolve: resolve as (value: unknown) => void, reject }); socket.send(JSON.stringify({ id, method, params, sessionId })); });

  /** One person's browser: its own cookies and storage. */
  return async function person(name: string) {
    const { browserContextId } = await call<{ browserContextId: string }>('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await call<{ targetId: string }>('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    await call('Page.enable', {}, sessionId);
    await call('Runtime.enable', {}, sessionId);
    let shots = 0;
    const page = {
      async evaluate<T>(expression: string) {
        const result = await call<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value;
      },
      async until(expression: string, what = expression) {
        const end = Date.now() + 15_000;
        for (;;) {
          try { if (await page.evaluate<boolean>(`!!(${expression})`)) return; } catch { /* the page is between documents */ }
          if (Date.now() > end) throw new Error(`${name}: timed out waiting for ${what}; at ${await page.evaluate<string>('location.href').catch(() => '?')}: ${await page.evaluate<string>('document.body.innerText').catch(() => '?')}`);
          await new Promise(resolve => setTimeout(resolve, 40));
        }
      },
      async goto(url: string) {
        const mark = events.length;
        await call('Page.navigate', { url }, sessionId);
        const end = Date.now() + 15_000;
        while (!events.slice(mark).some(event => event.sessionId === sessionId && event.method === 'Page.loadEventFired')) { if (Date.now() > end) throw new Error(`${name}: ${url.split('#')[0]} did not load`); await new Promise(resolve => setTimeout(resolve, 20)); }
      },
      href: () => page.evaluate<string>('location.href'),
      text: (id: string) => page.evaluate<string>(`document.getElementById(${JSON.stringify(id)})?.innerText ?? null`),
      /** Rendered and not hidden, as the person would see it. */
      visible: (id: string) => page.evaluate<boolean>(`(() => { const e = document.getElementById(${JSON.stringify(id)}); return !!e && e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().height > 0; })()`),
      /** A real mouse click in the middle of the element. */
      async click(id: string) {
        const box = await page.evaluate<{ x: number; y: number }>(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 }, sessionId);
      },
      async type(id: string, value: string) { await page.click(id); await call('Input.insertText', { text: value }, sessionId); },
      setCookie: (origin: string, cookieName: string, value: string) => call('Storage.setCookies', { browserContextId, cookies: [{ name: cookieName, value, url: origin, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }] }),
      cookies: async (origin: string) => (await call<{ cookies: Array<{ name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; sameSite?: string }> }>('Storage.getCookies', { browserContextId })).cookies.filter(cookie => cookie.domain === new URL(origin).hostname),
      async shot(label: string) {
        if (!SHOTS) return;
        mkdirSync(SHOTS, { recursive: true });
        const { data } = await call<{ data: string }>('Page.captureScreenshot', { format: 'png' }, sessionId);
        writeFileSync(join(SHOTS, `${name}-${String(shots += 1).padStart(2, '0')}-${label}.png`), Buffer.from(data, 'base64'));
      },
    };
    return page;
  };
}
type Person = Awaited<ReturnType<Awaited<ReturnType<typeof chrome>>>>;

async function signInSites(person: Person, user: string) {
  const id = `sites-session-${user}-${world.sitesSessions.size}`;
  world.sitesSessions.set(id, user);
  await person.setCookie(SITES, SITES_COOKIE, id);
}
async function signInProvider(person: Person, subject: string) {
  const sessionId = `provider-session-${subject}-${world.providerSessions.size}`;
  world.providerSessions.set(sessionId, { identity: { ...PROVIDER, subject, sessionId, expiresAt: Date.now() + 3600_000 }, label: `${subject} (synthetic)` });
  await person.setCookie(NEW, PROVIDER_COOKIE, sessionId);
}
/** New host: open the start page, press start, read the code. */
async function start(person: Person) {
  await person.goto(`${NEW}/account-link/begin`);
  await person.until("document.getElementById('start')", 'the start button');
  await person.click('start');
  await person.until("!document.getElementById('started').hidden && document.getElementById('code').innerText", 'the confirmation code');
  return person.text('code');
}
/** Follow the same-tab link to Sites and wait for its form. */
async function toSites(person: Person) {
  await person.click('approve-same-tab');
  await person.until(`location.origin === ${JSON.stringify(SITES)} && document.getElementById('status') && !/^Checking/.test(document.getElementById('status').innerText)`, 'the Sites approval page');
}
const flowCookies = async (person: Person) => (await person.cookies(NEW)).filter(cookie => cookie.name.startsWith('__Host-oron-link-'));
const skip = CHROME ? false : 'No Chrome found (set ORON_E2E_CHROME).';

test('browser: an owner and a student each link, keep their legacy ID, and see both origins and both accounts', { skip }, async t => {
  const w = freshWorld(), person = await chrome(t, await serve(t));
  for (const [name, legacyId, role, subject] of [['owner', OWNER, 'owner', 'provider-subject-owner'], ['student', STUDENT, 'student', 'provider-subject-student']] as const) {
    const browser = await person(name);
    await signInSites(browser, legacyId);
    await signInProvider(browser, subject);

    // Start page: the exact provider account, before any challenge exists.
    await browser.goto(`${NEW}/account-link/begin`);
    assert.equal(await browser.visible('provider-account'), true);
    for (const shown of [PROVIDER.issuer, PROVIDER.audience, subject]) assert.equal((await browser.text('provider-account')).includes(shown), true);
    await browser.shot('start');
    const code = await start(browser);
    assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/);
    assert.equal(await browser.text('legacy-origin'), SITES);
    assert.equal(await browser.visible('legacy-origin') && await browser.visible('code'), true);
    await browser.shot('code');
    // The flow cookie as Chrome stored it: host-only, Secure, HttpOnly, Lax, Path=/, and out of the page's reach.
    const [cookie, ...others] = await flowCookies(browser);
    assert.equal(others.length, 0);
    assert.deepEqual({ domain: cookie.domain, path: cookie.path, secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite }, { domain: HOSTS.next, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
    assert.equal(await browser.evaluate('document.cookie'), '');

    // Same tab to Sites. The fragment is gone from the address by the time the form shows.
    await toSites(browser);
    assert.equal(await browser.href(), `${SITES}/account-link/approve`);
    assert.equal(await browser.visible('approve'), true);
    assert.equal((await browser.text('account')).startsWith(`${legacyId} (${role})`), true);
    assert.equal(await browser.text('legacy-origin'), SITES);
    assert.equal(await browser.text('target'), NEW);
    for (const id of ['account', 'legacy-origin', 'target', 'code', 'submit']) assert.equal(await browser.visible(id), true, id);
    await browser.shot('sites-approval');
    await browser.type('code', code);
    await browser.click('submit');

    // Back on the new host: the fragment is cleared, and nothing is linked until the button is pressed.
    await browser.until(`location.origin === ${JSON.stringify(NEW)} && document.getElementById('review') && !document.getElementById('review').hidden`, 'the confirmation');
    assert.equal(await browser.href(), `${NEW}/account-link/return`);
    assert.equal(await browser.text('stated'), `${legacyId} (${role})`);
    assert.equal(await browser.text('new-origin'), NEW);
    assert.equal(await browser.text('legacy-origin'), SITES);
    for (const shown of [PROVIDER.issuer, PROVIDER.audience, subject]) assert.equal((await browser.text('provider-account')).includes(shown), true);
    for (const id of ['stated', 'new-origin', 'legacy-origin', 'provider-account', 'confirm']) assert.equal(await browser.visible(id), true, id);
    assert.equal(await browser.evaluate('history.length >= 1 && !location.hash && !location.search'), true);
    assert.equal(await linkedId(subject), null);
    await browser.shot('confirmation');
    await browser.click('confirm');
    await browser.until("/^(Linked|Not linked)/.test(document.getElementById('status').innerText)", 'the result');
    assert.equal(await browser.text('status'), `Linked. This sign-in now opens Oron account ${legacyId} (${role}).`);
    await browser.shot('linked');

    // The legacy ID is what the new host now resolves for this sign-in, and the flow cookie is gone.
    assert.equal(await linkedId(subject), legacyId);
    assert.equal((await flowCookies(browser)).length, 0);
    await browser.goto(`${NEW}/account-link/begin`);
    assert.equal(await browser.text('linked'), `${legacyId} (${role})`);
  }
  assert.equal((await rows(w.next, 'identity-link:map:')).length, 2);
  assert.equal((await w.next.prepare("SELECT value FROM keys WHERE key='owner'").first<{ value: string }>())?.value, OWNER);
  // No request Chrome made carried a query, and the page scripts and policy raised nothing that stopped the flow.
  assert.equal(w.seen.some(entry => /[?#]/.test(entry.url)), false);
  assert.deepEqual([...new Set(w.seen.filter(entry => entry.url.startsWith('/account-link/')).map(entry => entry.status))].sort(), [200]);
});

test('browser: a replayed proof and a foreign origin are denied', { skip }, async t => {
  const w = freshWorld(), person = await chrome(t, await serve(t)), browser = await person('replay');
  await signInSites(browser, OWNER);
  await signInProvider(browser, 'provider-subject-owner');
  const code = await start(browser), [flow] = await flowCookies(browser);

  // Foreign origin, while the flow is open and the person is signed in on both hosts.
  const before = { sites: await rows(w.sites, 'identity-link:'), next: await rows(w.next, 'identity-link:') };
  await browser.goto(`${FOREIGN}/`);
  await browser.until(`location.origin === ${JSON.stringify(FOREIGN)} && document.readyState === 'complete'`, 'the foreign page');
  const challenge = flow.name.slice('__Host-oron-link-'.length);
  const attempts = await browser.evaluate<string[]>(`Promise.all([
    [${JSON.stringify(`${NEW}/account-link/confirm`)}, { challenge: ${JSON.stringify(challenge)}, csrfToken: 'A'.repeat(43), proof: 'a.b.c' }],
    [${JSON.stringify(`${NEW}/account-link/begin`)}, {}],
    [${JSON.stringify(`${SITES}/account-link/prepare`)}, { challenge: ${JSON.stringify(challenge)}, target: 'new-host', binding: 'A'.repeat(43) }],
    [${JSON.stringify(`${SITES}/account-link/approve`)}, { csrfToken: 'A'.repeat(43), code: ${JSON.stringify(code)} }],
  ].flatMap(([url, body]) => [
    fetch(url, { method: 'POST', mode: 'no-cors', credentials: 'include', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(body) }).then(r => r.type, () => 'blocked'),
    fetch(url, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => 'readable ' + r.status, () => 'blocked'),
  ]))`);
  // The foreign page learns nothing from any of them. The simple requests do reach the hosts, which refuse them
  // (checked below), and Chrome then withholds even the opaque response because of the resource policy header.
  // The JSON ones stop at their preflight, which no step answers.
  assert.deepEqual(attempts, Array(8).fill('blocked'));
  const crossSite = w.seen.filter(entry => entry.origin === FOREIGN && entry.method === 'POST');
  assert.deepEqual(w.seen.filter(entry => entry.origin === FOREIGN && entry.method !== 'POST').map(entry => `${entry.method} ${entry.status}`), Array(4).fill('OPTIONS 404'));
  assert.equal(crossSite.length, 4);
  for (const entry of crossSite) assert.deepEqual([entry.method, entry.site, entry.status], ['POST', 'cross-site', 403], entry.url);
  // A form posted from the foreign page as a top-level navigation is refused in view.
  await browser.evaluate(`(() => { const form = document.createElement('form'); form.method = 'post'; form.action = ${JSON.stringify(`${NEW}/account-link/begin`)}; document.body.append(form); form.submit(); })()`);
  await browser.until(`location.origin === ${JSON.stringify(NEW)} && document.readyState === 'complete'`, 'the refused form post');
  assert.equal(await browser.evaluate('document.body.innerText'), '{"ok":false,"reason":"request_rejected"}');
  assert.deepEqual(w.seen.at(-1), { host: HOSTS.next, method: 'POST', url: '/account-link/begin', origin: FOREIGN, site: 'cross-site', status: 403 });
  assert.deepEqual({ sites: await rows(w.sites, 'identity-link:'), next: await rows(w.next, 'identity-link:') }, before);
  await browser.shot('foreign-form-refused');

  // The genuine flow, started before all of that, still completes. Keep the return address and the request as sent.
  await browser.goto(`${NEW}/account-link/begin`);
  const secondCode = await start(browser);
  await toSites(browser);
  await browser.type('code', secondCode);
  await browser.click('submit');
  await browser.until(`location.origin === ${JSON.stringify(NEW)} && document.getElementById('review') && !document.getElementById('review').hidden`, 'the confirmation');
  const [liveFlow] = (await flowCookies(browser)).filter(cookie => cookie.name !== flow.name);
  await browser.evaluate(`(() => { const original = window.fetch; window.fetch = (url, init) => { window.__sent = init.body; return original(url, init); }; })()`);
  await browser.click('confirm');
  await browser.until("/^Linked/.test(document.getElementById('status').innerText)", 'the link');
  const sent = await browser.evaluate<string>('window.__sent'), returnUrl = `${NEW}/account-link/return#proof=${(JSON.parse(sent) as { proof: string }).proof}`;
  const mapped = await rows(w.next, 'identity-link:');

  // Replay 1: the same request again from the same page. The flow cookie is gone, so it is not this browser's flow.
  const again = `fetch('/account-link/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(sent)} }).then(async r => r.status + ' ' + (await r.json()).reason)`;
  assert.equal(await browser.evaluate(again), '409 wrong_session');
  // Replay 2: the flow cookie put back by hand. The challenge and the proof are spent.
  await browser.setCookie(NEW, liveFlow.name, liveFlow.value);
  assert.equal(await browser.evaluate(again), '409 replayed');
  // Replay 3: the return address opened again, as from history or a copied link. The page offers nothing.
  await browser.goto('about:blank');
  await browser.goto(returnUrl);
  await browser.until("!/^Checking/.test(document.getElementById('status').innerText)", 'the replayed return page');
  assert.equal(await browser.href(), `${NEW}/account-link/return`);
  assert.equal(await browser.visible('confirm'), false);
  assert.match(await browser.text('status'), /^This browser did not start that link/);
  await browser.shot('replay-refused');
  // Replay 4: the same address in another person's browser, signed in as someone else.
  const other = await person('replay-other');
  await signInProvider(other, 'provider-subject-other');
  await other.goto(returnUrl);
  await other.until("!/^Checking/.test(document.getElementById('status').innerText)", 'the pasted return page');
  assert.equal(await other.href(), `${NEW}/account-link/return`);
  assert.equal(await other.visible('confirm'), false);
  assert.deepEqual(await rows(w.next, 'identity-link:'), mapped);
  assert.equal(await linkedId('provider-subject-owner'), OWNER);
  assert.equal(await linkedId('provider-subject-other'), null);
});

test('browser: changing the signed-in account on either host cannot link', { skip }, async t => {
  const w = freshWorld(), person = await chrome(t, await serve(t));
  const nothingLinked = async () => assert.equal((await rows(w.next, 'identity-link:map:')).length + (await rows(w.next, 'identity-link:legacy:')).length, 0);

  // The new-host sign-in changes after Sites approved: the confirmation shows the other account, and confirming is refused.
  const a = await person('switch-provider');
  await signInSites(a, OWNER);
  await signInProvider(a, 'provider-subject-first');
  const code = await start(a);
  await toSites(a);
  await a.type('code', code);
  await signInProvider(a, 'provider-subject-second');
  await a.click('submit');
  await a.until(`location.origin === ${JSON.stringify(NEW)} && document.getElementById('review') && !document.getElementById('review').hidden`, 'the confirmation');
  assert.equal((await a.text('provider-account')).includes('provider-subject-second'), true);
  assert.equal((await a.text('provider-account')).includes('provider-subject-first'), false);
  await a.shot('changed-provider-account-shown');
  await a.click('confirm');
  await a.until("/^(Linked|Not linked)/.test(document.getElementById('status').innerText)", 'the result');
  assert.equal(await a.text('status'), 'Not linked (wrong_session). Start again from this site.');
  assert.equal((await flowCookies(a)).length, 0);
  await a.shot('changed-provider-account-refused');
  await nothingLinked();

  // The same subject signing in again is a new session, and is refused the same way.
  const b = await person('new-session');
  await signInSites(b, OWNER);
  await signInProvider(b, 'provider-subject-third');
  const code2 = await start(b);
  await toSites(b);
  await b.type('code', code2);
  await signInProvider(b, 'provider-subject-third');
  await b.click('submit');
  await b.until(`location.origin === ${JSON.stringify(NEW)} && document.getElementById('review') && !document.getElementById('review').hidden`, 'the confirmation');
  await b.click('confirm');
  await b.until("/^(Linked|Not linked)/.test(document.getElementById('status').innerText)", 'the result');
  assert.equal(await b.text('status'), 'Not linked (wrong_session). Start again from this site.');
  await nothingLinked();

  // The Sites sign-in changes between the approval page (which showed the owner) and the approve button.
  const c = await person('switch-sites');
  await signInSites(c, OWNER);
  await signInProvider(c, 'provider-subject-fourth');
  const code3 = await start(c);
  await toSites(c);
  assert.equal((await c.text('account')).startsWith(`${OWNER} (owner)`), true);
  await c.type('code', code3);
  await signInSites(c, STUDENT);
  await c.click('submit');
  await c.until("/^Not approved/.test(document.getElementById('status').innerText)", 'the refusal');
  assert.equal(await c.text('status'), 'Not approved (wrong_session). Start again from the new site.');
  assert.equal(await c.href(), `${SITES}/account-link/approve`);
  assert.equal(await c.visible('approve'), false);
  await c.shot('changed-sites-account-refused');
  assert.equal((await rows(w.sites, 'identity-link:issued:')).length, 2);
  await nothingLinked();

  // Signed out of Sites: the page asks for sign-in and offers no form.
  const d = await person('signed-out');
  await signInProvider(d, 'provider-subject-fifth');
  await start(d);
  await toSites(d);
  assert.match(await d.text('status'), /^Sign in to Oron here first/);
  assert.equal(await d.visible('approve'), false);
  await nothingLinked();
});

test('browser: with no link configuration, every step on both hosts is not found', { skip }, async t => {
  freshWorld(false);
  const person = await chrome(t, await serve(t)), browser = await person('disabled');
  await signInSites(browser, OWNER);
  await signInProvider(browser, 'provider-subject-owner');
  for (const url of [`${NEW}/account-link/begin`, `${NEW}/account-link/return`, `${SITES}/account-link/approve`]) {
    await browser.goto(url);
    assert.equal(await browser.evaluate('document.body.innerText'), 'Not found.');
  }
  assert.deepEqual(world.seen.map(entry => entry.status), [404, 404, 404]);
});
