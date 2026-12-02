# Persistence for the Vercel host: evaluation and rehearsal

Status: evaluation **verified offline** where a row says so, everything about a hosted Turso database or a hosted Blob store is **unverified**. No store was provisioned, no credential exists and no production data was read. This file was written before the adapter code; the choice at the end follows from the constraints.

Candidate: a Vercel Marketplace Turso (libSQL, SQLite compatible) database behind the D1 contract, and a private Vercel Blob store behind the R2 contract.

## What Oron needs from the D1 contract

Taken from the code, not assumed: `prepare().bind()` with `first`, `all`, `run`, `raw`; `batch` as one atomic transaction; `meta.changes` per statement, read after `INSERT OR IGNORE`, `ON CONFLICT DO UPDATE ... WHERE` and guarded `UPDATE` (leases, compare-and-swap, the scheduler tick lock); `RETURNING` (jobs, learning outbox, code graph claims, commitment outcomes); SQLite JSON functions and the `->>` operator, including in partial indexes; `unixepoch()`; read-your-writes immediately after a write. Three tables: `keys`, `records`, `telegram_updates`. Text and integer columns only.

## Database findings

Probe: `@libsql/client` 0.18.0 with an in-memory database (the same libSQL engine, local driver).

| Requirement | libSQL result | Consequence |
| --- | --- | --- |
| Atomic batch | `batch(statements, "write")` rolled back fully on a failing statement | Maps directly |
| Per-statement changes | `rowsAffected` per result: insert 1, stale compare-and-swap 0, ignored insert 0, read after a write 0 | Maps directly |
| **`RETURNING` changes** | `UPDATE ... RETURNING` reported `rowsAffected` 0 with one row returned | **Parity breaking if unhandled.** D1 reports the change. The adapter reports the returned row count for a statement with `RETURNING` when the driver reports 0. This is exact for single-table writes without triggers, which is all Oron has |
| **Integers above 2^53** | The driver throws on read in its default mode; D1 returns a rounded number | **Parity breaking by design, kept.** Oron stores millisecond times and counters, far below the limit. The adapter keeps the throwing mode: failing is safer than silent rounding. Export casts integers to text so a manifest is exact |
| `undefined` bind | Rejected, as D1 does | The adapter raises the same `D1_TYPE_ERROR` text before the driver |
| JSON functions, `->>`, `unixepoch()` | Supported | None |
| Single winner for concurrent `INSERT OR IGNORE` | One winner of three | Maps directly |
| Blob columns | Returned as `ArrayBuffer`; D1 returns number arrays | Not used by Oron. Export refuses blob and real values rather than guess |
| `exec` of several statements | `executeMultiple` | Used only for schema |
| **Read-your-writes** | Holds for a single primary. A Turso embedded replica or read replica can serve a stale read after a write | **Parity breaking if replicas are used.** Leases and compare-and-swap require the primary. The adapter must be given a primary HTTP client only; `withSession` returns the same primary. No embedded replica, and none is possible on a read-only function filesystem anyway |
| **Interactive transactions** | Available in the driver, hold a connection | Not exposed. The D1 contract has none and Oron's correctness does not depend on them |
| Hosted batch and `rowsAffected` over HTTP (Hrana) | **Not verified.** The local driver and the hosted protocol are different code paths | The contract suite in `tests/persistence-contract.test.ts` must be run against a real preview database before it holds any data. This is a gate, not an assumption |
| Limits, latency, plan quotas | **Not verified** | Each statement is a network round trip from a function; batches are one. Measure in the private preview |

## Object store findings

Source: the `@vercel/blob` 2.9.0 type declarations and their documentation comments. The SDK needs a token and a network store, so nothing below was executed against Blob.

| Requirement | Blob behaviour (documented) | Consequence |
| --- | --- | --- |
| Private objects | `access: 'private'` on `put` and `get`; reads need the store token | Maps directly. The adapter hardcodes `private` and never returns a URL |
| Overwrite | `put` fails on an existing pathname unless `allowOverwrite` is set; R2 overwrites | The adapter sets `allowOverwrite: true` and `addRandomSuffix: false`, so a key is exactly the key |
| **Custom and HTTP metadata** | `put` accepts `contentType` only. There is no custom metadata and `contentDisposition` is derived by the service | **Parity breaking for `contentDisposition`.** Oron writes it for chat attachments but never reads it back: downloads recompute it from the attachment record (`fetchChatAttachment`). The adapter stores `contentType`, and restore verification reports `contentDisposition` as a named, not-preserved field instead of ignoring it. An R2 feature Oron does not use today, `customMetadata`, is refused by the adapter with an error |
| **Key alphabet** | Pathnames are URL paths. Oron keys contain `:` and `%` (`captures/<owner>/...`, `chat-attachments/<encodeURIComponent(owner)>/...`, `inbox-images/...`) | **Parity risk, not verifiable offline.** The adapter escapes every byte outside `A-Z a-z 0-9 . _ - /` as `~XX` and reverses it on list. The escape is per character, so every prefix listing keeps its meaning |
| Bounded pagination | `list({ prefix, limit, cursor })`, default and maximum 1000, `hasMore` and `cursor` | Maps to R2 `limit`, `cursor`, `truncated`. The adapter caps `limit` at 1000 |
| Batch delete | `del` accepts one or many pathnames | Maps to `delete(key | key[])` |
| ETag | Present, opaque; R2's is an MD5 | Oron does not read ETags. Manifests use their own SHA-256 |
| **Read after write** | `get` can be served from a cache unless `useCache: false` | The adapter always passes `useCache: false` |
| **Request size** | Server uploads pass through the function body limit (4.5 MB by default) | Unchanged from phase 1: the 6 MiB chat upload limit needs authenticated direct-to-private-storage staging. Not built here |
| Conditional writes | `ifMatch` on `put` and `del` | Not needed by Oron today; not exposed |

## Choice

Adopt the candidate behind two narrow ports, with the constraints above enforced in the adapters rather than left to callers:

- `site/lib/host/persistence/libsql-d1.ts`: the D1 contract over a `SqlPort` that the `@libsql/client` `Client` satisfies structurally. Primary only, `RETURNING` change correction, D1 error text for `undefined`.
- `site/lib/host/persistence/blob-r2.ts`: the R2 contract over a `BlobPort` that the `@vercel/blob` functions satisfy structurally. Private only, reversible key escaping, no cache, `contentType` only.

Nothing binds them to a running host yet. The Vercel composition still serves the phase 1 in-memory fixtures and the Sites composition is untouched. Binding needs a provisioned store, credentials from their owner and the hosted contract run, all gated.

`@libsql/client` is a development dependency only, used to run the contract suite against the real engine in memory. `@vercel/blob` is not installed: it cannot run offline, so the adapter is tested against an in-memory port that enforces the documented behaviour above. That is fixture evidence, not Blob evidence.

## Export, import and restore verification (rehearsal)

Implemented in `site/lib/host/persistence/rehearsal.ts` and exercised only with synthetic rows and objects.

- **Epoch.** Each export has a random epoch. Every row chunk, the object list and the manifest carry it. Import refuses a part from another epoch, and refuses a target that already holds a restore from another epoch.
- **Row manifest.** Per table: columns, row count, an ordered list of chunk digests and a table digest. A chunk is at most 200 rows read by keyset pagination on the primary key. A row is encoded as typed text values (`typeof` plus `CAST(... AS TEXT)`), so integers are exact. Blob and real values stop the export.
- **Object manifest.** Per object: key, size, SHA-256, `contentType`, `contentDisposition`, listed in bounded pages.
- **Schema.** A digest of the normalised `sqlite_master` definitions. Source and target must match, and a table outside the known inventory stops the export.
- **Quiet source.** Row counts and the newest `updated_at` per table are read before and after the export. A change means a writer was active and the export is discarded. The real cutover additionally stops the Sites writer (gate 9 in MIGRATION.md); this check is the detector, not the stop.
- **Restore lease.** The target holds `migration:restore` in `keys`: epoch, manifest digest, lease token, expiry and status. Every import batch carries a guard statement that violates a constraint, and so rolls the batch back, unless that exact unexpired lease is still current. A stale or stolen lease cannot write.
- **Protected restore.** The operator supplies the expected manifest digest out of band. The target must be empty of application rows or hold the same restore. An existing row or object that differs from the manifest stops the restore; an identical one is skipped, so a rerun changes nothing.
- **Verification.** The target's row and object manifests are recomputed and compared with the source's. Every object key found in a record must exist and must belong to the record's owner. Only then is the restore marked `verified`, under the same lease. `assertRestoreVerified` is the check a future composition must pass before binding the store.

Manifests hold digests and keys, not values, but keys contain account IDs. Chunks hold the data. Both stay in owner-controlled storage in a real run; in the rehearsal they exist only in memory.

## Not done, and gated

- Hosted Turso and hosted Blob contract runs, plan limits and latency.
- Any binding of these adapters in the Vercel composition, and the credentials for it.
- A real export from Sites D1 and R2. The rehearsal reads through the D1 and R2 contracts, so it applies to the Sites bindings, but it has never touched them.
- Direct-to-storage upload staging for the 6 MiB limit.
