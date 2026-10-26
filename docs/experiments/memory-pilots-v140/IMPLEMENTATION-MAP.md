# Implementation map and blockers

Devin, 2026-10-26. Branch `codex/memory-pilots-v140` from `07a4870`. All pilots are off by default; with switches unset the `site/` behaviour must equal v140 (proved by the regression suites and by the ablation harness showing zero new reads).

## Switches (environment, read once per request, fail closed)
| Switch | Values | Off behaviour |
|---|---|---|
| `ORON_MEMORY_PILOT_RETRIEVAL` | unset / `fts` | v140 `list(owner,'memory',200)` path |
| `ORON_MEMORY_PILOT_TEMPORAL` | unset / `cards` | no card reads, no extra canonical reads |
| `ORON_MEMORY_PILOT_ROUTING` | unset / `calibrated` | v140 `planRoute` / no clarification policy |

Tests set these on the harness `environment` object per arm. Production settings are untouched (no deploy, no settings changes).

## Pilot A: provenance-filtered FTS5/BM25 candidate retrieval
New file `site/lib/oron/memory-index.ts`; small hooks in `store.ts` (write-through), `forget.ts` (closure delete), `agent.ts` (candidate generation), `memory-select.ts` (pool source).

Storage (migration `site/drizzle/0003_memory_index.sql`, hand-written, journal entry added):
- `memory_fts` FTS5 virtual table: `owner UNINDEXED, record_id UNINDEXED, kind UNINDEXED, revision UNINDEXED, generation UNINDEXED, title, body`, `tokenize='unicode61 remove_diacritics 2'`.
- `memory_index_state(owner, record_id PRIMARY KEY, kind, revision, generation, text_hash, indexed_at)` for staleness/freshness checks and rebuild bookkeeping.
- Index text is derived from canonical `records` rows (memory and wiki-page title/content, later message content as A2 if time permits). It is rebuildable with `rebuildMemoryIndex(owner)`.

Read path (enabled): bound-parameter query `SELECT record_id, revision, bm25(memory_fts, 3.0, 1.0) ... WHERE owner=? AND kind=? AND memory_fts MATCH ? LIMIT 64`; MATCH string is built from `knowledgeQueryTerms` tokens, each double-quoted with inner quotes doubled, OR-joined, passed as a parameter. Candidates are rehydrated by `get(owner,kind,id)` (canonical rows only), rows whose `updatedAt` differs from the indexed revision are dropped, then the unchanged v140 chain runs: `isSyntheticQaRecord` exclusion, `scopeKnowledgeContext`, `filterEligibleAutoMemories`, `rankKnowledgeRecords` over the union of FTS candidates and the v140 recency list (fusion: existing lexical rank first; BM25 order breaks ties and supplies candidates the in-memory matcher cannot score, for example diacritics). The semantic selector pool becomes the top 40 of the fused order instead of the first 40 by recency; its 160-char/4-pick contract is unchanged. `CHAT_CONTEXT_LIMITS` unchanged.

Freshness/fallback: before use, one bounded query checks whether any memory row lacks a matching `(record_id, revision)` state row (`LIMIT 1`). If stale, or the FTS table is missing, or any SQL error occurs, the turn uses the v140 path and a bounded backfill batch (200 rows) is scheduled off the critical path (`waitUntil` when available, otherwise the existing scheduler hook); backfill never blocks the answer.

Writes: `put()` of memory/wiki rows updates the index in the same D1 batch (write path, not read path). `forgetPrivateRecord` deletes `memory_fts`/`memory_index_state` rows for the whole closure in the same batch as the fences, before the canonical delete. Late indexers check the tombstone/fence set before inserting, so deleted text cannot be resurrected; the deletion-race tests cover write-through, backfill and read interleavings (>=100 repetitions each).

No embeddings, no remote service, no new provider configuration.

## Pilot B: read-only temporal relation/topic/event-card evidence planning
New files `site/lib/oron/evidence-cards.ts` (formation) and `site/lib/oron/temporal-planner.ts` (query-time planning). Cards are `records` rows of kind `evidence-card` (no new table), content: anchor kind/id, span offsets, quote hash, relation family (fixed enumeration: `prefers`, `located_at`, `works_at`, `owns`, `scheduled`, `value_of`, `alias_of`, `superseded_by`, `topic`), normalised subject/object keys, `observedAt` (record time), `validFrom`/`validTo` (statement time, nullable), `revision`, `lineage` (source memory/source-document id), `generation`, `ambiguity` (`none` | `alias` | `conflict`).

Formation is a background pipeline stage (bounded batches, off the critical path), reading canonical records only. Offline it is deterministic (typed patterns over title/content for the relation families); in the live phase an optional fast-model extraction is a separately ledgered stage. Cards are never hand-seeded in any arm; the harness runs formation as a measured stage and reports its cost, latency and coverage separately from answer quality.

Planning (enabled, read-only): parse the query for entity keys and time cues (as-of dates, "before/after/now/currently/at the time"), read matching cards for the owner (one bounded query), pick relation families, and propose at most two extra canonical reads (`get(owner,kind,anchorId)`), with relation fanout capped at 8 cards per entity and 2 hops. A card contributes nothing by itself: the rehydrated canonical record must still contain the span's quote (hash recheck) and pass scope/eligibility; only then is the record added to the candidate set with a typed temporal annotation (observed vs valid time, superseded-by revision) in the context line. Current vs as-of questions are answered from the annotated canonical evidence; late-arriving old evidence is annotated as older validity and does not override the current revision. `alias`/`conflict` ambiguity sets a clarification flag consumed by the existing abstention/clarification wording; entities are never merged.

Deletion/revocation: cards reference their anchor through `lineage`/`anchorId`, so `forgetPrivateRecord`'s closure deletes them with the target; fences are checked by the formation job before it writes; the planner drops cards whose anchors are fenced or re-revised. No second graph service, no approval bypass, no write of reviewed facts.

## Pilot C: conservative offline-calibrated tier/clarification policy
New file `site/lib/oron/synthesis-policy.ts`, hooked where `planRoute` is called. Typed features only (no prompt text, no source bodies): turn-router tool, selected-source mode, attachment count, web flag, query length bucket, numeral count, question-word count, multi-hop cue count, temporal cue flag, script class (Latin/non-Latin/mixed), memory/source candidate counts, top lexical score bucket, Pilot B ambiguity flag, protected-class flags (external action, selected-source read, credential pattern, conflict/forget-sensitive request, OOD = no candidates and no web).

Decision: `{tier: 'fast' | 'standard', clarify: boolean}` or `null` (defer to v140). Protected classes always return `null` (v140 safe route, existing approval controls). Tier never exceeds what v140 would choose; reasoning stays explicit opt-in; model IDs, pricing, output budgets, provider config and tools are unchanged. Calibration: a small logistic table fitted only on development-split outcomes (offline stub runs give feature coverage; quality labels come from the development live phase and are ledgered), stored as `synthesis-policy.calibration.json` with its hash frozen before the final split. No online updates, no self-reported model confidence as the sole signal.

## Harness (test-only, `site/tests/memory-pilots/`)
- `corpus.ts`: seeded generator (mulberry32) for 1k/10k/100k owner records (memories, wiki pages, sources with metadata, messages) in a test-only `node:sqlite` database; gold evidence placed beyond v140 truncation (recency rank > 200 for memories, > 200 matching rows for chat search, > 40 for the semantic pool). Distinct entities/wordings per split.
- `cases/{development,final,reserve}.ts`: case matrix (see PROTOCOL.md); expectations are evaluator-only.
- `arms.ts`: baseline, A, B, C, AB, ABC via the switches; counterbalanced Latin-square order; two repeats with different seeds; per-arm fresh world; formation/backfill run as measured stages inside the arm.
- `ablation.ts`: extends `persistentMemoryRead` with `ftsCandidates`, `memoryHydrate` (`SELECT * FROM records WHERE owner=? AND kind=? AND id=?` for memory/wiki/card kinds during the probe), `cardRead`, `relationRead`; the baseline arm blanks them; enabled arms assert non-zero counts for their own kinds, otherwise the case is a harness failure, not a pass.
- `grader.ts`: exact checks (`evaluateTaskSuite`) plus a blinded semantic grader (fast model, gold hidden from executors, rubric for paraphrase/negation/dates/quantities/unsupported actions/conflict/abstention/injection) with a 24-item calibration set and a parent-reviewed sample.
- `ledger.ts`: every call by stage (router, selection, planning, synthesis, extraction, formation, backfill, judge) with tokens, cost, unknown-usage reservation, global cap 3000 calls / $15, concurrency 2, checkpoint JSONL resume; stops before the cap.
- `races.test.ts`: >=100 repetitions per stage (write-through vs forget, backfill vs forget, formation vs forget, planner read vs forget, guarded append vs forget).

## Verification plan (offline, this phase)
`npx tsc --noEmit`, `npm run lint` (pre-existing purity/hook errors noted separately), `npm run test:backend`, `npm run test:evaluations`, `npm run bench:memory` (64 cases, stub, must be unchanged with switches off), new pilot unit tests, stub-mode pilot benchmark (labelled "stubbed provider I/O", not quality evidence), race tests, `npm run build`. Results in `VERIFICATION.md`.

## Blockers and honest limits
1. `OPENAI_API_KEY` absent: no live routing/selection/synthesis/judge calls, so no quality numbers and no Pilot C calibration until configured (name-only presence check before the paid phase).
2. The Sites source checkout and `~/Desktop/Oron` are not reachable from this VM; delivery is commits on `codex/memory-pilots-v140` with exact hashes for Bede to sync and publish. No deploy from here.
3. D1 FTS5: documented as supported by Cloudflare D1; tests use Node `node:sqlite` FTS5. The migration must be applied to the production D1 only at release time; the read path falls back to v140 when the table is missing, so applying the migration late is safe.
4. Call budget: 96 tasks x 6 arms x 2 repeats x ~3.5 calls exceeds 3000. PROTOCOL.md declares the reduced design (full six-arm attribution on development, three arms x two repeats on final) and the stop rule.
5. Lint has pre-existing errors at the base; `tsc --noEmit` is the type gate (recorded in earlier sessions; to be re-confirmed in VERIFICATION.md).
