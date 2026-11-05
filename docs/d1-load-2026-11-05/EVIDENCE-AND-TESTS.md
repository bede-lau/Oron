# D1 repeated overload after v191: what is proven, what would identify the consumer, what to test before any code

Read-only analysis on GitHub `main` 61259c2b (Site v191 source, site tree 231c3fa8). No code changed. Fixture numbers are EXPLAIN-plan-derived "estimated rows visited" at fixture volumes, never D1 rows read.

## 1. Live evidence (from the host, 2026-11-05 UTC)

| time | route | result | failing segment | notes |
|---|---|---|---|---|
| 05:21:36 | /api/scheduler/tick | 500 | (pre-PR route, script 11f9cb0f) | log `Error database_other D1 DB is overloaded...` is only producible by the v190 route; the message carries a `D1_ERROR:` prefix |
| 05:26:00 | /api/scheduler/tick | 503 database_overload | events | goal-jobs completed first; error-receipt write and/or lock release also overloaded, so 503 instead of 200 degraded |
| 05:29 | /api/scheduler/tick | 200 ok | none | worker `ok`, webhook confirmed |
| 05:30 | /api/scheduler/tick | 503 database_overload | inbox | goal-jobs completed first |
| 05:32:38 | /api/scheduler/tick | 503 database_overload | delivery | goal-jobs completed first; within one second three `GET /api/actions/[id]` also logged D1 overload |

Host process inventory (same morning): exactly one local personal inbox bridge is running, as one keychain-runner Node parent with one `bridge.mjs` Node child, not two independent instances. So locally there is one outbox poller at the 2.5 s cadence. This does not exclude a remote bridge polling the same Site, and it does not establish the actual request rate; both remain host asks (section 6).

What this proves:
- Classification and ordering work on the new script: goal check-ins run before the overload hits, and the Site answers 503 with `retryAfterMs` which the new worker (`42968c1a`) honours.
- The failing segment moves (events, inbox, delivery) and unrelated reads (`/api/actions/[id]`) fail in the same second. The surface is whatever statement happens to run when the 10 s window is already exhausted. No segment's own query is thereby identified as the consumer, and the tick's own idle cost (est. 1,971 rows with 0003 indexes) is small relative to a window that also fails three primary-key reads.
- The window is exhausted intermittently (clean tick at 05:29 between failures), which fits a periodic or bursty concurrent workload rather than a constant one.

What this does not prove: which workload consumes the window. Candidates are listed in section 3 with the evidence that would confirm or exclude each.

## 2. Fixture inventory on main (estimates, both index states)

From `tests/d1-cost-inventory.test.ts` run on 61259c2b (`cost-inventory-main-v185.txt`, `cost-inventory-main-base.txt`):

| workload | cadence | est. rows visited, 0003 applied | est. rows visited, 0003 absent |
|---|---|---|---|
| signed full tick, idle | every 60 s (worker interval) | 1,971 (51 statements) | 2,041 |
| of which `inbox.drain` segment | per tick | 1,109 | 1,409 |
| bridge outbox poll: `inbox.maintain` | every 2.5 s per connected bridge instance | 203 | 503 |
| bridge outbox poll: `inbox.claimDelivery` | every 2.5 s per bridge instance | 17 | 300 |
| `refreshAutoMemory` full status (web/API path only) | on demand | 5,783 | 5,783 |
| narrow goal tick | on demand | 32 | 32 |

Per minute, at fixture volumes and one bridge instance: tick 1,971 + 24 polls x (203+17) = 5,280 est. rows with 0003 applied; 2,041 + 24 x 803 = 21,313 without. Per 10 s window: roughly 880 vs 3,550, plus web reads. These are fixture estimates: production volumes (rows per `records.kind`, keys per prefix) are unknown and the costs scale linearly with them.

Largest single statements in the tick (0003 applied): three `SELECT * FROM records WHERE owner=? AND kind='inbox-draft' ...` scans in `inbox.drain` (queued, pending-review, `list` LIMIT 100), each walking every inbox-draft row via `records_owner_kind` (est. 300 each); the retention `UPDATE` (`records_inbox_expiry`, est. 230 when 0003 is applied, every draft row otherwise); the `inbox-review:`/`inbox-edit:` keys `DELETE` (est. 202, two key ranges); the event-consumer `SELECT id ... kind='event' AND status IN (...)` (est. 200); the nonce prune (est. 152, at most every 15 min). `maintain` runs both in the tick (inside `drain`) and on every bridge outbox poll.

## 3. Hypotheses, each paired with the evidence that decides it

H1. Bridge outbox polling dominates (`maintain` + `claimDelivery` every 2.5 s per instance; one local instance confirmed by the host process inventory, remote instances and the real rate unknown). Decide with: D1 Insights rows_read grouped by query for 05:25-05:35, looking for the retention `UPDATE ... records_inbox_expiry` shape and the `claimDelivery` SELECT at ~24/min each; bridge request count in the Site access log for the same window; number of bridge processes (more than one instance multiplies this). Exclusion: if these shapes are under 10% of rows_read in the window, H1 is out.

H2. `0003_inbox_outbox_indexes` is not applied in production. Decide with: `PRAGMA index_list(records)` via wrangler or the dashboard (expect `records_inbox_expiry`, `records_inbox_delivery`); or D1 Insights showing the retention UPDATE and `claimDelivery` reading all inbox-draft rows. If absent, the per-poll cost quadruples (table above) and the fix is the host-ordered migration already in the repo, not new code.

H3. Production row counts are far above fixture volumes for `inbox-draft`, `event`, `job-run`, `keys`. Decide with: `SELECT kind,count(*) FROM records GROUP BY kind` and `SELECT substr(key,1,instr(key,':')) p,count(*) FROM keys GROUP BY p` (read-only, host). Every owner/kind scan in section 2 scales with these; `event` rows are never pruned by the tick inventory shapes seen here (check whether an event retention exists before assuming).

H4. Web or Telegram traffic bursts (webhook, `/api/actions`, chat reads) coincide with the failures. Decide with: Site access log request counts per second around 05:26:00, 05:30, 05:32:38 by route; D1 Insights rows_read for the chat/history and actions shapes.

H5. Rows written, not read, exhaust the window (D1 counts both). Decide with: D1 Insights rows_written by query in the window; candidates are the retention UPDATE (rewrites every aged content row each poll if 0003 is absent), `keySet` receipts, and nonce inserts.

H6. The 10 s budget is shared with another consumer of the same database (another Worker binding, a dashboard console session, a backup/export). Decide with: the D1 dashboard's query list showing shapes not present in this codebase.

Until one of H1-H6 is confirmed by host data, no code change can be justified as a fix; it would be a guess that risks behaviour.

## 4. Safe reductions that preserve retention and integration behaviour, with the tests each needs

Only after section 3 points at a consumer. Each item keeps the per-poll seven-day content scrub, inbox cadence, delivery semantics and migrations unchanged.

R1 (if H1/H3): `inbox.drain` reads. Replace the three whole-kind scans with status-indexed shapes only via a migration ordered by the host after the Desktop 0003/0004 memory migrations (partial indexes on `(owner, json_extract(data,'$.status'))` for `inbox-draft`), never created at runtime. Tests: EXPLAIN-plan assertions that each scan uses the new index and falls back to `records_owner_kind` when it is absent; existing inbox tests unchanged; cost inventory before/after in both index states.

R2 (if H1): `maintain` on every outbox poll. Keep the UPDATE per poll exactly as is (retention contract). Only the two keys `DELETE` ranges and `cleanImages` could move to the tick, and only if tests prove that review/edit tokens past `expiresAt` are rejected by the read path regardless of whether the row is deleted (so deletion timing is hygiene, not security). Tests: expired token rejected while the row still exists; token deleted by the next tick; no behaviour change for valid tokens. If the read path does not already reject expired tokens, R2 is not safe and is dropped.

R3 (if H3 shows `event` growth): event retention. Check whether a consumer prunes `event` rows; if none, propose a bounded prune of consumed events older than N days as a tick segment (inside `segment()`), with tests that unconsumed and failed-retryable events are never pruned and that notices/receipts referencing them remain readable.

R4 (any): response shape only. Make the end-of-tick error-receipt write and the lock release best-effort once the breaker has tripped, so a tick that completed goal-jobs answers 200 degraded instead of 503 and the Goals panel shows the degraded line. Tests: overload during the receipt write or lock release returns 200 with `degraded`, the lock lease still expires, nothing resent. This changes no load.

R5 (never): a slower retention cadence, watermarks, runtime CREATE INDEX, or claiming a 120 s retry bounds delay. These were rejected for stated reasons and stay rejected.

## 5. Measurement to add before any reduction (tests, not production)

M1. Per-window budget harness: extend `d1-cost-inventory.test.ts` to simulate one 10 s window at fixture volumes (one tick + four outbox polls + N web reads) in both index states, printing the estimated total, so each reduction shows its share of the window rather than a per-call number.

M2. Fixture volumes as parameters: the inventory currently assumes thousands of messages and a few hundred drafts/keys; once H3 counts are known, run it at production-like volumes to see which shapes dominate at scale.

M3. Exact Cloudflare message shape: a resilience test with `D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window` (the prefixed form seen live) alongside the unprefixed one, on the tick path (503) and inside a segment (200 degraded).

## 6. What I would ask the host for, in order

1. D1 Insights for 05:25-05:35 UTC: rows_read, rows_written, count, grouped by query (top 20).
2. `PRAGMA index_list(records)` and `PRAGMA index_list(keys)`.
3. `SELECT kind,count(*) FROM records GROUP BY kind ORDER BY 2 DESC` and the keys prefix count.
4. Site access log request rate by route for the same window, including the bridge outbox operation (to confirm the 2.5 s cadence and reveal any remote bridge beyond the single local one).
