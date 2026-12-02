/**
 * Settings of the new host's sign-in provider. Everything is named by the operator: there is no discovery,
 * so the only addresses this host ever calls are the configured token endpoint and key set address, and the
 * only address it sends a browser to is the configured authorization endpoint. A missing or unsafe setting
 * means there is no sign-in feature at all (the routes answer 404). No provider is chosen here.
 */
export type OidcConfig = {
  /** Exact `iss` of the provider's ID tokens. */
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  /** This host's client at the provider. It is also the only accepted `aud`. */
  clientId: string;
  /** Accepted ID token signature algorithms. Asymmetric only. */
  algorithms: string[];
  /** This host's own origin. The redirect address is always `${origin}/host-auth/callback`. */
  origin: string;
  scopes?: string[];
  /** Life of a server-side session. */
  sessionTtlMs: number;
  /** Life of one sign-in attempt (state, nonce, verifier). */
  flowTtlMs?: number;
  clockSkewMs?: number;
  /** Most unexpired sign-in attempts the host holds at once, across all browsers. */
  maxOutstandingAttempts?: number;
};
export type OidcSettings = { config: OidcConfig; clientSecret: string | null };

export const OIDC_CONFIG_SETTING = 'ORON_OIDC_CONFIG';
export const OIDC_CLIENT_SECRET_SETTING = 'ORON_OIDC_CLIENT_SECRET';
export const OIDC_PATHS = { signin: '/host-auth/signin', callback: '/host-auth/callback', signout: '/host-auth/signout' } as const;
export const OIDC_ALGORITHMS = ['RS256', 'PS256', 'ES256', 'EdDSA'] as const;
export const OIDC_LIMITS = { maxSessionTtlMs: 7 * 24 * 3600_000, maxFlowTtlMs: 10 * 60_000, maxClockSkewMs: 60_000, maxSettingChars: 8192, maxResponseBytes: 65_536, maxIdChars: 255, fetchTimeoutMs: 10_000, jwksTtlMs: 10 * 60_000, jwksRefetchCooldownMs: 30_000, maxOutstandingAttempts: 2000, purgeBatch: 200 } as const;

const plainText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && /^[\x21-\x7e]+$/.test(value);
/** An https address with no credentials or fragment, written exactly as it parses. */
function endpoint(value: unknown, query: boolean) {
  if (!plainText(value, 2048)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.href === value && !url.username && !url.password && !url.hash && (query || !url.search);
  } catch { return false; }
}
function exactOrigin(value: unknown) {
  if (!plainText(value, 255)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value && /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(url.hostname);
  } catch { return false; }
}
const bounded = (value: unknown, max: number) => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= max;

/** Returns the configuration with defaults filled in, or throws. Every address is compared later as an exact string. */
export function oidcConfig(input: OidcConfig): OidcConfig {
  const bad = (what: string) => new Error(`OIDC configuration: ${what}`);
  if (!input || typeof input !== 'object') throw bad('missing');
  // The issuer is an identifier, compared exactly; providers publish it with or without a trailing slash.
  if (!plainText(input.issuer, 2048) || !/^https:\/\/[^\s?#]+$/.test(input.issuer)) throw bad('issuer');
  if (!endpoint(input.authorizationEndpoint, true)) throw bad('authorizationEndpoint');
  if (!endpoint(input.tokenEndpoint, false)) throw bad('tokenEndpoint');
  if (!endpoint(input.jwksUri, false)) throw bad('jwksUri');
  if (!plainText(input.clientId, 255)) throw bad('clientId');
  if (!Array.isArray(input.algorithms) || !input.algorithms.length || new Set(input.algorithms).size !== input.algorithms.length || !input.algorithms.every(name => (OIDC_ALGORITHMS as readonly string[]).includes(name))) throw bad('algorithms');
  if (!exactOrigin(input.origin)) throw bad('origin');
  const scopes = input.scopes ?? ['openid'];
  if (!Array.isArray(scopes) || !scopes.includes('openid') || scopes.length > 8 || !scopes.every(scope => typeof scope === 'string' && /^[\x21\x23-\x5b\x5d-\x7e]{1,64}$/.test(scope))) throw bad('scopes');
  if (!bounded(input.sessionTtlMs, OIDC_LIMITS.maxSessionTtlMs)) throw bad('sessionTtlMs');
  const flowTtlMs = input.flowTtlMs ?? OIDC_LIMITS.maxFlowTtlMs, clockSkewMs = input.clockSkewMs ?? 30_000;
  if (!bounded(flowTtlMs, OIDC_LIMITS.maxFlowTtlMs)) throw bad('flowTtlMs');
  if (!(clockSkewMs === 0 || bounded(clockSkewMs, OIDC_LIMITS.maxClockSkewMs))) throw bad('clockSkewMs');
  const maxOutstandingAttempts = input.maxOutstandingAttempts ?? OIDC_LIMITS.maxOutstandingAttempts;
  if (!bounded(maxOutstandingAttempts, OIDC_LIMITS.maxOutstandingAttempts)) throw bad('maxOutstandingAttempts');
  return { issuer: input.issuer, authorizationEndpoint: input.authorizationEndpoint, tokenEndpoint: input.tokenEndpoint, jwksUri: input.jwksUri, clientId: input.clientId, algorithms: [...input.algorithms], origin: input.origin, scopes: [...scopes], sessionTtlMs: input.sessionTtlMs, flowTtlMs, clockSkewMs, maxOutstandingAttempts };
}

let cached: { source: string; value: OidcSettings | null } | null = null;
/** Reads the two settings from the host's environment. Absent or malformed is null, and is never an error page. */
export function oidcSettings(source: Record<string, unknown>): OidcSettings | null {
  const raw = source[OIDC_CONFIG_SETTING], secret = source[OIDC_CLIENT_SECRET_SETTING];
  if (typeof raw !== 'string' || !raw || raw.length > OIDC_LIMITS.maxSettingChars) return null;
  if (secret !== undefined && secret !== '' && !plainText(secret, 1024)) return null;
  const key = JSON.stringify([raw, secret ?? null]);
  if (cached?.source === key) return cached.value;
  let value: OidcSettings | null = null;
  try { value = { config: oidcConfig(JSON.parse(raw) as OidcConfig), clientSecret: typeof secret === 'string' && secret ? secret : null }; } catch { value = null; }
  cached = { source: key, value };
  return value;
}
