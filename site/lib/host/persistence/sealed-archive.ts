/**
 * An archive in one owner-chosen directory, sealed under a key only the owner holds. Every record (manifest,
 * row chunk, object bytes with their label, plan record, completion) is one AES-256-GCM file whose name is a
 * keyed hash of its logical name, so neither content, table names nor object keys are readable on disk.
 * Each record is bound to this archive and to its name: a file moved, renamed, altered or taken from another
 * archive fails to open, and a completed archive is authenticated in full when it is opened for reading.
 *
 * One writer at a time. Opening for writing creates `writer.lock` exclusively and holds it until `close` or
 * `complete`. A second writer is refused (`locked`); it never removes a partial file or a record. Nothing in
 * the directory can tell a paused writer from a crashed one, so a lock left by a crash is taken over only with
 * the explicit attestation `processConfirmedStopped`. The takeover replaces the lock's writer id; the old
 * writer checks the id before it publishes each record and stops. A read is refused while a lock exists.
 * The lock holds a random id and no secret. It coordinates honest processes; it is not an authenticated record.
 * For the private CLI only; no host composition imports this module.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { link, mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Archive, Manifest, RowChunk } from "./rehearsal";

export class ArchiveError extends Error {
  readonly code: "wrong_key" | "tampered" | "incomplete" | "sealed" | "exists" | "conflict" | "missing" | "locked";
  constructor(code: ArchiveError["code"], message: string) { super(message); this.name = "ArchiveError"; this.code = code; }
}
export type Completion = { version: 1; kind: string; files: number; names: string; summary: Record<string, string | number> };
export type SealedArchive = Archive & {
  writeManifest(manifest: Manifest): Promise<void>;
  readManifest(): Promise<Manifest>;
  /** A named JSON record, kept apart from rows and objects (a delta, a host-local backup, a run note). */
  writeRecord(name: string, value: unknown): Promise<void>;
  readRecord<T>(name: string): Promise<T | null>;
  /** Closes the archive: records how many files it holds and which. Nothing can be written afterwards. */
  complete(kind: string, summary: Record<string, string | number>): Promise<Completion>;
  completion(): Promise<Completion | null>;
  /** Waits for writes in progress, then gives up writer ownership. Idempotent. A reader has nothing to give up. */
  close(): Promise<void>;
};
export type ArchiveOpen = {
  key: Uint8Array; mode: "create" | "resume" | "read";
  /** Take over a lock left by a writer that stopped. Only the owner can know that its process has stopped. */
  recover?: { processConfirmedStopped: boolean };
  /** Test seam: runs after a record is sealed to its partial file and before it is published. */
  beforePublish?: () => Promise<void>;
};

const HEADER = "archive.json", LOCK = "writer.lock", SUFFIX = ".sealed", PARTIAL = ".partial", FORMAT = "oron-sealed-archive";
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const exists = (error: unknown) => (error as NodeJS.ErrnoException).code === "EEXIST";
const chunkName = (table: string, index: number) => {
  if (!/^[a-z_]+$/.test(table) || !Number.isInteger(index) || index < 0) throw new Error("Not an archive chunk name.");
  return `chunk:${table}:${index}`;
};
const recordName = (name: string) => { if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) throw new Error("Not an archive record name."); return `record:${name}`; };

/** The owner's key: exactly 32 bytes. */
export function archiveKey(bytes: Uint8Array) {
  if (bytes.byteLength !== 32) throw new ArchiveError("wrong_key", "The archive key must be 32 bytes.");
  return bytes;
}

const syncFolder = async (directory: string) => {
  const folder = await open(directory, "r");
  try { await folder.sync(); } catch { /* not every platform syncs a directory */ } finally { await folder.close(); }
};
const lockHolder = async (directory: string) => {
  try { return String((JSON.parse(await readFile(join(directory, LOCK), "utf8")) as { writer?: unknown }).writer ?? ""); }
  catch (error) { if (absent(error)) return null; return ""; }
};
const SUPERSEDED = ".superseded";
/**
 * Creates the lock exclusively. With the attestation, an existing lock is taken over: the recovery first
 * creates, exclusively, a marker named after the exact lock it supersedes, so only one recovery can supersede a
 * given writer; it then confirms that lock is still the one in place and replaces it in one atomic rename.
 * Markers stay until the new holder releases, so a late second recovery of the same writer finds one and stops.
 */
async function acquire(directory: string, recover: boolean): Promise<string> {
  const writer = randomBytes(16).toString("hex"), path = join(directory, LOCK), content = JSON.stringify({ format: FORMAT, writer });
  const create = async (to: string) => { const handle = await open(to, "wx", 0o600); try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); } };
  try { await create(path); await syncFolder(directory); return writer; }
  catch (error) { if (!exists(error)) throw error; }
  if (!recover) throw new ArchiveError("locked", "Another writer holds this archive, or one stopped without releasing it. Wait for it, or confirm that its process has stopped to take over.");
  const tagOf = async () => { try { return createHash("sha256").update(await readFile(path)).digest("hex"); } catch (error) { if (absent(error)) return null; throw error; } };
  const stopped = await tagOf(), first = new ArchiveError("locked", "Another recovery took this archive over first.");
  if (stopped === null) throw first;
  const marker = join(directory, `.${stopped}${SUPERSEDED}`), next = join(directory, `.${writer}.lock`);
  try { await (await open(marker, "wx", 0o600)).close(); } catch (error) { if (exists(error)) throw first; throw error; }
  if (await tagOf() !== stopped) { await unlink(marker).catch(() => {}); throw first; }
  try { await create(next); await rename(next, path); } catch (error) { await unlink(next).catch(() => {}); await unlink(marker).catch(() => {}); throw error; }
  await syncFolder(directory);
  return writer;
}

export async function openSealedArchive(directory: string, options: ArchiveOpen): Promise<SealedArchive> {
  const master = archiveKey(options.key);
  let writer: string | null = null, released = false;
  if (options.mode === "create") await mkdir(directory, { recursive: true, mode: 0o700 });
  if (options.mode !== "read") {
    try { writer = await acquire(directory, options.recover?.processConfirmedStopped === true); }
    catch (error) { if (absent(error)) throw new ArchiveError("missing", "There is no archive in that directory."); throw error; }
  } else if (await lockHolder(directory) !== null) throw new ArchiveError("locked", "A writer holds this archive, or one stopped without releasing it. It is not read until that is settled.");
  const release = async () => {
    if (!writer || released) return;
    released = true;
    if (await lockHolder(directory) !== writer) return;
    for (const name of await readdir(directory)) if (name.endsWith(SUPERSEDED)) await unlink(join(directory, name)).catch(() => {});
    await unlink(join(directory, LOCK)).catch(() => {});
  };
  try { return await opened(); } catch (error) { await release(); throw error; }

  async function opened(): Promise<SealedArchive> {
  const owned = async () => { if (released || await lockHolder(directory) !== writer) throw new ArchiveError("locked", "This writer no longer holds the archive. It stops here."); };
  async function durableWrite(name: string, bytes: Uint8Array) {
    const partial = join(directory, `.${writer}-${randomBytes(12).toString("hex")}${PARTIAL}`);
    try {
      const handle = await open(partial, "wx", 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
      await options.beforePublish?.();
      // Checked immediately before publication: a writer that was taken over publishes nothing more.
      await owned();
      // `link` never replaces: a record is written once.
      await link(partial, join(directory, name));
    } finally { await unlink(partial).catch(() => {}); }
    await syncFolder(directory);
  }
  // Writes and the completion run one after another, so a completion never counts a record still being written.
  let tail: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(work: () => Promise<T>): Promise<T> => { const next = tail.then(work, work); tail = next.catch(() => {}); return next; };
  let header: { format: string; version: 1; id: string; salt: string; check: string };
  const derive = (salt: Buffer, purpose: string) => Buffer.from(hkdfSync("sha256", master, salt, `${FORMAT}:v1:${purpose}`, 32));
  const headerCheck = (id: string, salt: Buffer) => createHmac("sha256", derive(salt, "header")).update(`${FORMAT}:v1:${id}`).digest("hex");
  let raw: Buffer | null = null;
  try { raw = await readFile(join(directory, HEADER)); } catch (error) { if (!absent(error)) throw error; }
  if (!raw) {
    if (options.mode !== "create") throw new ArchiveError("missing", "There is no archive in that directory.");
    if ((await readdir(directory)).some(name => name !== LOCK)) throw new ArchiveError("exists", "The archive directory is not empty.");
    const id = randomBytes(16).toString("hex"), salt = randomBytes(32);
    header = { format: FORMAT, version: 1, id, salt: salt.toString("base64"), check: headerCheck(id, salt) };
    await durableWrite(HEADER, Buffer.from(JSON.stringify(header)));
  } else {
    if (options.mode === "create") throw new ArchiveError("exists", "The archive directory already holds an archive.");
    try { header = JSON.parse(raw.toString("utf8")) as typeof header; } catch { throw new ArchiveError("tampered", "The archive header is not readable."); }
    if (header.format !== FORMAT || header.version !== 1 || !/^[0-9a-f]{32}$/.test(String(header.id)) || typeof header.salt !== "string" || typeof header.check !== "string") throw new ArchiveError("tampered", "The archive header is not readable.");
    const expected = Buffer.from(headerCheck(header.id, Buffer.from(header.salt, "base64"))), given = Buffer.from(header.check);
    if (expected.byteLength !== given.byteLength || !timingSafeEqual(expected, given)) throw new ArchiveError("wrong_key", "The key does not open this archive, or its header was altered.");
  }
  const salt = Buffer.from(header.salt, "base64"), sealing = derive(salt, "records"), naming = derive(salt, "names");
  const fileOf = (logical: string) => createHmac("sha256", naming).update(logical).digest("hex") + SUFFIX;
  // A record is bound to this archive and to its file name, which is the keyed hash of its logical name.
  const boundFile = (file: string) => Buffer.from(`${FORMAT}:v1:${header.id}:${file}`), bound = (logical: string) => boundFile(fileOf(logical));
  const listing = async () => (await readdir(directory)).filter(name => name.endsWith(SUFFIX)).sort();
  // A partial file is ciphertext from an interrupted write. It is never read. Only the lock holder removes one,
  // and every other writer is by then finished or attested stopped.
  if (writer) { await owned(); for (const name of await readdir(directory)) if (name.endsWith(PARTIAL)) await unlink(join(directory, name)).catch(() => {}); }

  const read = (logical: string) => readFileNamed(fileOf(logical));
  async function readFileNamed(file: string): Promise<Buffer | null> {
    let sealed: Buffer;
    try { sealed = await readFile(join(directory, file)); } catch (error) { if (absent(error)) return null; throw error; }
    if (sealed.byteLength < 28) throw new ArchiveError("tampered", "An archive record was altered.");
    const opener = createDecipheriv("aes-256-gcm", sealing, sealed.subarray(0, 12));
    opener.setAAD(boundFile(file));
    opener.setAuthTag(sealed.subarray(sealed.byteLength - 16));
    try { return Buffer.concat([opener.update(sealed.subarray(12, sealed.byteLength - 16)), opener.final()]); }
    catch { throw new ArchiveError("tampered", "An archive record was altered, moved or belongs to another archive."); }
  }
  const completion = async () => { const bytes = await read("complete"); return bytes ? JSON.parse(bytes.toString("utf8")) as Completion : null; };
  const write = (logical: string, plain: Uint8Array) => inOrder(() => writeNow(logical, plain));
  async function writeNow(logical: string, plain: Uint8Array, closing = false) {
    if (options.mode === "read") throw new ArchiveError("sealed", "This archive was opened for reading.");
    if (!closing && await completion()) throw new ArchiveError("sealed", "This archive is complete. Nothing can be added.");
    const nonce = randomBytes(12), sealer = createCipheriv("aes-256-gcm", sealing, nonce);
    sealer.setAAD(bound(logical));
    const sealed = Buffer.concat([nonce, sealer.update(plain), sealer.final(), sealer.getAuthTag()]);
    try { await durableWrite(fileOf(logical), sealed); }
    catch (error) {
      if (!exists(error)) throw error;
      // A restarted run writes the same record again. Identical content is accepted; anything else is refused.
      const held = await read(logical);
      if (!held || !held.equals(Buffer.from(plain))) throw new ArchiveError("conflict", "The archive already holds a different record in that place.");
    }
  }
  const namesDigest = (names: string[]) => createHash("sha256").update(names.join("\n")).digest("hex");
  if (options.mode === "read") {
    const done = await completion();
    if (!done) throw new ArchiveError("incomplete", "The archive was never completed.");
    const names = await listing();
    if (names.length !== done.files || namesDigest(names.filter(name => name !== fileOf("complete"))) !== done.names) throw new ArchiveError("tampered", "The archive does not hold exactly the records it was completed with.");
    // Every record is authenticated before anything is used.
    for (const name of names) await readFileNamed(name);
  }
  const json = async <T>(logical: string) => { const bytes = await read(logical); return bytes ? JSON.parse(bytes.toString("utf8")) as T : null; };
  const objectLogical = (key: string) => `object:${createHash("sha256").update(key).digest("hex")}`;

  return {
    writeChunk: chunk => write(chunkName(chunk.table, chunk.index), Buffer.from(JSON.stringify(chunk))),
    readChunk: (table, index) => json<RowChunk>(chunkName(table, index)),
    async writeObject(epoch, key, bytes) {
      // One record holds the label and the bytes, so they cannot be paired differently.
      const label = Buffer.from(JSON.stringify({ epoch, key })), length = Buffer.alloc(4);
      length.writeUInt32BE(label.byteLength);
      await write(objectLogical(key), Buffer.concat([length, label, bytes]));
    },
    async readObject(key) {
      const record = await read(objectLogical(key));
      if (!record) return null;
      const size = record.readUInt32BE(0), label = JSON.parse(record.subarray(4, 4 + size).toString("utf8")) as { epoch: string; key: string };
      return label.key === key ? { epoch: label.epoch, bytes: new Uint8Array(record.subarray(4 + size)) } : null;
    },
    writeManifest: manifest => write("manifest", Buffer.from(JSON.stringify(manifest))),
    async readManifest() { const manifest = await json<Manifest>("manifest"); if (!manifest) throw new ArchiveError("incomplete", "The archive has no manifest."); return manifest; },
    writeRecord: (name, value) => write(recordName(name), Buffer.from(JSON.stringify(value))),
    readRecord: <T>(name: string) => json<T>(recordName(name)),
    complete: (kind, summary) => inOrder(async () => {
      if (options.mode === "read") throw new ArchiveError("sealed", "This archive was opened for reading.");
      let done = await completion();
      if (!done) {
        await owned();
        const names = await listing();
        done = { version: 1, kind, files: names.length + 1, names: namesDigest(names), summary };
        await writeNow("complete", Buffer.from(JSON.stringify(done)), true);
      }
      await release();
      return done;
    }),
    completion,
    close: () => inOrder(release),
  };
  }
}
