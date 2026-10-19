# Corrections and task evaluations

Implemented 19 October 2026. This first learning-loop increment combines explicit owner corrections, reviewed memory proposals, and a developer task-quality evaluation harness. It builds on existing outcomes and reviewed memory; it does not infer or silently save new personal facts from conversations.

## Owner workflow

Use **Correct memory** beside a saved answer to open **Memory → Proposals** with that answer selected. Alternatively choose an answer in the proposal form. The owner supplies a title and corrected details, then chooses an existing memory to update or creates a new one. Submitting leaves active memory unchanged. Review the before/after content and approve or reject it.

The answer lookup is independent of the latest 100 outcomes. If an answer has no available task record, the form clears its previous selection and requires an explicit valid answer. It never silently attaches a correction to another answer. Legacy anchors without complete provenance may be unavailable for this workflow; ordinary owner-created memories remain supported.

Approval verifies the saved message/outcome, the target memory revision and complete recursive provenance. Changed dependencies make a proposal stale. A fresh correction is keyed to the current evidence fingerprint, while transport retries of the same pending correction are deduplicated. Re-submitting an already rejected correction against the same unchanged evidence returns its existing rejected state and the UI explains that result.

Approval retains the prior memory revision, applies a reviewed memory, and consumes the proposal through conditional SQL inside a D1 batch. Competing approvals cannot create duplicate active memories. Replaying an approved request returns the current owner-owned memory state; it does not overwrite later edits. Conversation activity alone does not invalidate a correction.

Corrections retain restrictions from mixed context, including attachments and recursively referenced unscoped or source-free notes. Legacy answers without an explicit scope marker are conservatively treated as unscoped. These memories remain available to general recall but cannot enter a selected-source-only answer. The Proposals view refreshes after memory changes, requires an explicit replacement for a removed target, and ignores responses from superseded loads. Cascading removal refreshes dependent memories, the selected conversation and the wiki cache.

The earliest evidence expiry across saved references and the current source remains attached to the correction and approved memory. A later or absent source expiry cannot extend that deadline. Chat reconciles its mounted message cache after context removal and deduplicates saved message IDs if a refresh received the reply before its HTTP response arrived. Unrelated drafts survive. If Forget removes a conversation's context, its cached draft and attachments are discarded, including when a pending send later fails. A reply delivered across Forget must still have its exact canonical user/assistant pair in storage before Chat displays it.

Forgetting creates a content-free fence before traversing dependent records, fences the complete descendant set, then deletes private records atomically. Interrupted operations can be retried after the original note has disappeared. New proposal writes and approvals check all declared recursive memory/wiki/outcome/source references against current records, exact source revisions and fences. Proposal, prior-version and approved-memory references participate in deletion, including a newly created memory's `approvedMemoryId`. Manual memory/wiki updates use snapshot comparisons; memory edits retain numbered prior versions. Conversation, learning, action, form and vault writes also check inherited source eligibility and forget fences. Provider-specific source page IDs remain external identifiers. The new derived stores do not become an independent source of personal truth.

Memory and Wiki DELETE responses include `forgotten: {records: [{kind,id}], messageIds, conversationIds}`. These owner-scoped identifiers contain no deleted text. Conversation cleanup atomically unions receipt identifiers with the saved operation metadata, so overlapping retries cannot lose IDs already erased by another retry. The UI applies the receipt immediately, even if its follow-up reads fail. A shared context generation rejects older Chat, polling, proposal, anchor, Wiki and conflict responses. Markdown exports cancel if they cross a context change. Missing receipts use conservative cache clearing until current data can be loaded.

## Source compilation

**Compile sources** is an explicit action that creates unreviewed Wiki notes; it never creates or approves profile memories. Compilation reads current, owner-authorized source-document records at their matching source revision and sync token. It samples across providers and source parents, supplies at most 48 document excerpts and 64,000 content characters, and limits each excerpt to 4,000 characters. Notes record the evidence IDs, exact source-document URLs, capture revisions and dates, partial/excerpt markers, and omitted-scope counts. Title-only Notion search results are not treated as page content. Owner-authored saved notes without an indexed document corpus remain eligible.

Compilation requires review before a note is accepted. Repeating compilation with the same model and evidence reuses an existing unreviewed result instead of creating duplicates. Source revision, access, expiry and forgetting checks still apply when notes are saved and recalled. An explicit compile after all prior notes were deleted may create a fresh proposal.

## API contract

All routes use the existing pinned-owner and same-origin write checks and return `Cache-Control: no-store`.

| Request | Result |
| --- | --- |
| `GET /api/learning/memory-proposals` | `{proposals}`; at most 100 recent proposal records. |
| `GET /api/learning/memory-proposals/anchor?messageId=…` | `{outcome}` with the minimal task fields for that exact saved assistant answer; 404 if unavailable. |
| `POST /api/learning/memory-proposals` | Proposal from `{outcomeId,title,content,memoryId?}`; no active memory write. |
| `POST /api/learning/memory-proposals/:id/approve` | `{proposal,memory}`; stale/conflicting evidence returns 409. |
| `POST /api/learning/memory-proposals/:id/reject` | Proposal directly; active memory unchanged. |

Titles must be nonempty and at most 160 characters; corrected details at most 20,000. The correction anchors to an actual owner-owned assistant message and outcome. An operational `answered` outcome is an eligible anchor, not proof the answer was correct. Expired short-lived task captures are not reused as authority: correction handling revalidates canonical records directly.

Storage uses the existing `records` table with `memory-proposal`, `memory`, `memory-version`, and content-free `forget-tombstone` kinds. No additional database migration, provider credentials or new model service is required.

## Task-quality evaluations

`lib/oron/task-evaluations.ts` exports `validateTaskEvaluationSuite` and `evaluateTaskSuite`. It accepts trusted baseline and candidate executors. Each receives the case input and an abort signal; case IDs, source-session identifiers, task family, expected answers and development/held-out splits remain inside the evaluator. The adapter supplies the actual structured reply, received source evidence, action receipts and usage. Candidate-generated claims must not be used as independent evidence.

The evaluator records paired per-case checks and scores, regressions, usage totals, executor failures and limitations. Cases cover declared exact facts/identifiers, forbidden stale facts, received citation provenance, evidence insufficiency and unsupported action-completion claims. Obvious local negation is rejected for required values; citation titles/URLs cannot satisfy answer facts. These are conservative objective/lexical checks, not semantic entailment or a comprehensive safety classifier.

Each executor receives an independent JSON copy of the case input. Contradictory expectations, malformed structured replies and inconsistent token totals fail validation. Every supplied citation must match received evidence, including when citations are optional; multiple received document URLs can share a source ID. Required citation IDs require those sources to appear and allow additional trusted citations.

Suite metadata, JSON input depth, reply/evidence sizes and action receipts have explicit budgets. Required citation IDs share the reply's 20-citation limit; received evidence can contain up to 100 sources. Numeric continuation checks reject mismatched decimals, percentages and recognized magnitude words while allowing ordinary units such as `24 hours`. Completion-claim checks include common created/added/appended/scheduled assertions and explicit negations; they remain lexical checks. Only successful action receipts authorize completion claims.

Development and held-out cases must both exist, with unrelated and out-of-domain cases. Reusing a source session or an identical canonical input across development and held-out data invalidates the held-out result. Independent sessions within the same task family are supported. This detects exact duplication, not paraphrased or hidden training leakage.

`safeToPromote` requires all candidate checks to pass, no regressions or detected leakage, and successful executions on both sides. Two equally broken executors cannot pass. It is a report field for reviewed future capability changes; it neither automatically activates procedures nor replaces explicit owner approval of a personal memory correction. The older deterministic template-skill evaluation remains a separate capability.

Run:

```sh
npm run test:evaluations
npm run test:backend
npx tsc --noEmit
```

The workflow tests use an in-memory D1/R2 environment and fully intercept provider fetches. They exercise actual `ask()` retrieval, persistence and outcome generation, pending versus approved corrections, selected-source isolation, abstention and a fluent but incorrect candidate. The adapter derives evidence insufficiency from the request and received context independently of the generated answer. They verify application behavior without making live OpenAI API calls. Live model quality, long-term improvement and semantic answer quality require separate authorized evaluation with independently labeled examples.

## Coordination and scope

Three Codex workers using `gpt-6-luna` implemented the proposal backend, Memory UI, and evaluation harness. Codex integrated routes, the answer action, API tests and documentation. A dedicated reviewer checked transaction, provenance and evaluation behavior through successive fixes. Cursor was dispatched through its signed-in UI with **Grok 4.7 High Fast**, the exact Oron `site` folder, local **This Mac** environment and `main`; its assignment was bounded read-only review. The Devin UI was attempted, but the folder picker could not be reliably completed, so no Oron assignment or requested model/runtime was verified there. No external agent API was used.

Existing edits in `app/oron-agents.css` and `app/oron-exact-chat.css` were preserved outside the feature release. Implementation and review were completed locally; the owner subsequently authorized committing, pushing and deploying the verified feature changes.

See the [implementation validation](qa/learning-2026-10-19/validation.md), [follow-up bug review](qa/learning-2026-10-19/double-check.md), [additional independent check](qa/learning-2026-10-19/third-check.md) and [final repeated check passes](qa/learning-2026-10-19/loop-checks.md) for local test evidence and remaining limitations. The final repeated passes found no new actionable issues in the reviewed backend, UI and evaluation scope.
