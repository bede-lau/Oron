# Vercel scheduler candidate: progress

Branch `codex/oron-vercel-scheduler`, started at `ad50ae0c01bd4098ef7690f8882bd7cf43bfd9b6`. Live Railway baseline source `196100ce75d5e87f70f21c400700599f4bd84520` (only `scheduler-service/tests/student-telegram.integration.mjs` differs at the start).

Each file write and its checkpoint line are made in the same shell command (write first, then the line below), so no edit is left without a note.

## Checkpoints

1. Added `@vercel/queue` 0.11.0 (exact pin, one month old; 0.11.1 was two days old) to `site/package.json` and the lockfile. Nothing imports it yet.
2. Wrote `site/lib/host/scheduler/contract.ts` (ports, limits, wake message, named-setting config read) and `sender.ts` (signed tick and student lane requests reusing `signSchedulerRequest`, mirroring the Railway result shapes). Design: one delayed-message pacemaker chain drives both lanes; durable state lives in `keys`. Next: `engine.ts`.
3. Wrote `site/lib/host/scheduler/engine.ts`: control row (generation, token, owning deployment), chain row with outbox, per-lane rows with in-flight lease; `handle`, `start`, `stop`, `repair`, `health`. Next: queue adapter, HTTP entries, routes, tests.
4. Wrote `vercel-queue.ts` (lazy SDK adapter), `http.ts` (composition, consumer and signed admin entries, 404 by default), the two route files and `vercel-functions.json` (trigger fragment to merge into `site/vercel.json` at integration). Next: tests, typecheck, build.
5. Dropped `maxDeliveries` from the trigger fragment (a capped wake would end the chain) and wrote `site/tests/vercel-scheduler.test.ts` (fake clock, in-memory SQLite `keys`, intercepted queue and HTTP, the Site verifier and the vendored Railway signer as independent checks). Next: run it, fix, typecheck, lint, Sites build, docs.
6. First test run: 8 failures. Engine fixes: student lane status wording now matches Railway (`failed:<status||error>`), and `stalled` counts from the later of the due time and the last publish so a repair is not repeated. Test fixes: whole-second queue delays allow up to 1s lateness per wake (not cumulative); admin and v2 signatures are checked with a plain HMAC because the vendored fixture signer predates paths.
7. Publish-failure log line now names the error class only. Concurrent-generation test iterated a growing queue (test bug); it now delivers a snapshot.
8. Typed two JSON reads in the test for `tsc`. Mutation check: removing the per-wake fence, the lease fence, the generation/token check, the grid, Retry-After handling or outbox resume each fails 2 to 3 tests. Next: Sites build, full backend suite against the base, docs.
9. Consumer entry: when switched off on Vercel, a real queue delivery is acknowledged (drained) instead of 404, so unsetting the flag ends the chain rather than leaving a wake retried for 24 hours. Off Vercel it stays 404. Test added.
10. Test typing fix (fresh Request per call instead of clone). Sites build (`npm run build`) exits 0 with the new routes and the lazy SDK import.
11. Wrote `docs/vercel-scheduler/README.md` (design, settings, differences from Railway, Hobby allowance, limits, fallback, gates, exact tests). Built Sites Worker checked locally: both new entries 404, `/api/scheduler/tick` unchanged (403 without a secret). Next: architecture, design and decisions entries, full backend suite comparison, commit, push.
12. Appended the decision to `docs/decisions.md`.
13. Appended the contract section to `docs/architecture.md`.
14. Appended the lifecycle and verification matrix to `docs/design.md`.
15. Full backend suite once on the branch: 3644 tests, 3626 pass, 0 fail, 18 skipped, exit 0; recorded in the README. Ready to commit and push the isolated branch. Nothing deployed, merged or published; no hosted resource, secret or provider call was used.

## Review round 2 (findings on c62b4b2)

16. Plan: (a) control row is the single commit point; chain rows are keyed by generation and reconstructable from it; (b) every chain and lane write carries an `EXISTS` fence on the exact control value in the same statement; (c) stop and takeover report in-flight lane work; (d) a slower watchdog chain plus a cron-authenticated sweep give unattended recovery and promotion. `contract.ts`: watchdog interval, `CRON_SECRET`, environment and deployment-ID requirements, `kind` on the message.
17. Rewrote `engine.ts`: control swap is the only commit of a generation; chain rows `vercel-scheduler:chain:<generation>:<wake|watchdog>` are rebuilt from it on demand; `fencedSwap` adds `EXISTS(control = value read)` to every chain write and to lane admission; lane leases carry their generation; `start`/`stop` return `draining`; watchdog chain with mutual supervision; `recover({takeover})`. Next: http sweep entry, routes, fragment, tests.
18. `http.ts`: named settings for watchdog, environment and `CRON_SECRET`; signed `recover` (repair only, no takeover); `wakeSweep` (cron bearer, the only entry that may take over). New route `sweep/[slot]`; fragment gains 24 daily cron entries, one per hour. Next: update and extend the tests.
19. Adapted the existing tests to the new result shapes, the watchdog messages in the queue, and the environment requirement; added harness hooks (`beforeWrite`, publish gate). Next: run, then add the review-finding and recovery tests.
20. Added tests: start killed after its control commit (three kill points), concurrent start/repair/recover, stop and takeover while a wake is publishing, stop and takeover injected immediately before the chain-claim and lane-admission statements, drain reporting, watchdog recovery in both directions, and the cron sweep (auth, repair, takeover, promotion-gap flap, stopped stays stopped).
21. Two expectation corrections in the new tests (the rebuilt watchdog runs at once and publishes its successor; tick count arithmetic). No engine change.
22. Mutation check on the new fences (8 mutations, each fails 1 to 24 tests). README rewritten for the new design: one commit point, fenced writes, drain, recovery table, ownership rules, receiver fencing, cron constraints, hosted qualification list. Next: test table and counts after the suite finishes, decisions/architecture/design updates, compiled-Worker check, commit, push.
23. README test section rewritten (26 tests, case table including the review findings); decision appended to `docs/decisions.md`.
24. Replaced the candidate's section in `docs/architecture.md` with the fenced contract and the three entries.
25. Replaced the candidate's lifecycle and verification matrix in `docs/design.md`.
26. Full backend suite on the final code: 3653 tests, 3635 pass, 0 fail, 18 skipped, exit 0; Sites build exit 0. Recorded in the README. Remaining before push: final focused run, typecheck, lint, Railway baseline tests, built-Worker 404 check.
27. Final checks on the code to be pushed: focused run 61 pass (26 candidate + existing scheduler ingress and resilience), `tsc` 0, eslint 0, Railway baseline 17 pass, built Sites Worker answers 404 on the consumer, admin and sweep entries and 403 on `/api/scheduler/tick` without a secret. Nothing deployed, merged or published; no hosted resource, secret or provider call; `scheduler-service/` untouched.
