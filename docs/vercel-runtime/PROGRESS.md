# Vercel runtime migration: progress checkpoint

Branch `codex/oron-vercel-runtime`, base main `79b8346b30c377ac1eb6594b92797d10d2c89772`.

## Done
- Probe: unmodified `next build` (next 16.3.4, Turbopack, Node 24.23.0) compiles and type checks; fails only at `cloudflare:workers` during page data collection.
- docs/decisions.md: host composition seam decision appended.

## Next
- site/lib/host/vercel/{composition,fixture-d1,fixture-r2,preview-identity}.ts, site/lib/host/identity.ts
- chatgpt-auth.ts one-line seam, next.config.ts alias + rewrites, access route, vercel.json
- contract tests (loader + real route handlers), `next start` HTTP check, both builds
- architecture.md, design.md, MIGRATION.md
- site/lib/host/vercel/fixture-d1.ts written (not yet tested).
- site/lib/host/vercel/fixture-schema.ts (generated from drizzle/*.sql) and fixture-r2.ts written (not yet tested).
- site/lib/host/vercel/preview-identity.ts written (not yet tested).
- composition.ts, lib/host/identity.ts, app/host-access/[action]/route.ts, chatgpt-auth.ts seam, next.config.ts alias written (deviation: these five were saved in one command before this note). Untested.
- Verified: `tsc --noEmit` exit 0; `ORON_HOST=vercel next build` exit 0 (18 routes). Found /browser and /compositions prerendered static because the identity seam returned before reading the request; fixed in composition.ts (rebuild pending).
- tests/vercel-host-contract.test.ts written (first run pending).
- fixture-d1.ts: plain fields instead of parameter properties (Node type stripping).
- vercel-host-contract.test.ts: 9 of 10 passed on first full run; connector test needed the .mjs to .mts resolution in the test hook (fixed, rerun pending).
- Verified: tests/vercel-host-contract.test.ts 10/10 pass.
- Added vercel.json, scripts/vercel-preview-identity.mjs, tests/host-identity-sites.test.ts, tests/vercel-next-start.e2e.mjs, package.json scripts build:vercel and test:vercel (deviation: one command). Runs pending.
- Native build after dynamic fix: exit 0, every identity-gated route dynamic. host-identity-sites test 2/2.
- next start e2e: sign-in POST answered 403 because request.url origin differs from the browser Origin under next start; composition.ts now compares Origin host with the Host header. Rebuild and rerun pending.
- Rebuild exit 0; sign-in now passes. e2e sets SITE_ORIGIN (the allow-listed canonical origin) so the existing unchanged write-origin check in lib/oron/auth.ts accepts the test origin. Rerun pending.
- e2e under next start: 2/2 pass.
- Docs written: architecture.md and design.md sections, vercel-runtime/MIGRATION.md. Next: CI steps, tsc, lint, full backend tests versus baseline, Sites build, workerd checks.
- Final evidence on Node v24.23.0 (all exit 0): `npx tsc --noEmit`; `npm run lint` (0 errors, 48 existing warnings, none in new files); `npm run test:backend` 3584 tests, 3566 pass, 0 fail, 18 skipped (opt-in live checks); `npm run build` (Sites, vinext); compiled Worker checks 63 tests, 53 pass, 0 fail, 10 skipped (opt-in live); `npm run build:vercel`; `node --test tests/vercel-next-start.e2e.mjs` 2/2; contract tests 10/10 and 2/2.
- Not verified: Node 22.13 (only Node 24 run), any Vercel deployment, any real store or provider.

## Phase 2: persistence adapter and export/import rehearsal (branch codex/oron-vercel-persistence)

- Phase 1 milestone 78fe62c stays on codex/oron-vercel-runtime, untouched. This branch starts from it plus a merge of main 700be46 (includes 87c8dfe). Conflicts were append-only doc sections; both sides kept.
- Merged tree verified on Node v24.23.0: lint exit 0; test:backend 3591 tests, 3573 pass, 0 fail, 18 skipped; Sites build exit 0; workerd checks 64 tests, 54 pass, 0 fail, 10 skipped; build:vercel exit 0; next start e2e 2/2; tsc exit 0 after the fresh build (one earlier tsc run exited 2 on a stale git-ignored .next/types from the pre-merge build).
- Probed @libsql/client 0.18.0 (:memory:) and read @vercel/blob 2.9.0 types in a scratch directory outside the repo. Findings go to PERSISTENCE.md before any adapter code.
- Added devDependency @libsql/client 0.18.0 (exact) and lib/host/persistence/libsql-d1.ts, blob-r2.ts (one command). Tests pending.
- Added lib/host/persistence/rehearsal.ts (export, protected restore, verification). Tests pending.
- Added tests/vercel-blob-port-fake.ts and tests/persistence-contract.test.ts. First run pending.
- persistence-contract.test.ts 5/5 on first run. Added tests/persistence-rehearsal.test.ts; first run pending.
- Rehearsal tests: first run failed in the test source (node:sqlite fixture cannot report a rowid above 2^53; the large integer moved to a non-key column), second run 8/9 (Blob derives a disposition for every object, expectation corrected). Rerun pending.
- persistence-rehearsal.test.ts 10/10, persistence-contract.test.ts 5/5. Docs updated (architecture, design, decisions, MIGRATION gate 2). Full verification pending.
- Phase 2 final evidence on Node v24.23.0 (all exit 0): tsc; lint 0 errors; test:backend 3606 tests, 3588 pass, 0 fail, 18 skipped (opt-in live); Sites build; workerd checks 64 tests, 54 pass, 0 fail, 10 skipped (opt-in live); build:vercel; next start e2e 2/2. Not verified: hosted Turso, hosted Blob, Node 22.13.

## Phase 2 review fixes (after independent review of c94e1a3)

- rehearsal.ts: the certifying UPDATE in verifyRestore now also requires an unexpired lease at that instant; archive object bodies are validated (presence, epoch, size, digest) before the first mutation and again at use. Tests added: clock advance during scans with no competing runner, mixed object epoch no-write, missing and short object bytes no-write, late epoch change at use. Run pending.
- Review fixes verified: persistence-rehearsal 11/11, persistence-contract 5/5, tsc 0, eslint 0. Mutation check: with the expiry clause removed from the certifying UPDATE, the clock-advance test fails; restored, it passes.
- rehearsal.ts: row chunks are now validated at use as well (table, index, epoch, digest) through one archivedChunk check. Regression added (rows, epoch and place swapped after preflight). Run pending.

## Phase 3: hosted-synthetic wiring (offline; no store provisioned)

- Added @vercel/blob 2.9.0 and moved @libsql/client 0.18.0 to dependencies. Added lib/host/persistence/gate.ts, hosted.ts and lib/host/vercel/hosted-connect.ts. Composition wiring, CLI and tests pending.
- Wired composition.ts for the explicit `hosted-synthetic` mode behind the restore gate (no fixture fallback). Added synthetic-dataset.ts, file-archive.ts, workflow.ts, scripts/persistence-cli.ts and `npm run persistence`. Tests pending.
- Added tests/persistence-hosted.test.ts (config, gate, workflow, file archive, CLI refusals). First run pending.
- persistence-hosted 5/5; vercel-host-contract 11/11 after wrapping driver TypeError/RangeError (store-error.ts): the application had answered 400 with driver text for an unreachable store. Docs updated. Full verification pending.
- Phase 3 final evidence on Node v24.23.0 (all exit 0, local only): tsc; lint 0 errors; test:backend 3614 tests, 3596 pass, 0 fail, 18 skipped (opt-in live); Sites build; workerd checks 64 tests, 54 pass, 0 fail, 10 skipped; build:vercel; next start e2e 3/3. Hosted evidence: none.

## Pair binding (after independent review of 8a8f8c4)

- The gate proved the database only. rehearsal.ts now writes a per-restore pair marker to the object store (reserved prefix `.oron-migration/`) before certification and every gate (runtime, hostedStatus, CLI) requires it. gate.ts hides the reserved prefix from the application. Tests pending.
- tests/persistence-pair.test.ts 4/4. Mutation check: with the marker comparison removed from assertRestoreVerified the pair tests fail; restored. Docs updated. Full verification pending.
- Pair binding final evidence on Node v24.23.0 (all exit 0, local only): tsc; lint 0 errors; test:backend 3618 tests, 3600 pass, 0 fail, 18 skipped; Sites build; workerd 64 tests, 54 pass, 0 fail, 10 skipped; build:vercel; next start e2e 3/3. Hosted evidence: none.

## Atomic pair claim (after review of bbfbf65)

- The marker was written at certification with an overwriting put, so two databases could race into one empty object store. Now restoreSnapshot claims the store with create-if-absent (`onlyIf: { etagDoesNotMatch: "*" }`; Blob adapter: `allowOverwrite: false`; fixture R2: atomic check) before any application write; verifyRestore only confirms the claim. Tests pending.
- Pair tests rewritten for the claim: race (two DBs, one store), unavailable, lost response, dropped, damaged, resumed. persistence + host contract 38/38. Mutation check: with the Blob adapter overwriting on the claim, the race and contract tests fail; restored. Docs updated. Full verification pending.
- Atomic claim final evidence on Node v24.23.0 (all exit 0, local only): tsc; lint 0 errors; test:backend 3619 tests, 3601 pass, 0 fail, 18 skipped; Sites build; workerd 64 tests, 54 pass, 0 fail, 10 skipped; build:vercel; next start e2e 3/3. Hosted evidence: none.

## Cutover write freeze (branch codex/oron-vercel-write-freeze, from 1089982)

- Design: admission rows and one freeze row in `keys` under `migration:`; admit is `INSERT ... WHERE NOT EXISTS(freeze)`. Fence at the storage binding (lib/host/cutover/fence.ts) so no route needs classifying; request scope via AsyncLocalStorage; 503 + Retry-After when a scope's write was refused; callbacks admitted first and get 503 without Retry-After. No expiry anywhere; drain timeout marks the freeze failed and it stays frozen.
- Saved: lib/host/cutover/{admission,fence,runtime}.ts; store.ts db()/runtime() go through the fence when ORON_CUTOVER_FENCE=synthetic; route.ts and mcp/route.ts exports wrapped; 8 waitUntil call sites pass handOff(work). Tests, CLI and docs pending.
- tests/cutover-freeze.test.ts 10/10 (admission, multi-instance drain, hand-off, stream, crash, unknown outcome, cancel and epochs, digests). Scope is held past the response only for event streams. Entrypoint tests, CLI, docs pending.
- tests/cutover-entrypoints.test.ts 6/6 through the real API and MCP routes (fence off, scheduler, Telegram, HTTP, MCP, Google callback expiry). Audit so far during a freeze: GET /api/state 503 (writes lazily), metrics, privacy-revision, export, failover, goals 200; MCP oron_status and oron_refresh_memory 200, run_updates, check_goals, check_watches 503. Still to do: confirm why oron_refresh_memory and GET /api/state behave that way, page and server-action entrypoints, CLI, docs, full checks.
- CLI freeze commands and refusal cases added; store-access structural test added; architecture, design, decisions and PERSISTENCE gates written. Full verification pending.
- First full run: backend 3636/3618 pass/0 fail, both builds and next start e2e passed, but all 54 compiled Worker checks failed: fence.ts generated a random instance id at module load, which workerd forbids. Now chosen on first use. Rerunning.
- Checkpoint evidence after the fix, Node v24.23.0, all exit 0, fixture only: tsc; lint 0 errors; test:backend 3636 tests, 3618 pass, 0 fail, 18 skipped; Sites build; workerd 64 tests, 54 pass, 0 fail, 10 skipped; build:vercel; next start e2e 3/3. Known gap at this checkpoint (review): provider calls before the first storage write are not admitted, and handOff receives an already-started promise. Next: admission before mutating provider dispatch; handOff takes a factory.
- After checkpoint afa943d: fence.ts gains `outbound` (mutating fetch needs admission first), `handOff(start)` takes a factory run only after admission, `retainStarted` for the Telegram update context; runtime.ts wraps global fetch once when the fence is first found on; 7 call sites converted to factories. Unit tests rewritten; entrypoint and compiled-host tests pending.
- Compiled Worker fence-on test (tests/cutover-fence-workerd.e2e.mjs): the wrapper returns 503 (logged) but the client sees an empty 500. Investigating what the Sites/vinext layer does with the response. Do not use `git checkout` on cutover files: uncommitted work lives there.
- Cause found by the compiled Worker test: on Sites, build/sites-worker.ts answers /api/telegram/webhook itself and never reaches the API route, so the Telegram ingress was unfenced there (500 instead of 503, storage fence still refused the write). Wrapped that entry with fencedApi and retainStarted. Rebuilding.
- Admitted-dispatch repair evidence, Node v24.23.0, all exit 0, fixture only, every outbound request intercepted: tsc; lint 0 errors; test:backend 3639 tests, 3621 pass, 0 fail, 18 skipped; Sites build; workerd (4 CI files plus cutover-fence-workerd) 66 tests, 56 pass, 0 fail, 10 skipped; build:vercel; next start e2e 4/4. cutover-fence-workerd added to the CI workerd step. Next milestones queued: rollback branch; Sites operator snapshot/controls path.
- After b966ac3 (review): libSQL sends reads as POST. Added lib/host/cutover/transport.ts (host-private transport), passed to createClient in hosted-connect.ts; tests/fetch-sql-port.ts and three entrypoint tests (combined fixture under freeze, misclassification control, real web client honours the transport). Finding: MCP oron_status is 503 during a freeze because its Telegram status read is a POST. cutover tests 23/23. Full checks pending.
- Host-private transport evidence, Node v24.23.0, all exit 0, fixture only: tsc; lint 0 errors; test:backend 3642 tests, 3624 pass, 0 fail, 18 skipped; Sites build; workerd 66 tests, 56 pass, 0 fail, 10 skipped; build:vercel; next start e2e 4/4.

## Sites operator snapshot and controls (branch codex/oron-sites-operator-export, from 118e1d0)

- Platform check: the Sites Worker exports only `fetch` (build/sites-worker.ts) and hosting.json lists only the `mcp` capability; no private operator hook is visible in the repo. So: a default-disabled endpoint, and the hook question is recorded for the owner.
- Design: exportSnapshot now reads through a `SnapshotSource` port (rehearsal.ts, saved, persistence and cutover-freeze tests 39/39). The Sites surface serves that port one bounded request at a time (schema, rows, pulse, object list, object range) plus freeze controls; the export logic runs on the operator's machine against a remote source, so workerd never holds an export. Auth: flag + signed current owner (route) + env-provisioned expiring grant hash; nonce and skew per request; reads bound to the drained freeze epoch; responses AES-GCM encrypted under a key derived from the grant secret. Pending: admission drainStep with a bounded digest, operator.ts, operator-client.ts, wiring, tests, docs.
- Saved: admission.ts drainStep/SourceDigest/freezeToken; operator-crypto.ts, operator.ts, operator-client.ts, operator-host.ts; fixture R2 range reads; one branch in the API route. tsc clean. Tests (unit and compiled Worker) and docs pending.
- tests/cutover-operator.test.ts 5/5 (grant, refusals and replay, complete export equal to a local export with identical ciphertext on recreation, lost-answer retry, epoch binding and change detection). boundedSourceDigest is a change indicator computed in SQL plus the object listing, not a content digest. Next: compiled Sites Worker test through the real route with Miniflare D1/R2 (tests/cutover-operator-workerd.e2e.mjs, run with the loader), then docs/vercel-runtime/SITES-OPERATOR.md, architecture/design/decisions, full checks, push branch codex/oron-sites-operator-export. Then rollback branch (task 18).
- Rollback branch codex/oron-vercel-rollback (local, unpushed WIP commit): lib/host/persistence/reverse.ts written and type-checks, UNTESTED. Design: buildDelta(baseline, current archives) -> digest-bound delta with before/after; holdSource (migration:hold on the taking-over store, thaw refuses while held); applyDelta (target must be frozen+drained in delta epoch, full divergence scan vs baseline, quarantine with hashed ids, per-batch generation guard + per-change base guard, objects add first / delete last); verifyReverse; releaseTarget; invertDelta for undo. Still to do: tests/persistence-reverse.test.ts (add/update/delete, divergence quarantine, crash/partial resume, object/DB failure, lease, telegram dedupe rows, encrypted values, zero fetch, undo, hold/thaw), docs/vercel-runtime/ROLLBACK.md (binding swap comparison: not assumed; operator prerequisites: Sites has no write operator path), architecture/design/decisions.
- Paused rollback for review fixes on codex/oron-sites-operator-export (task 21): (1) UTF-8 byte accounting for rows + oversized-row path + bounded request read, (2) teardown only prunes nonces older than acceptance window, (3) seal re-checks epoch/state at end.
- Task 21 fixes implemented on operator branch; tests/cutover-operator.test.ts 8/8; mutation check run. Next: full checks, commit, push, report; then git checkout codex/oron-vercel-rollback, rebase/merge operator head into it? (no: keep isolated; rollback is based on fdcf8c7 + WIP commit; merge operator branch in when resuming) and write reverse tests + ROLLBACK.md.
- Operator fixes pushed at b2a7ca4 and merged into local codex/oron-vercel-rollback. Remaining on rollback: write tests/persistence-reverse.test.ts (scenario: Sites source seeded -> freeze/drain -> export baseline -> restore into Vercel fixture + verifyRestore -> Vercel accepts adds/updates/deletes incl. object add/replace/delete, telegram_updates row, encrypted-looking value -> freeze Vercel (beginFreeze/awaitDrain) -> export current -> buildDelta -> holdSource -> applyDelta on frozen Sites -> verifyReverse -> releaseTarget -> thaw), docs/vercel-runtime/ROLLBACK.md, architecture/design/decisions, full checks, push, report.
- Rollback: tests/persistence-reverse.test.ts written, 6/7 pass. Failing: crash test line ~196 "whole batches only: 16" (the bulk count after a failed 3rd db.batch; the assertion assumed 20 bulk rows per batch but batches mix other record changes, and the failing proxy counts every batch incl. none from tables before records). Fix the assertion (e.g. assert 0 < partial < 70 and that rerun completes), not the module. Then: docs/vercel-runtime/ROLLBACK.md + architecture/design/decisions, full checks, commit, push codex/oron-vercel-rollback, report.
- Queued task 22 (Bede 09:15): owner-run rehearsal CLI + encrypted authenticated archive; identity mapping backup retention and contentDisposition parity check in rollback.
- Rollback: reverse.ts + tests/persistence-reverse.test.ts 8/8 (incl. host-local identity backup and contentDisposition), mutation checks done, ROLLBACK.md and docs written. Next: full checks, commit, push codex/oron-vercel-rollback, report. Then task 22.
- Rollback review fix (Bede 09:28): durable object-operation rows (migration:object-op:), settleObjectOperation, create-only adds; tests 12/12. Next: full checks, commit, push rollback branch, report; then resume task 22 on codex/oron-owner-rehearsal (branch exists locally with no commits; rebase onto the new rollback head). Task 22 plan: lib/host/persistence/sealed-archive.ts (AES-256-GCM per file, HKDF from owner key file, HMAC file names, AAD = archive id + logical name, write-once via link, completion record), lib/host/cutover/owner-transport.ts (https origin pin, redirect manual, no forward), lib/host/cutover/owner-rehearsal.ts (runOwnerRehearsal(argv, io): gate ORON_OWNER_REHEARSAL=synthetic; secrets only from 0600 files; forward/status/thaw/verify/reverse-plan; syntheticOnly source wrapper), scripts/owner-rehearsal-cli.ts, tests/owner-rehearsal.test.ts. Sites session is carried as an opaque Cookie header value (platform injects oai-authenticated-user-id); unverified live.
- Bede 09:40: ambiguous object-call outcome fix in progress on rollback branch (task 24): thrown call keeps migration:object-op row open; settleObjectOperation needs settlement evidence; pre-dispatch refusal separate. Then ff codex/oron-owner-rehearsal and do task 22.
- Task 22 in progress on codex/oron-owner-rehearsal (from fa09875): written sealed-archive.ts, owner-transport.ts; remaining owner-rehearsal.ts (runOwnerRehearsal), scripts/owner-rehearsal-cli.ts, tests/owner-rehearsal.test.ts, docs OWNER-REHEARSAL.md.
- Task 22 implemented on codex/oron-owner-rehearsal: tests/owner-rehearsal.test.ts 5/5, docs/vercel-runtime/OWNER-REHEARSAL.md. Next: full checks, commit, push, report.
