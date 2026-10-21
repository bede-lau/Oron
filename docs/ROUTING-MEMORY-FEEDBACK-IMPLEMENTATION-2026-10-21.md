# Routing, task state and memory feedback — implementation report

Implementer: Devin Local (Claude Opus 5.5 Medium). Checkout `oron-adaptive-release-20261021-IAGoEB`, branch `codex/calendar-routing-feedback`, baseline `c6bd8ca`. No commits, pushes, deployments, live model/provider calls or credentials were used. Every model/provider call in tests is an intercepted synthetic mock under `/tmp/oron-offline-no-network.mjs`. Codex owns independent acceptance; this report is not acceptance.

## What changed

### Typed calendar task boundary (`lib/oron/calendar-task.ts`, new)
- Persisted `calendarTask` state (v1) on the assistant turn, written by the same fenced `chats.append`, so owner/conversation scope, replay, forget and turn fences apply. The decoder is strict and total: legacy/malformed state decodes to `null`, and invalid or overflow dates decode to `null` without throwing (R8).
- Operations: bounded read (existence or agenda), event selection, update draft, cancel. A read **pauses** an unfinished edit (`paused`) or a legacy field prompt (`pausedIntent`); it never absorbs it. `findActionContinuation` drops paused read-detour pairs, so the old prompt resumes cleanly, and it stops at a human turn answered by a new typed task.
- Selection binds the exact calendarId/eventId (including recurring instance IDs on connected non-primary calendars), etag/updated, start/end, query-timezone date and selection time. The exact event is re-read before selection and again before drafting; any revision change, disconnect, revoke or 404 fails closed. Selection or "yes" is never approval: drafts go through `ownerActions().create` with the connection guard and turn key, and still need Approve & run.
- Day membership and the owner's spoken times use the task/query timezone. The provider event timezone is kept only for payload semantics (R6).
- Only displayed events (at most 5) are selectable. A truncated set is never used to infer a target, and ordinals over undisplayed items are refused. The owner is asked for a title or start time, which narrows a fresh read of the same day (R9).
- Positive owner authority (`lib/oron/owner-authority.ts`, new) strips quoted spans and rejects reported, hypothetical, definitional, advice/capability ("should I", "can I") and negated phrasing. "Can you …" commands and quoted event titles inside a genuine command still work. The same check now gates the legacy named-edit resolver and the existing-event rule in `requestsSupportedAction` (R5).
- A pending edit resumes only on a short field or selection answer. Independent requests ("Send Sam the report at 8pm", "Change my reminder to 8pm", "First, search my emails…") and explicit non-calendar targets start a new topic. Terse "8pm" and "the second one" still resume (R7).
- Replies are natural, concise and verified: relevant matches only, with provider citations. A partial read proves nothing. Eventbrite is requested only for link-based tasks.

### Routing and status (`agent.ts`, `action-continuation.ts`, `action-preparation.ts`)
- The calendar task router runs before the action classifier and any model call. Plain agenda questions with no task context keep the existing agenda route.
- Bare "is it" is no longer a receipt-status question. Question-shaped turns are never missing-field values.
- Receipt status binds only an exact action: the continued `actionId`, or the single action shown by the immediately previous answer. Calendar-update drafts answer status from that exact action's saved state.
- Named edits (`prepareCalendarUpdate`) are bound to an explicitly requested day.

### Durable correction anchors and outcome outbox (`learning.ts`, `agent.ts`, `workflow-chat.ts`, `route.ts`)
- Every deterministic `ask()` reply goes through `saveDeterministicAnswer`: restaurant and end-time clarifications, control/status, availability and its clarification, agenda and its clarification, named update, booking and calendar task. Each gets a capture, a fenced append and an idempotent observation (R1).
- Workflow answers previously called `recordSystemOutcome` with `taskCaptureId:null`, which can never succeed. They now write their capture under the turn fence before the pair commits, record `taskCaptureId`/`wikiRevisions` on the answer, and use the same protocol (R12).
- `recordAnswerOutcome` validates the exact committed pair: assistant and prompt rows, same conversation, prompt created immediately before the answer, and the answer's own capture. Mismatches return `pair_mismatch` with no outbox (R4).
- Original-evidence binding: loaded memory/wiki dependencies must equal the revisions the answer recorded. Auto-memory evidence anchors and the prompt row are added as raw-text dependencies of the atomic insert, so a change between load and insert terminates. Stale context is never re-bound (R2).
- Outbox entries hold identifiers and a bounded reason code only. Claims use a unique lease token, and release is token-fenced, so a superseded worker changes nothing. The attempt budget only grows; repeated initial failures never reset it or revive terminal entries. The stable outcome ID prevents duplicates (R3).
- **R3 retry-budget race (final).** `releaseOutboxClaim` no longer takes a caller-computed attempt count. In one `UPDATE … WHERE leaseToken=? RETURNING`, it decides `retryable` vs `failed` from the **persisted** attempt count under the lease token. It returns that stored status, or `superseded` when the token no longer matches. A concurrent `bumpOutbox` between the due `SELECT` and the claim can no longer leave an entry at 3 attempts marked `retryable` and permanently unclaimable. `retryOutcomeOutbox` no longer derives attempts from its pre-claim row copy.
- Dependency snapshots compare the exact stored row text. This removes false "changed" rejections when rows were written by SQL JSON functions (e.g. `2.0`). It is a production-shaped **candidate** for the incident's missing outcomes, not a proven root cause.
- The anchor endpoint performs one bounded retry and returns the reason code on 404. `learning.state()` exposes reason-code counts. Conversation deletion removes outbox entries.

### Memory queue (`auto-memory.ts`, `synthetic-qa.ts`)
- Backfill only tops up a backlog under 8 jobs, so it cannot outgrow consumption.
- Fresh and oldest jobs alternate. The lead side flips on the sum of claimed attempts, so the queue advances during extraction failures too (R10).
- Acknowledgements and live-state questions are skipped without a model call. The extraction count per refresh stays bounded by `limit`.
- Saves are fenced on the opt-in generation captured at claim time. The `hasMore`/`remaining` calculation is unchanged (not a confirmed defect).
- Synthetic QA exclusion uses only durable machine metadata `syntheticQa:true`, enforced centrally in `filterEligibleAutoMemories`. That covers main recall, history, workflow planner lineage and inherited calendar dependencies, and also the memory anchoring/backfill SQL. Legacy records without the flag are treated as production data and are not deleted (R11).

### Ordinary transport replay feedback recovery (R1; `replay-feedback.ts` new, `turns.ts`, `workflow-chat.ts`)
- The guarded `reconcileReplayFeedback` now lives in a small shared module (`lib/oron/replay-feedback.ts`). It is backed by `learningStore.reconcileAnswerOutcome` and the idempotent, opt-out/forget-guarded `observeAndProposeBehavior`. `workflow-chat.ts` re-exports it, so its workflow replay is unchanged. There are no circular imports.
- `turns.ts` routes both terminal replay paths through `replayReceipt`: the normal `continueTurn` replay and the `runClaimed` recovery after a post-commit error. Web `/api/chat`, Telegram and the Copilot gateway share this executor.
- `replayReceipt` works in three steps:
  1. Validate the receipt with `turnReceipt`.
  2. Reconcile feedback using the receipt's exact message/user/conversation IDs. The original capture, revision and forget fences and the stable outcome ID apply.
  3. **Re-validate** the receipt after the awaited recovery, so a forget/deletion that lands during recovery returns `unavailable` instead of the stale saved reply.
- Terminal feedback recovery never re-runs the original task callback, planner, answer-generation model or provider action, and never changes the immutable answer. A genuinely missing habit observation may use its existing bounded semantic call, as described under Honest limits. An invalid receipt never triggers reconciliation. A receipt without a genuine committed pair and its own capture gets no outcome and no outbox entry.

### Payload-bearing control reply privacy (R14)
- The source fix (neutral payload-free reply when the checked action's lineage is stale; exact action revision/status plus wiki/source/memory guards atomic at append) is unchanged. It is now covered by the original disclosure shape (see Evidence).
- `agent.ts` booking-ack reply: each omitted field now quotes **its own** saved value. Previously every field quoted the first field's value, e.g. location text shown as "notes".

### Short personal facts (R15; `auto-memory.ts`)
- `usefulChatAnchor` no longer discards short explicit durable owner facts/preferences (e.g. "I like tea", "I'm vegan"). Acknowledgements and live-state questions are still skipped with zero extraction calls.

## Evidence (sequential, offline)
- Full offline backend (`tests/*.test.ts`, sequential, no-network preload): **1141/1141 pass, fail 0**, 17.6 s (`/tmp/oron-routing-final-backend.log`). Run by root on the stable source snapshot.
- Evaluation suites (`tests/task-evaluations.test.ts tests/task-evaluation-workflows.test.ts`): **35/35 pass, fail 0** (`/tmp/oron-routing-final-evaluations.log`).
- Local build `npm run -s build`: exit 0, "Build complete" (`/tmp/oron-routing-final-build.log`).
- `git diff --check`: exit 0 (`/tmp/oron-routing-final-diff-check.log`).
- Final source hashes: no mismatches against `/tmp/oron-routing-final-source.sha256`.
- Focused suites (`calendar-routing-feedback`, `calendar-routing-review`, `calendar-booking-agent`, `workflow-chat`, `conversation-turns`, `behavior-semantic`): **191/191** (`/tmp/oron-routing-focused.log`).
- TypeScript `tsc --noEmit -p .`: exit 0 (`/tmp/oron-routing-tsc.log`).
- Scoped ESLint over all 20 changed/new TS files: exit 0 (`/tmp/oron-routing-lint.log`).
- Final-round regressions:
  - **R1** (`calendar-routing-feedback`, 2 tests):
    - A committed deterministic calendar turn whose outcome and outbox were deleted is repaired on same-ID replay. The repair happens once, uses the exact outcome ID and original capture, never calls the original callback, and adds no provider/model calls, messages, captures or drafts. A repeated replay is idempotent.
    - The post-commit error path also repairs.
    - Privacy cases: an expired capture leaves no outcome, only a terminal `context_expired` diagnostic. A forget during the guarded insert returns `unavailable` with no outcome. A deleted chat returns `unavailable` and recovery is never attempted. A capture-less receipt gets no feedback.
  - **R1 observer** (`workflow-chat`, 1 test): an existing outcome whose habit observation was lost is repaired once through an executor replay, with no duplicate proposals. Opt-out blocks it. A forgotten prompt returns `unavailable` with no outcome or proposal.
  - **Mutation checks:** removing the repair, or removing the post-recovery re-validation, makes the R1 tests fail.
  - **R3** (`calendar-routing-review`): controlled due `SELECT` → concurrent bump (worker clock 60 s behind) → claim → failure. It asserts persisted attempts 3, status `failed`, no lease token, an honest `failed` result, no further claim and no reset. The existing fencing test now expects `superseded` for an old token. Monotonic budget and expiry tests are retained.
  - **R14** (`calendar-booking-agent`, 2 tests):
    - Setup: a real booking-handoff Calendar CREATE draft with synthetic secret location/notes and source + memory lineage, followed by "No location no action details".
    - Healthy case: reaches the payload-bearing branch, quotes both fields' own values and gets a lineage-bound anchor.
    - Invalidated case: the source is revoked and the memory forgotten after the action list (with payload) is loaded, at controlLineage's first lineage read. Both hook stages are asserted. The reply is the neutral lineage text, with no secret text in any message, outcome, capture, outbox or proposal entry, no outcome and no model or provider write.
    - Mutation check: disabling the lineage fail-closed branch makes the invalidated test fail.
    - The existing after-lineage/append race tests (no pair/outcome) still pass.
  - **R15/R11** (`calendar-routing-review`): short explicit facts are learned through the intercepted extractor, acknowledgements cost zero calls, and machine-marked source evidence is never learned.
- Earlier suites:
  - `tests/calendar-routing-feedback.test.ts`: exact three-turn incident through `ask()`, stale prompt pause/resume, edit→read→select→UPDATE draft, ambiguity and races, recurring non-primary, date-bound named edits, outcome idempotency and terminal codes, transient retry, queue fairness/eligibility/generation, turn replay and lease loss.
  - `tests/calendar-routing-review.test.ts`: R1–R11 and R13 held-out cases, including the R5/R7 residual probes, cross-midnight/DST, a controlled anchor mutation between load and insert, and concurrent and stale outbox workers.
  - `tests/workflow-chat.test.ts`: workflow anchors, idempotent replay, forgotten-chat non-resurrection, synthetic planner lineage.

## Honest limits
- All evidence uses offline intercepted mocks and in-memory SQLite. No live D1, model or provider work was done, and no claim is made about model/provider quality.
- The incident's missing third-turn outcome was **not** reproduced against deployed D1. The raw-text snapshot fix addresses one plausible serialization cause; the outbox/reason codes make any remaining cause visible as a code.
- Recognizers are deterministic heuristics. Phrasing outside the tested sets may fall through to the ordinary model path, which grants no permissions. No model-based routing was added.
- Status questions outside the deterministic vocabulary depend on the (mocked in tests) classifier.
- Answers that referenced a now-synthetic-flagged memory lose that history turn from context.
- The outbox retry window is bounded by the 15-minute capture expiry. Later retries end as `context_expired` by design.
- The R3 race regression simulates the concurrent bump with a worker clock 60 s behind. With synchronized clocks, that bump defers the backoff and the claim is skipped. The fix does not depend on clock skew.
- Replay feedback recovery is awaited before a receipt is returned, adding a few D1 reads per replay. The habit observer may make at most its existing per-message semantic call when an observation was genuinely lost.
- Known baseline whole-repo lint: 11 unrelated errors and 32 warnings, not introduced here. Scoped lint of the changed files is clean.
- This report is not acceptance. Codex's independent stable-source review decides that.
