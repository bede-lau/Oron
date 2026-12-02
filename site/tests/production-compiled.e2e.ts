/**
 * Compiled Next.js (`next start`) built with the TEST-ONLY production fixture root: the real production host
 * (lib/host/production/host.ts), the real fence and the real application routes in one compiled process.
 *
 * Build first: `ORON_HOST=vercel ORON_HOST_MODE=production-fixture next build`.
 *
 * What is a fixture: the stores (a libSQL file and a directory, restored and verified by the real restore
 * workflow), substituted for the hosted connector; the owner's session and account-link rows, written directly
 * with the real session module and the link row format (the link flow itself is covered elsewhere); every
 * setting value; and the "provider": a preload in the host process records each non-loopback request and answers
 * it locally. Nothing leaves this machine.
 *
 * What it shows: a signed-in owner disconnecting Telegram reaches the provider while the store is active, and
 * after freeze, drain, deactivate and thaw the same request, on the same running deployment still configured
 * `active`, reaches no provider at all.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { createLibsqlD1, type SqlPort } from '../lib/host/persistence/libsql-d1';
import { createBlobR2 } from '../lib/host/persistence/blob-r2';
import { createMemoryArchive, exportSnapshot, manifestDigest } from '../lib/host/persistence/rehearsal';
import { SYNTHETIC_OWNER, seedSyntheticDataset } from '../lib/host/persistence/synthetic-dataset';
import { restoreHostedSynthetic } from '../lib/host/persistence/workflow';
import { createFixtureD1 } from '../lib/host/vercel/fixture-d1';
import { createFixtureR2 } from '../lib/host/vercel/fixture-r2';
import { FIXTURE_SCHEMA } from '../lib/host/vercel/fixture-schema';
import { awaitDrain, beginFreeze, thaw } from '../lib/host/cutover/admission';
import { digest, identityDigest, storeKey } from '../lib/host/identity-link/contract';
import { oidcConfig } from '../lib/host/oidc/config';
import { SESSION_COOKIE, createSession } from '../lib/host/oidc/session';
import { activate, deactivate, readActivation, stage } from '../lib/host/production/control';
import { createFileBlobPort } from './fixtures/file-blob-port';
import { tickHeaders } from './fixtures/scheduler-service/index.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const HOST = 'oron.production.test', NEW = `https://${HOST}`, SITES = 'https://oron-sites.test', IDP = 'https://idp.synthetic.invalid', CLIENT = 'synthetic-oron-client';
const RECEIVER_KEY = 'synthetic-vercel-receiver-key-0123456789abcdef', SITES_KEY = 'synthetic-sites-scheduler-key-0123456789abcdef';
const freePort = () => new Promise<number>((resolve, reject) => { const server = netServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const { port } = server.address() as { port: number }; server.close(() => resolve(port)); }); });
const built = existsSync(join(root, '.next', 'BUILD_ID'));

test('compiled production fixture: provider effects while active, none after freeze, deactivate and thaw', { skip: built ? false : 'no compiled Next build' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'oron-production-compiled-')), effectsFile = join(dir, 'effects.log');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const client = createClient({ url: `file:${join(dir, 'store.db')}` });
  t.after(() => client.close());
  const db = createLibsqlD1(client as unknown as SqlPort), bucket = createBlobR2(createFileBlobPort(join(dir, 'blob'))), stores = { db, bucket };
  await db.exec(FIXTURE_SCHEMA.replaceAll('--> statement-breakpoint', ''));

  // A synthetic export restored and verified by the real workflow, staged and activated by the operator functions.
  const source = { db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() }, archive = createMemoryArchive();
  await seedSyntheticDataset(source);
  const manifest = await exportSnapshot({ ...source, archive, now: () => 1 }), generation = await manifestDigest(manifest);
  assert.equal((await restoreHostedSynthetic({ db, bucket, archive, manifest, expectedDigest: generation, now: () => 1 })).report.ok, true);
  await stage(db, { generation, now: 1 });
  await activate(db, { generation, epoch: 1, now: 2 });

  // The owner's provider session and link rows.
  const oidc = { issuer: IDP, authorizationEndpoint: `${IDP}/authorize`, tokenEndpoint: `${IDP}/token`, jwksUri: `${IDP}/keys`, clientId: CLIENT, algorithms: ['ES256'], origin: NEW, sessionTtlMs: 3600_000, maxOutstandingAttempts: 6 };
  const linkConfig = { proofIssuer: `${SITES}/identity-link`, legacyOrigin: SITES, legacyApprovePath: '/account-link/approve', providers: [{ issuer: IDP, audience: CLIENT }], targets: [{ id: 'new-host', audience: `${NEW}/identity-link`, origin: NEW, returnPath: '/account-link/return' }], challengeTtlMs: 600_000, proofTtlMs: 120_000, clockSkewMs: 5_000 };
  const identity = { issuer: IDP, audience: CLIENT, subject: 'synthetic-subject-owner' }, now = Date.now();
  const session = await createSession(db, oidcConfig(oidc), identity, now + 3600_000, now);
  assert.ok(session);
  const who = await identityDigest(identity);
  await db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(storeKey('map', who), JSON.stringify({ v: 1, ...identity, userId: SYNTHETIC_OWNER, role: 'owner', owner: SYNTHETIC_OWNER, linkedAt: now, proofId: 'synthetic-fixture-proof', keyId: 'synthetic-fixture-1', claim: 'synthetic-fixture' }), now).run();
  await db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(storeKey('legacy', await digest('legacy', IDP, CLIENT, SYNTHETIC_OWNER)), who, now).run();
  const cookie = `${SESSION_COOKIE}=${session.secret}`;

  const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair, jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const port = await freePort();
  const env: Record<string, string> = { PATH: process.env.PATH!, HOME: process.env.HOME!, NODE_ENV: 'production', ORON_HOST: 'vercel',
    NODE_OPTIONS: `--import ${join(root, 'tests/fixtures/provider-recorder.mjs')}`, ORON_FIXTURE_STORE_DIR: dir, ORON_FIXTURE_EFFECTS: effectsFile,
    VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: HOST, ORON_HOST_MODE: 'production', ORON_PRODUCTION_STAGE: 'active', ORON_PRODUCTION_HOST: HOST, ORON_PRODUCTION_OWNER: SYNTHETIC_OWNER,
    ORON_PERSISTENCE_DATABASE_URL: 'libsql://synthetic-production.invalid', ORON_PERSISTENCE_DATABASE_TOKEN: 'synthetic-database-token', ORON_PERSISTENCE_BLOB_TOKEN: 'vercel_blob_rw_synthetic_0123456789', ORON_PERSISTENCE_MANIFEST_DIGEST: generation,
    ORON_OIDC_CONFIG: JSON.stringify(oidc), ORON_IDENTITY_LINK_CONFIG: JSON.stringify(linkConfig), ORON_IDENTITY_LINK_TARGET: 'new-host',
    ORON_IDENTITY_LINK_KEYS: JSON.stringify([{ keyId: 'synthetic-fixture-1', jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, notBefore: now - 3600_000, notAfter: now + 3600_000 }]),
    ORON_VERCEL_SCHEDULER_RECEIVER_SECRET: RECEIVER_KEY, TELEGRAM_BOT_TOKEN: 'synthetic-telegram-token', TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 61).toString('base64'),
    // Sites-only settings an operator might copy by accident.
    SITE_OWNER_PRIVATE: 'true', SERVICE_TICKS_ENABLED: 'true', AUTOMATION_SECRET: 'synthetic-automation-secret-0123456789', SCHEDULER_SECRET: SITES_KEY, ORON_VERCEL_SCHEDULER_TARGET: SITES };
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: root, env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout!.on('data', (chunk: Buffer) => { log += chunk; }); child.stderr!.on('data', (chunk: Buffer) => { log += chunk; });
  t.after(() => new Promise<void>(resolve => { if (child.exitCode !== null) return resolve(); child.once('exit', () => resolve()); child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 5000).unref(); }));
  for (const deadline = Date.now() + 60_000; !/Ready (on|in) /.test(log);) { if (child.exitCode !== null || Date.now() > deadline) throw new Error(`next start failed:\n${log}`); await new Promise(resolve => setTimeout(resolve, 100)); }

  const send = (method: string, path: string, headers: Record<string, string> = {}, body?: string) => new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }>((resolve, reject) => {
    const outgoing = httpRequest({ host: '127.0.0.1', port, path, method, agent: false, headers: { ...headers, host: HOST, 'x-forwarded-proto': 'https', 'x-forwarded-host': HOST } }, incoming => {
      const chunks: Buffer[] = [];
      incoming.on('data', chunk => chunks.push(chunk as Buffer)).on('end', () => resolve({ status: incoming.statusCode ?? 0, headers: incoming.headers, text: Buffer.concat(chunks).toString() })).on('error', reject);
    });
    outgoing.on('error', reject); outgoing.end(body);
  });
  const owner = { cookie, origin: NEW, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
  const disconnect = (headers: Record<string, string> = owner) => send('POST', '/api/integrations/disconnect', headers, JSON.stringify({ provider: 'telegram' }));
  const effects = () => existsSync(effectsFile) ? readFileSync(effectsFile, 'utf8').split('\n').filter(Boolean) : [];
  const mutations = () => effects().filter(line => !line.startsWith('GET ') && !line.startsWith('HEAD '));

  // It is the fixture root that was built: the owner is recognised from the seeded session, nobody else is.
  assert.equal((await send('GET', '/api/state')).status, 401);
  const state = await send('GET', '/api/state', { cookie });
  assert.equal(state.status, 200, `${state.text.slice(0, 300)}\n${log.slice(-1500)}`);
  assert.equal((await disconnect({ origin: NEW, 'content-type': 'application/json' })).status, 401);
  assert.deepEqual(mutations(), [], 'nothing reached a provider before the owner acted');

  // Active: the provider is reached (positive control).
  const active = await disconnect();
  assert.equal(active.status, 200, `${active.text.slice(0, 300)}\n${log.slice(-1500)}`);
  const removal = ['POST https://api.telegram.org/bot<token>/getWebhookInfo', 'POST https://api.telegram.org/bot<token>/deleteWebhook'];
  assert.deepEqual(mutations(), removal, 'the live webhook is removed at the provider');
  assert.equal((await disconnect()).status, 200);
  assert.deepEqual(mutations(), [...removal, ...removal], 'the request reaches the provider every time while active');

  // Frozen: refused before the provider.
  const freeze = await beginFreeze(db, { now: Date.now(), drainMs: 60_000 });
  const frozen = await disconnect();
  assert.equal(frozen.status, 503, frozen.text.slice(0, 300));
  await awaitDrain(stores, { token: freeze.token, now: () => Date.now(), sleep: ms => new Promise(resolve => setTimeout(resolve, Math.min(ms, 50))) });
  assert.equal((await deactivate(db, { generation, epoch: 2, now: Date.now() })).state, 'staged');
  await thaw(db, { token: freeze.token });
  assert.equal((await readActivation(db))?.state.state, 'staged');

  // Deactivated and thawed; the deployment is the same process, still configured `active`.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const refused = await disconnect();
    assert.ok(refused.status >= 400, `attempt ${attempt}: status ${refused.status} ${refused.text.slice(0, 200)}`);
  }
  assert.deepEqual(mutations(), [...removal, ...removal], 'the refused disconnects reached no provider');
  const json = { 'content-type': 'application/json' };
  for (const [path, headers] of [['/api/scheduler/tick', tickHeaders(RECEIVER_KEY)], ['/api/scheduler/tick', tickHeaders(SITES_KEY)], ['/api/service/tick', { authorization: 'Bearer synthetic-automation-secret-0123456789' }]] as const) {
    const lane = await send('POST', path, { ...json, ...headers }, '{}');
    assert.ok(lane.status === 401 || lane.status === 403, `${path}: ${lane.status}`);
  }
  assert.equal(mutations().length, 4, `no provider effect after deactivate and thaw:\n${effects().join('\n')}`);
  assert.equal(effects().length, 4, 'not even a provider read');
  // The owner can still read, and sign-in is still offered.
  assert.equal((await send('GET', '/api/state', { cookie })).status, 200);
  const signin = await send('GET', '/host-auth/signin');
  assert.ok([302, 303, 307].includes(signin.status) && String(signin.headers.location).startsWith(`${IDP}/authorize`), `${signin.status} ${signin.headers.location}`);
  assert.equal(log.includes('synthetic-telegram-token') || log.includes(RECEIVER_KEY), false, 'no setting value in the host log');
});
