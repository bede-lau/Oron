# D1 query-family diagnostic: design (before code)

Branch `codex/d1-diagnostic-1794143500` from GitHub `main` 61259c2b (Site v191 source, site tree 231c3fa8). Node v24.22.2 on the VM; the Site runs on Cloudflare Workers via the existing `cloudflare:workers` binding.

## Goal
Identify expensive D1 query families from execution metadata D1 already returns (`meta.rows_read`, `meta.rows_written`, `meta.duration`, `meta.changes`), without Cloudflare credentials, without recording SQL literals, bindings, personal data or full queries, disabled by default, bounded, owner-inspectable only, and provably a pass-through.

## Shape
- `site/lib/oron/d1-diagnostic.ts`
  - `familyOf(sql)`: string literals `'...'` -> `'?'`, numbers -> `?`, whitespace collapsed; key = 32-bit FNV-1a hex of the stripped text; `shape` = stripped text truncated to 160 chars; `verb` = first keyword; `table` = first identifier after FROM/INTO/UPDATE. Cached per SQL string (bounded map, 256 entries). Bindings are never read.
  - `wrapD1(binding)`: a Proxy over the real `D1Database` that overrides only `prepare` and `batch`; every other member passes through. Wrapped statements forward `bind` (returns a wrapped statement; values are forwarded, never inspected), `run`, `all`, `first`, `raw`. Results are returned as the very object D1 produced; errors are rethrown unchanged. After `run`/`all` settle, the result `meta` is added to the family; `first`/`raw` carry no D1 meta, so they add count and wall time only (`metaless`). `batch` unwraps to the real statements, calls the real `batch`, and attributes each result's `meta` to its statement's family.
  - Aggregate: in-isolate map of at most 64 families (`count`, `errors`, `rowsRead`, `rowsWritten`, `durationMs`, `maxRowsRead`, `maxDurationMs`, `metaless`), `overflow` counter for families beyond the bound, `since`. `snapshot()` sorts by `rowsRead` then `count`; `reset()` clears. Nothing is persisted and the diagnostic issues no D1 statements itself.
- `store.ts` `db()`: when `runtime().D1_QUERY_DIAGNOSTIC==='on'` return the cached wrapper for `env.DB` (one per binding), otherwise return `env.DB` itself (identity preserved, zero overhead). `OronEnv` gains `D1_QUERY_DIAGNOSTIC?:string`.
- Owner-only inspection in `app/api/[...path]/route.ts`: `GET /api/diagnostics/d1` (after `ownerUser(request)`) returns `{enabled, since, overflow, families:[...]}`; `DELETE /api/diagnostics/d1` resets. Disabled: `{enabled:false, families:[]}`.

## Proofs (tests, `tests/d1-diagnostic.test.ts`)
1. Pass-through: `run`/`all`/`first`/`raw`/`batch` return the identical objects the underlying binding returned (`===`); thrown errors are the same object; `exec` and unknown members reach the binding untouched.
2. Privacy: canary values in bindings and canary string literals in SQL never appear anywhere in `JSON.stringify(snapshot())`; shapes contain no quoted content and no digits.
3. Bounded: 100 distinct families -> 64 kept, `overflow` 36; the SQL cache stays at 256.
4. Concurrency: 60 interleaved statements across three families sum to exact counts and rows.
5. Errors: a failing statement counts under `errors`, still rethrows, later statements still record.
6. Disabled by default: with the flag unset `db()` is `env.DB` itself; with `on` it is a stable wrapper (same object across calls).
7. No behaviour change: the fixture `prepare` log shows exactly the caller's statements with the diagnostic on (the diagnostic adds none), and the inbox retention path scrubs the same rows with the diagnostic on and off.
8. Owner gate: unauthenticated `GET /api/diagnostics/d1` is 401; owner gets numbers and shapes only.

## Limitations stated up front
Per-isolate memory only (resets when the isolate recycles; each isolate holds its own counters). No per-route or per-segment attribution (no AsyncLocalStorage in this build). `first`/`raw` give no D1 metadata. `meta.rows_read` semantics are Cloudflare's. This complements, and does not replace, D1 Insights.

## Revision after review (before more code)

### What this diagnostic can and cannot attribute (stated as gaps, never as zero)
- Owner reads run in whichever isolate serves them. A `GET /api/diagnostics/d1` therefore returns only that isolate's counters, labelled `scope:'this-isolate'` with a random `isolateId`, so a reader can tell two isolates apart. It is not production-wide.
- `first()`/`raw()` return no D1 metadata. They are counted per family as `metaless` (count and wall time only) and the snapshot carries `unmeasured.metalessCalls`; their rows are unknown, not zero.
- Other Workers or consoles sharing the database are invisible here: `unmeasured.otherConsumers:'unknown'` is a fixed field in every snapshot.
- Statements passed to `batch()` that were not prepared through the wrapper are counted under the opaque family `unlisted-batch`.
- Per-request attribution without AsyncLocalStorage: a tick summary is the isolate delta between tick start and end, so statements from concurrent requests in the same isolate are included; the line says `scope:'isolate-delta'`.

### Identifiers: allowlisted and opaque, no SQL text
No shape text leaves the wrapper. A family is `{key, verb, table, kind}` where `key` is the FNV-1a hash of the literal-stripped statement text (computed and discarded, never stored or exposed), `verb` is one of `SELECT|INSERT|UPDATE|DELETE|OTHER`, `table` one of `records|keys|telegram_updates|contexts|other`, and `kind` the `records.kind` literal found in the statement only if it is in the fixed allowlist in `d1-diagnostic.ts` (the kinds this codebase defines), else `other`. Dynamic identifiers, literals and malformed text can never appear because nothing but these enumerations and a hash is kept. Mapping a `key` back to source happens offline: the cost-inventory fixture prints `key -> statement` for the routes it exercises (fixture only, never in production).

### Retrieval across isolates without extra D1 load
Three options were weighed:
1. Persist counters to D1 (keys row per isolate per minute): rejected, it adds writes to the overloaded database and changes what the diagnostic measures.
2. Owner GET only: kept, but it is one isolate's view (see gaps).
3. One numeric `console.log` line per scheduler tick when the flag is on (`Oron d1 families {isolateId, scope:'isolate-delta', totals, unmeasured, top:[{key,verb,table,kind,count,rowsRead,rowsWritten,durationMs}]}`), emitted from the tick route after `serviceTick` returns: zero D1 load, no change to the response body or to the worker, retrievable from the Site logs the host already reads, and it captures exactly the isolate that ran the tick. Kept. Web-request isolates that never run a tick are still covered only by option 2.
If both views are insufficient, the honest answer is that production-wide attribution needs D1 Insights (query-level rows_read across all consumers); this diagnostic narrows which families in this codebase are heavy per isolate and cannot see beyond it.

## Second revision after review: allowlisted families only, exception safety, coverage

- Removed the SQL-keyed `familyCache` and the FNV fingerprint. A family key is `verb:table:structure:kind` built only from the fixed enumerations `D1_VERBS`, `D1_TABLES`, `D1_STRUCTURES`, `D1_KINDS`; anything else is `unknown`. No statement text, identifier, literal or fingerprint of arbitrary SQL can be retained or emitted (tests walk every string in the snapshot and the tick line against the allowlist and check the key against the composed pattern; a canary statement text is absent from the snapshot and from the module's exports).
- Diagnostics exceptions cannot fail a statement: classification, clock, metadata reads and recording are each wrapped (tests: a throwing `performance.now`, and a result whose `meta` getter throws, still return the caller's result object).
- Coverage, exactly: the per-tick line covers every statement issued in the tick's isolate between tick start and end, including concurrent requests served by that isolate; it misses isolates that never run a tick, other Workers or consoles sharing the database, and rows for `first`/`raw` calls (reported as `metalessCalls`). The owner GET covers only the serving isolate since isolate start. Neither is production-wide attribution; D1 Insights remains the only cross-consumer source.
- Regression failures: five, identical on pristine current main 61259c2b the same day with process exit 1 (four date-dependent fixtures appeared since 2026-11-05); recorded with exact commands in CHECKS-AT-HEAD.md.

## Third revision: bridge-path logging (option B)

`maybeLogD1Delta(source, minIntervalMs)` keeps a separate per-isolate checkpoint for `scheduler-tick` (every tick after the first) and `service-inbox` (`POST /api/service/inbox/*`, at most one line per 60 s per isolate), called in a `finally` after the existing service-owner boundary. Each line carries `source`, `windowMs`, `globalTotal:false` and `overlaps {otherSource:'possible', ownerView:'possible', concurrentRequests:'included'}`: the two sources read the same isolate counters from different checkpoints, so one statement can appear under both, and lines from different isolates are not additive across isolate recycling. First/raw rows and other Workers remain unmeasured. The claim is therefore "this Worker's families as seen from the tick path and from the bridge path per isolate", not shared-load identification or exact global totals.
