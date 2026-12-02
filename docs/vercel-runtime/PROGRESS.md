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

## Request size parity: chat attachments (branch codex/oron-vercel-attachments, base 1089982)

- Plan: per-file authenticated staging through the existing DB and object ports (no direct-to-Blob: client upload tokens are not proven on this host). New modules only: lib/host/request-limits.ts, lib/oron/chat-upload-staging.ts, app/api/chat-uploads/[[...path]]/route.ts; one client edit in app/oron-turn-client.ts. The shared catch-all route, auth.ts and the host composition stay unedited: the send step rebuilds the original multipart request in process and calls the existing chat handler.
- lib/host/request-limits.ts written (untested).
- lib/oron/chat-upload-staging.ts written (untested).
- app/api/chat-uploads/[[...path]]/route.ts written (untested).
- route: path segments no longer decoded. app/oron-turn-client.ts: staged transport added beside the unchanged multipart request (untested).
- tests/chat-upload-staging.test.ts written (first run pending).
- chat-upload-staging.test.ts: 9/10 on first run; the session-cap case created sessions with timestamps ahead of the wall clock (test source); fixed, rerun pending.
- tests/chat-upload-transport-sites.test.ts written (first run pending).
- chat-upload-staging.test.ts: client restage case added (run pending).
- chat-upload-staging.test.ts: 11/11; mutation checks (digest check, request binding, single-winner claim removed in turn) each fail one test, restored. Owner-scoped lookup case added (run pending).
- build:vercel exit 0 with /api/chat-uploads/[[...path]] listed. tests/vercel-chat-uploads.e2e.mjs written (first run pending).
- vercel-chat-uploads.e2e.mjs under `next start` behind a 4.5 MB proxy: 2/2 on first run (real HTTP, real Chrome through playwright-core installed outside the repo).
- Sites build exit 0. Compiled Worker under local wrangler (synthetic identity headers, local D1 and R2): GET /api/chat-uploads answers `multipart`, staging POST and DELETE answer 404, and one 6,292,576 byte multipart POST /api/chat reaches the model step (503, no key locally). vinext routes the new static segment ahead of the catch-all.
- Vercel limits read from vercel.com/docs/functions/limitations on 2026-12-02. Audit and docs next.
- docs/vercel-runtime/ATTACHMENTS.md written.
- MIGRATION.md gate 10, architecture.md, design.md and decisions.md updated (one command). Final verification pending.
- Final evidence on Node v24.23.0 (local only, real exit statuses):
  - `npx tsc --noEmit -p .` exit 0 after the fresh builds (one earlier run exited 2 on stale git-ignored `.next/types/validator.ts` only, as in phase 2).
  - `npx eslint app/oron-turn-client.ts app/api/chat-uploads lib/host/request-limits.ts lib/oron/chat-upload-staging.ts tests/chat-upload-staging.test.ts tests/chat-upload-transport-sites.test.ts tests/vercel-chat-uploads.e2e.mjs` exit 0, no output.
  - `node --experimental-loader ./tests/node-loader.mjs --test tests/chat-upload-staging.test.ts tests/chat-upload-transport-sites.test.ts tests/conversation-turns.test.ts tests/outbox.test.ts tests/vercel-host-contract.test.ts tests/host-identity-sites.test.ts tests/persistence-contract.test.ts tests/persistence-hosted.test.ts tests/model-attachments.test.ts` exit 0: 122 tests, 122 pass.
  - `npm run build` (Sites) exit 0; `npm run build:vercel` exit 0.
  - `ORON_PLAYWRIGHT_DIR=<dir with playwright-core> ORON_CHROME_PATH=<chrome> node --test tests/vercel-chat-uploads.e2e.mjs tests/vercel-next-start.e2e.mjs` exit 0: 5 tests, 5 pass (playwright-core 1.56.1 installed outside the repo; without it the browser case skips).
  - Audit greps: `grep -rnE "content-length|formData\(\)|arrayBuffer\(\)|request\.text\(\)|request\.json\(\)|_BYTES\s*=" app lib components` and `grep -n "request\.\(text\|json\|formData\|arrayBuffer\|body\)" -r lib/oron app`.
  - Sites compiled Worker check: `npm run build`, drizzle/*.sql applied to local D1, `npm run start -- --port 3311` with a synthetic `.dev.vars` beside `dist/server/wrangler.json`, then curl with synthetic `oai-authenticated-user-*` headers.
- Not run: the full `npm run test:backend` suite and whole-repo lint (verification was scoped to this change), Node 22.13, any Vercel deployment, hosted stores, a live model.
- No edit to the shared catch-all route, auth.ts, attachments.ts, next.config.ts, package.json or the host composition.

## Attachment review fixes (from 065e60a)

- Plan: (1) admission is one INSERT whose WHERE counts the owner's sessions, so the cap cannot be exceeded by any interleaving and no admitted session is ever evicted; (2) each session is a generation bound in SQL to the privacy revision, its conversation and its turn key at open; part and send re-check that binding in the same statement or lookup; a cancelled turn, a deleted conversation or a newer revision invalidates it and the sweep removes it. No freeze module exists on any pushed branch; asked the owner where it lives.
- chat-upload-staging.ts: atomic admission count, generation binding (liveSql), closeChatUploadsFor (untested).
- route: send admits under the generation's revision and refuses a different client revision; DELETE by request ID (untested).
- oron-turn-client.ts: a discard on a staged host also asks for the staged bytes to be removed (untested).
- chat-upload-staging.test.ts: 11/11 after the module change; interleaving, generation and invalidation cases added (first run pending).
- chat-upload-staging.test.ts 16/16 on first run; mutation checks (cap out of the insert, revision out of liveness, cancelled turn out of liveness, no generation revision forwarded, client revision not compared) each fail 1 to 3 tests; restored, 16/16. e2e HTTP case extended (run pending after build).
- build:vercel exit 1 on a test type (sessions() lacked privacyRevision); fixed, rebuild pending.
- e2e 2/2 after rebuild (forget, discard and 20-open burst over HTTP under next start). ATTACHMENTS.md updated for the review fixes.
- Milestone 1 evidence (Node v24.23.0, local): tsc exit 0; scoped eslint exit 0; staging, transport, conversation-turns, outbox and host-contract tests 111/111; build:vercel exit 0; Sites build exit 0; vercel-chat-uploads e2e 2/2. Broad offline suite runs on the pushed commit in a detached worktree.
- Milestone 1 pushed as ff450dc. Milestone 2 plan: lib/host/write-freeze.ts (provisional seam, no freeze module is published), staging writes and housekeeping refuse while frozen, lib/host/persistence/transient.ts (export refuses staging rows and objects; purge with proof). write-freeze.ts written (untested).
- chat-upload-staging.ts: refuses writes and skips housekeeping while the host is frozen (untested).
- route: every staging write answers 503 writes_frozen with Retry-After while the host is frozen (untested).
- lib/host/persistence/transient.ts written (untested).
- rehearsal.ts: exportSnapshot refuses a source with transient state (new code transient_state) (untested).
- chat-upload-staging.test.ts: freeze, export refusal and purge proof case added (first run pending).
- Milestone 1 broad offline suite on ff450dc (detached worktree, npm run test:backend): exit 0, 3638 tests, 3620 pass, 0 fail, 18 skipped (opt-in live).
- Freeze case 17/17 on first run; mutation checks (sweep ignoring the freeze, export not checking transient state) each fail it; restored. staging + persistence-* + host-contract 55/55. Docs updated (ATTACHMENTS, PERSISTENCE, decisions).
- Milestone 2 evidence (Node v24.23.0, local): scoped eslint exit 0; build:vercel exit 0; Sites build exit 0; e2e (vercel-chat-uploads, vercel-next-start) 5/5; tsc exit 0 with the git-ignored .next/types removed (the Sites build run after build:vercel rewrites .next/types/routes.d.ts, and tsc then exits 2 on .next/types/validator.ts only). Broad suite runs on the pushed commit.

## Review of f95391e (owner, 08:12): join the durable freeze, epoch-bound purge

- Findings read from `origin/codex/oron-vercel-write-freeze` afa943d (not modified): the freeze fences `db()` and `runtime().BUCKET` (`lib/host/cutover/fence.ts`, `runtime.ts`); every write takes a durable admission row (`migration:admission:*` in `keys`) in the statement that checks `migration:freeze`; `fencedApi(handle)` gives a request one scope and answers 503 if any write inside was refused; freeze state is `{ epoch, token, status }`, an epoch is never reused after a thaw; `awaitDrain` and `confirmQuiescent` call `exportSnapshot` for the digest.
- Consequence: staging already writes only through `db()` and `runtime().BUCKET`, so it joins durable admission once the branches are combined. My `lib/host/write-freeze.ts` boolean is fixture evidence only and is to be removed.
- Plan (in order):
  1. Merge afa943d into this branch (real merge, both sides kept; their branch untouched). Delete `lib/host/write-freeze.ts`, `ChatUploadFrozenError`, `assertWritable` and the preflight in the route. Export the staging route through `fencedApi(handle)`.
  2. Sweep: a refused write must not be swallowed as an ordinary failure; rethrow `isFreezeRefusal` errors.
  3. `purgeTransientState`: default-disabled (`enabled: true` required, CLI only, no route); bound to an operator-held `{ epoch, token }`; every delete statement conditional on that freeze row and on zero admissions; refuses an epoch or token change; writes an epoch-bound proof row `migration:transient-purge`; the proof is void after any thaw because the epoch is spent. Note for the freeze agent: `awaitDrain` will fail closed with `transient_state` until the purge has run, and a thaw-blocking hold would need a change in its branch.
  4. Tests (synthetic): in-flight part upload vs drain (admission row visible, drain waits, purge refused while admitted); thaw and refreeze during the purge (refused, no proof); frozen staging routes answer 503 from the fence; purge disabled by default.
  5. Then payload parity: inbox image event (new static routes `/api/service/inbox/image` and `/api/service/inbox/staged-events`, in-process call to the unchanged events handler, Sites answers 404 so the bridge falls back to inline JSON) and streamed Markdown and wiki exports.
- Also: remove trailing blank lines in the two Markdown files `git diff --check` reports.
- Milestone 2 broad suite on f95391e is running in ~/repos/.oron-wt-m2 (log /tmp/backend-m2.log).
- Milestone 2 broad suite on f95391e: exit 0, tests 3639,pass 3621,fail 0,skipped 18,. Trailing blank lines removed from decisions.md and PERSISTENCE.md.

## Cutover write freeze (branch codex/oron-vercel-write-freeze, from 1089982)

- Design: admission rows and one freeze row in `keys` under `migration:`; admit is `INSERT ... WHERE NOT EXISTS(freeze)`. Fence at the storage binding (lib/host/cutover/fence.ts) so no route needs classifying; request scope via AsyncLocalStorage; 503 + Retry-After when a scope's write was refused; callbacks admitted first and get 503 without Retry-After. No expiry anywhere; drain timeout marks the freeze failed and it stays frozen.
- Saved: lib/host/cutover/{admission,fence,runtime}.ts; store.ts db()/runtime() go through the fence when ORON_CUTOVER_FENCE=synthetic; route.ts and mcp/route.ts exports wrapped; 8 waitUntil call sites pass handOff(work). Tests, CLI and docs pending.
- tests/cutover-freeze.test.ts 10/10 (admission, multi-instance drain, hand-off, stream, crash, unknown outcome, cancel and epochs, digests). Scope is held past the response only for event streams. Entrypoint tests, CLI, docs pending.
- tests/cutover-entrypoints.test.ts 6/6 through the real API and MCP routes (fence off, scheduler, Telegram, HTTP, MCP, Google callback expiry). Audit so far during a freeze: GET /api/state 503 (writes lazily), metrics, privacy-revision, export, failover, goals 200; MCP oron_status and oron_refresh_memory 200, run_updates, check_goals, check_watches 503. Still to do: confirm why oron_refresh_memory and GET /api/state behave that way, page and server-action entrypoints, CLI, docs, full checks.
- CLI freeze commands and refusal cases added; store-access structural test added; architecture, design, decisions and PERSISTENCE gates written. Full verification pending.
- First full run: backend 3636/3618 pass/0 fail, both builds and next start e2e passed, but all 54 compiled Worker checks failed: fence.ts generated a random instance id at module load, which workerd forbids. Now chosen on first use. Rerunning.
- Checkpoint evidence after the fix, Node v24.23.0, all exit 0, fixture only: tsc; lint 0 errors; test:backend 3636 tests, 3618 pass, 0 fail, 18 skipped; Sites build; workerd 64 tests, 54 pass, 0 fail, 10 skipped; build:vercel; next start e2e 3/3. Known gap at this checkpoint (review): provider calls before the first storage write are not admitted, and handOff receives an already-started promise. Next: admission before mutating provider dispatch; handOff takes a factory.
- Merged afa943d (2ce02f4; doc conflicts were append-only, both sides kept); staging + cutover + persistence-hosted tests 42/42 on the merge. Removed lib/host/write-freeze.ts and every preflight; staging route exported through fencedApi; freeze refusals rethrown from sweep, close and send cleanup (one command; tests pending).
- transient.ts: purge is default-disabled, bound to an operator-held freeze epoch and token, refuses admitted writers and epoch changes, records an epoch-bound proof (untested).
- transient.ts: freeze key names repeated locally to avoid an import cycle (admission -> rehearsal -> transient).
- chat-upload-staging.test.ts: fixture freeze case replaced by the combined durable-freeze case (fence on; in-flight upload vs drain; thaw/refreeze during purge) (first run pending).
- Combined case first run: 16/17; the test expected 503 for a request that writes nothing (different bytes for a stored slot, answered 409 from reads alone); test corrected to upload to an empty slot, and that 409 is now asserted. Rerun pending.
- Combined case: the frozen send now uses a complete session (an incomplete one answers 409 from reads alone). Rerun pending.
- Combined durable-freeze case 17/17. Mutation checks: row delete not bound to the epoch fails it; route not exported through fencedApi fails it; restored 17/17. Next: tsc, lint, cutover + persistence tests, builds, e2e, docs (ATTACHMENTS freeze section, PERSISTENCE, decisions), commit, push, broad suite; then inbox image and export streaming per the plan above.
- tsc exit 2 on closure-assigned test variables narrowed to never; declared with a cast, rerun pending. eslint exit 0; cutover + persistence + host-contract + transport tests 58/58.
- tsc exit 0. Remaining for this milestone: build:vercel, Sites build, staging test rerun, e2e, docs (ATTACHMENTS.md freeze section still describes the removed write-freeze.ts shim and the boolean purge: rewrite it; PERSISTENCE.md transient paragraph; decisions.md entry), commit, push, broad suite in a detached worktree.
- Docs rewritten for the durable freeze (ATTACHMENTS freeze section, PERSISTENCE transient paragraph, decisions entry).
- Milestone 3 checks: build:vercel exit 0; Sites build exit 0; compiled e2e (tests/vercel-chat-uploads.e2e.mjs and tests/vercel-next-start.e2e.mjs as listed) 5/5; staging + transport + cutover tests rerun after the builds (see commit). Broad suite started in a detached worktree.

## Payload parity: inbox image event (after e1bc6e3)

- Design changed from the earlier plan (no staging): one 4 MiB image plus its event JSON (bounded at 20,000 bytes) fits in one request when the image travels as raw bytes, so no transient state is needed. New static route `POST /api/service/inbox/image-event` (multipart: `event` JSON without `image.data`, `image` file). It checks service access, bounds the body (4 MiB + 20,000 + 8,192 framing = 4,222,496 bytes, under 4,500,000), rebuilds the original JSON event with base64 and calls the unchanged catch-all `POST /api/service/inbox/events` in process. `events` with inline base64 is untouched (Sites and small images keep working).
- Bridge client (`site/scripts/personal-inbox-bridge/core.mjs`): new `eventRequest` sends image events to `image-event` and falls back to `events` JSON on 404 or 405; `bridge.mjs` uses it for the `events` endpoint only. The spool format is unchanged.
- Tests planned: `site/tests/inbox-image-event.test.ts` (real HTTP behind the 4.5 MB cap, Vercel composition, fence on): 4 MiB image refused inline by the cap and accepted through `image-event`; same event id as the inline form (dedup); owner image download returns the same bytes; negative cases; fallback on 404.

## Review of e1bc6e3 (owner, 08:21)

- Fixed: the merge left `||||||| 1089982` diff3 base markers in architecture, decisions, design, PERSISTENCE and PROGRESS (my cleanup removed only the other three marker kinds). Each base block was empty; markers removed, both sides' sections kept (checked: no line of afa943d's docs is missing). `git diff --check f95391e` is clean. The `||||||| 79b8346` lines in three docs are already in 1089982 and on the freeze branch and are not touched here.
- Inbox image-event route (uncommitted, moved to ~/repos/.oron-paused/service-route) is paused until the purge fix is pushed.
- Purge findings accepted: HELD omits `status='drained'`; a database read before an object delete cannot stop a thaw during the delete.
- Plan:
  1. `exportSnapshot` gains `transient: "refuse" | "exclude"` (default refuse). The freeze digest must ignore transient state or a source with staged files can never reach `drained`: one line in `sourceDigest` (`lib/host/cutover/admission.ts`) passes `"exclude"`. That is the only edit to a freeze file on this branch and is reported to the freeze agent as a required change in its branch.
  2. One durable purge claim: a single batch inserts `migration:transient-purge-claim` `{ epoch, claim, purgeToken, operator: sha256(operator token), startedAt }` and rotates the freeze row's token to `purgeToken`, only where the freeze row has this epoch, this operator token, `status='drained'`, and zero admissions. From then `thaw(operator token)` is refused by its own `WHERE` (`stale_freeze`) with no change to `thaw`. No writer can be admitted (freeze row exists) and none was (zero admissions), so the claim covers a quiet interval.
  3. Deletes and verification run under the claim; the finish is one batch: proof row (where the claim is held and no transient row exists), token restored to the operator's, claim removed. Objects are listed empty twice before it.
  4. Crash recovery: a claim left behind keeps the source frozen and unthawable. Rerunning the purge with the same epoch and operator token resumes it (hash match); `releaseTransientPurge` restores the token without a proof.
  5. Tests: draining and failed refused; object delete paused while `thaw` is attempted (refused, purge completes, then thaw works); crash after claim, resume, release; wrong token cannot resume.
- rehearsal.ts: transient kinds and prefixes are outside the snapshot namespace (table filter, object listing); exportSnapshot option transient refuse|exclude (default refuse). admission.ts sourceDigest passes exclude (the one freeze-file edit). Untested; purge rewrite next.
- transient.ts rewritten: HELD requires status drained; durable claim rotates the freeze token (thaw excluded); finish batch writes proof, restores token, removes claim; resume and releaseTransientPurge. rehearsal.ts: an empty restore target also holds no transient state. Tests next.
- Combined case rewritten for the claim: 17/17. Mutations each fail it: HELD without drained; claim that does not rotate the token; digest that does not exclude transient state. (The admission.ts line was reverted by my mutation cleanup and reapplied.) Next: tsc, lint, cutover + persistence tests, both builds, e2e, docs, push.
- Broad suite on e1bc6e3: exit 0, tests 3656, pass 3638, fail 0, skipped 18. Purge-claim checks: tsc 0, eslint 0, staging + cutover + persistence + host-contract tests 75/75. Docs updated (ATTACHMENTS, PERSISTENCE, decisions). Builds and e2e running.
- Milestone 4 checks: vercel build=0 tests 2 pass 2 fail 0 sites build=0 . Pushed; broad suite started in a detached worktree (log ~/repos/.oron-paused/backend-m4.log). Resume inbox image-event from ~/repos/.oron-paused/service-route.

## Review of af15686 (owner, 08:28): one executor per purge claim

- Inbox image-event work paused again, uncommitted: route in ~/repos/.oron-paused/inbox/service, bridge edits (core.mjs eventRequest, bridge.mjs) as ~/repos/.oron-paused/inbox/bridge.diff. Test file not yet written (plan: Vercel-composition harness like chat-upload-staging.test.ts with SITE_OWNER_PRIVATE and SERVICE_TICKS_ENABLED true, `./inbox-generation` stubbed, connect through `/api/service/inbox/connect`, event shape as `eventBody` in tests/inbox-api.test.ts, owner image at `GET /api/inbox/{id}/image`).
- Finding accepted: `releaseTransientPurge` and a same-token resume can act while the first executor is awaiting an object list or delete.
- Plan: the claim records one `executor` id. A call that finds a claim is refused (`claimed`) unless it passes `processConfirmedStopped: true`; release needs the same attestation (`not_attested`). Takeover rotates the claim's purge token and executor in one batch with the freeze row; release restores the operator token. Either way the old executor's next `HELD` check fails, and it now checks immediately before every object delete, so a paused executor does no I/O after it resumes. Residual, documented: a delete request already sent cannot be recalled.
- Tests: active purge (paused in the object list) plus release without attestation, thaw, and same-token resume, all refused; attested release then thaw, then the paused executor resumes and issues no delete and no row change; attested takeover while paused, second finishes, first does nothing.
- transient.ts: executor id on the claim; resume needs takeover attestation and rotates the purge token; release needs attestation; freeze re-read before each object delete (untested).
- One-executor fix: combined case 17/17; mutations each fail it (no re-read before object delete; resume without attestation; release without attestation). tsc 0, eslint 0, staging + cutover + persistence + host-contract 75/75. Broad suite on af15686: exit 0, tests 3656, pass 3638, fail 0, skipped 18. Docs updated. Next: push, builds, broad suite on this commit, then resume inbox (see paused paths above).
- Broad suite on e3e8390 (same source as 99aa4e1, which only removes a blank line in decisions.md): exit 0, tests 3656, pass 3638, fail 0, skipped 18. build:vercel exit 0 and Sites build exit 0 on 99aa4e1. Resuming inbox image-event from ~/repos/.oron-paused/inbox (route + bridge.diff).
- Inbox image-event: route and bridge edits restored in the working tree. Writing site/tests/inbox-image-event.test.ts now.
- inbox-image-event.test.ts first run 4/5: a server without the route answers 400 from the catch-all (multipart is not JSON), not 404. Fix: the route marks its answers with X-Oron-Inbox-Image-Event; the bridge falls back to JSON only on an unmarked 400/404/405/415. Rerun pending.
- Inbox image-event: tests 5/5 in inbox-image-event.test.ts; with bridge, WhatsApp e2e and inbox-api tests 42/42. Committed. Remaining for this milestone: tsc, eslint (route, core.mjs, bridge.mjs, test), both builds (check the route appears in each build's route list), compiled next-start check of the route behind the cap if cheap, docs (ATTACHMENTS audit row + next assignments + verification, design/architecture/decisions, site/docs/PERSONAL-INBOX-BRIDGE.md), push. Then export streaming.

## Milestone 6: large export responses (in progress)

- Inbox image-event is committed locally (tsc 0, eslint 0, tests 42/42); its builds are running in shell m6 (log ~/repos/.oron-paused/m6-checks.log); its docs are not written yet.
- Export plan, no edit to the catch-all route: `lib/host/response-stream.ts` (`responseTransport()` from HOST_KIND, `streamed(response)` re-emits a complete body in 64 KiB chunks without Content-Length) and two route modules, `app/api/export/route.ts` and `app/api/wiki/export/route.ts`, that call the catch-all GET in process (same auth, same bytes, same headers). On Sites they return that response unchanged. Test: tests/export-stream.test.ts, real HTTP, synthetic sources over 4.5 MB, a proxy that refuses a non-chunked response over the cap, byte equality with the catch-all answer.
- Not established and to be reported: whether Vercel counts this as a streamed response. Hosted measurement pending.
- Export: lib/host/response-stream.ts, app/api/export/route.ts, app/api/wiki/export/route.ts, tests/export-stream.test.ts 7/7. Committed. m6 builds (inbox commit; Sites build may have included export files): see log. Next: tsc/eslint, both builds again with route lists, compiled next-start check that /api/export and image-event resolve to the new routes, vinext precedence check, docs for both milestones, push, broad suite.
- Docs written for inbox image-event and export streaming (ATTACHMENTS, architecture, design, decisions, PERSONAL-INBOX-BRIDGE). Checks running in shell m7 (log ~/repos/.oron-paused/m7-checks.log): tsc 0, eslint 0 so far; builds and compiled e2e pending.
- Milestone 5/6 checks on this tree: tsc 0; eslint 0 (new routes, response-stream, bridge, new tests, e2e); build:vercel exit 0 listing /api/export, /api/wiki/export, /api/service/inbox/image-event; Sites build exit 0; compiled e2e with Chrome (ORON_PLAYWRIGHT_DIR=~/tools/pw/node_modules) 6/6 after lowering the notes threshold to 1 MB (first run failed: 100 notes export as 1,582,455 bytes). Not run: the new routes inside the compiled Sites Worker under wrangler. Broad suite started in a detached worktree (log ~/repos/.oron-paused/backend-m7.log).
- Broad suite on 5fd99e4: exit 0, tests 3668, pass 3650, fail 0, skipped 18.

## Review of 5fd99e4 (owner, 08:42): signed inbox ingress for Vercel, compiled large export, streamed() without a second buffer

- Findings accepted: inbox service routes authenticate only through `serviceOwner()` flags behind the Sites edge bearer; that cannot be enabled on Vercel by passing flags through. `streamed()` holds a second full buffer. The compiled export check was under 4.5 MB.
- Plan (signed ingress), all on this branch, no edit to the catch-all, the composition or `serviceOwner`:
  - `site/lib/host/vercel/inbox-ingress.ts`: config from process.env on the Vercel host only: `ORON_INBOX_INGRESS=signed`, `ORON_INBOX_INGRESS_SECRET` (32+ chars), `ORON_INBOX_INGRESS_OWNER` (explicit owner id, never `keyGet('owner')`), `SITE_ORIGIN` (audience). Any missing: 403, off. Names are proposals for the core workstream.
  - Proof: `Authorization: Oron-Inbox-HMAC-v1 <hex>`, `X-Oron-Timestamp`, `X-Oron-Nonce`; HMAC-SHA256 over version, method, audience, path, operation, timestamp, nonce, content type, SHA-256 of the body bytes. Skew 300 s. Nonce claimed by one INSERT OR IGNORE in `keys` (`inbox-ingress:nonce:`), bounded prune.
  - Order: signature and skew (no write), then `fencedApi` scope, then nonce claim (first write, refused by a freeze before anything is consumed), then the inbox operation. Every answer after a valid signature carries `X-Oron-Inbox-Receipt` (HMAC over operation, nonce, status, body hash), including the freeze 503.
  - Routes: `app/api/service/inbox/[...operation]/route.ts` shadows the catch-all for every inbox service path; on Sites it calls the catch-all unchanged; on Vercel only the signed ingress, operations allow-listed (connect, events, outbox, ack, invalidate, class-window). `image-event` uses the same ingress on Vercel and its current code on Sites.
  - Bridge: `ORON_INBOX_INGRESS_SECRET` set means signed mode: signs every request, verifies every receipt, never sends the Sites bearer; otherwise unchanged.
- Then: compiled export over 4.5 MB with pre-seeded synthetic source rows; `streamed()` rechunks `response.body`.
- Written (untested): lib/host/vercel/inbox-ingress.ts, app/api/service/inbox/[...operation]/route.ts, image-event route split into Sites (unchanged) and Vercel (signed) paths. Next: bridge signing in core.mjs/bridge.mjs, then tests.
- Signed ingress tests in tests/inbox-image-event.test.ts: 8/9; failing: 'bytes that are not the stated format' gives 500 TypeError on the signed path (400 before). Bridge signing written in core.mjs/bridge.mjs. Investigating.
- Signed ingress: tests/inbox-image-event.test.ts 9/9; with bridge, WhatsApp e2e and inbox-api 46/46. Fix for the 500: the ingress maps RecordNotSavedError 409 and TypeError/RangeError 400 as the catch-all does. Mutations M1..M4 (replay, clock, path, body) run; results in next line. Committing.
- Mutations: M1 replay not refused 2 fail; M2 no clock check 1 fail; M3/M4 (path or body left out of the server's message) fail at setup because the bridge's proof no longer verifies. Next: streamed() rechunk, compiled export over 4.5 MB with pre-seeded rows, docs, checks.
- streamed() now rechunks response.body as pulled (no full buffer); export-stream.test.ts 7/7 with a pull-count and cancel assertion. Compiled e2e third case now seeds 100 note sources of 58,000 chars through POST /api/sources (provider note) and requires each export over 4,500,000 bytes; run pending with builds. Committed as work in progress. Remaining: tsc, eslint, build:vercel (expect /api/service/inbox/[...operation]), e2e with ORON_PLAYWRIGHT_DIR=~/tools/pw/node_modules ORON_CHROME_PATH=~/.local/bin/google-chrome, Sites build, docs (ATTACHMENTS inbox section: signed ingress, config names, receipts; architecture; design; decisions; PERSONAL-INBOX-BRIDGE), push, broad suite.
- tsc fixed (fencedApi handler arity, JSDoc type for the bridge's ingress option, BodyInit cast in the test): exit 0. Docs for the signed ingress written (ATTACHMENTS, architecture, design, decisions, PERSONAL-INBOX-BRIDGE). Next: commit, then eslint, build:vercel, e2e (ORON_PLAYWRIGHT_DIR=~/tools/pw/node_modules ORON_CHROME_PATH=~/.local/bin/google-chrome node --test tests/vercel-chat-uploads.e2e.mjs tests/vercel-next-start.e2e.mjs), Sites build, targeted tests, push, broad suite in a detached worktree, record results and export sizes, report to Bede.
- Checks on this source: tsc 0; scoped eslint 0 (app/api/service, app/api/export, app/api/wiki, response-stream, inbox-ingress, bridge scripts, three test files); targeted 70/70 (inbox-image-event, export-stream, personal-inbox-bridge, inbox-whatsapp-e2e, inbox-api, chat-upload-staging); build:vercel 0 with /api/service/inbox/[...operation]; compiled next start e2e 6/6 (/api/export 5,804,655 bytes in 90 chunks, /api/wiki/export 6,052,341 bytes in 93 chunks, 100 seeded note sources); Sites build 0. Broad suite running next. Hosted verification pending.
- Review of d4c3887 (Bede): require HTTPS SITE_ORIGIN; compare the request's effective origin (https + Host header as the platform routed it; X-Forwarded-* and request.url never consulted) with the configured origin before body read or nonce; refuse when ORON_INBOX_INGRESS_OWNER differs from the stored keys.owner before nonce claim and dispatch (check only, never a fallback). Tests: wrong host, alias, forwarded override ignored, http origin config, owner mismatch/absent. Broad suite on d4c3887 running in shell 'broad' (log ~/repos/.oron-paused/broad.log).
- Origin and owner checks done. inbox-image-event 11/11; mutations M5 (no origin check), M6 (X-Forwarded-Host honoured), M7 (no owner check), M8 (http allowed) each fail one test. tsc 0, scoped eslint 0, targeted 72/72 (same six files), build:vercel 0, compiled e2e 6/6 (export 5,804,655 and 6,052,341 bytes), Sites build 0. Broad suite on d4c3887 ran while files were being edited and mutated: 3,672 tests, 3,653 pass, 1 fail (inbox-whatsapp-e2e timed-out send, passes 6/6 alone), 18 skipped; rerunning on the final commit with nothing else running.
- Broad offline suite on 62a5f30 (npm run test:backend, nothing else running): 3,674 tests, 3,656 pass, 0 fail, 18 skipped. Hosted verification pending.

## Webhooks workstream (branch codex/oron-vercel-webhooks from b70d870)

- Assignment (Bede, 09:03): inbound provider webhooks on Vercel so the Telegram relay Site is not a permanent dependency; WhatsApp parity on the baseline's real path. Fixture only.
- Verified by reading: relay `telegram-relay/lib/telegram-relay.mjs` (exact path no query, POST, both secrets set else 503, constant-time `X-Telegram-Bot-Api-Secret-Token`, `application/json` else 415, 150,000 byte bound else 413, JSON with safe-integer `update_id` else 400, forwards to fixed private origin with Sites bearer and the same secret, 180 s timeout, redirect manual, answers only 200 or 503). App `webhookRequest` in `site/lib/oron/telegram.ts` (POST, secret from `runtime().TELEGRAM_WEBHOOK_SECRET`, `jsonBody` 150,000 chars, student update first, `handleUpdate` awaited, 503 while `pending|processing|sending`), reached through the catch-all inside `fencedApi`. `handleUpdate` uses `keyGet('owner')`, inbox Telegram first, durable `telegram_updates` insert and claim.
- WhatsApp in the baseline is the Baileys sidecar (`site/scripts/personal-inbox-bridge`) posting to `/api/service/inbox/*`. No Meta webhook exists in source (no hub.verify_token, graph.facebook or x-hub-signature). Its Vercel path is the signed inbox ingress already on this branch.
- Constraint found: the Vercel composition exposes only `SITE_ORIGIN` and `ORON_CUTOVER_FENCE` through `env`; no pushed branch has a production composition. `TELEGRAM_BOT_TOKEN`, `TOKEN_ENCRYPTION_KEY` and model keys are therefore unreadable in a compiled Vercel build, so provider dispatch cannot run there until the production composition exposes them. Plan: ingress module reads only its own settings from process.env; handler-level tests wrap the Vercel composition with the provider settings; compiled tests cover the gates and non-dispatch outcomes.
- Design (before source edits): `site/lib/oron/telegram.ts` gets `acceptTelegramUpdate(update, ctx)` (the body of `webhookRequest` after the secret check; `webhookRequest` unchanged in behaviour) and `configuredWebhookUrl` accepts, on the Vercel host only, exactly `${SITE_ORIGIN}/api/telegram/webhook`. New `site/lib/host/vercel/telegram-ingress.ts` (`ORON_TELEGRAM_INGRESS=direct`, `TELEGRAM_WEBHOOK_SECRET` 16+ chars, HTTPS `SITE_ORIGIN`, read from process.env there only): relay's checks in the relay's order plus the routed-Host origin check, then `fencedApi`, then `acceptTelegramUpdate`; answers only `OK` 200 or a generic body, like the relay. New route `site/app/api/telegram/webhook/route.ts`: Sites hands to the catch-all, Vercel runs the ingress. Tests: `tests/telegram-ingress.test.ts` (scenario table run through relay + Sites handler and through the Vercel ingress, same store schema, intercepted Telegram), compiled gates in a new e2e file. Another finding: `configuredWebhookUrl` only accepts `*.chatgpt.site`, so registration from Vercel is impossible in the baseline.
- tests/telegram-ingress.test.ts written: 9/9 (scenario table through relay+Sites and through the Vercel ingress, intercepted Bot API, stubbed model; freeze; default off; origin; registration). Next: mutation checks, compiled e2e (tests/vercel-webhooks.e2e.mjs: Telegram gates + signed WhatsApp sidecar ingress via node:http with Host set), docs/vercel-runtime/WEBHOOKS.md with settings and cutover/rollback, checks, push.
- Compiled e2e tests/vercel-webhooks.e2e.mjs 2/2 (build:vercel lists /api/telegram/webhook; signed outbox with no connected bridge answers 403 receipted). Mutations T1..T5 (secret, origin, bound, admission, always acknowledge) each fail a test. docs/vercel-runtime/WEBHOOKS.md written (baseline, contract, settings, verification, hosted confirmations, cutover and rollback). Next: architecture/design/decisions lines, tsc, eslint, relay tests, Sites build, broad suite, push codex/oron-vercel-webhooks.
- Checks so far: tsc 0; relay tests 8/8; eslint had one no-var error in telegram-ingress.test.ts (fixed, rerun pending); Sites build running. Then rerun telegram-ingress + eslint, commit, push, broad suite.
- eslint 0, tsc 0, targeted 50 expected (telegram-ingress, telegram-webhook, inbox-image-event) recorded on next line; Sites build 0. Pushing; broad suite next (log ~/repos/.oron-paused/broad-w.log).
- Review of 1413a2e (Bede, 09:14), to do: (1) rewrite WEBHOOKS.md rollback: disable and drain Vercel writer and inbound delivery first; reconcile all accepted changes incl. terminal Telegram update ids and pending/uncertain deliveries into the frozen Sites store; verify; repoint the single webhook while writers are closed (operator-side authorized change); thaw Sites only after parity. (2) student Telegram scenarios through the direct Vercel handler in tests/telegram-ingress.test.ts or a new file: stale approval, no-owner, wrong-student rejection, one delivery result (see tests/student-telegram-fixture.ts, tests/student-telegram.test.ts). (3) acbb17b dining hand-off: find which branch has it (git branch -r --contains acbb17b after fetch); include when integrated. (4) compiled dispatch-mock composition test stays a final gate. Broad suite on 1413a2e running in shell broadw, log ~/repos/.oron-paused/broad-w.log.
