/**
 * Account link contract for the host migration. A new host identity, verified independently as
 * (issuer, audience, subject), is mapped to one exact existing Oron account ID. The legacy account comes only
 * from the authenticated Sites context and current enrollment. Nothing here reads an email address or a
 * request header that names an account.
 *
 * Storage is the normal D1 contract (`keys` table, atomic `batch`, `meta.changes`). Every row this feature
 * writes is under the `identity-link:` key prefix.
 */

/** An identity the new host has already verified server side (signature, issuer, audience, expiry). */
export type VerifiedIdentity = {
  issuer: string;
  /** The provider audience or client ID the session was issued to. */
  audience: string;
  subject: string;
  /** The provider or host session this request belongs to. It is only hashed, never stored. */
  sessionId: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
};

/** A legacy Oron account, derived on Sites. `userId` is the canonical owner or student ID. */
export type LegacyAccount =
  | { role: 'owner'; userId: string; owner: string }
  | { role: 'student'; userId: string; owner: string; scope: string; generation: string | null };

export type LinkTarget = {
  id: string;
  /** The proof audience: the new host's link endpoint identity. A proof for one target is void at another. */
  audience: string;
  origin: string;
  /** The page on the new host that receives the proof in its URL fragment. */
  returnPath: string;
};

export type IdentityLinkConfig = {
  /** The `iss` of every proof. It names the Sites deployment that derived the legacy account. */
  proofIssuer: string;
  legacyOrigin: string;
  legacyApprovePath: string;
  /** Registered independent providers. An identity from any other (issuer, audience) is refused. */
  providers: ReadonlyArray<{ issuer: string; audience: string }>;
  targets: ReadonlyArray<LinkTarget>;
  challengeTtlMs: number;
  proofTtlMs: number;
  clockSkewMs: number;
};

export const LINK_LIMITS = { maxChallengeTtlMs: 10 * 60_000, maxProofTtlMs: 5 * 60_000, maxClockSkewMs: 60_000, maxProofChars: 2048, maxIdChars: 512 } as const;
export const KEY_PREFIX = 'identity-link:';
export const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const TARGET_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PATH = /^\/[A-Za-z0-9/_-]{0,200}$/;

export type LinkFailure =
  | 'not_configured' | 'request_rejected' | 'identity_rejected' | 'not_signed_in' | 'not_linkable'
  | 'invalid_request' | 'invalid_proof' | 'expired' | 'wrong_audience' | 'wrong_session' | 'code_mismatch'
  | 'replayed' | 'account_changed' | 'owner_mismatch' | 'conflict' | 'already_linked';
export type Failed = { ok: false; reason: LinkFailure };
export const failed = (reason: LinkFailure): Failed => ({ ok: false, reason });

function exactOrigin(value: string) {
  try {
    const url = new URL(value);
    // No wildcard, credentials, path or non-ASCII host: the origin is compared as an exact string.
    return url.protocol === 'https:' && url.origin === value && /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(url.hostname);
  } catch { return false; }
}
const bounded = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= LINK_LIMITS.maxIdChars;

/** Throws on a configuration that would weaken the flow. A host with no valid configuration has no link feature. */
export function identityLinkConfig(input: IdentityLinkConfig): IdentityLinkConfig {
  const bad = (what: string): never => { throw new Error(`Identity link configuration: ${what}.`); };
  if (!bounded(input.proofIssuer)) bad('proof issuer is missing');
  if (!exactOrigin(input.legacyOrigin)) bad('legacy origin must be an exact https origin');
  if (!PATH.test(input.legacyApprovePath) || input.legacyApprovePath.includes('//')) bad('legacy approve path is not a plain path');
  if (!input.providers.length || !input.providers.every(p => bounded(p.issuer) && bounded(p.audience))) bad('providers are missing');
  if (!input.targets.length) bad('targets are missing');
  const ids = new Set<string>(), audiences = new Set<string>();
  for (const target of input.targets) {
    if (!TARGET_ID.test(target.id) || !bounded(target.audience) || !exactOrigin(target.origin) || !PATH.test(target.returnPath) || target.returnPath.includes('//')) bad('a target is not exact');
    if (target.origin === input.legacyOrigin) bad('a target must not be the legacy origin');
    if (ids.has(target.id) || audiences.has(target.audience)) bad('targets must be unique');
    ids.add(target.id); audiences.add(target.audience);
  }
  const ttl = (value: number, max: number) => Number.isSafeInteger(value) && value > 0 && value <= max;
  if (!ttl(input.challengeTtlMs, LINK_LIMITS.maxChallengeTtlMs) || !ttl(input.proofTtlMs, LINK_LIMITS.maxProofTtlMs)) bad('lifetimes are out of range');
  if (!Number.isSafeInteger(input.clockSkewMs) || input.clockSkewMs < 0 || input.clockSkewMs > LINK_LIMITS.maxClockSkewMs) bad('clock skew is out of range');
  return Object.freeze({ ...input, providers: Object.freeze(input.providers.map(p => Object.freeze({ ...p }))), targets: Object.freeze(input.targets.map(t => Object.freeze({ ...t }))) });
}

export const targetById = (config: IdentityLinkConfig, id: unknown) => config.targets.find(target => target.id === id) ?? null;
export const providerAllowed = (config: IdentityLinkConfig, identity: Pick<VerifiedIdentity, 'issuer' | 'audience'>) =>
  config.providers.some(p => p.issuer === identity.issuer && p.audience === identity.audience);

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
/** A 256-bit random token, base64url. */
export function randomToken() { return base64url(crypto.getRandomValues(new Uint8Array(32))); }
/** Domain-separated SHA-256 over a JSON array, base64url. Parts are never concatenated, so they cannot be shifted. */
export async function digest(domain: string, ...parts: Array<string | null>) {
  const bytes = new TextEncoder().encode(JSON.stringify(['oron-identity-link-v1', domain, ...parts]));
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}
export function constantTimeEqual(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Eight characters from a 32-letter alphabet with no look-alikes (40 bits). 256 is a multiple of 32, so there is no bias. */
export function confirmationCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => CODE_ALPHABET[byte % 32]).join('');
}
export function normalizeCode(value: unknown) {
  if (typeof value !== 'string' || value.length > 32) return null;
  const code = value.toUpperCase().replace(/[\s-]/g, '');
  return /^[A-HJ-NP-Z2-9]{8}$/.test(code) ? code : null;
}

export const identityDigest = (identity: Pick<VerifiedIdentity, 'issuer' | 'audience' | 'subject'>) => digest('identity', identity.issuer, identity.audience, identity.subject);
export const codeDigest = (challengeId: string, code: string) => digest('code', challengeId, code);
/** What a proof is bound to on the new host: the exact identity, its session, and this browser's verifier. */
export async function sessionBinding(identity: VerifiedIdentity, verifier: string) {
  return digest('binding', await identityDigest(identity), await digest('session', identity.sessionId), await digest('verifier', verifier));
}

export type RequestFacts = { method: string; origin: string | null; secFetchSite: string | null };
export const requestFacts = (request: Request): RequestFacts => ({ method: request.method, origin: request.headers.get('origin'), secFetchSite: request.headers.get('sec-fetch-site') });
/** A state change must be a POST that names exactly this origin. A missing Origin is refused, not assumed. */
export function sameOriginPost(facts: RequestFacts, origin: string) {
  return facts.method === 'POST' && facts.origin === origin && (facts.secFetchSite === null || facts.secFetchSite === 'same-origin');
}

/** The slice of the D1 contract this feature uses. */
export type LinkStore = Pick<D1Database, 'prepare' | 'batch'>;
export const storeKey = (kind: 'challenge' | 'ticket' | 'issued' | 'proof' | 'map' | 'legacy', id: string) => `${KEY_PREFIX}${kind}:${id}`;
export async function storeGet(db: LinkStore, key: string) {
  return (await db.prepare('SELECT value FROM keys WHERE key=?').bind(key).first<{ value: string }>())?.value ?? null;
}
export const changed = (result: { meta?: { changes?: number } } | undefined) => Number(result?.meta?.changes) === 1;
