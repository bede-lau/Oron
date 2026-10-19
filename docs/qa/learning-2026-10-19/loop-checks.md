# Repeated bug checks and fixes

Final local candidate checked on 19 October 2026. Repeated independent backend, UI and evaluation reviews continued until a complete pass in each scope found no new actionable bugs. This supersedes the earlier reports' test totals. At the end of these checks the implementation was uncommitted and undeployed; the owner subsequently authorized committing and deploying it.

Most scoped coding used Codex `gpt-6-luna` workers, with an independent reviewer and root integration/browser verification. Token-efficiency instructions were applied through bounded discovery/output, narrow ownership and reuse of unchanged evidence. No OpenAI API, live model/provider requests or new external-agent dispatches were used in these passes. No measured token-saving percentage is claimed.

## Bugs fixed during the loop

| Area | Reproduced issue and resulting behavior |
| --- | --- |
| Forget races and retries | Snapshot-based deletion could miss writes or break a multi-level dependency chain after an intermediate record was deleted. The complete descendant set is fenced before one private-record deletion; guarded writers reject forgotten ancestry, and interrupted operations can resume after the root is gone. |
| Deletion receipts | A successful delete followed by failed refreshes left private text in browser caches. Memory and Wiki now return content-free record/message/conversation identifiers, persisted with message cleanup. Overlapping retries union IDs inside SQL rather than overwrite a stale JavaScript snapshot. Wiki's DELETE endpoint now forwards the receipt. |
| Save consistency | Concurrent manual updates could overwrite a newer note or create an orphan prior version. Memory/wiki saves compare the exact prior snapshot; memory versions remain numbered and are saved with the conditional edit. |
| Inherited context | Learning, conversation, action, form and vault writes could outlive a revoked source or forget operation. Shared recursive guards reject missing, expired, changed, revoked or forgotten declared ancestry. Action approval/execution claims are guarded before provider dispatch. Source records are checked without treating external Notion page IDs as internal Wiki dependencies. |
| Vault copies | A conflict/import/copy racing with Forget could preserve private content. Guarded creation/resolution and copy lineage keep those records inside the deletion graph. |
| Chat delivery | Delayed responses could duplicate or restore deleted messages. Cross-generation completion now requires an exact canonical stored pair; absent receipts fail closed. Cached messages reconcile with workspace state, and newer completions survive older refresh snapshots. |
| UI invalidation | Failed refreshes, delayed anchor/conflict/polling responses and the delete-chat next-thread load could revive private content. Shared generations and immediate receipt pruning cover those loaders, clear affected editors/previews, and invalidate cached proposals/conflicts. Mutations share a lock. |
| Draft and export races | A rejected pending send could restore a draft after Forget cleared it. Receipt-aware failure handling discards affected captured text/files while restoring unrelated drafts. Download/export checks context before consuming a delayed vault response or directory picker result; folder exports check each asynchronous write and attempt to remove a partially created export folder on a context change. |
| Evaluation evidence | The workflow adapter previously derived abstention evidence from generated wording. It now derives that flag independently from the request and received context; fluent unsupported responses still fail the answer check. Variant context inputs are isolated. |
| Evaluation validation | Numeric continuations, common completion verbs, deeply nested inputs, evidence/action metadata, unsafe URLs and impossible citation expectations exposed false passes or invalid suites. Added bounded validation, stronger lexical checks and a matching 20-required-citation/reply budget, with ordinary-unit and explicit-negation positive controls. |

## Final review and verification

- **Backend:** complete read-only review of proposal ownership, provenance, expiry and atomic approval; source/forget guards; deletion closure/retries/receipts; manual saves/versions; exact conversation receipts; and action/form/vault/learning paths. No new actionable findings on the final candidate. The focused reviewer suite passed **118/118**.
- **Evaluation:** complete read-only review of budgets, trusted evidence, abstention, citations, action claims/receipts, numeric boundaries, held-out leakage, isolated inputs and actual `ask()` workflows. No new actionable findings. Evaluation tests passed **33/33**, included in the full backend suite.
- **UI:** complete read-only review of the changed Chat, Memory, Proposals, Wiki, shared invalidation helper and answer action, including asynchronous success/failure/cancel paths. No new actionable findings after the final race fixes.
- **Full backend suite:** **522/522 passed**, no skipped or cancelled tests (`/tmp/oron-loop-backend.log`). All provider fetches in the relevant workflow fixtures are intercepted.
- **TypeScript:** `npx tsc --noEmit --pretty false` passed after removing the temporary browser fixture (`/tmp/oron-loop-types.log`).
- **Focused ESLint:** all **28 changed TypeScript/TSX files** passed with **0 errors** and 8 existing warnings in `app/oron-app.tsx` (`/tmp/oron-loop-focused-lint.json`). Full-project lint still reports **10 existing errors and 25 warnings**; the errors are in unchanged `app/oron-agents-page.tsx`, `components/oron/copilot-composer.tsx` and `lib/oron/research-input.ts` (`/tmp/oron-loop-full-lint.log`).
- **Production build:** passed after removal of the temporary fixture (`/tmp/oron-loop-build.log`); existing large-chunk warnings remain.
- **Whitespace:** `git diff --check` passed. Existing user changes to the two CSS files were preserved.

## Browser regressions

A temporary local route rendered the actual `OronApp` with synthetic state and intercepted requests; it made no database or provider calls. Held responses were released through visible fixture controls. The fixture route and its browser tab were removed afterward.

1. Held a memory DELETE while editing an unrelated memory. Shared mutation controls prevented competing writes; the independent draft survived completion.
2. Held an old thread refresh, completed a newer Chat response, then released the refresh. The newer saved pair remained present once.
3. Delayed delivery of a saved reply across Forget. A missing canonical pair kept the reply out; a surviving canonical pair appeared exactly once.
4. Removed a Wiki note with a cached vault conflict and open editor, then failed the Wiki refresh. The note, editor and conflict stayed cleared.
5. Completed DELETE but failed both state/thread refreshes. The affected profile editor, chat transcript and sidebar preview disappeared immediately from the receipt.
6. Released an old correction-anchor response after Forget while proposal reloads failed. Removed outcomes/proposals remained absent and submission stayed disabled.
7. Released an old vault-conflict response after Forget while Wiki refresh failed. The removed conflict did not return.
8. Released a pre-Forget Telegram state response after deletion. It did not restore private previews.
9. Rejected a pending Chat send after an affected conversation was forgotten. Its submitted draft stayed discarded. Repeated with an unrelated note deletion: the failed-send draft was restored.
10. Released a pre-Forget Markdown vault response, and separately a deferred synthetic directory picker. Download/export canceled before consuming the old payload or creating the folder. The real filesystem picker and partial-folder cleanup were inspected in code, not exercised against personal folders.
11. Deleted the active chat, held the next chat's GET, forgot its private context, then released the GET. Its deleted messages did not reappear.

![Receipt removes cached private history even when both refresh requests fail](loop-failed-refresh-pruned.jpg)

![Affected editor closes immediately while unrelated memory remains available](loop-failed-refresh-editor-pruned.jpg)

![Stale Markdown payload is canceled after private context changes](loop-stale-download-canceled.jpg)

## Limits

A clean review pass is evidence within this scope, not proof that every possible bug is absent. Evaluation remains deterministic and lexical: it does not establish live model quality, semantic entailment or long-term self-improvement. Exports already completed before Forget are outside browser-cache invalidation. Browser filesystem cleanup can only attempt removal using the granted handle. No live provider dispatch, production migration, commit, push or deployment was performed.

## Subsequent release preparation

After owner authorization to commit and deploy, the source checkout was reconciled with seven newer upstream commits through `c5519cd`. The merge was clean, and an independent review found no integration conflict in the shared conversation, agent, test and Chat paths. The combined source passed **596/596 backend tests** and TypeScript before release packaging (`/tmp/oron-release-backend.log`, `/tmp/oron-release-types.log`). The earlier 522-test result above describes the pre-reconciliation candidate. Pre-existing local changes to `app/oron-agents.css` and `app/oron-exact-chat.css` were preserved separately from the release.
