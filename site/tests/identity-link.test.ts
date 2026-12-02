/**
 * Account link across hosts. Two in-memory databases stand for the Sites store and the new host store, the
 * Sites side runs through the real identity, owner and enrollment modules, and the provider, its sessions,
 * the accounts and the signing keys are all synthetic. Nothing here reaches a network.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { SignJWT } from 'jose';

type Slots = { __oronIdentityLinkEnv: Record<string, unknown>; __oronIdentityLinkHeaders: Headers };
const slots = globalThis as unknown as Slots;
slots.__oronIdentityLinkEnv = {};
slots.__oronIdentityLinkHeaders = new Headers();
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=new Proxy({},{get:(_,name)=>globalThis.__oronIdentityLinkEnv[name]});export const waitUntil=()=>{};', shortCircuit: true };
  if (specifier === 'next/headers') return { url: 'data:text/javascript,export const headers=async()=>globalThis.__oronIdentityLinkHeaders;', shortCircuit: true };
  return nextResolve(specifier, context);
} });

const { createFixtureD1 } = await import('../lib/host/vercel/fixture-d1');
const { FIXTURE_SCHEMA } = await import('../lib/host/vercel/fixture-schema');
const { identityLinkConfig, requestFacts } = await import('../lib/host/identity-link/contract');
const { approveLink, deriveLegacyAccount, prepareApproval } = await import('../lib/host/identity-link/legacy-host');
const { beginLink, purgeExpired, redeemLink, resolveLinkedAccount } = await import('../lib/host/identity-link/new-host');
const { PROOF_TYPE } = await import('../lib/host/identity-link/proof');
const { sitesLegacyPorts, storeAccountDirectory } = await import('../lib/host/identity-link/sites');
const { studentWorkspaceScope, updateStudentAccess } = await import('../lib/oron/student-workspace');
type VerifiedIdentity = import('../lib/host/identity-link/contract').VerifiedIdentity;
type AccountDirectory = import('../lib/host/identity-link/new-host').AccountDirectory;
type LinkStart = import('../lib/host/identity-link/new-host').LinkStart;
type ProofSigner = import('../lib/host/identity-link/proof').ProofSigner;
type ProofVerificationKey = import('../lib/host/identity-link/proof').ProofVerificationKey;

const SITES = 'https://oron-sites.example.test', NEW = 'https://oron-new.example.test', OTHER = 'https://oron-other.example.test';
const OWNER = 'synthetic-sites-owner', STUDENT = 'synthetic-sites-student', STUDENT_2 = 'synthetic-sites-student-2', STRANGER = 'synthetic-sites-stranger', OTHER_OWNER = 'synthetic-other-owner';
const PROVIDER = { issuer: 'https://issuer.synthetic.invalid', audience: 'synthetic-oron-client' };
const T0 = Date.UTC(2026, 11, 2, 9, 0, 0);
const config = identityLinkConfig({
  proofIssuer: `${SITES}/identity-link`, legacyOrigin: SITES, legacyApprovePath: '/account-link/approve', providers: [PROVIDER],
  targets: [{ id: 'new-host', audience: `${NEW}/identity-link`, origin: NEW, returnPath: '/account-link/return' }, { id: 'other-host', audience: `${OTHER}/identity-link`, origin: OTHER, returnPath: '/account-link/return' }],
  challengeTtlMs: 600_000, proofTtlMs: 120_000, clockSkewMs: 5_000,
});

async function keyPair(keyId: string, notBefore = T0 - 3600_000, notAfter = T0 + 3600_000) {
  const pair = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair;
  return { signer: { keyId, key: pair.privateKey } as ProofSigner, verification: { keyId, key: pair.publicKey, notBefore, notAfter } as ProofVerificationKey };
}
const current = await keyPair('synthetic-2026-12');

type World = { sites: D1Database; next: D1Database; enrolled: Set<string>; sitesEnrolled: string[] };
function database(owner: string) {
  return createFixtureD1(FIXTURE_SCHEMA, db => { db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").run(owner, T0); });
}
function world(): World {
  const created = { sites: database(OWNER), next: database(OWNER), enrolled: new Set([STUDENT, STUDENT_2]), sitesEnrolled: [STUDENT, STUDENT_2] };
  onSites(created);
  return created;
}
/** The deployment the next call into the real Oron modules runs in: its store and its enrollment list. */
function deployment(db: D1Database, participants: string[]) {
  slots.__oronIdentityLinkEnv = { DB: db, STUDENT_JOURNAL_PARTICIPANTS: JSON.stringify(participants) };
}
const onSites = (w: World) => deployment(w.sites, w.sitesEnrolled);
const onNewHost = (w: World) => deployment(w.next, [...w.enrolled]);
/** The platform-injected identity of the Sites session the next call belongs to. */
function sitesSession(userId: string | null) {
  slots.__oronIdentityLinkHeaders = userId ? new Headers({ 'oai-authenticated-user-id': userId, 'oai-authenticated-user-email': `${userId}@sites.invalid` }) : new Headers();
}
/** A session the synthetic provider issued and the new host verified. */
const providerSession = (subject: string, sessionId = `session-of-${subject}`): VerifiedIdentity => ({ ...PROVIDER, subject, sessionId, expiresAt: T0 + 3600_000 });
const post = (origin: string, headers: Record<string, string> = {}) => requestFacts(new Request(`${origin}/account-link`, { method: 'POST', headers: { origin, 'sec-fetch-site': 'same-origin', ...headers } }));
/** The new host's real account directory, reading the new host's store and enrollment. */
const directory = (w: World): AccountDirectory => ({
  ownerId: () => { onNewHost(w); return storeAccountDirectory.ownerId(); },
  student: actor => { onNewHost(w); return storeAccountDirectory.student(actor); },
  studentGuard: grant => { onNewHost(w); return storeAccountDirectory.studentGuard(grant); },
});

async function begin(w: World, identity: VerifiedIdentity, targetId = 'new-host', now = T0) {
  const started = await beginLink(w.next, config, { identity, targetId, request: post(targetId === 'new-host' ? NEW : OTHER) }, now);
  assert.equal(started.ok, true);
  return started as { ok: true } & LinkStart;
}
const requestOf = (started: LinkStart) => {
  const url = new URL(started.approveUrl), params = new URLSearchParams(url.hash.slice(1));
  assert.equal(url.search, '');
  return { challengeId: params.get('challenge'), targetId: params.get('target'), binding: params.get('binding') };
};
async function ticket(w: World, userId: string | null, started: LinkStart, now = T0) {
  onSites(w);
  sitesSession(userId);
  return prepareApproval(w.sites, config, sitesLegacyPorts, requestOf(started), now);
}
async function approve(w: World, userId: string | null, started: LinkStart, options: { code?: string; now?: number; signer?: ProofSigner } = {}) {
  const prepared = await ticket(w, userId, started, options.now ?? T0);
  if (!prepared.ok) return prepared;
  return approveLink(w.sites, config, options.signer ?? current.signer, sitesLegacyPorts, { csrfToken: prepared.csrfToken, code: options.code ?? started.code, request: post(SITES) }, options.now ?? T0);
}
async function proofFor(w: World, userId: string, started: LinkStart, options: Parameters<typeof approve>[3] = {}) {
  const approved = await approve(w, userId, started, options);
  assert.equal(approved.ok, true);
  return (approved as { proof: string }).proof;
}
function redeem(w: World, identity: VerifiedIdentity, started: LinkStart, proof: string, change: { verifier?: string; csrfToken?: string; targetId?: string; now?: number; keys?: ProofVerificationKey[]; request?: ReturnType<typeof post>; directory?: AccountDirectory } = {}) {
  return redeemLink(w.next, config, change.keys ?? [current.verification], change.directory ?? directory(w), { identity, targetId: change.targetId ?? 'new-host', verifier: change.verifier ?? started.verifier, csrfToken: change.csrfToken ?? started.csrfToken, proof, request: change.request ?? post(NEW) }, change.now ?? T0 + 1000);
}
const reason = (result: { ok: boolean; reason?: string }) => result.ok ? 'ok' : result.reason;
const rows = async (db: D1Database, prefix: string) => (await db.prepare('SELECT key,value FROM keys WHERE key>=? AND key<? ORDER BY key').bind(prefix, `${prefix}\uffff`).all<{ key: string; value: string }>()).results;

test('two identities link to their exact owner and student IDs, and each resolves only to its own', async () => {
  const w = world(), ownerIdentity = providerSession('provider-subject-a'), studentIdentity = providerSession('provider-subject-b');
  assert.equal(await resolveLinkedAccount(w.next, config, ownerIdentity, T0), null);
  const ownerStart = await begin(w, ownerIdentity), studentStart = await begin(w, studentIdentity);
  const approved = await approve(w, OWNER, ownerStart);
  assert.equal(approved.ok && approved.returnUrl, `${NEW}/account-link/return#proof=${approved.ok && approved.proof}`);
  assert.deepEqual(await redeem(w, ownerIdentity, ownerStart, (approved as { proof: string }).proof), { ok: true, account: { userId: OWNER, role: 'owner', owner: OWNER, linkedAt: T0 + 1000 } });
  assert.equal(reason(await redeem(w, studentIdentity, studentStart, await proofFor(w, STUDENT, studentStart))), 'ok');

  assert.deepEqual(await resolveLinkedAccount(w.next, config, ownerIdentity, T0 + 5000), { userId: OWNER, role: 'owner', owner: OWNER, linkedAt: T0 + 1000 });
  assert.deepEqual(await resolveLinkedAccount(w.next, config, studentIdentity, T0 + 5000), { userId: STUDENT, role: 'student', owner: OWNER, linkedAt: T0 + 1000 });
  // The mapping is the exact triple: another subject, client or issuer, or an expired session, resolves to nothing.
  for (const other of [{ ...ownerIdentity, subject: 'provider-subject-c' }, { ...ownerIdentity, audience: 'another-client' }, { ...ownerIdentity, issuer: 'https://other-issuer.synthetic.invalid' }, { ...ownerIdentity, expiresAt: T0 }]) assert.equal(await resolveLinkedAccount(w.next, config, other, T0 + 5000), null);
  // No email address is stored on either host, and the canonical owner key is untouched.
  for (const db of [w.sites, w.next]) assert.equal((await rows(db, 'identity-link:')).some(row => /@|email/i.test(row.key + row.value)), false);
  assert.equal(await directory(w).ownerId(), OWNER);
});

test('a mapping is permanent: neither the identity nor the legacy account can be linked again', async () => {
  const w = world(), first = providerSession('provider-subject-a'), second = providerSession('provider-subject-b');
  const firstStart = await begin(w, first), raced = await begin(w, first), secondStart = await begin(w, second);
  assert.equal(reason(await redeem(w, first, firstStart, await proofFor(w, OWNER, firstStart))), 'ok');
  const before = await rows(w.next, 'identity-link:map:');
  // The linked identity cannot open a new challenge, and a challenge it opened earlier cannot move it to a student.
  assert.equal(reason(await beginLink(w.next, config, { identity: first, targetId: 'new-host', request: post(NEW) }, T0 + 2000)), 'already_linked');
  assert.equal(reason(await redeem(w, first, raced, await proofFor(w, STUDENT, raced))), 'conflict');
  // A second identity cannot take the owner account, even with a genuine owner approval.
  assert.equal(reason(await redeem(w, second, secondStart, await proofFor(w, OWNER, secondStart))), 'conflict');
  assert.equal(await resolveLinkedAccount(w.next, config, second, T0 + 5000), null);
  assert.deepEqual(await rows(w.next, 'identity-link:map:'), before);
  assert.equal((await resolveLinkedAccount(w.next, config, first, T0 + 5000))?.userId, OWNER);
});

test('replay: a proof, a challenge and an approval form are each spent once', async () => {
  const w = world(), identity = providerSession('provider-subject-a'), started = await begin(w, identity);
  const prepared = await ticket(w, OWNER, started);
  assert.equal(prepared.ok, true);
  const form = { csrfToken: (prepared as { csrfToken: string }).csrfToken, code: started.code, request: post(SITES) };
  const approved = await approveLink(w.sites, config, current.signer, sitesLegacyPorts, form, T0);
  assert.equal(approved.ok, true);
  assert.equal(reason(await approveLink(w.sites, config, current.signer, sitesLegacyPorts, form, T0)), 'replayed');
  // No second proof for the same challenge, from this account or another.
  assert.equal(reason(await ticket(w, OWNER, started)), 'replayed');
  assert.equal(reason(await ticket(w, STUDENT, started)), 'replayed');
  const proof = (approved as { proof: string }).proof;
  assert.equal(reason(await redeem(w, identity, started, proof)), 'ok');
  assert.equal(reason(await redeem(w, identity, started, proof)), 'replayed');
  assert.equal((await rows(w.next, 'identity-link:map:')).length, 1);
  assert.equal((await rows(w.next, 'identity-link:proof:')).length, 1);
});

test('concurrency: one winner for a proof, for a challenge and for a legacy account', async () => {
  const w = world(), identity = providerSession('provider-subject-a'), started = await begin(w, identity);
  // Owner and student both hold an approval form for one challenge and submit together.
  const ownerTicket = await ticket(w, OWNER, started), studentTicket = await ticket(w, STUDENT, started);
  assert.equal(ownerTicket.ok && studentTicket.ok, true);
  const submit = (userId: string, prepared: typeof ownerTicket) => {
    onSites(w);
    sitesSession(userId);
    return approveLink(w.sites, config, current.signer, { ...sitesLegacyPorts, userId: async () => userId }, { csrfToken: (prepared as { csrfToken: string }).csrfToken, code: started.code, request: post(SITES) }, T0);
  };
  const approvals = await Promise.all([submit(OWNER, ownerTicket), submit(STUDENT, studentTicket), submit(OWNER, ownerTicket)]);
  assert.deepEqual(approvals.map(reason).sort(), ['ok', 'replayed', 'replayed']);
  assert.equal((await rows(w.sites, 'identity-link:issued:')).length, 1);
  const proof = (approvals.find(result => result.ok) as { proof: string }).proof;

  const redemptions = await Promise.all(Array.from({ length: 8 }, () => redeem(w, identity, started, proof)));
  assert.deepEqual(redemptions.map(reason).sort(), ['ok', ...Array(7).fill('replayed')]);
  assert.equal((await rows(w.next, 'identity-link:map:')).length, 1);

  // Two new identities race for one student account with two genuine proofs.
  const a = providerSession('provider-subject-b'), b = providerSession('provider-subject-c');
  const aStart = await begin(w, a), bStart = await begin(w, b);
  const aProof = await proofFor(w, STUDENT_2, aStart), bProof = await proofFor(w, STUDENT_2, bStart);
  const race = await Promise.all([redeem(w, a, aStart, aProof), redeem(w, b, bStart, bProof)]);
  assert.deepEqual(race.map(reason).sort(), ['conflict', 'ok']);
  const linked = await Promise.all([a, b].map(candidate => resolveLinkedAccount(w.next, config, candidate, T0 + 5000)));
  assert.deepEqual(linked.map(account => account?.userId ?? null).sort(), [STUDENT_2, null].sort());
  assert.equal((await rows(w.next, 'identity-link:legacy:')).length, 2);
});

test('expiry: a late proof, a late challenge and a late approval form are refused', async () => {
  const w = world(), identity = providerSession('provider-subject-a');
  const started = await begin(w, identity), proof = await proofFor(w, OWNER, started);
  assert.equal(reason(await redeem(w, identity, started, proof, { now: T0 + 120_000 + 6_000 })), 'expired');
  // Still unspent inside its lifetime.
  assert.equal(reason(await redeem(w, identity, started, proof, { now: T0 + 60_000 })), 'ok');

  const late = providerSession('provider-subject-b'), lateStart = await begin(w, late);
  const lateProof = await proofFor(w, STUDENT, lateStart, { now: T0 + 590_000 });
  assert.equal(reason(await redeem(w, late, lateStart, lateProof, { now: T0 + 600_000 })), 'expired');

  const third = providerSession('provider-subject-c'), thirdStart = await begin(w, third);
  const prepared = await ticket(w, STUDENT_2, thirdStart);
  const stale = await approveLink(w.sites, config, current.signer, sitesLegacyPorts, { csrfToken: (prepared as { csrfToken: string }).csrfToken, code: thirdStart.code, request: post(SITES) }, T0 + 600_000);
  assert.equal(reason(stale), 'expired');
  // A session that has expired at the provider cannot open or finish a link.
  assert.equal(reason(await beginLink(w.next, config, { identity: { ...third, expiresAt: T0 }, targetId: 'new-host', request: post(NEW) }, T0)), 'identity_rejected');

  await purgeExpired(w.next, T0 + 24 * 3600_000);
  assert.equal((await rows(w.next, 'identity-link:challenge:')).length, 0);
  assert.equal((await resolveLinkedAccount(w.next, config, { ...identity, expiresAt: T0 + 48 * 3600_000 }, T0 + 24 * 3600_000))?.userId, OWNER);
});

test('wrong audience, wrong issuer and wrong key are refused before any state changes', async () => {
  const w = world(), identity = providerSession('provider-subject-a');
  // A proof approved for the other registered host is void here, including for an identical challenge row.
  const elsewhere = await begin(w, identity, 'other-host');
  const elsewhereProof = await proofFor(w, OWNER, elsewhere);
  assert.equal(reason(await redeem(w, identity, elsewhere, elsewhereProof)), 'wrong_audience');

  const started = await begin(w, identity), proof = await proofFor(w, OWNER, started);
  const unknown = await keyPair('synthetic-unknown'), retired = await keyPair('synthetic-2026-12', T0 - 7200_000, T0 - 60_000);
  assert.equal(reason(await redeem(w, identity, started, proof, { keys: [unknown.verification] })), 'invalid_proof');
  // Same key ID with other key material, and the right key outside its validity window.
  assert.equal(reason(await redeem(w, identity, started, proof, { keys: [retired.verification] })), 'invalid_proof');
  assert.equal(reason(await redeem(w, identity, started, proof, { keys: [{ ...current.verification, notAfter: T0 - 1 }] })), 'invalid_proof');
  assert.equal(reason(await redeem(w, identity, started, proof, { keys: [current.verification, current.verification] })), 'invalid_proof');

  const forge = (change: { issuer?: string; audience?: string | string[]; typ?: string; role?: string }) => new SignJWT({ v: 1, challenge: started.challengeId, binding: requestOf(started).binding, code: 'A'.repeat(43), role: change.role ?? 'owner', owner: OWNER })
    .setProtectedHeader({ alg: 'EdDSA', typ: change.typ ?? PROOF_TYPE, kid: current.signer.keyId }).setIssuer(change.issuer ?? config.proofIssuer).setAudience(change.audience ?? `${NEW}/identity-link`)
    .setSubject(OWNER).setJti('B'.repeat(43)).setIssuedAt(Math.floor(T0 / 1000)).setExpirationTime(Math.floor(T0 / 1000) + 60).sign(current.signer.key);
  assert.equal(reason(await redeem(w, identity, started, await forge({ audience: PROVIDER.audience }))), 'wrong_audience');
  assert.equal(reason(await redeem(w, identity, started, await forge({ audience: [`${NEW}/identity-link`, `${OTHER}/identity-link`] }))), 'wrong_audience');
  assert.equal(reason(await redeem(w, identity, started, await forge({ issuer: PROVIDER.issuer }))), 'invalid_proof');
  assert.equal(reason(await redeem(w, identity, started, await forge({ typ: 'JWT' }))), 'invalid_proof');
  assert.equal(reason(await redeem(w, identity, started, await forge({ role: 'admin' }))), 'invalid_proof');
  assert.equal(reason(await redeem(w, identity, started, `${proof.slice(0, -4)}AAAA`)), 'invalid_proof');
  // An identity from an unregistered provider or client cannot start or finish.
  assert.equal(reason(await redeem(w, { ...identity, audience: 'unregistered-client' }, started, proof)), 'identity_rejected');
  // None of that spent the challenge.
  assert.equal(reason(await redeem(w, identity, started, proof)), 'ok');
});

test('swapped tabs: a proof finishes only in the session and browser that opened its challenge', async () => {
  const w = world(), victim = providerSession('provider-subject-a'), intruder = providerSession('provider-subject-b');
  const victimStart = await begin(w, victim), intruderStart = await begin(w, intruder);
  const victimProof = await proofFor(w, OWNER, victimStart), intruderProof = await proofFor(w, STUDENT, intruderStart);

  // The other identity presents the owner's proof with its own cookie and form token, then with stolen ones.
  assert.equal(reason(await redeem(w, intruder, intruderStart, victimProof)), 'wrong_session');
  assert.equal(reason(await redeem(w, intruder, victimStart, victimProof)), 'wrong_session');
  // The right identity in another provider session, another browser, or with another tab's form token.
  assert.equal(reason(await redeem(w, { ...victim, sessionId: 'another-session' }, victimStart, victimProof)), 'wrong_session');
  assert.equal(reason(await redeem(w, victim, victimStart, victimProof, { verifier: intruderStart.verifier })), 'wrong_session');
  assert.equal(reason(await redeem(w, victim, victimStart, victimProof, { csrfToken: intruderStart.csrfToken })), 'wrong_session');
  // Proofs swapped between the two tabs.
  assert.equal(reason(await redeem(w, victim, victimStart, intruderProof)), 'wrong_session');
  assert.equal(await resolveLinkedAccount(w.next, config, intruder, T0 + 5000), null);
  // None of those attempts spent either challenge.
  assert.equal(reason(await redeem(w, victim, victimStart, victimProof)), 'ok');
  assert.equal(reason(await redeem(w, intruder, intruderStart, intruderProof)), 'ok');
  assert.equal((await resolveLinkedAccount(w.next, config, intruder, T0 + 5000))?.userId, STUDENT);

  // The code typed on Sites must be the one this tab shows. Another tab's code spends the challenge.
  const one = providerSession('provider-subject-c'), two = providerSession('provider-subject-d');
  const oneStart = await begin(w, one), twoStart = await begin(w, two);
  const swapped = await proofFor(w, STUDENT_2, oneStart, { code: twoStart.code });
  assert.equal(reason(await redeem(w, one, oneStart, swapped)), 'code_mismatch');
  assert.equal(reason(await redeem(w, one, oneStart, swapped)), 'replayed');
  assert.equal(await resolveLinkedAccount(w.next, config, one, T0 + 5000), null);

  // On Sites, an approval form opened by one account cannot be submitted from another account's session.
  const prepared = await ticket(w, STUDENT_2, twoStart);
  sitesSession(STUDENT);
  const crossed = await approveLink(w.sites, config, current.signer, sitesLegacyPorts, { csrfToken: (prepared as { csrfToken: string }).csrfToken, code: twoStart.code, request: post(SITES) }, T0);
  assert.equal(reason(crossed), 'wrong_session');
  assert.equal((await rows(w.sites, `identity-link:issued:${twoStart.challengeId}`)).length, 0);
});

test('cross-owner: only an account of this deployment, in its current role, can be linked', async () => {
  const w = world(), identity = providerSession('provider-subject-a');
  // No Sites session, and a signed-in account that is neither the owner nor an enrolled student.
  const started = await begin(w, identity);
  assert.equal(reason(await approve(w, null, started)), 'not_signed_in');
  assert.equal(reason(await approve(w, STRANGER, started)), 'not_linkable');
  // A host that builds its own identity is not Sites and never issues a proof, whatever it is told.
  assert.equal(reason(await deriveLegacyAccount({ ...sitesLegacyPorts, platformIdentity: () => false, userId: async () => OWNER })), 'not_configured');

  // A genuine proof from another owner's deployment, signed with a trusted key, for this challenge.
  const foreign = database(OTHER_OWNER);
  const foreignOwnerProof = await proofFor({ ...w, sites: foreign, sitesEnrolled: [STUDENT] }, OTHER_OWNER, started);
  assert.equal(reason(await redeem(w, identity, started, foreignOwnerProof)), 'owner_mismatch');
  const second = providerSession('provider-subject-b'), secondStart = await begin(w, second);
  const foreignStudentProof = await proofFor({ ...w, sites: foreign, sitesEnrolled: [STUDENT] }, STUDENT, secondStart);
  assert.equal(reason(await redeem(w, second, secondStart, foreignStudentProof)), 'owner_mismatch');

  // A student this host does not enroll, and a student whose access the owner revoked before approval.
  const third = providerSession('provider-subject-c'), thirdStart = await begin(w, third);
  w.enrolled.delete(STUDENT_2);
  assert.equal(reason(await redeem(w, third, thirdStart, await proofFor(w, STUDENT_2, thirdStart))), 'owner_mismatch');
  const fourth = providerSession('provider-subject-d'), fourthStart = await begin(w, fourth);
  const prepared = await ticket(w, STUDENT, fourthStart);
  assert.equal(await updateStudentAccess(OWNER, STUDENT, false, null), true);
  sitesSession(STUDENT);
  const revoked = await approveLink(w.sites, config, current.signer, sitesLegacyPorts, { csrfToken: (prepared as { csrfToken: string }).csrfToken, code: fourthStart.code, request: post(SITES) }, T0);
  assert.equal(reason(revoked), 'not_linkable');
  assert.equal(reason(await ticket(w, STUDENT, fourthStart)), 'not_linkable');

  // The owner changed on the new host between the check and the write: the batch writes no mapping.
  const fifth = providerSession('provider-subject-e'), fifthStart = await begin(w, fifth), fifthProof = await proofFor(w, OWNER, fifthStart);
  const stale = { ...directory(w), ownerId: async () => { await w.next.prepare("UPDATE keys SET value=? WHERE key='owner'").bind(OTHER_OWNER).run(); return OWNER; } };
  assert.equal(reason(await redeem(w, fifth, fifthStart, fifthProof, { directory: stale })), 'account_changed');
  assert.equal((await rows(w.next, 'identity-link:map:')).length, 0);
  assert.equal((await rows(w.next, 'identity-link:legacy:')).length, 0);
});

test('student grant: the new host links only the current grant Sites vouched for, checked again in the write', async () => {
  const w = world();
  const accessKey = async (student: string) => `student-workspace-access:${await studentWorkspaceScope(OWNER, student)}`;
  const grantOn = async (db: D1Database, student: string) => (await db.prepare('SELECT value FROM keys WHERE key=?').bind(await accessKey(student)).first<{ value: string }>())?.value ?? null;
  const setAccess = async (side: 'sites' | 'next', student: string, active: boolean) => {
    if (side === 'sites') onSites(w); else onNewHost(w);
    assert.equal(await updateStudentAccess(OWNER, student, active, await grantOn(w[side], student)), true);
  };
  const nothingLinked = async () => {
    assert.equal((await rows(w.next, 'identity-link:map:')).length, 0);
    assert.equal((await rows(w.next, 'identity-link:legacy:')).length, 0);
  };
  let n = 0;
  const attempt = async (student: string) => {
    const identity = providerSession(`provider-subject-grant-${n += 1}`), started = await begin(w, identity);
    return { identity, started, proof: await proofFor(w, student, started) };
  };

  // Revoked on the new host after Sites issued the proof: enrolled, but no current grant.
  const revoked = await attempt(STUDENT);
  await setAccess('next', STUDENT, false);
  assert.equal(reason(await redeem(w, revoked.identity, revoked.started, revoked.proof)), 'not_linkable');
  await nothingLinked();

  // Re-enrolled on the new host only: an active grant, but a different generation from the one Sites signed.
  await setAccess('next', STUDENT, true);
  assert.match(await grantOn(w.next, STUDENT) ?? '', /^active:/);
  assert.equal(await grantOn(w.sites, STUDENT), null);
  const reenrolled = await attempt(STUDENT);
  assert.equal(reason(await redeem(w, reenrolled.identity, reenrolled.started, reenrolled.proof)), 'account_changed');
  await nothingLinked();
  // Re-enrolled on Sites only, with the new host still holding the legacy null grant: also refused.
  await setAccess('sites', STUDENT_2, false);
  await setAccess('sites', STUDENT_2, true);
  const ahead = await attempt(STUDENT_2);
  assert.equal(reason(await redeem(w, ahead.identity, ahead.started, ahead.proof)), 'account_changed');
  await nothingLinked();

  // The generation changes between the check and the write. The directory sees the old grant; the batch does not.
  for (const change of ['revoke', 'reissue', 'unenroll'] as const) {
    const fresh = world(), racing: World = { ...w, sites: fresh.sites, next: fresh.next, enrolled: new Set([STUDENT, STUDENT_2]), sitesEnrolled: [STUDENT, STUDENT_2] };
    const identity = providerSession(`provider-subject-race-${change}`), started = await begin(racing, identity), proof = await proofFor(racing, STUDENT, started);
    const real = directory(racing);
    const stale: AccountDirectory = { ...real, student: async actor => {
      const seen = await real.student(actor);
      if (change === 'unenroll') racing.enrolled.delete(STUDENT);
      else {
        assert.equal(await updateStudentAccess(OWNER, STUDENT, false, null), true);
        if (change === 'reissue') assert.equal(await updateStudentAccess(OWNER, STUDENT, true, await grantOn(racing.next, STUDENT)), true);
      }
      return seen;
    } };
    assert.equal(reason(await redeem(racing, identity, started, proof, { directory: stale })), 'account_changed', change);
    assert.equal((await rows(racing.next, 'identity-link:map:')).length, 0, change);
    assert.equal((await rows(racing.next, 'identity-link:legacy:')).length, 0, change);
    // The attempt spent the challenge and the proof.
    assert.equal(reason(await redeem(racing, identity, started, proof)), 'replayed', change);
  }

  // A migrated non-null generation, identical on both hosts, links; so does the legacy null grant on both.
  const migrated = world();
  onSites(migrated);
  assert.equal(await updateStudentAccess(OWNER, STUDENT, false, null), true);
  assert.equal(await updateStudentAccess(OWNER, STUDENT, true, await grantOn(migrated.sites, STUDENT)), true);
  const generation = await grantOn(migrated.sites, STUDENT);
  assert.match(generation ?? '', /^active:/);
  await migrated.next.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(await accessKey(STUDENT), generation, T0).run();
  const same = providerSession('provider-subject-migrated'), sameStart = await begin(migrated, same);
  assert.equal(reason(await redeem(migrated, same, sameStart, await proofFor(migrated, STUDENT, sameStart))), 'ok');
  const legacy = providerSession('provider-subject-legacy'), legacyStart = await begin(migrated, legacy);
  assert.equal(await grantOn(migrated.next, STUDENT_2), null);
  assert.equal(reason(await redeem(migrated, legacy, legacyStart, await proofFor(migrated, STUDENT_2, legacyStart))), 'ok');
  assert.equal((await resolveLinkedAccount(migrated.next, config, same, T0 + 5000))?.userId, STUDENT);
  assert.equal((await resolveLinkedAccount(migrated.next, config, legacy, T0 + 5000))?.userId, STUDENT_2);
});

test('signing keys: a revoked key refuses a still-valid proof, and an ordinary rotation keeps its overlap', async () => {
  const w = world(), identity = providerSession('provider-subject-a'), started = await begin(w, identity), proof = await proofFor(w, OWNER, started);
  // The proof is unexpired and was issued inside the key's window. Revocation does not consult the signed time.
  const revoked = { ...current.verification, revoked: true };
  assert.equal(reason(await redeem(w, identity, started, proof, { keys: [revoked] })), 'invalid_proof');
  const next = await keyPair('synthetic-2027-01');
  assert.equal(reason(await redeem(w, identity, started, proof, { keys: [revoked, next.verification] })), 'invalid_proof');
  // Closing the window alone leaves the same proof usable, as a rotation intends: the issue time is before `notAfter`.
  const closed = { ...current.verification, notAfter: T0 + 1 };
  assert.equal(reason(await redeem(w, identity, started, proof, { keys: [closed], now: T0 + 60_000 })), 'ok');
  assert.equal((await rows(w.next, 'identity-link:map:')).length, 1);

  // Ordinary rotation: the old key's window closes after the new key is published. A proof the old key issued
  // before that still finishes, a proof it issues afterwards does not, and the new key works throughout.
  const second = providerSession('provider-subject-c'), secondStart = await begin(w, second), oldProof = await proofFor(w, STUDENT, secondStart);
  const rotated = [{ ...current.verification, notAfter: T0 + 30_000 }, next.verification];
  assert.equal(reason(await redeem(w, second, secondStart, oldProof, { keys: rotated, now: T0 + 60_000 })), 'ok');
  const third = providerSession('provider-subject-d'), thirdStart = await begin(w, third, 'new-host', T0 + 40_000);
  const lateOldProof = await proofFor(w, STUDENT_2, thirdStart, { now: T0 + 40_000 });
  assert.equal(reason(await redeem(w, third, thirdStart, lateOldProof, { keys: rotated, now: T0 + 60_000 })), 'invalid_proof');
  const fourth = providerSession('provider-subject-e'), fourthStart = await begin(w, fourth, 'new-host', T0 + 40_000);
  const newProof = await proofFor(w, STUDENT_2, fourthStart, { now: T0 + 40_000, signer: next.signer });
  assert.equal(reason(await redeem(w, fourth, fourthStart, newProof, { keys: rotated, now: T0 + 60_000 })), 'ok');
});

test('requests: state changes need a same-origin POST, and the proof only travels to an allow-listed target', async () => {
  const w = world(), identity = providerSession('provider-subject-a');
  const facts = (method: string, headers: Record<string, string>) => requestFacts(new Request(`${NEW}/account-link`, { method, headers }));
  for (const request of [facts('GET', { origin: NEW }), facts('POST', {}), facts('POST', { origin: SITES }), facts('POST', { origin: `${NEW}.attacker.invalid` }), facts('POST', { origin: NEW, 'sec-fetch-site': 'cross-site' }), facts('POST', { origin: NEW, 'sec-fetch-site': 'same-site' })]) {
    assert.equal(reason(await beginLink(w.next, config, { identity, targetId: 'new-host', request }, T0)), 'request_rejected');
  }
  assert.equal(reason(await beginLink(w.next, config, { identity, targetId: 'unknown-host', request: post(NEW) }, T0)), 'not_configured');
  assert.equal((await rows(w.next, 'identity-link:')).length, 0);

  const started = await begin(w, identity);
  // The address carries no code, verifier or form token.
  for (const secret of [started.code, started.verifier, started.csrfToken]) assert.equal(started.approveUrl.includes(secret), false);
  assert.equal(started.approveUrl.startsWith(`${SITES}/account-link/approve#challenge=`), true);
  sitesSession(OWNER);
  for (const targetId of ['https://attacker.invalid/', 'unknown-host', '', null]) assert.equal(reason(await prepareApproval(w.sites, config, sitesLegacyPorts, { ...requestOf(started), targetId }, T0)), 'invalid_request');
  assert.equal(reason(await prepareApproval(w.sites, config, sitesLegacyPorts, { ...requestOf(started), challengeId: 'short' }, T0)), 'invalid_request');

  const prepared = await ticket(w, OWNER, started);
  const form = { csrfToken: (prepared as { csrfToken: string }).csrfToken, code: started.code };
  for (const request of [facts('POST', { origin: NEW }), facts('POST', {}), facts('GET', { origin: SITES }), facts('POST', { origin: SITES, 'sec-fetch-site': 'cross-site' })]) {
    assert.equal(reason(await approveLink(w.sites, config, current.signer, sitesLegacyPorts, { ...form, request }, T0)), 'request_rejected');
  }
  assert.equal(reason(await approveLink(w.sites, config, current.signer, sitesLegacyPorts, { ...form, csrfToken: started.csrfToken, request: post(SITES) }, T0)), 'replayed');
  assert.equal(reason(await approveLink(w.sites, config, current.signer, sitesLegacyPorts, { ...form, code: '', request: post(SITES) }, T0)), 'invalid_request');
  // A caller-supplied account header beside the platform identity changes nothing: the account is the session's.
  const approved = await approveLink(w.sites, config, current.signer, sitesLegacyPorts, { ...form, code: started.code.toLowerCase().replace(/(.{4})/, '$1-'), request: post(SITES, { 'x-oron-account': STUDENT }) }, T0);
  assert.equal(approved.ok && new URL(approved.returnUrl).origin + new URL(approved.returnUrl).pathname, `${NEW}/account-link/return`);
  const proof = (approved as { proof: string }).proof;
  assert.equal(reason(await redeem(w, identity, started, proof, { request: facts('POST', { origin: SITES }) })), 'request_rejected');
  assert.deepEqual(await redeem(w, identity, started, proof), { ok: true, account: { userId: OWNER, role: 'owner', owner: OWNER, linkedAt: T0 + 1000 } });
  // An extractable signing key is refused.
  const loose = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
  const again = await begin(w, providerSession('provider-subject-b'));
  await assert.rejects(approve(w, STUDENT, again, { signer: { keyId: 'loose', key: loose.privateKey } }));
});

test('configuration: unsafe targets and lifetimes are refused', () => {
  const base = { proofIssuer: 'issuer', legacyOrigin: SITES, legacyApprovePath: '/approve', providers: [PROVIDER], targets: [{ id: 'new-host', audience: 'audience', origin: NEW, returnPath: '/return' }], challengeTtlMs: 600_000, proofTtlMs: 120_000, clockSkewMs: 0 };
  assert.doesNotThrow(() => identityLinkConfig(base));
  const target = base.targets[0];
  for (const broken of [
    { ...base, legacyOrigin: 'http://oron-sites.example.test' }, { ...base, legacyOrigin: `${SITES}/path` }, { ...base, providers: [] }, { ...base, targets: [] },
    { ...base, targets: [{ ...target, origin: SITES }] }, { ...base, targets: [{ ...target, origin: 'https://*.example.test' }] }, { ...base, targets: [{ ...target, returnPath: '//attacker.invalid' }] },
    { ...base, targets: [{ ...target, returnPath: '/return?next=' }] }, { ...base, targets: [target, { ...target, id: 'second' }] }, { ...base, targets: [target, { ...target, audience: 'second' }] },
    { ...base, proofTtlMs: 3600_000 }, { ...base, challengeTtlMs: 0 }, { ...base, clockSkewMs: 600_000 },
  ]) assert.throws(() => identityLinkConfig(broken));
});
