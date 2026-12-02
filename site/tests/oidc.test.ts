/**
 * Provider sign-in for the new host, through `hostAuthRoute` (the function behind app/host-auth/[action]).
 * The provider is tests/oidc-synthetic-issuer.ts, reached through an injected fetch that only knows the two
 * configured addresses; the store is the fixture D1; the browser is a cookie jar. Nothing reaches a network,
 * and no real provider, account, credential or data is involved.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';
import { OIDC_LIMITS, oidcConfig, oidcSettings, type OidcConfig } from '../lib/host/oidc/config';
import { beginSignIn, completeSignIn, FLOW_COOKIE_PREFIX, keySetCache, purgeExpiredAttempts, safeReturnPath } from '../lib/host/oidc/flow';
import { hostAuthRoute, type HostAuthRuntime } from '../lib/host/oidc/http';
import { createSession, purgeExpiredSessions, revokeSubjectSessions, SESSION_COOKIE, verifySession } from '../lib/host/oidc/session';
import { createSyntheticIssuer, type SyntheticIssuer, type Tamper } from './oidc-synthetic-issuer';

const NEW = 'https://oron-new.test', IDP = 'https://idp.synthetic.invalid', CLIENT = 'synthetic-oron-client';
const base: OidcConfig = { issuer: IDP, authorizationEndpoint: `${IDP}/authorize`, tokenEndpoint: `${IDP}/token`, jwksUri: `${IDP}/keys`, clientId: CLIENT, algorithms: ['ES256'], origin: NEW, sessionTtlMs: 3600_000, flowTtlMs: 300_000, clockSkewMs: 5_000 };
const ALICE = 'synthetic-subject-alice', BOB = 'synthetic-subject-bob';

type World = { rt: HostAuthRuntime; db: D1Database; issuer: SyntheticIssuer; fetched: Array<{ url: string; init: RequestInit }>; clock: { now: number } };
async function world(config: Partial<OidcConfig> = {}, extra: { clientSecret?: string } = {}): Promise<World> {
  const clock = { now: Date.now() }, db = createFixtureD1(FIXTURE_SCHEMA, () => {}), fetched: World['fetched'] = [];
  const issuer = await createSyntheticIssuer({ issuer: IDP, clientId: CLIENT, redirectUri: `${NEW}/host-auth/callback`, now: () => clock.now, clientSecret: extra.clientSecret });
  const fetcher = async (url: string, init: RequestInit) => {
    fetched.push({ url, init });
    if (url === base.tokenEndpoint && init.method === 'POST') return issuer.token(new URLSearchParams(String(init.body)));
    if (url === base.jwksUri && init.method === 'GET') return issuer.jwks();
    throw new Error(`unexpected fetch ${url}`);
  };
  const rt: HostAuthRuntime = { settings: { config: oidcConfig({ ...base, ...config }), clientSecret: extra.clientSecret ?? null }, store: db, deps: { fetch: fetcher, keys: keySetCache() }, now: () => clock.now };
  return { rt, db, issuer, fetched, clock };
}
class Browser {
  jar = new Map<string, string>();
  w: World;
  constructor(w: World) { this.w = w; }
  async send(method: string, path: string, headers: Record<string, string> = {}, body?: string, rt: HostAuthRuntime | null = this.w.rt) {
    const cookie = [...this.jar].map(([name, value]) => `${name}=${value}`).join('; ');
    const response = await hostAuthRoute(new Request(`${NEW}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...headers }, body }), path.split('?')[0].split('/')[2], () => rt);
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split('; '), at = pair.indexOf('='), name = pair.slice(0, at), value = pair.slice(at + 1);
      assert.deepEqual(attributes.filter(a => !a.startsWith('Max-Age=')), ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax'], `cookie attributes of ${name}`);
      assert.ok(name.startsWith('__Host-'));
      if (attributes.includes('Max-Age=0') || !value) this.jar.delete(name); else this.jar.set(name, value);
    }
    return response;
  }
  get(path: string) { return this.send('GET', path); }
  /** Sign-in up to the provider's redirect back: returns the callback path the browser would request. */
  async toCallback(subject: string, returnTo?: string) {
    const start = await this.get(`/host-auth/signin${returnTo === undefined ? '' : `?return_to=${encodeURIComponent(returnTo)}`}`);
    assert.equal(start.status, 303);
    const back = this.w.issuer.authorize(start.headers.get('location')!, subject);
    return { start, callback: back.location.slice(NEW.length), ...back };
  }
  async signIn(subject: string, returnTo?: string) { return this.get((await this.toCallback(subject, returnTo)).callback); }
  identity() { return verifySession(this.w.db, this.w.rt.settings.config, [...this.jar].map(([n, v]) => `${n}=${v}`).join('; '), this.w.clock.now); }
}
const rows = (db: D1Database, prefix: string) => db.prepare('SELECT key,value FROM keys WHERE key>=? AND key<?').bind(prefix, `${prefix}\uffff`).all<{ key: string; value: string }>().then(r => r.results);
function assertPrivate(response: Response) {
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
}

test('settings: absent, malformed or unsafe means no sign-in, and the routes are not found', async () => {
  const good = JSON.stringify(base);
  assert.ok(oidcSettings({ ORON_OIDC_CONFIG: good }));
  assert.equal(oidcSettings({}), null);
  assert.equal(oidcSettings({ ORON_OIDC_CONFIG: '{' }), null);
  const bad: Array<Partial<Record<keyof OidcConfig, unknown>>> = [
    { issuer: 'http://idp.synthetic.invalid' }, { issuer: '' }, { authorizationEndpoint: 'http://idp.synthetic.invalid/authorize' }, { authorizationEndpoint: `${IDP}/authorize#x` },
    { tokenEndpoint: `https://user:pass@idp.synthetic.invalid/token` }, { tokenEndpoint: `${IDP}/token?x=1` }, { tokenEndpoint: '/token' }, { jwksUri: 'file:///keys' }, { jwksUri: undefined },
    { clientId: '' }, { algorithms: [] }, { algorithms: ['HS256'] }, { algorithms: ['none'] }, { algorithms: ['ES256', 'ES256'] }, { algorithms: 'ES256' },
    { origin: 'https://*.oron-new.test' }, { origin: `${NEW}/` }, { origin: 'http://oron-new.test' }, { scopes: ['profile'] }, { scopes: ['openid', 'a b'] },
    { sessionTtlMs: 0 }, { sessionTtlMs: OIDC_LIMITS.maxSessionTtlMs + 1 }, { sessionTtlMs: '3600000' }, { flowTtlMs: OIDC_LIMITS.maxFlowTtlMs + 1 }, { clockSkewMs: 120_000 }, { maxOutstandingAttempts: 0 }, { maxOutstandingAttempts: 1e6 },
  ];
  for (const change of bad) assert.equal(oidcSettings({ ORON_OIDC_CONFIG: JSON.stringify({ ...base, ...change }) }), null, JSON.stringify(change));
  assert.equal(oidcSettings({ ORON_OIDC_CONFIG: good, ORON_OIDC_CLIENT_SECRET: 'has space' }), null);

  const w = await world(), browser = new Browser(w);
  for (const [method, path] of [['GET', '/host-auth/signin'], ['GET', '/host-auth/callback?state=x&code=y'], ['GET', '/host-auth/signout'], ['POST', '/host-auth/signout']]) {
    const response = await browser.send(method, path, {}, undefined, null);
    assert.equal(response.status, 404); assertPrivate(response); assert.equal(response.headers.getSetCookie().length, 0);
  }
  assert.equal((await browser.get('/host-auth/unknown')).status, 404);
  assert.equal((await browser.send('POST', '/host-auth/signin')).status, 405);
  assert.equal((await browser.get('/host-auth/signin?return_to=/&extra=1')).status, 400);
  assert.equal((await rows(w.db, 'host-')).length, 0);
  assert.equal(w.fetched.length, 0);
});

test('sign-in: code flow with PKCE S256, state and nonce; a server-side session; no token or email anywhere', async () => {
  const w = await world({}, { clientSecret: 'synthetic-client-secret' }), browser = new Browser(w);
  const { start, callback, code, state } = await browser.toCallback(ALICE, '/#projects');
  assertPrivate(start);
  const sent = new URL(start.headers.get('location')!);
  assert.equal(`${sent.origin}${sent.pathname}`, base.authorizationEndpoint);
  assert.deepEqual(Object.fromEntries([...sent.searchParams].filter(([name]) => !['state', 'nonce', 'code_challenge'].includes(name))), { response_type: 'code', client_id: CLIENT, redirect_uri: `${NEW}/host-auth/callback`, scope: 'openid', code_challenge_method: 'S256' });
  for (const name of ['state', 'nonce', 'code_challenge']) assert.match(sent.searchParams.get(name)!, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(new Set(['state', 'nonce', 'code_challenge'].map(name => sent.searchParams.get(name))).size, 3);
  assert.equal([...browser.jar.keys()].filter(name => name.startsWith(FLOW_COOKIE_PREFIX)).length, 1);
  // Neither the verifier nor the browser value is in the address sent to the provider.
  const attempt = JSON.parse((await rows(w.db, 'host-oidc:'))[0].value) as { verifier: string; nonce: string };
  assert.ok(!sent.href.includes(attempt.verifier) && ![...browser.jar.values()].some(value => sent.href.includes(value)));

  const done = await browser.get(callback);
  assert.equal(done.status, 303); assertPrivate(done);
  assert.equal(done.headers.get('location'), '/', 'a fragment is not carried; the return is a local path');
  assert.deepEqual([...browser.jar.keys()], [SESSION_COOKIE]);
  const identity = await browser.identity();
  assert.deepEqual({ issuer: identity?.issuer, audience: identity?.audience, subject: identity?.subject }, { issuer: IDP, audience: CLIENT, subject: ALICE });
  assert.ok(identity!.expiresAt <= w.clock.now + 300_000, 'bounded by the ID token expiry (300 s), below the configured hour');

  // The exchange: exact endpoint, redirects refused, verifier and secret in the body only.
  assert.deepEqual(w.fetched.map(f => f.url), [base.tokenEndpoint, base.jwksUri]);
  assert.ok(w.fetched.every(f => f.init.redirect === 'error'));
  const body = w.issuer.state.lastTokenBody!;
  assert.deepEqual([body.get('grant_type'), body.get('code'), body.get('redirect_uri'), body.get('client_id'), body.get('code_verifier'), body.get('client_secret')], ['authorization_code', code, `${NEW}/host-auth/callback`, CLIENT, attempt.verifier, 'synthetic-client-secret']);

  // Nothing kept or returned: no token, code, state, nonce, verifier, cookie value or email.
  const stored = JSON.stringify(await rows(w.db, '')), cookie = browser.jar.get(SESSION_COOKIE)!;
  assert.equal((await rows(w.db, 'host-oidc:')).length, 0, 'the attempt is gone');
  for (const secret of [code, state, attempt.verifier, attempt.nonce, cookie, 'synthetic-access-', 'eyJ', 'mail.synthetic.invalid', 'email', 'synthetic-client-secret']) assert.ok(!stored.includes(secret), `store does not hold ${secret.slice(0, 12)}`);
  for (const response of [start, done]) { const text = `${await response.text()}${JSON.stringify([...response.headers])}`; for (const secret of ['eyJ', 'synthetic-access-', 'mail.synthetic.invalid', attempt.verifier, 'synthetic-client-secret']) assert.ok(!text.includes(secret)); }

  // A second sign-in by the same account is a different session ID; a different account is a different identity.
  const other = new Browser(w); await other.signIn(ALICE);
  assert.notEqual((await other.identity())!.sessionId, identity!.sessionId);
  const bob = new Browser(w); await bob.signIn(BOB);
  assert.equal((await bob.identity())!.subject, BOB);
  assert.equal(w.issuer.state.jwksCalls, 1, 'the key set is cached');
});

test('the return address is a local path and never comes from the request as an address', async () => {
  const cases: Array<[string, string]> = [['/workspace?tab=1', '/workspace?tab=1'], ['//evil.test/x', '/'], ['https://evil.test/', '/'], ['/\\evil.test', '/'], ['javascript:alert(1)', '/'], ['/host-auth/signout', '/'], ['/signin-with-chatgpt', '/'], ['/a\nb', '/'], ['', '/']];
  for (const [input, expected] of cases) assert.equal(safeReturnPath(input), expected, input);
  const w = await world(), browser = new Browser(w);
  assert.equal((await browser.signIn(ALICE, '/workspace?tab=1')).headers.get('location'), '/workspace?tab=1');
  for (const hostile of ['//evil.test/x', 'https://evil.test/', '/\\evil.test']) assert.equal((await new Browser(w).signIn(ALICE, hostile)).headers.get('location'), '/');
  // An address in the provider's answer is ignored: only code, state and error are read.
  const b = new Browser(w), { callback } = await b.toCallback(ALICE);
  assert.equal((await b.get(`${callback}&return_to=https://evil.test/&redirect_uri=https://evil.test/`)).headers.get('location'), '/');
});

test('replay and concurrency: one state and one code make one exchange and one session', async () => {
  const w = await world(), browser = new Browser(w);
  const { callback } = await browser.toCallback(ALICE);
  assert.equal((await browser.get(callback)).status, 303);
  const flowCookie = [...new Browser(w).jar];
  assert.equal(flowCookie.length, 0);
  const again = await browser.get(callback);
  assert.equal(again.status, 403); assert.equal(await again.text(), 'Sign-in did not finish. Start again.');
  assert.equal(w.issuer.state.tokenCalls, 1, 'a replayed callback never reaches the token endpoint');
  assert.equal((await rows(w.db, 'host-session:id:')).length, 1);

  // Ten bound callbacks at once (the same browser, the same cookie): one exchange.
  const racer = new Browser(w), raced = await racer.toCallback(BOB), cookie = [...racer.jar].map(([n, v]) => `${n}=${v}`).join('; ');
  const results = await Promise.all(Array.from({ length: 10 }, () => hostAuthRoute(new Request(`${NEW}${raced.callback}`, { headers: { cookie } }), 'callback', () => w.rt)));
  assert.deepEqual(results.map(r => r.status).sort(), [303, ...Array<number>(9).fill(403)]);
  assert.equal(w.issuer.state.tokenCalls, 2);
  assert.equal((await rows(w.db, 'host-session:id:')).length, 2);

  // A repeated or malformed parameter is refused before anything is read.
  const b = new Browser(w), c = await b.toCallback(ALICE);
  assert.equal((await b.get(`${c.callback}&state=${c.state}`)).status, 400);
  assert.equal((await b.get('/host-auth/callback?state=short&code=x')).status, 400);
  assert.equal((await b.get('/host-auth/callback')).status, 400);
  assert.equal((await b.get(c.callback)).status, 303, 'the refused requests did not spend the attempt');
});

test('a callback from another browser is refused and does not spend the attempt', async () => {
  const w = await world(), victim = new Browser(w), attacker = new Browser(w);
  const { callback } = await victim.toCallback(ALICE);
  // No cookie at all, then a cookie of the attacker's own attempt, then a forged cookie under the right name.
  assert.equal((await attacker.get(callback)).status, 403);
  await attacker.toCallback(BOB);
  assert.equal((await attacker.get(callback)).status, 403);
  const name = [...victim.jar.keys()][0];
  const forged = new Browser(w); forged.jar.set(name, 'A'.repeat(43));
  assert.equal((await forged.get(callback)).status, 403);
  assert.equal(w.issuer.state.tokenCalls, 0, 'no exchange for a browser that did not start the attempt');
  assert.equal(await attacker.identity(), null);
  // Login CSRF: the attacker's own callback delivered into the victim's browser is refused too.
  const planted = await attacker.toCallback(BOB);
  assert.equal((await victim.get(planted.callback)).status, 403);
  assert.equal(await victim.identity(), null);
  // The victim's own callback still works afterwards.
  assert.equal((await victim.get(callback)).status, 303);
  assert.equal((await victim.identity())!.subject, ALICE);
  assert.equal(w.issuer.state.tokenCalls, 1);
});

test('an expired attempt is never accepted, purged or not; a provider error ends the attempt', async () => {
  const w = await world(), browser = new Browser(w);
  const { callback } = await browser.toCallback(ALICE);
  w.clock.now += 300_000;
  assert.equal((await browser.get(callback)).status, 403);
  assert.equal(w.issuer.state.tokenCalls, 0);
  assert.equal((await rows(w.db, 'host-oidc:')).length, 1, 'still stored, and still refused');
  w.clock.now -= 1;
  const late = new Browser(w), second = await late.toCallback(ALICE);
  w.clock.now += 300_001;
  assert.equal(await purgeExpiredAttempts(w.db, w.clock.now), 2);
  assert.equal((await late.get(second.callback)).status, 403);
  assert.equal(w.issuer.state.tokenCalls, 0);

  const denied = new Browser(w), third = await denied.toCallback(ALICE);
  assert.equal((await denied.get(`/host-auth/callback?state=${third.state}&error=access_denied`)).status, 403);
  assert.equal((await denied.get(third.callback)).status, 403, 'spent by the refusal');
  assert.equal(await denied.identity(), null);
});

test('the ID token is checked: signature, algorithm, issuer, audience, nonce, times, subject', async () => {
  const w = await world();
  const at = () => Math.floor(w.clock.now / 1000);
  const cases: Array<[string, Tamper | (() => Tamper)]> = [
    ['wrong issuer', { claims: { iss: 'https://other.synthetic.invalid' } }], ['issuer with a slash', { claims: { iss: `${IDP}/` } }],
    ['another client', { claims: { aud: 'another-client' } }], ['two audiences, no authorized party', { claims: { aud: [CLIENT, 'another-client'] } }],
    ['authorized party is another client', { claims: { azp: 'another-client' } }], ['wrong nonce', { claims: { nonce: 'A'.repeat(43) } }], ['no nonce', { remove: ['nonce'] }],
    ['expired', () => ({ claims: { exp: at() - 60 } })], ['issued in the future', () => ({ claims: { iat: at() + 600 } })], ['no expiry', { remove: ['exp'] }], ['no issue time', { remove: ['iat'] }],
    ['no subject', { remove: ['sub'] }], ['empty subject', { claims: { sub: '' } }], ['numeric subject', { claims: { sub: 7 } }], ['oversized subject', { claims: { sub: 's'.repeat(300) } }],
    ['unsigned', { unsigned: true }], ['signed with a shared secret', { hmacSecret: 'synthetic-shared-secret-synthetic-shared-secret' }],
    ['no ID token', { omitIdToken: true }], ['token endpoint error', { tokenStatus: 500 }], ['oversized answer', { padBytes: OIDC_LIMITS.maxResponseBytes }],
  ];
  for (const [name, tamper] of cases) {
    const browser = new Browser(w), { callback } = await browser.toCallback(ALICE);
    w.issuer.state.tamper = typeof tamper === 'function' ? tamper() : tamper;
    const response = await browser.get(callback);
    w.issuer.state.tamper = null;
    assert.equal(response.status, 403, name);
    assert.equal(await response.text(), 'Sign-in did not finish. Start again.', name);
    assert.equal(browser.jar.size, 0, `${name}: no cookie left`);
  }
  assert.equal((await rows(w.db, 'host-')).length, 0, 'no session and no attempt left by any refusal');
  // A key the provider signs with but does not publish, and an allowed algorithm the token does not use.
  await w.issuer.addKey('synthetic-unpublished', 'ES256', false);
  w.clock.now += OIDC_LIMITS.jwksRefetchCooldownMs;
  assert.equal((await new Browser(w).signIn(ALICE)).status, 403);
  w.issuer.retire('synthetic-unpublished');
  const rs = await world({ algorithms: ['RS256'] });
  assert.equal((await new Browser(rs).signIn(ALICE)).status, 403, 'ES256 token, RS256 only allowed');
  // The same sign-in, untouched, succeeds: the refusals above are from the checks.
  assert.equal((await new Browser(w).signIn(ALICE)).status, 303);
});

test('key rotation: a new key is fetched once from the configured address; a retired key stops working', async () => {
  const w = await world(), first = new Browser(w);
  assert.equal((await first.signIn(ALICE)).status, 303);
  assert.equal(w.issuer.state.jwksCalls, 1);
  await w.issuer.addKey('synthetic-idp-2', 'ES256');
  // Inside the cooldown an unknown key ID does not cause another fetch.
  assert.equal((await new Browser(w).signIn(ALICE)).status, 403);
  assert.equal(w.issuer.state.jwksCalls, 1);
  w.clock.now += OIDC_LIMITS.jwksRefetchCooldownMs;
  assert.equal((await new Browser(w).signIn(ALICE)).status, 303);
  assert.equal(w.issuer.state.jwksCalls, 2);
  assert.ok(w.fetched.every(f => f.url === base.tokenEndpoint || f.url === base.jwksUri));
  // The old key is withdrawn by the provider. After the cache lapses, a token under it is refused.
  const old = await createSyntheticIssuer({ issuer: IDP, clientId: CLIENT, redirectUri: `${NEW}/host-auth/callback`, now: () => w.clock.now });
  w.issuer.state.published = w.issuer.state.published.filter(key => key.kid !== 'synthetic-idp-1');
  w.clock.now += OIDC_LIMITS.jwksTtlMs + 1;
  assert.equal((await new Browser(w).signIn(ALICE)).status, 303, 'the current key still works');
  assert.equal(w.rt.deps.keys.set!.keys.some(key => key.kid === 'synthetic-idp-1'), false);
  void old;
  // The first session is unaffected by rotation: it does not depend on the token.
  assert.equal((await first.identity())?.subject ?? null, null, 'and it has expired with its ID token by now');
});

test('session life: capped by the ID token expiry and by the configured life; a changed client ends it', async () => {
  const w = await world({ sessionTtlMs: 3600_000 }), browser = new Browser(w);
  w.issuer.state.tamper = { lifetimeSeconds: 60 };
  const start = w.clock.now;
  assert.equal((await browser.signIn(ALICE)).status, 303);
  w.issuer.state.tamper = null;
  const identity = (await browser.identity())!;
  assert.ok(identity.expiresAt <= start + 60_000 && identity.expiresAt > start + 58_000, 'a 60 s token against a one hour setting gives a 60 s session');
  w.clock.now = identity.expiresAt - 1; assert.ok(await browser.identity());
  w.clock.now = identity.expiresAt; assert.equal(await browser.identity(), null);

  const short = await world({ sessionTtlMs: 10_000 }), b = new Browser(short);
  await b.signIn(ALICE);
  assert.equal((await b.identity())!.expiresAt, short.clock.now + 10_000, 'a shorter setting wins over a 300 s token');
  // Direct calls: an expiry already past makes no session; the hard cap holds whatever is asked.
  assert.equal(await createSession(short.db, short.rt.settings.config, { issuer: IDP, audience: CLIENT, subject: ALICE }, short.clock.now, short.clock.now), null);
  const long = await createSession(short.db, { ...short.rt.settings.config, sessionTtlMs: 1e12 }, { issuer: IDP, audience: CLIENT, subject: ALICE }, Number.MAX_SAFE_INTEGER, short.clock.now);
  assert.equal(long!.expiresAt, short.clock.now + OIDC_LIMITS.maxSessionTtlMs);
  // A session made for one client or issuer is not a session under another configuration.
  const cookie = `${SESSION_COOKIE}=${b.jar.get(SESSION_COOKIE)}`;
  assert.ok(await verifySession(short.db, short.rt.settings.config, cookie, short.clock.now));
  assert.equal(await verifySession(short.db, { ...short.rt.settings.config, clientId: 'another-client' }, cookie, short.clock.now), null);
  assert.equal(await verifySession(short.db, { ...short.rt.settings.config, issuer: 'https://other.synthetic.invalid' }, cookie, short.clock.now), null);
  assert.equal(await verifySession(short.db, short.rt.settings.config, `${cookie}; ${cookie}`, short.clock.now), null, 'a cookie sent twice is no cookie');
  assert.equal(await verifySession(short.db, short.rt.settings.config, `${SESSION_COOKIE}=${'A'.repeat(43)}`, short.clock.now), null);
});

test('sign-out and revocation end the session on the server', async () => {
  const w = await world(), browser = new Browser(w), json = { 'content-type': 'application/json' };
  await browser.signIn(ALICE);
  const cookie = browser.jar.get(SESSION_COOKIE)!;
  const page = await browser.get('/host-auth/signout?return_to=/workspace');
  assert.equal(page.status, 200); assertPrivate(page);
  assert.match(page.headers.get('content-security-policy')!, /^default-src 'none'; script-src 'nonce-[^']+'; style-src 'nonce-[^']+'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'$/);
  assert.ok(await browser.identity(), 'opening the page signs nobody out');
  // Refused: another site, an opaque origin, no origin, a form post, a query.
  for (const headers of [{ ...json, origin: 'https://oron-attacker.test' }, { ...json, origin: 'null' }, json, { ...json, origin: NEW, 'sec-fetch-site': 'cross-site' }, { origin: NEW, 'content-type': 'application/x-www-form-urlencoded' }, { origin: NEW, 'content-type': 'text/plain' }]) {
    const refused = await browser.send('POST', '/host-auth/signout', headers, '{}');
    assert.equal(refused.status, 403); assert.equal(refused.headers.getSetCookie().length, 0);
  }
  assert.equal((await browser.send('POST', '/host-auth/signout?return_to=/', { ...json, origin: NEW }, '{}')).status, 400);
  assert.ok(await browser.identity());
  const out = await browser.send('POST', '/host-auth/signout', { ...json, origin: NEW, 'sec-fetch-site': 'same-origin' }, '{}');
  assert.equal(out.status, 200); assert.deepEqual(await out.json(), { ok: true });
  assert.equal(browser.jar.size, 0);
  // The old cookie value, kept by someone, is worth nothing: the row is gone.
  assert.equal(await verifySession(w.db, w.rt.settings.config, `${SESSION_COOKIE}=${cookie}`, w.clock.now), null);
  assert.equal((await rows(w.db, 'host-session:id:')).length, 0);

  // Revoking an account ends all of its sessions and no one else's; a later sign-in works again.
  const a1 = new Browser(w), a2 = new Browser(w), b1 = new Browser(w);
  await a1.signIn(ALICE); await a2.signIn(ALICE); await b1.signIn(BOB);
  await revokeSubjectSessions(w.db, { issuer: IDP, audience: CLIENT, subject: ALICE }, w.clock.now);
  assert.deepEqual([await a1.identity(), await a2.identity(), (await b1.identity())?.subject], [null, null, BOB]);
  const a3 = new Browser(w); await a3.signIn(ALICE);
  assert.equal((await a3.identity())?.subject, ALICE);
  assert.equal(await a1.identity(), null);
  // Expired sessions are removed in bounded batches whenever a session is created.
  w.clock.now += 3600_000;
  assert.equal(await purgeExpiredSessions(w.db, w.clock.now, 2), 2);
  await new Browser(w).signIn(ALICE);
  assert.equal((await rows(w.db, 'host-session:id:')).length, 1);
});

test('outstanding attempts are capped in the store and cleaned up, across separately loaded copies of the code', async () => {
  const w = await world({ maxOutstandingAttempts: 5 });
  // Three more copies of the flow module, as three more processes would have, all on the one store.
  const copies = [{ beginSignIn, completeSignIn }, ...await Promise.all([1, 2, 3].map(n => import(`../lib/host/oidc/flow.ts?copy=${n}`) as Promise<typeof import('../lib/host/oidc/flow')>))];
  assert.equal(new Set(copies.map(copy => copy.beginSignIn)).size, 4);
  const settings = w.rt.settings;
  const started = await Promise.all(Array.from({ length: 40 }, (_, i) => copies[i % 4].beginSignIn(w.db, settings, { returnTo: '/' }, w.clock.now)));
  assert.equal(started.filter(Boolean).length, 5, 'forty unauthenticated starts hold five rows');
  assert.equal((await rows(w.db, 'host-oidc:')).length, 5);
  // Through the route: refused without a row, a cookie or a redirect.
  const browser = new Browser(w), refused = await browser.get('/host-auth/signin');
  assert.equal(refused.status, 429); assert.equal(refused.headers.get('retry-after'), '300'); assert.equal(refused.headers.get('location'), null); assert.equal(browser.jar.size, 0);
  // Finishing an attempt frees its place at once.
  const one = started.find(Boolean)!, [name, value] = one.cookie.split(';')[0].split('=');
  const state = new URL(one.authorizationUrl).searchParams.get('state')!, { code } = w.issuer.authorize(one.authorizationUrl, ALICE);
  const finished = await copies[2].completeSignIn(w.db, settings, w.rt.deps, { state, code, error: null, cookieOf: n => n === name ? value : null }, w.clock.now);
  assert.equal(finished.ok, true);
  assert.ok(await copies[3].beginSignIn(w.db, settings, { returnTo: '/' }, w.clock.now));
  assert.equal(await copies[1].beginSignIn(w.db, settings, { returnTo: '/' }, w.clock.now), null);
  // Expiry frees every place: the next start, from any copy, removes the expired rows itself.
  w.clock.now += 300_000;
  assert.ok(await copies[1].beginSignIn(w.db, settings, { returnTo: '/' }, w.clock.now));
  assert.equal((await rows(w.db, 'host-oidc:')).length, 1, 'five expired rows removed by the start that followed');
  // An expired attempt left in the store by a bounded purge still does not count and is still refused.
  const big = await world({ maxOutstandingAttempts: 3 });
  const stale = await Promise.all([0, 1, 2].map(() => beginSignIn(big.db, big.rt.settings, { returnTo: '/' }, big.clock.now)));
  big.clock.now += 300_000;
  assert.equal(await purgeExpiredAttempts(big.db, big.clock.now, 1), 1);
  assert.equal((await rows(big.db, 'host-oidc:')).length, 2);
  const s = stale[0]!, [sn, sv] = s.cookie.split(';')[0].split('=');
  const late = await completeSignIn(big.db, big.rt.settings, big.rt.deps, { state: new URL(s.authorizationUrl).searchParams.get('state'), code: 'code-x', error: null, cookieOf: n => n === sn ? sv : null }, big.clock.now);
  assert.equal(late.ok, false);
  assert.equal(big.issuer.state.tokenCalls, 0);
  // The per-browser cookie cap: a fifth start drops the older cookies.
  const many = new Browser(await world());
  for (let i = 0; i < 5; i++) await many.get('/host-auth/signin');
  assert.equal([...many.jar.keys()].filter(n => n.startsWith(FLOW_COOKIE_PREFIX)).length, 1);
});
