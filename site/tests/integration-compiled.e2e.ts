/**
 * The combined candidate as two compiled applications, in a real browser. Needs both builds first:
 *
 *   npm run build                                  (Sites Worker, dist/server)
 *   ORON_HOST_AUTH=oidc npm run build:vercel       (Next with the provider sign-in root, .next)
 *   node --experimental-loader ./tests/node-loader.mjs --test tests/integration-compiled.e2e.ts
 *
 * What is real: the compiled Sites Worker running in workerd (Miniflare) on its own D1, with the cutover fence
 * on; the compiled Next application (`next start`) with `oidc-composition.ts` as its host root; the HTTPS calls
 * that Next process makes to the issuer's token and key addresses; a headless Chrome.
 * What is a fixture: the HTTPS front door (one local port, temporary self-signed certificate, `*.localhost`
 * names), which also plays the Sites platform (a synthetic session cookie becomes the platform identity
 * headers; caller-supplied ones are dropped); the issuer (tests/oidc-synthetic-issuer.ts); the Next host's
 * store (the in-process preview fixture, so it is neither durable nor freezable from outside: those are
 * covered by tests/integration-durable.test.ts); every account, key and setting. Nothing leaves the machine.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:https';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Log, LogLevel, Miniflare } from 'miniflare';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';
import { PREVIEW_OWNER_ID } from '../lib/host/vercel/preview-identity';
import { chrome, CHROME, type Person } from './e2e-chrome';
import { createSyntheticIssuer, type SyntheticIssuer } from './oidc-synthetic-issuer';
import { tickHeaders } from './fixtures/scheduler-service/index.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const OWNER = PREVIEW_OWNER_ID, STUDENT = 'synthetic-sites-student', CLIENT = 'synthetic-oron-client';
const SITES_COOKIE = '__Host-synthetic-sites-session', SESSION = '__Host-oron-session', FREEZE = 'migration:freeze';
const ACCOUNTS = ['synthetic-subject-owner', 'synthetic-subject-student', 'synthetic-subject-stranger'];
const freePort = () => new Promise<number>((resolve, reject) => { const server = netServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const { port } = server.address() as { port: number }; server.close(() => resolve(port)); }); });
const built = existsSync(join(root, '.next/BUILD_ID')) && existsSync(join(root, 'dist/server/wrangler.json'));
const skip = !built ? 'Run both builds first (see the header).' : !CHROME ? 'No Chrome found (set ORON_E2E_CHROME).' : false;

type Seen = { host: string; method: string; path: string; origin: string | null; status: number };
type World = Awaited<ReturnType<typeof world>>;

async function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'oron-compiled-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const port = await freePort();
  const names = { sites: `oron-sites.localhost:${port}`, next: `oron-new.localhost:${port}`, idp: `oron-idp.localhost:${port}`, foreign: `oron-attacker.localhost:${port}` };
  const SITES = `https://${names.sites}`, NEW = `https://${names.next}`, IDP = `https://${names.idp}`, FOREIGN = `https://${names.foreign}`;
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=oron-compiled-e2e', '-addext', `subjectAltName=${Object.values(names).map(name => `DNS:${name.split(':')[0]}`).join(',')}`, '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });

  const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair, publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const linkConfig = { proofIssuer: `${SITES}/identity-link`, legacyOrigin: SITES, legacyApprovePath: '/account-link/approve', providers: [{ issuer: IDP, audience: CLIENT }], targets: [{ id: 'new-host', audience: `${NEW}/identity-link`, origin: NEW, returnPath: '/account-link/return' }], challengeTtlMs: 600_000, proofTtlMs: 120_000, clockSkewMs: 5_000 };
  const oidc = { issuer: IDP, authorizationEndpoint: `${IDP}/authorize`, tokenEndpoint: `${IDP}/token`, jwksUri: `${IDP}/keys`, clientId: CLIENT, algorithms: ['ES256'], origin: NEW, sessionTtlMs: 3600_000 };
  const issuer = await createSyntheticIssuer({ issuer: IDP, clientId: CLIENT, redirectUri: `${NEW}/host-auth/callback` });

  // The compiled Sites Worker, in workerd, with the link settings its owner would enter and the fence on.
  const compiled = join(root, 'dist', 'server'), config = JSON.parse(await readFile(join(compiled, 'wrangler.json'), 'utf8'));
  const modules = [config.main, ...(await readdir(compiled, { recursive: true })).filter(name => name !== config.main && /\.m?js$/.test(name))].map(name => ({ type: 'ESModule' as const, path: join(compiled, name) }));
  const sitesOutbound: string[] = [];
  const worker = new Miniflare({ modules, modulesRoot: compiled, compatibilityFlags: config.compatibility_flags, compatibilityDate: config.compatibility_date, d1Databases: ['DB'], log: new Log(LogLevel.WARN),
    bindings: { SITE_OWNER_PRIVATE: 'true', SITE_ORIGIN: SITES, TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 61).toString('base64'), ORON_CUTOVER_FENCE: 'synthetic', STUDENT_JOURNAL_PARTICIPANTS: JSON.stringify([STUDENT]),
      IDENTITY_LINK_CONFIG: JSON.stringify(linkConfig), IDENTITY_LINK_SIGNING_KEY: JSON.stringify({ ...await crypto.subtle.exportKey('jwk', pair.privateKey), kid: 'synthetic-compiled-1' }) },
    async outboundService(request: Request) { sitesOutbound.push(`${request.method} ${new URL(request.url).host}`); return new Response('blocked', { status: 599 }); } });
  t.after(() => worker.dispose());
  const sitesDb = await worker.getD1Database('DB');
  for (const statement of FIXTURE_SCHEMA.split('--> statement-breakpoint').map(part => part.trim()).filter(Boolean)) await sitesDb.prepare(statement).run();
  await sitesDb.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").bind(OWNER, Date.now()).run();
  const sitesSessions = new Map<string, string>();

  // The compiled Next application. It is given settings by name, as its operator would; every value is synthetic.
  const base: Record<string, string> = { NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', ORON_HOST: 'vercel', SITE_ORIGIN: NEW, VERCEL_ENV: 'preview', ORON_VERCEL_STORAGE: 'synthetic-fixture', ORON_HOST_AUTH: 'oidc',
    ORON_OIDC_CONFIG: JSON.stringify(oidc), ORON_IDENTITY_LINK_CONFIG: JSON.stringify(linkConfig), ORON_IDENTITY_LINK_TARGET: 'new-host', STUDENT_JOURNAL_PARTICIPANTS: JSON.stringify([STUDENT]),
    ORON_IDENTITY_LINK_KEYS: JSON.stringify([{ keyId: 'synthetic-compiled-1', jwk: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x }, notBefore: Date.now() - 3600_000, notAfter: Date.now() + 3600_000 }]),
    // The front door's certificate, so this process can verify the issuer it calls.
    NODE_EXTRA_CA_CERTS: join(dir, 'cert.pem') };
  async function nextHost(changes: Record<string, string | undefined> = {}) {
    const nextPort = await freePort(), env: Record<string, string> = { PATH: process.env.PATH!, HOME: process.env.HOME!, ...base };
    for (const [name, value] of Object.entries(changes)) { if (value === undefined) delete env[name]; else env[name] = value; }
    const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(nextPort)], { cwd: root, env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout!.on('data', (chunk: Buffer) => { log += chunk; }); child.stderr!.on('data', (chunk: Buffer) => { log += chunk; });
    t.after(() => new Promise<void>(resolve => { if (child.exitCode !== null) return resolve(); child.once('exit', () => resolve()); child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 5000).unref(); }));
    for (const deadline = Date.now() + 60_000; !/Ready (on|in) /.test(log);) { if (child.exitCode !== null || Date.now() > deadline) throw new Error(`next start failed:\n${log}`); await new Promise(resolve => setTimeout(resolve, 100)); }
    /** One request straight to this process, with the Host and scheme the front door would give it. */
    const send = (method: string, path: string, headers: Record<string, string> = {}, body?: string) => new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((resolve, reject) => {
      const outgoing = httpRequest({ host: '127.0.0.1', port: nextPort, path, method, agent: false, headers: { ...headers, host: names.next, 'x-forwarded-proto': 'https', 'x-forwarded-host': names.next } }, incoming => {
        const chunks: Buffer[] = [];
        incoming.on('data', chunk => chunks.push(chunk as Buffer)).on('end', () => resolve({ status: incoming.statusCode ?? 0, headers: incoming.headers, body: Buffer.concat(chunks) })).on('error', reject);
      });
      outgoing.on('error', reject).end(body);
    });
    return { send, log: () => log };
  }
  const main = await nextHost();

  const seen: Seen[] = [];
  async function idp(method: string, url: URL, body: string) {
    if (method === 'GET' && url.pathname === '/authorize') {
      const request = Buffer.from(url.href).toString('base64url');
      return new Response(`<!doctype html><meta charset="utf-8"><title>Synthetic issuer</title><body style="font:16px system-ui;margin:3rem"><h1>Synthetic issuer</h1><p>Fixture accounts. This is not a real provider.</p>${ACCOUNTS.map(subject => `<p><a id="${subject}" href="/continue?subject=${subject}&request=${request}">Continue as ${subject}</a></p>`).join('')}</body>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (method === 'GET' && url.pathname === '/continue' && ACCOUNTS.includes(url.searchParams.get('subject') ?? '')) return new Response(null, { status: 302, headers: { location: issuer.authorize(Buffer.from(url.searchParams.get('request') ?? '', 'base64url').toString(), url.searchParams.get('subject')!).location } });
    if (method === 'POST' && url.pathname === '/token') return issuer.token(new URLSearchParams(body));
    if (method === 'GET' && url.pathname === '/keys') return issuer.jwks();
    return new Response('Not found.', { status: 404 });
  }
  const server = createServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }, (incoming, outgoing) => {
    void (async () => {
      const name = incoming.headers.host ?? '', path = incoming.url ?? '/', method = incoming.method ?? 'GET';
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks), headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(incoming.headers)) if (typeof value === 'string' && !['host', 'connection', 'content-length', 'accept-encoding'].includes(key)) headers[key] = value;
      const out: Record<string, string | string[]> = {};
      let status = 404, payload: Buffer = Buffer.from('Not found.');
      if (name === names.next) {
        const answer = await main.send(method, path, headers, body.length ? body.toString() : undefined);
        status = answer.status; payload = answer.body;
        for (const [key, value] of Object.entries(answer.headers)) if (value !== undefined && !['connection', 'transfer-encoding', 'keep-alive'].includes(key)) out[key] = value;
      } else {
        let response: Response;
        if (name === names.sites) {
          // The Sites platform: caller identity headers are dropped; its own session becomes the injected headers.
          for (const key of Object.keys(headers)) if (key.startsWith('oai-authenticated-')) delete headers[key];
          const user = sitesSessions.get((headers.cookie ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(`${SITES_COOKIE}=`))?.slice(SITES_COOKIE.length + 1) ?? '');
          if (user) { headers['oai-authenticated-user-id'] = user; headers['oai-authenticated-user-email'] = `${user.replace(/[^a-z0-9-]/g, '-')}@sites.invalid`; }
          response = await worker.dispatchFetch(`${SITES}${path}`, { method, headers, body: method === 'GET' || method === 'HEAD' ? undefined : body, redirect: 'manual' }) as unknown as Response;
        } else if (name === names.idp) response = await idp(method, new URL(`${IDP}${path}`), body.toString());
        else if (name === names.foreign) response = new Response('<!doctype html><title>Synthetic foreign site</title><p>Synthetic foreign site.</p>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
        else response = new Response('Not found.', { status: 404 });
        status = response.status; payload = Buffer.from(await response.arrayBuffer());
        response.headers.forEach((value, key) => { if (!['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding'].includes(key)) out[key] = value; });
        if (response.headers.getSetCookie().length) out['set-cookie'] = response.headers.getSetCookie();
      }
      seen.push({ host: name, method, path, origin: incoming.headers.origin ?? null, status });
      delete out['content-length'];
      outgoing.writeHead(status, out).end(payload);
    })().catch(error => { outgoing.writeHead(500).end(String(error)); });
  });
  await new Promise<void>(resolve => server.listen(port, '::', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const person = await chrome(t, port, Object.values(names));
  return { names, SITES, NEW, IDP, FOREIGN, issuer: issuer as SyntheticIssuer, sitesDb, sitesSessions, sitesOutbound, seen, person, main, nextHost, oidc };
}

const at = (person: Person, origin: string, path: string) => person.until(`location.origin === ${JSON.stringify(origin)} && location.pathname === ${JSON.stringify(path)} && document.readyState === 'complete'`, `${origin}${path}`);
/** What the application answers this browser, asked from one of the new host's own pages. */
async function api(w: World, person: Person, path: string, init = '{}') {
  if (!(await person.href()).startsWith(`${w.NEW}/host-auth/signout`)) { await person.goto('about:blank'); await person.goto(`${w.NEW}/host-auth/signout`); }
  return person.evaluate<{ status: number; body: Record<string, unknown> | null }>(`fetch(${JSON.stringify(path)}, ${init}).then(r => r.text().then(text => { let body = null; try { body = JSON.parse(text); } catch (e) {} return { status: r.status, body }; }))`);
}
const ACCESS = '/api/student-workspace-access', JOURNAL = '/api/student-workspace/journal';
async function signIn(w: World, person: Person, subject: string) {
  // The return path is an application address that answers every browser, signed in or not, without redirecting.
  await person.goto(`${w.NEW}/signin-with-chatgpt?return_to=${encodeURIComponent(ACCESS)}`);
  await at(person, w.IDP, '/authorize');
  await person.shot('issuer');
  await person.click(subject);
  await at(person, w.NEW, ACCESS);
}
async function signInSites(w: World, person: Person, user: string) {
  const id = `sites-session-${w.sitesSessions.size}`;
  w.sitesSessions.set(id, user);
  await person.setCookie(w.SITES, SITES_COOKIE, id);
}
async function toApproval(w: World, person: Person) {
  await person.goto('about:blank'); await person.goto(`${w.NEW}/signin-with-chatgpt`);
  await at(person, w.NEW, '/account-link/begin');
  await person.until("document.getElementById('start')", 'the start button');
  await person.click('start');
  await person.until("!document.getElementById('started').hidden && document.getElementById('code').innerText", 'the confirmation code');
  const code = await person.text('code');
  await person.click('approve-same-tab');
  await person.until(`location.origin === ${JSON.stringify(w.SITES)} && document.getElementById('status') && !/^Checking/.test(document.getElementById('status').innerText)`, 'the Sites approval page');
  return code;
}
async function link(w: World, person: Person) {
  const code = await toApproval(w, person);
  await person.shot('sites-approval');
  await person.type('code', code);
  await person.click('submit');
  await person.until(`location.origin === ${JSON.stringify(w.NEW)} && document.getElementById('review') && !document.getElementById('review').hidden`, 'the confirmation');
  await person.shot('confirmation');
  await person.click('confirm');
  await person.until("/^(Linked|Not linked)/.test(document.getElementById('status').innerText)", 'the result');
  return person.text('status');
}

test('compiled Sites Worker and compiled Next: an existing owner and student sign in at the issuer, link, and are their legacy IDs to the application; mapped return, revocation, replay, a frozen Sites, sign-out', { skip, timeout: 240_000 }, async t => {
  const w = await world(t), owner = await w.person('owner'), student = await w.person('student'), thief = await w.person('thief');
  const sessionCount = () => w.seen.filter(entry => entry.host === w.names.next && entry.path.startsWith('/host-auth/callback') && entry.status === 303).length;

  // Signed out, and signed in at the provider but not linked: the application has no account for the browser.
  await owner.goto(`${w.NEW}/host-auth/signout`);
  assert.equal((await api(w, owner, ACCESS)).status, 401);
  await signInSites(w, owner, OWNER);
  await signIn(w, owner, 'synthetic-subject-owner');
  assert.deepEqual((await owner.cookies(w.NEW)).map(c => ({ name: c.name, httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite, path: c.path })), [{ name: SESSION, httpOnly: true, secure: true, sameSite: 'Lax', path: '/' }]);
  assert.equal((await api(w, owner, ACCESS)).status, 401);
  // A forged platform header is not an identity on the new host.
  assert.equal((await api(w, owner, ACCESS, `{ headers: { 'oai-authenticated-user-id': ${JSON.stringify(OWNER)}, 'oai-authenticated-user-email': 'forged@forged.invalid' } }`)).status, 401);

  // The owner links: the compiled Worker signs the proof, the compiled Next host verifies it.
  assert.equal(await link(w, owner), `Linked. This sign-in now opens Oron account ${OWNER} (owner).`);
  await owner.shot('linked');
  const list = await api(w, owner, ACCESS);
  assert.equal(list.status, 200, JSON.stringify(list));
  // Mapped return: the application's sign-in address goes to the asked path, not back into the link.
  await owner.goto('about:blank'); await owner.goto(`${w.NEW}/signin-with-chatgpt?return_to=${encodeURIComponent(ACCESS)}`);
  await at(owner, w.NEW, ACCESS);
  await owner.goto('about:blank'); await owner.goto(`${w.NEW}/signin-with-chatgpt?return_to=${encodeURIComponent(`//${w.names.foreign}/`)}`);
  await at(owner, w.NEW, '/');

  // Sites frozen: its approval step writes, so it is refused (503) and nothing is signed; after the thaw the student links.
  await signInSites(w, student, STUDENT);
  await signIn(w, student, 'synthetic-subject-student');
  assert.equal((await api(w, student, JOURNAL)).status, 401);
  await w.sitesDb.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(FREEZE, JSON.stringify({ epoch: 1, token: 'synthetic-freeze-token', status: 'draining', startedAt: Date.now(), deadline: Date.now() + 60_000 }), Date.now()).run();
  const sitesRows = async () => Number((await w.sitesDb.prepare("SELECT COUNT(*) AS total FROM keys WHERE key LIKE 'identity-link:%'").first<{ total: number }>())!.total);
  const beforeFreeze = await sitesRows();
  await toApproval(w, student);
  await student.shot('sites-frozen');
  assert.equal(w.seen.some(entry => entry.host === w.names.sites && entry.method === 'POST' && entry.path === '/account-link/prepare' && entry.status === 503), true, JSON.stringify(w.seen.filter(entry => entry.host === w.names.sites)));
  assert.equal(await student.text('status'), 'This link cannot be approved (unavailable, try again shortly).');
  assert.equal(await sitesRows(), beforeFreeze);
  await w.sitesDb.prepare('DELETE FROM keys WHERE key=?').bind(FREEZE).run();
  assert.equal(await link(w, student), `Linked. This sign-in now opens Oron account ${STUDENT} (student).`);

  // The student is their own legacy ID with the student workspace, and is not the owner.
  assert.equal((await api(w, student, JOURNAL)).status, 200);
  assert.equal((await api(w, student, ACCESS)).status, 403);
  // The owner revokes the student through the application's own route; the grant check then refuses the student.
  const entry = ((await api(w, owner, ACCESS)).body!.participants as Array<{ actor: string; generation: string | null }>).find(item => item.actor === STUDENT);
  assert.ok(entry, 'the enrolled student is listed for the linked owner');
  const revoked = await api(w, owner, ACCESS, `{ method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ actor: STUDENT, active: false, generation: entry.generation }))} }`);
  assert.equal(revoked.status, 200, JSON.stringify(revoked));
  assert.equal((await api(w, student, JOURNAL)).status, 404);
  assert.equal((await api(w, owner, ACCESS)).status, 200);

  // Replay: a callback opened first by another browser is refused and left usable; then it works once.
  const victim = await w.person('victim');
  await victim.goto(`${w.NEW}/host-auth/signin`);
  await at(victim, w.IDP, '/authorize');
  const callback = w.issuer.authorize(Buffer.from(await victim.evaluate<string>("new URL(document.getElementById('synthetic-subject-stranger').href).searchParams.get('request')"), 'base64url').toString(), 'synthetic-subject-stranger').location;
  const exchanges = w.issuer.state.tokenCalls, sessions = sessionCount();
  await thief.goto(callback);
  assert.equal(await thief.evaluate('document.body.innerText'), 'Sign-in did not finish. Start again.');
  assert.equal(w.issuer.state.tokenCalls, exchanges);
  await victim.goto(callback);
  // Signed in with no link, the application's front page sends this browser to the link offer.
  await at(victim, w.NEW, '/account-link/begin');
  for (const browser of [victim, thief]) { await browser.goto('about:blank'); await browser.goto(callback); assert.equal(await browser.evaluate('document.body.innerText'), 'Sign-in did not finish. Start again.'); }
  assert.equal(w.issuer.state.tokenCalls, exchanges + 1);
  assert.equal(sessionCount(), sessions + 1);
  // Signed in at the provider with no link, the stranger is nobody, and cannot begin a link to the owner's account without the owner's Sites session.
  assert.equal((await api(w, victim, ACCESS)).status, 401);

  // A foreign site cannot sign the owner out. The owner's own button does, and the old cookie is then worthless.
  await owner.goto(`${w.FOREIGN}/`);
  assert.equal(await owner.evaluate(`fetch(${JSON.stringify(`${w.NEW}/host-auth/signout`)}, { method: 'POST', mode: 'no-cors', credentials: 'include', headers: { 'content-type': 'text/plain' }, body: '{}' }).then(r => r.type, () => 'blocked')`), 'blocked');
  assert.equal(w.seen.filter(entry => entry.origin === w.FOREIGN && entry.host === w.names.next).every(entry => entry.status === 403), true);
  assert.equal((await api(w, owner, ACCESS)).status, 200);
  const kept = (await owner.cookies(w.NEW)).find(c => c.name === SESSION)!.value;
  await owner.goto(`${w.NEW}/host-auth/signout`);
  await owner.shot('signout');
  await owner.click('signout');
  // Signed out, the application's front page sends the browser to sign in again.
  await at(owner, w.IDP, '/authorize');
  assert.equal((await api(w, owner, ACCESS)).status, 401);
  await owner.setCookie(w.NEW, SESSION, kept);
  assert.equal((await api(w, owner, ACCESS)).status, 401);
  // Signing in again reaches the same account without linking again.
  await signIn(w, owner, 'synthetic-subject-owner');
  assert.equal((await api(w, owner, ACCESS)).status, 200);

  // The Worker made no outbound request, and no address the new host served kept a code or state.
  assert.deepEqual(w.sitesOutbound, []);
  assert.equal(w.seen.filter(entry => entry.host === w.names.next && /[?&](code|state)=/.test(entry.path)).every(entry => entry.path.startsWith('/host-auth/callback?')), true);
});

test('compiled Next: closed in production and without the named mode; an attempt past its life is refused with no exchange; a session is no longer than the ID token', { skip, timeout: 180_000 }, async t => {
  const w = await world(t);
  const statuses = async (host: Awaited<ReturnType<World['nextHost']>>) => {
    const out: number[] = [];
    for (const [method, path] of [['GET', '/host-auth/signin'], ['GET', '/host-auth/callback?state=a&code=b'], ['GET', '/host-auth/signout'], ['POST', '/host-auth/signout'], ['GET', '/account-link/begin'], ['POST', '/account-link/begin'], ['GET', '/signin-with-chatgpt'], ['GET', ACCESS]] as const) {
      out.push((await host.send(method, path, method === 'POST' ? { origin: w.NEW, 'content-type': 'application/json', 'oai-authenticated-user-id': OWNER } : { 'oai-authenticated-user-id': OWNER, 'oai-authenticated-user-email': 'forged@forged.invalid' }, method === 'POST' ? '{}' : undefined)).status);
    }
    return out;
  };
  // Every setting present, but the deployment is production: no store, so no sign-in, no link and no account.
  const production = await statuses(await w.nextHost({ VERCEL_ENV: 'production' }));
  assert.deepEqual(production.slice(0, 7), [404, 404, 404, 404, 404, 404, 404]);
  assert.notEqual(production[7], 200);
  // Production with the hosted mode named and no store settings is closed as well.
  assert.deepEqual((await statuses(await w.nextHost({ VERCEL_ENV: 'production', ORON_VERCEL_STORAGE: 'hosted-synthetic' }))).slice(0, 6), [404, 404, 404, 404, 404, 404]);
  // A preview whose run-time settings do not name the sign-in mode: the preview host as before, with no provider sign-in or link.
  const unnamed = await statuses(await w.nextHost({ ORON_HOST_AUTH: undefined }));
  assert.deepEqual(unnamed.slice(0, 6), [404, 404, 404, 404, 404, 404]);
  assert.notEqual(unnamed[7], 200);
  // A preview with the mode named and no provider setting.
  assert.deepEqual((await statuses(await w.nextHost({ ORON_OIDC_CONFIG: undefined }))).slice(0, 7), [404, 404, 404, 404, 404, 404, 404]);

  // A host with a two-second attempt life.
  const short = await w.nextHost({ ORON_OIDC_CONFIG: JSON.stringify({ ...w.oidc, flowTtlMs: 2000 }) });
  const begin = async () => {
    const start = await short.send('GET', '/host-auth/signin');
    assert.equal(start.status, 303);
    const cookie = (start.headers['set-cookie'] as string[]).map(line => line.split(';')[0]).join('; ');
    return { cookie, path: new URL(w.issuer.authorize(String(start.headers.location), 'synthetic-subject-owner').location) };
  };
  const late = await begin(), calls = w.issuer.state.tokenCalls;
  await new Promise(resolve => setTimeout(resolve, 2600));
  const refused = await short.send('GET', `${late.path.pathname}${late.path.search}`, { cookie: late.cookie });
  assert.equal(refused.status, 403);
  assert.equal(w.issuer.state.tokenCalls, calls);
  assert.equal(((refused.headers['set-cookie'] ?? []) as string[]).some(line => line.startsWith(`${SESSION}=`)), false);
  // In time, with an ID token that expires in 90 seconds although the configured session life is an hour.
  w.issuer.state.tamper = { claims: { exp: Math.floor(Date.now() / 1000) + 90 } };
  const timely = await begin();
  const done = await short.send('GET', `${timely.path.pathname}${timely.path.search}`, { cookie: timely.cookie });
  w.issuer.state.tamper = null;
  assert.equal(done.status, 303);
  const session = (done.headers['set-cookie'] as string[]).find(line => line.startsWith(`${SESSION}=`))!;
  const maxAge = Number(/Max-Age=(\d+)/.exec(session)![1]);
  assert.equal(maxAge > 0 && maxAge <= 90, true, session.replace(/=[^;]+/, '=…'));
  // The same redirect again: refused, one exchange.
  assert.equal((await short.send('GET', `${timely.path.pathname}${timely.path.search}`, { cookie: timely.cookie })).status, 403);
  assert.equal(w.issuer.state.tokenCalls, calls + 1);
});

test('compiled Next: the Sites service flags, a valid Sites scheduler signature and a Telegram secret open nothing on this host, in preview or production', { skip, timeout: 180_000 }, async t => {
  const w = await world(t);
  // Everything a mistaken copy of the Sites settings would carry. On Sites these flags are what `serviceOwner()` trusts.
  const SCHEDULER_SECRET = 'synthetic-scheduler-secret-0123456789abcdef', TELEGRAM_SECRET = 'synthetic-telegram-webhook-secret';
  const legacy = { SITE_OWNER_PRIVATE: 'true', SERVICE_TICKS_ENABLED: 'true', SCHEDULER_SECRET, AUTOMATION_SECRET: 'synthetic-automation-secret-0123456789', TELEGRAM_WEBHOOK_SECRET: TELEGRAM_SECRET, TELEGRAM_BOT_TOKEN: 'synthetic-telegram-token', CRON_SECRET: 'synthetic-cron-secret-0123456789', ORON_SITE_ACCESS_TOKEN: 'synthetic-site-access-token' };
  const json = { 'content-type': 'application/json', origin: w.NEW };
  const probes: Array<[string, string, Record<string, string>, string | undefined]> = [
    ['signed scheduler tick', '/api/scheduler/tick', { ...json, ...tickHeaders(SCHEDULER_SECRET) }, '{}'],
    ['automation tick with its bearer', '/api/automation/tick', { ...json, authorization: 'Bearer synthetic-automation-secret-0123456789' }, '{}'],
    ['service route', '/api/service/telegram-setup', json, '{}'],
    ['service inbox', '/api/service/inbox/events', { ...json, 'oai-sites-authorization': 'Bearer synthetic-site-access-token' }, '{}'],
    ['MCP tool call with no account', '/mcp', json, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'oron_status', arguments: {} } })],
    ['Telegram webhook with the secret', '/api/telegram/webhook', { ...json, 'x-telegram-bot-api-secret-token': TELEGRAM_SECRET }, JSON.stringify({ update_id: 9001 })],
    ['wake-up scheduler start', '/api/scheduler/vercel-wakeup/start', { ...json, ...tickHeaders(SCHEDULER_SECRET) }, '{}'],
    ['wake-up queue consumer', '/api/queues/oron-wakeup', json, '{}'],
  ];
  const run = async (changes: Record<string, string | undefined>) => {
    const host = await w.nextHost({ ...legacy, ...changes }), out: Record<string, number> = {};
    for (const [name, path, headers, body] of probes) out[name] = (await host.send('POST', path, { ...headers, 'oai-authenticated-user-id': OWNER, 'oai-authenticated-user-email': 'forged@forged.invalid' }, body)).status;
    out['wake-up cron sweep'] = (await host.send('GET', '/api/scheduler/vercel-wakeup/sweep/0', { authorization: 'Bearer synthetic-cron-secret-0123456789' })).status;
    return out;
  };
  // The Telegram answer is the relay-style generic refusal: its ingress is not configured, so nothing is stored or dispatched.
  const expected = { 'signed scheduler tick': 403, 'automation tick with its bearer': 401, 'service route': 403, 'service inbox': 403, 'MCP tool call with no account': 403, 'Telegram webhook with the secret': 503, 'wake-up scheduler start': 404, 'wake-up queue consumer': 404, 'wake-up cron sweep': 404 };
  for (const [name, changes] of [['preview, provider sign-in mode', {}], ['preview, preview-session mode', { ORON_HOST_AUTH: undefined }], ['production', { VERCEL_ENV: 'production' }], ['production with the hosted mode named', { VERCEL_ENV: 'production', ORON_VERCEL_STORAGE: 'hosted-synthetic' }]] as const) {
    assert.deepEqual(await run(changes), expected, name);
  }
});
