/**
 * The owner-run rehearsal: a forward export of the frozen Sites source into a sealed archive, and an offline
 * reverse plan and reverse rehearsal from two such archives. It runs on the owner's machine only.
 *
 * Closed unless `ORON_OWNER_REHEARSAL=synthetic`, and it refuses any export that holds an identity outside the
 * synthetic namespace. The session, the grant and the archive key are read from private local files; no
 * argument, environment variable or output line carries them. It never writes to Sites.
 */
import { parseArgs } from "node:util";
import { awaitDrain, beginFreeze } from "./admission";
import { OperatorError, createOperatorClient } from "./operator-client";
import { createOwnerSend, pinnedOrigin } from "./owner-transport";
import { MigrationError, exportSnapshot, manifestDigest, restoreSnapshot, verifyRestore, type Manifest } from "../persistence/rehearsal";
import { applyDelta, buildDelta, deltaDigest, summarize, verifyReverse, type Delta } from "../persistence/reverse";
import { identityBackupOf } from "../persistence/identity-backup";
import { ArchiveError, openSealedArchive, type SealedArchive } from "../persistence/sealed-archive";
import { assertSyntheticArchive } from "../persistence/workflow";

export const OWNER_REHEARSAL_MODE = "synthetic";
export class Refusal extends Error {}
type Stores = { db: D1Database; bucket: R2Bucket };
export type RehearsalIo = {
  env: Record<string, string | undefined>;
  /** Reads a private local file, refusing one that others can read. */
  readPrivateFile(path: string): Promise<Uint8Array>;
  writePrivateFile(path: string, bytes: Uint8Array): Promise<void>;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  randomBytes(size: number): Uint8Array;
  /** Empty in-memory stores for the offline reverse rehearsal. */
  fixtureStores(): Stores;
  out(line: string): void;
};
type Run = { version: 1; origin: string; freeze: number; epoch: string; createdAt: number };
const SECRET_OPTIONS = /^--?(session|grant|secret|key|cookie|token|authorization)(=|$)/i;
const text = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
const required = (value: string | undefined, flag: string) => { if (!value) throw new Refusal(`Pass --${flag}.`); return value; };
const whole = (value: string | undefined, flag: string) => { if (!value || !/^\d{1,15}$/.test(value)) throw new Refusal(`Pass --${flag} as a whole number.`); return Number(value); };
const hex64 = (value: string | undefined, flag: string) => { if (!value || !/^[0-9a-f]{64}$/.test(value)) throw new Refusal(`Pass --${flag} (64 hex characters).`); return value; };

/** Runs one command. Returns the process exit code; every line it prints passes through the redaction of the secrets it loaded. */
export async function runOwnerRehearsal(argv: string[], io: RehearsalIo): Promise<number> {
  const secrets: string[] = [];
  const say = (value: unknown) => { let line = typeof value === "string" ? value : JSON.stringify(value); for (const secret of secrets) line = line.split(secret).join("[withheld]"); io.out(line); };
  try {
    if (argv.some(argument => SECRET_OPTIONS.test(argument))) throw new Refusal("Secrets are never passed as arguments. Use --session-file, --grant-file and --key-file.");
    if (io.env.ORON_OWNER_REHEARSAL !== OWNER_REHEARSAL_MODE) throw new Refusal(`Closed. Set ORON_OWNER_REHEARSAL=${OWNER_REHEARSAL_MODE} to run a rehearsal on synthetic data.`);
    const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      origin: { type: "string" }, archive: { type: "string" }, baseline: { type: "string" }, current: { type: "string" }, plan: { type: "string" },
      "session-file": { type: "string" }, "grant-file": { type: "string" }, "key-file": { type: "string" },
      "drain-seconds": { type: "string" }, epoch: { type: "string" }, "source-epoch": { type: "string" }, "source-digest": { type: "string" }, "target-epoch": { type: "string" },
      "not-kept": { type: "string" }, "recover-stopped-writer": { type: "boolean" },
    } });
    const [command, ...extra] = positionals;
    if (extra.length) throw new Refusal("One command at a time.");
    const secretFile = async (flag: string) => { const value = text(await io.readPrivateFile(required(values[flag as keyof typeof values] as string | undefined, flag))); if (value.length < 16) throw new Refusal(`The file given as --${flag} is too short to be what it should be.`); secrets.push(value); return value; };
    const key = async () => {
      const encoded = await secretFile("key-file"), bytes = Buffer.from(encoded, "base64");
      if (bytes.byteLength !== 32 || bytes.toString("base64") !== encoded) throw new Refusal("The key file must hold 32 bytes as base64. Create one with the keygen command.");
      return new Uint8Array(bytes);
    };
    const client = async () => createOperatorClient({ send: createOwnerSend({ origin: pinnedOrigin(required(values.origin, "origin")), session: await secretFile("session-file"), fetch: io.fetch }), secret: await secretFile("grant-file"), now: io.now });
    const side = async (directory: string, keyBytes: Uint8Array, kind: string) => {
      const archive = await openSealedArchive(directory, { key: keyBytes, mode: "read" }), done = await archive.completion();
      if (done?.kind !== kind) throw new Refusal("That archive is not a completed export.");
      const manifest = await archive.readManifest();
      if (await manifestDigest(manifest) !== done.summary.manifest) throw new Refusal("The archive's manifest is not the one it was completed with.");
      await assertSyntheticArchive(archive, manifest);
      return { archive, manifest };
    };

    if (command === "keygen") {
      // The key is created here and written once to a private file. It is never printed.
      await io.writePrivateFile(required(values["key-file"], "key-file"), Buffer.from(Buffer.from(io.randomBytes(32)).toString("base64") + "\n"));
      say({ command, written: true });
      return 0;
    }
    if (command === "status") { const state = await (await client()).status(); say({ command, freeze: state.freeze && { epoch: state.freeze.epoch, status: state.freeze.status }, admitted: state.admitted }); return 0; }
    if (command === "thaw") { say({ command, ...await (await client()).thaw(whole(values.epoch, "epoch")) }); return 0; }
    if (command === "teardown") { say({ command, ...await (await client()).teardown() }); return 0; }

    // Taking over a writer lock needs the explicit flag: only the owner knows that the earlier process has stopped.
    const recover = values["recover-stopped-writer"] === true ? { processConfirmedStopped: true } : undefined;
    const writable = async (directory: string, keyBytes: Uint8Array, mode: "create" | "resume") => {
      try { return await openSealedArchive(directory, { key: keyBytes, mode, recover }); }
      catch (error) {
        if (error instanceof ArchiveError && error.code === "locked") throw new Refusal("Another run is writing that archive, or one stopped without releasing it. Wait for it. If its process has stopped, run again with --recover-stopped-writer.");
        throw error;
      }
    };
    if (command === "forward") {
      const origin = pinnedOrigin(required(values.origin, "origin")), directory = required(values.archive, "archive"), keyBytes = await key(), remote = await client();
      let archive: SealedArchive;
      try { archive = await writable(directory, keyBytes, "resume"); }
      catch (error) { if (!(error instanceof ArchiveError) || error.code !== "missing") throw error; archive = await writable(directory, keyBytes, "create"); }
      try {
        const done = await archive.completion();
        if (done) {
          // Nothing is reported from the completion record alone: the writer is released and the archive is
          // opened again for reading, which authenticates every record and the exact record set.
          await archive.close();
          const verified = await side(directory, keyBytes, "export");
          say({ command, complete: true, resumed: true, verified: true, ...(await verified.archive.completion())!.summary });
          return 0;
        }
        // A restarted run continues in the freeze the source already holds.
        const held = (await remote.status()).freeze, epoch = held ? held.epoch : (await remote.freeze(whole(values["drain-seconds"] ?? "60", "drain-seconds"))).epoch;
        let drained = false;
        for (let attempt = 0; attempt < 120 && !drained; attempt += 1) {
          const step = await remote.drain(epoch);
          if (step.status === "failed") throw new Refusal("The source did not drain. It stays frozen; inspect it with the status command.");
          drained = step.status === "drained";
          if (!drained) await io.sleep(1000);
        }
        if (!drained) throw new Refusal("The source is still draining. Run the command again.");
        let run = await archive.readRecord<Run>("run");
        if (!run) { run = { version: 1, origin, freeze: epoch, epoch: `sites-${epoch}-${Buffer.from(io.randomBytes(8)).toString("hex")}`, createdAt: io.now() }; await archive.writeRecord("run", run); }
        if (run.origin !== origin || run.freeze !== epoch) throw new Refusal("That archive was started against another origin or another freeze. Use a new directory.");
        const before = await remote.seal(epoch), created = run.createdAt;
        const manifest = await exportSnapshot({ source: remote.source(epoch), archive, now: () => created, epoch: run.epoch });
        const after = await remote.seal(epoch);
        if (after.digest !== before.digest) throw new Refusal("The source changed during the export. The archive is not completed.");
        await assertSyntheticArchive(archive, manifest);
        await archive.writeManifest(manifest);
        const summary = { manifest: await manifestDigest(manifest), freeze: epoch, seal: after.digest, rows: manifest.tables.reduce((total, table) => total + table.rows, 0), objects: manifest.objects.count };
        await archive.complete("export", summary);
        await side(directory, keyBytes, "export");
        say({ command, complete: true, resumed: false, verified: true, ...summary });
        return 0;
      } finally { await archive.close(); }
    }

    if (command === "identity-backup") {
      // Apart from every export: only the durable identity mappings of a frozen, drained store, sealed under the owner's key.
      const directory = required(values.archive, "archive"), keyBytes = await key(), remote = await client(), epoch = whole(values.epoch, "epoch");
      const seal = await remote.seal(epoch), backup = await identityBackupOf(await remote.identityMappings(epoch));
      if ((await remote.seal(epoch)).digest !== seal.digest) throw new Refusal("The store changed during the backup. Nothing was written.");
      const archive = await writable(directory, keyBytes, "create");
      try {
        await archive.writeRecord("identity-mappings", backup);
        const summary = { freeze: epoch, seal: seal.digest, mappings: backup.rows.length, digest: backup.digest };
        await archive.complete("identity-backup", summary);
        const check = await openSealedArchive(directory, { key: keyBytes, mode: "read" });
        if ((await check.readRecord<{ digest: string }>("identity-mappings"))?.digest !== backup.digest) throw new Refusal("The backup did not read back as written.");
        say({ command, complete: true, verified: true, ...summary });
        return 0;
      } finally { await archive.close(); }
    }

    if (command === "reverse-plan") {
      const keyBytes = await key(), baseline = await side(required(values.baseline, "baseline"), keyBytes, "export"), current = await side(required(values.current, "current"), keyBytes, "export");
      const notKept = values["not-kept"] === undefined ? [] : values["not-kept"] === "contentDisposition" ? ["contentDisposition" as const] : (() => { throw new Refusal("--not-kept accepts contentDisposition only."); })();
      const generations = { source: { epoch: whole(values["source-epoch"], "source-epoch"), digest: hex64(values["source-digest"], "source-digest") }, target: { epoch: whole(values["target-epoch"], "target-epoch") } };
      const delta = await buildDelta({ baseline, current, generations, notKept }), digest = await deltaDigest(delta);
      const plan = await writable(required(values.plan, "plan"), keyBytes, "create");
      try { await plan.writeRecord("delta", delta); } catch (error) { await plan.close(); throw error; }
      const summary = { delta: digest, from: delta.from, to: delta.to, dispositionKept: delta.notCarried.contentDisposition.kept, dispositionAbsent: delta.notCarried.contentDisposition.absent };
      await plan.complete("reverse-plan", summary);
      say({ command, ...summary, changes: summarize(delta) });
      return 0;
    }

    if (command === "reverse-rehearse") {
      // Offline, on in-memory stores: the baseline is restored, frozen, and the plan's changes are applied and verified.
      const keyBytes = await key(), baseline = await side(required(values.baseline, "baseline"), keyBytes, "export"), current = await side(required(values.current, "current"), keyBytes, "export");
      const plan = await openSealedArchive(required(values.plan, "plan"), { key: keyBytes, mode: "read" }), approved = await plan.readRecord<Delta>("delta");
      if ((await plan.completion())?.kind !== "reverse-plan" || !approved) throw new Refusal("That archive is not a completed reverse plan.");
      const planDigest = await deltaDigest(approved);
      if (planDigest !== (await plan.completion())!.summary.delta) throw new Refusal("The plan's delta is not the one it was completed with.");
      const baselineDigest = await manifestDigest(baseline.manifest);
      if (approved.from !== baselineDigest || approved.to !== await manifestDigest(current.manifest)) throw new Refusal("The plan was computed from other exports.");
      const stores = io.fixtureStores(), now = io.now;
      const restored = await restoreSnapshot({ ...stores, archive: baseline.archive, manifest: baseline.manifest, expectedDigest: baselineDigest, now });
      if (!(await verifyRestore({ ...stores, manifest: baseline.manifest, expectedDigest: baselineDigest, token: restored.token, now })).ok) throw new Refusal("The baseline did not restore cleanly on the rehearsal stores.");
      const started = await beginFreeze(stores.db, { now: now(), drainMs: 1000 }), frozen = await awaitDrain(stores, { token: started.token, now, sleep: async () => {} });
      // The rehearsal store has its own freeze generation; the changes must be exactly the approved ones.
      const notKept = approved.notCarried.contentDisposition.kept || approved.notCarried.contentDisposition.absent ? ["contentDisposition" as const] : [];
      const delta = await buildDelta({ baseline, current, generations: { source: approved.generations.source, target: { epoch: frozen.epoch } }, notKept });
      if (JSON.stringify([delta.tables, delta.objects, delta.notCarried]) !== JSON.stringify([approved.tables, approved.objects, approved.notCarried])) throw new Refusal("The archives do not produce the approved changes.");
      const expectedDigest = await deltaDigest(delta);
      const applied = await applyDelta({ ...stores, delta, expectedDigest, baseline, current, now });
      await verifyReverse({ ...stores, delta, expectedDigest, baseline, current: current.manifest, token: applied.token, now });
      say({ command, verified: true, plan: planDigest, rowsWritten: applied.rowsWritten, objectsWritten: applied.objectsWritten, objectsDeleted: applied.objectsDeleted, changes: summarize(delta), evidence: "fixture stores only; nothing was written to Sites" });
      return 0;
    }
    throw new Refusal("Commands: keygen, forward, status, thaw, teardown, reverse-plan, reverse-rehearse.");
  } catch (error) {
    // Only a class and a fixed or code-level message leave the process; no stack, no cause, no data.
    if (error instanceof Refusal) say({ refused: error.message });
    else if (error instanceof OperatorError) say({ refused: "The operator surface refused the request.", status: error.status });
    else if (error instanceof ArchiveError) say({ refused: error.message, code: error.code });
    else if (error instanceof MigrationError) say({ refused: "The migration check failed.", code: error.code });
    else say({ failed: error instanceof TypeError && /parseArgs|option|argument/i.test(String((error as { code?: string }).code ?? "")) ? "Unknown or malformed option." : "The command failed. Nothing is reported about the cause to keep data out of the transcript." });
    return 1;
  }
}
