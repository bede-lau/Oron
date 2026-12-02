/**
 * Provider sign-in and account linking in a real browser, over real HTTPS. Run it by name:
 *
 *   node --experimental-loader ./tests/node-loader.mjs --test tests/oidc-browser.e2e.ts
 *
 * What is real: the new host's composition root `lib/host/vercel/oidc-composition.ts` (it is this host's
 * `cloudflare:workers`, as next.config.ts aliases it under ORON_HOST_AUTH=oidc), reading its settings from the
 * process environment; the Next route modules `app/host-auth/[action]`, `app/host-access/[action]` and
 * `app/account-link/[step]`; `app/chatgpt-auth.ts` and `lib/oron/student-workspace.ts`, which a test-only
 * address `/__whoami` calls to show what an application request sees; a headless Chrome; and the HTTPS calls
 * the host makes to the issuer's token and key addresses.
 * What is a fixture: the HTTPS front door (temporary self-signed certificate, one local port); the issuer
 * (tests/oidc-synthetic-issuer.ts, with a page that lists synthetic accounts); the Sites platform (a synthetic
 * session cookie turned into platform identity headers); accounts, keys and both stores (the new host's is the
 * base composition's synthetic fixture store). No real provider, credential or data; nothing leaves the machine.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request as httpsRequest } from 'node:https';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chrome, CHROME, type Person } from './e2e-chrome';
import { createSyntheticIssuer } from './oidc-synthetic-issuer';

type HostName = 'sites' | 'next';
const HOSTS = { sites: 'oron-sites.test', next: 'oron-new.test', idp: 'oron-idp.test', foreign: 'oron-attacker.test' };
const SITES = `https://${HOSTS.sites}`, NEW = `https://${HOSTS.next}`, IDP = `https://${HOSTS.idp}`, FOREIGN = `https://${HOSTS.foreign}`;
const CLIENT = 'synthetic-oron-client', STUDENT = 'synthetic-sites-student';
const SITES_COOKIE = '__Host-synthetic-sites-session', SESSION = '__Host-oron-session';

const harness = { sitesEnv: {} as Record<string, unknown>, requestHeaders: new AsyncLocalStorage<Headers>() };
(globalThis as unknown as { __oronOidcBrowser: typeof harness }).__oronOidcBrowser = harness;
const sitesWorkers = `data:text/javascript,${encodeURIComponent('const h=globalThis.__oronOidcBrowser;export const env=new Proxy({},{get:(_,name)=>h.sitesEnv[name]});export const waitUntil=()=>{};')}`;
registerHooks({ resolve(specifier, context, nextResolve) {
  const host = /\?oidc-host=(sites|next)$/.exec(context.parentURL ?? '')?.[1] as HostName | undefined;
  if (!host) return nextResolve(specifier, context);
  // The new host's `cloudflare:workers` is the real composition root. Sites has its platform module.
  if (specifier === 'cloudflare:workers') return host === 'sites' ? { url: sitesWorkers, shortCircuit: true } : { url: `${new URL('../lib/host/vercel/oidc-composition.ts', import.meta.url).href}?oidc-host=next`, shortCircuit: true };
  if (specifier === 'next/headers') return { url: 'data:text/javascript,export const headers=async()=>globalThis.__oronOidcBrowser.requestHeaders.getStore()??new Headers();', shortCircuit: true };
  if (specifier === 'next/server') return { url: 'data:text/javascript,export const after=()=>{};', shortCircuit: true };
  const resolved = nextResolve(specifier, context);
  return resolved.url.startsWith('file:') && !resolved.url.includes('/node_modules/') && !resolved.url.includes('?') ? { ...resolved, url: `${resolved.url}?oidc-host=${host}` } : resolved;
} });
const load = <T>(path: string, host: HostName) => import(`${path}?oidc-host=${host}`) as Promise<T>;

// The new host's settings, as its operator would set them. Names only matter here; every value is synthetic.
const linkConfig = {
  proofIssuer: `${SITES}/identity-link`, legacyOrigin: SITES, legacyApprovePath: '/account-link/approve', providers: [{ issuer: IDP, audience: CLIENT }],
  targets: [{ id: 'new-host', audience: `${NEW}/identity-link`, origin: NEW, returnPath: '/account-link/return' }], challengeTtlMs: 600_000, proofTtlMs: 120_000, clockSkewMs: 5_000,
};
const oidc = { issuer: IDP, authorizationEndpoint: `${IDP}/authorize`, tokenEndpoint: `${IDP}/token`, jwksUri: `${IDP}/keys`, clientId: CLIENT, algorithms: ['ES256'], origin: NEW, sessionTtlMs: 3600_000 };
const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
const configured: Record<string, string> = {
  VERCEL_ENV: 'preview', ORON_VERCEL_STORAGE: 'synthetic-fixture', ORON_HOST_AUTH: 'oidc', ORON_OIDC_CONFIG: JSON.stringify(oidc), ORON_OIDC_CLIENT_SECRET: 'synthetic-client-secret',
  ORON_IDENTITY_LINK_CONFIG: JSON.stringify(linkConfig), ORON_IDENTITY_LINK_TARGET: 'new-host', STUDENT_JOURNAL_PARTICIPANTS: JSON.stringify([STUDENT]),
  ORON_IDENTITY_LINK_KEYS: JSON.stringify([{ keyId: 'synthetic-oidc-e2e-1', jwk: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x }, notBefore: Date.now() - 3600_000, notAfter: Date.now() + 3600_000 }]),
};
function configure(changes: Record<string, string | undefined> = {}) {
  for (const name of Object.keys(configured)) delete process.env[name];
  delete process.env.ORON_CUTOVER_FENCE;
  for (const [name, value] of Object.entries({ ...configured, ...changes })) if (value !== undefined) process.env[name] = value;
}
configure();

const { createFixtureD1 } = await import('../lib/host/vercel/fixture-d1');
const { FIXTURE_SCHEMA } = await import('../lib/host/vercel/fixture-schema');
const next = {
  composition: await load<typeof import('../lib/host/vercel/oidc-composition')>('../lib/host/vercel/oidc-composition.ts', 'next'),
  auth: await load<typeof import('../app/host-auth/[action]/route')>('../app/host-auth/[action]/route.ts', 'next'),
  access: await load<typeof import('../app/host-access/[action]/route')>('../app/host-access/[action]/route.ts', 'next'),
  link: await load<typeof import('../app/account-link/[step]/route')>('../app/account-link/[step]/route.ts', 'next'),
  app: await load<typeof import('../app/chatgpt-auth')>('../app/chatgpt-auth.ts', 'next'),
  workspace: await load<typeof import('../lib/oron/student-workspace')>('../lib/oron/student-workspace.ts', 'next'),
  preview: await load<typeof import('../lib/host/vercel/preview-identity')>('../lib/host/vercel/preview-identity.ts', 'next'),
};
const sites = { link: await load<typeof import('../app/account-link/[step]/route')>('../app/account-link/[step]/route.ts', 'sites') };
// The fixture store pins this owner, so the synthetic Sites account that owns Oron has the same ID.
const OWNER = next.preview.PREVIEW_OWNER_ID;
const signingSetting = JSON.stringify({ ...await crypto.subtle.exportKey('jwk', pair.privateKey), kid: 'synthetic-oidc-e2e-1' });
const issuer = await createSyntheticIssuer({ issuer: IDP, clientId: CLIENT, redirectUri: `${NEW}/host-auth/callback`, clientSecret: 'synthetic-client-secret' });

type Seen = { host: string; method: string; url: string; origin: string | null; status: number };
const world = { sitesDb: null as unknown as D1Database, sitesSessions: new Map<string, string>(), seen: [] as Seen[], hostFetches: [] as string[], port: 0 };
const nextDb = () => next.composition.env.DB as D1Database;
async function reset() {
  configure();
  await nextDb().prepare("DELETE FROM keys WHERE key<>'owner'").run();
  world.sitesDb = createFixtureD1(FIXTURE_SCHEMA, db => { db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").run(OWNER, Date.now()); });
  harness.sitesEnv = { DB: world.sitesDb, STUDENT_JOURNAL_PARTICIPANTS: JSON.stringify([STUDENT]), IDENTITY_LINK_CONFIG: JSON.stringify(linkConfig), IDENTITY_LINK_SIGNING_KEY: signingSetting };
  world.sitesSessions.clear(); world.seen.length = 0; world.hostFetches.length = 0; issuer.state.tamper = null;
}
const rows = async (prefix: string) => (await nextDb().prepare('SELECT key,value FROM keys WHERE key>=? AND key<? ORDER BY key').bind(prefix, `${prefix}\uffff`).all<{ key: string; value: string }>()).results;
const cookieOf = (header: string | null, name: string) => (header ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;

// The host's outbound calls: real HTTPS to the fixture front door. Any other name fails, and is recorded.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(String(input));
  world.hostFetches.push(`${init.method ?? 'GET'} ${url.href}`);
  if (url.origin !== IDP) throw new Error(`the host tried to call ${url.origin}`);
  return new Promise<Response>((resolve, reject) => {
    const outgoing = httpsRequest({ host: '127.0.0.1', port: world.port, path: `${url.pathname}${url.search}`, method: init.method ?? 'GET', rejectUnauthorized: false, headers: { ...(init.headers as Record<string, string>), host: HOSTS.idp, connection: 'close' } }, incoming => {
      const chunks: Buffer[] = [];
      incoming.on('data', chunk => chunks.push(chunk as Buffer));
      incoming.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode ?? 500, headers: { 'content-type': String(incoming.headers['content-type'] ?? '') } })));
    });
    outgoing.on('error', reject);
    outgoing.end(typeof init.body === 'string' ? init.body : undefined);
  });
}) as typeof fetch;
test.after(() => { globalThis.fetch = realFetch; });

const ACCOUNTS = ['synthetic-subject-owner', 'synthetic-subject-student', 'synthetic-subject-stranger'];
async function idp(method: string, url: URL, body: string): Promise<Response> {
  if (method === 'GET' && url.pathname === '/authorize') {
    const request = Buffer.from(url.href).toString('base64url');
    return new Response(`<!doctype html><meta charset="utf-8"><title>Synthetic issuer</title><body style="font:16px system-ui;margin:3rem"><h1>Synthetic issuer</h1><p>Fixture accounts. This is not a real provider.</p>${ACCOUNTS.map(subject => `<p><a id="${subject}" href="/continue?subject=${subject}&request=${request}">Continue as ${subject}</a></p>`).join('')}</body>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
  if (method === 'GET' && url.pathname === '/continue' && ACCOUNTS.includes(url.searchParams.get('subject') ?? '')) return new Response(null, { status: 302, headers: { location: issuer.authorize(Buffer.from(url.searchParams.get('request') ?? '', 'base64url').toString(), url.searchParams.get('subject')!).location } });
  if (method === 'POST' && url.pathname === '/token') return issuer.token(new URLSearchParams(body));
  if (method === 'GET' && url.pathname === '/keys') return issuer.jwks();
  return new Response('Not found.', { status: 404 });
}
/** What an application request on the new host sees: the real `getChatGPTUser` and the real workspace grant check. */
async function whoami() {
  const user = await next.app.getChatGPTUser();
  const student = user ? await next.workspace.studentWorkspace(user.userId) : null;
  return new Response(JSON.stringify({ userId: user?.userId ?? null, email: user?.email ?? null, workspace: student?.mode ?? null }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}
async function dispatch(name: string, request: Request, body: string): Promise<Response> {
  const url = new URL(request.url), headers = new Headers(request.headers);
  if (name === HOSTS.idp) return idp(request.method, url, body);
  if (name === HOSTS.foreign) return new Response('<!doctype html><title>Synthetic foreign site</title><p>Synthetic foreign site.</p>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const step = /^\/account-link\/([^/]+)$/.exec(url.pathname)?.[1];
  if (name === HOSTS.sites) {
    if (!step) return new Response('Not found.', { status: 404 });
    // The Sites platform: caller identity headers are dropped, and its own session becomes the injected headers.
    for (const key of [...headers.keys()]) if (key.startsWith('oai-authenticated-')) headers.delete(key);
    const user = world.sitesSessions.get(cookieOf(headers.get('cookie'), SITES_COOKIE) ?? '');
    if (user) { headers.set('oai-authenticated-user-id', user); headers.set('oai-authenticated-user-email', `${user}@sites.invalid`); }
    return harness.requestHeaders.run(headers, () => (request.method === 'GET' ? sites.link.GET : sites.link.POST)(request, { params: Promise.resolve({ step }) }));
  }
  if (name !== HOSTS.next) return new Response('Not found.', { status: 404 });
  // The new host receives the request exactly as sent, caller headers included. The two rewrites are next.config.ts's.
  const access = /^\/host-access\/([^/]+)$/.exec(url.pathname)?.[1] ?? (url.pathname === '/signin-with-chatgpt' ? 'signin' : url.pathname === '/signout-with-chatgpt' ? 'signout' : undefined);
  const action = /^\/host-auth\/([^/]+)$/.exec(url.pathname)?.[1];
  return harness.requestHeaders.run(headers, async () => {
    if (step) return (request.method === 'GET' ? next.link.GET : next.link.POST)(request, { params: Promise.resolve({ step }) });
    if (action) return (request.method === 'GET' ? next.auth.GET : next.auth.POST)(request, { params: Promise.resolve({ action }) });
    if (access) return (request.method === 'GET' ? next.access.GET : next.access.POST)(request, { params: Promise.resolve({ action: access }) });
    if (url.pathname === '/__whoami' || url.pathname === '/') return whoami();
    return new Response('Not found.', { status: 404 });
  });
}
async function serve(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'oron-oidc-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=oron-oidc-e2e', '-addext', `subjectAltName=${Object.values(HOSTS).map(name => `DNS:${name}`).join(',')}`, '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
  const server = createServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }, (incoming, outgoing) => {
    void (async () => {
      const name = (incoming.headers.host ?? '').replace(/:\d+$/, '');
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const headers = new Headers(), body = Buffer.concat(chunks);
      for (const [key, value] of Object.entries(incoming.headers)) if (typeof value === 'string' && !key.startsWith(':')) headers.set(key, value);
      const hasBody = incoming.method !== 'GET' && incoming.method !== 'HEAD';
      const response = await dispatch(name, new Request(`https://${name}${incoming.url}`, { method: incoming.method, headers, body: hasBody ? body : undefined }), body.toString());
      world.seen.push({ host: name, method: incoming.method ?? '', url: incoming.url ?? '', origin: incoming.headers.origin ?? null, status: response.status });
      const out: Record<string, string | string[]> = {};
      response.headers.forEach((value, key) => { if (key !== 'set-cookie') out[key] = value; });
      if (response.headers.getSetCookie().length) out['set-cookie'] = response.headers.getSetCookie();
      outgoing.writeHead(response.status, out).end(Buffer.from(await response.arrayBuffer()));
    })().catch(() => { outgoing.writeHead(500).end(); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  return world.port = (server.address() as { port: number }).port;
}
async function open(t: TestContext) { await reset(); return chrome(t, await serve(t), Object.values(HOSTS)); }

const at = (person: Person, origin: string, path: string) => person.until(`location.origin === ${JSON.stringify(origin)} && location.pathname === ${JSON.stringify(path)} && document.readyState === 'complete'`, `${origin}${path}`);
async function seen(person: Person): Promise<{ userId: string | null; email: string | null; workspace: string | null }> {
  await person.goto('about:blank'); await person.goto(`${NEW}/__whoami`);
  return JSON.parse(await person.evaluate<string>('document.body.innerText'));
}
/** Start at the application's own sign-in address and choose a synthetic account at the issuer. */
async function signIn(person: Person, subject: string, expectPath = '/__whoami') {
  await person.goto(`${NEW}/signin-with-chatgpt?return_to=${encodeURIComponent('/__whoami')}`);
  await at(person, IDP, '/authorize');
  await person.shot('issuer');
  await person.click(subject);
  await at(person, NEW, expectPath);
}
async function signInSites(person: Person, user: string) {
  const id = `sites-session-${user}-${world.sitesSessions.size}`;
  world.sitesSessions.set(id, user);
  await person.setCookie(SITES, SITES_COOKIE, id);
}
/** The account link, from the new host's start page to its result line. */
async function link(person: Person) {
  await person.until("document.getElementById('start')", 'the start button');
  await person.click('start');
  await person.until("!document.getElementById('started').hidden && document.getElementById('code').innerText", 'the confirmation code');
  const code = await person.text('code');
  await person.click('approve-same-tab');
  await person.until(`location.origin === ${JSON.stringify(SITES)} && document.getElementById('status') && !/^Checking/.test(document.getElementById('status').innerText)`, 'the Sites approval page');
  await person.type('code', code);
  await person.click('submit');
  await person.until(`location.origin === ${JSON.stringify(NEW)} && document.getElementById('review') && !document.getElementById('review').hidden`, 'the confirmation');
  await person.shot('confirmation');
  await person.click('confirm');
  await person.until("/^(Linked|Not linked)/.test(document.getElementById('status').innerText)", 'the result');
  return person.text('status');
}
const skip = CHROME ? false : 'No Chrome found (set ORON_E2E_CHROME).';

test('browser: sign in at the issuer, link, and application requests then see the canonical owner ID; sign-out ends it', { skip }, async t => {
  const person = await open(t), owner = await person('owner');
  assert.deepEqual(await seen(owner), { userId: null, email: null, workspace: null });
  await signInSites(owner, OWNER);

  // Sign-in. The address bar ends on the local path with no code or state, and the session is a host-only cookie.
  await signIn(owner, 'synthetic-subject-owner');
  assert.equal(await owner.href(), `${NEW}/__whoami`);
  const cookies = await owner.cookies(NEW);
  assert.deepEqual(cookies.map(c => ({ name: c.name, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite })), [{ name: SESSION, domain: HOSTS.next, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
  assert.equal(await owner.evaluate('document.cookie'), '');
  // Signed in at the provider is not an Oron identity: with no link, the application sees nobody.
  assert.deepEqual(await seen(owner), { userId: null, email: null, workspace: null });
  assert.equal((await rows('host-session:id:')).length, 1);

  // The application's sign-in address now offers the link, because this session has no mapping.
  await owner.goto(`${NEW}/signin-with-chatgpt?return_to=${encodeURIComponent('/__whoami')}`);
  await at(owner, NEW, '/account-link/begin');
  for (const shown of [IDP, CLIENT, 'synthetic-subject-owner']) assert.equal((await owner.text('provider-account')).includes(shown), true, shown);
  await owner.shot('link-start');
  assert.equal(await link(owner), `Linked. This sign-in now opens Oron account ${OWNER} (owner).`);
  await owner.shot('linked');

  // Application requests now carry the canonical owner ID, and nothing from the provider's email claim.
  const mapped = await seen(owner);
  assert.equal(mapped.userId, OWNER);
  assert.equal(mapped.workspace, 'ordinary');
  assert.equal(mapped.email, 'account@linked.invalid');
  // Regression: a mapped session at the sign-in address goes to its return path, not back into the link.
  await owner.goto('about:blank'); await owner.goto(`${NEW}/signin-with-chatgpt?return_to=${encodeURIComponent('/__whoami')}`);
  await at(owner, NEW, '/__whoami');
  await owner.goto('about:blank'); await owner.goto(`${NEW}/signin-with-chatgpt?return_to=${encodeURIComponent('//oron-attacker.test/')}`);
  await at(owner, NEW, '/');
  assert.equal(world.seen.some(entry => entry.host === HOSTS.next && entry.url === '/account-link/begin' && world.seen.indexOf(entry) > world.seen.findIndex(e => e.url === '/account-link/confirm')), false);
  // Headers a caller adds are not an identity.
  assert.equal(await owner.evaluate<string>(`fetch('/__whoami', { headers: { 'oai-authenticated-user-id': 'synthetic-forged', 'oai-authenticated-user-email': 'forged@forged.invalid' } }).then(r => r.json()).then(j => j.userId)`), OWNER);

  // The host called the issuer's two configured addresses and nothing else; nothing kept holds a token or an email.
  assert.deepEqual([...new Set(world.hostFetches)].sort(), [`GET ${IDP}/keys`, `POST ${IDP}/token`]);
  const stored = JSON.stringify(await rows(''));
  for (const secret of ['eyJ', 'synthetic-access-', 'mail.synthetic.invalid', 'synthetic-client-secret']) assert.equal(stored.includes(secret), false, secret);
  // No page of the new host ever had a token, code or state left in its address.
  assert.equal(world.seen.filter(entry => entry.host === HOSTS.next && /[?&](code|state)=/.test(entry.url)).every(entry => entry.url.startsWith('/host-auth/callback?') && entry.status === 303), true);

  // Sign-out: the application's address leads to a page; opening it changes nothing; the button ends the session.
  const kept = (await owner.cookies(NEW)).find(c => c.name === SESSION)!.value;
  await owner.goto(`${NEW}/signout-with-chatgpt?return_to=${encodeURIComponent('/__whoami')}`);
  await at(owner, NEW, '/host-auth/signout');
  assert.equal((await seen(owner)).userId, OWNER);
  await owner.goto(`${NEW}/host-auth/signout?return_to=${encodeURIComponent('/__whoami')}`);
  await owner.shot('signout');
  await owner.click('signout');
  await at(owner, NEW, '/__whoami');
  assert.deepEqual(await seen(owner), { userId: null, email: null, workspace: null });
  assert.equal((await owner.cookies(NEW)).length, 0);
  assert.equal((await rows('host-session:id:')).length, 0);
  // The old cookie value put back by hand is not a session.
  await owner.setCookie(NEW, SESSION, kept);
  assert.equal((await seen(owner)).userId, null);
  // Signing in again reaches the same Oron account without linking again.
  await signIn(owner, 'synthetic-subject-owner');
  assert.equal((await seen(owner)).userId, OWNER);
  assert.equal((await rows('identity-link:map:')).length, 1);
});

test('browser: a student keeps their own ID and acts only while the workspace grant allows; other accounts see nothing', { skip }, async t => {
  const person = await open(t), student = await person('student'), stranger = await person('stranger');
  await signInSites(student, STUDENT);
  await signIn(student, 'synthetic-subject-student');
  await student.goto(`${NEW}/account-link/begin`);
  assert.equal(await link(student), `Linked. This sign-in now opens Oron account ${STUDENT} (student).`);
  assert.deepEqual(await seen(student), { userId: STUDENT, email: 'account@linked.invalid', workspace: 'student' });
  // Another provider account, signed in and not linked, is nobody. Signed in to Sites as the owner changes nothing.
  await signInSites(stranger, OWNER);
  await signIn(stranger, 'synthetic-subject-stranger');
  assert.equal((await seen(stranger)).userId, null);
  // The grant is the existing one: revoking it on this host stops the student although the link and session remain.
  assert.equal(await harness.requestHeaders.run(new Headers(), () => next.workspace.updateStudentAccess(OWNER, STUDENT, false, null)), true);
  const after = await seen(student);
  assert.equal(after.userId, STUDENT);
  assert.notEqual(after.workspace, 'student');
  assert.notEqual(after.userId, OWNER);
  assert.equal((await rows('identity-link:map:')).length, 1);
});

test('browser: replayed and stolen callbacks, a foreign site, and a tampered token do not sign anyone in or out', { skip }, async t => {
  const person = await open(t), victim = await person('victim'), thief = await person('thief');
  // Stop at the issuer's redirect: take the callback address before the victim's browser uses it.
  await victim.goto(`${NEW}/host-auth/signin?return_to=${encodeURIComponent('/__whoami')}`);
  await at(victim, IDP, '/authorize');
  const request = await victim.evaluate<string>("new URL(document.getElementById('synthetic-subject-owner').href).searchParams.get('request')");
  const callback = issuer.authorize(Buffer.from(request, 'base64url').toString(), 'synthetic-subject-owner').location;
  // Another browser opens it first: refused, no exchange, and the attempt is still the victim's to finish.
  await thief.goto(callback);
  assert.equal(await thief.evaluate('document.body.innerText'), 'Sign-in did not finish. Start again.');
  assert.equal((await thief.cookies(NEW)).length, 0);
  assert.equal(world.hostFetches.length, 0);
  await victim.goto(callback);
  await at(victim, NEW, '/__whoami');
  assert.equal((await rows('host-session:id:')).length, 1);
  // Replayed in the same browser, and again in the other: refused, one exchange in total.
  await victim.goto('about:blank'); await victim.goto(callback);
  assert.equal(await victim.evaluate('document.body.innerText'), 'Sign-in did not finish. Start again.');
  await thief.goto('about:blank'); await thief.goto(callback);
  assert.equal(await thief.evaluate('document.body.innerText'), 'Sign-in did not finish. Start again.');
  assert.equal(world.hostFetches.filter(call => call.startsWith('POST')).length, 1);
  assert.equal((await rows('host-session:id:')).length, 1);
  // Login CSRF: the thief's own sign-in, delivered to the victim's browser, is refused.
  await thief.goto(`${NEW}/host-auth/signin`);
  await at(thief, IDP, '/authorize');
  const planted = issuer.authorize(Buffer.from(await thief.evaluate<string>("new URL(document.getElementById('synthetic-subject-stranger').href).searchParams.get('request')"), 'base64url').toString(), 'synthetic-subject-stranger').location;
  const before = (await victim.cookies(NEW)).find(c => c.name === SESSION)!.value;
  await victim.goto('about:blank'); await victim.goto(planted);
  assert.equal(await victim.evaluate('document.body.innerText'), 'Sign-in did not finish. Start again.');
  assert.equal((await victim.cookies(NEW)).find(c => c.name === SESSION)!.value, before);

  // A foreign site cannot sign the victim out, by fetch or by a form, and cannot read anything.
  await victim.goto(`${FOREIGN}/`);
  const attempts = await victim.evaluate<string[]>(`Promise.all([
    fetch(${JSON.stringify(`${NEW}/host-auth/signout`)}, { method: 'POST', mode: 'no-cors', credentials: 'include', headers: { 'content-type': 'text/plain' }, body: '{}' }).then(r => r.type, () => 'blocked'),
    fetch(${JSON.stringify(`${NEW}/host-auth/signout`)}, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{}' }).then(r => 'readable ' + r.status, () => 'blocked'),
    fetch(${JSON.stringify(`${NEW}/__whoami`)}, { credentials: 'include' }).then(r => 'readable ' + r.status, () => 'blocked'),
  ])`);
  assert.deepEqual(attempts, ['blocked', 'blocked', 'blocked']);
  await victim.evaluate(`(() => { const f = document.createElement('form'); f.method = 'POST'; f.action = ${JSON.stringify(`${NEW}/host-auth/signout`)}; document.body.append(f); f.submit(); })()`);
  await victim.until(`location.origin === ${JSON.stringify(NEW)}`, 'the form post to land');
  const foreign = world.seen.filter(entry => entry.origin === FOREIGN && entry.host === HOSTS.next && entry.method === 'POST');
  assert.equal(foreign.length >= 2 && foreign.every(entry => entry.status === 403), true, JSON.stringify(foreign));
  assert.equal((await rows('host-session:id:')).length, 1);
  assert.equal((await victim.cookies(NEW)).find(c => c.name === SESSION)!.value, before);

  // A token from the right issuer for another client, and an unsigned one: no session.
  for (const tamper of [{ claims: { aud: 'another-client' } }, { unsigned: true }, { claims: { iss: `${IDP}/other` } }]) {
    const other = await person('tampered');
    issuer.state.tamper = tamper;
    await other.goto(`${NEW}/host-auth/signin`);
    await at(other, IDP, '/authorize');
    await other.click('synthetic-subject-stranger');
    await other.until(`location.origin === ${JSON.stringify(NEW)} && document.body && document.body.innerText`, 'the refusal');
    issuer.state.tamper = null;
    assert.equal(await other.evaluate('document.body.innerText'), 'Sign-in did not finish. Start again.');
    assert.equal((await other.cookies(NEW)).length, 0);
  }
  assert.equal((await rows('host-session:id:')).length, 1);
  assert.equal(world.hostFetches.every(call => call === `GET ${IDP}/keys` || call === `POST ${IDP}/token`), true);
});

test('browser: without an explicit, valid configuration there is no sign-in and no link', { skip }, async t => {
  const person = await open(t), browser = await person('misconfigured');
  const status = async (path: string, method = 'GET') => { await browser.goto('about:blank'); await browser.goto(`${NEW}/__whoami`); return browser.evaluate<number>(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, redirect: 'manual', headers: ${method === 'POST' ? "{ 'content-type': 'application/json' }" : '{}'}, body: ${method === 'POST' ? "'{}'" : 'undefined'} }).then(r => r.status)`); };
  const all = async () => [await status('/host-auth/signin'), await status('/host-auth/callback?state=x&code=y'), await status('/host-auth/signout'), await status('/host-auth/signout', 'POST'), await status('/account-link/begin'), await status('/account-link/begin', 'POST')];
  const closed = [404, 404, 404, 404, 404, 404];
  // A session from the configured host, to show that it stops counting when the configuration goes.
  await signInSites(browser, OWNER);
  await signIn(browser, 'synthetic-subject-owner');
  await browser.goto(`${NEW}/account-link/begin`);
  await link(browser);
  assert.equal((await seen(browser)).userId, OWNER);

  const cases: Array<[string, Record<string, string | undefined>]> = [
    ['sign-in mode not named', { ORON_HOST_AUTH: undefined }], ['another mode', { ORON_HOST_AUTH: 'OIDC' }], ['no provider setting', { ORON_OIDC_CONFIG: undefined }], ['malformed provider setting', { ORON_OIDC_CONFIG: '{"issuer":' }],
    ['plain http token endpoint', { ORON_OIDC_CONFIG: JSON.stringify({ ...oidc, tokenEndpoint: 'http://oron-idp.test/token' }) }], ['shared-secret algorithm', { ORON_OIDC_CONFIG: JSON.stringify({ ...oidc, algorithms: ['HS256'] }) }],
    ['wildcard origin', { ORON_OIDC_CONFIG: JSON.stringify({ ...oidc, origin: 'https://*.oron-new.test' }) }], ['no store', { ORON_VERCEL_STORAGE: undefined }],
  ];
  for (const [name, change] of cases) {
    configure(change);
    assert.deepEqual(await all(), closed, name);
    assert.equal((await seen(browser)).userId, null, `${name}: the application sees nobody`);
  }
  // Sign-in is configured but the link is not, or does not match this provider and origin: sign-in works, the link is not found, and the application sees nobody.
  const noLink: Array<[string, Record<string, string | undefined>]> = [
    ['no link setting', { ORON_IDENTITY_LINK_CONFIG: undefined }], ['no keys', { ORON_IDENTITY_LINK_KEYS: undefined }], ['a private key in the key list', { ORON_IDENTITY_LINK_KEYS: signingSetting.replace(/^/, '[{"keyId":"k","notBefore":0,"notAfter":9e15,"jwk":').concat('}]') }],
    ['link names another client', { ORON_IDENTITY_LINK_CONFIG: JSON.stringify({ ...linkConfig, providers: [{ issuer: IDP, audience: 'another-client' }] }) }], ['unknown target', { ORON_IDENTITY_LINK_TARGET: 'elsewhere' }],
  ];
  for (const [name, change] of noLink) {
    configure(change);
    assert.deepEqual([await status('/host-auth/signin'), await status('/account-link/begin'), await status('/account-link/begin', 'POST')], [0, 404, 404], name);
  }
  configure({ ORON_IDENTITY_LINK_CONFIG: undefined });
  assert.equal((await seen(browser)).userId, null);
  // A different client ID than the one the session was made for: the session is not accepted.
  configure({ ORON_OIDC_CONFIG: JSON.stringify({ ...oidc, clientId: 'another-client' }), ORON_IDENTITY_LINK_CONFIG: JSON.stringify({ ...linkConfig, providers: [{ issuer: IDP, audience: 'another-client' }] }) });
  assert.equal((await seen(browser)).userId, null);
  // The configured issuer name does not match what the issuer signs: sign-in is refused at the callback.
  configure({ ORON_OIDC_CONFIG: JSON.stringify({ ...oidc, issuer: `${IDP}/tenant` }), ORON_IDENTITY_LINK_CONFIG: JSON.stringify({ ...linkConfig, providers: [{ issuer: `${IDP}/tenant`, audience: CLIENT }] }) });
  const fresh = await person('wrong-issuer');
  await fresh.goto(`${NEW}/host-auth/signin`);
  await at(fresh, IDP, '/authorize');
  await fresh.click('synthetic-subject-owner');
  await fresh.until(`location.origin === ${JSON.stringify(NEW)} && document.body && document.body.innerText`, 'the refusal');
  assert.equal(await fresh.evaluate('document.body.innerText'), 'Sign-in did not finish. Start again.');
  // Back to the valid configuration: the earlier session and link work again, unchanged.
  configure();
  assert.equal((await seen(browser)).userId, OWNER);
});

test('browser: with the cutover fence on and the host frozen, the provider redirect is refused before any exchange and nothing is saved; after the thaw the same redirect signs in', { skip }, async t => {
  const person = await open(t), browser = await person('frozen');
  configure({ ORON_CUTOVER_FENCE: 'synthetic' });
  // Running with the fence on: sign-in works and every admission is released.
  await signIn(browser, 'synthetic-subject-owner');
  assert.equal((await rows('migration:admission:')).length, 0);
  // A second sign-in is approved at the issuer, then the host is frozen before the redirect arrives.
  const late = await person('late');
  await late.goto(`${NEW}/host-auth/signin?return_to=${encodeURIComponent('/__whoami')}`);
  await at(late, IDP, '/authorize');
  const before = { rows: (await rows('host-')).length, calls: world.hostFetches.length };
  await nextDb().prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind('migration:freeze', JSON.stringify({ epoch: 1, token: 'synthetic-freeze-token', status: 'draining', startedAt: Date.now(), deadline: Date.now() + 60_000 }), Date.now()).run();
  await late.click('synthetic-subject-stranger');
  await late.until(`location.origin === ${JSON.stringify(NEW)} && document.body && /paused/.test(document.body.innerText)`, 'the paused page');
  await late.shot('paused');
  const callback = await late.href();
  assert.equal(world.seen.at(-1)!.status, 503);
  assert.equal((await late.cookies(NEW)).some(c => c.name === SESSION), false);
  // A new sign-in and a sign-out are refused as well; the session made before the freeze still reads.
  const third = await person('third');
  await third.goto(`${NEW}/host-auth/signin`);
  assert.equal(world.seen.at(-1)!.status, 503);
  assert.equal((await third.cookies(NEW)).length, 0);
  await browser.goto(`${NEW}/host-auth/signout`);
  await browser.click('signout');
  await browser.until("/Not signed out/.test(document.getElementById('status').innerText)", 'the refusal');
  assert.equal((await rows('host-session:id:')).length, 1);
  assert.deepEqual({ rows: (await rows('host-')).length, calls: world.hostFetches.length }, before);
  // Thaw: the same redirect, with its code unspent, completes.
  await nextDb().prepare("DELETE FROM keys WHERE key='migration:freeze'").run();
  await late.goto('about:blank'); await late.goto(callback);
  await at(late, NEW, '/__whoami');
  assert.equal((await rows('host-session:id:')).length, 2);
  assert.equal(world.hostFetches.filter(call => call.startsWith('POST')).length, 2);
  assert.equal((await rows('migration:admission:')).length, 0);
});
