/**
 * New host side of the account link. A signed-in new identity opens a challenge, the same person approves it
 * in a signed-in Sites session, and the proof that comes back is redeemed once, in the session and browser
 * that opened the challenge. The result is a permanent row from (issuer, audience, subject) to one canonical
 * legacy account ID. No function here updates or deletes a mapping.
 */
import { changed, codeDigest, confirmationCode, constantTimeEqual, digest, failed, identityDigest, providerAllowed, randomToken, sameOriginPost, sessionBinding, storeGet, storeKey, targetById, TOKEN, KEY_PREFIX, LINK_LIMITS, type Failed, type IdentityLinkConfig, type LegacyAccount, type LinkStore, type RequestFacts, type VerifiedIdentity } from './contract';
import type { LegacyPorts } from './legacy-host';
import { verifyProof, type ProofVerificationKey } from './proof';

/**
 * What the new host's own (migrated) data says about accounts. Roles and student grants are read here, never
 * from the proof alone. `sites.ts` binds these to the same owner key and student workspace modules Sites uses.
 */
export type AccountDirectory = Pick<LegacyPorts, 'ownerId' | 'student' | 'studentGuard'>;

type Challenge = { v: 1; state: 'pending'; identity: string; binding: string; code: string; csrf: string; target: string; expiresAt: number };
export type LinkedAccount = { userId: string; role: LegacyAccount['role']; owner: string; linkedAt: number };
type Mapping = LinkedAccount & { v: 1; issuer: string; audience: string; subject: string; proofId: string; keyId: string; claim: string };

function usable(config: IdentityLinkConfig, identity: VerifiedIdentity, now: number) {
  const text = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= LINK_LIMITS.maxIdChars;
  return text(identity.issuer) && text(identity.audience) && text(identity.subject) && text(identity.sessionId) && providerAllowed(config, identity) && Number.isFinite(identity.expiresAt) && identity.expiresAt > now;
}
const legacyKey = async (identity: VerifiedIdentity, userId: string) => storeKey('legacy', await digest('legacy', identity.issuer, identity.audience, userId));

async function mappingFor(db: LinkStore, identity: Pick<VerifiedIdentity, 'issuer' | 'audience' | 'subject'>) {
  const value = await storeGet(db, storeKey('map', await identityDigest(identity)));
  if (!value) return null;
  const mapping = JSON.parse(value) as Mapping;
  // The stored triple must be the caller's exactly; the key digest alone is not the comparison.
  return mapping.v === 1 && mapping.issuer === identity.issuer && mapping.audience === identity.audience && mapping.subject === identity.subject ? mapping : null;
}

export type LinkStart = { challengeId: string; code: string; verifier: string; csrfToken: string; approveUrl: string; expiresAt: number };
/**
 * Opens a challenge. The caller shows `code` in this tab only, keeps `verifier` in an HttpOnly, Secure,
 * host-only cookie, puts `csrfToken` in the confirm form, and sends the browser to `approveUrl`.
 * The code, the verifier and the form token are never placed in an address.
 */
export async function beginLink(db: LinkStore, config: IdentityLinkConfig, input: { identity: VerifiedIdentity; targetId: string; request: RequestFacts }, now: number): Promise<({ ok: true } & LinkStart) | Failed> {
  const target = targetById(config, input.targetId);
  if (!target) return failed('not_configured');
  if (!sameOriginPost(input.request, target.origin)) return failed('request_rejected');
  if (!usable(config, input.identity, now)) return failed('identity_rejected');
  if (await mappingFor(db, input.identity)) return failed('already_linked');
  const challengeId = randomToken(), verifier = randomToken(), csrfToken = randomToken(), code = confirmationCode();
  const expiresAt = Math.min(now + config.challengeTtlMs, input.identity.expiresAt);
  const binding = await sessionBinding(input.identity, verifier);
  const challenge: Challenge = { v: 1, state: 'pending', identity: await identityDigest(input.identity), binding, code: await codeDigest(challengeId, code), csrf: await digest('csrf', csrfToken), target: target.id, expiresAt };
  await db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(storeKey('challenge', challengeId), JSON.stringify(challenge), now).run();
  // In the fragment, so the request to Sites, its logs and any referrer carry none of it.
  const approveUrl = `${config.legacyOrigin}${config.legacyApprovePath}#challenge=${challengeId}&target=${target.id}&binding=${binding}`;
  return { ok: true, challengeId, code, verifier, csrfToken, approveUrl, expiresAt };
}

/**
 * Redeems a proof. Signature, audience, expiry, session, browser, form token and code are checked first;
 * then one atomic batch consumes the challenge and the proof and writes the mapping, or writes nothing.
 * A challenge that reached the batch is spent whatever the outcome.
 */
export async function redeemLink(db: LinkStore, config: IdentityLinkConfig, keys: ReadonlyArray<ProofVerificationKey>, directory: AccountDirectory, input: { identity: VerifiedIdentity; targetId: string; verifier: unknown; csrfToken: unknown; proof: unknown; request: RequestFacts }, now: number): Promise<{ ok: true; account: LinkedAccount } | Failed> {
  const target = targetById(config, input.targetId);
  if (!target) return failed('not_configured');
  if (!sameOriginPost(input.request, target.origin)) return failed('request_rejected');
  if (!usable(config, input.identity, now)) return failed('identity_rejected');
  if (typeof input.verifier !== 'string' || !TOKEN.test(input.verifier) || typeof input.csrfToken !== 'string' || !TOKEN.test(input.csrfToken)) return failed('wrong_session');
  const verified = await verifyProof(config, keys, target, input.proof, now);
  if (!verified.ok) return verified;
  const { claims } = verified, { account } = claims;

  const challengeKey = storeKey('challenge', claims.challengeId);
  const pending = await storeGet(db, challengeKey);
  if (!pending) return failed('replayed');
  const challenge = JSON.parse(pending) as Challenge;
  if (challenge.v !== 1 || challenge.state !== 'pending') return failed('replayed');
  if (challenge.expiresAt <= now) return failed('expired');
  if (challenge.target !== target.id) return failed('wrong_audience');
  // The proof must be for the challenge this identity, this session and this browser opened.
  const identity = await identityDigest(input.identity), binding = await sessionBinding(input.identity, input.verifier);
  const mine = [constantTimeEqual(challenge.identity, identity), constantTimeEqual(challenge.binding, binding), constantTimeEqual(claims.binding, binding), constantTimeEqual(challenge.csrf, await digest('csrf', input.csrfToken))];
  if (mine.includes(false)) return failed('wrong_session');

  const claim = randomToken();
  const spent = (state: string) => JSON.stringify({ v: 1, state, claim, expiresAt: challenge.expiresAt });
  if (!constantTimeEqual(challenge.code, claims.code)) {
    // One guess per challenge: the session that opened it starts again with a new code.
    await db.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(spent('failed'), now, challengeKey, pending).run();
    return failed('code_mismatch');
  }

  // The role is what this host's own data says about the canonical ID. The proof cannot grant one.
  const owner = await directory.ownerId();
  if (!owner || owner !== account.owner) return failed('owner_mismatch');
  let fence = { sql: " AND (SELECT value FROM keys WHERE key='owner')=?", bindings: [account.owner] as unknown[] };
  if (account.role === 'owner') {
    if (account.userId !== owner) return failed('owner_mismatch');
  } else {
    if (account.userId === owner) return failed('owner_mismatch');
    // The student must hold a current grant in this host's workspace, and it must be the grant Sites vouched for:
    // same actor, owner, scope and generation. A null generation is the legacy "never revoked" grant on both sides.
    const workspace = await directory.student(account.userId);
    if (workspace.mode === 'ordinary') return failed('owner_mismatch');
    if (workspace.mode !== 'student') return failed('not_linkable');
    const { grant } = workspace;
    if (grant.actor !== account.userId || grant.owner !== owner) return failed('owner_mismatch');
    if (grant.scope !== account.scope || grant.generation !== account.generation) return failed('account_changed');
    // Same owner, enrollment and generation at write time, in the batch that writes the mapping.
    fence = directory.studentGuard(grant);
  }

  const consumed = spent('consumed'), proofKey = storeKey('proof', claims.proofId), mapKey = storeKey('map', identity), accountKey = await legacyKey(input.identity, account.userId);
  const mapping: Mapping = { v: 1, issuer: input.identity.issuer, audience: input.identity.audience, subject: input.identity.subject, userId: account.userId, role: account.role, owner: account.owner, linkedAt: now, proofId: claims.proofId, keyId: claims.keyId, claim };
  const mapValue = JSON.stringify(mapping), won = '(SELECT value FROM keys WHERE key=?)=?';
  const [consume, , map, reverse] = await db.batch([
    db.prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)>? AND NOT EXISTS (SELECT 1 FROM keys WHERE key=?)").bind(consumed, now, challengeKey, pending, now, proofKey),
    db.prepare(`INSERT OR IGNORE INTO keys (key,value,updated_at) SELECT ?,?,? WHERE ${won}`).bind(proofKey, JSON.stringify({ v: 1, claim, expiresAt: claims.expiresAt }), now, challengeKey, consumed),
    db.prepare(`INSERT OR IGNORE INTO keys (key,value,updated_at) SELECT ?,?,? WHERE ${won} AND NOT EXISTS (SELECT 1 FROM keys WHERE key=?)${fence.sql}`).bind(mapKey, mapValue, now, challengeKey, consumed, accountKey, ...fence.bindings),
    db.prepare(`INSERT OR IGNORE INTO keys (key,value,updated_at) SELECT ?,?,? WHERE ${won}`).bind(accountKey, identity, now, mapKey, mapValue),
  ]);
  if (!changed(consume)) return failed('replayed');
  if (!changed(map) || !changed(reverse)) {
    // The reverse row is written only beside its mapping row, so a failure leaves neither.
    const existing = await mappingFor(db, input.identity);
    if (existing) return failed(existing.userId === account.userId ? 'already_linked' : 'conflict');
    return failed(await storeGet(db, accountKey) ? 'conflict' : 'account_changed');
  }
  return { ok: true, account: { userId: account.userId, role: account.role, owner: account.owner, linkedAt: now } };
}

/**
 * The canonical legacy account for a verified identity, or null. The caller uses `userId` as the account ID
 * and runs the existing owner and student checks on it; `role` and `owner` record what was true at link time.
 */
export async function resolveLinkedAccount(db: LinkStore, config: IdentityLinkConfig, identity: VerifiedIdentity, now: number): Promise<LinkedAccount | null> {
  if (!usable(config, identity, now)) return null;
  const mapping = await mappingFor(db, identity);
  if (!mapping) return null;
  // Both directions must agree, so a row written outside this flow does not resolve.
  if (await storeGet(db, await legacyKey(identity, mapping.userId)) !== await identityDigest(identity)) return null;
  return { userId: mapping.userId, role: mapping.role, owner: mapping.owner, linkedAt: mapping.linkedAt };
}

/** Removes expired challenges, form tokens and spent-proof markers. Mappings are never removed. */
export async function purgeExpired(db: LinkStore, now: number) {
  const expired = (kind: 'challenge' | 'ticket' | 'proof') => db.prepare("DELETE FROM keys WHERE key>=? AND key<? AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)<?").bind(`${KEY_PREFIX}${kind}:`, `${KEY_PREFIX}${kind};`, now - LINK_LIMITS.maxClockSkewMs);
  // A Sites issuance marker outlives any challenge it could belong to before it is removed.
  const issued = db.prepare("DELETE FROM keys WHERE key>=? AND key<? AND CAST(json_extract(value,'$.at') AS INTEGER)<?").bind(`${KEY_PREFIX}issued:`, `${KEY_PREFIX}issued;`, now - 24 * 3600_000);
  await db.batch([expired('challenge'), expired('ticket'), expired('proof'), issued]);
}
