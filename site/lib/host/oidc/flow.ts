/**
 * Sign-in with the configured provider: authorization code with PKCE (S256).
 *
 * `beginSignIn` makes a one-use attempt: state, nonce and PKCE verifier are random, stored server side under a
 * digest of the state, and tied to this browser by a second random value held only in a host-only cookie.
 * `completeSignIn` requires that cookie, then spends the attempt (one winner among bound callbacks), exchanges the code at the configured token endpoint, and checks the ID token: signature by a key
 * from the configured key set under an allowed algorithm, exact issuer, this client as audience, the nonce
 * of this attempt, and its times. The result is an identity (issuer, client, subject) and nothing else:
 * no email or profile claim is read, and no token is kept, logged or returned.
 */
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet, type JWTPayload } from 'jose';
import { changed, constantTimeEqual, digest, randomToken, storeGet, TOKEN, type LinkStore, type VerifiedIdentity } from '../identity-link/contract';
import { OIDC_LIMITS, OIDC_PATHS, type OidcSettings } from './config';

export const FLOW_PREFIX = 'host-oidc:';
export const FLOW_COOKIE_PREFIX = '__Host-oron-oidc-';
const flowKey = (id: string) => `${FLOW_PREFIX}attempt:${id}`;
const ATTEMPTS_FROM = `${FLOW_PREFIX}attempt:`, ATTEMPTS_TO = `${FLOW_PREFIX}attempt:\uffff`;
type FlowRow = { v: 1; nonce: string; verifier: string; binding: string; returnTo: string; expiresAt: number };
export type SignInFailure = 'invalid_request' | 'replayed' | 'expired' | 'wrong_browser' | 'provider_refused' | 'exchange_failed' | 'invalid_token';
export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;
export type OidcDeps = { fetch: Fetcher; keys: KeySetCache };

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const redirectUri = (settings: OidcSettings) => `${settings.config.origin}${OIDC_PATHS.callback}`;
export const flowCookie = (id: string, value: string, maxAgeSeconds: number) => `${FLOW_COOKIE_PREFIX}${id}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;

/** A path on this host to go to after sign-in. Anything else, and the sign-in routes themselves, become "/". */
export function safeReturnPath(value: string | null) {
  if (!value || value.length > 2048 || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f]/.test(value)) return '/';
  try {
    const url = new URL(value, 'https://app.local');
    if (url.origin !== 'https://app.local' || /^\/(host-auth|host-access|signin-with-chatgpt|signout-with-chatgpt|callback)(\/|$)/.test(url.pathname)) return '/';
    return `${url.pathname}${url.search}`;
  } catch { return '/'; }
}

/** Opens an attempt, or returns null when the host already holds its cap of unexpired attempts. The caller sets the cookie and sends the browser to `authorizationUrl`. */
export async function beginSignIn(db: LinkStore, settings: OidcSettings, input: { returnTo: string | null }, now: number) {
  const { config } = settings, state = randomToken(), nonce = randomToken(), verifier = randomToken(), browser = randomToken();
  const id = await digest('oidc-state', state), expiresAt = now + (config.flowTtlMs ?? OIDC_LIMITS.maxFlowTtlMs);
  const row: FlowRow = { v: 1, nonce, verifier, binding: await digest('oidc-browser', id, browser), returnTo: safeReturnPath(input.returnTo), expiresAt };
  // Sign-in is reachable without a session, so the store bounds it: expired attempts are removed (a bounded
  // number per call), and the insert itself is conditional on the count of unexpired attempts, so no number of
  // processes racing here can hold more than the cap between them.
  await purgeExpiredAttempts(db, now);
  const cap = config.maxOutstandingAttempts ?? OIDC_LIMITS.maxOutstandingAttempts;
  const written = await db.prepare(`INSERT OR IGNORE INTO keys (key,value,updated_at) SELECT ?,?,? WHERE (SELECT COUNT(*) FROM keys WHERE key>=? AND key<? AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)>?)<?`)
    .bind(flowKey(id), JSON.stringify(row), now, ATTEMPTS_FROM, ATTEMPTS_TO, now, cap).run();
  if (!changed(written)) return null;
  const url = new URL(config.authorizationEndpoint);
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  for (const [name, value] of [['response_type', 'code'], ['client_id', config.clientId], ['redirect_uri', redirectUri(settings)], ['scope', (config.scopes ?? ['openid']).join(' ')], ['state', state], ['nonce', nonce], ['code_challenge', challenge], ['code_challenge_method', 'S256']]) url.searchParams.set(name, value);
  return { authorizationUrl: url.href, cookie: flowCookie(id, browser, Math.max(1, Math.ceil((expiresAt - now) / 1000))), attemptId: id, expiresAt };
}

/** The provider's key set, fetched only from the configured address. One per host process. */
export type KeySetCache = { set: JSONWebKeySet | null; fetchedAt: number; source: string };
export const keySetCache = (): KeySetCache => ({ set: null, fetchedAt: 0, source: '' });

async function boundedJson(fetcher: Fetcher, address: string, init: RequestInit): Promise<unknown> {
  // Redirects are refused: the configured address is the only one this host calls.
  const response = await fetcher(address, { ...init, redirect: 'error', signal: AbortSignal.timeout(OIDC_LIMITS.fetchTimeoutMs), cache: 'no-store' });
  if (!response.ok || !response.body || Number(response.headers.get('content-length') ?? 0) > OIDC_LIMITS.maxResponseBytes) { await response.body?.cancel().catch(() => {}); throw new Error('response'); }
  // Counted while reading: a body past the limit is dropped as soon as it crosses it, never held whole.
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > OIDC_LIMITS.maxResponseBytes) { await reader.cancel().catch(() => {}); throw new Error('response'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
}
async function loadKeys(settings: OidcSettings, deps: OidcDeps, now: number) {
  const value = await boundedJson(deps.fetch, settings.config.jwksUri, { method: 'GET', headers: { accept: 'application/json' } }) as JSONWebKeySet;
  if (!value || !Array.isArray(value.keys) || value.keys.length > 32) throw new Error('keys');
  // Public keys for signatures only. A symmetric or private entry is never usable.
  const keys = value.keys.filter(key => key && typeof key === 'object' && key.kty !== 'oct' && key.d === undefined && (key.use === undefined || key.use === 'sig'));
  deps.keys.set = { keys }; deps.keys.fetchedAt = now; deps.keys.source = settings.config.jwksUri;
}
async function verifyIdToken(token: string, settings: OidcSettings, deps: OidcDeps, now: number): Promise<JWTPayload> {
  const { config } = settings, cache = deps.keys;
  if (!cache.set || cache.source !== config.jwksUri || now - cache.fetchedAt > OIDC_LIMITS.jwksTtlMs) await loadKeys(settings, deps, now);
  const check = async () => (await jwtVerify(token, createLocalJWKSet(cache.set!), { issuer: config.issuer, audience: config.clientId, algorithms: config.algorithms, clockTolerance: Math.ceil((config.clockSkewMs ?? 0) / 1000), currentDate: new Date(now), requiredClaims: ['iss', 'aud', 'sub', 'exp', 'iat', 'nonce'] })).payload;
  try { return await check(); } catch (error) {
    // Rotation: a key ID the cached set does not have is looked up once more, at most once per cooldown.
    if ((error as { code?: string }).code !== 'ERR_JWKS_NO_MATCHING_KEY' || now - cache.fetchedAt < OIDC_LIMITS.jwksRefetchCooldownMs) throw error;
    await loadKeys(settings, deps, now);
    return check();
  }
}

export type SignInResult = { ok: true; identity: Pick<VerifiedIdentity, 'issuer' | 'audience' | 'subject'>; /** The verified ID token's `exp`, in ms. A session never outlives it. */ tokenExpiresAt: number; returnTo: string; attemptId: string } | { ok: false; reason: SignInFailure; attemptId: string | null };

/** Finishes an attempt from the provider's redirect. `cookieOf` reads this browser's cookie for a given name. */
export async function completeSignIn(db: LinkStore, settings: OidcSettings, deps: OidcDeps, input: { state: unknown; code: unknown; error: unknown; cookieOf(name: string): string | null }, now: number): Promise<SignInResult> {
  const { config } = settings;
  if (typeof input.state !== 'string' || !TOKEN.test(input.state)) return { ok: false, reason: 'invalid_request', attemptId: null };
  const id = await digest('oidc-state', input.state), fail = (reason: SignInFailure): SignInResult => ({ ok: false, reason, attemptId: id });
  const stored = await storeGet(db, flowKey(id));
  if (!stored) return fail('replayed');
  let row: FlowRow;
  try { row = JSON.parse(stored) as FlowRow; } catch { return fail('invalid_request'); }
  if (row.v !== 1 || row.expiresAt <= now) return fail('expired');
  // Checked before the attempt is spent: a callback from a browser that did not start it leaves it usable.
  const browser = input.cookieOf(`${FLOW_COOKIE_PREFIX}${id}`);
  if (!browser || !TOKEN.test(browser) || !constantTimeEqual(await digest('oidc-browser', id, browser), row.binding)) return fail('wrong_browser');
  // Spent by exact value, before the code is exchanged: of any number of bound callbacks, one continues.
  if (!changed(await db.prepare('DELETE FROM keys WHERE key=? AND value=?').bind(flowKey(id), stored).run())) return fail('replayed');
  if (input.error !== null && input.error !== undefined) return fail('provider_refused');
  if (typeof input.code !== 'string' || !/^[\x20-\x7e]{1,2048}$/.test(input.code)) return fail('invalid_request');

  let idToken: unknown;
  try {
    const body = new URLSearchParams({ grant_type: 'authorization_code', code: input.code, redirect_uri: redirectUri(settings), client_id: config.clientId, code_verifier: row.verifier });
    if (settings.clientSecret) body.set('client_secret', settings.clientSecret);
    const answer = await boundedJson(deps.fetch, config.tokenEndpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: body.toString() }) as { id_token?: unknown };
    idToken = answer?.id_token;
  } catch { return fail('exchange_failed'); }
  if (typeof idToken !== 'string' || idToken.length > 16_384) return fail('exchange_failed');

  let claims: JWTPayload;
  try { claims = await verifyIdToken(idToken, settings, deps, now); } catch { return fail('invalid_token'); }
  if (typeof claims.nonce !== 'string' || !constantTimeEqual(claims.nonce, row.nonce)) return fail('invalid_token');
  // More than one audience, or a named authorized party, must name this client.
  if (Array.isArray(claims.aud) && claims.aud.length !== 1 && claims.azp !== config.clientId) return fail('invalid_token');
  if (claims.azp !== undefined && claims.azp !== config.clientId) return fail('invalid_token');
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > OIDC_LIMITS.maxIdChars) return fail('invalid_token');
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) return fail('invalid_token');
  // jose does not refuse an issue time in the future on its own.
  if (typeof claims.iat !== 'number' || claims.iat * 1000 > now + (config.clockSkewMs ?? 0)) return fail('invalid_token');
  return { ok: true, identity: { issuer: config.issuer, audience: config.clientId, subject: claims.sub }, tokenExpiresAt: claims.exp * 1000, returnTo: row.returnTo, attemptId: id };
}

/** Removes up to `limit` attempts past their expiry. Called on every sign-in start; an expired row is refused even if it is still there. */
export async function purgeExpiredAttempts(db: LinkStore, now: number, limit: number = OIDC_LIMITS.purgeBatch) {
  const result = await db.prepare("DELETE FROM keys WHERE key IN (SELECT key FROM keys WHERE key>=? AND key<? AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)<=? LIMIT ?)").bind(ATTEMPTS_FROM, ATTEMPTS_TO, now, limit).run();
  return Number(result.meta?.changes ?? 0);
}
