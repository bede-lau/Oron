/**
 * Explicit configuration and the restore gate for a hosted store that holds synthetic data only.
 * Nothing here opens a connection: a host composition or the private CLI passes in the connectors.
 * Every missing or malformed setting closes the store. There is no default and no other store to fall back to.
 */
import { createGate, gatedD1, gatedR2 } from "./gate";
import { MigrationError, RESERVED_OBJECT_PREFIX, assertRestoreVerified } from "./rehearsal";

export const HOSTED_SYNTHETIC_MODE = "hosted-synthetic";
/** Owners and students in a hosted synthetic store all carry this prefix; the preview identity issues no other. */
export const SYNTHETIC_ID_PREFIX = "vercel-preview-synthetic:";
export const HOSTED_ENV = {
  databaseUrl: "ORON_PERSISTENCE_DATABASE_URL",
  databaseToken: "ORON_PERSISTENCE_DATABASE_TOKEN",
  blobToken: "ORON_PERSISTENCE_BLOB_TOKEN",
  manifestDigest: "ORON_PERSISTENCE_MANIFEST_DIGEST",
} as const;

export type HostedConfig = { databaseUrl: string; databaseToken: string; blobToken: string; manifestDigest: string };
export type HostedConfigResult = { ok: true; config: HostedConfig } | { ok: false; problems: string[] };
type Source = Record<string, string | undefined>;

/** Reads the four settings. `requireDigest: false` is for the CLI, which receives the digest as an argument. */
export function readHostedConfig(source: Source, options: { requireDigest?: boolean } = {}): HostedConfigResult {
  const problems: string[] = [];
  const value = (name: string) => (source[name] ?? "").trim();
  const databaseUrl = value(HOSTED_ENV.databaseUrl), databaseToken = value(HOSTED_ENV.databaseToken), blobToken = value(HOSTED_ENV.blobToken), manifestDigest = value(HOSTED_ENV.manifestDigest);
  let remote = false;
  // Only a remote primary over TLS: no file, memory or embedded-replica URL, and no credentials inside the URL.
  try { const url = new URL(databaseUrl); remote = (url.protocol === "libsql:" || url.protocol === "https:") && Boolean(url.hostname) && !url.username && !url.password && !url.search; } catch { remote = false; }
  if (!remote) problems.push(`${HOSTED_ENV.databaseUrl} must be a libsql:// or https:// URL of a remote primary`);
  if (!databaseToken) problems.push(`${HOSTED_ENV.databaseToken} is not set`);
  if (!/^vercel_blob_rw_[A-Za-z0-9_]+$/.test(blobToken)) problems.push(`${HOSTED_ENV.blobToken} is not a Blob store read-write token`);
  if (options.requireDigest !== false && !/^[0-9a-f]{64}$/.test(manifestDigest)) problems.push(`${HOSTED_ENV.manifestDigest} must be the approved manifest digest (64 hex characters)`);
  return problems.length ? { ok: false, problems } : { ok: true, config: { databaseUrl, databaseToken, blobToken, manifestDigest } };
}

/** Every owner in the store is synthetic. A store holding any other identity is refused. */
export async function assertSyntheticStore(db: D1Database) {
  const owner = await db.prepare("SELECT value FROM keys WHERE key='owner'").first<string>("value");
  if (!owner?.startsWith(SYNTHETIC_ID_PREFIX)) throw new MigrationError("not_verified", "This store has no synthetic owner. It is not a synthetic store.");
  const other = await db.prepare("SELECT 1 AS found FROM records WHERE substr(owner,1,?)<>? LIMIT 1").bind(SYNTHETIC_ID_PREFIX.length, SYNTHETIC_ID_PREFIX).first();
  if (other) throw new MigrationError("not_verified", "This store holds records for an identity that is not synthetic.");
}

/**
 * The bindings a host may expose for a hosted synthetic store. Each call first requires a verified restore of
 * exactly the configured manifest digest, this object store's marker for that same restore, and a synthetic-only store.
 */
export function gatedHostedStores(stores: { db: D1Database; bucket: R2Bucket }, manifestDigest: string): { DB: D1Database; BUCKET: R2Bucket } {
  const gate = createGate(async () => {
    await assertRestoreVerified(stores, manifestDigest);
    await assertSyntheticStore(stores.db);
  });
  return { DB: gatedD1(stores.db, gate), BUCKET: gatedR2(stores.bucket, gate, RESERVED_OBJECT_PREFIX) };
}
