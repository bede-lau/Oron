/**
 * Private operator CLI for the hosted synthetic store. Run through `npm run persistence -- <command>`.
 *
 *   synthetic-export --archive DIR             write an invented data set to a new archive directory; no network
 *   restore --archive DIR --digest HEX [--init-schema]   restore and verify into the configured hosted store
 *   status --digest HEX                        report whether a host with this digest would open this database and Blob store pair
 *
 * `restore` and `status` need ORON_PERSISTENCE_SCOPE=hosted-synthetic and the three store settings. Tokens are
 * read from the environment only and are never printed. This CLI has no source other than the invented data set.
 */
import { parseArgs } from "node:util";
import { createFixtureD1 } from "../lib/host/vercel/fixture-d1";
import { createFixtureR2 } from "../lib/host/vercel/fixture-r2";
import { FIXTURE_SCHEMA } from "../lib/host/vercel/fixture-schema";
import { openFileArchive } from "../lib/host/persistence/file-archive";
import { HOSTED_SYNTHETIC_MODE, readHostedConfig } from "../lib/host/persistence/hosted";
import { MigrationError, exportSnapshot, manifestDigest } from "../lib/host/persistence/rehearsal";
import { seedSyntheticDataset } from "../lib/host/persistence/synthetic-dataset";
import { hostedStatus, restoreHostedSynthetic } from "../lib/host/persistence/workflow";

class Refusal extends Error {}
const SCHEMA = FIXTURE_SCHEMA.replaceAll("--> statement-breakpoint", "");

async function hostedStores() {
  if (process.env.VERCEL_ENV === "production") throw new Refusal("This CLI does not run against production.");
  if (process.env.ORON_PERSISTENCE_SCOPE !== HOSTED_SYNTHETIC_MODE) throw new Refusal(`Set ORON_PERSISTENCE_SCOPE=${HOSTED_SYNTHETIC_MODE} to confirm the target holds synthetic data only.`);
  const settings = readHostedConfig(process.env, { requireDigest: false });
  if (!settings.ok) throw new Refusal(`The hosted store is not configured: ${settings.problems.join("; ")}.`);
  // Loaded here so the offline command never loads a network client.
  const { connectHostedStores } = await import("../lib/host/vercel/hosted-connect");
  return connectHostedStores(settings.config);
}
const digestArgument = (value: string | undefined) => { if (!value || !/^[0-9a-f]{64}$/.test(value)) throw new Refusal("Pass the approved manifest digest with --digest (64 hex characters)."); return value; };
const archiveArgument = (value: string | undefined) => { if (!value) throw new Refusal("Pass the archive directory with --archive."); return value; };

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { archive: { type: "string" }, digest: { type: "string" }, "init-schema": { type: "boolean" } } });
  const [command] = positionals;
  if (command === "synthetic-export") {
    const archive = await openFileArchive(archiveArgument(values.archive), { create: true });
    const source = { db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() };
    await seedSyntheticDataset(source);
    const manifest = await exportSnapshot({ ...source, archive, now: Date.now });
    await archive.writeManifest(manifest);
    return { command, manifestDigest: await manifestDigest(manifest), epoch: manifest.epoch, rows: manifest.tables.reduce((total, table) => total + table.rows, 0), objects: manifest.objects.count };
  }
  if (command === "restore") {
    const expectedDigest = digestArgument(values.digest), archive = await openFileArchive(archiveArgument(values.archive), { create: false });
    const manifest = await archive.readManifest();
    if (await manifestDigest(manifest) !== expectedDigest) throw new Refusal("The archive manifest is not the one named by --digest.");
    const result = await restoreHostedSynthetic({ ...(await hostedStores()), archive, manifest, expectedDigest, now: Date.now, ...(values["init-schema"] ? { schema: SCHEMA } : {}) });
    if (!result.report.ok) process.exitCode = 3;
    return { command, verified: result.report.ok, ...result.summary, schemaCreated: result.schemaCreated, findings: result.report.findings, notPreserved: result.report.notPreserved.length };
  }
  if (command === "status") {
    const status = await hostedStatus(await hostedStores(), digestArgument(values.digest));
    if (!status.bindable) process.exitCode = 3;
    return { command, ...status };
  }
  throw new Refusal("Commands: synthetic-export, restore, status.");
}

main().then(result => { console.log(JSON.stringify(result, null, 2)); }, error => {
  // Driver errors can quote a URL or a request; print only this CLI's own messages.
  const known = error instanceof Refusal || error instanceof MigrationError;
  console.error(known ? error.message : `The command failed (${error instanceof Error ? error.name : "error"}). No detail is printed, in case it names a store.`);
  process.exitCode = error instanceof Refusal ? 2 : 1;
});
