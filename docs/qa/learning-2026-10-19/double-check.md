# Follow-up bug review

Reviewed locally on 19 October 2026 using independent backend, UI and evaluation reviewers, with scoped fixes delegated to `gpt-6-luna` workers. No live OpenAI API calls, commits, pushes or deployments were made.

The later [additional independent check](third-check.md) records four more fixes. The [final repeated checks](loop-checks.md) supersede these counts: **522 backend tests, including 33 evaluation tests, pass**.

## Final validation

- Full backend suite: **462/462 passed** (`/tmp/oron-learning-doublecheck-tests.log`).
- Task evaluations: **24/24 passed**, including intercepted real application workflows (`/tmp/oron-learning-doublecheck-evaluations.log`).
- Proposal backend: **25/25 focused tests passed**; a final independent backend review also ran 47 combined proposal/evaluator unit tests successfully.
- Full TypeScript and focused ESLint for the changed proposal, memory UI, API, forget and evaluation modules passed.
- Production build passed after the final UI changes (`/tmp/oron-learning-doublecheck-build.log`); large-chunk warnings remain.
- `git diff --check` passed. Both temporary QA routes were removed and the final build route list contains only the product routes.
- Independent re-review confirmed the reported backend/evaluation fixes and found no further confirmed issue in the reviewed UI paths.

## Confirmed bugs fixed

- Approved corrections dropped restrictions from attachment-derived or mixed context, allowing those memories into selected-source retrieval. Restrictions now propagate through recursive memory/wiki/outcome dependencies and both approval/version paths. Legacy answers without a scope marker are conservatively unscoped; source-free retrieved notes also retain that restriction.
- A hidden Proposals view retained deleted cards and a removed target. It now reloads when activated or when memory changes, blocks a missing target immediately, and requires an explicit replacement selection, including “Create a new memory.”
- Older asynchronous loads could replace a newer review result. Load sequencing, cancellation and mutation epochs now discard those responses.
- Cascading memory deletion removed dependent memories, wiki notes and chat rows on the server while leaving client copies visible. The Memory view now reconciles server state, refreshes the selected chat, clears the editor and remounts the wiki cache. Chat selection is preserved during reconciliation.
- Baseline and candidate executors shared mutable nested input with each other and the caller. Every run now receives an independent copy.
- Contradictory case expectations and inconsistent token totals were accepted. Validation now rejects those cases and derives scored token totals from input/output counts.
- Citation validation accepted one real citation alongside fabricated citations and collapsed several document URLs into one URL per source ID. Every supplied citation now matches a received source/URL pair, optional citations are checked, and required citations permit additional trusted sources.
- Malformed reply sections, follow-ups and source titles could reach scoring. Invalid structured replies now fail execution and cannot be promoted.

## Browser verification

Used two temporary local routes containing synthetic in-memory fixtures and intercepted requests. Neither route read or wrote the local database, submitted a model request or remained in the source tree after verification. Both temporary browser tabs were closed.

1. Removed a selected fixture target while Proposals was hidden, then returned. The deleted card disappeared, the form displayed “Choose a target again,” and submission remained disabled. Explicitly choosing “Create a new memory” restored submission.
2. Held an approval response, started a refresh containing the old pending proposal, completed approval, then released the old refresh. The proposal remained approved.
3. Opened a dependent memory editor and primed the dependent wiki cache. Simulated a server cascade by removing the root fixture. Both memories and the cached chat message disappeared, the editor closed, the selected older chat remained selected, and the wiki showed no compiled notes.

![Removed target requires a new selection](double-check-removed-target.jpg)

![Delayed refresh leaves the approval intact](double-check-stale-refresh.jpg)

![Cascade refresh clears dependent context and preserves the selected chat](double-check-cascade.jpg)

## Limits

These checks establish local application and deterministic evaluation behavior, not live model quality or general semantic correctness. The existing `app/oron-app.tsx` lint baseline remains three purity errors and eight warnings; no clean full-project lint result is claimed. Existing user CSS edits were preserved.
