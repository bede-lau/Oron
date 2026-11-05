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
