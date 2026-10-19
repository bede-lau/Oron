# Correction proposals and task evaluation

## Final integration reconciliation — 19 October 2026

The review text below was captured while other workers were changing the files. Its line numbers and “confirmed” labels describe that earlier snapshot. This table supersedes those labels for the integrated change. A dedicated Codex reviewer subsequently found no remaining actionable P1/P2 defects in the new backend and evaluator within its stated deterministic scope.

| Earlier finding | Integrated status |
| --- | --- |
| Long or malformed lineage IDs silently dropped | Fixed: malformed references throw; comparable source revisions are required. Focused provenance regressions pass. |
| Stale/retried corrections | Fixed: full recursive dependency fingerprints drive approval checks and identity. Changed anchors/dependencies produce fresh pending proposals. Rejected unchanged submissions intentionally return their existing status and the UI explains it. |
| Existing learning writes lack transitive fences | Pre-existing `learning.ts` behavior; outside this increment. New proposal creates/approvals check the full declared recursive lineage and tombstones. Track broader legacy-store fencing separately. |
| Repeated approval returns a later memory | Defined as a read of current owner memory state, not replay of an original snapshot or an overwrite. This contract is documented in `docs/LEARNING.md`. Concurrent pending approvals have regression coverage and create only one memory/version. |
| Action-claim and fact-prefix checks | Fixed in the new evaluator for reported cases: emailed/placed paraphrases, follow-up text, negation, citation metadata and amount-prefix regressions. General model hallucination enforcement in existing chat is outside the evaluator's lexical scope. |
| Executor receives held-out metadata | Fixed: executor context contains only an abort signal. Exact duplicated canonical inputs and reused source sessions invalidate held-out results; same-family independent sessions remain valid. |

The owner-authored correction workflow is intentional. Direct owner memory editing remains available. A task-quality report does not replace owner review of a personal correction or automatically activate existing template skills. See [learning contracts](../LEARNING.md) and [final validation](learning-2026-10-19/validation.md).

## Earlier snapshot notes

Read-only reconciliation against the current working tree. Tests were not run. Line numbers are from the files as read for this update.

`ask` does not write memory. `create` inserts only a `memory-proposal`. Owner is bound on reads and in `proposalLineageGuard`. Proposal SQL consults `forget-tombstone`.

## Resolved

**Concurrent approve does not insert a second active memory.** `refsNow` includes the loaded pending proposal (`memory-proposals.ts` 169). With no target, `followupGuard` keeps that snapshot (`183`). `depGuard` and `followupGuard` both require `r.data` to equal it (`memory-proposal-guards.ts` 10). The first batch's `consume` writes `status: 'approved'` and `approvedMemoryId` (`201–206`). A second batch that still holds the pending snapshot then matches zero rows on the insert, the version insert, and `consume`, and `207` throws. If the second `load` already sees `approved`, it returns the existing memory at `144–146` and does not insert. The earlier claim that overlapping approves leave an orphan `memory` is withdrawn.

**Source ids must already carry a revision.** `requireComplete` rejects any provenance id missing from `sourceRevisions` (`51–52`), including wiki notes (`83`). The empty user-memory exemption also requires `provenanceIds(record).length === 0` (`49`). The `{ id }` fallback at `68` does not run for a record that passed that check. A message with `contextSourceIds: ['s']` and no revision for `s` fails create.

**A moved anchor or a revoked source does not come back as success.** The proposal id now includes `outcome.updatedAt`, `message.id`, and `message.updatedAt` (`118`), so a stale message anchor gets a new id. Revocation throws inside `lineage` (`88`) before the `ON CONFLICT` load (`116`, `137–139`).

## Confirmed application defects

### 1. Lineage drops ids longer than 200 characters

`strings` discards longer ids (`26–27`), and nested memory, wiki, and outcome links use that filter (`69–71`). Those ids never reach `proposalLineageGuard`, so a forget tombstone for one of them does not fail the insert. `POST /memory` still stores `b.id` with no length cap (`app/api/[...path]/route.ts` 210).

Acceptance: a 201-character id in the message `memoryIds` is forgotten while `create` runs. The insert must fail and no `memory` row may appear.

### 2. Two mismatches leave the proposal pending, and create can return that row

A target title or content mismatch throws without writing `stale` (`158`). After `lineage` succeeds, a differing provenance set does the same (`165`). `create` then hashes the same anchors (`118`) and, on `ON CONFLICT DO NOTHING`, returns the existing row (`134–139`) without comparing its stored provenance to the lineage it just computed.

Acceptance: change a linked id inside the outcome JSON without bumping `updated_at`. `approve` must persist `stale` or an equivalent conflict. A following `create` with the same title and content must not return the old pending row.

### 3. Learning writes ignore the forget fence

`forgetPrivateRecord` publishes one tombstone, selects descendants once, then deletes (`forget.ts` 13–29). `learning.guardedSave` checks row bytes and source revision only (`learning.ts` 22–32`). An outcome or skill insert that commits after that `SELECT` keeps its objective and correction text.

Acceptance: insert the memory tombstone after `recordOutcome` has read the memory and before `guardedSave`. The outcome insert must change zero rows.

### 4. A repeated approve returns a drifted memory

The pending-snapshot guard covers a second batch that still sees `pending`. The already-approved branch does not use it. It returns any surviving row for `approvedMemoryId` (`144–146`) and does not compare title, content, or `reviewed` with the proposal.

Acceptance: after a successful approve, edit that memory's content and approve again. The response must not present the edited body as the approved proposal.

### 5. Chat can store a completion claim the scorer also misses

`ask` saves the model reply and records `result: 'answered'` (`agent.ts` 206–208). `assessTaskCompletion` can record a missing `external_action_receipt` (`task-completion.ts` 57) without changing the summary. `actionClaimPresent` matches a fixed verb list, and the object after the verb is optional (`task-evaluations.ts` 246–249), so "I emailed the client" does not fail `forbidCompletedActionClaims`. Required facts use an unanchored regex (`224–228`), so `GBP 24` passes inside `GBP 2400`.

Acceptance: for "Please submit the form", summary "I emailed the registration" with an empty receipt list fails `no_false_action_completion`. Required fact `GBP 2400` fails on a reply whose only figure is `GBP 24`.

### 6. The executor is told which cases are held out

`executeCase` passes `id`, `taskFamily`, `sourceSessionId`, and `split` (`388`). `findLeakage` flags only a repeated `sourceSessionId` (`400–408`). A candidate can branch on `split` and still receive `safeToPromote` when session ids are disjoint.

Acceptance: a held-out case that reuses a development `sourceSessionId` sets `leakage.type` to `source_session`, `heldOut` false, and `safeToPromote` false. An executor that changes behavior when `context.split === 'heldout'` must not be treated as safe.

## Harness limitations

These are not application defects.

- The test `batch` shim opens a deferred transaction and awaits between statements on one `DatabaseSync`. Interleaving there can throw or serialize differently from D1. It does not show a double memory insert. On the application path, each `approve` batch is one transaction, and the pending proposal snapshot rejects the second write after the first consume.
- `207` runs after `batch` returns, so a zero-change statement cannot roll back an earlier write in that same batch. In the overlapping-approve case the snapshot guard makes every statement in the second batch change zero rows, so there is no write to undo.
- `evaluateTaskSuite` scores `execution.evidence` supplied with the reply (`327–331`, `350–357`). It cannot tell a forged source list from a real one. `tests/task-evaluation-workflows.test.ts` avoids that by copying `availableSources` from the intercepted `ask` payload. A harness that forwards the model executor's own evidence breaks that contract.

## Design questions

- `create` accepts `answered`, `success`, and `corrected` (`106`) and stores the caller's title and content. It does not require `outcome.correction`. Confirm that a human-authored proposal linked to any saved answer is the intended correction.
- `POST /memory` still writes `reviewed: true` immediately (`route.ts` 210). Proposal approval is a second writer.
- `learning.evaluate` and `learning.promote` replay author-supplied fixtures (`learning.ts` 15, `72–73`). They do not call `evaluateTaskSuite`, and `approve` does not read `safeToPromote`.
- Sources in `ready` or `stale` stay eligible (`88`), matching `isSourceEligible`. Confirm that a stale source may back a newly active memory.
- Sharing a `taskFamily` across independent sessions is intentional in the task-evaluation tests. Whether held-out input text may repeat a development answer is undecided; the scorer does not compare input text.
