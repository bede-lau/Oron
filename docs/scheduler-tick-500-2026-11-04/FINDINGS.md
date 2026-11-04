# Scheduler tick 500: source-level findings (2026-11-04)

Scope: the Railway `oron-wakeup` service reports `failed:500` for signed ticks to `POST /api/scheduler/tick` since 14:06 UTC (last `ok` 14:05); the hourly narrow goal tick (`POST /api/service/goals`) last completed 13:35 with zero due. Investigated from GitHub `main` de0393fc (live v175 source b61bdc8 is not on GitHub; per the owner it differs only by scheduler test fixtures). No production access, no tokens, nothing in production was touched.

## What a `failed:500` means in this system (code evidence)

- `scheduler-service/index.mjs` `sendTick`: `failed:<status>` is the HTTP status of the Site response (`result.error||result.status`); a client timeout (120 s) or network error would be `failed:timeout` / `failed:unreachable`, not `failed:500`. So the Site returned HTTP 500 to the signed tick.
- `site/app/api/[...path]/route.ts` returns 500 only from its final `catch`: any thrown error that is not `HttpError`/`FormError`/`BrowserFormError`/`ActionError`/`ActionProviderError`/`MemoryProposalConflict` (mapped to their status) or `TypeError`/`RangeError` (mapped to 400). It logs exactly one line: `console.error('Oron request failed', <error.name>, <category>[, <redacted db reason>])` where category is one of `database_json`, `database_schema`, `database_limit`, `database_binding`, `database_other`, `unknown`.
- The tick path is `verifySchedulerRequest` (401/403 are HttpError, so not 500) -> `serviceOwner()` (403/409 HttpError) -> `withTickLock` (two D1 statements; a lock held by a crashed earlier tick yields `{duplicate:true}` with 200, not 500) -> `serviceTick(owner)`.
- Inside `serviceTick` (site/lib/oron/service.ts at de0393fc) these calls were NOT fenced by try/catch, so any throw became the 500: `settings(owner)` (JSON.parse of the settings blob), `keyGet('automation-sync-cursor')`, `tickScheduled(owner)` (brief claim path is fenced internally, but `deliverDueFollowups` and `checkDueWatches` are not: `listFollowups` -> `list('followup')`/`list('watch')` JSON.parse every row; `put`, `claimReminder`, `saveWatchProgress`, `get('source')`, `hashContent` run outside try blocks), `keySet('last-service-tick')`, and `getBriefStatus(owner)`. Everything else (Telegram poll/drain, sources sync, jobs, events, purges, inbox, workflows, memory learning) was already fenced and degrades to a per-segment `{error}`.
- The narrow goal tick (`serviceGoalTick` -> `tickAccountabilityJobs`) never calls `tickScheduled`/`getBriefStatus`, which is consistent with it still completing while the full tick fails, but it also only runs hourly, so it does not by itself prove where the throw is.

## What this does not establish

The exact production trigger is not known from source. Candidates consistent with the evidence are any throw inside the unfenced segments above (an unreadable `followup`/`watch`/`source` row, a settings blob that no longer parses, a D1 error in those statements, or a provider error escaping `checkDueWatches`). The 14:06 onset suggests a data or state change rather than a deploy (the owner reports it predates the F02 deployment), but only the Site log line can say which error class and category it was. No root cause is asserted here.

## Reproduction of the structural gap (not of the production trigger)

`site/tests/scheduler-tick-resilience.test.ts`, run on pristine de0393fc (`repro-before-fix.log`): one `followup` row whose `data` is not JSON makes the signed tick return HTTP 500 with the log line `Oron request failed SyntaxError unknown`, and a second due goal check-in is not delivered because the jobs segment never runs; the healthy tick just before delivered the first check-in. With the fix the same tick returns 200, the jobs segment still runs (check-in delivered), and the failing segment is recorded.

## Fix on this branch (hardening plus diagnostics, minimal)

- `serviceTick`: every remaining segment (`settings`, `sources` cursor, `delivery`, `receipt`, `brief`) is fenced like the others. The first failing segment is recorded as `last-service-tick-error:<owner>` = `{at,startedAt,segment,name,category}` (error class name and an allowlisted category only: never the message, row content or identifiers) and the key is deleted on a clean tick; the tick result carries `degraded:{segment,category}`; one `console.error('Oron service tick segment failed', segment, name, category)` line is logged per failing segment.
- `GET /api/goals` returns `serviceTickError` and the Goals panel shows one line ("Last full service tick had a failing segment: delivery (SyntaxError, parse) at ...").
- Effect in production: the scheduler service stops seeing 500s (no more exponential backoff), due jobs and every other segment keep running, and the Goals panel names the failing segment so the host can target the data. It does not repair whatever is failing inside that segment; that still shows as `delivery: {error}` in the tick result.

## Host-side diagnostics needed (in order)

1. Site logs for one failing tick (Sites/Worker log stream, 14:06 UTC onward): the single line `Oron request failed <ErrorName> <category> [<reason>]`. `SyntaxError unknown` points at a JSON.parse of stored data (settings blob or a records row); `database_*` points at a D1 statement; anything else names the class.
2. As the owner in the web UI, open Goals and Settings: if the pages load, `settings()` parses, which excludes the settings blob. Then `GET /api/followups` (the Follow-ups panel): it runs the same `list('followup')` + `list('watch')` parse as the delivery segment; a 500 there (same log line) localises the trigger to a follow-up or watch row; a 200 points at `checkDueWatches` source handling or `getBriefStatus`.
3. Scheduler `GET /healthz`: `lastStatus`, `failures`, `lastTickAt` (confirms the 500 stream and the backoff state). No tokens appear in any of these outputs.
4. After deploying this branch: the next tick should return `ok`; the Goals panel line (or `GET /api/goals` -> `serviceTickError`) names the segment and error class; the row can then be inspected and repaired with a targeted D1 query on the host.

## Evidence files

`repro-before-fix.log` (500 on pristine base), `tests-after-fix.log` (resilience + scheduler-ingress + jobs: 32/32), `regression.log` (28 suites importing service/scheduling/followups/telegram/jobs/accountability/route: 389/394; the 5 failures in mastodon-lifecycle, monitor-api, watch-now are identical on pristine de0393fc, `base-pre-existing.log`), `build.log`.
