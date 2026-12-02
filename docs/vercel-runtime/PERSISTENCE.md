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

## Hosted synthetic mode: what is wired, and what is not proven

Wired and tested locally: explicit settings, the restore gate, the directory archive, the workflow and the CLI (see docs/architecture.md and the matrix in docs/design.md). Nothing below has been run, because no store or credential exists and none has been requested.

Bootstrap, once approved (synthetic data only):

1. Provision one Turso database and one private Blob store for the preview. Record that neither holds anything.
2. `npm run persistence -- synthetic-export --archive <new directory>`; keep the printed manifest digest.
3. With `ORON_PERSISTENCE_SCOPE=hosted-synthetic` and the three store settings in the operator shell: `npm run persistence -- restore --archive <directory> --digest <digest> --init-schema`. Exit 0 means verified; exit 3 lists findings.
4. Run the contract suites against the hosted store (integration blocker 1).
5. Set the four settings and `ORON_VERCEL_STORAGE=hosted-synthetic` on the preview environment only, then `npm run persistence -- status --digest <digest>`.

Integration blockers:

1. **No hosted contract run exists.** `tests/persistence-contract.test.ts` opens `:memory:` and a fake Blob port. It needs an opt-in variant that reads the hosted settings and uses a disposable prefix; that is not written, because it cannot be exercised here.
2. **libSQL over HTTP is untested.** Batch atomicity, `rowsAffected`, the `RETURNING` correction, `executeMultiple` for the schema, and interactive behaviour under concurrency are verified on the embedded engine only.
3. **The Blob wire behaviour is untested.** `get` with `useCache: false` on a private store, the not-found error name, list ordering and cursor stability, overwrite visibility, and whether pathnames containing `~` and `:` are accepted are taken from the 2.9.0 type declarations.
4. **Restore is not resumable across a Blob-side failure without a rerun**, and reads every object fully into memory twice (check, then use). Fine for synthetic data; the real migration needs a size bound or streaming digests.
5. **Gate cost.** A failed check is retried on every call, and each host process checks once after it passes. A store altered after certification is not re-verified by the host.
6. **The gate rejects non-synthetic identities by design.** The real migration needs a different, reviewed gate and a secure identity link; this mode cannot be reused for it.
7. **Per-function limits.** The 4.5 MB request limit and function duration apply to this mode as to the fixture; chat uploads above the limit are not staged.

8. **The pair claim on hosted Blob is untested.** It relies on `allowOverwrite: false` refusing an existing pathname atomically under concurrency, on a leading `.` being an accepted pathname, and on an uncached read immediately after the write. The local race test proves the protocol on a fake port, not the provider's atomicity. A damaged or foreign marker needs manual removal before a rerun; a losing database keeps a restore record that only a different, empty object store can complete.
9. **The existing empty private Preview Blob store** can be the target once the database exists; until then nothing can be restored or certified, because certification needs both stores.

## Transient transport state (added on `codex/oron-vercel-attachments`)

Staged chat attachments are rows (`records.kind = 'chat-upload-staging'`) and objects (`chat-upload-staging/`) that exist only while a browser assembles one message. They are not part of a snapshot. `exportSnapshot` refuses a source that holds any (`transient_state`), before it reads a table. `purgeTransientState` (`site/lib/host/persistence/transient.ts`) is a default-disabled operator action bound to one freeze epoch and token: it needs a drained freeze, takes one durable claim (`migration:transient-purge-claim`) that makes `thaw` fail until the proof is written, can be resumed or released after a crash, and records an epoch-bound proof (`migration:transient-purge`). Transient rows and objects are outside the snapshot namespace; the freeze digest ignores them and an export still refuses a source that holds any. Sites never creates this state, so an export from Sites is unaffected. Details: [ATTACHMENTS.md](ATTACHMENTS.md).

## Write freeze: unresolved gates

1. **No control path for the Sites source.** The CLI reaches the hosted synthetic store only. How an operator starts and ends a freeze on the Sites database (it must not be a public route) is undecided.
2. **A freeze is not exercised under `next start`.** The compiled Sites Worker is covered with a freeze; compiled Next is covered with the fence on and no freeze only.
3. **Outbound fence coverage.** It is the global `fetch`. A mutating provider call sent as `GET`, a `fetch` reference captured before the fence turned on, or non-`fetch` egress would be outside it. The Telegram update context still passes already-started promises (`retainStarted`); converting the agent's post-answer work to factories means editing the model loop and was left out.
4. **Pages.** A page that writes while rendering (the first-owner link, workspace state) shows an error during a freeze.
5. **Digest cost.** The source digest runs a full in-memory export. Real data needs the streaming form.
6. **Cost when on.** Each writing request adds two statements (admit, release). Not measured on D1.
7. **Admission with an unknown outcome.** If the admit statement's response is lost, the row may remain; the drain then fails closed and needs `release-admission`.
8. **Fetch-backed SQL under a freeze is qualified on a synthetic port only.** The combined fixture proves the transport split with a port that sends every statement as a POST, and the real libSQL web client is shown to honour the transport it is given. The same run against hosted Turso is still to do before hosted use.
9. **Provider reads sent as POST are refused during a freeze** (MCP `oron_status`). A narrow, named allow-list of read-only provider calls would reopen them; it is not built, because it is an exception to the outbound fence and needs a decision.
