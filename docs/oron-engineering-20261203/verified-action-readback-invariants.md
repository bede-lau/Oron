# Verified action readback under overlapping settlement

The prior action settlement proof covered an original write response arriving after an inconclusive readback. Its stated limit was that a readback against an older row could lose its compare-and-swap. This slice covers a verified readback that arrives after a competing settlement of the same already claimed action. It uses the production action store with SQLite and local provider stubs. [Prior settlement proof](reviewed-action-invariants.md)

## Counterexample

The action was claimed once. An independent verified provider read began while the durable action was executing. Another read then returned no proof and advanced the row to unknown, or the original write released an ambiguous result. The verified read tried to write using the byte-exact row it started from and returned 409. An independently obtained receipt was lost even though the current row referred to the same execution and could still accept proof. If another result had already stored verified proof, the delayed call returned a conflict instead of that receipt.

The repair applies verified receipts to the current row using owner, action and execution identity, unresolved status, and the checked connection as atomic predicates. It preserves the current revision history and execution timestamp. If a parallel result already verified that same execution, the caller receives the stored receipt and revision.

## Bounded property

Assume serialized SQL statements, a durable single-use action claim, immutable action payload once claimed, connection guards for all mutable connection settings relevant to the adapter, and provider readback that marks a receipt verified only for the exact attempted operation.

- A receipt can persist only for its original owner, action and execution while the current row is executing or unknown and the connection predicates still hold. An inconclusive write or read may change the revision without changing these facts. The verified update changes the current row's outcome and increments its current revision once.
- The first verified settlement is monotone. A later verified read returns the already settled receipt of the same execution. The original writer's finalizer also passes over successes. A subsequent failed connection predicate supplies no authority to save new evidence. A previously stored receipt remains ordinary owner-scoped history.
- A missing or unverified result continues through the existing compare-and-swap path. It can leave the action unknown. None of the readback transitions restores an approval or dispatches a write. Repeated execution and post-claim cancellation remain refused.

The proof does not cover readback yielding no receipt, conflicting provider proof after a definitive rejection, repair of persisted action history, live D1 transport failures, changes outside the adapter's connection guard, provider availability, or effects at the provider when there is no verified outcome. These states supply no claim that a provider operation happened, failed or can safely be retried.

## SQLite schedules

| Event while the verified read is pending | Expected final state |
| --- | --- |
| None | Store the verified read and advance the revision once |
| Parallel inconclusive read | Store the verified read on the newer unknown revision |
| Original execution loses its response | Store the verified read on the newer unknown revision |
| Original execution has only an unverified external ID | Replace the partial receipt with verified proof |
| Parallel verified read | Return the winning saved receipt and revision |
| Original verified execution | Return the winning saved receipt and revision |
| Checked connection changes before save | Reject the readback write and retain the unresolved action |

Each trace exercised real draft, approval, claim, readback and history paths. Each allowed only one synthetic provider write invocation, verified the stable execution ID, and rejected post-claim cancellation and a second write. The unchanged base had two passing controls and five failing race schedules, plus the enclosing test failure. The corrected code passed all seven schedules, the enclosing test, and a disappearance control that preserved the in-flight 409 and later 404. Broader action, workflow and Calendar qualification recorded 277 passes, zero failures and two existing live synthetic upload skips. TypeScript, targeted ESLint and Git whitespace checks passed.

[SQLite test](../../site/tests/actions-store.test.ts) · [Action store](../../site/lib/oron/actions-store.ts)
