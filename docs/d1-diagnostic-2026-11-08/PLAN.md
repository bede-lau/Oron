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
