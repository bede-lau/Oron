# Correction proposals and task evaluation validation

Validated locally on 19 October 2026. The implementation remains uncommitted and undeployed.

This records the first implementation check. The [final repeated checks](loop-checks.md) supersede the test counts below: **522 backend tests, including 33 evaluation tests, pass**. Intermediate fixes are recorded in the [follow-up review](double-check.md) and [additional independent check](third-check.md).

## Result

- Full backend suite: **449/449 passed**; complete output retained at `/tmp/oron-learning-backend-final.log`.
- Task-evaluation suite: **17/17 passed**, including real `ask()` application-path tests with fully intercepted provider fetches.
- Memory proposal backend: **22/22 focused tests passed**.
- Actual API-handler integration: **4/4 passed**, covering owner authentication, origin checks, exact routes, old-answer lookup, approval/rejection, and stale conflicts.
- `npx tsc --noEmit`: passed.
- Focused ESLint for the new/changed API, memory UI, proposal, forget, evaluation and test modules: passed.
- The touched `app/oron-app.tsx` has **3 existing `react-hooks/purity` errors and 8 existing warnings**. Running the same ESLint command against `git show HEAD:app/oron-app.tsx` produced the identical counts and error lines (819, 833, 835). No clean full-lint result is claimed.
- Production `npm run build`: passed. The bundler reports large-chunk warnings.
- `git diff --check`: passed.

## Browser check against the real local app

Used the already-running local server at `http://127.0.0.1:5173`; did not stop or replace it. No model request was submitted.

1. Verified Memory → Proposals, accessible field labels, the empty state and disabled empty submission.
2. Created three disposable local D1 fixture records: a conversation, saved assistant answer and task outcome, with complete empty source lineage.
3. Clicked **Correct memory** on that exact answer. The proposal form selected the matching task through the dedicated anchor endpoint.
4. Submitted a synthetic weekly-digest correction. The UI displayed the pending count and confirmation that active memory had not changed.
5. Clicked **Approve correction**. The real local API returned success, the pending count cleared, and Profile memory showed the approved synthetic text.
6. Removed all six disposable records (conversation, answer, outcome, proposal, approved memory, version) from local D1. The cleanup check found **zero QA records remaining**. Existing local records were left intact.

![Memory proposal interface](memory-proposals.jpg)

![Approved disposable fixture before cleanup](approved-memory-fixture.jpg)

## Review loop and boundaries

Three Codex coding workers used `gpt-6-luna`; Codex integrated the API and chat entry point. A dedicated reviewer and a smaller Cursor **Grok 4.7 High Fast** read-only assignment checked the result. Cursor's exact local Oron workspace and `main` branch were verified through its UI. Devin was attempted through its signed-in UI, but its folder picker could not be reliably completed; no assignment or requested model/runtime was verified there. No OpenAI API or external agent API was called for this work.

The review loop fixed recursive provenance and concurrent-forget races in the new proposal flow, stale-retry identity, duplicate approval, legacy user-memory compatibility, version numbering, removal of approved proposal copies, wrong-answer UI anchoring, rejection response handling, and evaluation false positives/leakage. The final dedicated reviewer found no further actionable P1/P2 issue in the new paths within the evaluator's stated deterministic scope.

The evaluator checks declared objective/lexical conditions and trusted adapter receipts. It does not establish general semantic correctness, live-model quality or long-term autonomous improvement. Existing deterministic template-skill promotion remains separate; personal correction approval is an explicit owner decision. The older learning store's broader transitive-forget fencing and runtime hallucinated-action enforcement are pre-existing follow-up areas, not claims completed by this increment.

Existing user changes in `app/oron-agents.css` (5 added lines) and `app/oron-exact-chat.css` (3 added/2 removed lines) were preserved. No commit, push, PR or deployment was performed.
