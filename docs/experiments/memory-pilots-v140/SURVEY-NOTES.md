# v140 memory/retrieval/routing survey notes (working notes, Devin, 2026-10-26)

Base: 07a4870dfd69697f8066e74ed49920bebf606d12 (origin/codex/scheduler-failover-20261026); site tree 4cd977223aeea41601c1367508127baa8200f81e (= live v140, Sites source a9d84ab480453e091335f4634088c42c27ed6147). Branch codex/memory-pilots-v140.

## Storage (site/db/schema.ts, site/lib/oron/store.ts)
- Single D1 table `records(id PK, owner, kind, data JSON text, created_at, updated_at)`; indexes records_owner_kind(owner,kind,updated_at) and a partial message/conversation index. `keys` KV table, `telegram_updates`.
- `list(owner,kind,limit=100)` hard-caps LIMIT at 200 (`Math.min(limit,200)`), ORDER BY updated_at DESC. => memory recall sees at most the 200 most recently updated memories (agent.ts:956 `list(owner,'memory',200)`), wiki 50.
- `put` upserts with owner/kind guard; `remove` by owner/kind/id. R2 `capture`/`deleteCaptures` for source bodies. Drizzle migrations in site/drizzle/000{0,1,2}_*.sql.

## v140 memory recall path (site/lib/oron/agent.ts ~950-1010)
1. `rawMemories = list(owner,'memory',200)` when recallPersonal && providerSelected('memory') && !directRequest.
2. `scopedMemoryCandidates = scopeKnowledgeContext({sources:metadataSources, memories: rawMemories minus isSyntheticQaRecord})` (owner/source scope, access, expiry via knowledge.ts).
3. `lexicalMemories = rankKnowledgeRecords(scoped, message, CHAT_CONTEXT_LIMITS.memories.maxRecords*2, false)`.
4. If lexical miss and semanticRoute (answer_with_context or search_personal_sources incl memory, no sourceIds, no attachments): `selectMemoriesOnLexicalMiss(message, await filterEligibleAutoMemories(owner, scoped))` (memory-select.ts): MAX_CANDIDATES=40, MAX_CHARS=160 excerpt, MAX_SELECTED=4, fast model json_schema, fail closed.
5. writing/style requests also append auto/behavior preference memories.
6. `allMemories = filterEligibleAutoMemories(owner, memoryCandidates)` (evidence anchors; evidence-anchor-sql.ts).
7. History memories revalidated by exact revision (`memoryRevisions` updatedAt) and guarded append at commit (`chats.append(..., guard, turn)`).
- Prior-chat recall: `chats.search(owner, query, {limit:8, adjacent:true})` LIKE-based (conversations.ts); same-chat older turns limit 4.
- Bottlenecks to address in Pilot A: (a) `list(...,200)` recency truncation; (b) 40x160 semantic pool; (c) LIKE chat search.

## Forgetting (site/lib/oron/forget.ts)
- `forgetPrivateRecord(owner,'memory'|'wiki-page',id)`: content-free `forget-tombstone` records (operationId,targetKind,targetId), transitive closure over recordReferences (lineage, memoryIds, wikiIds, parentId, ...), behavior suppression keys, then single DELETE of all fenced targets, `chats.forgetMemories/forgetWiki` purge message rows, purge workflow runs. Fences are published BEFORE deletion so guarded writers reject.
- Any derived index (Pilot A FTS, Pilot B cards/relations) must: be deleted in the same closure, never store deleted text afterwards (late-write guard checks tombstones), and be rebuildable.

## Routing
- `turn-router.ts routeUserTurn`: fast model (OPENAI_MODEL_FAST||gpt-6-luna) picks exactly one of 10 TURN_TOOLS via tool_choice required; retries bounded (15s/attempt, 2 attempts, 30s total).
- `router.ts planRoute(text,web,config,escalate)`: tier fast|standard|reasoning; fast=config.fast||gpt-6-luna, standard=config.standard||gpt-6-sol; multiStep/calculation => standard; reasoning only when reasoningEnabled && escalate. maxOutputTokens 1600/2500/4000. Cost guard via outputUsdPerMillion/maxCostUsd.
- Pilot C hook: a decision between fast/standard synthesis tier (and clarification) using typed features, defaulting to v140 planRoute when disabled or low confidence. Must not change provider config, models, pricing, reasoning opt-in, tools.

## Env (store.ts OronEnv)
OPENAI_API_KEY, OPENAI_MODEL_FAST/DEFAULT/REASONING, OPENAI_REASONING_ENABLED, OPENAI_CHAT_SERVICE_TIER, OPENAI_MAX_OUTPUT_COST_USD, GENERATION_FALLBACK_*, MODEL_FIRST_ROUTER, TOKEN_ENCRYPTION_KEY, etc.

## Tests
- node:test + tests/node-loader.mjs; run subset `node --experimental-loader ./tests/node-loader.mjs --test tests/<file>.test.ts`; full `npm run test:backend` ~3min (v140 docs claim 1,574 passing). Memory bench: tests/memory-bench/{harness.ts,scenarios.ts}, npm run bench:memory (64 scenarios), bench:formation, bench:injection; forget-races.test.ts exists.
- Node 22.23.4 installed via nvm (`. ~/.nvm/nvm.sh; nvm use 22`), `npm run install:ci` done (1506 pkgs).

## Ranking/scope details (knowledge.ts)
- CHAT_CONTEXT_LIMITS: sources 8x6000 chars, memories 8x1500, wiki 4x3000. Lexical rank limit for memories = 16 (maxRecords*2), allowFallback=false in agent (so lexical miss => []).
- rankKnowledgeRecords: in-memory tf-idf-ish over title/content tokens (matcher from knowledgeQueryTerms), title boost 3, tf capped 3*0.6, phrase bonus +5 (>=12 chars), stale x0.92, recency +0.2/(1+age/90d), threshold score>0.25. Operates ONLY on the <=200 rows handed in.
- scopeKnowledgeContext: memory allowed only if every provenanceId is an eligible source (isSourceEligible: access/expiry), selected-source mode requires provenance and not unscopedContext, sourceRevisions must equal current source revision (revision ?? syncedAt ?? updatedAt) and not expired.
- filterEligibleAutoMemories (auto-memory.ts:176): synthetic QA excluded; behavior memories need all correction rows; auto memories need evidence[0] anchor (message/source-document) still containing the quote, same url, same content hash. Non-auto without evidence pass.
=> Pilot A contract: FTS candidates -> rehydrate canonical rows by id (get) -> isSyntheticQaRecord -> scopeKnowledgeContext -> filterEligibleAutoMemories -> existing rank (fusion) -> same CHAT_CONTEXT_LIMITS. Index stores only (owner, record id, kind, revision/updated_at, generation, text) and is dropped on forget.

## Parent review notes (2026-10-26, binding for protocol)
1. Ablation/regression harness must intercept NEW FTS/card/relation reads AND canonical get-by-id hydration; baseline arm blanks them too; enabled arms must assert non-zero index reads (no vacuous pass with pilots off). Real enabled-path integration coverage.
2. Pilot C may qualify via quality gain under the same predeclared gates as A/B, or via efficiency; production model IDs/pricing/protected-route controls unchanged.
3. Card/relation formation and index backfill are real pipeline stages with separate verification, ingest/backfill cost ledger, and canonical rehydration proof; never hand-seeded perfect derived records credited as end-to-end learning.
4. No paid model calls until key setup.

## Existing bench harness (tests/memory-bench/harness.ts)
- world(): in-memory node:sqlite DatabaseSync with records+keys tables; D1-like prepare/bind/first/all/run/batch shim; persistentMemoryRead() classifies SQL for ablation (memoryList, wikiList, priorSessionSearch, workflowTemplates); state.ablate blanks those reads during probe. => Pilot reads must be added to this classifier (new kinds: ftsCandidates, cardRead, relationRead, memoryHydrate) and baseline arm must blank them.
- stubModel (deterministic label-blind) vs liveModel (budgeted, MODEL_RATES gpt-6-luna in 0.10/out 0.50, gpt-6-sol in 2/out 10 per M tokens); BudgetStop; pairedBootstrap; mulberry32.
- memory-benchmark-suite.test.ts env: ORON_LIVE_BENCH=1, ORON_BENCH_SPLIT, _LIMIT, _CASE, _REPEATS(default 2), _DRY_RUN, _OUT (checkpoint jsonl resumable), _MAX_CALLS<=1200, _MAX_USD<=15, ORON_BENCH_LEGACY_ROUTER.
- conversations.search: instr(lower(json_extract(content)),term) OR-joined over message rows, LIMIT 200 by created_at DESC then in-memory score. Also recency-truncated at 200 rows.
- FTS5 verified in Node 22 node:sqlite (SQLite 3.53.4, unicode61 remove_diacritics 2 matches 'jose' to 'José'); Cloudflare D1 docs list FTS5 module support (developers.cloudflare.com/d1/sql-api/sql-statements). Tests must still prove graceful fallback when FTS5 table missing.
- forget-races.test.ts: 6 tests, fixture with afterSnapshot/afterFences interleave hooks (reuse for >=100 deletion-race reps per stage).

## Parent protocol review round 2 (binding, PROTOCOL must become v0.2)
- Base = UNCHANGED v140 WITH MEMORY ENABLED (flags off + distinct unchanged v140 source checkout). Never blank reads in efficacy arms; persistent-memory ablation is a SEPARATE harness test.
- Cap raised to 4500 calls, $15 estimated, concurrency 2 (parent revision, not a pricing change). Final: all 6 arms x 2 repeats on 48 tasks; development 6 arms x 1 repeat. Reserve: 48 distinct cases, unused unless repairs; checkpoint if reserved confirmation exceeds remaining budget.
- Final scale strata preassigned 1k/10k/100k (16 each, balanced families/controls); same case/seed/scale in each arm of a pair. Include reachable-memory cases as well as beyond-cap; label challenge strata honestly.
- Stats: cluster by DISTINCT SCENARIO (repeats nested), optional family stratification, >=10000 resamples. G5: real corrected CI/p logic on marginal contributions (A vs base or AB vs B; B vs base or AB vs A; C vs base or ABC vs AB); predeclare multiplicity/selection and second-final-attempt alpha. Controls: zero observed regressions. Synergy ship only when marginal contribution meets a meaningful gate. Report underpowered comparisons honestly.
- Judge: configured standard model unless a cheaper judge passes ALL challenge calibration labels. Exact string checks only for genuine identifiers/normalised numbers/dates/roles.
- No paid calls until revised protocol reviewed and key present.

## Parent architecture review (binding for map/tests)
- B: forget.ts recordReferences() and private-context-guard.ts recognise explicit memoryIds/wikiIds/messageId/conversationId and specific nested revision fields, not generic anchorId/lineage. Cards must carry recognised provenance or ALL closure/guard paths (incl. source revocation, conversation deletion) must be extended consistently. Late index/card inserts: fence check atomic with the write (INSERT...SELECT with fence predicate), not an earlier async check.
- FTS5: bm25 weights positional over ALL declared columns (code uses bm25(memory_fts,0,0,0,0,3.0,1.0); fix map text). Plain FTS deletion may leave reconstructible entries: verify secure-delete support (fts5.html 5.1.1, 6.13) for D1; distinguish logical deletion from physical/backup retention; add index vocabulary coverage tests after forget/revise; document deployment compatibility.
- Temporal as-of: read canonical historical revisions (memory-version rows) under scope/fences; never turn superseded facts into current facts; do not drop all old-revision evidence.
- C: may escalate eligible low-risk turns to configured standard tier when calibrated uncertainty supports it and cost ceilings permit; same models/service tier/per-tier budgets; protected routes/reasoning opt-ins unchanged; evaluate real quality/cost trade-offs.
- Verified in node:sqlite 3.53.4: without secure-delete, deleted term bytes remain in memory_fts t_data blobs (2 blobs contained the term) although MATCH/vocab no longer return it; with `INSERT INTO memory_fts(memory_fts,rank) VALUES('secure-delete',1)` zero blobs contain it. Added to schema SQL + migration 0003. D1 SQLite version must be >= 3.42 (to verify at deploy; migration would fail loudly otherwise).
- memory-version rows carry `memoryId` (+ snapshot) and are deleted by conversation deletion paths (conversations.ts:262) via json_extract(data,'$.memoryId'); private-context-guard recognises keys memoryIds/wikiIds/outcomeIds (arrays) and memoryId/pageId/messageId/conversationId (scalars). Cards must use these keys.

## Status 2026-10-26 (after commits 1d68cc2 docs, 2774e8a Pilot A, 12747ae protocol v0.2; all pushed)
- Pilot A DONE (core): lib/oron/memory-index.ts, lib/oron/memory-recall.ts, drizzle/0003_memory_pilot_index.sql (+journal), agent.ts hook (recallMemoryCandidates replaces list(owner,'memory',200), `memoryRecall` local), forget.ts batch delete; tests/memory-index.test.ts 8 pass; tsc clean. Races x100 still pending (task 9).
- Pilot B DESIGN (to implement): kind `evidence-card` records written by evidence-cards.ts formation (background, bounded batch, INSERT...SELECT guarded by anchor revision + no tombstone). Provenance keys ONLY: memoryIds:[id], memoryRevisions:[{id,updatedAt}], sourceIds/sourceRevisions copied from the memory, messageId/conversationId when anchor is chat. Card fields: relation (prefers|located_at|works_at|owns|scheduled|value_of|alias_of|superseded_by|topic), subject, object, span{start,end}, quoteHash, observedAt (memory.learned.observedAt||createdAt), validFrom/validTo (parsed from text or null), revision=memory.updatedAt, generation, ambiguity none|alias|conflict. Planner temporal-planner.ts: parse query entities/time cues; read cards (1 query, bound, LIMIT 24, fanout<=8/entity, <=2 hops); propose <=2 extra canonical reads: get(owner,'memory',id) (current) and for as-of, memory-version rows WHERE json_extract(data,'$.memoryId')=? (historical, through same scope/eligibility: synthetic exclusion, scopeKnowledgeContext, fence check). Quote must still be in the hydrated text (hash recheck) else card ignored. Output: extra candidates + annotations map id->{observedAt, validFrom, validTo, supersededBy, asOf:boolean} + clarify flag on alias/conflict. Annotation appended to memory context line as "(observed 2026-03-01; valid until 2026-06-10, superseded)". Switch ORON_MEMORY_PILOT_TEMPORAL=cards. Forget closure reaches cards via memoryIds (recordReferences) and private-context-guard (memoryIds key); conversation deletion path deletes by memoryId? (conversations.ts:262 deletes memory-conflict/memory-version by '$.memoryId') -> cards also set memoryId scalar for that path. Test each path.
- Pilot C DESIGN: synthesis-policy.ts, switch ORON_MEMORY_PILOT_ROUTING=calibrated; typed features; decision {tier fast|standard, clarify} or null; may escalate low-risk to standard within OPENAI_MAX_OUTPUT_COST_USD; protected -> null; calibration JSON (dev-only) with logistic weights; hook at planRoute call in agent.ts.
- Harness: tests/memory-pilots/{corpus.ts,cases/*.ts,arms.ts,ledger.ts,grader.ts,run.test.ts,ablation.test.ts,races.test.ts}; base arm loads v140 worktree (git worktree add ../oron-v140 07a4870) modules.
- agent.ts hook points (current line numbers after Pilot A edit): 1023 `const memories=mailboxOnly?[]:scoped.memories;` (B: add planner extras here); 1061 lexicalRanked/rankedMemories; 1068 `const memoryContext=buildKnowledgeContext(rankedMemories,...)` (B: annotate); 1070 `const route=selectRoute(message,...)` (C hook; selectRoute at line 79 wraps planRoute with env models/cost); 1170 prompt `input` JSON includes memoryContext (B: clarify note); 1202 dataRoute private/public.
- Pilot B progress: site/lib/oron/evidence-cards.ts WRITTEN (tsc clean, untested): temporalCardsEnabled(), extractCards(memory,generation) deterministic patterns for 8 relation families + validity parsing, formEvidenceCards(owner,limit,db) (watermark in keys table `pilot-b:cards:<owner>`, DELETE old cards by '$.memoryId' + INSERT...SELECT guarded by memory revision AND no tombstone), rebuildEvidenceCards, evidenceCardFreshness. Card ids `card:<memoryId>:<n>`. NEXT: temporal-planner.ts (planTemporalEvidence: query entity keys via json_each(data,'$.keys'), <=2 extra bound reads: memories IN(...) with no-tombstone predicate, memory-version by '$.memoryId' for as-of; quoteHash recheck; annotations; clarify on alias/conflict), agent.ts hooks at lines ~1023/1068/1170, tests/evidence-cards.test.ts (formation, forget closure via memoryIds, conversation deletion path, revise, as-of versions, ambiguity no-merge, fallback off).
