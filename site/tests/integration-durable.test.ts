/**
 * The combined candidate on a durable store, offline. Run it by name or with the backend suite:
 *
 *   node --experimental-loader ./tests/node-loader.mjs --test tests/integration-durable.test.ts
 *
 * What is real: the Next route module `app/host-auth/[action]` with its cutover wrapper, `lib/host/cutover`
 * (fence, admission, freeze, thaw), the OIDC and account-link modules, `lib/oron/store.ts` and
 * `lib/oron/student-workspace.ts`, the persistence adapter `createLibsqlD1`, the export in
 * `persistence/rehearsal.ts`, and a libSQL engine writing one database file.
 * What is a fixture: the composition (a test root that hands each host instance its own libSQL connection to
 * that one file, with the fence on), the issuer (tests/oidc-synthetic-issuer.ts behind the global `fetch`),
 * the Sites side (in-memory fixture store and a synthetic platform session), every account and key.
 * A "host instance" is a separately loaded copy of every module with its own connection; a "restart" closes
 * all connections and loads new copies. No hosted store, provider, credential or real data is involved.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { createLibsqlD1, type SqlPort } from '../lib/host/persistence/libsql-d1';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';
import { HOST_LOCAL_KEY_FILTER, isHostLocalKey } from '../lib/host/host-local';
import { identityLinkConfig, requestFacts, type VerifiedIdentity } from '../lib/host/identity-link/contract';
import { approveLink, prepareApproval } from '../lib/host/identity-link/legacy-host';
import { beginLink, redeemLink, resolveLinkedAccount, type LinkStart } from '../lib/host/identity-link/new-host';
import { oidcConfig } from '../lib/host/oidc/config';
import { keySetCache } from '../lib/host/oidc/flow';
import { SESSION_COOKIE, verifySession } from '../lib/host/oidc/session';
import { beginFreeze, thaw } from '../lib/host/cutover/admission';
import { createMemoryArchive, exportSnapshot } from '../lib/host/persistence/rehearsal';
import { createSyntheticIssuer } from './oidc-synthetic-issuer';
import { createFetchSqlStore, SQL_ORIGIN } from './fetch-sql-port';

type Slot = { env: Record<string, unknown>; headers: Headers; hostAuth?: () => unknown };
const slots: Record<string, Slot> = (globalThis as unknown as { __oronIntegration: Record<string, Slot> }).__oronIntegration = {};
registerHooks({ resolve(specifier, context, nextResolve) {
  const name = /\?ih=([a-z0-9-]+)$/.exec(context.parentURL ?? '')?.[1];
  if (!name) return nextResolve(specifier, context);
  // Sites is the platform module (no composition exports). A new-host instance is a composed host.
  if (specifier === 'cloudflare:workers') return { url: `data:text/javascript,${encodeURIComponent(`const s=globalThis.__oronIntegration[${JSON.stringify(name)}];export const env=new Proxy({},{get:(_,k)=>s.env[k],has:(_,k)=>k in s.env});export const waitUntil=()=>{};${name === 'sites' ? '' : 'export const hostAuth=()=>s.hostAuth?s.hostAuth():null;export const identityLink=()=>null;export const trustedIdentityHeaders=async()=>new Headers();'}`)}#${name}`, shortCircuit: true };
  if (specifier === 'next/headers') return { url: `data:text/javascript,${encodeURIComponent(`export const headers=async()=>globalThis.__oronIntegration[${JSON.stringify(name)}].headers;`)}#${name}`, shortCircuit: true };
  if (specifier === 'next/server') return { url: 'data:text/javascript,export const after=()=>{};', shortCircuit: true };
  const resolved = nextResolve(specifier, context);
  return resolved.url.startsWith('file:') && !resolved.url.includes('/node_modules/') && !resolved.url.includes('?') ? { ...resolved, url: `${resolved.url}?ih=${name}` } : resolved;
} });

const SITES = 'https://oron-sites.test', NEW = 'https://oron-new.test', IDP = 'https://idp.synthetic.invalid', CLIENT = 'synthetic-oron-client';
const OWNER = 'synthetic-sites-owner', STUDENT = 'synthetic-sites-student';
const settings = { config: oidcConfig({ issuer: IDP, authorizationEndpoint: `${IDP}/authorize`, tokenEndpoint: `${IDP}/token`, jwksUri: `${IDP}/keys`, clientId: CLIENT, algorithms: ['ES256'], origin: NEW, sessionTtlMs: 3600_000, maxOutstandingAttempts: 6 }), clientSecret: null };
const link = identityLinkConfig({ proofIssuer: `${SITES}/identity-link`, legacyOrigin: SITES, legacyApprovePath: '/account-link/approve', providers: [{ issuer: IDP, audience: CLIENT }], targets: [{ id: 'new-host', audience: `${NEW}/identity-link`, origin: NEW, returnPath: '/account-link/return' }], challengeTtlMs: 600_000, proofTtlMs: 120_000, clockSkewMs: 5_000 });
const pair = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair;
const signer = { keyId: 'synthetic-integration-1', key: pair.privateKey }, verification = [{ keyId: 'synthetic-integration-1', key: pair.publicKey, notBefore: Date.now() - 3600_000, notAfter: Date.now() + 3600_000 }];
const issuer = await createSyntheticIssuer({ issuer: IDP, clientId: CLIENT, redirectUri: `${NEW}/host-auth/callback` });

// Every outbound request of the process ends here. The fence wraps this function, so a refused dispatch never reaches it.
const outbound: string[] = [];
const sqlServer = createFetchSqlStore();
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(String(input));
  // The synthetic database server. Its requests are storage transport, not provider calls, and are counted apart.
  if (url.origin === SQL_ORIGIN) return sqlServer.serve(init.method ?? 'GET', String(init.body));
  outbound.push(`${init.method ?? 'GET'} ${url.pathname}`);
  if (url.origin !== IDP) throw new Error(`unexpected outbound request to ${url.origin}`);
  return url.pathname === '/token' ? issuer.token(new URLSearchParams(String(init.body))) : issuer.jwks();
}) as typeof fetch;
test.after(() => { globalThis.fetch = realFetch; });

const schema = FIXTURE_SCHEMA.replaceAll('--> statement-breakpoint', '');
const dir = mkdtempSync(join(tmpdir(), 'oron-integration-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const file = `file:${join(dir, 'host.db')}`;
const clients: Client[] = [];
function connect() { const client = createClient({ url: file }); clients.push(client); return createLibsqlD1(client as unknown as SqlPort); }
// Each instance's copy of the cutover runtime wraps the one global `fetch` of this process. A stopped instance's
// wrapper must pass through, as a stopped process's would not exist, so its fence setting is cleared.
function closeAll() { for (const slot of Object.values(slots)) delete slot.env.ORON_CUTOVER_FENCE; for (const client of clients.splice(0)) client.close(); }
test.after(closeAll);
{
  const first = connect();
  await first.exec(schema);
  await first.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").bind(OWNER, Date.now()).run();
  closeAll();
}

let serial = 0;
/** One host instance: its own connection, its own copy of every module, the fence on. */
async function instance(open?: (load: <T>(path: string) => Promise<T>) => Promise<D1Database>) {
  const name = `host-${++serial}`;
  const raw = open ? await open(path => import(`${path}?ih=${name}`)) : connect();
  const slot: Slot = slots[name] = { env: { DB: raw, ORON_CUTOVER_FENCE: 'synthetic', STUDENT_JOURNAL_PARTICIPANTS: JSON.stringify([STUDENT]) }, headers: new Headers() };
  const load = <T>(path: string) => import(`${path}?ih=${name}`) as Promise<T>;
  const cutover = await load<typeof import('../lib/host/cutover/runtime')>('../lib/host/cutover/runtime.ts');
  const route = await load<typeof import('../app/host-auth/[action]/route')>('../app/host-auth/[action]/route.ts');
  const directory = (await load<typeof import('../lib/host/identity-link/sites')>('../lib/host/identity-link/sites.ts')).storeAccountDirectory;
  const workspace = await load<typeof import('../lib/oron/student-workspace')>('../lib/oron/student-workspace.ts');
  const state = { now: null as number | null };
  const store = () => cutover.hostDatabase(raw);
  slot.hostAuth = () => ({ settings, store: store(), deps: { fetch: (input: string, init: RequestInit) => fetch(input, init), keys: keySetCache() }, now: () => state.now ?? Date.now() });
  const call = (method: string, action: string, query = '', headers: Record<string, string> = {}, body?: string) => (method === 'GET' ? route.GET : route.POST)(new Request(`${NEW}/host-auth/${action}${query}`, { method, headers, body }), { params: Promise.resolve({ action }) });
  return { name, raw, store, call, directory, workspace, state };
}
type Host = Awaited<ReturnType<typeof instance>>;
const cookiesOf = (response: Response) => response.headers.getSetCookie().map(line => line.split(';')[0]).filter(item => !item.endsWith('='));
/** Starts a sign-in on `host` and has the synthetic issuer approve it: the callback address and the browser's cookie. */
async function started(host: Host, subject: string) {
  const response = await host.call('GET', 'signin', '?return_to=%2Fstudy');
  assert.equal(response.status, 303);
  const address = new URL(issuer.authorize(response.headers.get('location')!, subject).location);
  return { query: address.search, cookie: cookiesOf(response).join('; ') };
}
const finish = (host: Host, attempt: { query: string; cookie: string }) => host.call('GET', 'callback', attempt.query, { cookie: attempt.cookie });
const sessionOf = (response: Response) => cookiesOf(response).find(item => item.startsWith(`${SESSION_COOKIE}=`)) ?? null;
const count = async (db: D1Database, prefix: string) => Number((await db.prepare('SELECT COUNT(*) AS total FROM keys WHERE key>=? AND key<?').bind(prefix, `${prefix}\uffff`).first<{ total: number }>())!.total);
const identityOf = (host: Host, cookie: string | null) => verifySession(host.store(), settings.config, cookie, host.state.now ?? Date.now());
const tokenCalls = () => outbound.filter(call => call === 'POST /token').length;

// The Sites side of the link: the real legacy modules on an in-memory fixture store with a synthetic platform session.
const sitesDb = createFixtureD1(FIXTURE_SCHEMA, db => { db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").run(OWNER, Date.now()); });
slots.sites = { env: { DB: sitesDb, STUDENT_JOURNAL_PARTICIPANTS: JSON.stringify([STUDENT]) }, headers: new Headers() };
const sitesPorts = (await import(`../lib/host/identity-link/sites.ts?ih=${'sites'}`) as typeof import('../lib/host/identity-link/sites')).sitesLegacyPorts;
const post = (origin: string) => requestFacts(new Request(`${origin}/account-link`, { method: 'POST', headers: { origin, 'sec-fetch-site': 'same-origin' } }));
/** The whole link for one provider account and one Sites account, the new-host half on `host`'s durable store. */
async function linkAccount(begun: Host, redeemed: Host, identity: VerifiedIdentity, sitesUser: string) {
  const now = Date.now();
  const start = await beginLink(begun.store(), link, { identity, targetId: 'new-host', request: post(NEW) }, now);
  if (!start.ok) return start;
  const params = new URLSearchParams(new URL((start as LinkStart).approveUrl).hash.slice(1));
  slots.sites.headers = new Headers({ 'oai-authenticated-user-id': sitesUser, 'oai-authenticated-user-email': `${sitesUser}@sites.invalid` });
  const prepared = await prepareApproval(sitesDb, link, sitesPorts, { challengeId: params.get('challenge'), targetId: params.get('target'), binding: params.get('binding') }, now);
  assert.equal(prepared.ok, true);
  const approved = await approveLink(sitesDb, link, signer, sitesPorts, { csrfToken: (prepared as { csrfToken: string }).csrfToken, code: start.code, request: post(SITES) }, now);
  assert.equal(approved.ok, true);
  const input = { identity, targetId: 'new-host', verifier: start.verifier, csrfToken: start.csrfToken, proof: (approved as { proof: string }).proof, request: post(NEW) };
  const result = await redeemLink(redeemed.store(), link, verification, redeemed.directory, input, now + 1000);
  return { ...result, replay: () => redeemLink(redeemed.store(), link, verification, redeemed.directory, input, now + 2000) };
}

test('durable store: sign-in, session, link, revocation, expiry and replay hold across two host instances and a restart; a freeze refuses every sign-in and link write', async () => {
  let a = await instance(), b = await instance();

  // Sign-in begun on one instance finishes on the other: the attempt is a row in the file, not memory.
  const owner = await started(a, 'synthetic-subject-owner');
  assert.equal(await count(b.raw, 'host-oidc:attempt:'), 1);
  const done = await finish(b, owner);
  assert.equal(done.status, 303);
  assert.equal(done.headers.get('location'), '/study');
  const ownerCookie = sessionOf(done);
  assert.ok(ownerCookie);
  assert.equal(tokenCalls(), 1);
  // The session made on b is accepted on a. Replays on either instance are refused with no second exchange.
  assert.equal((await identityOf(a, ownerCookie))?.subject, 'synthetic-subject-owner');
  for (const host of [a, b]) assert.equal((await finish(host, owner)).status, 403);
  assert.equal(tokenCalls(), 1);
  // The same callback delivered to both instances at once: one exchange, one session.
  const raced = await started(a, 'synthetic-subject-student');
  const both = await Promise.all([finish(a, raced), finish(b, raced)]);
  assert.deepEqual(both.map(response => response.status).sort(), [303, 403]);
  assert.equal(tokenCalls(), 2);
  const studentCookie = sessionOf(both.find(response => response.status === 303)!);
  assert.equal(await count(a.raw, 'host-session:id:'), 2);

  // A wrong browser does not spend the attempt; an attempt left open before the restart is finished after it.
  const carried = await started(a, 'synthetic-subject-owner');
  assert.equal((await finish(b, { query: carried.query, cookie: '' })).status, 403);
  const stale = await started(b, 'synthetic-subject-owner');

  // Restart: every connection closed, new module copies, new connections to the same file.
  closeAll();
  a = await instance(); b = await instance();
  assert.equal((await identityOf(a, ownerCookie))?.subject, 'synthetic-subject-owner');
  assert.equal((await identityOf(b, studentCookie))?.subject, 'synthetic-subject-student');
  assert.equal((await finish(a, carried)).status, 303);
  assert.equal(tokenCalls(), 3);
  // An attempt past its life is refused although its row is still stored, and nothing is exchanged for it.
  b.state.now = Date.now() + 11 * 60_000;
  assert.equal(await count(b.raw, 'host-oidc:attempt:'), 1);
  assert.equal((await finish(b, stale)).status, 403);
  assert.equal(tokenCalls(), 3);
  b.state.now = null;

  // The link on the durable store: begun on one instance, redeemed on the other, replay refused.
  const ownerIdentity = (await identityOf(a, ownerCookie))!, studentIdentity = (await identityOf(a, studentCookie))!;
  const ownerLink = await linkAccount(a, b, ownerIdentity, OWNER);
  assert.equal(ownerLink.ok, true);
  assert.equal(((await ownerLink.replay!()) as { reason: string }).reason, 'replayed');
  const studentLink = await linkAccount(b, a, studentIdentity, STUDENT);
  assert.equal(studentLink.ok, true);
  // A provider account cannot take a second Oron account, and the owner's Oron account cannot be given to another sign-in.
  assert.equal(((await linkAccount(a, a, ownerIdentity, OWNER)) as { reason: string }).reason, 'already_linked');
  assert.equal((await linkAccount(a, b, { ...ownerIdentity, subject: 'synthetic-subject-stranger', sessionId: 'synthetic-other-session' }, OWNER)).ok, false);

  // Restart again: both mappings resolve to the canonical IDs.
  closeAll();
  a = await instance(); b = await instance();
  assert.deepEqual([(await resolveLinkedAccount(a.store(), link, ownerIdentity, Date.now()))?.userId, (await resolveLinkedAccount(b.store(), link, studentIdentity, Date.now()))?.userId], [OWNER, STUDENT]);
  assert.equal((await resolveLinkedAccount(a.store(), link, studentIdentity, Date.now()))?.role, 'student');
  // The student's grant is the existing check on this store. Revoked on one instance, gone on the other; the mapping stays.
  assert.equal((await a.workspace.studentWorkspace(STUDENT)).mode, 'student');
  assert.equal(await a.workspace.updateStudentAccess(OWNER, STUDENT, false, null), true);
  assert.notEqual((await b.workspace.studentWorkspace(STUDENT)).mode, 'student');
  assert.equal((await resolveLinkedAccount(b.store(), link, studentIdentity, Date.now()))?.userId, STUDENT);

  // Freeze. An attempt is open and approved by the issuer before it starts.
  const frozen = await started(a, 'synthetic-subject-owner');
  const before = { attempts: await count(a.raw, 'host-oidc:'), sessions: await count(a.raw, 'host-session:'), links: await count(a.raw, 'identity-link:'), calls: outbound.length };
  const freeze = await beginFreeze(a.raw, { now: Date.now(), drainMs: 60_000 });
  for (const host of [a, b]) {
    // The provider's redirect is refused before it runs: no token request, the attempt and its code unspent.
    const callback = await finish(host, frozen);
    assert.equal(callback.status, 503);
    assert.equal(callback.headers.get('set-cookie'), null);
    assert.equal(callback.headers.get('retry-after'), null);
    // A new sign-in and a sign-out are refused and change nothing; the signed-in session still reads.
    const signin = await host.call('GET', 'signin');
    assert.equal(signin.status, 503);
    assert.equal(signin.headers.get('retry-after'), '30');
    assert.equal(signin.headers.get('location'), null);
    assert.equal(signin.headers.get('set-cookie'), null);
    const signout = await host.call('POST', 'signout', '', { cookie: ownerCookie!, origin: NEW, 'content-type': 'application/json' }, '{}');
    assert.equal(signout.status, 503);
    assert.equal((await identityOf(host, ownerCookie))?.subject, 'synthetic-subject-owner');
    assert.equal((await resolveLinkedAccount(host.store(), link, ownerIdentity, Date.now()))?.userId, OWNER);
    // The link's writes go through the same fence.
    await assert.rejects(linkAccount(host, host, { ...ownerIdentity, subject: 'synthetic-subject-late', sessionId: 'synthetic-late-session' }, OWNER));
    await assert.rejects(host.workspace.updateStudentAccess(OWNER, STUDENT, true, null));
  }
  assert.deepEqual({ attempts: await count(a.raw, 'host-oidc:'), sessions: await count(a.raw, 'host-session:'), links: await count(a.raw, 'identity-link:'), calls: outbound.length }, before);
  assert.equal(await count(a.raw, 'migration:admission:'), 0);
  // Thaw: the same redirect, with the same code, now completes once.
  await thaw(a.raw, { token: freeze.token });
  assert.equal((await finish(b, frozen)).status, 303);
  assert.equal((await finish(a, frozen)).status, 403);
  assert.equal(outbound.length, before.calls + 1 + (outbound.at(-1) === 'GET /keys' ? 1 : 0));

  // The cap on open attempts is one count in the store, whichever instance asks.
  const statuses: number[] = [];
  for (let index = 0; index < 8; index += 1) statuses.push((await (index % 2 ? a : b).call('GET', 'signin')).status);
  assert.equal(statuses.filter(status => status === 303).length <= 6 && statuses.includes(429), true, statuses.join());
  assert.equal(await count(a.raw, 'host-oidc:attempt:') <= 6, true);
  // Once they have expired, a sign-in on the other instance removes them and gets a slot.
  a.state.now = Date.now() + 11 * 60_000;
  assert.equal((await a.call('GET', 'signin')).status, 303);
  assert.equal(await count(a.raw, 'host-oidc:attempt:'), 1);
  a.state.now = null;

  // Host-local rows are in the store and outside the export: only application rows travel.
  const all = (await a.raw.prepare('SELECT key FROM keys ORDER BY key').all<{ key: string }>()).results.map(row => row.key);
  for (const prefix of ['host-oidc:', 'host-session:', 'identity-link:']) assert.equal(all.some(key => key.startsWith(prefix)), true, prefix);
  const carriedKeys = (await a.raw.prepare(`SELECT key FROM keys WHERE 1=1${HOST_LOCAL_KEY_FILTER} ORDER BY key`).all<{ key: string }>()).results.map(row => row.key);
  assert.deepEqual(carriedKeys, all.filter(key => !isHostLocalKey(key)));
  assert.equal(carriedKeys.includes('owner'), true);
  const archive = createMemoryArchive();
  const manifest = await exportSnapshot({ db: a.raw, bucket: createFixtureR2(), archive, now: () => Date.now() });
  assert.equal(manifest.tables.find(table => table.name === 'keys')!.rows, carriedKeys.length);
});

test('store reached over fetch: during a freeze storage reads still travel as POST on the host-private transport, while the provider token POST and every sign-in write are refused', async () => {
  closeAll();
  // The store is a database server reached by POST for every statement, as the libSQL web client reaches a hosted
  // one. The host gives it the host-private transport from this instance's own copy of lib/host/cutover/transport.ts.
  const host = await instance(async load => createLibsqlD1(sqlServer.port((await load<typeof import('../lib/host/cutover/transport')>('../lib/host/cutover/transport.ts')).hostPrivateTransport())));
  await host.raw.exec(schema);
  await host.raw.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").bind(OWNER, Date.now()).run();

  const first = await started(host, 'synthetic-subject-owner');
  const signedIn = await finish(host, first);
  assert.equal(signedIn.status, 303);
  const cookie = sessionOf(signedIn);
  const open = await started(host, 'synthetic-subject-owner');
  const before = { rows: await count(host.raw, 'host-'), calls: outbound.length, sql: sqlServer.requests };

  const freeze = await beginFreeze(host.raw, { now: Date.now(), drainMs: 60_000 });
  // Reads: the session is still verified and a mapping lookup still answers, each over POST to the database.
  assert.equal((await identityOf(host, cookie))?.subject, 'synthetic-subject-owner');
  assert.equal(await resolveLinkedAccount(host.store(), link, (await identityOf(host, cookie))!, Date.now()), null);
  assert.equal(sqlServer.requests > before.sql, true);
  // Provider and writes: the redirect is refused before the token POST; a new sign-in and a sign-out are refused.
  assert.equal((await finish(host, open)).status, 503);
  assert.equal((await host.call('GET', 'signin')).status, 503);
  assert.equal((await host.call('POST', 'signout', '', { cookie: cookie!, origin: NEW, 'content-type': 'application/json' }, '{}')).status, 503);
  assert.equal(outbound.length, before.calls);
  assert.equal(await count(host.raw, 'host-'), before.rows);
  // The contrast the transport exists for: the same store on the global `fetch` cannot even be read while frozen.
  const viaGlobal = createLibsqlD1(sqlServer.port(((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init)) as typeof fetch));
  await assert.rejects(viaGlobal.prepare("SELECT value FROM keys WHERE key='owner'").first());
  assert.equal((await host.raw.prepare("SELECT value FROM keys WHERE key='owner'").first<{ value: string }>())?.value, OWNER);

  await thaw(host.raw, { token: freeze.token });
  assert.equal((await finish(host, open)).status, 303);
  assert.equal(outbound.filter(call => call === 'POST /token').length, tokenCalls());
  assert.equal(outbound.length > before.calls, true);
});
