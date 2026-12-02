/**
 * The operator workflow for a hosted synthetic store: restore an approved synthetic export, verify it, and
 * report whether the store may be bound. The stores are passed in; this module opens nothing.
 */
import { SYNTHETIC_ID_PREFIX, assertSyntheticStore } from "./hosted";
import { MigrationError, assertRestoreVerified, manifestDigest, restoreSnapshot, verifyRestore, type Archive, type Manifest, type RestoreSummary, type VerificationReport } from "./rehearsal";

type Stores = { db: D1Database; bucket: R2Bucket };

/** Refuses an archive that holds any owner outside the synthetic namespace. Runs before a hosted store is touched. */
export async function assertSyntheticArchive(archive: Archive, manifest: Manifest) {
  let owner: string | undefined;
  for (const table of manifest.tables) {
    if (table.name !== "keys" && table.name !== "records") continue;
    for (let index = 0; index < table.chunks.length; index += 1) {
      const chunk = await archive.readChunk(table.name, index);
      if (!chunk) throw new MigrationError("digest_mismatch", `Chunk ${table.name}/${index} is missing from the archive.`);
      for (const row of chunk.rows) {
        const cell = (column: string) => row[table.columns.indexOf(column)]?.[1];
        if (table.name === "keys") { if (cell("key") === "owner") owner = cell("value"); }
        else if (!cell("owner")?.startsWith(SYNTHETIC_ID_PREFIX)) throw new MigrationError("not_verified", "The archive holds records for an identity that is not synthetic.");
      }
    }
  }
  if (!owner?.startsWith(SYNTHETIC_ID_PREFIX)) throw new MigrationError("not_verified", "The archive has no synthetic owner. It is not a synthetic export.");
}

const tableCount = async (db: D1Database) => Number(await db.prepare("SELECT COUNT(*) AS total FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' AND name NOT LIKE 'libsql_%'").first("total"));

export type HostedRestoreResult = { summary: Omit<RestoreSummary, "token">; report: VerificationReport; schemaCreated: boolean };
/**
 * Restores and verifies in one run, so the lease never leaves the process. `schema` is applied only to a
 * database with no tables at all. Blob does not keep `contentDisposition`; that one field is accepted and listed.
 */
export async function restoreHostedSynthetic(input: Stores & { archive: Archive; manifest: Manifest; expectedDigest: string; now: () => number; schema?: string; leaseMs?: number }): Promise<HostedRestoreResult> {
  const { db, bucket, archive, manifest, expectedDigest, now } = input;
  if (await manifestDigest(manifest) !== expectedDigest) throw new MigrationError("digest_mismatch", "The manifest is not the one the operator approved.");
  await assertSyntheticArchive(archive, manifest);
  let schemaCreated = false;
  if (input.schema && await tableCount(db) === 0) { await db.exec(input.schema); schemaCreated = true; }
  const { token, ...summary } = await restoreSnapshot({ db, bucket, archive, manifest, expectedDigest, now, leaseMs: input.leaseMs });
  const report = await verifyRestore({ db, bucket, manifest, expectedDigest, token, now, accept: ["contentDisposition"] });
  if (report.ok) await assertSyntheticStore(db);
  return { summary, report, schemaCreated };
}

/** Whether a host configured with this digest and this pair of stores would open them. The same check the host runs. */
export async function hostedStatus(stores: Stores, expectedDigest: string): Promise<{ bindable: boolean; reason?: string }> {
  try {
    await assertRestoreVerified(stores, expectedDigest);
    await assertSyntheticStore(stores.db);
    return { bindable: true };
  } catch (error) {
    if (error instanceof MigrationError) return { bindable: false, reason: error.message };
    throw error;
  }
}
