/**
 * Account link through the real Next route handler, on two hosts in one process. The route module is loaded
 * twice, each time with its own copy of every application module and its own `cloudflare:workers`: one copy
 * is Sites (platform identity headers, settings from its environment), the other is a composed new host (its
 * runtime comes from an `identityLink` export, as a composition root would supply it). The browser is a
 * cookie jar plus the pages' own scripts, run against a minimal document. Provider, sessions, accounts, keys
 * and stores are synthetic, and nothing reaches a network.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks } from 'node:module';

type HostName = 'sites' | 'next';
type Runtime = import('../lib/host/identity-link/http').IdentityLinkRuntime;
type VerifiedSession = import('../lib/host/identity-link/http').VerifiedSession;
type ProofVerificationKey = import('../lib/host/identity-link/proof').ProofVerificationKey;
type Route = typeof import('../app/account-link/[step]/route');
const harness = { env: { sites: {} as Record<string, unknown>, next: {} as Record<string, unknown> }, platformHeaders: new AsyncLocalStorage<Headers>(), runtime: (() => null) as (request: Request) => Runtime | null };
(globalThis as unknown as { __oronLinkHttp: typeof harness }).__oronLinkHttp = harness;

const workers = (host: HostName) => `data:text/javascript,${encodeURIComponent(`const h=globalThis.__oronLinkHttp;export const env=new Proxy({},{get:(_,name)=>h.env.${host}[name]});export const waitUntil=()=>{};${host === 'next' ? 'export const trustedIdentityHeaders=async()=>new Headers();export const identityLink=request=>h.runtime(request);' : ''}`)}`;
registerHooks({ resolve(specifier, context, nextResolve) {
  const host = /\?host=(sites|next)$/.exec(context.parentURL ?? '')?.[1] as HostName | undefined;
  if (!host) return nextResolve(specifier, context);
  if (specifier === 'cloudflare:workers') return { url: workers(host), shortCircuit: true };
  if (specifier === 'next/headers') return { url: 'data:text/javascript,export const headers=async()=>globalThis.__oronLinkHttp.platformHeaders.getStore()??new Headers();', shortCircuit: true };
  const resolved = nextResolve(specifier, context);
  // Application modules stay inside their host's copy of the module graph.
  return resolved.url.startsWith('file:') && !resolved.url.includes('/node_modules/') && !resolved.url.includes('?') ? { ...resolved, url: `${resolved.url}?host=${host}` } : resolved;
} });
const load = <T>(path: string, host: HostName) => import(`${path}?host=${host}`) as Promise<T>;

const { createFixtureD1 } = await import('../lib/host/vercel/fixture-d1');
const { FIXTURE_SCHEMA } = await import('../lib/host/vercel/fixture-schema');
const route = { sites: await load<Route>('../app/account-link/[step]/route.ts', 'sites'), next: await load<Route>('../app/account-link/[step]/route.ts', 'next') };
const onNext = {
  contract: await load<typeof import('../lib/host/identity-link/contract')>('../lib/host/identity-link/contract.ts', 'next'),
  http: await load<typeof import('../lib/host/identity-link/http')>('../lib/host/identity-link/http.ts', 'next'),
  bindings: await load<typeof import('../lib/host/identity-link/sites')>('../lib/host/identity-link/sites.ts', 'next'),
  workspace: await load<typeof import('../lib/oron/student-workspace')>('../lib/oron/student-workspace.ts', 'next'),
};
const onSites = {
  http: await load<typeof import('../lib/host/identity-link/http')>('../lib/host/identity-link/http.ts', 'sites'),
  workspace: await load<typeof import('../lib/oron/student-workspace')>('../lib/oron/student-workspace.ts', 'sites'),
};

const SITES = 'https://oron-sites.example.test', NEW = 'https://oron-new.example.test', EVIL = 'https://attacker.example.test';
const ORIGIN = { sites: SITES, next: NEW };
const OWNER = 'synthetic-sites-owner', STUDENT = 'synthetic-sites-student', STUDENT_2 = 'synthetic-sites-student-2', STRANGER = 'synthetic-sites-stranger';
const PROVIDER = { issuer: 'https://issuer.synthetic.invalid', audience: 'synthetic-oron-client' };
const PROVIDER_COOKIE = '__Host-synthetic-provider-session';
const settings = {
  proofIssuer: `${SITES}/identity-link`, legacyOrigin: SITES, legacyApprovePath: '/account-link/approve', providers: [PROVIDER],
  targets: [{ id: 'new-host', audience: `${NEW}/identity-link`, origin: NEW, returnPath: '/account-link/return' }],
  challengeTtlMs: 600_000, proofTtlMs: 120_000, clockSkewMs: 5_000,
};
// A synthetic key made in this process. Sites receives the private half as a setting; the new host only the public half.
const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
const signingSetting = JSON.stringify({ ...await crypto.subtle.exportKey('jwk', pair.privateKey), kid: 'synthetic-http-1' });
const verification = (): ProofVerificationKey => ({ keyId: 'synthetic-http-1', key: pair.publicKey, notBefore: Date.now() - 3600_000, notAfter: Date.now() + 3600_000 });

type World = { sites: D1Database; next: D1Database; sessions: Map<string, VerifiedSession>; keys: ProofVerificationKey[]; requests: string[] };
function world(options: { sitesConfigured?: boolean; nextConfigured?: boolean } = {}): World {
  const database = () => createFixtureD1(FIXTURE_SCHEMA, db => { db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").run(OWNER, Date.now()); });
  const w: World = { sites: database(), next: database(), sessions: new Map(), keys: [verification()], requests: [] };
  const enrollment = { STUDENT_JOURNAL_PARTICIPANTS: JSON.stringify([STUDENT, STUDENT_2]) };
  harness.env.sites = { DB: w.sites, ...enrollment, ...(options.sitesConfigured === false ? {} : { IDENTITY_LINK_CONFIG: JSON.stringify(settings), IDENTITY_LINK_SIGNING_KEY: signingSetting }) };
  harness.env.next = { DB: w.next, ...enrollment };
  const config = onNext.contract.identityLinkConfig(settings);
  // What the new host's composition root would return: its store, its public keys, and its own session verifier.
  harness.runtime = () => options.nextConfigured === false ? null : {
    role: 'new-host', config, store: w.next, targetId: 'new-host', keys: w.keys, directory: onNext.bindings.storeAccountDirectory,
    session: async request => w.sessions.get(cookieOf(request.headers.get('cookie'), PROVIDER_COOKIE) ?? '') ?? null,
  };
  current = w;
  return w;
}
let current: World;
const cookieOf = (header: string | null, name: string) => (header ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;

/** One browser profile: cookies per origin, and the Sites platform session it holds (null when signed out). */
type Browser = { jar: Record<HostName, Map<string, string>>; sitesUser: string | null };
const browser = (sitesUser: string | null): Browser => ({ jar: { sites: new Map(), next: new Map() }, sitesUser });
function signIn(w: World, b: Browser, subject: string, sessionId = `session-${subject}-${w.sessions.size}`) {
  w.sessions.set(sessionId, { identity: { ...PROVIDER, subject, sessionId, expiresAt: Date.now() + 3600_000 }, label: `${subject} (synthetic)` });
  b.jar.next.set(PROVIDER_COOKIE, sessionId);
}

type Send = { body?: string; contentType?: string; origin?: string | null; secFetchSite?: string | null; headers?: Record<string, string>; cookies?: boolean };
async function send(host: HostName, b: Browser, method: 'GET' | 'POST' | 'PUT', path: string, options: Send = {}) {
  const headers = new Headers(options.headers);
  if (options.cookies !== false && b.jar[host].size) headers.set('cookie', [...b.jar[host]].map(([name, value]) => `${name}=${value}`).join('; '));
  if (method !== 'GET') {
    if (options.origin !== null) headers.set('origin', options.origin ?? ORIGIN[host]);
    if (options.secFetchSite !== null) headers.set('sec-fetch-site', options.secFetchSite ?? 'same-origin');
    headers.set('content-type', options.contentType ?? 'application/json');
  }
  const request = new Request(`${ORIGIN[host]}${path}`, { method, headers, body: method === 'GET' ? undefined : options.body ?? '' });
  current.requests.push(`${method} ${request.url}`);
  // The Sites platform removes any identity header the caller sent and injects its own from its session.
  const platform = new Headers(headers);
  for (const name of [...platform.keys()]) if (name.startsWith('oai-authenticated-')) platform.delete(name);
  if (host === 'sites' && b.sitesUser) { platform.set('oai-authenticated-user-id', b.sitesUser); platform.set('oai-authenticated-user-email', `${b.sitesUser}@sites.invalid`); }
  const step = path.split('?')[0].slice('/account-link/'.length);
  const handler = method === 'GET' ? route[host].GET : route[host].POST;
  const response = await harness.platformHeaders.run(platform, () => handler(request, { params: Promise.resolve({ step }) }));
  // Every response, whatever its status: private, uncached, no referrer, not framed, not sniffed.
  assert.equal(response.headers.get('cache-control'), 'private, no-store', path);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer', path);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
  assert.equal(response.headers.get('x-frame-options'), 'DENY', path);
  assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'.*frame-ancestors 'none'/, path);
  for (const cookie of response.headers.getSetCookie()) {
    const [first, ...attributes] = cookie.split(';').map(part => part.trim());
    const name = first.slice(0, first.indexOf('=')), value = first.slice(first.indexOf('=') + 1);
    assert.match(name, /^__Host-oron-link-[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(attributes.filter(a => !a.startsWith('Max-Age=')).sort(), ['HttpOnly', 'Path=/', 'SameSite=Lax', 'Secure']);
    const maxAge = Number(attributes.find(a => a.startsWith('Max-Age='))?.slice(8));
    assert.equal(maxAge >= 0 && maxAge <= 600, true);
    if (maxAge === 0) b.jar[host].delete(name); else b.jar[host].set(name, value);
  }
  return response;
}
const post = (host: HostName, b: Browser, step: string, body: unknown, options: Send = {}) => send(host, b, 'POST', `/account-link/${step}`, { body: JSON.stringify(body), ...options });
const reasonOf = async (response: Response) => `${response.status} ${((await response.json()) as { ok: boolean; reason?: string }).reason ?? 'ok'}`;

/** Loads a page in a tab and runs the script the page shipped, against a minimal document. */
type Element = { textContent: string; hidden: boolean; disabled: boolean; value: string; listeners: Record<string, (event: { preventDefault(): void }) => void>; addEventListener(type: string, listener: (event: { preventDefault(): void }) => void): void };
async function openTab(host: HostName, b: Browser, address: string) {
  const url = new URL(address);
  assert.equal(url.origin, ORIGIN[host]);
  assert.equal(url.search, '');
  // The fragment is the browser's alone: the request carries the path only.
  const response = await send(host, b, 'GET', url.pathname);
  const html = await response.text(), events: string[] = [], pending: Promise<unknown>[] = [];
  const elements: Record<string, Element> = {};
  for (const [, attributes, inner] of html.matchAll(/<[a-z]+ ([^>]*\bid="[a-z-]+"[^>]*)>([^<]*)/g)) {
    const element: Element = { textContent: decode(inner), hidden: /\bhidden\b/.test(attributes), disabled: false, value: '', listeners: {}, addEventListener(type, listener) { this.listeners[type] = listener; } };
    elements[/\bid="([a-z-]+)"/.exec(attributes)![1]] = element;
  }
  const tab = { status: response.status, html, elements, events, location: { hash: url.hash, pathname: url.pathname, replaced: null as string | null, replace(next: string) { this.replaced = next; events.push('navigate'); } },
    async settle() { for (let i = 0; i < 6; i++) { await Promise.all(pending.splice(0)); await new Promise(resolve => setImmediate(resolve)); } },
    async act(id: string, type: 'click' | 'submit') { elements[id].listeners[type]({ preventDefault() {} }); await this.settle(); } };
  const script = /<script nonce="([^"]+)">([\s\S]*?)<\/script>/.exec(html);
  if (script) {
    // The only script the policy allows is the one carrying this response's nonce.
    assert.equal(response.headers.get('content-security-policy')?.includes(`script-src 'nonce-${script[1]}'`), true);
    vm.runInNewContext(script[2], { location: tab.location, URLSearchParams, atob,
      history: { replaceState(_state: unknown, _title: string, path: string) { assert.equal(path, url.pathname); tab.location.hash = ''; events.push('fragment-cleared'); } },
      document: { getElementById: (id: string) => elements[id] },
      fetch(path: string, init: { method: string; headers: Record<string, string>; body: string }) {
        // A fetch can only happen once the address no longer holds the fragment.
        assert.equal(tab.location.hash, '');
        events.push(`fetch ${path}`);
        const sent = send(host, b, 'POST', path, { body: init.body, contentType: init.headers['content-type'] }).then(async result => { const value = await result.json(); return { json: async () => value }; });
        pending.push(sent);
        return sent;
      } });
    await tab.settle();
  }
  return tab;
}
const decode = (text: string) => text.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
const text = (html: string, id: string) => decode(new RegExp(`id="${id}"[^>]*>([^<]*)`).exec(html)?.[1] ?? '');

/** The new host's begin step, as the start button's script sends it. */
async function begin(b: Browser) {
  const response = await post('next', b, 'begin', {});
  const html = await response.text(), value = JSON.parse(html) as { code?: string; approveUrl?: string };
  return { status: response.status, html, code: value.code ?? '', approveUrl: value.approveUrl ?? '', challengeId: new URLSearchParams(new URL(value.approveUrl ?? `${SITES}/#`).hash.slice(1)).get('challenge') ?? '' };
}
/** The Sites approval page, with the person typing the code. Returns the address Sites sends the browser back to. */
async function approve(b: Browser, started: { code: string; approveUrl: string }) {
  const tab = await openTab('sites', b, started.approveUrl);
  if (tab.elements.approve.hidden) return { tab, returnUrl: null };
  tab.elements.code.value = started.code;
  await tab.act('approve', 'submit');
  return { tab, returnUrl: tab.location.replaced };
}
/** The new host's return page, and the person pressing the confirm button if it is offered. */
async function finish(b: Browser, returnUrl: string) {
  const tab = await openTab('next', b, returnUrl);
  if (!tab.elements.review.hidden) await tab.act('confirm', 'click');
  return tab;
}
const rows = async (db: D1Database, prefix: string) => (await db.prepare('SELECT key,value FROM keys WHERE key>=? AND key<? ORDER BY key').bind(prefix, `${prefix}\uffff`).all<{ key: string; value: string }>()).results;
const linkedId = async (w: World, b: Browser) => (await onNext.http.linkedIdentityHeaders({ store: w.next, config: onNext.contract.identityLinkConfig(settings) }, w.sessions.get(b.jar.next.get(PROVIDER_COOKIE) ?? '') ?? null, 'display@provider.invalid')).get('oai-authenticated-user-id');
const flowCookies = (b: Browser) => [...b.jar.next.keys()].filter(name => name.startsWith('__Host-oron-link-'));

test('the two hosts are separate module graphs, and an unconfigured host has no link routes', async () => {
  assert.notEqual(onSites.http, onNext.http);
  assert.notEqual(route.sites, route.next);
  const steps: Array<['GET' | 'POST', string]> = [['GET', 'begin'], ['POST', 'begin'], ['GET', 'approve'], ['POST', 'prepare'], ['POST', 'approve'], ['GET', 'return'], ['POST', 'confirm']];
  const b = browser(OWNER);

  let w = world({ sitesConfigured: false, nextConfigured: false });
  signIn(w, b, 'provider-subject-a');
  for (const host of ['sites', 'next'] as const) for (const [method, step] of steps) assert.equal((await send(host, b, method, `/account-link/${step}`, { body: '{}' })).status, 404, `${host} ${method} ${step}`);
  // A malformed setting is the same as none: no key means no approval route.
  w = world();
  for (const broken of [{ IDENTITY_LINK_SIGNING_KEY: '{"kty":"OKP"}' }, { IDENTITY_LINK_SIGNING_KEY: undefined }, { IDENTITY_LINK_CONFIG: JSON.stringify({ ...settings, legacyOrigin: 'https://*.example.test' }) }, { IDENTITY_LINK_CONFIG: 'not json' }]) {
    harness.env.sites = { ...harness.env.sites, IDENTITY_LINK_CONFIG: JSON.stringify(settings), IDENTITY_LINK_SIGNING_KEY: signingSetting, ...broken };
    assert.equal((await send('sites', b, 'GET', '/account-link/approve')).status, 404);
  }

  // Configured: each host serves only its own role's steps, by the right method, and nothing with a query string.
  w = world();
  signIn(w, b, 'provider-subject-a');
  const served = { sites: ['GET approve', 'POST prepare', 'POST approve'], next: ['GET begin', 'POST begin', 'GET return', 'POST confirm'] };
  for (const host of ['sites', 'next'] as const) for (const [method, step] of steps) {
    const status = (await send(host, b, method, `/account-link/${step}`, { body: '{}', origin: EVIL })).status;
    const expected = served[host].includes(`${method} ${step}`) ? (method === 'GET' ? [200] : [403]) : served[host].some(entry => entry.endsWith(` ${step}`)) ? [405] : [404];
    assert.deepEqual([status], expected, `${host} ${method} ${step}`);
  }
  assert.equal((await send('next', b, 'GET', '/account-link/unknown')).status, 404);
  assert.equal((await send('next', b, 'PUT', '/account-link/begin')).status, 405);
  for (const [host, path] of [['next', '/account-link/begin?subject=x'], ['next', '/account-link/return?proof=x'], ['sites', '/account-link/approve?challenge=x']] as const) assert.equal((await send(host, b, 'GET', path)).status, 400);
  assert.equal((await rows(w.next, 'identity-link:')).length + (await rows(w.sites, 'identity-link:')).length, 0);
});

test('owner and student continuity: each links through both hosts to its own canonical ID, same tab', async () => {
  const w = world();
  const ownerBrowser = browser(OWNER), studentBrowser = browser(STUDENT);
  signIn(w, ownerBrowser, 'provider-subject-owner');
  signIn(w, studentBrowser, 'provider-subject-student');

  // The start page names the exact verified provider account before anything is opened.
  const startPage = await send('next', ownerBrowser, 'GET', '/account-link/begin');
  const startHtml = await startPage.text();
  for (const shown of [PROVIDER.issuer, PROVIDER.audience, 'provider-subject-owner']) assert.equal(decode(startHtml).includes(shown), true);
  assert.equal((await rows(w.next, 'identity-link:')).length, 0);
  assert.equal(await linkedId(w, ownerBrowser), null);

  const started = await begin(ownerBrowser);
  assert.equal(started.status, 200);
  assert.match(started.code, /^[A-HJ-NP-Z2-9]{8}$/);
  assert.equal(flowCookies(ownerBrowser).length, 1);
  // The address to Sites carries its reference in the fragment and no code, verifier or form token anywhere.
  const approveUrl = new URL(started.approveUrl), [verifier, formToken] = ownerBrowser.jar.next.get(flowCookies(ownerBrowser)[0])!.split('.');
  assert.equal(`${approveUrl.origin}${approveUrl.pathname}${approveUrl.search}`, `${SITES}/account-link/approve`);
  for (const secret of [started.code, verifier, formToken]) assert.equal(started.approveUrl.includes(secret), false);
  assert.equal(started.html.includes(verifier) || started.html.includes(formToken), false);

  // Same tab: the browser goes to Sites, which shows its own signed-in account, and comes back with the proof.
  const approval = await approve(ownerBrowser, started);
  assert.deepEqual(approval.tab.events, ['fragment-cleared', 'fetch /account-link/prepare', 'fetch /account-link/approve', 'navigate']);
  assert.equal(approval.tab.elements.account.textContent.startsWith(`${OWNER} (owner)`), true);
  assert.equal(approval.tab.elements.target.textContent, NEW);
  const returnUrl = new URL(approval.returnUrl!);
  assert.equal(`${returnUrl.origin}${returnUrl.pathname}${returnUrl.search}`, `${NEW}/account-link/return`);
  assert.match(returnUrl.hash, /^#proof=/);

  const returned = await finish(ownerBrowser, approval.returnUrl!);
  // The fragment is cleared before the proof is sent, and the page showed both accounts before the button worked.
  assert.deepEqual(returned.events, ['fragment-cleared', 'fetch /account-link/confirm']);
  assert.equal(returned.location.hash, '');
  assert.equal(returned.elements.stated.textContent, `${OWNER} (owner)`);
  assert.equal(decode(returned.html).includes('provider-subject-owner'), true);
  assert.equal(returned.elements.status.textContent, `Linked. This sign-in now opens Oron account ${OWNER} (owner).`);
  assert.equal(flowCookies(ownerBrowser).length, 0);

  // The student, in another browser. A forged identity header naming the owner is not the platform's and changes nothing.
  const studentStart = await begin(studentBrowser);
  const forged = await post('sites', studentBrowser, 'prepare', Object.fromEntries(new URLSearchParams(new URL(studentStart.approveUrl).hash.slice(1))), { headers: { 'oai-authenticated-user-id': OWNER, 'x-oron-user': OWNER } });
  assert.deepEqual(((await forged.json()) as { account: unknown }).account, { userId: STUDENT, role: 'student', label: `${STUDENT}@sites.invalid` });
  const studentApproval = await approve(studentBrowser, studentStart);
  assert.equal(studentApproval.tab.elements.account.textContent.startsWith(`${STUDENT} (student)`), true);
  const studentReturned = await finish(studentBrowser, studentApproval.returnUrl!);
  assert.equal(studentReturned.elements.status.textContent, `Linked. This sign-in now opens Oron account ${STUDENT} (student).`);

  // Continuity: each provider session now yields exactly its canonical ID, and a third session yields none.
  assert.equal(await linkedId(w, ownerBrowser), OWNER);
  assert.equal(await linkedId(w, studentBrowser), STUDENT);
  const outsider = browser(null);
  signIn(w, outsider, 'provider-subject-other');
  assert.equal(await linkedId(w, outsider), null);
  assert.equal(text(await (await send('next', ownerBrowser, 'GET', '/account-link/begin')).text(), 'linked'), `${OWNER} (owner)`);
  assert.equal((await begin(ownerBrowser)).status, 409);
  assert.equal((await rows(w.next, 'identity-link:map:')).length, 2);
  assert.equal((await w.next.prepare("SELECT value FROM keys WHERE key='owner'").first<{ value: string }>())?.value, OWNER);

  // Nothing was ever sent in a query string or a fragment, and no stored row holds an email address.
  assert.equal(w.requests.some(entry => /[?#]/.test(entry)), false);
  for (const db of [w.sites, w.next]) assert.equal((await rows(db, 'identity-link:')).some(row => /@|email/i.test(row.key + row.value)), false);

  // Signed out on either side, nothing is offered.
  const signedOut = browser(null);
  assert.equal((await send('next', signedOut, 'GET', '/account-link/begin')).status, 401);
  assert.equal((await send('next', signedOut, 'GET', '/account-link/return')).status, 401);
  assert.equal((await begin(signedOut)).status, 401);
  signIn(w, signedOut, 'provider-subject-signed-out-of-sites');
  const noSites = await approve(signedOut, await begin(signedOut));
  assert.equal(noSites.returnUrl, null);
  assert.match(noSites.tab.elements.status.textContent, /^Sign in to Oron here first/);
  const stranger = browser(STRANGER);
  signIn(w, stranger, 'provider-subject-stranger');
  assert.match((await approve(stranger, await begin(stranger))).tab.elements.status.textContent, /not_linkable/);
});

test('multiple tabs: flows in one browser stay separate, and a proof finishes only where its flow began', async () => {
  const w = world();
  const a = browser(OWNER), b = browser(STUDENT);
  signIn(w, a, 'provider-subject-a');
  signIn(w, b, 'provider-subject-b');

  // Two tabs of one browser each open a flow. Each has its own cookie; the second does not replace the first.
  const tab1 = await begin(a), tab2 = await begin(a);
  assert.notEqual(tab1.challengeId, tab2.challengeId);
  assert.deepEqual(flowCookies(a).sort(), [tab1.challengeId, tab2.challengeId].map(id => `__Host-oron-link-${id}`).sort());
  // The tab opened second finishes first, while the first tab's flow is still open: the confirm picks its own cookie.
  const second = await approve(a, tab2);
  assert.match((await finish(a, second.returnUrl!)).elements.status.textContent, /^Linked\. .*synthetic-sites-owner \(owner\)/);
  assert.deepEqual(flowCookies(a), [`__Host-oron-link-${tab1.challengeId}`]);
  // The code of one tab typed for the other tab's challenge is refused at confirm, and ends that flow.
  const crossed = await approve(a, { code: tab2.code, approveUrl: tab1.approveUrl });
  assert.match((await finish(a, crossed.returnUrl!)).elements.status.textContent, /code_mismatch/);
  assert.deepEqual(flowCookies(a), []);

  // Another browser receives a proof it did not start (a pasted or redirected return address).
  const mine = await begin(b), theirs = browser(OWNER);
  signIn(w, theirs, 'provider-subject-c');
  const victimProof = (await approve(b, mine)).returnUrl!;
  const pasted = await finish(theirs, victimProof);
  assert.deepEqual(pasted.events, ['fragment-cleared']);
  assert.match(pasted.elements.status.textContent, /^This browser did not start that link/);
  // Forcing the request by hand fares no better: without the flow's cookie, with another flow's cookie, or in another session.
  const proof = new URL(victimProof).hash.slice('#proof='.length);
  const own = await begin(theirs), ownToken = theirs.jar.next.get(`__Host-oron-link-${own.challengeId}`)!.split('.')[1];
  assert.equal(await reasonOf(await post('next', theirs, 'confirm', { challenge: mine.challengeId, csrfToken: ownToken, proof })), '409 wrong_session');
  assert.equal(await reasonOf(await post('next', theirs, 'confirm', { challenge: own.challengeId, csrfToken: ownToken, proof })), '409 wrong_session');
  const stolenJar = browser(null);
  stolenJar.jar.next = new Map(b.jar.next);
  signIn(w, stolenJar, 'provider-subject-d');
  const [, token] = b.jar.next.get(`__Host-oron-link-${mine.challengeId}`)!.split('.');
  assert.equal(await reasonOf(await post('next', stolenJar, 'confirm', { challenge: mine.challengeId, csrfToken: token, proof })), '409 wrong_session');
  // A new provider session in the right browser is not the session that opened the challenge.
  const resumed: Browser = { jar: { sites: b.jar.sites, next: new Map(b.jar.next) }, sitesUser: STUDENT };
  signIn(w, resumed, 'provider-subject-b', 'a-later-session-of-b');
  assert.equal(await reasonOf(await post('next', resumed, 'confirm', { challenge: mine.challengeId, csrfToken: token, proof })), '409 wrong_session');
  // A wrong form token in the right browser and session.
  const wrongToken = await post('next', b, 'confirm', { challenge: mine.challengeId, csrfToken: ownToken, proof }, {});
  assert.equal(await reasonOf(wrongToken), '409 wrong_session');
  assert.equal(await linkedId(w, b), null);
  assert.equal(await linkedId(w, theirs), null);
  assert.equal((await rows(w.next, 'identity-link:map:')).length, 1);

  // More open flows than the limit: the older cookies are dropped, the newest flow works.
  const many = browser(STUDENT_2);
  signIn(w, many, 'provider-subject-many');
  for (let i = 0; i < 4; i++) await begin(many);
  assert.equal(flowCookies(many).length, 4);
  const last = await begin(many);
  assert.deepEqual(flowCookies(many), [`__Host-oron-link-${last.challengeId}`]);
  assert.match((await finish(many, (await approve(many, last)).returnUrl!)).elements.status.textContent, /synthetic-sites-student-2 \(student\)/);
});

test('cross-origin and malformed calls are refused on every state-changing step, and change nothing', async () => {
  const w = world(), b = browser(OWNER);
  signIn(w, b, 'provider-subject-a');
  const started = await begin(b), reference = Object.fromEntries(new URLSearchParams(new URL(started.approveUrl).hash.slice(1)));
  const before = { sites: await rows(w.sites, 'identity-link:'), next: await rows(w.next, 'identity-link:') };
  const hostile: Send[] = [{ origin: EVIL }, { origin: null }, { origin: 'null' }, { secFetchSite: 'cross-site' }, { secFetchSite: 'same-site' }, { origin: `${NEW}.attacker.example.test` }, { origin: SITES.replace('https:', 'http:') }];

  for (const options of hostile) {
    assert.equal(await reasonOf(await post('next', b, 'begin', {}, options)), '403 request_rejected');
    assert.equal(await reasonOf(await post('sites', b, 'prepare', reference, options)), '403 request_rejected');
    assert.equal(await reasonOf(await post('sites', b, 'approve', { csrfToken: 'A'.repeat(43), code: started.code }, options)), '403 request_rejected');
    assert.equal(await reasonOf(await post('next', b, 'confirm', { challenge: started.challengeId, csrfToken: 'A'.repeat(43), proof: 'a.b.c' }, options)), '403 request_rejected');
  }
  // What a browser sends for a same-origin form post under no-referrer: refused, which is why the pages use fetch.
  assert.equal((await send('next', b, 'POST', '/account-link/begin', { contentType: 'application/x-www-form-urlencoded', origin: 'null' })).status, 403);
  // The other host's origin is not this host's origin, in either direction.
  assert.equal(await reasonOf(await post('sites', b, 'prepare', reference, { origin: NEW })), '403 request_rejected');
  assert.equal(await reasonOf(await post('next', b, 'confirm', { challenge: started.challengeId, csrfToken: 'A'.repeat(43), proof: 'a.b.c' }, { origin: SITES })), '403 request_rejected');
  // A form post (what a cross-site page can send without a preflight) is not accepted where JSON is expected.
  for (const contentType of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data']) {
    assert.equal(await reasonOf(await post('next', b, 'begin', {}, { contentType })), '400 invalid_request');
    assert.equal(await reasonOf(await post('sites', b, 'prepare', reference, { contentType })), '400 invalid_request');
    assert.equal(await reasonOf(await post('sites', b, 'approve', { csrfToken: 'A'.repeat(43), code: started.code }, { contentType })), '400 invalid_request');
    assert.equal(await reasonOf(await post('next', b, 'confirm', { challenge: started.challengeId, csrfToken: 'A'.repeat(43), proof: 'a.b.c' }, { contentType })), '400 invalid_request');
  }
  assert.equal(await reasonOf(await send('next', b, 'POST', '/account-link/confirm', { body: `{"challenge":"${'x'.repeat(5000)}"}` })), '400 invalid_request');
  assert.equal(await reasonOf(await post('sites', b, 'prepare', { ...reference, target: 'https://attacker.example.test/' })), '400 invalid_request');
  // No cookie, no flow: the request names a challenge but the browser does not hold it.
  assert.equal(await reasonOf(await post('next', b, 'confirm', { challenge: started.challengeId, csrfToken: 'A'.repeat(43), proof: 'a.b.c' }, { cookies: false })), '409 wrong_session');
  // An approval form token that was never issued.
  assert.equal(await reasonOf(await post('sites', b, 'approve', { csrfToken: 'A'.repeat(43), code: started.code })), '409 replayed');
  assert.deepEqual({ sites: await rows(w.sites, 'identity-link:'), next: await rows(w.next, 'identity-link:') }, before);

  // After all of that the genuine flow still completes.
  assert.match((await finish(b, (await approve(b, started)).returnUrl!)).elements.status.textContent, /^Linked\./);
});

test('revocation and races: a revoked student or key links nothing, and concurrent calls have one winner', async () => {
  const w = world();
  const noLinks = async () => assert.equal((await rows(w.next, 'identity-link:map:')).length + (await rows(w.next, 'identity-link:legacy:')).length, 0);
  let n = 0;
  const ready = async (sitesUser: string) => {
    const b = browser(sitesUser);
    signIn(w, b, `provider-subject-${n += 1}`);
    const started = await begin(b);
    return { b, started, returnUrl: (await approve(b, started)).returnUrl! };
  };

  // The owner revokes the student on the new host after Sites issued the proof.
  const revokedThere = await ready(STUDENT);
  assert.equal(await onNext.workspace.updateStudentAccess(OWNER, STUDENT, false, null), true);
  assert.match((await finish(revokedThere.b, revokedThere.returnUrl)).elements.status.textContent, /^Not linked \(not_linkable\)/);
  assert.equal(flowCookies(revokedThere.b).length, 0);
  await noLinks();
  // The owner revokes the student on Sites between the approval page and the approve button.
  const revokedHere = browser(STUDENT_2);
  signIn(w, revokedHere, 'provider-subject-revoked-on-sites');
  const pending = await begin(revokedHere), tab = await openTab('sites', revokedHere, pending.approveUrl);
  assert.equal(await onSites.workspace.updateStudentAccess(OWNER, STUDENT_2, false, null), true);
  tab.elements.code.value = pending.code;
  await tab.act('approve', 'submit');
  assert.equal(tab.location.replaced, null);
  assert.match(tab.elements.status.textContent, /not_linkable/);
  assert.equal((await rows(w.sites, 'identity-link:issued:')).length, 1);

  // The signing key is revoked on the new host while an unexpired proof is in flight.
  const inFlight = await ready(OWNER);
  w.keys[0] = { ...w.keys[0], revoked: true };
  assert.match((await finish(inFlight.b, inFlight.returnUrl)).elements.status.textContent, /^Not linked \(invalid_proof\)/);
  await noLinks();
  w.keys[0] = verification();

  // One proof confirmed from two tabs at once: one link, one refusal.
  const twice = await ready(OWNER), proof = new URL(twice.returnUrl).hash.slice(7);
  const [, token] = twice.b.jar.next.get(`__Host-oron-link-${twice.started.challengeId}`)!.split('.');
  const body = { challenge: twice.started.challengeId, csrfToken: token, proof };
  const confirms = await Promise.all([post('next', twice.b, 'confirm', body), post('next', twice.b, 'confirm', body), post('next', twice.b, 'confirm', body)]);
  assert.deepEqual((await Promise.all(confirms.map(reasonOf))).sort(), ['200 ok', '409 replayed', '409 replayed']);
  assert.equal((await rows(w.next, 'identity-link:map:')).length, 1);

  // Two Sites accounts approve one challenge at once: one proof is issued.
  const racer = browser(OWNER), other = browser(STUDENT_2);
  signIn(w, racer, 'provider-subject-racer');
  assert.equal(await onSites.workspace.updateStudentAccess(OWNER, STUDENT_2, true, (await w.sites.prepare("SELECT value FROM keys WHERE key LIKE 'student-workspace-access:%'").first<{ value: string }>())!.value), true);
  const contested = await begin(racer), reference = Object.fromEntries(new URLSearchParams(new URL(contested.approveUrl).hash.slice(1)));
  const tickets = await Promise.all([racer, other].map(async who => ((await (await post('sites', who, 'prepare', reference)).json()) as { csrfToken: string }).csrfToken));
  const approvals = await Promise.all([racer, other].map((who, i) => post('sites', who, 'approve', { csrfToken: tickets[i], code: contested.code })));
  assert.deepEqual((await Promise.all(approvals.map(reasonOf))).sort(), ['200 ok', '409 replayed']);

  // A revocation on the new host racing the confirm: either order, but never a link for a revoked student.
  const w2 = world(), racing = browser(STUDENT);
  signIn(w2, racing, 'provider-subject-racing');
  const open = await begin(racing), back = (await approve(racing, open)).returnUrl!;
  const [, formToken] = racing.jar.next.get(`__Host-oron-link-${open.challengeId}`)!.split('.');
  const [confirmed, revoked] = await Promise.all([post('next', racing, 'confirm', { challenge: open.challengeId, csrfToken: formToken, proof: new URL(back).hash.slice(7) }), onNext.workspace.updateStudentAccess(OWNER, STUDENT, false, null)]);
  assert.equal(revoked, true);
  const outcome = await reasonOf(confirmed), maps = (await rows(w2.next, 'identity-link:map:')).length, reverse = (await rows(w2.next, 'identity-link:legacy:')).length;
  assert.equal(['200 ok', '409 not_linkable', '409 account_changed'].includes(outcome), true, outcome);
  assert.deepEqual([maps, reverse], outcome === '200 ok' ? [1, 1] : [0, 0]);
});
