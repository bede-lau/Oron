# Additional independent check

The [final repeated checks](loop-checks.md) supersede this report's counts: **522 backend tests, including 33 evaluation tests, pass**.

Performed after the first follow-up bug review. Fresh backend, UI and evaluation reviews found four further issues, which were fixed locally. A dedicated reviewer checked the backend; `gpt-6-luna` agents handled the scoped coding and UI/evaluation review. No live OpenAI API calls, external app dispatch, commits or deployment occurred during this pass.

## Fixes

- **Evidence expiry:** source revisions were rebuilt from current source rows, losing an earlier expiry recorded in saved answer or dependency evidence. The proposal now retains the earliest expiry across all references and the current source. That deadline reaches approved memory/version records and conditional SQL guards. Expired or invalid deadlines, including zero, fail closed. Five added tests cover duplicate references, nested dependencies, approval after expiry and recall after expiry.
- **Persistent chat cache:** memory deletion refreshed workspace messages but the mounted Chat still rendered its own old message list. Chat now reconciles its cache with authoritative message/conversation snapshots, retains pending optimistic messages for the active conversation and invalidates selected text belonging to removed answers. Composer drafts are untouched.
- **Delayed delivery:** when a refresh loaded an already-persisted reply before its HTTP response arrived, send completion appended the saved user/assistant pair again. Completion now replaces those exact IDs in both local and workspace messages, preserving other messages.
- **Blank reply labels:** injected evaluation executors could return blank citation titles or blank provided section titles/items and still pass. These fields must now contain non-whitespace text. Omitted optional section fields remain supported.

## Validation

- Full backend suite: **467/467 passed** (`/tmp/oron-third-backend.log`), including **24 evaluation tests** and **30 proposal tests**.
- Full TypeScript and focused lint for the changed proposal/evaluation modules and tests passed.
- Chat ESLint JSON still reports the established baseline: **3 `react-hooks/purity` errors and 8 warnings**, with no additional findings (`/tmp/oron-third-chat-lint.json`). Line numbers shifted with the edits.
- Production build passed after the final code changes and removal of the temporary fixture route (`/tmp/oron-third-build.log`). Existing large-chunk warnings remain.
- `git diff --check` passed. Existing CSS edits remain unchanged.
- Independent re-review confirmed the expiry and delayed-delivery fixes and found no concrete regression in those focused checks.

## Full-workspace browser regressions

A temporary local route rendered the actual `OronApp` with synthetic in-memory state and intercepted API requests. It did not access the database or any model provider. The route was removed and its browser tabs were closed afterward.

1. Opened a memory-derived answer, typed an unsent draft, navigated to Memory and removed its disposable fixture context. Returning to the persistently mounted Chat showed the refreshed empty thread and retained the draft.
2. Held a synthetic chat request before persistence, removed the fixture memory and refreshed the authoritative thread. The deleted answer disappeared while the optimistic prompt remained. Completing the request produced exactly one prompt and one reply.
3. Persisted a synthetic response but delayed HTTP delivery. A memory refresh loaded its saved pair, then HTTP completion arrived. Exact DOM counts after completion were one prompt and one reply, with no duplicate saved IDs.

![Authoritative refresh clears deleted history while preserving the pending request](third-check-pending-chat.jpg)

![Delayed HTTP delivery completes with one saved prompt and reply](third-check-delayed-reply.jpg)

## Boundaries

The evaluation remains deterministic and adapter-driven; these checks do not measure live model quality or general semantic correctness. A context refresh reloads the newest thread page; older messages remain accessible through the existing pagination controls. No clean full-project lint result is claimed.
