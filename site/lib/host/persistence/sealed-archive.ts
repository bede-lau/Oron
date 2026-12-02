/**
 * An archive in one owner-chosen directory, sealed under a key only the owner holds. Every record (manifest,
 * row chunk, object bytes with their label, plan record, completion) is one AES-256-GCM file whose name is a
 * keyed hash of its logical name, so neither content, table names nor object keys are readable on disk.
 * Each record is bound to this archive and to its name: a file moved, renamed, altered or taken from another
 * archive fails to open, and a completed archive is authenticated in full when it is opened for reading. For the private CLI only; no host composition imports this module.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { link, mkdir, open, readFile, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Archive, Manifest, RowChunk } from "./rehearsal";

export class ArchiveError extends Error {
  readonly code: "wrong_key" | "tampered" | "incomplete" | "sealed" | "exists" | "conflict" | "missing";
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
};

const HEADER = "archive.json", SUFFIX = ".sealed", PARTIAL = ".partial", FORMAT = "oron-sealed-archive";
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

async function durableWrite(directory: string, name: string, bytes: Uint8Array) {
  const partial = join(directory, `.${randomBytes(12).toString("hex")}${PARTIAL}`);
  try {
    const handle = await open(partial, "wx", 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    // `link` never replaces: a record is written once.
    await link(partial, join(directory, name));
  } finally { await unlink(partial).catch(() => {}); }
  const folder = await open(directory, "r");
  try { await folder.sync(); } catch { /* not every platform syncs a directory */ } finally { await folder.close(); }
}

export async function openSealedArchive(directory: string, options: { key: Uint8Array; mode: "create" | "resume" | "read" }): Promise<SealedArchive> {
  const master = archiveKey(options.key);
  let header: { format: string; version: 1; id: string; salt: string; check: string };
  const derive = (salt: Buffer, purpose: string) => Buffer.from(hkdfSync("sha256", master, salt, `${FORMAT}:v1:${purpose}`, 32));
  const headerCheck = (id: string, salt: Buffer) => createHmac("sha256", derive(salt, "header")).update(`${FORMAT}:v1:${id}`).digest("hex");
  let raw: Buffer | null = null;
  try { raw = await readFile(join(directory, HEADER)); } catch (error) { if (!absent(error)) throw error; }
  if (!raw) {
    if (options.mode !== "create") throw new ArchiveError("missing", "There is no archive in that directory.");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if ((await readdir(directory)).length) throw new ArchiveError("exists", "The archive directory is not empty.");
    const id = randomBytes(16).toString("hex"), salt = randomBytes(32);
    header = { format: FORMAT, version: 1, id, salt: salt.toString("base64"), check: headerCheck(id, salt) };
    await durableWrite(directory, HEADER, Buffer.from(JSON.stringify(header)));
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
  // A partial file is ciphertext from an interrupted write. It is never read.
  if (options.mode !== "read") for (const name of await readdir(directory)) if (name.endsWith(PARTIAL)) await unlink(join(directory, name)).catch(() => {});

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
  async function write(logical: string, plain: Uint8Array, closing = false) {
    if (options.mode === "read") throw new ArchiveError("sealed", "This archive was opened for reading.");
    if (!closing && await completion()) throw new ArchiveError("sealed", "This archive is complete. Nothing can be added.");
    const nonce = randomBytes(12), sealer = createCipheriv("aes-256-gcm", sealing, nonce);
    sealer.setAAD(bound(logical));
    const sealed = Buffer.concat([nonce, sealer.update(plain), sealer.final(), sealer.getAuthTag()]);
    try { await durableWrite(directory, fileOf(logical), sealed); }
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
    async complete(kind, summary) {
      const held = await completion();
      if (held) return held;
      const names = await listing(), done: Completion = { version: 1, kind, files: names.length + 1, names: namesDigest(names), summary };
      await write("complete", Buffer.from(JSON.stringify(done)), true);
      return done;
    },
    completion,
  };
}
