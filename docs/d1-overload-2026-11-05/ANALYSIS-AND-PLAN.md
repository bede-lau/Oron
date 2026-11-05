# Oron scheduler D1 overload: causes first, then a plan (2026-11-05)

Base: `origin/main` e4732d23 (= production Site v185 source 10825dbe, app tree f2a97961). Branch `codex/d1-overload-1793850324`. Nothing deployed; no production or owner data accessed.

## 1. Evidence (verified)

E1. Production (owner-supplied, 5 Nov): `POST /api/scheduler/tick` returns HTTP 500 repeatedly, logged category `D1 DB is overloaded. Too many resources consumed within a 10 second window`, mixed with successes. The bounded error sample contains overloads on the tick only. The tick is where the overload surfaces; this does not prove the tick's own statements consumed the window (a shared D1 budget).

E2. Source, failure propagation: `app/api/[...path]/route.ts` maps only `HttpError`, `TypeError`, `RangeError`; any other throw (D1's overload `Error`) becomes a generic 500. In `serviceTick` (v185, `lib/oron/service.ts` 20-46) the segments `settings`, the sync-cursor read, `tickScheduled` (follow-ups and watches) and the final receipt/brief are unfenced, so an overload there aborts the tick before `tickJobs` (goal check-ins) runs. `scheduler-service/index.mjs` treats a non-2xx as `failed:<status>`, doubles its backoff to 600 s, and treats any 2xx `{ok:true}` as healthy.

E3. Source, per-tick read shape (fixture, plan-derived estimates, `cost-inventory-v185.txt`; representative single-owner volumes, 5,271 records / 407 keys; NOT D1 rows read): one idle signed tick = 51 statements, est. ~8,500 rows visited. Ranked:
  - `memoryLearningStatus` (called at the end of `refreshAutoMemory` on every tick, also when learning is disabled): one `count(*)` over every record of the owner (`SEARCH ... records_owner_kind (owner=?)`, no kind bound) with two correlated subqueries per row, plus four whole-kind counts over `memory` and `memory-learning-job`. ~5,800 of the ~8,500.
  - `pruneNonces` (`scheduler-ingress.ts`): `DELETE FROM keys WHERE key LIKE ? AND updated_at<?` = full `keys` scan every tick (`keys` has only its primary key).
  - `scheduling.ts:86` brief-run lookup: `SELECT key,value FROM keys WHERE substr(key,1,?)=? ORDER BY updated_at DESC LIMIT 1` = full `keys` scan + sort every tick when no run exists today.
  - `inbox.drain`: three whole-kind scans over `inbox-draft` (`queued`, `reviews`, final `list`) and `maintain`'s keys delete (two indexed ranges). With v185's `records_inbox_expiry`/`records_inbox_delivery` indexes, `maintain`'s UPDATE and `claimDelivery` become bounded seeks; without them (migration state unproven) each walks all drafts.
  - Everything else is small on this fixture: `tickJobs`/`tickScheduled` whole-kind scans over `job`, `watch`, `followup`, `event`, `workflow-run`; `checkProactiveEmail` without Google is 5 primary-key statements; `codegraphService` claim is 1 primary-key statement.
  The bridge outbox poll (every 2.5 s per connected bridge) = `maintain` + `claimDelivery`: est. 203 rows with the v185 indexes, 803 without.

E4. Instrumentation limits: node:sqlite exposes no `scanstatus`/`stmt_status`; no sqlite3 CLI or Python build with scanstatus is present. Fixture numbers are EXPLAIN-plan-derived index-prefix counts. Production D1 per-query `rows_read` (D1 Insights) is host-side only and was not available.

## 2. Hypotheses (not proven)

H1. Which workload mix exhausts the 10 s window at the moments the tick fails: the tick alone (E3 ~8.5k est. rows at fixture volumes; production volumes unknown), the tick overlapping a 2.5 s outbox poll, Telegram webhook bursts, or web reads. Only D1 Insights rows_read by query, aligned with the failure timestamps, can decide this.
H2. Whether `0003_inbox_outbox_indexes` is applied in production. If not, `maintain` and `claimDelivery` walk all drafts per poll (E3), making the bridge a larger contributor.
H3. Production row counts for `records` kinds and `keys` (the fixture assumes thousands of messages and a few hundred drafts/keys). Costs in E3 scale linearly with these.

## 3. Failure modes on the tick path (verified in source; tests planned)

M1. Overload anywhere unfenced → 500 → scheduler `failed:500`, exponential backoff up to 10 min, goal check-ins late (the 14:25 → 14:32 case).
M2. Overload inside `tickJobs` after a job-run claim: the run is claimed but not sent; the job's `nextRunAt` stays owed; no `sent` record is written (to be asserted by test; no duplicate send on the next tick).
M3. A degraded tick is indistinguishable from a healthy one to the scheduler (`{ok:true}`), so partial failures are never surfaced.
M4. Duplicate concurrent ticks collapse through `withTickLock` (90 s lease): correct, no change.

## 4. Plan: only fixes justified by E2/E3/M1-M3

F1 Scheduler contract (M1, M3): classify a D1 overload with D1 evidence (`D1_ERROR|D1_EXEC_ERROR|SQLITE_*|"D1 DB"` + the throttle text; provider "overloaded" errors stay ordinary); fence every `serviceTick` segment, record the first failing segment (segment, error class, category only), stop the tick after an overload, and return `{ok:true,degraded:{segment,category,retryAfterMs}}`; map an overload before the tick lock to `503 + Retry-After` on the tick path only; make `scheduler-service` report `degraded:<category>` (never `ok`), wait the Site's window instead of doubling, and expose `nextDelayMs`. This is the PR #10 scheduler part, re-applied to v185 without any inbox change. Not a claim that 120 s bounds delivery delay while overload persists.

F2 Per-tick read budget (E3), behaviour-preserving:
  F2a `refreshAutoMemory`: when learning is disabled, skip `memoryLearningStatus` and return `status:null, skippedReason:'disabled'` (no invented counts); web `GET /api/memory/learning` unchanged. Removes the largest idle-tick estimate.
  F2b `pruneNonces`: primary-key range instead of `LIKE`, at most every 15 min, completion stamped after the delete under a 60 s lease (crash bounded). Replay protection unchanged (tested).
  F2c `scheduling.ts` brief-run lookup: `key>=? AND key<?` on the prefix instead of `substr(key,1,?)=?` (same result set, indexed range). Tested for equality against the old predicate.
  Not changed: inbox `maintain`/`drain`/`claimDelivery` (v185 already indexes the costly ones; the remaining whole-kind draft scans are status filters that need their own index design and a migration the owner must order), the bridge cadence (H1), any migration or journal, any runtime index, any retention semantics.

F3 Tests: cost inventory as a committed test asserting the idle tick no longer contains the owner-wide correlated count or `keys` full scans (plan-level assertions, labelled estimates); overload resilience (segment overload → degraded + skipped remainder; overload before the lock → 503; overload during a job-run claim → nothing `sent`, delivered on the next clean tick; nonce replay after prune); scheduler-service degraded/503 handling; existing `jobs.test.ts` Telegram check-in delivery and the goals/accountability suites as regression; `tsc`, eslint, build.

## 5. What only the host can establish

- D1 Insights: rows_read and count by query for the failure window; whether 0003 is applied (`PRAGMA index_list(records)` via wrangler or the dashboard); production counts per `records.kind` and `keys` prefix.
- Railway `/healthz` history after F1 (`lastStatus`, `nextDelayMs`).
- Bridge request rate and whether more than one bridge instance polls.

## 6. Addendum after review: F0, F2c and results

F0 Ordering (owner review: F1 alone still skipped goal jobs when an earlier segment overloaded). `serviceTick` now runs segment `goal-jobs` (`tickAccountabilityJobs`) first, before email, Telegram, sources, delivery and the general jobs pass. One-time delivery across both passes holds by the existing claim contract in `jobs.ts`: `claimOccurrence` inserts the job-run row `jobRunId(job.id, scheduledFor)` with `INSERT OR IGNORE ... WHERE job.nextRunAt = scheduledFor`, and `advance()` moves `nextRunAt` after the send, so the later general pass finds the job not due (or the claim returns null while a lease is live). A run whose lease lapses mid-send is marked `uncertain` and never resent (unchanged). Cost: one extra `settings` read and `listJobs` whole-kind scan over `job` per tick (30 rows on the fixture). Regression: `scheduler-tick-resilience.test.ts` "ordering" test (clean tick: one check-in, one job-run; next occurrence delivered while `proactive-email` overloads on its lock; clean follow-up tick sends nothing new; exactly two `sent` runs), plus the overload tests now asserting the check-in went out before `delivery`/`telegram` overloads. Limitation: an overload inside `goal-jobs` itself (e.g. on the job-run claim) still defers the check-in to the next clean tick; nothing bounds that delay while overload persists.

F2c `scheduling.ts` brief-run lookup: `key>=? AND key<?` over `brief-run:<owner>:` (next code point `;`) replaces `substr(key,1,?)=?`; same result set, primary-key range instead of a full `keys` scan.

Results (fixture, plan-derived estimates, `cost-inventory-after-*.txt`): idle signed tick est. rows visited 8,527 → 1,971 (v185 indexes) and 8,597 → 2,041 (without 0003); statements 51 → 51; the owner-wide correlated count and both `keys` full scans are gone (asserted at plan level in `tests/d1-cost-inventory.test.ts`). Bridge outbox poll unchanged (203 / 803 est. rows with / without 0003). These are not D1 rows read; they cannot identify the triggering production query.

Tests at head: `scheduler-tick-resilience` 8/8, `service-whatsapp-advisory` 1/1 (fixture extended with `db`, `tickAccountabilityJobs`, `refreshAutoMemoryForTick`; asserts the goal pass ran first), `scheduler-service` 7/7, `d1-cost-inventory` both index states; 25-file regression 295/297 with the one remaining failure (`monitor-api.test.ts` "Check now sends an explicitly requested current search-cited digest to Telegram") reproduced on pristine `origin/main` e4732d23; `tsc` clean; eslint clean on changed files; `npm run build` exit 0.

Not done, by decision: inbox watermark or any retention change; runtime index; migrations/journal (Desktop 0003/0004 untouched; v185's own `0003_inbox_outbox_indexes` state in production unproven); bridge cadence. Not provable from the VM: production D1 rows read per query, row counts, which workload tips the window.

## 7. Delivery edge cases after review (jobs.ts)

Post-send bookkeeping failure. After `executor()` succeeds, `finishRun(sent)`, `advance(sent)` or `emitEvent` can overload. Before: any error fell into the delivery-failure branch (run `failed`, `job.run.failed` event) although the message had left for Telegram; if the run row was already `sent` but `advance` failed, the job stayed due forever (claim returned null, nothing advanced). Now: a post-send error is rethrown (run keeps its `running` lease; the tick reports `degraded` for `goal-jobs`); a terminal run whose job still points at that occurrence is advanced on the next claim without re-executing.

Reconciliation at lease expiry. `sendGoalCheckin` writes the durable receipt `goal-send:<owner>:<jobId>:scheduled:<occurrence>` (`sending` → `sent` with the goal id). When a run's lease has lapsed, `claimOccurrence` reads that exact key: status exactly `sent` with the job's `goalId` closes the run as `sent` (conditional on the running lease), advances the schedule and emits `job.run.sent`; `sending`, `uncertain`, absent or malformed receipts keep the existing uncertain hold (owner acknowledgement required, nothing resent). A storage failure while reading the receipt propagates: the run stays `running` and is re-examined next tick, never marked uncertain by the failure itself. The recovered run records `recoveredAt`, not `sentAt` (the receipt has no delivery time). Tests: `scheduler-tick-resilience.test.ts` ("delivered, then the bookkeeping overloads", "delivered and recorded sent, then the schedule update overloads", "lease expiry reconciles from the durable goal-send receipt", "a transient receipt read failure at lease expiry").

Event loss (narrow recovery for the owner notice; audit events still best-effort). `emitEvent` runs after the state writes and swallows its own failure. `job.run.sent` and `job.run.failed` have no consumer handler (`event-consumer.ts` handles `job.run.uncertain` only), so losing them loses audit events only; the Goals panel reads `lastRunStatus`/run rows directly. For `job.run.uncertain`, `recoverUncertainNotices` (jobs.ts) runs at the end of each general `tickJobs` pass over the jobs that pass already read: for every active job with `nextRunAt:null` and `lastRunStatus:'uncertain'` it derives the run id `jobRunId(job.id,job.lastRunAt)`, reads the event by its deterministic id (`event:<owner>:job.run.uncertain:<runId>`, one primary-key read) and, only when absent and the run row is still `uncertain`, re-records it. `recordEvent` and `recordNotice` both use `INSERT OR IGNORE` on deterministic ids, so this is idempotent: one event, one notice, a dismissed notice is never reopened, and nothing is resent. No scan beyond the per-tick `listJobs` read; the extra cost is one read per held job per clean general pass. Remaining limits: the notice still needs a later clean general pass and a clean events segment (an overload that persists keeps deferring it; the run state is visible in Goals meanwhile); the goal-jobs pass does not run the recovery, so it adds nothing to the lean path; audit events have no retry. Regression: resilience test 14 (`an uncertain hold whose notice event write failed is re-recorded...`).

Breaker scope. The Telegram block (webhook status, queue drain, polling) now runs inside `segment('telegram')`, so after any earlier overload no Telegram work runs even with a runtime bot token (regression with the token configured).

Checks at head: `tsc` 0, eslint 0 on changed files, 25-file regression 301/302 (only `monitor-api` "Check now ...", failing identically on pristine `origin/main` e4732d23), `npm run build` 0, resilience 12/12, jobs 32/32, scheduler-service 7/7, cost inventory both index states.
