/**
 * Sites side of the account link. The signed-in Sites account approves one challenge from the new host and
 * receives a disposable proof for it. The account is derived here, from the platform identity and current
 * enrollment, on every call. No caller input names an account, and no redirect address comes from the caller.
 */
import { changed, codeDigest, digest, failed, normalizeCode, randomToken, sameOriginPost, storeGet, storeKey, targetById, TOKEN, type Failed, type IdentityLinkConfig, type LegacyAccount, type LinkStore, type LinkTarget, type RequestFacts } from './contract';
import { signProof, type ProofSigner } from './proof';

export type StudentGrantFacts = { actor: string; owner: string; scope: string; generation: string | null };
/** Everything the Sites side reads about the current account. `sites.ts` binds these to the real modules. */
export type LegacyPorts = {
  /** False on any host that does not receive platform-injected identity. Such a host never issues a proof. */
  platformIdentity(): boolean;
  /** The platform-authenticated account ID for this request, or null. */
  userId(): Promise<string | null>;
  ownerId(): Promise<string | null>;
  student(actor: string): Promise<{ mode: 'ordinary' | 'unavailable' } | { mode: 'student'; grant: StudentGrantFacts }>;
  /** The SQL fence that keeps a student write conditional on the same owner, enrollment and grant generation. */
  studentGuard(grant: StudentGrantFacts): { sql: string; bindings: unknown[] };
};

export async function deriveLegacyAccount(ports: LegacyPorts): Promise<{ ok: true; account: LegacyAccount } | Failed> {
  if (!ports.platformIdentity()) return failed('not_configured');
  const userId = await ports.userId();
  if (!userId) return failed('not_signed_in');
  const owner = await ports.ownerId();
  if (!owner) return failed('not_linkable');
  if (owner === userId) return { ok: true, account: { role: 'owner', userId, owner } };
  const workspace = await ports.student(userId);
  if (workspace.mode !== 'student' || workspace.grant.actor !== userId || workspace.grant.owner !== owner) return failed('not_linkable');
  return { ok: true, account: { role: 'student', userId, owner, scope: workspace.grant.scope, generation: workspace.grant.generation } };
}

function accountFence(ports: LegacyPorts, account: LegacyAccount) {
  if (account.role === 'owner') return { sql: " AND (SELECT value FROM keys WHERE key='owner')=?", bindings: [account.owner] as unknown[] };
  return ports.studentGuard({ actor: account.userId, owner: account.owner, scope: account.scope, generation: account.generation });
}
const sameAccount = (a: LegacyAccount, b: LegacyAccount) => JSON.stringify(accountFacts(a)) === JSON.stringify(accountFacts(b));
const accountFacts = (a: LegacyAccount) => [a.role, a.userId, a.owner, a.role === 'student' ? a.scope : null, a.role === 'student' ? a.generation : null];

type Ticket = { v: 1; challengeId: string; target: string; binding: string; account: LegacyAccount; expiresAt: number };

/**
 * Renders the approval step. Returns a one-time form token tied to this account and this challenge.
 * The page built from this must ask for the confirmation code shown in the new host's tab and must not
 * display anything taken from the request address.
 */
export async function prepareApproval(db: LinkStore, config: IdentityLinkConfig, ports: LegacyPorts, input: { challengeId: unknown; targetId: unknown; binding: unknown }, now: number): Promise<{ ok: true; csrfToken: string; userId: string; role: LegacyAccount['role']; target: LinkTarget; expiresAt: number } | Failed> {
  const target = targetById(config, input.targetId);
  if (typeof input.challengeId !== 'string' || !TOKEN.test(input.challengeId) || typeof input.binding !== 'string' || !TOKEN.test(input.binding) || !target) return failed('invalid_request');
  const derived = await deriveLegacyAccount(ports);
  if (!derived.ok) return derived;
  if (await storeGet(db, storeKey('issued', input.challengeId))) return failed('replayed');
  const csrfToken = randomToken(), expiresAt = now + config.challengeTtlMs;
  const ticket: Ticket = { v: 1, challengeId: input.challengeId, target: target.id, binding: input.binding, account: derived.account, expiresAt };
  const fence = accountFence(ports, derived.account);
  const write = await db.prepare(`INSERT INTO keys (key,value,updated_at) SELECT ?,?,? WHERE 1${fence.sql}`).bind(storeKey('ticket', await digest('ticket', csrfToken)), JSON.stringify(ticket), now, ...fence.bindings).run();
  if (!changed(write)) return failed('account_changed');
  return { ok: true, csrfToken, userId: derived.account.userId, role: derived.account.role, target, expiresAt };
}

/**
 * Consumes the form token and issues the proof. Exactly one proof is ever issued for a challenge, to the
 * first account that approves it. The proof is returned only inside a redirect to an allow-listed target.
 */
export async function approveLink(db: LinkStore, config: IdentityLinkConfig, signer: ProofSigner, ports: LegacyPorts, input: { csrfToken: unknown; code: unknown; request: RequestFacts }, now: number): Promise<{ ok: true; proof: string; returnUrl: string } | Failed> {
  if (!sameOriginPost(input.request, config.legacyOrigin)) return failed('request_rejected');
  const code = normalizeCode(input.code);
  if (typeof input.csrfToken !== 'string' || !TOKEN.test(input.csrfToken) || !code) return failed('invalid_request');
  const ticketKey = storeKey('ticket', await digest('ticket', input.csrfToken));
  const ticketValue = await storeGet(db, ticketKey);
  if (!ticketValue) return failed('replayed');
  const ticket = JSON.parse(ticketValue) as Ticket;
  const target = targetById(config, ticket.target);
  if (!target) return failed('invalid_request');
  if (ticket.expiresAt <= now) return failed('expired');
  const derived = await deriveLegacyAccount(ports);
  if (!derived.ok) return derived;
  // The form token belongs to the account that opened the approval page. Another signed-in account cannot spend it.
  if (derived.account.userId !== ticket.account.userId) return failed('wrong_session');
  if (!sameAccount(derived.account, ticket.account)) return failed('account_changed');
  const proofId = randomToken(), issuedKey = storeKey('issued', ticket.challengeId);
  const issuedValue = JSON.stringify({ v: 1, proofId, account: await digest('legacy', derived.account.userId), at: now });
  const fence = accountFence(ports, derived.account);
  const [issue, spend] = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO keys (key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?)=?${fence.sql}`).bind(issuedKey, issuedValue, now, ticketKey, ticketValue, ...fence.bindings),
    db.prepare('DELETE FROM keys WHERE key=? AND value=? AND (SELECT value FROM keys WHERE key=?)=?').bind(ticketKey, ticketValue, issuedKey, issuedValue),
  ]);
  if (!changed(issue) || !changed(spend)) return failed(await storeGet(db, issuedKey) ? 'replayed' : 'account_changed');
  const proof = await signProof(config, signer, target, { proofId, challengeId: ticket.challengeId, binding: ticket.binding, code: await codeDigest(ticket.challengeId, code), account: derived.account }, now);
  // The fragment is not sent to a server or written to an access log.
  return { ok: true, proof, returnUrl: `${target.origin}${target.returnPath}#proof=${proof}` };
}
