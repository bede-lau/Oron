// Signed requests between the Site and the executor service. Shared by both sides; holds no secret itself.
import { ComputerError, type ComputerJob, type ComputerLease } from './contracts.ts';

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
async function hmac(secret: string, text: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)));
}
export const MAX_SKEW_MS = 5 * 60_000;
export const MAX_BODY_BYTES = 8_000;
export const sign = (secret: string, timestamp: string, method: string, path: string, body: string) => hmac(secret, `${timestamp}.${method.toUpperCase()}.${path}.${body}`);
/** The service never learns the Site's owner id, only this stable reference. */
export const ownerRef = async (secret: string, owner: string) => `own_${(await hmac(secret, `owner:${owner}`)).slice(0, 40)}`;
const same = (a: string, b: string) => { if (a.length !== b.length) return false; let diff = 0; for (let index = 0; index < a.length; index++) diff |= a.charCodeAt(index) ^ b.charCodeAt(index); return diff === 0; };
export async function verify(secret: string, input: { timestamp: string | null; signature: string | null; method: string; path: string; body: string }, now = Date.now()) {
  if (!secret || secret.length < 32) throw new ComputerError(503, 'The executor is not configured.', 'not_configured');
  const at = Number(input.timestamp);
  if (!input.signature || !Number.isFinite(at) || Math.abs(now - at) > MAX_SKEW_MS) throw new ComputerError(401, 'Unauthorized.', 'unauthenticated');
  if (!same(await sign(secret, String(input.timestamp), input.method, input.path, input.body), input.signature)) throw new ComputerError(401, 'Unauthorized.', 'unauthenticated');
}

/** What an owner sees of a job. Provider handles, the owner reference and the idempotency key stay inside the service. */
export type JobView = {
  id: string; status: ComputerJob['status']; kind: ComputerJob['input']['kind']; instruction: string; site: string; provider: string;
  createdAt: number; finishedAt: number | null; error: string | null; result: ComputerJob['result']; usage: ComputerJob['usage'];
  /** `verified` is true only when the provider independently confirmed the sandbox is gone. */
  cleanup: { status: ComputerLease['status'] | 'none'; error: string | null; verified?: boolean };
  handoff?: ComputerJob['handoff'];
};
export const jobView = (job: ComputerJob, lease: ComputerLease | null): JobView => ({
  id: job.id, status: job.status, kind: job.input.kind, instruction: job.input.instruction, site: job.input.allowedHosts[0], provider: job.provider,
  createdAt: job.createdAt, finishedAt: job.finishedAt, error: job.error, result: job.result, usage: job.usage,
  cleanup: { status: lease?.status ?? 'none', error: lease?.cleanupError ?? null, ...(lease?.destroyVerified !== undefined ? { verified: lease.destroyVerified } : {}) },
  ...(job.handoff ? { handoff: job.handoff } : {}),
});
