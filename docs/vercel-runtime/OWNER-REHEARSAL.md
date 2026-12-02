# Owner-run rehearsal and the sealed archive

Status: implemented and verified on fixture hosts with invented data only. Never run against the live Site, a hosted store or a real session. Closed unless `ORON_OWNER_REHEARSAL=synthetic`.

## What it is

A private CLI for the owner's own machine (`npm run owner-rehearsal -- <command>`, in `site/`):

| Command | Network | What it does |
| --- | --- | --- |
| `keygen --key-file` | none | Creates the 32-byte archive key in a new private file. Never prints it, never replaces a file. |
| `forward --origin --archive --session-file --grant-file --key-file [--drain-seconds]` | pinned origin | Freezes the source (or continues in the freeze it holds), waits for the drain, exports through the operator surface into a sealed archive, checks the seal before and after, completes the archive. The source stays frozen. |
| `status`, `thaw --epoch`, `teardown` | pinned origin | The operator surface controls. |
| `reverse-plan --baseline --current --plan --key-file --source-epoch --source-digest --target-epoch [--not-kept contentDisposition]` | none | Reads two completed export archives and writes a sealed plan: the reverse delta, and the host-local sign-in backup as a separate record. |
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
- Writes: sealed in memory, written to a `.partial` file (ciphertext only), synced, hard-linked into place. A record is never replaced. A restarted run that writes the same content is accepted; different content is refused. Leftover partials are deleted and never read.
- Completion records the number and names of files. Opening for reading requires completion, the exact file set, and authenticates every record first. A completed archive accepts no write.

## Restart

`forward` stores a run record (origin, freeze epoch, export epoch, creation time) first. A second run on the same directory continues in the same freeze with the same epoch and time, so identical records are rewritten harmlessly. A completed archive answers from its completion record without any request.

## Rollback checks asked for with this work

- **Host-local identity mapping.** Each export archive holds its own `host-local-backup` record. The plan holds the last known mapping of the store that took over as its own record, never in the delta. After the reverse the receiving store keeps its own rows under `identity-link:` and takes none.
- **`contentDisposition`.** With `--not-kept contentDisposition` the plan counts objects whose value is kept on Sites and objects created without one. Downloads build the header from the attachment record; the test calls the real download function on the store that took over and on the store after the reverse and gets identical headers and bytes.

## Verified (fixture)

`tests/owner-rehearsal.test.ts`, 5 tests: closed by default; secrets refused as arguments; private-file rules; exact origin; redirects (301, 302, 303, 307, 308) refused with one request and none elsewhere; a run cut off part way, restarted and completed; no readable name or content in any file; no temporary file left; reopen and restore from the sealed archive; a changed byte in every record, a removed, added or swapped file, an altered header and a wrong key all refused; forward of both sides, plan, offline reverse, download parity.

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
