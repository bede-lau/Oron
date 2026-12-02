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
