# Memory read cost: ensureLegacy, learning-job selection/backfill, whole-owner messageCount recounts (2026-11-08)

Branch `codex/memory-read-cost-1794146273` from `origin/main` bf4b469 (v192 source + PR #18). Synthetic fixtures only; no schema or data change; not deployed.

## 1. Contracts mapped from source (unchanged by this branch)

- Canonical memory record: `records` kind `memory`, owner-scoped, `origin:'auto'|'user'`, `learned.factKey`, `learned.evidence[0]` (anchorId, conversationId/sourceId, quote, contentHash). Versions in `memory-version`, conflicts in `memory-conflict`, suppressions in `memory-suppression`.
- Forgetting fence: `forget-tombstone` rows (`targetKind`,`targetId`,`operationId`) published before the deleting statement; every guarded writer carries `forgottenContextGuard` (recursive ancestry over memoryIds/wikiIds/...), `noForget`, `noSuppressionSql`. `tryCreate` never revives a tombstoned conversation id.
- Generation fence: `settings.memoryLearning.generation` increments on every toggle; a job claim and every fact write require `enabledAtGenerationSql` at the claimed generation, so disable/re-enable revokes in-flight learning.
- Learning job (`memory-learning-job`): deterministic id `memory-job-<sha256(owner,kind,fingerprint)>`; statuses queued/running/done/skipped/failed; `enqueueMemoryAnchor` keeps the running lease and sets `pendingAnchorId` for an identical reindex; selection in `refreshAutoMemory` interleaves oldest and newest due jobs, lead side flips with total attempts (fairness); dedupe by job id; `enqueueBackfill` tops up only while backlog < max(8, 2*limit). Candidate = stored predicate over `message` (user, not generated, not pending delivery, text, not a command, not the brief prompt, not synthetic) or `source-document` (owner-authored gmail or notion/drive, non-synthetic parent) **with no job row of any status for that anchor**. `backfill.remaining` counts that predicate, not `anchor()` validity.
- `ensureLegacy`: marker key `legacy-conversations:<owner>`; cold path is one batch (conversation insert with COUNT over `conversationId IS NULL` messages, UPDATE of those messages, marker insert); called by list/search/defaultConversation.
- messageCount: `append` adds 2 atomically; `remove` deletes the conversation; `forgetSources`/`forgetDerived` (conversations.ts) and `purgeWorkflowRunsUsingMessages` (forget.ts) recount **every** conversation of the owner inside the same batch, right after the message DELETE. Callers: `sources.ts purgeSourceDependents` (from `invalidateSource` <- `forgetSource` route DELETE, `invalidateProviderSources` per source, sync 401 revocation) runs forgetSources then forgetWiki then forgetMemories: up to three recounts per source; `forgetPrivateRecord` runs forgetMemories + forgetWiki + the workflow purge: up to three.

## 2. Measured on real D1 (workerd via Miniflare, D1 `meta.rows_read`), scale 1 = 20k messages / 400 chats / 500 memories / 3k jobs / 1.5k documents

`tests/memory-read-cost.test.ts` logs every statement; `replay-d1.mjs` replays the log with the identical seed. Files: `before-d1-scale-1.txt`, `after-d1-scale-1.txt`, `bench-variants-scale-1.txt`, `bench-recount-scale-1.txt`.

| path | before rows_read | after rows_read |
|---|---:|---:|
| ensureLegacy warm (every list/search/defaultConversation) | 1 | 1 (unchanged) |
| ensureLegacy cold (marker missing, no legacy rows) | 2 | 2 (unchanged) |
| memoryLearningStatus (web status; end of every refreshAutoMemory) | 30,046,588 | 64,090 |
| refreshAutoMemory limit 4 (selection + backfill + status) | 30,059,126 | 76,628 |
| forgetSources (one source) | 6,938,410 | 162,210 |
| forgetMemories (one memory) | 6,789,550 | 150,106 |
| forgetPrivateRecord (closure + chat cleanup + workflow purge) | 6,821,345 | 215,457 |
| remove (one conversation) | 23,042 | 23,042 (unchanged) |
| search | 60,014 | 60,014 (unchanged) |

Causes: (a) the candidate predicate's `NOT EXISTS (jobs where anchorId=r.id AND anchorKind=r.kind)` re-read every job row per candidate (O(candidates x jobs)); (b) the recount's correlated `COUNT(*)` compared the index expression to the TEXT column `records.id`, which is not index-usable, so it read every message row once per conversation (O(chats x messages)); with the 0002 partial index dropped it costs the same, so the index cannot be relied on either way.

## 3. Changes (semantics proven, not assumed)

1. `auto-memory.ts` `UNQUEUED_ANCHOR_SQL`: per-kind uncorrelated `r.id NOT IN (SELECT anchorId FROM jobs WHERE anchorKind='<kind>' AND anchorId IS NOT NULL)` lists, used by both the pending count and `enqueueBackfill`. Proof: candidates are exactly kind in {message, source-document}; a NULL/missing anchorId or anchorKind never satisfied the old EXISTS and is excluded so no NOT IN is NULL; both forms compare the same `json_extract` value with `r.id`. `tests/auto-memory-selection-equivalence.test.ts` (node:sqlite) and `equivalence-d1.mjs` (real D1, 42/42 identical) compare old vs new fragments over null/missing/numeric/boolean/object/malformed anchor fields, duplicates, cross-kind, every status, unusual ids and 40 random draws. A row-value `(r.id,r.kind) NOT IN` was tried first and rejected: D1 did not materialise it (67.8M rows read).
2. `conversations.ts` `messageCountRecount` (used by forgetSources, forgetDerived, forget.ts purge): `WITH g AS MATERIALIZED (SELECT CAST(conversationId AS TEXT) AS cid, COUNT(*) ... GROUP BY cid) UPDATE ... COALESCE((SELECT n FROM g WHERE g.cid=records.id),0)`. The CAST matters: the original comparison applied `records.id`'s TEXT affinity to the JSON value, so numeric 1 and boolean true counted towards conversation '1'; grouping raw JSON values undercounted ('1': 4 vs 5) on real D1 (`recount-equivalence-d1.txt`), the CAST form is identical to the original on every tested id (number, boolean, string, null, missing, array, object, affinity-colliding ids). same batch position after the DELETE, still whole-owner (no preselected ids), 0 for emptied chats. 101k rows with the 0002 index, 121k without (vs 8.0M either way before); `records.id||''` would be 20.8k with the index but 8.0M without, so it was not chosen. `tests/memory-read-cost-contracts.test.ts`: appends into touched, untouched and empty chats between the dependency read and the batch are counted; legacy `sourceIds`-missing messages still erased; counts equal fresh COUNTs with and without the index; forgetMemories and the workflow purge covered; backlog remaining vs anchor validity.
3. `d1-diagnostic.ts` `familyOf`: kind literal read from the outer statement (parenthesised groups stripped), so the conversation recount is `UPDATE:records:owner-kind:conversation`, not `message`; allowlist and fail-closed activation unchanged.

## 4. Left as is, with reasons

- `ensureLegacy`: not a hot path (1 row warm, 2 cold).
- Consolidating the three recounts in `purgeSourceDependents`/`forgetPrivateRecord` into one: rejected for this branch. A recount scoped to preselected conversation ids races with appends, and a recount after a later delete cannot see rows the earlier delete removed; each recount is now about 5 rows per message, so three of them are bounded and exact.
- Owner-wide reads in `remove` (behaviour rows), `forgetPrivateRecord` (closure read of all rows) and `purgeSourceDependents`: part of the forget closure contract; not changed.
- `search` (3 rows per message): outside the asked scope; noted.
