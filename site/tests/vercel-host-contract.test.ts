/**
 * Vercel host composition contract. `cloudflare:workers` resolves to the real composition root
 * (lib/host/vercel/composition.ts), and requests go through the real route handlers. Every identity,
 * secret and record here is synthetic.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { SignJWT } from 'jose';

type Slots = { __oronVercelHostHeaders?: Headers; __oronVercelHostAfter: Array<() => unknown> };
const slots = globalThis as unknown as Slots;
slots.__oronVercelHostAfter = [];
const composition = new URL('../lib/host/vercel/composition.ts', import.meta.url).href;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: composition, shortCircuit: true };
  if (specifier === 'next/headers') return { url: 'data:text/javascript,export const headers=async()=>globalThis.__oronVercelHostHeaders??new Headers();', shortCircuit: true };
  if (specifier === 'next/server') return { url: 'data:text/javascript,export const after=work=>{globalThis.__oronVercelHostAfter.push(work);};', shortCircuit: true };
  // Bundlers resolve the .mjs specifier to the .mts source; Node needs it spelled out.
  if (/^\.\/connector-(contract|errors)\.mjs$/.test(specifier)) return nextResolve(specifier.replace(/\.mjs$/, '.mts'), context);
  return nextResolve(specifier, context);
} });

const SECRET = 'synthetic-preview-identity-secret-0123456789';
const ORIGIN = 'https://oron-preview.example.test';
const OWNER = 'vercel-preview-synthetic:owner';
const hostKeys = ['ORON_PERSISTENCE_DATABASE_URL', 'ORON_PERSISTENCE_DATABASE_TOKEN', 'ORON_PERSISTENCE_BLOB_TOKEN', 'ORON_PERSISTENCE_MANIFEST_DIGEST', 'VERCEL_ENV', 'ORON_VERCEL_STORAGE', 'ORON_PREVIEW_IDENTITY_SECRET', 'SITE_ORIGIN', 'OPENAI_API_KEY', 'TOKEN_ENCRYPTION_KEY', 'SCHEDULER_SECRET', 'AUTOMATION_SECRET', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_BOT_TOKEN', 'SITE_OWNER_PRIVATE', 'SERVICE_TICKS_ENABLED', 'GOOGLE_CLIENT_SECRET'];
function host(values: Record<string, string>) {
  for (const key of hostKeys) delete process.env[key];
  Object.assign(process.env, values);
}
const preview = (extra: Record<string, string> = {}) => host({ VERCEL_ENV: 'preview', ORON_VERCEL_STORAGE: 'synthetic-fixture', ORON_PREVIEW_IDENTITY_SECRET: SECRET, ...extra });

type Claims = { sub?: string; email?: string; name?: string; lifetime?: number; issuedAt?: number; secret?: string; issuer?: string; audience?: string };
async function token(claims: Claims = {}) {
  const issuedAt = claims.issuedAt ?? Math.floor(Date.now() / 1000);
  return new SignJWT({ email: claims.email ?? 'owner@oron-preview.invalid', ...(claims.name ? { name: claims.name } : {}) })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(claims.sub ?? OWNER).setIssuer(claims.issuer ?? 'oron-vercel-preview')
    .setAudience(claims.audience ?? 'oron-vercel-preview-session').setIssuedAt(issuedAt).setExpirationTime(issuedAt + (claims.lifetime ?? 600))
    .sign(new TextEncoder().encode(claims.secret ?? SECRET));
}
const session = async (claims?: Claims) => ({ cookie: `__Host-oron-preview-session=${await token(claims)}` });

const api = await import('../app/api/[...path]/route');
const mcp = await import('../app/mcp/route');
const access = await import('../app/host-access/[action]/route');
const store = await import('../lib/oron/store');
const workers = await import('cloudflare:workers') as unknown as typeof import('../lib/host/vercel/composition');

async function call(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  const request = new Request(ORIGIN + path, { method: init.method ?? 'GET', headers: init.headers, body: init.body });
  slots.__oronVercelHostHeaders = request.headers;
  try {
    if (path === '/mcp') return await mcp.POST(request);
    const action = path.match(/^\/host-access\/([a-z]+)/)?.[1];
    if (action) return await (request.method === 'GET' ? access.GET : access.POST)(request, { params: Promise.resolve({ action }) });
    return await (api as unknown as Record<string, (request: Request) => Promise<Response>>)[request.method](request);
  } finally { slots.__oronVercelHostHeaders = undefined; }
}
const spoofed = { 'oai-authenticated-user-id': OWNER, 'oai-authenticated-user-email': 'owner@oron-preview.invalid', 'oai-authenticated-user-full-name': 'Spoofed', 'oai-authenticated-user-full-name-encoding': 'percent-encoded-utf-8' };

test('the embedded fixture schema is exactly the drizzle migrations', async () => {
  const { FIXTURE_SCHEMA, FIXTURE_SCHEMA_FILES } = await import('../lib/host/vercel/fixture-schema');
  const directory = new URL('../drizzle/', import.meta.url);
  const files = readdirSync(directory).filter(name => name.endsWith('.sql')).sort();
  assert.deepEqual([...FIXTURE_SCHEMA_FILES], files);
  assert.equal(FIXTURE_SCHEMA, files.map(name => readFileSync(new URL(name, directory), 'utf8')).join('\n'));
});

test('storage, identity and sign-in are closed unless the deployment is a preview naming the fixture mode', async () => {
  const cookie = await session();
  for (const values of [
    {},
    { VERCEL_ENV: 'preview', ORON_PREVIEW_IDENTITY_SECRET: SECRET },
    { VERCEL_ENV: 'production', ORON_VERCEL_STORAGE: 'synthetic-fixture', ORON_PREVIEW_IDENTITY_SECRET: SECRET },
    { VERCEL_ENV: 'development', ORON_VERCEL_STORAGE: 'synthetic-fixture', ORON_PREVIEW_IDENTITY_SECRET: SECRET },
    { VERCEL_ENV: 'preview', ORON_VERCEL_STORAGE: 'sites', ORON_PREVIEW_IDENTITY_SECRET: SECRET },
  ] as Record<string, string>[]) {
    host(values);
    assert.equal(workers.env.DB, undefined);
    assert.equal(workers.env.BUCKET, undefined);
    assert.throws(() => store.db(), /Storage is not ready/);
    assert.equal((await call('/api/state', { headers: { ...cookie, ...spoofed } })).status, 401, JSON.stringify(values));
    assert.equal((await call('/host-access/signin')).status, 503);
  }
  preview({ ORON_PREVIEW_IDENTITY_SECRET: 'too-short' });
  assert.equal((await call('/api/state', { headers: { cookie: `__Host-oron-preview-session=${await token({ secret: 'too-short' })}` } })).status, 401);
  assert.equal((await call('/host-access/signin')).status, 503);
});

test('client-supplied identity headers are never trusted', async () => {
  preview();
  assert.equal((await call('/api/state', { headers: spoofed })).status, 401);
  // A valid non-owner session plus spoofed owner headers stays the session identity.
  const response = await call('/api/state', { headers: { ...spoofed, ...(await session({ sub: 'vercel-preview-synthetic:student-1', email: 'student-1@oron-preview.invalid' })) } });
  assert.equal(response.status, 403);
  const rpc = await call('/mcp', { method: 'POST', headers: { ...spoofed, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'oron_status', arguments: {} } }) });
  assert.equal(rpc.status, 403, 'unauthenticated MCP falls to service access, which is not enabled');
});

test('only a verified synthetic session is an identity, and the pinned synthetic owner reads its fixture workspace', async () => {
  preview();
  const ok = await call('/api/state', { headers: await session({ name: 'Synthetic Owner' }) });
  assert.equal(ok.status, 200);
  assert.equal(await store.keyGet('owner'), OWNER);
  const rejected: Claims[] = [
    { sub: 'user-0123456789abcdef' },
    { sub: 'owner' },
    { sub: 'vercel-preview-synthetic:Owner' },
    { email: 'owner@example.com' },
    { email: 'owner@oron-preview.invalid.example.com' },
    { lifetime: 13 * 3600 },
    { issuedAt: Math.floor(Date.now() / 1000) - 7200, lifetime: 600 },
    { secret: 'another-synthetic-secret-0123456789abcdef' },
    { issuer: 'someone-else' },
    { audience: 'another-audience' },
  ];
  for (const claims of rejected) assert.equal((await call('/api/state', { headers: await session(claims) })).status, 401, JSON.stringify(claims));
  const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: OWNER, email: 'owner@oron-preview.invalid', iss: 'oron-vercel-preview', aud: 'oron-vercel-preview-session', iat: 1, exp: 9999999999 })).toString('base64url')}.`;
  assert.equal((await call('/api/state', { headers: { cookie: `__Host-oron-preview-session=${unsigned}` } })).status, 401);
  const valid = await token();
  assert.equal((await call('/api/state', { headers: { cookie: `__Host-oron-preview-session=${valid}; __Host-oron-preview-session=${valid}` } })).status, 401, 'an ambiguous cookie is no identity');
});

test('no email or first-request link can claim the owner', async () => {
  preview({ SITE_OWNER_PRIVATE: 'true' });
  // Same email as the owner, different subject: still another account.
  assert.equal((await call('/api/state', { headers: await session({ sub: 'vercel-preview-synthetic:other', email: 'owner@oron-preview.invalid' }) })).status, 403);
  assert.equal(await store.keyGet('owner'), OWNER);
  assert.equal(store.runtime().SITE_OWNER_PRIVATE, undefined, 'the first-owner bootstrap flag is not readable on this host');
});

test('preview sign-in posts the token in a form and sets a host-only session cookie', async () => {
  preview();
  const form = { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN };
  const valid = await token();
  const signedIn = await call('/host-access/signin?return_to=%2F%23settings', { method: 'POST', headers: form, body: new URLSearchParams({ token: valid }).toString() });
  assert.equal(signedIn.status, 303);
  assert.equal(signedIn.headers.get('location'), '/#settings');
  const cookie = signedIn.headers.get('set-cookie') ?? '';
  assert.match(cookie, /^__Host-oron-preview-session=[^;]+; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/);
  assert.equal((await call('/api/state', { headers: { cookie: cookie.split(';')[0] } })).status, 200);
  assert.equal((await call('/host-access/signin', { method: 'POST', headers: form, body: 'token=not-a-token' })).status, 401);
  assert.equal((await call('/host-access/signin', { method: 'POST', headers: { ...form, origin: 'https://attacker.example.test' }, body: new URLSearchParams({ token: valid }).toString() })).status, 403);
  assert.equal((await call('/host-access/signin?return_to=https%3A%2F%2Fattacker.example.test', { method: 'POST', headers: form, body: new URLSearchParams({ token: valid }).toString() })).headers.get('location'), '/');
  const page = await call('/host-access/signin');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'private, no-store');
  const signedOut = await call('/host-access/signout', { method: 'POST', headers: form, body: '' });
  assert.equal(signedOut.status, 303);
  assert.match(signedOut.headers.get('set-cookie') ?? '', /^__Host-oron-preview-session=; Path=\/; Max-Age=0;/);
  assert.equal((await call('/host-access/other')).status, 404);
});

test('credentials and signing secrets are unreadable, so scheduler, automation, webhook and token crypto reject', async () => {
  const secret = 'synthetic-secret-that-is-long-enough-0123456789';
  preview({ SITE_ORIGIN: ORIGIN, OPENAI_API_KEY: secret, TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), SCHEDULER_SECRET: secret, AUTOMATION_SECRET: secret, TELEGRAM_WEBHOOK_SECRET: secret, TELEGRAM_BOT_TOKEN: secret, SERVICE_TICKS_ENABLED: 'true', GOOGLE_CLIENT_SECRET: secret });
  const runtime = store.runtime() as Record<string, unknown>;
  for (const name of ['OPENAI_API_KEY', 'TOKEN_ENCRYPTION_KEY', 'SCHEDULER_SECRET', 'AUTOMATION_SECRET', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_BOT_TOKEN', 'SERVICE_TICKS_ENABLED', 'GOOGLE_CLIENT_SECRET', 'ORON_PREVIEW_IDENTITY_SECRET', 'VERCEL_ENV']) assert.equal(runtime[name], undefined, name);
  assert.equal(runtime.SITE_ORIGIN, ORIGIN);
  const { signSchedulerRequest } = await import('../lib/oron/scheduler-ingress');
  const timestamp = String(Math.floor(Date.now() / 1000)), nonce = crypto.randomUUID();
  const signature = await signSchedulerRequest(secret, timestamp, nonce);
  const tick = await call('/api/scheduler/tick', { method: 'POST', headers: { 'x-oron-timestamp': timestamp, 'x-oron-nonce': nonce, 'x-oron-signature': signature } });
  assert.ok([401, 403, 503].includes(tick.status), `scheduler tick answered ${tick.status}`);
  assert.equal((await call('/api/automation/drain', { method: 'POST', headers: { authorization: `Bearer ${secret}` } })).status, 401);
  const webhook = await call('/api/telegram/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret }, body: JSON.stringify({ update_id: 1 }) });
  assert.ok([401, 403, 404, 503].includes(webhook.status), `webhook answered ${webhook.status}`);
  assert.equal((await store.db().prepare('SELECT COUNT(*) AS total FROM telegram_updates').first<{ total: number }>())?.total, 0);
  await assert.rejects(store.seal('synthetic-token', OWNER), /Private storage is not configured/);
});

test('the fixture D1 keeps atomic batches, compare-and-swap and single-winner leases', async () => {
  preview();
  const db = store.db();
  await store.keySet('contract:cas', 'v1');
  const stale = await db.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind('v3', 1, 'contract:cas', 'v0').run();
  assert.equal(stale.meta.changes, 0);
  const fresh = await db.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind('v2', 1, 'contract:cas', 'v1').run();
  assert.equal(fresh.meta.changes, 1);
  assert.equal((await db.prepare('SELECT value FROM keys WHERE key=?').bind('contract:cas').run()).meta.changes, 0, 'a read reports no change after a write');

  const insert = (id: string) => db.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(id, OWNER, 'contract', '{}', 1, 1);
  await assert.rejects(db.batch([insert('contract-a'), insert('contract-b'), insert('contract-a')]));
  assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM records WHERE kind='contract'").first('total'), 0, 'a failed batch leaves nothing behind');
  const committed = await db.batch([insert('contract-a'), insert('contract-b')]);
  assert.deepEqual(committed.map(result => result.meta.changes), [1, 1]);
  assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM records WHERE kind='contract' AND json_extract(data,'$.missing') IS NULL").first('total'), 2);
  const winners = await Promise.all([1, 2, 3].map(() => db.prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind('contract:once', crypto.randomUUID(), 1).run()));
  assert.equal(winners.reduce((total, result) => total + result.meta.changes, 0), 1, 'one idempotent insert wins');
  await assert.rejects(async () => db.prepare('SELECT ?').bind(undefined).run(), /D1_TYPE_ERROR/);

  const { withTickLock } = await import('../lib/oron/scheduler-ingress');
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const first = withTickLock(Date.now(), async () => { await held; return 'ran'; });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(await withTickLock(Date.now(), async () => 'overlap'), { duplicate: true });
  release();
  assert.deepEqual(await first, { duplicate: false, result: 'ran' });
});

test('the fixture R2 stores, pages and deletes private objects through the store', async () => {
  preview();
  const first = await store.capture(OWNER, 'source-1', 'synthetic capture one', 1);
  const second = await store.capture(OWNER, 'source-1', 'synthetic capture two', 2);
  const other = await store.capture('vercel-preview-synthetic:other', 'source-1', 'other owner');
  assert.ok(first && second && other);
  const bucket = store.runtime().BUCKET!;
  assert.equal(await (await bucket.get(first))!.text(), 'synthetic capture one');
  assert.equal(await new Response((await bucket.get(second))!.body).text(), 'synthetic capture two');
  const page = await bucket.list({ prefix: `captures/${OWNER}/source-1/`, limit: 1 });
  assert.equal(page.objects.length, 1);
  assert.equal(page.truncated, true);
  await store.deleteCaptures(OWNER, 'source-1', 1);
  assert.equal(await bucket.get(first), null);
  assert.ok(await bucket.get(second));
  await store.deleteCaptures(OWNER, 'source-1');
  assert.equal(await bucket.get(second), null);
  assert.ok(await bucket.get(other), 'another identity keeps its objects');
});

test('background work is handed to the host, and no connector capability exists', async () => {
  preview();
  const before = slots.__oronVercelHostAfter.length;
  let ran = false;
  workers.waitUntil(Promise.resolve().then(() => { ran = true; }));
  assert.equal(slots.__oronVercelHostAfter.length, before + 1);
  await slots.__oronVercelHostAfter.at(-1)!();
  assert.equal(ran, true);
  const { getConnectorBinding } = await import('../lib/connector-context');
  const { connectorsForRequest } = await import('../lib/connectors');
  assert.equal(getConnectorBinding(), undefined);
  assert.equal((await connectorsForRequest().getContext()).status, 'binding_unavailable');
});

test('hosted synthetic mode is explicit and gated: incomplete settings close storage, an unreachable store is an error, and the fixture never stands in', async () => {
  const hostedSettings = { ORON_PERSISTENCE_DATABASE_URL: 'https://127.0.0.1:1', ORON_PERSISTENCE_DATABASE_TOKEN: 'synthetic-database-token', ORON_PERSISTENCE_BLOB_TOKEN: 'vercel_blob_rw_synthetic_0123456789', ORON_PERSISTENCE_MANIFEST_DIGEST: 'a'.repeat(64) };
  const hostedMode = (extra: Record<string, string> = {}) => host({ VERCEL_ENV: 'preview', ORON_VERCEL_STORAGE: 'hosted-synthetic', ORON_PREVIEW_IDENTITY_SECRET: SECRET, ...extra });

  // The fixture is live first, so a fallback to it would be visible below.
  preview(hostedSettings);
  const fixtureDb = workers.env.DB!;
  assert.equal(await fixtureDb.prepare("SELECT value FROM keys WHERE key='owner'").first('value'), OWNER, 'fixture mode ignores hosted settings');

  for (const missing of Object.keys(hostedSettings)) {
    hostedMode({ ...hostedSettings, [missing]: '' });
    assert.equal(workers.env.DB, undefined, missing);
    assert.equal(workers.env.BUCKET, undefined, missing);
  }
  hostedMode();
  assert.equal(workers.previewFixtureEnabled(), false);
  assert.equal(workers.env.DB, undefined);
  const closed = await call('/api/state', { headers: await session() });
  assert.ok(closed.status >= 500, `storage is closed, got ${closed.status}`);

  hostedMode(hostedSettings);
  const db = workers.env.DB!;
  assert.ok(db && workers.env.BUCKET);
  assert.notEqual(db, fixtureDb);
  assert.equal(workers.env.DB, db, 'one connection per configuration');
  for (const name of Object.keys(hostedSettings)) assert.equal((workers.env as unknown as Record<string, unknown>)[name], undefined, `${name} is not readable by the application`);
  await assert.rejects(db.prepare("SELECT value FROM keys WHERE key='owner'").first('value'));
  await assert.rejects(workers.env.BUCKET!.list());
  const unreachable = await call('/api/state', { headers: await session() });
  assert.ok(unreachable.status >= 500, `an unreachable store is an error, got ${unreachable.status}`);
  assert.ok(!(await unreachable.text()).includes('127.0.0.1'));
  assert.equal((await call('/api/state', { headers: { 'oai-authenticated-user-id': OWNER, 'oai-authenticated-user-email': 'owner@oron-preview.invalid' } })).status, 401, 'identity is still the signed synthetic session only');

  host({ VERCEL_ENV: 'production', ORON_VERCEL_STORAGE: 'hosted-synthetic', ORON_PREVIEW_IDENTITY_SECRET: SECRET, ...hostedSettings });
  assert.equal(workers.env.DB, undefined);
  assert.equal((await call('/api/state', { headers: await session() })).status, 401);
  host({ VERCEL_ENV: 'preview', ORON_VERCEL_STORAGE: 'hosted', ORON_PREVIEW_IDENTITY_SECRET: SECRET, ...hostedSettings });
  assert.equal(workers.env.DB, undefined, 'an unknown mode name is closed');
});
