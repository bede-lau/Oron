/**
 * The new host's own session. The browser holds an opaque random ID in a host-only cookie; everything else is
 * a row in the host's store, so a session can be ended on the server: sign-out deletes the row, and
 * `revokeSubjectSessions` ends every session of one provider account. No token from the provider is kept.
 * Rows use the normal storage contract (`keys` table) under `host-session:`.
 */
import { changed, constantTimeEqual, digest, identityDigest, randomToken, storeGet, TOKEN, type LinkStore, type VerifiedIdentity } from '../identity-link/contract';
import { OIDC_LIMITS, type OidcConfig } from './config';

export const SESSION_COOKIE = '__Host-oron-session';
export const SESSION_PREFIX = 'host-session:';
const sessionKey = (id: string) => `${SESSION_PREFIX}id:${id}`;
const subjectKey = (id: string) => `${SESSION_PREFIX}subject:${id}`;
type SessionRow = { v: 1; issuer: string; audience: string; subject: string; generation: string | null; createdAt: number; expiresAt: number };

/** `__Host-` makes the cookie Secure, host-only and Path=/. Lax: it must arrive on the navigation back from the provider and from Sites. */
export const sessionCookie = (value: string, maxAgeSeconds: number) => `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
/** The single value of a cookie. A name sent twice is treated as absent. */
export function cookieValue(header: string | null, name: string) {
  const values = (header ?? '').split(';').map(part => part.trim()).filter(part => part.startsWith(`${name}=`)).map(part => part.slice(name.length + 1));
  return values.length === 1 ? values[0] : null;
}
/** The stored ID is a digest of the cookie value, so a copy of the store cannot be replayed as a cookie. */
const sessionIdOf = (secret: string) => digest('host-session', secret);

/** Creates a session for an identity the callback has just verified. Returns the cookie value, once. */
export async function createSession(db: LinkStore, config: OidcConfig, identity: Pick<VerifiedIdentity, 'issuer' | 'audience' | 'subject'>, tokenExpiresAt: number, now: number) {
  // The earliest of the configured life, the hard cap and the ID token's own expiry.
  const secret = randomToken(), id = await sessionIdOf(secret), expiresAt = Math.min(now + Math.min(config.sessionTtlMs, OIDC_LIMITS.maxSessionTtlMs), tokenExpiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
  await purgeExpiredSessions(db, now);
  const generation = await storeGet(db, subjectKey(await identityDigest(identity)));
  const row: SessionRow = { v: 1, issuer: identity.issuer, audience: identity.audience, subject: identity.subject, generation, createdAt: now, expiresAt };
  const written = await db.prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(sessionKey(id), JSON.stringify(row), now).run();
  return changed(written) ? { secret, sessionId: id, expiresAt } : null;
}

/**
 * The verified identity behind a request's cookie, or null. `sessionId` is stable for one sign-in and differs
 * between sign-ins, which is what the account link binds a challenge to. A session made under another issuer
 * or client (a changed configuration) is not accepted.
 */
export async function verifySession(db: LinkStore, config: OidcConfig, cookieHeader: string | null, now: number): Promise<VerifiedIdentity | null> {
  const secret = cookieValue(cookieHeader, SESSION_COOKIE);
  if (!secret || !TOKEN.test(secret)) return null;
  const id = await sessionIdOf(secret), stored = await storeGet(db, sessionKey(id));
  if (!stored) return null;
  let row: SessionRow;
  try { row = JSON.parse(stored) as SessionRow; } catch { return null; }
  if (row.v !== 1 || typeof row.expiresAt !== 'number' || typeof row.createdAt !== 'number' || row.expiresAt <= now || row.expiresAt - row.createdAt > OIDC_LIMITS.maxSessionTtlMs) return null;
  if (!constantTimeEqual(row.issuer, config.issuer) || !constantTimeEqual(row.audience, config.clientId) || typeof row.subject !== 'string' || !row.subject) return null;
  const identity = { issuer: row.issuer, audience: row.audience, subject: row.subject };
  // Ending all sessions of an account changes this value; a session made before the change no longer matches.
  if (await storeGet(db, subjectKey(await identityDigest(identity))) !== row.generation) return null;
  return { ...identity, sessionId: id, expiresAt: row.expiresAt };
}

/** Sign-out: ends the one session this cookie names. True when a session was ended. */
export async function endSession(db: LinkStore, cookieHeader: string | null) {
  const secret = cookieValue(cookieHeader, SESSION_COOKIE);
  if (!secret || !TOKEN.test(secret)) return false;
  return changed(await db.prepare('DELETE FROM keys WHERE key=?').bind(sessionKey(await sessionIdOf(secret))).run());
}

/** Operator action: ends every session of one provider account, on every device, at once. */
export async function revokeSubjectSessions(db: LinkStore, identity: Pick<VerifiedIdentity, 'issuer' | 'audience' | 'subject'>, now: number) {
  await db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at').bind(subjectKey(await identityDigest(identity)), randomToken(), now).run();
}

/** Removes up to `limit` sessions past their expiry. Called whenever a session is created; an expired row is refused even if it is still there. */
export async function purgeExpiredSessions(db: LinkStore, now: number, limit: number = OIDC_LIMITS.purgeBatch) {
  const result = await db.prepare("DELETE FROM keys WHERE key IN (SELECT key FROM keys WHERE key>=? AND key<? AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)<=? LIMIT ?)").bind(`${SESSION_PREFIX}id:`, `${SESSION_PREFIX}id:\uffff`, now, limit).run();
  return Number(result.meta?.changes ?? 0);
}
