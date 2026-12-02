/**
 * The new host's account-link settings: the link configuration, this host's target ID, and the public halves
 * of the Sites signing keys. Public keys only: an entry carrying private material is refused, and so is the
 * whole list. Absent or malformed means the host has no account link.
 */
import { identityLinkConfig, targetById, type IdentityLinkConfig } from '../identity-link/contract';
import type { ProofVerificationKey } from '../identity-link/proof';

export const LINK_CONFIG_SETTING = 'ORON_IDENTITY_LINK_CONFIG';
export const LINK_KEYS_SETTING = 'ORON_IDENTITY_LINK_KEYS';
export const LINK_TARGET_SETTING = 'ORON_IDENTITY_LINK_TARGET';
export type LinkSettings = { config: IdentityLinkConfig; targetId: string; keys: ProofVerificationKey[] };
type KeyEntry = { keyId?: unknown; jwk?: { kty?: unknown; crv?: unknown; x?: unknown; d?: unknown }; notBefore?: unknown; notAfter?: unknown; revoked?: unknown };

let cached: { source: string; value: LinkSettings | null } | null = null;
export async function linkSettings(source: Record<string, unknown>): Promise<LinkSettings | null> {
  const raw = [source[LINK_CONFIG_SETTING], source[LINK_KEYS_SETTING], source[LINK_TARGET_SETTING]];
  if (!raw.every((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 16_384)) return null;
  const key = JSON.stringify(raw);
  if (cached?.source === key) return cached.value;
  let value: LinkSettings | null = null;
  try {
    const config = identityLinkConfig(JSON.parse(raw[0]) as IdentityLinkConfig), entries = JSON.parse(raw[1]) as KeyEntry[];
    if (!targetById(config, raw[2]) || !Array.isArray(entries) || !entries.length || entries.length > 8) throw new Error('settings');
    const keys: ProofVerificationKey[] = [];
    for (const entry of entries) {
      const jwk = entry?.jwk;
      if (typeof entry.keyId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(entry.keyId) || !jwk || jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string' || jwk.d !== undefined) throw new Error('key');
      if (typeof entry.notBefore !== 'number' || typeof entry.notAfter !== 'number' || !(entry.notBefore < entry.notAfter) || (entry.revoked !== undefined && typeof entry.revoked !== 'boolean')) throw new Error('key');
      keys.push({ keyId: entry.keyId, key: await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, 'Ed25519', false, ['verify']), notBefore: entry.notBefore, notAfter: entry.notAfter, ...(entry.revoked ? { revoked: true } : {}) });
    }
    if (new Set(keys.map(item => item.keyId)).size !== keys.length) throw new Error('key');
    value = { config, targetId: raw[2], keys };
  } catch { value = null; }
  cached = { source: key, value };
  return value;
}
