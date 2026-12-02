/**
 * A backup of the durable identity mappings of the host that took over, and nothing else.
 *
 * The general export leaves out every host-local row (lib/host/host-local.ts), so a reverse recovery carries no
 * sign-in state. The stable mappings (which provider account is which Oron account) are the one part of that
 * state that cannot be recreated by signing in again, so the owner may keep them, apart from any export. The
 * restartable rows (challenges, tickets, issued markers, spent proofs, sessions) are never read here.
 *
 * The key names repeat lib/host/identity-link/contract.ts (a test keeps them equal); this module must not
 * import the identity link.
 */
export const IDENTITY_MAPPING_PREFIXES = ["identity-link:legacy:", "identity-link:map:"] as const;
export const IDENTITY_BACKUP_LIMITS = { rows: 100, valueBytes: 16 * 1024 } as const;
export type IdentityMapping = { key: string; value: string };
export type IdentityBackup = { version: 1; kinds: string[]; rows: IdentityMapping[]; digest: string };

const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map(byte => byte.toString(16).padStart(2, "0")).join("");
const WHERE = IDENTITY_MAPPING_PREFIXES.map(() => "(key>=? AND key<?)").join(" OR ");
const RANGES = IDENTITY_MAPPING_PREFIXES.flatMap(prefix => [prefix, prefix.slice(0, -1) + ";"]);
export const isIdentityMappingKey = (key: string) => IDENTITY_MAPPING_PREFIXES.some(prefix => key.startsWith(prefix));

/** One bounded page of mapping rows after `after`, in key order. A value too large to be a mapping is refused. */
export async function identityMappingPage(db: D1Database, after: string | null, limit: number): Promise<{ rows: IdentityMapping[]; exhausted: boolean }> {
  const size = Math.min(Math.max(1, Math.trunc(limit) || 1), IDENTITY_BACKUP_LIMITS.rows);
  const found = await db.prepare(`SELECT key, value, LENGTH(CAST(value AS BLOB)) AS bytes FROM keys WHERE (${WHERE}) AND key>? ORDER BY key LIMIT ?`).bind(...RANGES, after ?? "", size + 1).all<{ key: string; value: string; bytes: number }>();
  const rows = found.results.slice(0, size);
  for (const row of rows) if (typeof row.value !== "string" || row.bytes > IDENTITY_BACKUP_LIMITS.valueBytes || !isIdentityMappingKey(row.key)) throw new Error("A row in the mapping range is not a mapping.");
  return { rows: rows.map(row => ({ key: row.key, value: row.value })), exhausted: found.results.length <= size };
}
export async function identityBackupOf(rows: IdentityMapping[]): Promise<IdentityBackup> {
  for (const row of rows) if (!isIdentityMappingKey(row.key)) throw new Error("Only durable identity mappings belong in this backup.");
  const sorted = [...rows].sort((left, right) => left.key < right.key ? -1 : 1);
  return { version: 1, kinds: IDENTITY_MAPPING_PREFIXES.map(prefix => prefix.split(":")[1]), rows: sorted, digest: await sha256(JSON.stringify(sorted.map(row => [row.key, row.value]))) };
}
