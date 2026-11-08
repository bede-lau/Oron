# Opt-in D1 query-family diagnostic: design (current state)

Branch `codex/d1-diagnostic-1794143500` from `origin/main` 61259c2b (v191 source). Earlier drafts of this file described a literal-stripped SQL shape with an FNV-1a fingerprint and an SQL-keyed cache; those were removed after review and are not part of the implementation. This file describes what is on the branch now.

## Goal

Identify expensive D1 query families in this codebase from the execution metadata D1 already returns (`meta.rows_read`, `rows_written`, `duration`), without Cloudflare credentials, without logging SQL text, literals, identifiers, bindings, personal data or credentials, with zero effect on query results, retention or error behaviour, and with no extra D1 work.

## Activation: opt-in and fail-closed

- `d1DiagnosticActive(env, now)` is true only when `D1_QUERY_DIAGNOSTIC === 'on'` **and** `D1_QUERY_DIAGNOSTIC_UNTIL` is a strict ISO-8601 timestamp (`YYYY-MM-DDTHH:MM[:SS[.mmm]](Z|±HH:MM)`, untrimmed) that is in the future and at most `maxWindowMs` (24 h) away. Unset, malformed, expired, too-distant deadlines, or any error while evaluating, mean off.
- Checked in `db()` (returns the raw `env.DB` when off), at route level before loading the diagnostic, and **again at every write and log**: `record()` and `maybeLogD1Delta()` re-evaluate it with the current clock, so a wrapped statement captured before the deadline, or a request that started before it, records and logs nothing after it. The diagnostic therefore stops by itself without a deployment.
- Off path: `db()` is a flag/deadline check and returns the binding itself (identity preserved); the routes check the flag before any dynamic `import()`, so flag-off requests load nothing. `store.ts` imports `d1-diagnostic` statically, so the module is part of the Worker bundle; a bundle-level load failure would be a deploy-time failure for all requests and is not something the route guard isolates. The route guard (`loadD1Diagnostic()` returns `null` on any failure) isolates activation and runtime failures.

## Families: fixed allowlists only

- `wrapD1(binding)` is a cached `Proxy` overriding only `prepare` and `batch`; everything else reaches the real binding. Wrapped statements forward `bind`/`run`/`all`/`first`/`raw` and return the exact result objects; errors are rethrown unchanged; bindings are forwarded, never read.
- `familyOf(sql)` examines the text with a few regexes and discards it. The key is `verb:table:structure:kind` composed solely of `D1_VERBS` (`SELECT|INSERT|UPDATE|DELETE|unknown`), `D1_TABLES` (`records|keys|telegram_updates|contexts|unknown`), `D1_STRUCTURES` (`pk|key-eq|key-range|owner-kind-json|owner-kind|unknown`) and `D1_KINDS` (the fixed list of `records.kind` values, else `unknown`). No SQL-keyed cache, no hash or fingerprint of arbitrary SQL; variety of SQL text alone cannot create families. Batch statements not prepared through the wrapper count as `unlisted-batch`.
- Bounded: 64 families per isolate (`overflow` counts the rest), top 12 per log line. In-isolate memory only; nothing persisted; no diagnostic statements.
- Exception safety: classification, clock, metadata reads and recording each run inside their own try/catch, so a diagnostics failure can never turn a successful statement into a failure.

## Retrieval without D1 load

- `maybeLogD1Delta(source, minIntervalMs)` keeps a separate per-isolate checkpoint per source and writes one `console.log('Oron d1 families', {...})` line with totals, `unmeasured`, top families, `source`, `windowMs`, `globalTotal:false` and `overlaps {otherSource:'possible', ownerView:'possible', concurrentRequests:'included'}`. A source without a checkpoint starts from the isolate's empty baseline, so the first eligible request in a fresh or recycled isolate emits its delta; a call with nothing to report neither emits nor advances the checkpoint; the checkpoint moves before the sink is called so a failed line is never re-emitted.
  - `scheduler-tick` (`POST /api/scheduler/tick`): every tick, in a `finally`, so a 503 still logs.
  - `service-inbox` (`POST /api/service/inbox/*`, the bridge's 2.5 s outbox polls): after the existing service-owner boundary, in a `finally`, at most one line per 60 s per isolate; a burst yields one line.
- `GET /api/diagnostics/d1` (owner only): the serving isolate's cumulative snapshot; `DELETE` resets it; off returns `enabled:false` with no families.
- Rejected: persisting counters to D1 (adds writes to the overloaded database and changes what is measured).

## Coverage and what is missed (no global totals claimed)

- Logged separately: scheduler ticks and bridge inbox requests, each as an isolate delta.
- **Not separately logged**: `POST /api/service/tick`, `POST /api/service/goals`, `POST /api/automation/tick`, `/mcp`, Telegram webhook and owner web requests. Their statements appear only in the owner GET for the isolate that served them, or inside a tick/inbox line when they happen to share that isolate and window (then as part of `concurrentRequests:'included'`).
- Overlaps: the two sources read the same isolate counters from different checkpoints, so one statement can appear under both; lines from different isolates are not additive across recycling; counts are per isolate, incomplete and overlapping by construction.
- Unmeasured: `first`/`raw` carry no D1 meta (counted as `metalessCalls`), other Workers and consoles sharing the database (`otherConsumers:'unknown'`), isolates that serve neither logged path (`otherIsolates:'unknown'`).
- Consequence: this attributes this Worker's query families per isolate on two paths; it does not identify shared load or production-wide totals. D1 Insights remains the only cross-consumer source.

## Proofs (tests)

`tests/d1-diagnostic.test.ts` and `tests/scheduler-tick-resilience.test.ts`: disabled-by-default identity and stable proxy; flag alone never enables; exact result and error objects; no diagnostic statements; canary bindings, literals, identifiers and unlisted kinds absent (every string walked against the allowlist, keys against the composed pattern); bounded families from the fixed vocabulary; concurrency; metaless accounting; diagnostics exceptions never fail a statement; no statement text retained; owner gate and reset; fail-closed deadlines (unset, malformed, expired, boundary, too distant); expiry mid-request through a captured statement; activation failure (throwing env getter) leaves routes byte-identical and logs nothing; cold-isolate first tick and first poll emit; recycled isolate starts from its own baseline; 60 s rate limit; concurrent burst; failing sink without double count; tick line on 503; bridge line on 400; nothing persisted.
