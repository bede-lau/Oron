/**
 * A synthetic OpenID Connect issuer for tests. It is not a real provider and holds no real account: its
 * keys are made in the test process and its accounts are fixture strings. It implements the three things the
 * host uses (authorization endpoint, token endpoint with PKCE, key set) plus switches that make it misbehave.
 */
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';

type Grant = { subject: string; clientId: string; redirectUri: string; challenge: string; nonce: string; used: boolean };
type Signing = { kid: string; alg: string; privateKey: CryptoKey; jwk: JWK };
export type Tamper = {
  claims?: Record<string, unknown>; remove?: string[]; header?: Record<string, unknown>; unsigned?: boolean; hmacSecret?: string;
  padBytes?: number; lifetimeSeconds?: number; tokenStatus?: number; omitIdToken?: boolean;
};
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export async function createSyntheticIssuer(options: { issuer: string; clientId: string; redirectUri: string; now?: () => number; clientSecret?: string }) {
  const now = options.now ?? Date.now, grants = new Map<string, Grant>(), signing: Signing[] = [];
  const state = { tokenCalls: 0, jwksCalls: 0, authorizeCalls: 0, tamper: null as Tamper | null, published: [] as JWK[], lastTokenBody: null as URLSearchParams | null };
  async function addKey(kid: string, alg = 'ES256', publish = true) {
    const pair = await generateKeyPair(alg, { extractable: true });
    const jwk = { ...await exportJWK(pair.publicKey), kid, alg, use: 'sig' };
    signing.unshift({ kid, alg, privateKey: pair.privateKey as CryptoKey, jwk });
    if (publish) state.published.push(jwk);
    return jwk;
  }
  await addKey('synthetic-idp-1');

  /** The authorization endpoint for an account already chosen: returns the redirect back to the client. */
  function authorize(address: string, subject: string) {
    state.authorizeCalls++;
    const url = new URL(address), p = url.searchParams;
    if (p.get('response_type') !== 'code' || p.get('client_id') !== options.clientId || p.get('redirect_uri') !== options.redirectUri || p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge') || !p.get('state') || !p.get('nonce') || !(p.get('scope') ?? '').split(' ').includes('openid')) throw new Error('synthetic issuer: bad authorization request');
    const code = `code-${crypto.randomUUID()}`;
    grants.set(code, { subject, clientId: options.clientId, redirectUri: options.redirectUri, challenge: p.get('code_challenge')!, nonce: p.get('nonce')!, used: false });
    const back = new URL(options.redirectUri);
    back.searchParams.set('code', code); back.searchParams.set('state', p.get('state')!);
    return { location: back.href, code, state: p.get('state')! };
  }
  async function idToken(grant: Grant) {
    const t = state.tamper ?? {}, at = Math.floor(now() / 1000), key = signing[0];
    // The email claim is here on purpose: the host must never read it.
    const claims: Record<string, unknown> = { iss: options.issuer, aud: options.clientId, sub: grant.subject, nonce: grant.nonce, iat: at, exp: at + (t.lifetimeSeconds ?? 300), email: `${grant.subject}@mail.synthetic.invalid`, email_verified: true, ...(t.padBytes ? { pad: 'x'.repeat(t.padBytes) } : {}), ...t.claims };
    for (const name of t.remove ?? []) delete claims[name];
    if (t.unsigned) return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.`;
    if (t.hmacSecret) return new SignJWT(claims).setProtectedHeader({ alg: 'HS256', kid: key.kid, ...t.header }).sign(new TextEncoder().encode(t.hmacSecret));
    return new SignJWT(claims).setProtectedHeader({ alg: key.alg, kid: key.kid, typ: 'JWT', ...t.header }).sign(key.privateKey);
  }
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  async function token(body: URLSearchParams) {
    state.tokenCalls++; state.lastTokenBody = body;
    const grant = grants.get(body.get('code') ?? '');
    if (state.tamper?.tokenStatus) return json(state.tamper.tokenStatus, { error: 'server_error' });
    if (!grant || grant.used || body.get('grant_type') !== 'authorization_code' || body.get('client_id') !== grant.clientId || body.get('redirect_uri') !== grant.redirectUri) return json(400, { error: 'invalid_grant' });
    if (options.clientSecret && body.get('client_secret') !== options.clientSecret) return json(401, { error: 'invalid_client' });
    const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.get('code_verifier') ?? ''))).toString('base64url');
    if (challenge !== grant.challenge) return json(400, { error: 'invalid_grant' });
    grant.used = true;
    return json(200, { token_type: 'Bearer', access_token: `synthetic-access-${crypto.randomUUID()}`, expires_in: 300, ...(state.tamper?.omitIdToken ? {} : { id_token: await idToken(grant) }) });
  }
  function jwks() { state.jwksCalls++; return json(200, { keys: state.published }); }
  return { options, state, addKey, authorize, token, jwks, retire: (kid: string) => { state.published = state.published.filter(key => key.kid !== kid); const i = signing.findIndex(key => key.kid === kid); if (i >= 0) signing.splice(i, 1); } };
}
export type SyntheticIssuer = Awaited<ReturnType<typeof createSyntheticIssuer>>;
