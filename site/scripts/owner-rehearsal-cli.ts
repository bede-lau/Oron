/**
 * The owner-run rehearsal CLI. Private and local: it reads the session, the grant and the archive key from
 * files only the owner can read, and prints digests and counts, never data. See docs/vercel-runtime/OWNER-REHEARSAL.md.
 */
import { randomBytes } from "node:crypto";
import { lstat, open, readFile } from "node:fs/promises";
import { runOwnerRehearsal } from "../lib/host/cutover/owner-rehearsal";
import { createFixtureD1 } from "../lib/host/vercel/fixture-d1";
import { createFixtureR2 } from "../lib/host/vercel/fixture-r2";
import { FIXTURE_SCHEMA } from "../lib/host/vercel/fixture-schema";

/** A regular file, not a link, owned by this user, readable by no one else, and small. */
export async function readPrivateFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > 16 * 1024) throw new Error("not a private file");
  if (process.platform !== "win32" && ((info.mode & 0o077) !== 0 || (typeof process.getuid === "function" && info.uid !== process.getuid()))) throw new Error("not a private file");
  return new Uint8Array(await readFile(path));
}
export async function writePrivateFile(path: string, bytes: Uint8Array) {
  const handle = await open(path, "wx", 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
}

if (process.argv[1] && /owner-rehearsal-cli\.ts$/.test(process.argv[1])) {
  process.exitCode = await runOwnerRehearsal(process.argv.slice(2), {
    env: process.env, readPrivateFile, writePrivateFile, fetch: globalThis.fetch, now: Date.now,
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), randomBytes: size => new Uint8Array(randomBytes(size)),
    fixtureStores: () => ({ db: createFixtureD1(FIXTURE_SCHEMA, () => {}), bucket: createFixtureR2() }),
    out: line => console.log(line),
  });
}
