/**
 * Private operator CLI for the hosted synthetic store. Run through `npm run persistence -- <command>`.
 *
 *   synthetic-export --archive DIR             write an invented data set to a new archive directory; no network
 *   restore --archive DIR --digest HEX [--init-schema]   restore and verify into the configured hosted store
 *   status --digest HEX                        report whether a host with this digest would open this database and Blob store pair
 *   freeze --token-file PATH [--drain-seconds N]   stop admitting writers, wait for admitted ones, record the source digest
 *   freeze-status                              report the freeze and the admitted writers, by instance
 *   thaw --token-file PATH                     end that freeze (also cancels a draining or failed one)
 *   release-admission --id ID --process-confirmed-stopped   remove the admission of a process an operator confirms has stopped
 *
 * The freeze commands act on the configured hosted synthetic store only. They are the only freeze controls: no
 * route starts, ends or reports a freeze. A host honours a freeze only with ORON_CUTOVER_FENCE=synthetic.
 *
 * Every command but `synthetic-export` needs ORON_PERSISTENCE_SCOPE=hosted-synthetic and the three store settings. Tokens are
 * read from the environment only and are never printed. This CLI has no source other than the invented data set.
 */
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { FreezeError, awaitDrain, beginFreeze, freezeStatus, removeAdmission, thaw } from "../lib/host/cutover/admission";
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
const tokenFileArgument = (value: string | undefined) => { if (!value) throw new Refusal("Pass the freeze token file with --token-file."); return value; };
const archiveArgument = (value: string | undefined) => { if (!value) throw new Refusal("Pass the archive directory with --archive."); return value; };

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { archive: { type: "string" }, digest: { type: "string" }, "init-schema": { type: "boolean" }, "token-file": { type: "string" }, "drain-seconds": { type: "string" }, id: { type: "string" }, "process-confirmed-stopped": { type: "boolean" } } });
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
  if (command === "freeze") {
    const tokenFile = tokenFileArgument(values["token-file"]), seconds = Number(values["drain-seconds"] ?? "120");
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) throw new Refusal("Pass --drain-seconds as a whole number from 1 to 3600.");
    const stores = await hostedStores();
    const freeze = await beginFreeze(stores.db, { now: Date.now(), drainMs: seconds * 1000 });
    // Saved before the wait, so a freeze whose drain fails or whose operator is interrupted can still be thawed.
    try { await writeFile(tokenFile, freeze.token, { mode: 0o600, flag: "wx" }); }
    catch { await thaw(stores.db, { token: freeze.token }); throw new Refusal("The token file could not be created (it must not exist yet). The freeze was not kept."); }
    const drained = await awaitDrain(stores, { token: freeze.token, now: Date.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) });
    return { command, frozen: true, drained: true, ...drained };
  }
  if (command === "freeze-status") {
    const status = await freezeStatus((await hostedStores()).db);
    const freeze = status.freeze ? { epoch: status.freeze.epoch, status: status.freeze.status, startedAt: status.freeze.startedAt, deadline: status.freeze.deadline, digest: status.freeze.digest, remaining: status.freeze.remaining } : null;
    return { command, freeze, admitted: status.admissions.length, byInstance: status.byInstance, admissions: status.admissions };
  }
  if (command === "thaw") {
    const token = (await readFile(tokenFileArgument(values["token-file"]), "utf8")).trim();
    await thaw((await hostedStores()).db, { token });
    return { command, frozen: false };
  }
  if (command === "release-admission") {
    if (!values.id) throw new Refusal("Pass the admission with --id.");
    return { command, ...(await removeAdmission((await hostedStores()).db, { id: values.id, processConfirmedStopped: values["process-confirmed-stopped"] === true })) };
  }
  throw new Refusal("Commands: synthetic-export, restore, status, freeze, freeze-status, thaw, release-admission.");
}

main().then(result => { console.log(JSON.stringify(result, null, 2)); }, error => {
  // Driver errors can quote a URL or a request; print only this CLI's own messages.
  const known = error instanceof Refusal || error instanceof MigrationError || error instanceof FreezeError;
  console.error(known ? error.message : `The command failed (${error instanceof Error ? error.name : "error"}). No detail is printed, in case it names a store.`);
  process.exitCode = error instanceof Refusal ? 2 : 1;
});
