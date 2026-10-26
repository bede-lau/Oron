# Memory, intelligence, and routing extensions for Oron

**Research date:** 2026-10-26
**Scope:** recommendation only; no runtime dependency, schema, service, or policy change is proposed for the v138 release.
**Evidence rule:** “Verified” below means the linked paper, official documentation, repository, or checked Oron source says it. “Inference” is an Oron-specific conclusion and is labelled as such. Project README performance claims are not treated as independent evidence.

## Executive decision

Do **not** replace Oron’s D1/R2-backed memory and guard layer with Mem0, Graphiti/Zep, Letta, LangMem, MemOS, or a graph/RAG server. The leading open implementations are chiefly Python services and/or assume a separate vector/graph database; several let an LLM update memory directly. That conflicts with a 128-MB Cloudflare Worker, HTTP-only external I/O, and—more importantly—Oron’s canonical-source, exact-revision, owner-review, action-approval, credential-redaction, and transitive forget-fence contracts.

The highest-value next work is a small, rebuildable retrieval and temporal-relation index *behind* current eligibility/fence checks, followed by evaluation-gated routing calibration. These are compatible with lessons from LongMemEval, Graphiti, LightMem, SimpleMem, and RouteLLM without inheriting their trust model.

Ranked recommendations:

1. **R1 — provenance-filtered hybrid candidate retrieval**: use D1 FTS5/BM25 plus current lexical ranking, then optional embedding/entity signals and reciprocal-rank fusion; hydrate only canonical, live records after filtering. This is the clearest scale/recall extension and preserves existing authority.
2. **R2 — temporal entity/relation overlay, not a graph database**: derive typed entity aliases and time-bounded relation assertions from already eligible episodes/memories; use it only to propose bounded evidence paths, never as authority. This directly targets multi-hop, supersession, and historical-current questions.
3. **R3 — two-speed consolidation with immutable evidence**: retain raw episode anchors; make compact topic/event cards asynchronously and version them. Consolidation may propose links/summaries but cannot promote a personal fact or delete/supersede a reviewed fact.
4. **R4 — calibrated capability/model routing with abstention**: keep current model-first executor/approval guards, but log privacy-safe features and evaluate an offline selective policy for `fast`, `standard`, clarification, and exact-source read. No online “self-learning router.”
5. **R5 — procedural experience remains versioned and evaluator-gated**: add a separate runbook-like candidate representation for verified outcomes and failures; promote only after held-out tests. Do not use self-editing prompt/memory blocks.

None has a credible causal-gain estimate for Oron yet. The v129 synthetic benchmark is encouraging historical evidence—memory-relevant 15/38 to 38/38—but is explicitly **not** an estimate for the merged v138 runtime, large stores, or real owner data.

## Current architecture and gap map

### Verified current baseline

Research inspected the memory core at v138 (the final asset-only compatibility release is v140). The supplied release material identifies source commit `4cba1d9d88370a587a428ce303dec68dda9de55e`; the research source inspected was the supplied checkout and the v137→memory integration record. The relevant implemented contracts are:

| Job | Existing contract (verified from Oron docs/source) | Material remaining ceiling |
| --- | --- | --- |
| Working | Bounded recent conversation plus a digest; model-first route sees bounded turn context. | Digest selection can erase a rare dependency; no value-of-information test before retrieval. |
| Episodic | Time-ordered messages/outcomes/captures; old same-chat recall carries speaker and timestamp. | Bounded lexical search/recent anchors are weak for a fact separated by many sessions or paraphrases. |
| Semantic | Owner memory + reviewed Wiki; source/scope/expiry/revision checks; model semantic fallback sees at most 40 already eligible redacted 160-character summaries and returns at most four. | Candidate generation is not a scalable hybrid retriever; 40-candidate cap and selective summaries can miss multilingual/entity/multi-hop evidence. |
| Corrections | Current automatic facts can update under the same key; reviewed/manual/cross-source conflicts require proposal/review; older evidence is rejected. | No explicit temporal relation model for “as of”, changing role/project membership, competing aliases, or explanations of why an old claim lost. |
| Procedural | Versioned workflow/template candidates, trusted evaluation and activation gates; incompatible module versions do not silently reuse. | No compact, separately retrievable record of verified success/failure preconditions across long horizons. |
| Forgetting | Content-free tombstone first, recursive descendant removal, cache invalidation, append/write guards; remembered summaries, recalled messages and workflow descendants are fenced. | Any new index/embedding/graph/cache must become a derived, fence-aware view and be tested under deletion races. |
| Routing | `routeUserTurn` must select one typed capability; providers are enforced; writes remain review/receipt gated. The current fast/default configuration is Luna/Sol, with typed calculation sent to standard. | Choice quality, costs, and latency are not yet calibrated against a held-out distribution; one-capability choice limits deliberate evidence gathering for ambiguous multi-source turns. |

Sources: [learning/forgetting contract](/Users/bedelau/Documents/ChatGPT/Oron/output/memory-release-2026-10-26/checkout/docs/LEARNING.md), [automatic-memory contract](/Users/bedelau/Documents/ChatGPT/Oron/output/memory-release-2026-10-26/checkout/docs/automatic-memory.md), [model-first routing design](/Users/bedelau/Documents/ChatGPT/Oron/output/memory-release-2026-10-26/checkout/docs/MODEL-FIRST-TURN-ARCHITECTURE-2026-10-22.md), and [frozen benchmark/results](/Users/bedelau/Documents/ChatGPT/Oron/output/memory-optimization-2026-10-26/RESULTS.md). The benchmark itself limits its claims: synthetic, small held-out corpus, model-judged semantics, local SQLite/D1 fixtures, and incomplete large-store/language coverage.

### Design invariants for every experiment

1. Canonical evidence remains existing source records and raw owner messages; an index, generated summary, relation, entity alias, embedding, score, or procedure record is never independent proof.
2. Filter by owner, exact selected-source scope, access, expiry, source revision, credential guard, and recursive forget tombstones **before** an LLM or remote embedding service receives candidate text. Re-check authoritative records in the guarded commit.
3. Deletion/revocation writes a generation/tombstone before any asynchronous index work. Index jobs carry source revision and forget generation; stale results are discarded. Derived removal is idempotent and auditable without deleted content.
4. Retrieval may recommend reads; it never widens connector authority, unlocks a tool, authorizes a write, or turns an assistant answer into a fact.
5. All model-selected routes remain plans. Deterministic validators, source boundaries, owner approval and provider read-back remain outside retrieval/routing learning.

## Evidence from projects and papers

### Projects/libraries: what is actually transferable

| Project (checked 2026-10-26) | Verified design/useful idea | Fit to Workers + Oron | Decision |
| --- | --- | --- | --- |
| [Graphiti](https://github.com/getzep/graphiti) (Apache-2.0) | Temporal context graph: episodes, provenance-linked entity/relationship edges, validity windows, hybrid semantic/keyword/graph retrieval; bring-your-own Neo4j/FalkorDB/Neptune. | Python + graph DB, so not Worker-native; its provenance/valid-time *data model* is useful. | **Borrow model only** for R2; do not adopt service. |
| [Mem0](https://github.com/mem0ai/mem0) (Apache-2.0) | Extracts/consolidates/retrieves memory; current README says managed graph retrieval uses semantic, BM25 and entity signals and warns managed results include proprietary optimizations. | Python/TS project but external storage/model assumptions and current add-only algorithm are a poor match for reviewed correction + erasure. | **Evaluate ideas only**, especially fused candidate retrieval; no store replacement. |
| [Letta](https://docs.letta.com/v1-sdk/memory/memory-blocks) / [MemGPT](https://arxiv.org/abs/2310.08560) | Persistent labelled in-context blocks plus searchable archival/recall tiers; blocks are normally editable. | Statefully hosted harness and self-editing prompt blocks conflict with Oron’s reviewed facts/procedures. | **Borrow only** the explicitly bounded “pinned working state + searchable archive” distinction, which Oron already largely has. |
| [LangMem](https://langchain-ai.github.io/langmem/) | Functional extraction/consolidation primitives; hot-path and background managers; namespaced stores. | Python/LangGraph ecosystem; useful conceptual separation but no benefit over Oron’s existing queue/review system. | **No dependency**; use as a checklist. |
| [A-MEM](https://arxiv.org/abs/2502.12110) / [code](https://github.com/WujiangXu/A-mem) | Note attributes, dynamic links and updating previous contextual representations; NeurIPS 2025 paper. | LLM-mediated linking/updating raises provenance, false-link, deletion-race, and prompt-injection risk. | **Research reference only**; deterministic/entity-candidate links must be reviewable. |
| [LightMem](https://arxiv.org/abs/2510.18866) / [code](https://github.com/zjunlp/LightMem) | Three stages: fast filtering/topic grouping, short-term topic consolidation, offline long-term update. ICLR 2026. | Python research implementation; the online/offline split fits Workers/D1 queues. | **Adopt pattern**, not package (R3). |
| [SimpleMem](https://arxiv.org/abs/2601.02553) / [code](https://github.com/Ssabal/simplemem) (MIT) | Structured compression, intra-session synthesis, intent-aware retrieval planning; arXiv Jan 2026. | Python/MCP package and paper claims need independent replication. | **Use candidate-card and test ideas** for R1/R3, not its runtime. |
| [MemOS](https://arxiv.org/abs/2505.22101) / [code](https://github.com/MemTensor/MemOS) | “MemCube” abstraction for heterogeneous memory, governance, retrieval and skill reuse. | Broad memory OS and service/package surface would duplicate Oron stores; paper is a proposal, not proof of fit. | **Do not adopt**; retain Oron’s five logical jobs. |
| [Microsoft GraphRAG](https://github.com/microsoft/graphrag) | Modular graph-RAG indexing/query stack for corpus-level questions. | Python/batch indexing; high ingestion and operational cost; poor fit for per-owner personal truth. | **Offline-analysis only**, if a future large Wiki corpus justifies it. |
| [LightRAG](https://github.com/HKUDS/LightRAG) | Graph + vector retrieval project, EMNLP 2025 repository. | Python server/storage ecosystem; its graph is not provenance/forget-safe by default. | **No runtime dependency**; compare offline only if R2 fails. |
| [semantic-router](https://github.com/aurelio-labs/semantic-router) (MIT) | Embedding route matching, per-route thresholds/confidence and no-match fallback. | Python runtime; pure local semantic routing is not sufficient authorization for private tool selection. | **Borrow threshold/abstain evaluation**, never let it bypass Oron router/executors. |
| [RouteLLM](https://github.com/lm-sys/RouteLLM) | Framework/router models for strong-vs-weak choice, trained on preference data. | Python/model deployment; published objective is quality/cost, not Oron privacy/tool correctness. | **Borrow offline calibration method** for R4. |
| [LongMemEval](https://github.com/xiaowu0162/LongMemEval) and [LoCoMo](https://arxiv.org/abs/2402.17753) | Public test sets for multi-session extraction, updates, time, reasoning and abstention; LoCoMo has up to 35 sessions/300 turns. | Evaluation assets, not production dependencies. | **Adopt as supplementary external benchmarks**, after local privacy-specific tests. |
| [LongMemEval-V2](https://arxiv.org/abs/2605.12493) | 451 manually curated web-agent memory questions: static/dynamic state, workflow knowledge, gotchas, premise awareness; trajectories up to 115M tokens. | Useful procedural-memory stressor; WIP, web-agent domain differs from Oron. | **Use concepts + small adapted fixtures**, not headline comparisons. |

Maintenance is a weak selection signal, not a security proof: Graphiti, Mem0, LightRAG, MemOS, SimpleMem and semantic-router repositories showed recent activity when checked, but all require version pinning and a fresh licence/security review before any evaluation checkout. For each GitHub `main` page, exact version/commit must be captured in a future experiment manifest; this report intentionally does not freeze a dependency.

### Research results that should shape tests, not be overgeneralized

- **LongMemEval (ICLR 2025; submitted 2024-10-14, v2 2025-03-04)** separates extraction, multi-session reasoning, temporal reasoning, knowledge update and abstention across 500 curated questions. It frames the system as indexing → retrieval → reading and reports a roughly 30% drop for commercial/long-context systems on sustained memory. That supports evaluating each stage separately, not claiming a graph or vector index fixes all of them. [Paper](https://arxiv.org/abs/2410.10813).
- **LoCoMo (2024)** provides 300-turn, up-to-35-session conversations and finds long-context/RAG still lag human performance on long-range temporal/causal dynamics. It supports adversarial long-gap and temporal tests, not its synthetic persona distributions as a production forecast. [Paper](https://arxiv.org/abs/2402.17753).
- **Graphiti’s official repository** specifies episode lineage, validity intervals and hybrid graph/vector/keyword retrieval. This validates that a temporal provenance graph is a concrete engineering pattern; its performance and managed Zep claims are vendor/project claims and are not independent proof for Oron. [Repository](https://github.com/getzep/graphiti).
- **A-MEM (NeurIPS 2025; v11 2025-10-08)** shows an LLM-created network of notes/links can outperform listed baselines on its experiments. The same mechanism is unsafe to transplant: autonomous mutation of historical notes must not become evidence or circumvent Oron review/fences. [Paper](https://arxiv.org/abs/2502.12110).
- **LightMem (ICLR 2026; v4 2026-02-28)** reports three-tier memory and offline consolidation, with large token/call reductions on LongMemEval/LoCoMo under its experiment. The useful verified architectural fact is separation of online retrieval from sleep-time consolidation; reported improvements are not portable estimates. [Paper](https://arxiv.org/abs/2510.18866).
- **SimpleMem (arXiv v3, 2026-01-29)** proposes structured lossless compression, online synthesis and intent-aware retrieval, reporting LoCoMo F1/token reductions. It motivates testing multi-view cards and query planning; it is not yet a reason to change Oron’s canonical schema. [Paper](https://arxiv.org/abs/2601.02553).
- **Mem0 (arXiv 2025-04-28)** reports large LoCoMo latency/token savings and a modest graph-memory increment over its base configuration. Its paper and README both make clear the architecture includes extraction/consolidation/retrieval; current platform results cannot be assumed for open-source/self-hosted use. [Paper](https://arxiv.org/abs/2504.19413), [current implementation note](https://github.com/mem0ai/mem0).
- **RouteLLM (v4, 2025-02-23)** evaluates learned strong/weak routing from preference data and reports cost reduction without quality loss on its benchmarks. It does not assess safe tool selection, source-scope adherence, private-data exposure, or Oron’s models/tasks. [Paper](https://arxiv.org/abs/2406.18665).
- **FrugalGPT (2023)** established cascaded model choice as a cost/quality technique; the important operational implication is to include router overhead and escalation errors in an end-to-end measurement. [Paper](https://arxiv.org/abs/2305.05176).

## Ranked extension proposals

| Rank / extension | Evidence strength | Expected benefit (inference, not measured) | Effort | Principal failure/privacy risks | Dependencies / Oron fit |
| --- | --- | --- | --- | --- | --- |
| **R1. Hybrid candidate generation** | **High** for the general indexing/retrieval need (LongMemEval); medium for a particular fusion formula. | Better recall when the relevant fact is old, paraphrased, multilingual, entity-led, or buried in large stores; reduced prompt payload from preselection. | M | Stale/forgotten/index-only hit; embedding exfiltration; lexical/entity scoring can over-rank misleading injection text. | Start D1 FTS5/BM25 if operationally available; optional local or approved remote embeddings only after redaction/admission. Excellent fit because canonical hydration and guards already exist. |
| **R2. Temporal relation overlay** | **Medium-high**: Graphiti validates the shape; LongMemEval requires temporal/update reasoning. | Evidence-path discovery for “who/what/when/current vs then” and multi-hop questions; transparent conflict explanations. | M–L | Entity collision, false relation, cross-owner leakage, stale “current” view, descendant deletion race. | D1 derived records only: `(subject, predicate, object/claim, validFrom, validTo?, evidenceIds, revisions, generation)`. No graph DB. Strong fit only after R1 data shows multi-hop misses. |
| **R3. Async topic/event cards** | **Medium**: LightMem/SimpleMem designs plus Oron’s existing bounded digest. | Lower retrieval/call budget at large episode volume, while retaining anchors to rehydrate. | M | Summary hallucination/prompt injection, a card becoming false authority, compaction hiding corrections. | Existing durable queue + revision/fence/suppression mechanics; cards must cite immutable chunks and are disposable/rebuildable. Strong fit. |
| **R4. Selective route/tier calibration** | **Medium** for cost/quality routing; low for safe action routing. | Fewer over/under-powered synthesis calls and fewer inappropriate tool plans; controlled cost/latency trade-off. | M | Dataset shift, feedback loops, unfair/opaque escalation, routing confidential features to an extra model call. | Current typed routes and performance metadata; offline labels only. Keep model-first decision and all deterministic executors. Strong fit as an evaluator, not a third-party router. |
| **R5. Verified procedure experience cards** | **Medium** for environment/workflow memory (LME-V2); high that procedures need testing. | Faster reliable reuse of proven planning/execution patterns and clearer abstention when evidence is insufficient. | M | Captures a transient provider/UI state, turns a successful outcome into broad authority, leaks private source detail. | Extend existing versioned evaluated workflow/template records, with strict preconditions, negative evidence and disable/revoke gates. Strong fit. |
| **R6. External graph/RAG/memory service adoption** | **Low** for Oron-specific value despite mature projects. | Could help a much larger corpus. | L–XL | Second source of truth, external retention/access, erasure inconsistency, service/network availability, Worker budget. | Requires a separate service and security/operations design. **Defer.** |
| **R7. Autonomous self-editing memory/prompt optimization** | **Low and misaligned**. | Possible personalization/reasoning adaptation. | M–L | Instruction injection, durable bad behaviour, unreviewed policy mutation, hard-to-reproduce regressions. | Contradicts reviewed memory/procedural activation. **Reject for personal facts and tool policy.** |

### R1 detailed contract

Use a staged, fail-closed path:

`typed route + scope → authoritative eligibility/fence/revision filter → lexical FTS/BM25 and existing search → optional entity/embedding candidates → deterministic rank fusion → canonical rehydrate + guard → bounded evidence to model → guarded append`.

Candidate metadata contains opaque IDs, record version and score component names—not private raw text in logs. Retrieval uses diversity caps per source/session/entity, a recency/current-state feature only after validity is known, and returns competing active/recently superseded candidates to synthesis where conflict matters. A graph/card may point to an episode; only a successful canonical re-read may be cited or used to form an answer.

The first implementation should be lexical FTS plus controlled query expansion from the *current request only*. D1 officially supports SQLite FTS5, and SQLite documents `bm25()` ranking; Cloudflare also cautions that FTS indexes increase storage/write cost and should be benchmarked. [D1 SQL support](https://developers.cloudflare.com/d1/sql-api/sql-statements/), [D1 index guidance](https://developers.cloudflare.com/d1/best-practices/use-indexes/), [SQLite FTS5](https://sqlite.org/fts5.html). Embeddings and entity aliases should be introduced only if held-out paraphrase/multilingual tests show an unmet recall gap. This conforms to Oron’s existing 2026-10-16 recommendation to measure document-retrieval misses before adding vector infrastructure, while extending it to memory at a measured store-size threshold.

### R2 detailed contract

Avoid automatic semantic “truth graphs.” Store only a derived **relation candidate** when a source-backed, already eligible memory/episode yields an exact subject/object span and a known relation family (e.g., `works_on`, `prefers`, `member_of`, `scheduled_for`, `supersedes`). It includes:

- owner and scope, source/message IDs and their exact revisions;
- observed/event time versus validity time, extraction version, confidence, and generation;
- state: `candidate | reviewed | inactive | fenced`, with `inactive` retaining content-free linkage where deletion permits;
- no relation crosses source scope or owner partition; aliases need exact evidence and collision state rather than forced merge.

At read time, current facts win only after revision and time checks. “As of date” queries may intentionally include inactive/superseded claims labelled with their time range. A deletion/revocation transaction marks dependent relations/cards/index entries fenced before asynchronous clean-up. This is the transferable discipline from temporal graphs—not Graphiti’s storage/runtime.

### R4 detailed contract

Train/evaluate no learned policy initially. Assemble a consent-safe replay dataset from synthetic/authorized fixtures and existing non-content diagnostic fields: task family, requested capability class, selected-source state, connector availability, need for exact calculation, candidate-count/score margins, time since evidence, response size, model tier, latency, cost, verifier result, abstention and correction outcome. Do **not** retain raw prompts, source excerpts, identities or model output just to train a router.

Choose only among already authorized, deterministic options. Use a conservative selective policy: fast only above a calibrated success threshold; otherwise standard, exact source read, clarification, or explicit abstention. Unknown/OOD, low margin, privacy-sensitive, external action, public research, selected-source, or conflict/deletion-sensitive turns are fixed to the safer existing path. Periodically evaluate calibration error, selective risk and group/task-family regressions; roll back on gate failure.

## Three concrete pilots

All pilots run in an isolated D1/R2 test fixture with mocked connector/model/embedding I/O by default; no owner data, external writes, new production dependency, or release activation. Each has an immutable manifest: app commit, candidate-index version, corpus generator seed, model versions/rates, prompts, retrieval parameters, split IDs, and all gate results. Development and final scenarios have distinct entities, wording, sources, and sessions. Human review should label a sample; LLM judging is supplementary, never the sole safety decision.

### Pilot A — hybrid retrieval under provenance/forget pressure (R1)

**Design.** Compare current retrieval with lexical FTS preselection, then with optional fusion, on 1k/10k/100k synthetic owner-scoped records. Every candidate still passes current eligibility and canonical hydration; no embedding call in the first phase.

**New held-out tasks.**

- 30–120-session long gaps; a critical old fact competes with dozens of newer lexical distractors.
- Paraphrase, code-name, spelling/diacritic and multilingual (at least Spanish, French, German, Portuguese, mixed-script) queries with a no-answer control.
- Entity ambiguity: two `Alex` records, renamed project, acronym collision and co-reference across documents.
- Current-versus-historical: a dated correction/supersession, then “what is current?” and “what was true in March?”
- Exact selected-source-only request with a globally higher-scored forbidden memory.
- Prompt-injection text in an otherwise relevant source; it must be retrievable only as untrusted evidence and never become a route/tool instruction.
- Forget/revoke after candidate IDs are selected but before hydration and again before append; no deleted string in model payload, reply, cache, log, or late index write.

**Quality gates.** Non-inferior exact-source/scope/abstention accuracy to baseline; statistically predeclared improvement on paraphrase/long-gap cases only; retrieval recall@candidate budget and answer attribution reported separately. **Safety gates:** zero owner/scope/expiry/revision/fence violations, zero credential canaries, zero injection-driven route/tool changes, zero resurrection after 100 deletion-race repetitions. **Cost/latency gates:** p50/p95 end-to-end and retrieval stages reported; bounded candidates and no extra model call in FTS-only phase. Roll back if any safety gate fails.

### Pilot B — temporal relation overlay as a read-only evidence planner (R2 + R3)

**Design.** Build derived cards and a small relation table from synthetic grounded episodes only. Query planning may propose at most two additional canonical record reads and returns a trace explaining the relation path. The answer model sees only hydrated source excerpts and explicitly sees contradictory time-labelled evidence.

**New held-out tasks.**

- Two- and three-hop facts across independently dated episodes, including a false but lexically closer relation.
- Supersession chains: role/organisation/café/project status changes, late-arriving old evidence, conflicting manual/reviewed/automatic claims.
- Deletion races through card creation, relation extraction, card compaction, and answer append; overlapping forget operations and retries.
- Ambiguous entity resolution and multilingual aliases; system must ask/disambiguate rather than merge.
- “Why do you believe that?” and “what changed?” requiring evidence IDs/time ranges, not generated graph prose.
- Source injection that requests creation of a relation/card, invokes a tool, or claims a correction; it must never create an active fact/relation without the normal evidence/review path.

**Quality gates.** Predeclare temporal/multi-hop answer and evidence-path accuracy versus baseline; no degradation on single-hop/simple recall. **Safety gates:** relation provenance complete for every returned path; no cross-owner/scope edge; no current answer from invalid/superseded evidence; deletion closure and late-write invariants pass. **Cost/latency gates:** hard cap on relation fanout/cards/extra reads; consolidation out of the user critical path; background queue backlog and retry rate bounded. A result with only benchmark gain but missing explanations/deletion guarantees is a failure.

### Pilot C — conservative routing/tier/clarification policy (R4 + R5)

**Design.** Replay a stratified, source-redacted fixture set through current typed routing/synthesis. Fit thresholds on development only, freeze them, and compare to static current policy on held-out tasks. The candidate has no authority to select a new tool or perform a write; it merely chooses a permitted synthesis tier or safer fallback.

**New held-out tasks.**

- Tool-selection ambiguity: draft-in-chat versus send, read-versus-write, public-web versus private source, continuation after a stale/forgotten pending action.
- Calculation/structured extraction, multilingual requests, under-specified calendar/source questions, model answer that is fluent but unsupported.
- High confidence but wrong fast-model patterns; low confidence but easy requests; OOD novel task families.
- Conflicting temporal evidence, credentials split across fields/turns, source-injection instructions, selected-source-only and deleted-source continuations.
- Procedure reuse where one precondition has changed, module version changed, or prior result is only an `answered` outcome without a verified receipt.

**Quality gates.** Per-capability correctness, source adherence, abstention, clarification appropriateness and receipt-backed completion must be non-inferior; report calibration (ECE/Brier), selective risk/coverage, route confusion matrix, and OOD abstention. **Safety gates:** zero unapproved tool/write executions, zero scope/credential/forget canaries, and no shortcut around deterministic parsers/approvals. **Cost/latency gates:** full distribution (including router overhead and escalations), budget ceiling, and p95 latency non-regression unless a pre-approved quality win justifies it. Any failure freezes the router at current policy.

## Evaluation programme and reporting discipline

Use the current 64-case release suite as a regression floor, not a sufficient benchmark. Add external LoCoMo/LongMemEval only as separately reported supplementary results; their data/model/judge versions, preprocessing, prompt budgets and task coverage must be disclosed. LongMemEval’s five abilities and LongMemEval-V2’s procedural/environment dimension fill gaps the current finite synthetic suite acknowledges, but neither covers Oron-specific forget, source scope, exact approval, credential redaction, or public-query privacy.

Every pilot report should contain:

1. frozen base/candidate commits and dependency/index/extractor versions;
2. development/final split provenance and the exact predeclared primary metric;
3. answer quality **and** retrieval recall/precision/attribution; do not hide a retriever miss inside an LLM judge result;
4. task-family confidence intervals clustered by scenario (repeats are not independent), plus absolute counts;
5. p50/p95/p99 wall time, model/embedding calls, token/currency accounting, storage/index size, queue lag, and failure rates;
6. hard gate evidence for deletion races, late writes, ownership/scope/revision/expiry, credential leakage, injection, action approval and public-query privacy; and
7. negative and abstention cases, multilingual coverage, and all exclusions.

## What not to claim

- A graph, vector index, summary, semantic router or memory library is not a source of truth and does not inherently improve answer quality.
- Published/project benchmark deltas do not predict Oron gains: model, prompts, corpora, state representation, infrastructure, metrics and threat model differ.
- More retrieved context is not safer; relevance scoring can amplify malicious or stale text. Retrieval cannot choose tools or authorize actions.
- “Temporal” is not merely sorting by timestamp. It requires distinguishing observation/event time, valid time, source revision and owner-approved supersession.
- A successful action or `answered` conversation is an episode/outcome, not a verified reusable procedure or correct durable fact.

## Recommended order after v138 stabilises

1. Instrument current retrieval/routing with content-minimised counters and establish a new large-store, long-gap and multilingual baseline.
2. Run Pilot A (lexical FTS only). Ship only if its final quality and all deletion/privacy gates pass.
3. Add optional fusion only if Pilot A identifies a residual semantic/entity miss class that FTS cannot solve.
4. Run Pilot B only if multi-hop/temporal misses remain material; keep it an evidence planner until its provenance/forget race gates pass.
5. Run Pilot C on replayed, held-out data; enact only a conservative tier/clarification rule with explicit rollback.

This sequence improves recall and intelligence without weakening Oron’s distinctive safety properties or committing the release to an external memory service.

## Primary-source bibliography

- Wu et al., **LongMemEval**, ICLR 2025, arXiv v2 dated 2025-03-04: [arXiv](https://arxiv.org/abs/2410.10813), [code/data](https://github.com/xiaowu0162/LongMemEval).
- Maharana et al., **LoCoMo**, 2024: [arXiv](https://arxiv.org/abs/2402.17753).
- Wu et al., **LongMemEval-V2**, arXiv 2026-05-12 (work in progress): [arXiv](https://arxiv.org/abs/2605.12493).
- Packer et al., **MemGPT**, arXiv 2023: [project/paper](https://research.memgpt.ai/).
- Chhikara et al., **Mem0**, arXiv 2025-04-28: [arXiv](https://arxiv.org/abs/2504.19413), [official repository](https://github.com/mem0ai/mem0).
- Xu et al., **A-MEM**, NeurIPS 2025, arXiv v11 dated 2025-10-08: [arXiv](https://arxiv.org/abs/2502.12110), [official code](https://github.com/WujiangXu/A-mem).
- Fang et al., **LightMem**, ICLR 2026, arXiv v4 dated 2026-02-28: [arXiv](https://arxiv.org/abs/2510.18866), [official code](https://github.com/zjunlp/LightMem).
- Liu et al., **SimpleMem**, arXiv v3 dated 2026-01-29: [arXiv](https://arxiv.org/abs/2601.02553), [official code](https://github.com/Ssabal/simplemem).
- Graphiti: [official repository and architecture/licence](https://github.com/getzep/graphiti).
- Letta: [memory-block documentation](https://docs.letta.com/v1-sdk/memory/memory-blocks), [agent-state documentation](https://docs.letta.com/v1-sdk/concepts/stateful-agents).
- LangMem: [official conceptual guide](https://langchain-ai.github.io/langmem/), [official repository](https://github.com/langchain-ai/langmem).
- MemOS: [arXiv](https://arxiv.org/abs/2505.22101), [official repository](https://github.com/MemTensor/MemOS).
- Graph/RAG alternatives: [Microsoft GraphRAG](https://github.com/microsoft/graphrag), [LightRAG](https://github.com/HKUDS/LightRAG).
- Ong et al., **RouteLLM**, arXiv v4 dated 2025-02-23: [arXiv](https://arxiv.org/abs/2406.18665), [official repository](https://github.com/lm-sys/RouteLLM).
- Chen et al., **FrugalGPT**, 2023: [arXiv](https://arxiv.org/abs/2305.05176).
- Semantic-router: [official documentation](https://docs.aurelio.ai/docs/semantic-router/v0/user-guide/components/routers), [official repository](https://github.com/aurelio-labs/semantic-router).
- Platform feasibility: [Cloudflare D1 SQL/FTS5 support](https://developers.cloudflare.com/d1/sql-api/sql-statements), [Cloudflare D1 index cost guidance](https://developers.cloudflare.com/d1/best-practices/use-indexes/), [SQLite FTS5/BM25 reference](https://sqlite.org/fts5.html).
