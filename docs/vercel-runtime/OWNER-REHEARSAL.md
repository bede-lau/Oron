# Owner-run rehearsal and the sealed archive

Status: implemented and verified on fixture hosts with invented data only. Never run against the live Site, a hosted store or a real session. Closed unless `ORON_OWNER_REHEARSAL=synthetic`.

## What it is

A private CLI for the owner's own machine (`npm run owner-rehearsal -- <command>`, in `site/`):

| Command | Network | What it does |
| --- | --- | --- |
| `keygen --key-file` | none | Creates the 32-byte archive key in a new private file. Never prints it, never replaces a file. |
| `forward --origin --archive --session-file --grant-file --key-file [--drain-seconds] [--recover-stopped-writer]` | pinned origin | Freezes the source (or continues in the freeze it holds), waits for the drain, exports through the operator surface into a sealed archive, checks the seal before and after, completes the archive. The source stays frozen. |
| `status`, `thaw --epoch`, `teardown` | pinned origin | The operator surface controls. |
| `reverse-plan --baseline --current --plan --key-file --source-epoch --source-digest --target-epoch [--not-kept contentDisposition]` | none | Reads two completed export archives and writes a sealed plan: the reverse delta only. |
| `identity-backup --origin --archive --epoch --session-file --grant-file --key-file` | pinned origin | Reads only the durable identity mappings of a frozen, drained store through the operator surface and writes them to a sealed archive of their own. Not part of any export or plan. |
| `reverse-rehearse --baseline --current --plan --key-file` | none | On in-memory stores: restores the baseline, freezes, checks the archives yield exactly the plan's changes, applies and verifies them. Writes nothing to Sites. |

Output is one JSON line of digests, counts and codes. No row, key, object name or error cause is printed.

## Transport

- `--origin` must be exactly `https://host` or `https://host:port`. Anything else is refused before a request.
- Every request goes to `<origin>/api/operator-cutover` with redirects off. A 3xx answer, or an answer whose URL is another origin, is refused. The session and the grant are never sent anywhere else.
- The session file holds the value of the Cookie header the owner's browser sends to that origin. How the live Site's session is obtained and whether the platform accepts it from a non-browser client is **not verified**.

## Secrets

- The session, the grant and the key are read from files that must be regular files (no links), owned by the user, with no group or other access, at most 16 KiB.
- No option takes a secret. An argument named like one (`--session`, `--grant`, `--key`, `--token`, `--cookie`, `--secret`, `--authorization`) is refused. No environment variable is read for them.
- Every output line is passed through a filter that removes any loaded secret.

## Sealed archive (`lib/host/persistence/sealed-archive.ts`)

- Implements the existing `Archive` port, plus the manifest, named records and a completion record.
- One file per record: AES-256-GCM, a fresh nonce, keys derived from the owner's key and a per-archive salt with HKDF-SHA-256.
- File names are a keyed hash of the logical name, so table names and object keys are not on disk. Each record is bound to the archive id and its file name.
- `archive.json` is the only clear file: format, version, random id, salt, key check. It holds no data.
- Writes: sealed in memory, written to a `.partial` file (ciphertext only), synced, hard-linked into place. A record is never replaced. A restarted run that writes the same content is accepted; different content is refused.
- Completion records the number and names of files. Opening for reading requires completion, the exact file set, and authenticates every record first. A completed archive accepts no write.

## One writer

- Opening an archive for writing creates `writer.lock` exclusively and holds it until the run ends or completes the archive. The lock holds a random writer id and no secret.
- A second writer is refused (`locked`) and removes nothing. Only the lock holder deletes leftover `.partial` files. A read is refused while a lock exists.
- Writes and the completion run one after another inside a writer, so a completion counts every record and no record is published after it.
- A run that ends, also by an error, releases its lock. A process that is killed leaves it. Nothing on disk tells a paused process from a dead one, so the next run is refused until the owner passes `--recover-stopped-writer`, which is the attestation that the earlier process has stopped.
- The takeover creates a marker named after the exact lock it supersedes (exclusive, so one recovery wins), confirms that lock is still in place, and replaces it in one rename. The earlier writer checks the lock before publishing each record, so one that was only paused publishes nothing more and cannot complete.
- Limit: the check and the publication are two steps. A wrongly attested writer that is between them can still publish one record. A record that was not in the completed set fails the read.
- Limit: the lock is a plain file that coordinates honest processes. Someone who can write the directory can delete it; the sealed records and the completion still authenticate.

## Restart

`forward` stores a run record (origin, freeze epoch, export epoch, creation time) first. A second run on the same directory continues in the same freeze with the same epoch and time, so identical records are rewritten harmlessly. On a completed archive, `forward` releases the writer, opens the archive again for reading (every record and the exact file set are authenticated, and the manifest is compared with the completion), and only then reports `complete` and `verified`. An altered completed archive fails with no request sent. A fresh run does the same check after it completes.

## Rollback checks asked for with this work

- **Host-local rows are not exported.** The export filter is the integrated one (`lib/host/host-local.ts`): nothing under `migration:`, `host-oidc:`, `host-session:`, `identity-link:` or `vercel-scheduler:` is read, digested or archived, and staged upload rows and objects are refused or left out. No export archive and no plan holds a sign-in row. `buildDelta` refuses an export that does hold one.
- **Durable identity mappings, apart.** `identity-backup` reads only `identity-link:map:` and `identity-link:legacy:` rows (which provider account is which Oron account). Challenges, tickets, issued markers, spent proofs, sign-in attempts, sessions and scheduler rows are never read. The request needs the owner's session, the operator grant and the drained freeze epoch; the answer is sealed in transit and the archive is sealed under the owner's key, of kind `identity-backup`. The seal is checked before and after. Nothing restores it: putting mappings back on a host is not built.
- **`contentDisposition`.** With `--not-kept contentDisposition` the plan counts objects whose value is kept on Sites and objects created without one. Downloads build the header from the attachment record; the test calls the real download function on the store that took over and on the store after the reverse and gets identical headers and bytes.

## Verified (fixture)

`tests/owner-rehearsal.test.ts`, 6 tests: closed by default; secrets refused as arguments; private-file rules; exact origin; redirects (301, 302, 303, 307, 308) refused with one request and none elsewhere; a run cut off part way, restarted and completed; no readable name or content in any file; no temporary file left; reopen and restore from the sealed archive; a changed byte in every record, a removed, added or swapped file, an altered header and a wrong key all refused; forward of both sides, plan, offline reverse, download parity; an export and a plan with no host-local row while the store holds mappings, challenges, tickets, sessions and scheduler rows; the identity backup holding the two mapping rows only, refused without the session, without the grant and outside the held freeze; a completed archive altered in any record refused on a second run with no request; an overlapping writer refused with the partial file intact; a completion asked for during a write; three attested recoveries at once with one winner; a paused earlier writer publishing nothing after a takeover; the CLI refusing a left lock until the flag is passed.

## Not verified, and limits

- Nothing was run against the live Site, a real session, a real grant or a hosted store.
- The export of the store that took over uses the same operator surface; whether that surface is enabled on the Vercel side is a separate decision. `--source-digest` must be that store's drained freeze digest; the test passes the seal digest as a stand-in.
- The archive cannot detect being replaced as a whole by an older completed archive made with the same key. Compare the printed manifest digest.
- Opening a completed archive reads every record once; untested beyond fixture size.
- Memory: a record is sealed and opened whole in memory. Secrets are held in process memory for the run.
- File-mode checks do not apply on Windows.
- The `synthetic` gate is the setting plus a refusal of any export holding a non-synthetic identity. Real use needs a separate authorization and a change to that check.
- There is still no write path to Sites; a real reverse needs one, separately reviewed.

## Removal

Delete `lib/host/cutover/owner-rehearsal.ts`, `owner-transport.ts`, `lib/host/persistence/sealed-archive.ts`, `scripts/owner-rehearsal-cli.ts`, the test and the `owner-rehearsal` script. Nothing in a host imports them.
