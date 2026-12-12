# Workflow draft acknowledgement invariants

The unit of analysis is one required action step in a validated, durable workflow. The step prepares a local review draft. External execution belongs to the separate approval flow. This check uses the real `ask()`, workflow claims and saves, default action adapters and guarded SQLite statements. All apparent Google and model requests use local fixture responses.

## Counterexamples and repairs

- A D1 write can commit and then fail to acknowledge. Originally, the generic storage error was recorded as a definitive action failure. The chat and persisted run both became terminal `partial`, even though one draft existed under the original durable key. Further workflow ticks would skip the terminal run. The same premature result prevented retry after an interrupted insert that committed nothing. Ambiguous preparation now leaves the step running for reconciliation. A typed repository 4xx still settles immediately.
- An action lookup that failed could be interpreted as an absent draft. Originally, the default workflow adapter returned null for every exception. This let an indeterminate read authorize another insert attempt or mark an already linked draft missing. Only the action store's typed 404 now yields null. An unavailable read preserves the run while its claim expires, allowing the next claimant to retry the read.
- Reconciliation is permitted at the module-call cap. Looking up an existing review draft does not consume a module invocation. The last permitted invocation can lose its acknowledgement, and the next tick can still link the settled draft. A confirmed miss at the invocation cap cannot dispatch another insert.

## Transition property

Assume an immutable run/plan/step identity, atomic SQL writes and a unique record primary key. Assume the approved chat context and run lineage stay current, except in the explicit cancellation transition. Interpret an authoritative store 404 as absence and condition recovery liveness on a later claimant receiving a conclusive read or write response. Cryptographic identifiers are assumed to refer to the workflow and step that produced them.

1. Before any draft dispatch, the runner persists the running step, its incremented attempt count and the reserved module invocation under the active claim. All allowed dispatches use one deterministic key formed from owner, run, plan hash and step ID. The action store derives a single owner/chat row ID from that key and enforces uniqueness. By induction over guarded inserts, every retry addresses the same record and the first committed row is the sole active review candidate.
2. A known successful prepare maps the draft to awaiting approval. A lost acknowledgement preserves the durable interruption state, so later ticks consult the exact key before deciding whether any further insert is allowed. An authoritative miss allows at most the remaining attempt and invocation budgets. An unavailable read cannot consume a new insert attempt or settle the interrupted step. A recovered draft returns to awaiting approval under its original row identity and yields no receipt.
3. Cancellation increments the run fence and retires unexecuted drafts in the same batch. If the insert committed first, cancellation retires that row. If cancellation committed first, the insert and progress saves cannot pass their live-run predicates under the previous fence. Returning from the old lease cannot recreate approval authority.
4. A draft, approved action, in-flight action or missing receipt cannot advance the dependent action. The runner requires verified step success for the dependency. The progress projection offers the same review card after recovery and lists zero verified sources for that draft.

This property covers local draft identity, existing workflow review authority and bounded restarts. Recovery may wait for lease expiry after a failed read. Existing terminal rows written before this fix are outside the tested transitions. The scope excludes external provider exactly-once guarantees, permanent outages, production D1 timing and provider receipt durability.

## Bounded fixture schedules

| Schedule | Durable result | Local insert calls | Review drafts |
| --- | --- | ---: | ---: |
| Normal acknowledged insert | Awaiting approval | 1 | 1 |
| Commit then lose acknowledgement | Awaiting approval after lookup | 1 | 1 |
| Commit then lose acknowledgement at invocation 24 | Awaiting approval after lookup | 1 | 1 |
| Commit then lose acknowledgement, followed by an unavailable lookup | Running during failed lookup, awaiting approval after a fresh claim | 1 | 1 |
| Lose response before any commit | Awaiting approval after one same-key retry | 2 | 1 |
| Lose both responses before any commit | Partial after bounded retry | 2 | 0 |
| Commit then lose acknowledgement, followed by cancellation | Cancelled with one retired draft | 1 | 0 |
| Typed repository rejection | Partial immediately | 1 | 0 |

The test ran three pairs of competing resume calls after the initial chat request. All eight schedules reported zero provider writes. Every schedule dispatched at most one unique row identity. Reviewable schedules exposed the original action ID through the normal workflow progress projection with `approval_required` and no provider receipts.

## Verification

- Against the unchanged pinned code, the first six schedules produced two passing controls and four failing fault schedules. The enclosing test also failed, for 2 passes and 5 failures. After the runner change, the same suite passed all seven reported cases.
- With the runner repaired and original action lookup retained, the expanded suite had seven passing schedules and one failing lookup schedule. The enclosing test also failed, for 7 passes and 2 failures. The final nine-case suite passed all eight schedules and the enclosing test.
- The nine-file workflow, action provider and presentation suite passed 230 tests with zero failures and zero skips. TypeScript, targeted ESLint and Git whitespace checks passed.

Check the fixture in [workflow-chat.test.ts](../../site/tests/workflow-chat.test.ts), the runner in [workflow-runner.ts](../../site/lib/oron/workflow-runner.ts), the default adapter in [workflow-chat.ts](../../site/lib/oron/workflow-chat.ts) and persistence predicates in [workflow-store.ts](../../site/lib/oron/workflow-store.ts).
