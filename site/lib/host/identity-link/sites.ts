/**
 * Binds the account link to the real Oron modules: the Sites side, and the new host's account directory. Nothing imports this yet: a route and
 * its registration belong to the host composition, and a signing key must be provisioned first
 * (docs/vercel-runtime/IDENTITY.md).
 */
import * as host from 'cloudflare:workers';
import { getChatGPTUser } from '@/app/chatgpt-auth';
import { db, keyGet, runtime } from '@/lib/oron/store';
import { studentMutationGuard, studentWorkspace } from '@/lib/oron/student-workspace';
import { identityLinkConfig, type IdentityLinkConfig } from './contract';
import type { LegacyRuntime } from './http';
import type { LegacyPorts } from './legacy-host';
import type { AccountDirectory } from './new-host';

export const sitesLegacyPorts: LegacyPorts = {
  // A composition root that supplies its own identity (lib/host/identity.ts) is not Sites and may not issue proofs.
  platformIdentity: () => !('trustedIdentityHeaders' in host),
  userId: async () => (await getChatGPTUser())?.userId ?? null,
  ownerId: () => keyGet('owner'),
  student: actor => studentWorkspace(actor),
  studentGuard: grant => studentMutationGuard(grant),
};

/** The new host reads the owner and the student grant from its own store through the same modules. */
export const storeAccountDirectory: AccountDirectory = {
  ownerId: sitesLegacyPorts.ownerId,
  student: sitesLegacyPorts.student,
  studentGuard: sitesLegacyPorts.studentGuard,
};

type LinkSettings = { IDENTITY_LINK_CONFIG?: string; IDENTITY_LINK_SIGNING_KEY?: string };
let cached: { source: string; value: Pick<LegacyRuntime, 'config' | 'signer'> | null } | null = null;

/** Parses the two Sites settings once per distinct value. Anything missing or malformed means no link feature. */
async function sitesSettings(settings: LinkSettings) {
  const { IDENTITY_LINK_CONFIG: config, IDENTITY_LINK_SIGNING_KEY: key } = settings;
  if (typeof config !== 'string' || typeof key !== 'string' || !config || !key || config.length > 8192 || key.length > 1024) return null;
  const source = JSON.stringify([config, key]);
  if (cached?.source === source) return cached.value;
  let value: Pick<LegacyRuntime, 'config' | 'signer'> | null = null;
  try {
    const jwk = JSON.parse(key) as JsonWebKey & { kid?: unknown };
    if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.d !== 'string' || typeof jwk.kid !== 'string') throw new Error('key');
    // Imported as a non-extractable handle: no later code in this isolate can read the key material back.
    const handle = await crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, d: jwk.d }, 'Ed25519', false, ['sign']);
    value = { config: identityLinkConfig(JSON.parse(config) as IdentityLinkConfig), signer: { keyId: jwk.kid, key: handle } };
  } catch { value = null; }
  cached = { source, value };
  return value;
}

/**
 * The Sites link runtime, or null. It exists only where the platform injects identity and both settings are
 * present and valid; otherwise every account-link step is not found.
 */
export async function sitesRuntime(): Promise<LegacyRuntime | null> {
  if (!sitesLegacyPorts.platformIdentity()) return null;
  const settings = await sitesSettings(runtime() as LinkSettings);
  if (!settings) return null;
  return { role: 'legacy', ...settings, store: db(), ports: sitesLegacyPorts, label: async () => (await getChatGPTUser())?.displayName ?? null };
}
