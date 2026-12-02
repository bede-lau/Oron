/**
 * A durable archive in one operator-chosen directory, for the private CLI only. No host composition imports
 * this module, so a running host never reads or writes local files.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Archive, Manifest, RowChunk } from "./rehearsal";

const PRIVATE_FILE = { mode: 0o600, flag: "wx" } as const;
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const objectName = (key: string) => createHash("sha256").update(key).digest("hex");
const chunkName = (table: string, index: number) => {
  if (!/^[a-z_]+$/.test(table) || !Number.isInteger(index) || index < 0) throw new Error("Not an archive chunk name.");
  return `${table}-${index}.json`;
};

export type FileArchive = Archive & { writeManifest(manifest: Manifest): Promise<void>; readManifest(): Promise<Manifest> };

/** `create` requires a new or empty directory; files are written once and never replaced. */
export async function openFileArchive(directory: string, options: { create: boolean }): Promise<FileArchive> {
  if (options.create) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if ((await readdir(directory)).length) throw new Error("The archive directory is not empty.");
    await mkdir(join(directory, "chunks"), { mode: 0o700 });
    await mkdir(join(directory, "objects"), { mode: 0o700 });
  }
  const read = async (path: string) => { try { return await readFile(join(directory, path)); } catch (error) { if (absent(error)) return null; throw error; } };
  return {
    async writeChunk(chunk) { await writeFile(join(directory, "chunks", chunkName(chunk.table, chunk.index)), JSON.stringify(chunk), PRIVATE_FILE); },
    async readChunk(table, index) { const bytes = await read(join("chunks", chunkName(table, index))); return bytes ? JSON.parse(bytes.toString("utf8")) as RowChunk : null; },
    async writeObject(epoch, key, bytes) {
      const name = objectName(key);
      await writeFile(join(directory, "objects", `${name}.bin`), bytes, PRIVATE_FILE);
      await writeFile(join(directory, "objects", `${name}.json`), JSON.stringify({ epoch, key }), PRIVATE_FILE);
    },
    async readObject(key) {
      const name = objectName(key), label = await read(join("objects", `${name}.json`)), bytes = await read(join("objects", `${name}.bin`));
      if (!label || !bytes) return null;
      const { epoch, key: stored } = JSON.parse(label.toString("utf8")) as { epoch: string; key: string };
      return stored === key ? { epoch, bytes: new Uint8Array(bytes) } : null;
    },
    async writeManifest(manifest) { await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest), PRIVATE_FILE); },
    async readManifest() {
      const bytes = await read("manifest.json");
      if (!bytes) throw new Error("The archive has no manifest.");
      return JSON.parse(bytes.toString("utf8")) as Manifest;
    },
  };
}
