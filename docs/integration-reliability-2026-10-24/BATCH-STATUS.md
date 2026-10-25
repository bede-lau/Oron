# Batch status — integration reliability (Devin, isolated branch)

> **Current closeout — 25 October 2026.** All finite gates and the owner-approved Telegram smoke are complete. Canonical source is `/Users/bedelau/Desktop/Oron`; the temporary integration worktree is removed. Site v129 is live from d7fc32bbcd635eb7cbbe6b31e7f83ace76f7e98c. The older Devin checkpoints below are historical provenance. Current counts, source alignment and live proof are in `RELEASE.json`, `FINAL-EVIDENCE.md` and `MATRIX-RESULTS.json`.

Branch: `codex/integration-reliability-20261024` (isolated Cloud clone; the owner's shared checkout is untouched). Start: `b61c6d0`.

## Batch 0 — baseline (complete)
- `npm run install:ci` ok (Node 24.21). Baseline reproduced exactly: **1151 tests, 1144 pass, 7 fail** (`npm run test:backend`, 11.5 s).
- Failures: approval-inspection ×2 (legacy `Review Calendar event` header), calendar-availability-agent (wall-clock + trailing period), calendar-availability (wall-clock past-start), calendar-booking-agent (legacy header), calendar-routing-feedback (read detour absorbed into event chain with no router), PA-36 (link-based intent seeded into free-text event state).
- `npx tsc --noEmit`: 18 pre-existing errors at baseline (tests/calendar-booking-agent.test.ts payload narrowing ×8, tests/turn-router.test.ts ×10); unchanged by this work. No hooks/husky in repo.

## Batch 1a — seven baseline failures (complete, commit f82cb0c)
Causal fixes (source):
- `calendar-event-state.ts` `activePendingEvent`: a needs-input intent whose request contains a URL (Eventbrite/link flow) keeps its verified public-read path and is never seeded into free-text event state → PA-36 resumes to `approval_required` with the linked read retried.
- `agent.ts`: `zeroModelReadDetour` — with `MODEL_FIRST_ROUTER=false` a clear read-only calendar question (`isQuestionDetour` ∧ (`isCalendarReadQuestion` ∨ agenda wording)) is a paused detour, not an event-chain answer → `calendar_task_read` with `pausedIntent`, original create prompt resumes.
Presentation-only test updates (per coordinator rule; semantics preserved/added):
- Telegram review card contract is the concise human card (`Here’s the calendar draft:\n\n“<title>”\n<local date, time range + zone>` + optional `At <location>` / `Colour:` / `Note:`), no provider IDs/account lines. Tests now assert: card starts with that header, contains the fixture title **and** fixture local date/time text independently, equals the render of the **exact stored payload**, stored payload fields (calendarId/start/end/timeZone), verified target (`account`, `owner@example.com`), draft status, plus the unchanged expiry/replay/owner-only/one-tap-once assertions.
- Availability: voice keeps no final full stop; regex accepts `(London time)` followed by `.`+space or end; fixture clocks frozen (Tue 20 Oct 2026 11:27Z) / `now` injected; the past-start safety guard (`has already passed`) is untouched.

## Batch 1b — broad calendar read activation + bounded ranges (complete; pushed as 0e5ddc8, review fixes in the following commit)
- `calendar-agenda-intent.ts`: owner-scoped retrieval verbs (return/get/give/fetch/pull/read/grab/send me/tell me/share/display/retrieve…), nouns (calendar/schedule/agenda/events/appointments/meetings/plans/diary/work week), relative phrasings (`anything planned tonight?`, `what do I have today?`); exclusions for writes, availability, negation, hypothetical, quoted, third-party; `parseCalendarRange` (this/next week, weekend, work week, next N days, this/next month, `from X to Y`, `between X and Y`, ISO/explicit dates) with Monday week start, owner zone, **31-day cap**, reversed/oversized/unreadable → clarification; `isHighConfidenceCalendarRead` = standalone owner agenda request with explicit day/range.
- `calendar-agenda.ts`: `readCalendarAgenda(..., {endDate})` one bounded request per calendar (`timeMin`/`timeMax` from zoned local midnights, `singleEvents=true`), range ≤31 days enforced in the reader too; all-day events carry `day`.
- `agent.ts`: router failure (503 no key / 504 timeout / 502 malformed / network) is caught **only** when a high-confidence calendar read exists; a wrong router label (`answer_with_context`, `reply_directly`, …) is overridden for that read (`oron.calendar.router_override` info log, no owner data); owner's own words (not the router's rewritten request) are parsed; range answers grouped by local day; `calendarAgenda.endDate` persisted for follow-ups.
- `calendar-task.ts`: retrieval verbs admitted; multi-day ranges always route to the agenda reader.
- Evidence: `site/tests/calendar-agenda-activation.test.ts` (26 tests: Telegram `handleUpdate` → real `ask` → Google Events fixture; web `ask`; router wrong/503/network/malformed/no-key; wording variants; ranges incl. BST→GMT; Sydney zone; multi-calendar; pagination; 401; malformed; page cap; connection change; dedupe; non-owner chat), `calendar-agenda-intent.test.ts` (+4 tests). Full backend after 1b: **1181/1181** (`npm run test:backend`; one timing test, behavior-semantic “review 8”, flaked once under parallel load and passes 3/3 alone — kept open for final).
- Logs (Devin VM): `~/oron-work/logs/{baseline-backend,batch1a-focused,after-1a-backend,after-1b-backend,1b-activation*}.log`.

## Policies documented
- Deterministic read never creates an action, never widens scope beyond selected calendars + primary, never reads more than 31 days / 6 calendars / 8 pages per calendar; incomplete reads report `incomplete` with no sources.
- Explicit zone phrases (`my New York calendar`) resolve to a validated IANA zone from a fixed city table; unknown cities and team/shared/our calendars clarify with zero reads.

## Next
Batch 2 (provider lanes through real `ask` with generic/wrong/malformed/unavailable router fixtures; probes listed in planner guidance; vault as provider; inbox evidence policy), Batch 3 (research.subtask child, MV3 content-script fill path + owned fixture submit, C-01…C-21), Batch 4 gates.

## Batch 2 — integration lanes + shared operation registry (complete)
- `lib/oron/integration-operations.ts` (new): code-owned `INTEGRATION_OPERATIONS` registry (provider, read/write kind, scope statement, approval class `none|owner_review|owner_review_owned_fixture`, idempotency, executor binding, workflow modules, action kind). Enforced by real executors: `workflow-runner.ts` refuses a provider module with no registered operation or a mismatched side-effect kind; `action-providers.ts executeProviderAction` asserts the registered owner-review write operation before any provider call; `agent.ts` resolves `calendar.agenda.read` / `<provider>.read` for its typed deterministic reads. Not a test-only registry: the consistency test only checks the production mapping.
- `lib/oron/source-read-intent.ts` (new): `isHighConfidenceSourceRead` — owner-scoped Gmail/Drive/Notion/selected-repo/vault read decision with write/negation/hypothetical/quoted/third-party/URL exclusions; Drive/Notion probes normalise into the existing compact `directSourceRequest` grammar (named artifact).
- `agent.ts`: router 503/504/502/network failure is tolerated only for a typed read; `reply_directly` / `answer_with_context` / `search_public_web` labels on a clear owner source read are replaced by `search_personal_sources` scoped to that provider (`oron.integration.router_override` log, no owner data); `retrieveKnowledge` is forced on; the owner's own words are the retrieval question; `knownReadOnly` skips the action classifier.
- Vault: `turn-router.ts` provider enum gains `vault`; `agent.ts` maps `vault` → saved `note` sources (origin `vault`) so a wrong `providers:['gmail']` label still reads the Atlas note.
- Evidence: `site/tests/integration-lanes-activation.test.ts` (35): the five coordinator probes × {answer_with_context, reply_directly, no tool call, 5xx, network, no router} assert the provider request (Gmail `q`, Drive `q`/export) or saved-index evidence (Notion page, repo issue, vault note) present in the synthesis input, zero actions; Gmail 401 fails closed (reject, no saved turn); `thanks!` / `what can you do?` make zero provider calls. `inbox-generation.test.ts` documents the inbox policy: drafts use saved personal evidence only, explicit fresh Calendar checks are the only live read, no live Gmail.
- Not re-driven through `ask` (existing unit coverage retained, listed per ID in MATRIX-RESULTS.json): Gmail pagination/cap, Drive 0/403/415, Notion append, GitHub empty/revoked, Tasks, WhatsApp bridge, vault export/re-import.

## Batch 1 review fixes (after review of 0e5ddc8)
1. Typed high-confidence agenda read is admitted **before** the router, action classifier, status/cancel and event-continuation gates (`answerCalendarAgenda` hoisted in `agent.ts`; early branch right after dialogue state). The router is **not called** on this path: zero `api.openai.com` requests asserted for every scenario, including a correct `read_calendar_agenda` label. All eight non-read labels (`prepare_external_action`, `check_action_status`, `cancel_action`, `prepare_calendar_booking`, `reply_directly`, `answer_with_context`, `search_personal_sources`, `search_public_web`) with a pending create prompt: one Monday read, 0 actions, the read turn carries `pausedEvent`, `activePendingEvent` still recovers the original request unchanged.
2. `isQuestionDetour` now includes `isHighConfidenceCalendarRead`, so “Can you return my schedule for monday” (no question mark) is a detour with the router on or off; REVIEW-2 covers resumption after the read.
3. `modelCalls()===0` asserted in `calendar-agenda-activation.test.ts` (was 1).
4. `SHARED_CALENDAR` (our/team/shared/company/office/group/family) → clarification, zero reads; `explicitCalendarZone` city table → validated zone or clarification, zero reads.
5. Evidence corrected: 1181 total after 1b; 0e5ddc8 was pushed; CAL-ACT-011 now pass with the explicit-zone test; CAL-REF-004 narrowed to Telegram dedupe (+ turn-ledger unit coverage), no web replay claim. Open for final: 18 pre-existing TS errors (two test files), behavior-semantic timing flake.

## STOP CHECKPOINT — 2026-10-24 (usage guard 8% consumed; programme INCOMPLETE)

Stopped on coordinator stop notice. No completion is claimed. Codex reviewers stopped.

**HEAD at stop:** `228a0fb` (Batch 3a research.subtask) on `codex/integration-reliability-20261024`; previous `e5a1515` (review fixes + Batch 2), `0e5ddc8` (1b), `f82cb0c` (1a), base `b61c6d0`. Working tree clean before this checkpoint commit (docs only).

**Last completed results (all fixture-based, nothing live-verified):**
- `npm run test:backend` at e5a1515 → 1227/1227 (`oron-work/logs/after-review-backend.log` on the Devin VM).
- After 228a0fb: `tests/research-subtask.test.ts` 6/6; `runtime-workflows` + `workflow-chat` + `task-evaluation-workflows` + `integration-lanes-activation` 115/115. Full backend NOT re-run after 228a0fb.
- `npx tsc --noEmit` → 18 pre-existing errors (tests/calendar-booking-agent, tests/turn-router) only. eslint on changed files: 0 errors.
- Not run in this programme: `npm run test:evaluations`, `npm run build`, scoped lint on 3a files.

**UNVERIFIED review findings on e5a1515 (preserve; NOT fixed, NOT yet reproduced by implementer):**
1. `agent.ts`: when `sourceRead` is admitted, wrong `prepare_external_action` / `check_action_status` / `cancel_action` dispatch is still retained (override only replaces reply_directly/answer_with_context/search_public_web).
2. Pending-event continuation and the no-router fallback may still absorb non-calendar high-confidence reads (source reads are not part of the `isQuestionDetour` / early-admission path the way calendar reads are).
3. `selectedPersonalProviders` adds the typed provider to the model's (wrong) provider list instead of narrowing to the typed provider alone.
Review status: e5a1515 and 228a0fb NOT accepted. Batch 1 calendar closure still pending reviewer re-check of REVIEW-1/2/4 tests.

**Incomplete work:**
- Batch 3b: MV3 paired content-script browser companion + owned HTML fixture (fill + distinct owned submit, receipts/replay) — design only (oron-work/NOTES.md "Batch 3 DESIGN"), no code.
- Batch 3c: C-21 parent ledger (WorkflowRun parent/children, typed joins, aggregate caps, cancel fences), C-01..C-20 combined tests — not started.
- Batch 3d: research.subtask end-to-end through `runWorkflowTick`/real planner entry — only unit + module-contract coverage exists; `I-WEB-02` still pending in MATRIX-RESULTS.json.
- Evidence split (fixture vs production), RELEASE-CHECKLIST/rollback artifacts, Batch 4 full verification, environment blueprint — not started.
- MATRIX-RESULTS.json / this file not yet updated for 3a beyond this note.

**Safe resume:** `git fetch origin && git checkout codex/integration-reliability-20261024` (HEAD = this checkpoint). Run `npm run install:ci`, then `npm run test:backend` to re-establish the aggregate after 228a0fb. Address the three unverified findings first (reproduce with pending-create + wrong-label fixtures in `tests/integration-lanes-activation.test.ts`), then continue Batch 3b/3c per the design notes. Do not merge main, publish, or touch live provider accounts.


## Repair batch R (planner packet 1, after resume at 5e758be) — fixture evidence only

Resume identity: remote github.com/bede-lau/Oron, branch `codex/integration-reliability-20261024`, base 5e758be. Usage guard corrected to stop only at ≤8% remaining.

Re-baseline after 3a: `npm run test:backend` → 1233 tests, 1232 pass, 1 fail (new research-subtask budget test compared a fixed fixture clock with the real `Date.now()` expiry; test clock now real — no assertion weakened).

Packet items and dispositions:
1. **Source-read admission before control labels** — `agent.ts`: a typed high-confidence source read (Gmail/Drive/Notion/GitHub/vault) replaces *every* wrong label including `prepare_external_action`, `check_action_status`, `cancel_action`, `prepare_calendar_booking`; it never continues an older action (`continuation`/`mayContinueOlderAction` null for a typed read), never activates the event chain (`eventChainActive` excludes it), and is saved as a `pausedEvent` detour. Tests `R-1 <provider> × <label>` (35 cases: 5 providers × prepare_external_action/check_action_status/cancel_action/prepare_calendar_booking/malformed/5xx/no-router) in `tests/integration-lanes-activation.test.ts`: real `ask` with a pending create prompt → exactly the typed provider evidence (seeded foreign providers absent), provider adapter actually called (Gmail list+message read; Drive list+export), 0 actions, stored read turn has no `actionIntent`, `pausedEvent={v:1,eventTurnId:<pending turn>}`, completion not `needs_input`, pending prompt unchanged, 0 classifier calls. `R-2` resumes the create after a paused Drive read with no second Drive read.
2. **Narrow, never union** — the typed provider replaces model providers (`typedProviders`), no `add`; vault admits only `provider:'note' && origin:'vault'` at the source load (plain `origin:'note'` excluded). `R-3` ×2: model names gmail/drive/notion for a vault / GitHub request → only vault-origin / repo evidence, 0 Google/Notion/GitHub HTTP calls.
3. **Explicit zone/scope** — `calendar-agenda-intent.ts`: `ZONE_PHRASE` accepts IANA with slash (`my America/New_York calendar Monday` → 04:00Z–04:00Z); invalid zone clarifies with 0 reads; `namedCalendarScope` resolves "my Team calendar" to exactly one configured calendar (`calendarIds` saved on the turn and reused by follow-ups) or clarifies listing configured names with 0 reads; normalization that leaves the same explicit token clarifies instead of recursing. Tests `R-5`, `R-6` in `tests/calendar-agenda-activation.test.ts`.
4. **Contextual follow-up** — `isCalendarAgendaFollowUp` admits "and what time…" after the newest saved agenda turn in the early deterministic branch (router/dispatch independent); a non-agenda assistant turn is a boundary; a typed source read is never treated as a follow-up. `R-7` × 9 labels + no-router: same Monday range re-read, 0 OpenAI calls, 0 actions, pending create still paused; `R-7 boundary` proves no re-read across a boundary.
5. **Registry gates at execution boundaries** — `assertOperation` now runs inside `searchGmailHistory` (`gmail.read`), `loadNamedSourceDocuments` (`<provider>.read`, exact provider), `loadSourceDocuments` (`sources.read`), `ask` vault path (`vault.read`), `inbox.approve` (`inbox.reply.send`, owner_review, inbox.bridge), forms pilot `execute` (new `form.receipt.pilot`, distinct from `browser.form.fill`/`browser.form.submit_owned`), research child (`research.subtask`). Negative tests in `tests/integration-operations-gates.test.ts` (unregistered id, mismatched kind/provider/approval/executor, named read for a provider without a typed read rejected before any lookup).

Commands/counts: `npm run test:backend` → **1286 tests, 1286 pass, 0 fail** (log oron-work/logs/repair1-backend2.log); focused: lanes 73/73, calendar 59/59 (with intent + gates), PA/forms 147/147; `npx eslint` on all changed files → 0 errors (fixed one pre-existing `module` lint error in research-subtask test). TypeScript: see checkpoint message. All evidence is fixture-based; nothing is labelled live-verified.


## Batch 3a close-out (planner packet 2) — fixture evidence only

- **Admission**: `availableCapabilities` now admits `research.subtask` alongside `web.search` (owner web allowed, no selected scope); the planner receives it in `modules`. E2E: `ask('Search the web for when the Example Fair opens and then summarise it.')` → admission → planner (plan uses module `research.subtask`) → `advanceWorkflowRun` → registered child → one public-web call → synthesis; `workflow.status === 'succeeded'`.
- **Authority**: `WorkflowRun.requestText` (immutable original owner request, bound at `createRun`) is the only authority for the child query; the adapter uses `explicitPublicQuery(requestText)` else validates the slot against `requestText`; `run.plan.objective` is never used. Refusal happens before any child row or provider call (E2E negative: run persisted with a private `requestText` → step failed, 0 child rows, 0 web calls).
- **Atomic identity**: child id = sha256(owner, parentRunId, parentFence, stepId); same key with a changed query/budget → 409; concurrent creates collapse to one row (`INSERT … WHERE NOT EXISTS` + reload); queued→running is a CAS claim so parallel runs cause exactly one provider call; `running` is never re-dispatched; `maxAttempts` 2.
- **Parent probe**: owner/run/conversation identity, live lease (`lease.until > now`), fence, nonterminal status and `privacyRevision` checked before start, after the adapter returns, and at join. `cancelWorkflowRun` now calls `cancelChildrenOf`; the parent tick `AbortSignal` is linked to the child controller (in-flight abort → `cancelled`, not `expired`); late completions lose their CAS and never overwrite a cancellation; no restart after cancellation.
- **Provenance**: per-citation excerpt (sentences naming the source host/title) with `binding:'excerpt'`, else honest `binding:'aggregate'`; `fetchedAt` per citation; https-only, parsed, de-duplicated (fragment-insensitive), credential-bearing URLs dropped; stored evidence re-validated at join (tampered → unavailable); join requires matching parent/step/fence.
- **Tests**: `tests/research-subtask.test.ts` 11, `tests/research-subtask-workflow.test.ts` 3 (14/14); workflow regressions `workflow-chat` + `runtime-workflows` + `task-evaluation-workflows` + `workflow-learning` + gates 83/83; eslint 0 on changed files; tsc only the 18 pre-existing errors. Full backend: see checkpoint. `I-WEB-02` → pass (fixture). Nothing live-verified.


## Repair batch B1/B2 (conditional findings on 14c4f64) — fixture evidence only

1. **Follow-up exclusion policy** — `parseCalendarAgendaRequest` and `isCalendarAgendaFollowUp` now apply the full `excluded()` policy (write, availability, negation, hypothetical, quoted instruction, third-party) before any standalone or contextual admission. `B1-1` ×4 (negation "and never check my calendar Monday", hypothetical, quoted sample, third-party "his calendar") after a Monday read: route is not `calendar_agenda`, zero Calendar reads, zero actions (ordinary fallback reply allowed). `R-7 boundary` keeps the non-agenda-turn boundary.
2. **Follow-up scope/zone preservation** — a genuine follow-up inherits the prior validated `timeZone` and `calendarIds` unless this message names a calendar or zone (explicit override → `noInherit` re-parse); inherited ids are re-validated against the currently configured calendars (removed → clarification, zero reads). `B1-2` ×5 second-read E2E: Team Monday → "and Wednesday?" reads only `team@group.calendar.google.com` with Wed 21 Oct London bounds (`2026-10-20T23:00Z–2026-10-21T23:00Z`, saved `calendarIds` kept); America/New_York Monday → "and Wednesday?" `04:00Z–04:00Z`; Team Monday → "and next week?" Team calendar `2026-10-26T00:00Z–2026-11-02T00:00Z` (saved `endDate 2026-11-01`); explicit override "and my America/New_York calendar Wednesday?" → NY bounds on `primary`, scope dropped deliberately; Team calendar disconnected → "That calendar is no longer connected" with zero reads.
3. **Inbox registry by provider** — new op `inbox.reply.send.telegram` (provider telegram); `inboxOperationFor(draft.event.provider)` enforced in `approve` and at the real delivery boundary `claimDelivery(owner, provider, accountId)` (which `deliverTelegramInbox` and the WhatsApp outbox API call); the claim also refuses a draft whose `event.provider`/`accountId` differ; an unregistered provider is refused. `B2-3`: WhatsApp and Telegram Business approval → claim → delivery receipt (`sent` / `unknown` — no blind resend, no second claim), cross-provider/cross-account claims yield nothing, `sms` refused. Owner-bot transport unchanged.
4. **Targeted evidence** — `B2-4` ×3: an ordinary `origin:'note'` remains normal saved evidence for a non-vault search (router `search_personal_sources` without providers, and no router); a typed vault request with no vault-origin notes yields zero evidence (no plain-note or foreign fallback, no provider calls); a typed Gmail request on a revoked mailbox with populated foreign evidence fails closed (no Drive/Notion/GitHub/vault substitution, no fabricated mail). Registry negatives in `tests/integration-operations-gates.test.ts` exercise the real `loadNamedSourceDocuments` boundary; `claimDelivery('sms')` exercises the real inbox boundary.

Open as agreed: CAL-REF-004 web replay; 18 pre-existing TS errors (final checks).

Commands/counts: `npm run test:backend` → 1308 tests, 1308 pass, 0 fail (log oron-work/logs/b12-backend.log, sha256 prefix a928202291f74c02); `npx tsc --noEmit` → 18 errors, all pre-existing (tests/calendar-booking-agent 8, tests/turn-router 10); `npx eslint` on lib/oron/inbox.ts, integration-operations.ts, calendar-agenda-intent.ts and the three changed test files → 0 problems. Focused: calendar+intent+lanes 142/142; inbox suites 102/102.


## Batch 3a packet 3 (cancellation / citation policy / recovery) — fixture evidence only

1. **Real cancellation of a blocked provider call** — `runResearchChild` links the parent tick `AbortSignal` to the child controller and runs a bounded durable liveness watcher (every 250 ms, cleanup-safe, no overlapping polls) that re-checks the stored parent (owner/conversation, fence, live lease, nonterminal status, privacyRevision) and the stored child row (still `running`, same version); any change from another worker aborts the in-flight `researchWeb` fetch (which forwards the signal). `cancelWorkflowRun` cancels the run and `cancelChildrenOf`. Timers/listeners/intervals cleared in `finally`. `P3-1` deferred-fetch E2E: the mocked fetch blocks until `init.signal` aborts while a concurrent real `cancelWorkflowRun` runs → abort observed within <1.5 s, run and child `cancelled`, evidence `[]`, 0 synthesis, no restart; `P3-1` in-flight privacy-revision bump and fence advance (other worker) → fetch aborted, child cancelled, run not succeeded; unit `P3-3 durable watcher` (cancel written by another worker aborts within one watcher interval).
2. **Citation binding policy** — `web-research.ts` keeps the provider `url_citation` annotation per output part (`part`, `start_index`, `end_index`, exact `quote` of that part's text) after validation (https URL, integer offsets inside the part); the adapter emits `binding:'excerpt'` only from such a span; a citation without a valid span is `binding:'aggregate'` with content prefixed "Limited summary (not a quote from this source):" — model text is never labelled a fetched source quote; host/title matching removed. Tests `tests/web-research.test.ts` (malformed offsets, missing annotations, insecure URL, empty title → host, multi-part, title/host collision never borrows a span, first valid span wins) and `P3-2` E2E (excerpt vs limited-summary bindings persisted on the child).
3. **Recovery (documented, conservative)** — a `running` child is never re-dispatched by any worker; it is cancelled by a fence change or expires at its deadline. A resumed run claims a new fence, so the step gets a fresh child identity (exactly one provider call) — this is the recovery contract, not a tested same-child retry. `P3-3` E2E (crash after claim → fresh child under new fence, stale child `expired` without re-dispatch; legacy run without `requestText` refused: step failed, no child row, no call). `requestText` follows the existing forget path: forgetting a memory recalled by the run purges the run and (new) its `workflow-child` rows; the owner's own chat message is retained by design (`P3-3 forget path`).

Commands/counts: `npm run test:backend` → 1316 tests, 1316 pass, 0 fail (log oron-work/logs/p3-backend.log, sha256 prefix e8c3e2a5d37213ab); `npx tsc --noEmit` → 18 errors, all pre-existing (tests/calendar-booking-agent 8, tests/turn-router 10); `npx eslint` on lib/oron/web-research.ts, workflow-chat.ts, research-subtask.ts, forget.ts and the three research/web tests → 0 problems. Focused: tests/web-research.test.ts 2/2, tests/research-subtask.test.ts 12/12, tests/research-subtask-workflow.test.ts 8/8; workflow-chat + runtime-workflows + forget-records + forget-races + task-evaluation-workflows 100/100.

## Final fixture gate —25 October 2026

1420/1420 backend, 35/35 evaluations,46/46 browser/bridges. Calendar/integration/combined finite rows are accepted with explicit entrypoint/joined/contract proof types in MATRIX-RESULTS.json. Exact source publication and post-publish reads remain the release gate.

## Publication checkpoint

Site v125, source bc54a148fb7086f84e59f60bf478df888963516f, deployment appgdep_6add4130336c8191af135b3744e907bd succeeded. Google service reads, shared Python Notes refresh and original Monday owner-web query pass. Fresh Telegram transport query remains owner authorization/execution pending; overall live closeout is not claimed complete.

## Closed live gate and formatting update — 25 October 2026

Owner-authorized single Telegram query verified the live agenda. Formatting release v126 preserves paragraphs and structures Calendar lists; 1430 backend tests,35 evaluations, TypeScript/full lint/build and 780px/390px visual QA pass. See RELEASE.json and docs/text-formatting-2026-10-25.md. No task execution gate remains.

## Reply readability closeout

Site v128 fixes hidden bullets, separate event rows, routine ok prefixes and silent reply clipping. 1443 backend tests, 35 evaluations, two SSR checks, TypeScript, full lint/build and desktop/mobile visual QA pass. A live 12-item answer retains all 1,250 characters and its final marker. Full Wednesday event address is preserved. Current Telegram chunking is tested through owned HTTP; the previously authorized live message is not repeated.

## Typography and punctuation refinement

Site v129 source d7fc32bbcd635eb7cbbe6b31e7f83ace76f7e98c is live. Research-backed relative text roles and shared no-em-dash authoring instructions pass root code, regression, visual and live QA. See docs/output-typography-2026-10-25.md and RELEASE.json.
