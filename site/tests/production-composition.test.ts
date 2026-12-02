/**
 * The production host composition, offline. Run it by name or with the backend suite:
 *
 *   node --experimental-loader ./tests/node-loader.mjs --test tests/production-composition.test.ts
 *
 * What is real: `lib/host/production` (settings, activation control, host factory), the restore-pair gate and
 * restore rehearsal in `lib/host/persistence`, `lib/host/cutover` (fence, freeze, drain, thaw), the OIDC and
 * account-link modules, `lib/host/service-owner.ts`, `lib/oron/store.ts`, and the application's API route module
 * `app/api/[...path]/route.ts`, loaded against the production host as its `cloudflare:workers` module.
 * What is a fixture: the stores (libSQL in memory behind the persistence adapter, and the fake Blob port), handed
 * to the host through its `connect` port in place of `connectHostedStores`; the thin binding file
 * `lib/host/vercel/production-composition.ts` (replaced here by an equivalent data module, so `next/server` is
 * not needed); the issuer; the Sites side of the link; every account, key and setting value.
 * No hosted store, provider, credential, real data or network is involved.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createClient } from '@libsql/client';
import { createLibsqlD1, type SqlPort } from '../lib/host/persistence/libsql-d1';
import { createBlobR2 } from '../lib/host/persistence/blob-r2';
import { MigrationError, createMemoryArchive, exportSnapshot, manifestDigest } from '../lib/host/persistence/rehearsal';
import { SYNTHETIC_OWNER, SYNTHETIC_STUDENT, seedSyntheticDataset } from '../lib/host/persistence/synthetic-dataset';
import { restoreHostedSynthetic } from '../lib/host/persistence/workflow';
import type { HostedConfig } from '../lib/host/persistence/hosted';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';
import { awaitDrain, beginFreeze, thaw } from '../lib/host/cutover/admission';
import { requestFacts, type IdentityLinkConfig } from '../lib/host/identity-link/contract';
import { approveLink, prepareApproval } from '../lib/host/identity-link/legacy-host';
import { beginLink, redeemLink, type LinkStart } from '../lib/host/identity-link/new-host';
import { hostAuthRoute } from '../lib/host/oidc/http';
import { SESSION_COOKIE } from '../lib/host/oidc/session';
import { PRODUCTION, PRODUCTION_ENV_CONTRACTS, readProductionConfig } from '../lib/host/production/config';
import { ACTIVATION_KEY, ActivationError, StagedError, activate, deactivate, readActivation, stage } from '../lib/host/production/control';
import { createProductionHost } from '../lib/host/production/host';
import { createSyntheticIssuer } from './oidc-synthetic-issuer';
import { createFakeBlobPort } from './vercel-blob-port-fake';

type ProductionHost = ReturnType<typeof createProductionHost>;
type Globals = { __oronProduction: ProductionHost | null; __oronProductionHeaders: Headers; __oronSites: { env: Record<string, unknown>; headers: Headers } };
const globals = globalThis as unknown as Globals;
globals.__oronProduction = null; globals.__oronProductionHeaders = new Headers(); globals.__oronSites = { env: {}, headers: new Headers() };
const PRODUCTION_ROOT = `const h=()=>globalThis.__oronProduction;export const HOST_KIND='vercel';export const PRODUCTION_HOST=true;export const env=new Proxy({},{get:(_,k)=>h().env[k],has:(_,k)=>k in h().env,set:()=>false});export const waitUntil=p=>{void p};${['hostAuth', 'identityLink', 'trustedIdentityHeaders', 'accessRoute', 'signedLaneOwner', 'applicationDatabase', 'outboundCondition', 'prepareRequest'].map(name => `export const ${name}=(...a)=>h().${name}(...a);`).join('')}`;
registerHooks({ resolve(specifier, context, nextResolve) {
  const production = (context.parentURL ?? '').endsWith('?ph=production');
  // Modules loaded with ?ph=production see the production host as the platform module. Everything else is Sites-shaped.
  if (specifier === 'cloudflare:workers') return production
    ? { url: `data:text/javascript,${encodeURIComponent(PRODUCTION_ROOT)}`, shortCircuit: true }
    : { url: 'data:text/javascript,export const env=new Proxy({},{get:(_,k)=>globalThis.__oronSites.env[k]});export const waitUntil=()=>{};', shortCircuit: true };
  if (specifier === 'next/headers') return { url: `data:text/javascript,export const headers=async()=>globalThis.${production ? '__oronProductionHeaders' : '__oronSites.headers'};`, shortCircuit: true };
  const resolved = nextResolve(specifier, context);
  return production && resolved.url.startsWith('file:') && !resolved.url.includes('/node_modules/') && !resolved.url.includes('?') ? { ...resolved, url: `${resolved.url}?ph=production` } : resolved;
} });
const production = <T>(path: string) => import(`${path}?ph=production`) as Promise<T>;

const HOST = 'oron.production.test', NEW = `https://${HOST}`, SITES = 'https://oron-sites.test', IDP = 'https://idp.synthetic.invalid', CLIENT = 'synthetic-oron-client';
const PROVIDER = 'https://provider.synthetic.invalid';
const RECEIVER_KEY = 'synthetic-vercel-receiver-key-0123456789abcdef', SITES_KEY = 'synthetic-sites-scheduler-key-0123456789abcdef';
const SCHEMA = FIXTURE_SCHEMA.replaceAll('--> statement-breakpoint', '');
const oidc = { issuer: IDP, authorizationEndpoint: `${IDP}/authorize`, tokenEndpoint: `${IDP}/token`, jwksUri: `${IDP}/keys`, clientId: CLIENT, algorithms: ['ES256'], origin: NEW, sessionTtlMs: 3600_000, maxOutstandingAttempts: 6 };
const linkConfig = { proofIssuer: `${SITES}/identity-link`, legacyOrigin: SITES, legacyApprovePath: '/account-link/approve', providers: [{ issuer: IDP, audience: CLIENT }], targets: [{ id: 'new-host', audience: `${NEW}/identity-link`, origin: NEW, returnPath: '/account-link/return' }], challengeTtlMs: 600_000, proofTtlMs: 120_000, clockSkewMs: 5_000 };
const pair = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair;
const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
const signer = { keyId: 'synthetic-production-1', key: pair.privateKey };
const issuer = await createSyntheticIssuer({ issuer: IDP, clientId: CLIENT, redirectUri: `${NEW}/host-auth/callback` });
const realFetch = globalThis.fetch, outbound: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(String(input));
  outbound.push(`${init.method ?? 'GET'} ${url.origin}${url.pathname}`);
  // A stand-in provider: a request that reaches it is a provider effect, and it is counted above.
  if (url.origin === PROVIDER) return Response.json({ ok: true, result: true });
  if (url.origin !== IDP) throw new Error(`unexpected outbound request to ${url.origin}`);
  return url.pathname === '/token' ? issuer.token(new URLSearchParams(String(init.body))) : issuer.jwks();
}) as typeof fetch;
test.after(() => { globalThis.fetch = realFetch; });

/** A synthetic export, and a store pair restored from it and verified by the real restore workflow. */
async function exported() {
  const source = { db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() }, archive = createMemoryArchive();
  await seedSyntheticDataset(source);
  const manifest = await exportSnapshot({ ...source, archive, now: () => 1 });
  return { archive, manifest, expectedDigest: await manifestDigest(manifest) };
}
type Export = Awaited<ReturnType<typeof exported>>;
async function restoredPair(from: Export) {
  const db = createLibsqlD1(createClient({ url: ':memory:' }) as unknown as SqlPort);
  await db.exec(SCHEMA);
  const fake = createFakeBlobPort(), bucket = createBlobR2(fake.port);
  assert.equal((await restoreHostedSynthetic({ db, bucket, ...from, now: () => 1 })).report.ok, true);
  return { db, bucket, fake };
}
const first = await exported();

function settings(digest: string, change: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: HOST, ORON_HOST_MODE: 'production', ORON_PRODUCTION_STAGE: 'staged', ORON_PRODUCTION_HOST: HOST, ORON_PRODUCTION_OWNER: SYNTHETIC_OWNER,
    ORON_PERSISTENCE_DATABASE_URL: 'libsql://synthetic-production.invalid', ORON_PERSISTENCE_DATABASE_TOKEN: 'synthetic-database-token', ORON_PERSISTENCE_BLOB_TOKEN: 'vercel_blob_rw_synthetic_0123456789', ORON_PERSISTENCE_MANIFEST_DIGEST: digest,
    ORON_OIDC_CONFIG: JSON.stringify(oidc), ORON_IDENTITY_LINK_CONFIG: JSON.stringify(linkConfig), ORON_IDENTITY_LINK_TARGET: 'new-host',
    ORON_IDENTITY_LINK_KEYS: JSON.stringify([{ keyId: signer.keyId, jwk: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x }, notBefore: Date.now() - 3600_000, notAfter: Date.now() + 3600_000 }]),
    STUDENT_JOURNAL_PARTICIPANTS: JSON.stringify([SYNTHETIC_STUDENT]),
    ORON_VERCEL_SCHEDULER_RECEIVER_SECRET: RECEIVER_KEY,
    // Provider credentials an active host passes through, and the Sites-only settings an operator might copy by accident.
    OPENAI_API_KEY: 'synthetic-openai-key', TELEGRAM_BOT_TOKEN: 'synthetic-telegram-token', GOOGLE_CLIENT_SECRET: 'synthetic-google-secret',
    SITE_OWNER_PRIVATE: 'true', SERVICE_TICKS_ENABLED: 'true', AUTOMATION_SECRET: 'synthetic-automation-secret-0123456789', SCHEDULER_SECRET: SITES_KEY, ORON_VERCEL_SCHEDULER_TARGET: SITES,
    ...change,
  };
}
/** A production host over `stores`, wired the way `lib/host/vercel/production-composition.ts` wires it. */
async function hostOver(stores: { db: D1Database; bucket: R2Bucket }, env: Record<string, string | undefined>) {
  const connections: HostedConfig[] = [], request = { headers: new Headers({ host: HOST }) };
  const cutover = await production<typeof import('../lib/host/cutover/runtime')>('../lib/host/cutover/runtime.ts');
  const directory = (await production<typeof import('../lib/host/identity-link/sites')>('../lib/host/identity-link/sites.ts')).storeAccountDirectory;
  const host = createProductionHost({ env, connect: config => { connections.push(config); return stores; }, fenced: db => cutover.hostDatabase(db), requestHeaders: async () => request.headers, directory, after: () => {} });
  /** Makes this host the platform module of everything loaded with ?ph=production. */
  const select = () => { globals.__oronProduction = host; globals.__oronProductionHeaders = request.headers; };
  select();
  return { host, env, connections, request, use: select, read: (name: string) => (host.env as unknown as Record<string, unknown>)[name] };
}
type Wired = Awaited<ReturnType<typeof hostOver>>;
const closed = async (wired: Wired, why: string) => {
  assert.equal(await wired.host.hostAuth(), null, why);
  assert.equal(await wired.host.identityLink(), null, why);
  assert.deepEqual([...(await wired.host.trustedIdentityHeaders())], [], why);
  assert.equal(await wired.host.signedLaneOwner(), null, why);
  assert.equal((await wired.host.accessRoute(new Request(`${NEW}/host-access/signin`), 'signin')).status, 404, why);
};
const gateFails = (error: unknown) => { assert.ok(error instanceof MigrationError, String(error)); return true; };
const activationFails = (code: string) => (error: unknown) => { assert.ok(error instanceof ActivationError, String(error)); assert.equal(error.code, code, error.message); return true; };
const staged = (error: unknown) => { assert.ok(error instanceof StagedError, String(error)); return true; };
const cookiesOf = (response: Response) => response.headers.getSetCookie().map(line => line.split(';')[0]).filter(item => !item.endsWith('='));

test('configuration: anything absent, invalid, for another deployment or another host leaves the host closed and no store connected', async () => {
  const stores = await restoredPair(first), digest = first.expectedDigest;
  await stage(stores.db, { generation: digest, now: 1 });
  assert.equal(readProductionConfig(settings(digest)).ok, true);
  const refusals: Array<[string, Record<string, string | undefined>]> = [
    ['preview deployment', { VERCEL_ENV: 'preview' }], ['development', { VERCEL_ENV: 'development' }], ['no platform environment', { VERCEL_ENV: undefined }],
    ['mode absent', { ORON_HOST_MODE: undefined }], ['a preview mode named', { ORON_HOST_MODE: 'hosted-synthetic' }],
    ['stage absent', { ORON_PRODUCTION_STAGE: undefined }], ['stage unknown', { ORON_PRODUCTION_STAGE: 'open' }],
    ['host absent', { ORON_PRODUCTION_HOST: undefined }], ['another project', { VERCEL_PROJECT_PRODUCTION_URL: 'other.production.test' }], ['host is an address with a path', { ORON_PRODUCTION_HOST: `${HOST}/x`, VERCEL_PROJECT_PRODUCTION_URL: `${HOST}/x` }],
    ['owner absent', { ORON_PRODUCTION_OWNER: undefined }],
    ['database address absent', { ORON_PERSISTENCE_DATABASE_URL: undefined }], ['local database file', { ORON_PERSISTENCE_DATABASE_URL: 'file:local.db' }], ['database token absent', { ORON_PERSISTENCE_DATABASE_TOKEN: undefined }],
    ['Blob token absent', { ORON_PERSISTENCE_BLOB_TOKEN: undefined }], ['digest absent', { ORON_PERSISTENCE_MANIFEST_DIGEST: undefined }], ['digest malformed', { ORON_PERSISTENCE_MANIFEST_DIGEST: 'abc' }],
    ['sign-in settings absent', { ORON_OIDC_CONFIG: undefined }], ['sign-in settings malformed', { ORON_OIDC_CONFIG: '{' }], ['sign-in for another origin', { ORON_OIDC_CONFIG: JSON.stringify({ ...oidc, origin: 'https://other.production.test' }) }],
    ['receiver key too short', { ORON_VERCEL_SCHEDULER_RECEIVER_SECRET: 'short' }], ['receiver key is the key used to sign for the Sites host', { ORON_VERCEL_SCHEDULER_RECEIVER_SECRET: SITES_KEY }],
  ];
  for (const [why, change] of refusals) {
    const env = settings(digest, change), parsed = readProductionConfig(env);
    assert.equal(parsed.ok, false, why);
    // A problem names settings. It never repeats a value.
    const text = JSON.stringify(parsed);
    for (const value of Object.values(env)) if (value && value.length > 12) assert.equal(text.includes(value), false, `${why}: a setting value is repeated`);
    const wired = await hostOver(stores, env);
    assert.equal(wired.read('DB'), undefined, why);
    assert.equal(wired.read('BUCKET'), undefined, why);
    for (const name of ['SITE_ORIGIN', 'OPENAI_API_KEY', 'SCHEDULER_SECRET', 'SITE_OWNER_PRIVATE', 'SERVICE_TICKS_ENABLED', 'AUTOMATION_SECRET', 'ORON_CUTOVER_FENCE']) assert.equal(wired.read(name), undefined, `${why}: ${name}`);
    await closed(wired, why);
    assert.equal(wired.connections.length, 0, `${why}: no store was connected`);
  }
  // Account-link settings are checked after the stores are named but before any statement runs: identity stays closed and storage refuses.
  for (const [why, change] of [['link settings absent', { ORON_IDENTITY_LINK_CONFIG: undefined }], ['link keys malformed', { ORON_IDENTITY_LINK_KEYS: '[' }], ['link names another provider', { ORON_IDENTITY_LINK_CONFIG: JSON.stringify({ ...linkConfig, providers: [{ issuer: 'https://other.invalid', audience: CLIENT }] }) }], ['link targets another origin', { ORON_IDENTITY_LINK_CONFIG: JSON.stringify({ ...linkConfig, targets: [{ ...linkConfig.targets[0], origin: 'https://other.production.test' }] }) }]] as Array<[string, Record<string, string | undefined>]>) {
    const wired = await hostOver(stores, settings(digest, change));
    await closed(wired, why);
    await assert.rejects((wired.read('DB') as D1Database).prepare('SELECT 1').first(), gateFails, why);
  }
  // The same valid settings on a request addressed to another name: no identity, no sign-in.
  const wired = await hostOver(stores, settings(digest));
  assert.ok(await wired.host.hostAuth());
  wired.request.headers.set('host', 'oron-git-branch.vercel.test');
  assert.equal(await wired.host.hostAuth(), null);
  assert.equal(await wired.host.identityLink(), null);
  assert.deepEqual([...(await wired.host.trustedIdentityHeaders())], []);
  assert.equal((await wired.host.accessRoute(new Request(`${NEW}/host-access/signin`), 'signin')).status, 404);
  assert.deepEqual(outbound, [], 'nothing left the process');
});

test('stores: a split pair, another export, another owner, an unverified restore or a store that was never staged is refused before any statement', async () => {
  const digest = first.expectedDigest, a = await restoredPair(first), b = await restoredPair(first);
  for (const stores of [a, b]) await stage(stores.db, { generation: digest, now: 1 });
  const refused = async (stores: { db: D1Database; bucket: R2Bucket }, env: Record<string, string | undefined>, why: string) => {
    const wired = await hostOver(stores, env), db = wired.read('DB') as D1Database, bucket = wired.read('BUCKET') as R2Bucket;
    await assert.rejects(db.prepare("SELECT value FROM keys WHERE key='owner'").first(), gateFails, why);
    await assert.rejects(wired.host.applicationDatabase(db).prepare('SELECT 1').first(), gateFails, why);
    await assert.rejects(bucket.list(), gateFails, why);
    // A staged deployment refuses the object write before the gate is even asked; either way nothing is written.
    await assert.rejects(bucket.put('captures/x', 'x'), why);
    assert.deepEqual([...(await wired.host.trustedIdentityHeaders())], [], why);
    assert.equal(await wired.host.signedLaneOwner(), null, why);
  };
  const blobsBefore = [a.fake.blobs.size, b.fake.blobs.size];
  await refused({ db: a.db, bucket: b.bucket }, settings(digest), 'database of one pair with the object store of another');
  await refused({ db: b.db, bucket: a.bucket }, settings(digest), 'the reverse split');
  await refused({ db: a.db, bucket: createBlobR2(createFakeBlobPort().port) }, settings(digest), 'an empty object store');
  await refused(a, settings('f'.repeat(64)), 'a digest that is not the restored export');
  await refused(a, settings(digest, { ORON_PRODUCTION_OWNER: `${SYNTHETIC_OWNER}-other` }), 'a store that belongs to another owner');
  // A verified restore that no operator staged.
  const unstaged = await restoredPair(first);
  await refused(unstaged, settings(digest), 'never staged');
  // A restore that is not verified cannot be staged at all, and a second stage does not replace the record.
  const empty = createLibsqlD1(createClient({ url: ':memory:' }) as unknown as SqlPort);
  await empty.exec(SCHEMA);
  await assert.rejects(stage(empty, { generation: digest, now: 1 }), activationFails('not_verified'));
  await assert.rejects(stage(a.db, { generation: 'f'.repeat(64), now: 1 }), activationFails('not_verified'));
  await assert.rejects(stage(a.db, { generation: digest, now: 2 }), activationFails('already_staged'));
  assert.deepEqual([a.fake.blobs.size, b.fake.blobs.size], blobsBefore, 'nothing was written to any object store');
  // The intact pair opens.
  const wired = await hostOver(a, settings(digest));
  assert.equal(await (wired.read('DB') as D1Database).prepare("SELECT value FROM keys WHERE key='owner'").first('value'), SYNTHETIC_OWNER);
});

test('activation: of concurrent activations one wins; a frozen store, a stale epoch or another generation is refused; deactivation needs a drained freeze', async () => {
  const digest = first.expectedDigest, stores = await restoredPair(first);
  await assert.rejects(activate(stores.db, { generation: digest, epoch: 1, now: 1 }), activationFails('not_staged'));
  const record = await stage(stores.db, { generation: digest, now: 1 });
  assert.deepEqual([record.state, record.epoch], ['staged', 1]);
  await assert.rejects(activate(stores.db, { generation: 'f'.repeat(64), epoch: 1, now: 2 }), activationFails('wrong_generation'));
  await assert.rejects(activate(stores.db, { generation: digest, epoch: 7, now: 2 }), activationFails('moved'));
  // Frozen: nothing is activated, and the record is unchanged.
  const freeze = await beginFreeze(stores.db, { now: Date.now(), drainMs: 60_000 });
  await assert.rejects(activate(stores.db, { generation: digest, epoch: 1, now: 2 }), activationFails('frozen'));
  assert.equal((await readActivation(stores.db))?.state.state, 'staged');
  await awaitDrain(stores, { token: freeze.token, now: () => Date.now(), sleep: async () => {} });
  await thaw(stores.db, { token: freeze.token });
  // Eight activations decided from the same record: exactly one lands.
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_unused, index) => activate(stores.db, { generation: digest, epoch: 1, now: 10 + index })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  for (const result of results) if (result.status === 'rejected') assert.ok(result.reason instanceof ActivationError && ['moved', 'not_staged'].includes(result.reason.code), String(result.reason));
  const active = (await readActivation(stores.db))!.state;
  assert.deepEqual([active.state, active.epoch, active.generation], ['active', 2, digest]);
  // Deactivation: not without a freeze, not while it is still draining, and only from the record as read.
  await assert.rejects(deactivate(stores.db, { generation: digest, epoch: 2, now: 30 }), activationFails('not_drained'));
  const second = await beginFreeze(stores.db, { now: Date.now(), drainMs: 60_000 });
  await assert.rejects(deactivate(stores.db, { generation: digest, epoch: 2, now: 31 }), activationFails('not_drained'));
  await awaitDrain(stores, { token: second.token, now: () => Date.now(), sleep: async () => {} });
  await assert.rejects(deactivate(stores.db, { generation: digest, epoch: 1, now: 32 }), activationFails('moved'));
  assert.equal((await deactivate(stores.db, { generation: digest, epoch: 2, now: 33 })).state, 'staged');
  await thaw(stores.db, { token: second.token });
  // A restore row that stops being verified makes the store unactivatable.
  await stores.db.prepare("UPDATE keys SET value=json_set(value,'$.status','restoring') WHERE key='migration:restore'").run();
  await assert.rejects(activate(stores.db, { generation: digest, epoch: 3, now: 40 }), activationFails('frozen'));
  assert.equal((await readActivation(stores.db))?.state.state, 'staged');
});

// The Sites side of the link: the real legacy modules on an in-memory store with a synthetic platform session.
const sitesDb = createFixtureD1(FIXTURE_SCHEMA, db => { db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").run(SYNTHETIC_OWNER, Date.now()); });
globals.__oronSites.env = { DB: sitesDb, STUDENT_JOURNAL_PARTICIPANTS: JSON.stringify([SYNTHETIC_STUDENT]) };
const { sitesLegacyPorts } = await import('../lib/host/identity-link/sites');
const post = (origin: string) => requestFacts(new Request(`${origin}/account-link`, { method: 'POST', headers: { origin, 'sec-fetch-site': 'same-origin' } }));

/** Provider sign-in through the real sign-in handlers on this host. Returns the session cookie, or the refusing status. */
async function signIn(wired: Wired, subject: string) {
  const begun = await hostAuthRoute(new Request(`${NEW}/host-auth/signin?return_to=%2Fstudy`), 'signin', () => wired.host.hostAuth());
  if (begun.status !== 303) return { status: begun.status, cookie: null };
  const back = new URL(issuer.authorize(begun.headers.get('location')!, subject).location);
  const done = await hostAuthRoute(new Request(`${NEW}/host-auth/callback${back.search}`, { headers: { cookie: cookiesOf(begun).join('; ') } }), 'callback', () => wired.host.hostAuth());
  return { status: done.status, cookie: cookiesOf(done).find(item => item.startsWith(`${SESSION_COOKIE}=`)) ?? null };
}
/** The whole account link for the signed-in browser `cookie` and the Sites account `sitesUser`. */
async function linkAccount(wired: Wired, cookie: string, sitesUser: string) {
  const rt = await wired.host.identityLink();
  assert.ok(rt);
  const session = await rt.session(new Request(`${NEW}/account-link/begin`, { headers: { cookie } }));
  assert.ok(session);
  const now = Date.now(), config = rt.config as IdentityLinkConfig;
  const start = await beginLink(rt.store, config, { identity: session.identity, targetId: rt.targetId, request: post(NEW) }, now);
  if (!start.ok) return start;
  const params = new URLSearchParams(new URL((start as LinkStart).approveUrl).hash.slice(1));
  globals.__oronSites.headers = new Headers({ 'oai-authenticated-user-id': sitesUser, 'oai-authenticated-user-email': `${sitesUser}@sites.invalid` });
  const prepared = await prepareApproval(sitesDb, config, sitesLegacyPorts, { challengeId: params.get('challenge'), targetId: params.get('target'), binding: params.get('binding') }, now);
  assert.equal(prepared.ok, true);
  const approved = await approveLink(sitesDb, config, signer, sitesLegacyPorts, { csrfToken: (prepared as { csrfToken: string }).csrfToken, code: start.code, request: post(SITES) }, now);
  assert.equal(approved.ok, true);
  return redeemLink(rt.store, config, rt.keys, rt.directory, { identity: session.identity, targetId: rt.targetId, verifier: start.verifier, csrfToken: start.csrfToken, proof: (approved as { proof: string }).proof, request: post(NEW) }, now + 1000);
}
async function identityOf(wired: Wired, cookie: string | null) {
  wired.request.headers = new Headers({ host: HOST, ...(cookie ? { cookie } : {}) });
  wired.use();
  return (await wired.host.trustedIdentityHeaders()).get('oai-authenticated-user-id');
}
const keyCount = async (db: D1Database, prefix: string) => Number((await db.prepare('SELECT COUNT(*) AS total FROM keys WHERE key>=? AND key<?').bind(prefix, `${prefix}\uffff`).first<{ total: number }>())!.total);

test('staged then active: owner and student link to their existing IDs while staged with application writes and provider settings closed; activation opens writes; freeze, deactivate and thaw close them again in that order', async () => {
  const digest = first.expectedDigest, stores = await restoredPair(first);
  await stage(stores.db, { generation: digest, now: 1 });
  let wired = await hostOver(stores, settings(digest));
  const application = () => wired.host.applicationDatabase(wired.read('DB') as D1Database);
  const write = (id: string) => application().prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,'1',1)").bind(`synthetic-application:${id}`).run();
  const applicationRows = () => keyCount(stores.db, 'synthetic-application:');

  // Staged: the application reads its restored data; nothing of its own is written; no credential is exposed.
  assert.equal(await application().prepare("SELECT value FROM keys WHERE key='owner'").first('value'), SYNTHETIC_OWNER);
  await assert.rejects(write('staged'), staged);
  await assert.rejects(application().batch([application().prepare("INSERT INTO keys (key,value,updated_at) VALUES ('synthetic-application:batch','1',1)")]), staged);
  await assert.rejects(application().exec("DELETE FROM records"), staged);
  await assert.rejects((wired.read('BUCKET') as R2Bucket).put('captures/staged', 'x'), staged);
  await assert.rejects((wired.read('BUCKET') as R2Bucket).delete('captures/staged'), staged);
  assert.equal(wired.read('SITE_ORIGIN'), NEW);
  assert.equal(wired.read('ORON_CUTOVER_FENCE'), 'synthetic');
  for (const name of [...PRODUCTION_ENV_CONTRACTS, 'SCHEDULER_SECRET', 'SITE_OWNER_PRIVATE', 'SERVICE_TICKS_ENABLED', 'AUTOMATION_SECRET', 'ORON_PERSISTENCE_DATABASE_TOKEN', 'ORON_PERSISTENCE_BLOB_TOKEN', 'ORON_OIDC_CLIENT_SECRET', PRODUCTION.receiverSecret]) assert.equal(wired.read(name), undefined, name);
  assert.equal(await wired.host.signedLaneOwner(), null);

  // Sign-in and the account link work while staged: the owner and the student each resolve to their existing ID.
  const owner = await signIn(wired, 'synthetic-subject-owner'), student = await signIn(wired, 'synthetic-subject-student');
  assert.deepEqual([owner.status, student.status], [303, 303]);
  assert.equal(await identityOf(wired, owner.cookie), null, 'signed in but not linked: no Oron identity');
  assert.equal((await wired.host.accessRoute(new Request(`${NEW}/host-access/signin`, { headers: { cookie: owner.cookie! } }), 'signin')).headers.get('location'), '/account-link/begin');
  assert.equal((await linkAccount(wired, owner.cookie!, SYNTHETIC_OWNER)).ok, true);
  assert.equal((await linkAccount(wired, student.cookie!, SYNTHETIC_STUDENT)).ok, true);
  assert.equal(await identityOf(wired, owner.cookie), SYNTHETIC_OWNER);
  assert.equal(await identityOf(wired, student.cookie), SYNTHETIC_STUDENT);
  assert.equal((await wired.host.accessRoute(new Request(`${NEW}/host-access/signin?return_to=%2Fstudy`, { headers: { cookie: owner.cookie! } }), 'signin')).headers.get('location'), '/study');
  // A provider account cannot take an ID that is already linked, and a stranger gets none.
  const stranger = await signIn(wired, 'synthetic-subject-stranger');
  assert.equal((await linkAccount(wired, stranger.cookie!, SYNTHETIC_OWNER)).ok, false);
  assert.equal(await identityOf(wired, stranger.cookie), null);
  assert.equal(await applicationRows(), 0);
  assert.ok(await keyCount(stores.db, 'identity-link:') > 0 && await keyCount(stores.db, 'host-session:') > 0);

  // A deployment set to `active` over a store that is still staged: still no application write, no lane owner.
  wired = await hostOver(stores, settings(digest, { ORON_PRODUCTION_STAGE: 'active' }));
  await assert.rejects(write('deployment-active-store-staged'), staged);
  await assert.rejects((wired.read('BUCKET') as R2Bucket).put('captures/x', 'x'), staged);
  assert.equal(await wired.host.signedLaneOwner(), null);
  // And the reverse, a staged deployment over an active store, after the operator activates.
  await activate(stores.db, { generation: digest, epoch: 1, now: 2 });
  const lagging = await hostOver(stores, settings(digest));
  await assert.rejects(lagging.host.applicationDatabase(lagging.read('DB') as D1Database).prepare("INSERT INTO keys (key,value,updated_at) VALUES ('synthetic-application:lagging','1',1)").run(), staged);
  assert.equal(await lagging.host.signedLaneOwner(), null);
  assert.equal(lagging.read('OPENAI_API_KEY'), undefined);

  // Active: writes land, the listed settings are exposed, the roles are unchanged, the Sites service settings stay unreadable.
  wired.use();
  await write('active');
  await (wired.read('BUCKET') as R2Bucket).put('captures/active', 'x');
  assert.equal(await applicationRows(), 1);
  assert.equal(wired.read('OPENAI_API_KEY'), 'synthetic-openai-key');
  assert.equal(wired.read('SCHEDULER_SECRET'), RECEIVER_KEY, 'the receiver key is this host\'s own, not the Sites key');
  for (const name of ['SITE_OWNER_PRIVATE', 'SERVICE_TICKS_ENABLED', 'AUTOMATION_SECRET', 'ORON_VERCEL_SCHEDULER_TARGET', 'ORON_PERSISTENCE_DATABASE_TOKEN', PRODUCTION.receiverSecret]) assert.equal(wired.read(name), undefined, name);
  assert.equal(await wired.host.signedLaneOwner(), SYNTHETIC_OWNER);
  assert.equal(await identityOf(wired, owner.cookie), SYNTHETIC_OWNER);
  assert.equal(await identityOf(wired, student.cookie), SYNTHETIC_STUDENT);
  // Without a receiver key the lane has no owner even when active.
  assert.equal(await (await hostOver(stores, settings(digest, { ORON_PRODUCTION_STAGE: 'active', ORON_VERCEL_SCHEDULER_RECEIVER_SECRET: undefined }))).host.signedLaneOwner(), null);
  wired.use();

  // Rollback: freeze, drain, deactivate, thaw. A write is refused by the freeze, and after the thaw by the staged store.
  const cutover = await production<typeof import('../lib/host/cutover/runtime')>('../lib/host/cutover/runtime.ts');
  const fencedWrite = () => cutover.applicationDatabase(wired.read('DB') as D1Database).prepare("INSERT INTO keys (key,value,updated_at) VALUES ('synthetic-application:late','1',1)").run();
  // An application provider mutation, sent the way the application sends them: the global fetch, inside a fenced
  // request, before any storage write (this is what disconnecting Telegram does first).
  const effects = () => outbound.filter(line => line.includes(PROVIDER)).length;
  const mutate = (address = `${PROVIDER}/bot/deleteWebhook`) => cutover.fencedApi(async (request: Request) => { await fetch(address, { method: 'POST', body: request.method }); return Response.json({ ok: true }); })(new Request(`${NEW}/api/integrations/disconnect`, { method: 'POST' }));
  assert.equal((await mutate()).status, 200);
  assert.equal(effects(), 1, 'active: the provider is reached');
  const freeze = await beginFreeze(stores.db, { now: Date.now(), drainMs: 60_000 });
  await assert.rejects(fencedWrite(), /paused|frozen/i);
  assert.equal((await mutate()).status, 503);
  assert.equal((await signIn(wired, 'synthetic-subject-owner')).status >= 400, true, 'no sign-in during the freeze');
  await awaitDrain(stores, { token: freeze.token, now: () => Date.now(), sleep: async () => {} });
  assert.equal((await deactivate(stores.db, { generation: digest, epoch: 2, now: 3 })).state, 'staged');
  await thaw(stores.db, { token: freeze.token });
  await assert.rejects(fencedWrite(), staged);
  await assert.rejects(write('after-rollback'), staged);
  // Deactivated and thawed, on a deployment still configured `active`: no provider mutation leaves, a request
  // that tried one does not report success, and no provider setting is readable.
  assert.equal(wired.env.ORON_PRODUCTION_STAGE, 'active');
  assert.equal((await mutate()).status, 503);
  assert.equal((await mutate(oidc.tokenEndpoint)).status, 503, 'the token endpoint is open to the sign-in flow only, not to application code');
  await assert.rejects(fetch(`${PROVIDER}/bot/setWebhook`, { method: 'POST' }), staged, 'outside any request scope as well');
  assert.equal(effects(), 1, 'no provider effect after deactivate and thaw');
  await wired.host.prepareRequest();
  for (const name of [...PRODUCTION_ENV_CONTRACTS, 'SCHEDULER_SECRET']) assert.equal(wired.read(name), undefined, name);
  // Sign-in still works on the deactivated store: its code exchange is the one admitted provider POST.
  const tokenPosts = outbound.filter(line => line === `POST ${IDP}/token`).length;
  assert.equal((await signIn(wired, 'synthetic-subject-owner')).status < 400, true, 'sign-in after rollback');
  assert.equal(outbound.filter(line => line === `POST ${IDP}/token`).length, tokenPosts + 1);
  assert.equal(await wired.host.signedLaneOwner(), null);
  assert.equal(await applicationRows(), 1);
  // Identity survives the rollback; the activation row is outside the export.
  assert.equal(await identityOf(wired, owner.cookie), SYNTHETIC_OWNER);
  const after = await exportSnapshot({ db: stores.db, bucket: stores.bucket, archive: createMemoryArchive(), now: () => 5, transient: 'exclude' });
  assert.ok(after.tables.find(table => table.name === 'keys'));
  assert.equal(ACTIVATION_KEY.startsWith('migration:'), true);
});

test('service access through the real API route: the signed lane runs for the canonical owner only when active and only with this host\'s key; the Sites flags open nothing', async () => {
  const before = outbound.length;
  const digest = first.expectedDigest, stores = await restoredPair(first);
  await stage(stores.db, { generation: digest, now: 1 });
  const { signSchedulerRequest } = await import('../lib/oron/scheduler-ingress');
  const route = await production<{ POST(request: Request): Promise<Response> }>('../app/api/[...path]/route.ts');
  const lane = '/api/scheduler/student-topic-watches';
  const signed = async (key: string, path = lane) => {
    const timestamp = String(Math.floor(Date.now() / 1000)), nonce = crypto.randomUUID().replaceAll('-', '');
    return new Request(`${NEW}${path}`, { method: 'POST', headers: { 'x-oron-timestamp': timestamp, 'x-oron-nonce': nonce, authorization: `Oron-HMAC ${await signSchedulerRequest(key, timestamp, nonce, path)}` } });
  };
  const service = () => new Request(`${NEW}/api/service/inbox/poll`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic-automation-secret-0123456789' }, body: '{}' });

  // Staged deployment: every lane is closed, with the Sites flags and both keys present in the environment.
  let wired = await hostOver(stores, settings(digest));
  assert.equal((await route.POST(await signed(RECEIVER_KEY))).status, 403);
  assert.equal((await route.POST(await signed(SITES_KEY))).status, 403);
  assert.equal((await route.POST(service())).status, 403);

  // Active deployment over a store that is still staged: a correctly signed request is refused, and its nonce write does not land.
  wired = await hostOver(stores, settings(digest, { ORON_PRODUCTION_STAGE: 'active' }));
  const early = await route.POST(await signed(RECEIVER_KEY));
  assert.ok(early.status >= 400, `status ${early.status}`);
  assert.equal(await keyCount(stores.db, 'scheduler:nonce:'), 0, 'the refused request claimed no nonce');

  // Active: this host's key reaches the lane as the store's owner; the Sites key, another path's signature and the service routes do not.
  await activate(stores.db, { generation: digest, epoch: 1, now: 2 });
  assert.equal(await wired.host.signedLaneOwner(), SYNTHETIC_OWNER);
  // The lane's own feature setting is not part of this fixture, so the lane answers "unavailable": that answer comes
  // from inside the lane, after the signature check, the nonce claim and the owner resolution.
  const reached = await route.POST(await signed(RECEIVER_KEY));
  assert.deepEqual([reached.status, await reached.json()], [503, { error: 'Public topic watches are unavailable.' }]);
  assert.ok(await keyCount(stores.db, 'scheduler:nonce:') >= 1, 'the accepted request claimed its nonce');
  assert.equal((await route.POST(await signed(SITES_KEY))).status, 401);
  const wrongPath = await signed(RECEIVER_KEY, '/api/scheduler/tick');
  assert.equal((await route.POST(new Request(`${NEW}${lane}`, { method: 'POST', headers: wrongPath.headers }))).status, 401);
  assert.equal((await route.POST(service())).status, 403, 'the Sites service boundary stays closed with its flags set');
  assert.equal((await route.POST(new Request(`${NEW}/api/service/codegraph/status`, { method: 'POST' }))).status, 403);
  assert.deepEqual(outbound.slice(before).filter(call => !call.includes(IDP)), [], 'no request left for any provider');
});
