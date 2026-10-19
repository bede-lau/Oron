# Manja → Oron: agent design evaluation

Research snapshot: 19 October 2026, Manja commit [`97164c7b931725e2d4dae54238c2f2f5c6252040`](https://github.com/bede-lau/Manja/commit/97164c7b931725e2d4dae54238c2f2f5c6252040). Source was checked out using existing GitHub access, and four dedicated audits examined memory, turn taking, Oron's integration gaps and dialog/tool-loop behavior. This document distinguishes observed design from the implementation/release evidence added later.

## Assessment

Manja's most useful design is explicit separation of four lifetimes: structured canonical facts, rebuildable conversation summaries, expiring pending proposals, and bounded recent history. Its conversational model can read context and propose changes, but trusted graph/database code owns confirmation and commit. That is a strong fit for Oron's reviewed correction memory.

“Memory chaining” in this snapshot is mostly structured facts plus a derived summary and recent messages. It is not evidence of autonomous self-improvement, a general semantic memory graph, or learned policy updates. Oron already has reviewed memory, cross-conversation search, provenance and forgetting protections beyond this pet-domain system. The useful upgrade is reliable continuity and linked context around retrieved turns, while retaining those protections.

Manja also treats a thought spread across several messages as one bounded logical turn. However, its process-local buffer and locks do not establish restart durability, global FIFO or exactly-once delivery. Porting its timer implementation directly into Oron's Cloudflare runtime would introduce silent-loss risks. Reliability must precede delayed batching.

## Transfer decisions

| Pattern | Evidence in Manja | Oron decision |
|---|---|---|
| Canonical facts vs summary vs pending state | Structured pet rows, separately updated summary, expiring pending actions | Preserve canonical reviewed memory; derived context cannot grant authority or silently overwrite facts. |
| Confirmation-gated writes | Strict compatible yes/no; graph-owned commit; schema-validated proposal tools | Keep Oron's explicit proposal review, stale checks and source lineage. Do not add broad natural-language approvals. |
| Bounded contextual recall | Recent chronological history, current bubbles excluded | Add bounded linked turns around retrieval anchors with complete provenance. No unbounded transcript injection. |
| Multiple message bubbles | Newline-preserving aggregation, trailing debounce/count/deadline caps | Allow ordered submissions; delayed batching requires durable wakeup, membership and receipts. |
| Conversation isolation | Process-local graph lock | Use shared durable conversation ownership/order and safe stale-worker behavior. |
| Retry identity | First-bubble processed reply | Stable request fingerprint plus canonical receipt recovery across web/native/Telegram. |
| Outbound delivery | Reply replay; uncertain send can duplicate | Keep explicit uncertainty and reuse saved generation after definite send rejection. |
| Multilingual/pending continuity | Pending action language and narrow routing | Preserve language/context where justified; import no pet-domain scope or emergency/handoff policy. |
| Bounded tool loop | Small read/proposal catalog, graph-owned authority | Preserve bounded tools and deterministic action approvals; no arbitrary memory or external-write authority. |

## Evidence and implementation trail

- [Memory audit](memory-patterns.md): exact storage/confirmation/privacy boundaries, source/test anchors and caveats.
- [Turn-taking audit](turn-patterns.md): useful burst mechanics, restart/concurrency/delivery risks, acceptance cases.
- [Dialog/tool-loop audit](dialog-patterns.md): deterministic routing, bounded tools, clarification, language and persona evidence limits.
- [Oron gap and architecture brief](oron-gap-plan.md): native/gateway/Telegram differences, D1 constraints and failure tests.
- [Implementation assignment](implementation-brief.md): Devin ownership, priorities, provider-free tests and exclusions.
- [Review findings](review-findings.md): concrete failure cases and the iterative fix loop.
- [Verification record](verification.md): actual checks, resource limits and pending release gates.
- [Canonical integration checklist](integration-checklist.md): preserving the separate automatic-memory and action work during the final merge.

Manja tests were inspected, not run. Model APIs were not called for this research. Devin was dispatched through the signed-in app with Local runtime, Claude Opus 5.5 Medium and the Oron folder verified. Cursor is excluded by the user's instruction. Code changes and final QA/deployment status must be assessed from the release record, not inferred from these design proposals.
