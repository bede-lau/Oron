/**
 * The disposable link proof: a compact EdDSA (Ed25519) signature made on Sites and verified offline on the
 * new host with a public key. The two hosts share no secret and make no call to each other.
 * The proof carries the canonical legacy account ID and never an email address.
 */
import { SignJWT, decodeProtectedHeader, errors, jwtVerify } from 'jose';
import { LINK_LIMITS, TOKEN, type IdentityLinkConfig, type LegacyAccount, type LinkFailure, type LinkTarget } from './contract';

export const PROOF_TYPE = 'oron-identity-link-proof+jwt';
const ALGORITHM = 'EdDSA';
const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** The private key stays where its custodian holds it; this module only ever sees a non-extractable handle. */
export type ProofSigner = { keyId: string; key: CryptoKey };
/**
 * One published public key. `notBefore` and `notAfter` bound the signed issue time, which is enough for an
 * ordinary rotation: a proof issued before `notAfter` still finishes within its own short life. They are not
 * enough for an exposed key, because whoever holds the key chooses the issue time. `revoked` refuses every
 * proof under the key whatever it claims; removing the key from the list does the same.
 */
export type ProofVerificationKey = { keyId: string; key: CryptoKey; notBefore: number; notAfter: number; revoked?: boolean };

export type ProofClaims = {
  proofId: string;
  challengeId: string;
  binding: string;
  code: string;
  account: LegacyAccount;
  issuedAt: number;
  expiresAt: number;
  keyId: string;
};

export async function signProof(config: IdentityLinkConfig, signer: ProofSigner, target: LinkTarget, input: Pick<ProofClaims, 'proofId' | 'challengeId' | 'binding' | 'code' | 'account'>, now: number) {
  if (!KEY_ID.test(signer.keyId) || signer.key.type !== 'private' || signer.key.extractable) throw new Error('The link signing key is not usable.');
  const issuedAt = Math.floor(now / 1000);
  const { account } = input;
  return new SignJWT({ v: 1, challenge: input.challengeId, binding: input.binding, code: input.code, role: account.role, owner: account.owner, ...(account.role === 'student' ? { scope: account.scope, generation: account.generation } : {}) })
    .setProtectedHeader({ alg: ALGORITHM, typ: PROOF_TYPE, kid: signer.keyId })
    .setIssuer(config.proofIssuer).setAudience(target.audience).setSubject(account.userId).setJti(input.proofId)
    .setIssuedAt(issuedAt).setExpirationTime(issuedAt + Math.ceil(config.proofTtlMs / 1000))
    .sign(signer.key);
}

const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= LINK_LIMITS.maxIdChars;

export async function verifyProof(config: IdentityLinkConfig, keys: ReadonlyArray<ProofVerificationKey>, target: LinkTarget, proof: unknown, now: number): Promise<{ ok: true; claims: ProofClaims } | { ok: false; reason: LinkFailure }> {
  const invalid = { ok: false as const, reason: 'invalid_proof' as const };
  if (typeof proof !== 'string' || !proof || proof.length > LINK_LIMITS.maxProofChars) return invalid;
  let keyId: unknown;
  try { keyId = decodeProtectedHeader(proof).kid; } catch { return invalid; }
  const matches = keys.filter(candidate => candidate.keyId === keyId);
  const key = matches.length === 1 ? matches[0] : null;
  if (!key || key.key.type !== 'public' || key.revoked !== undefined && key.revoked !== false) return invalid;
  let payload;
  try {
    ({ payload } = await jwtVerify(proof, key.key, { algorithms: [ALGORITHM], typ: PROOF_TYPE, issuer: config.proofIssuer, audience: target.audience, currentDate: new Date(now), clockTolerance: Math.floor(config.clockSkewMs / 1000), requiredClaims: ['iss', 'aud', 'sub', 'jti', 'iat', 'exp'] }));
  } catch (error) {
    if (error instanceof errors.JWTExpired) return { ok: false, reason: 'expired' };
    if (error instanceof errors.JWTClaimValidationFailed && error.claim === 'aud') return { ok: false, reason: 'wrong_audience' };
    return invalid;
  }
  const { sub, jti, iat, exp, aud, v, challenge, binding, code, role, owner, scope, generation } = payload;
  // One audience exactly: a proof that also names another audience is not a proof for this one.
  if (typeof aud !== 'string') return { ok: false, reason: 'wrong_audience' };
  if (v !== 1 || typeof iat !== 'number' || typeof exp !== 'number') return invalid;
  const issuedAt = iat * 1000, expiresAt = exp * 1000;
  if (expiresAt <= issuedAt || expiresAt - issuedAt > config.proofTtlMs + 1000 || issuedAt > now + config.clockSkewMs) return invalid;
  if (issuedAt < key.notBefore || issuedAt >= key.notAfter) return invalid;
  if (![jti, challenge, binding, code].every(value => typeof value === 'string' && TOKEN.test(value))) return invalid;
  if (!text(sub) || !text(owner)) return invalid;
  let account: LegacyAccount;
  if (role === 'owner') {
    if (owner !== sub || scope !== undefined || generation !== undefined) return invalid;
    account = { role, userId: sub, owner };
  } else if (role === 'student') {
    if (owner === sub || !text(scope) || !(generation === null || text(generation))) return invalid;
    account = { role, userId: sub, owner, scope, generation };
  } else return invalid;
  return { ok: true, claims: { proofId: jti as string, challengeId: challenge as string, binding: binding as string, code: code as string, account, issuedAt, expiresAt, keyId: key.keyId } };
}
