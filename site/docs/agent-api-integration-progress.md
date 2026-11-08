# Agent API integration staging checkpoint

Goal: stage verified owner-scoped email invitation workflow, provider bindings, tests, and the reviewed WhatsApp bridge retry fix for final integration.

Constraints: preserve the five existing goal/accountability changes at base `31fd1e3`; copy only the nine allowlisted source/test files from the disposable worktree; no commits, push, deploy, live service restart, or provider writes. Keep this handoff free of source contents, credentials, and machine-specific paths.

Baseline: staging checkout is clean at `31fd1e3`. No allowlisted files are present as local changes. Workflow and provider tests passed 29/29 with Agents/Decisions API tests; TypeScript has one unrelated missing scheduler-service module diagnostic. Bridge tests and syntax checks passed 29/29 before this integration.

Copy progress: none yet. Next: copy `lib/oron/sheffield-event-workflow.ts`, then record its hash and update this checkpoint before the next source/test copy.

Copy checkpoint: `lib/oron/sheffield-event-workflow.ts` is staged and SHA-256 matches its reviewed source (`f12fc1c3846cde2c8c8dc01cead2edb26006c6865e80a18949cd963e9011eaa6`). No conflicts. Next: copy `lib/oron/email-invitation-provider.ts`.

Copy checkpoint: `lib/oron/email-invitation-provider.ts` is staged and SHA-256 matches its reviewed source (`40f3cb65f9e5f1e0de7b627c5a6c42ef9bced1f307b9362a141ef1b8cf547c3a`). No conflicts. Next: copy `tests/sheffield-event-workflow.test.ts`.

Copy checkpoint: `tests/sheffield-event-workflow.test.ts` is staged and SHA-256 matches its reviewed source (`9a8c215c04f23fbf2af3f2ccada7731e12933203dfa3da8b41e2703822a5b258`). No conflicts. Next: copy `tests/email-invitation-provider.test.ts`.

Copy checkpoint: `tests/email-invitation-provider.test.ts` is staged and SHA-256 matches its reviewed source (`f73acbbb197f933f84331aac4b0b830a7136a351f4bb6ff82486e85457095d2f`). No conflicts. Next: copy `scripts/personal-inbox-bridge/connection.mjs`.

Copy checkpoint: `scripts/personal-inbox-bridge/connection.mjs` is staged and SHA-256 matches its reviewed source (`3109a06c94c25061d3efa4547e08ccb59e9f30da421a37eea771408bbec6e521`). No conflicts. Next: copy `scripts/personal-inbox-bridge/bridge.mjs`.

Copy checkpoint: `scripts/personal-inbox-bridge/bridge.mjs` is staged and SHA-256 matches its reviewed source (`66abfffbec456d7c74aa1715509a37b38be3f05725d9c63fe361996eb43defb6`). No conflicts. Next: copy `scripts/personal-inbox-bridge/runtime.mjs`.

Copy checkpoint: `scripts/personal-inbox-bridge/runtime.mjs` is staged and SHA-256 matches its reviewed source (`86eb14b8556233babd3c2a1cc04e8a6674dc757b9eeb200b79c89f7a104fc2ae`). No conflicts. Next: copy `tests/personal-inbox-connection.test.mjs`.

Copy checkpoint: `tests/personal-inbox-connection.test.mjs` is staged and SHA-256 matches its reviewed source (`e13c0759744e19dc8d767100f1ad07db08c6d7f487ef567248be48e69f87a90c`). No conflicts. Next: copy `tests/personal-inbox-bridge.test.mjs`.

Copy checkpoint: `tests/personal-inbox-bridge.test.mjs` is staged and SHA-256 matches its reviewed source (`cbe5457827c5358c26ab915c3e0af2f3a0d62723b369c665ec3d534c70559357`). All nine allowlisted files are copied; no destination conflicts were found. Next: verify hashes, focused tests, whitespace, and the five baseline goal/accountability changes remain untouched.

Verification: SHA-256 matches all nine copied source/test files. Bridge suite passes 29/29; `node --check` passes for all three staged bridge scripts; `git diff --check` passes. The five baseline goal/accountability files remain untouched; current local changes are limited to the nine allowlisted files plus this progress note. The email workflow tests are not runnable in this staging checkout yet because their sibling OpenAI Agents/Decisions adapter modules are owned by another worker and are not present at this checkpoint. No commit, push, deploy, restart, or live provider call was made.

## Gmail calendar-part completeness follow-up

Goal: synchronize the reviewed MIME completeness fix into staging while preserving baseline changes and file ownership.

Verification in source worktree: 22/22 provider, invitation-provider and calendar-evidence tests pass; scoped diff check is clean. Actual MIME fixtures verify two equivalent ICS parts succeed; a third omitted part, a failed attachment fetch, malformed/truncated ICS, or a deep uninspected subtree blocks calendar booking. Only `lib/oron/providers.ts`, `lib/oron/email-invitation-provider.ts`, and `tests/email-invitation-provider.test.ts` are in scope for this sync.

Copy checkpoint: none yet. Next: copy `lib/oron/providers.ts`, compare its hash, then record the result before copying the binder.

Copy checkpoint: `lib/oron/providers.ts` now matches the reviewed source SHA-256 (`089332a8372d8046112e02314e191b72fc3fc4b9345679773a76d2a781bbaa39`). No conflict. Next: copy the updated `lib/oron/email-invitation-provider.ts` binder.

Copy checkpoint: `lib/oron/email-invitation-provider.ts` now matches the reviewed source SHA-256 (`3b4ab91e31fe97ae03c4d7076458003e0b705dc7b54f229e89ea94359d28f058`). No conflict. Next: copy the updated `tests/email-invitation-provider.test.ts`.

Copy checkpoint: `tests/email-invitation-provider.test.ts` now matches the reviewed source SHA-256 (`157cec21a6e6b6b51c9529a1b5c8c8089132bb525f3219f80b758bddb40aa82a`). All three follow-up files are staged. Next: run the MIME/provider regression suite in staging and confirm the five base changes and prior allowlisted files remain present.

Staging verification: focused `tests/provider-selection.test.ts` passes 5/5 and `git diff --check` passes. The new email-provider suite cannot be executed from this staging snapshot yet because the separately owned OpenAI Agents/Decisions adapter modules remain absent; source-worktree execution of the new MIME/provider and calendar-evidence suites passed 22/22. HEAD remains `31fd1e3`; baseline goal/accountability files are untouched.

## Receive-only bridge mode

Goal: prevent any new WhatsApp outbound claims during verification while preserving incoming intake and settling existing delivery ACK receipts.

Verification in source worktree: bridge suite passes 31/31; `node --check` passes for updated `runtime.mjs` and `bridge.mjs`; scoped diff check is clean. `ORON_WA_RECEIVE_ONLY=1` is the strict opt-in; mode settles WAL receipts, forwards incoming notify events, then skips outbox claim. Default remains unchanged. No activation or LaunchAgent configuration change was made.

Copy checkpoint: none yet. Next: copy updated `scripts/personal-inbox-bridge/runtime.mjs`, compare hash, then record before the next copy.

Copy checkpoint: `scripts/personal-inbox-bridge/runtime.mjs` now matches reviewed source SHA-256 (`abb3e3c2b6ad5b6757de09ac869430f3a385a20d4678aaf4f0389e63b5fcfaf1`). Next: copy updated `scripts/personal-inbox-bridge/bridge.mjs`.

Copy checkpoint: `scripts/personal-inbox-bridge/bridge.mjs` now matches reviewed source SHA-256 (`34bcf0e287ed080f4e019531c4538971c6685da2563e260ac1e2b88880b89a51`). Next: copy updated `tests/personal-inbox-bridge.test.mjs`.

Copy checkpoint: `tests/personal-inbox-bridge.test.mjs` now matches reviewed source SHA-256 (`2d5eb00ce62431a074e6cae2bfbb75ae30ea071a9ae7f4a8d886aa4f1dfb1592`). All three receive-only files are staged. Next: rerun the bridge test suite and checks in staging.

Staging verification: receive-only bridge suite passes 31/31; syntax checks for `runtime.mjs` and `bridge.mjs` pass; `git diff --check` passes. Receive-only mode is enabled only by exact `ORON_WA_RECEIVE_ONLY=1`; it still forwards incoming events and retries existing durable ACKs, then never requests `/outbox`. Existing/default mode keeps its prior outbound behavior. Disabling is by unsetting the variable on the next controlled restart. No activation, runtime config change, restart, commit, or deployment was performed.

- Staged `lib/oron/openai-agents-api.ts` from the isolated API worktree; focused suites 45/45 pass; typecheck has only unrelated missing scheduler-service module.

- Staged `lib/oron/openai-api-errors.ts` from the isolated API worktree.

- Staged `lib/oron/openai-decisions-api.ts` from the isolated API worktree.

- Staged `lib/oron/inbox-api.ts`; WhatsApp intake validates connected account/generation, persists advisory before async processing, and defers work through waitUntil.

- Staged `lib/oron/service.ts` with bounded advisory recovery scan in the service tick.

- Staged `lib/oron/telegram.ts` with owner-bound invitation and WhatsApp meeting routing plus exact-prompt continuation.

- Staged `lib/oron/telegram-natural-language.ts` with narrow explicit invitation/calendar and WhatsApp meeting scheduling intent checks.

- Staged `lib/oron/whatsapp-meeting-booking.ts` with deterministic source grounding, durable-source and Google connection guards, duplicate/availability checks, and verified canonical action flow.

- Staged `lib/oron/whatsapp-meeting-booking-provider.ts` binding retained WhatsApp evidence, owner-scoped Calendar reads/action store, and runtime OpenAI credentials without exporting them.

- Staged `tests/openai-agents-api.test.ts` covering stream-first session creation, event/action handling, bounded timeout, and failure behavior.

- Staged `tests/openai-decisions-api.test.ts` with typed response/error contract coverage.

- Staged `tests/inbox-api.test.ts` covering intake with drafts disabled and exact-prompt owner/chat correlation.

- Staged `tests/service-whatsapp-advisory.test.ts` verifying bounded recovery scan invocation in service tick.

- Staged `tests/telegram-natural-language.test.ts` covering explicit writes and unrelated/quoted text routing.

- Staged `tests/telegram-webhook.test.ts` with owner-bound booking routes and correlated meeting follow-up coverage.

- Staged `tests/whatsapp-meeting-booking.test.ts`, including deterministic grounding, invalidation/connection guards, and >6-calendar failure coverage.

- Staged `tests/inbox-advisory-telegram.test.ts` covering owner/chat-bound advisory Telegram handling.
- Staged `lib/oron/inbox-advisory.ts` (Luna-owned advisory core); source/staging SHA-256 verified equal.
- Staged `tests/inbox-advisory-telegram.test.ts`; source/staging SHA-256 verified equal (9-case integration suite). 
- Staged `tests/whatsapp-advisory.test.ts`; source/staging SHA-256 verified equal.
- Staged `lib/oron/store.ts` internal-only WhatsApp evidence hiding; source/staging SHA-256 verified equal.
- Staged `tests/store.test.ts` internal-only source projection coverage; source/staging SHA-256 verified equal.
- Staged `lib/oron/inbox.ts` bounded inbox query predicates for D1 scan reduction; source/staging SHA-256 verified equal.
- Staged `tests/personal-inbox.test.ts` query predicates and retention regression coverage; source/staging SHA-256 verified equal.
- Staged `db/schema.ts` inbox partial-index definitions; source/staging SHA-256 verified equal.
- Staged `drizzle/meta/_journal.json` entry for migration 0003; source/staging SHA-256 verified equal.
- Staged `drizzle/0003_inbox_outbox_indexes.sql`; source/staging SHA-256 verified equal. Migration is staged for review only; it has not been applied to production D1.
\nLuna-owned staging verification: focused cross-flow run passes 57/57 across advisory Telegram state/actions, parser/link allowlist, internal source hiding, WhatsApp inbox intake/retention, D1 index predicates, service recovery tick, and NL routing. Staging `npx tsc --noEmit --pretty false` passes clean. No live Calendar write, WhatsApp/Telegram send, migration apply, commit, push, or deploy performed.
- Updated staged `tests/inbox-advisory-telegram.test.ts` with competing plain-text yes/action context case; source/staging SHA-256 verified equal; focused file now passes 10/10.
\nFollow-up staging verification: after adding the plain-text yes versus pending action-context regression, combined focused source/intake/action suite passes 58/58, staging TypeScript check passes clean, and `git diff --check` passes.

- Updated staged `lib/oron/whatsapp-meeting-booking-provider.ts` to preserve the Google identity guard from duplicate lookup; mismatches are now detectable across the later availability read.

- Updated staged `lib/oron/whatsapp-meeting-booking.ts` to fail closed when duplicate and availability connection guards are missing or differ, before action creation.

- Updated staged `tests/whatsapp-meeting-booking.test.ts` with Google account-switch race coverage (guard mismatch => no action create).

- Finalized staged WhatsApp meeting provider after removing the obsolete direct `googleToken` import; duplicate lookup uses only the identity-guarded calendar evidence reader.

- Fixed C-21 Telegram pre-router regression: invitation booking now requires explicit email acceptance and excludes mixed integration writes; WhatsApp lookup requires an explicit same-clause WhatsApp search intent.

- Staged `lib/oron/telegram.ts` calling WhatsApp retained-history lookup only through the narrow explicit-intent predicate.

- Staged `tests/telegram-natural-language.test.ts` with explicit accepted-email and mixed-action negative cases plus same-clause WhatsApp lookup routing coverage.
- Merged upstream `app/api/[...path]/route.ts` CodeGraph service branch into staging while retaining inbox and scheduled service branches; no other route hunks differ.
- Merged upstream `app/oron-goals.tsx` delivery-error field/rendering; retained staging goal time-zone override/edit behavior untouched.
- Staged upstream `docs/CODEGRAPH-BRIDGE.md` (new CodeGraph companion usage and privacy documentation); copied and SHA-256 checked against GitHub e22.
- Merged upstream `accountability-conversation.ts` exports for cadence/time-zone parsers; all local setup behavior retained.
- Surgically applied reviewed GitHub e22 hunks to `lib/oron/accountability.ts`: goal delivery error details, safer check-in wording, typed safety/progress/struggle classification, explicit revision commands, source-version-guarded goal updates, and atomic compare-and-swap binding rebind. Existing goal APIs retained; content now matches the e22 deployment file.
- Surgically merged upstream `lib/oron/agent.ts` CodeGraph import and explicit bounded CodeGraph route before regular routing; all staged natural-language/workflow and action routing remains present.
- Staged upstream new `lib/oron/codegraph.ts` bounded companion protocol, queue, lease, and response validation; SHA-256 matches GitHub e22.
- Merged upstream `lib/oron/inbox.ts` BINARY key-range cleanup into staged D1 inbox query changes; retained literal inbox-draft predicates required by partial indexes and bounded query fixes.
- Merged upstream `telegram.ts` goal-check-in classifier gate inside the existing linked-owner branch. Kept staged WhatsApp advisory, meeting follow-up, invitation booking, and separate privateCallbackUpdate path; upstream callback simplification would drop `wa:` callbacks before the advisory handler and is intentionally not applied.
- Staged upstream new `tests/inbox-maintenance-index.test.ts` covering query-plan/index predicates and large opaque owner cleanup behavior; SHA-256 matches GitHub e22.

- Reconciled new upstream `scripts/codegraph-bridge.mjs` from GitHub main e22fbd9:site into 31fd staging.

- Reconciled new upstream `tests/codegraph.test.ts` from GitHub main e22fbd9:site; it exercises the CodeGraph bridge contract.

- Added upstream `tests/fixtures/scheduler-service/README.md` documenting the local scheduler-service test fixture.

- Added upstream `tests/fixtures/scheduler-service/index.mjs` test implementation for authenticated tick and lock behavior.

- Reconciled upstream `tests/scheduler-ingress.test.ts` to import the repository-owned fixture and remove its unavailable sibling checkout dependency.

- Reconciled `tests/conversation-turns.test.ts` with upstream CodeGraph chat coverage while preserving the 31fd test body.

- Reconciled `tests/jobs.test.ts` with upstream goal check-in safety, classification and stale-thread coverage.

## Repeated email invitation booking fix

Checkpoint: goal is to return the already-created Google Calendar event on an identical retry and avoid duplicate action/freebusy work; work is limited to `lib/oron/sheffield-event-workflow.ts`, `tests/email-invitation-provider.test.ts`, and this handoff. Changed workflow duplicate predicate to accept exact normalized title + start/end regardless of differing provider iCalUID; still requires exact venue/time-zone readback and keeps same-UID/different-details and similar matches fail-closed. No verification run yet. Next: add a production binder regression using two equivalent ICS attachments and the Calendar-generated event with a different iCalUID; assert existing result, no second action write, and no repeated freebusy check. No live provider calls.

Checkpoint: added `tests/email-invitation-provider.test.ts` regression that performs the accepted invitation flow with two identical ICS attachments, injects the created Calendar event with a Google-generated iCalUID, then replays the same owner request. Assertions require `already_exists`, one total action create, and one total freebusy request. Workflow fix and test are unverified so far; no other files changed by this task, no live calls. Next: run focused Sheffield/email provider tests, then TypeScript and diff check; fix only within the owned workflow/provider/tests if needed.

Checkpoint: first focused run had one test harness assertion failure (20/21 passed): the test tracked the `/freeBusy` endpoint, but the current availability reader performs a Calendar events query instead. The workflow result and action write passed; no production error identified. Next: track availability reads by the Calendar query's `transparency` field and rerun focused suites. No live calls.

- After graceful launchd bootout and verified spool-lock release, atomically synchronized only runtime-v172 `bridge.mjs` from reviewed staging; preserved file mode.

Checkpoint: test harness now counts the Calendar availability request by its `transparency` fields query rather than nonexistent `/freeBusy`; no production code changed in this correction. The prior single assertion failure is addressed in the test instrumentation. Next: rerun focused workflow/provider tests; then run TypeScript and diff check. No live provider calls.

- Atomically synchronized runtime-v172 `runtime.mjs` from reviewed staging after `bridge.mjs`; preserved file mode and confirmed the agent remained unloaded.

Verification: Sheffield workflow + email provider focused suites pass 21/21; `npx tsc --noEmit --pretty false` passes; scoped `git diff --check` passes. The regression proves repeat returns `already_exists` across an ICS UID vs Google-generated iCalUID mismatch, retains two equivalent ICS attachments, and performs no second action write or availability read. No live providers were called. Latency note: the duplicate path now avoids the separate Calendar availability request (and action creation); it still performs fresh Gmail/Decisions/Agents and duplicate reads to preserve evidence and API behavior, so exact live per-stage latency must be measured after redeploy. No production instrumentation was added; tests count provider calls without logging content or credentials.

## Telegram webhook 503 investigation

Checkpoint: goal is to make Telegram POSTs reach the existing authenticated durable webhook handler, keeping retries safe; scope is catch-all API route + webhook tests (no scheduler/CodeGraph edits). Confirmed `app/api/[...path]/route.ts` is the only `/api/telegram/webhook` route in `app/api`, and baseline f6ce plus current 1db both had an unconditional 503 placeholder despite `webhookRequest()` in `lib/oron/telegram.ts`. Wired that path to `webhookRequest()` with Cloudflare `waitUntil`; Telegram retry remains only for durable pending/processing/sending status. API log diagnosis also found a separate scheduler D1 overload; it is not a direct explanation of the current placeholder route. No verification yet. Next: add a route-level regression using a valid secret and unlinked valid update, asserting handler response rather than placeholder 503; keep scheduler/CodeGraph work untouched and make no live calls.

Checkpoint: added route-level test in `tests/telegram-webhook.test.ts` proving a valid-secret POST to `/api/telegram/webhook` reaches the handler and returns 200 for an unlinked update, while a bad secret returns 401; test Workers shim now exports `waitUntil`. This tests routing without sending Telegram messages or invoking the model. Source and test are not yet verified. Next: run focused Telegram webhook suite and TypeScript; if green, freeze implementation for independent review.

Verification: `tests/telegram-webhook.test.ts` passes 20/20, including catch-all route dispatch/auth regression; `npx tsc --noEmit --pretty false` passes; scoped diff check passes. No live Telegram/DB requests were made. Fix scope is route dispatch only; D1 overload on the scheduler tick remains a separate observed production issue and is not changed here. Pending independent read-only review before release.

## WhatsApp invitation lookup routing

Checkpoint: goal is to route the exact named hiking-invitation request to retained WhatsApp history, check the source-backed date as an all-day Calendar interval, and explicitly ask for resend when no retained message exists; never ask Notion to disambiguate. Root cause: natural-language hint regex treated curly apostrophes as quote delimiters, so `Yan Jin’s ... I’m free` erased the WhatsApp clause. Changed `lib/oron/telegram-natural-language.ts` to strip balanced quotes/code/blockquote instructions while retaining possessive and contraction apostrophes; all three integration hints now share the helper. No verification yet. Next: add exact-request and quoted-instruction tests in `tests/telegram-natural-language.test.ts`; no live calls.

Checkpoint: `tests/telegram-natural-language.test.ts` now covers the exact Yan Jin sentence with curly and straight apostrophes and confirms quoted requests remain non-actionable. The shared quote-strip helper and test are unverified so far. Next: run natural-language tests; then add Telegram route + retained-source/no-source regression if classifier result is correct. No live messages or account reads.

Checkpoint: `tests/inbox-advisory-telegram.test.ts` now covers (1) no matching retained WhatsApp message: explicit retained-source limitation/resend wording and no Notion reference; (2) a synthetic retained Yan Jin hiking message dated 15 Nov 2026: verified day query is Europe/London midnight-to-midnight and the advisory says the selected calendars are clear for the whole local day. Test-only API/Calendar stubs are local; no live calls. Not verified yet. Next: add an end-to-end Telegram dispatch test for the exact owner wording, then run focused tests, typecheck, and diff check.

Checkpoint: `tests/telegram-webhook.test.ts` now exercises the exact apostrophized Telegram request through the real webhook dispatcher with the advisory callback stub returning the explicit no-retained-source answer; it asserts the retained-WhatsApp lookup receives exact owner text and generic `ask` (which produced the Notion disambiguation) is never called. No live message sent. Next: run focused routing/advisory suites and check the all-day assertion.

Checkpoint: first focused suite run had 37/38 pass; the only failure was the new all-day fixture returning null from `admitWhatsAppAdvisory`. Diagnosis from `normalizeInboxEvent`: the fixture used placeholder WhatsApp account/chat IDs, but valid retained messages require private WhatsApp JIDs. This is test-fixture invalidity, not a routing/calendar failure. Next: use synthetic valid private JIDs consistently in fixture config and event, rerun focused suites. No live calls.

Checkpoint: the all-day fixture now uses valid synthetic private WhatsApp JIDs and updates the matching account configuration; previous test failure was fixture-only. No application code changes in this correction. Next: rerun natural-language, Telegram webhook, and advisory suites; then fix any remaining test behavior only with a new checkpoint.

Full verification: `tests/telegram-natural-language.test.ts`, `tests/telegram-webhook.test.ts`, and `tests/inbox-advisory-telegram.test.ts` pass 38/38; full backend has 2,167 tests with 2,160 pass and seven known clean-baseline failures (none in the new lookup tests); TypeScript passes; Sites production build succeeds with the standard route-classification warning; `git diff --check` passes. Full backend log: `/private/tmp/oron-backend-wa-lookup-final.log`. No live WhatsApp, Calendar, or Telegram requests were made. Awaiting independent code review before release.


## V189 alert/service-test reconciliation

Checkpoint: goal is to carry only three v188 working-tree source/test patches into isolated v189 `ccae97f`, preserve all four v189 committed changes, and leave the v188 checkout and Site staging untouched. Applied `lib/oron/proactive-email.ts` from v188; it matches byte-for-byte and per-file `git apply --check` plus `git diff --check` pass. This hardens private email alert text against URLs/markup while retaining sanitized sender/subject. No tests run. Next: apply `tests/proactive-email.test.ts`, verify it, then append the next checkpoint before editing the final test file. Blockers: none. No push.

Checkpoint: applied `tests/proactive-email.test.ts` from the v188 working tree after the source-file checkpoint. The file matches byte-for-byte; per-file `git apply --check` and `git diff --check` pass. It tests clean private alert copy and URL/markup removal without mutating stored evidence. No tests run. Next: apply and verify only `tests/service-whatsapp-advisory.test.ts`, then checkpoint before dependency/readiness checks. Blockers: none.

Checkpoint: applied the final requested patch, `tests/service-whatsapp-advisory.test.ts`, from the v188 working tree. It matches byte-for-byte; per-file `git apply --check` and `git diff --check` pass. The mock now exports `GOAL_RUN_SOURCE_PATHS` alongside `tickJobs`, matching `service.ts` imports. No tests run. Next: verify only the three requested paths plus this task's appended progress note are dirty, ensure v189's four-file committed delta is unchanged, and link ignored dependencies if manifest hashes match. No push.

Final readiness checkpoint: v189 `ccae97f` and its four committed files remain intact. Integrated exactly three v188 source/test diffs (`lib/oron/proactive-email.ts`, `tests/proactive-email.test.ts`, `tests/service-whatsapp-advisory.test.ts`), each per-file checked before applying, byte-compared against v188, and whitespace-checked. This checkout also has this task's appended progress entries in `docs/agent-api-integration-progress.md`. Package manifests/lockfiles match `/private/tmp/oron-openai-agents-work` exactly; ignored `node_modules` symlink now points there. Full `git diff --check` passes. No tests/typecheck/build run here; ready for independent tests. v188 and Site staging remain untouched; no push/deploy.

Checkpoint: goal is to reconcile dirty v191 WhatsApp/D1 work onto v194 without touching original checkouts, preserving v194 changes; no push. Applied `lib/oron/inbox-advisory.ts` (disjoint from v194) byte-identically from the snapshotted dirty checkout; per-file apply check, byte comparison, and whitespace check pass. No tests run. Next: apply `lib/oron/integrations.ts`.

Checkpoint: `lib/oron/integrations.ts` applied as a v194-disjoint patch and matches dirty v191 byte-for-byte; patch applicability and whitespace checks pass. No tests run. Next: apply `lib/oron/source-documents.ts`.

Checkpoint: `lib/oron/source-documents.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `lib/oron/sources.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `lib/oron/telegram.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `lib/oron/whatsapp-meeting-booking-provider.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `lib/oron/whatsapp-meeting-booking.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `tests/conversation-turns.test.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `tests/inbox-advisory-telegram.test.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `tests/inbox-api.test.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `tests/integrations.test.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `tests/source-documents.test.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `tests/source-lifecycle.test.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `tests/source-sync.test.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: `tests/telegram-webhook.test.ts` applied as a disjoint v194 patch and matches dirty v191 byte-for-byte; per-file applicability and whitespace checks pass. No tests run. Next: continue the approved disjoint-path reconciliation.

Checkpoint: added untracked `lib/oron/source-sync.ts` from the dirty v191 checkout; byte comparison and whitespace check pass, and no v194 file was overwritten. No tests run. Next: add `tests/whatsapp-followup-claims.test.ts`.

Checkpoint: added untracked `tests/whatsapp-followup-claims.test.ts` from dirty v191; byte comparison and whitespace check pass. All 17 v194-disjoint paths are now integrated; no tests run. Next: inspect and surgically merge app API route.

Checkpoint: surgically merged dirty-v191 API route behavior into v194 while retaining v194 verified scheduler request, D1 diagnostic route/checkpoints, inbox diagnostic wrapper, and Telegram handler. Added overload 503/Retry-After, automatic source sync flag, connection ID cleanup/invalidation fences, and new connection IDs; per-file whitespace check passes. No tests run. Next: merge service.ts while preserving scheduler credentials.

Checkpoint: merged the dirty-v191 automatic-source-sync option into v194 `service.ts` while preserving v194 verified scheduler credential validation/propagation and WhatsApp advisory drain. Per-file whitespace check passes. No tests run. Next: merge store.ts connection/source capture changes while retaining v194 D1 diagnostics.

Checkpoint: merged revision-scoped R2 capture names and selective capture deletion into v194 `store.ts`, retaining v194 D1 diagnostic db instrumentation. Per-file whitespace check passes. No tests run. Next: merge scheduler resilience tests from dirty v191 into v194, preserving the v194 diagnostic and fixture tests.

Checkpoint: merged dirty-v191 overload HTTP expectations into v194 `tests/scheduler-tick-resilience.test.ts`, retaining v194 local fixture import and D1 diagnostic coverage. Changed `signedTick` to expose response headers and assert 503/Retry-After on database-overload paths; per-file whitespace check passes. No tests run. Next: compare both trees and inspect that no v194 additions were lost; do not edit `conversations.ts`.

Checkpoint: meeting false-duplicate release task on official Site helper checkout at v195 `f0001a84`; preserve custom audience, only reviewed two-file fix, no publication until verified. Applied `lib/oron/calendar-evidence.ts` from the isolated tested release checkout; it narrows explicit meeting duplicate matching while preserving plausible moved-title and same-slot protections. Patch applicability and whitespace checks pass; no tests run on the helper checkout yet. Next: transfer `tests/calendar-evidence.test.ts`. Blocker: none.

Checkpoint: transferred `tests/calendar-evidence.test.ts` after the implementation checkpoint into the official Site helper checkout. It covers unrelated same-day events, plausible moved duplicates, and same-slot title overlap. Patch applicability and whitespace checks pass; no tests run here yet. Next: establish a compatible ignored dependency link, run focused tests/typecheck/build, then package with the Site helper. Blocker: none.
