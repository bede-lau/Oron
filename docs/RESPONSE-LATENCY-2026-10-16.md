# Oron response latency — investigation and implementation

Research date: 16 October 2026. This work complements the concurrent Agents-view QA and personal-agent investigation changes. It does not replace their conversation-aware retrieval, linked-document exploration, completion checks, or source-access guards.

## Production evidence before these changes

The published Settings → Usage and performance sample covered 11–16 October:

| Recorded model | Requests | Average recorded latency | 95th percentile | Input tokens | Output tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpt-6-luna | 42 | 5,650 ms | 12,280 ms | 419,970 | 7,367 |
| gpt-6-sol | 6 | 4,114 ms | 6,185 ms | 89,921 | 1,061 |

These are different workloads, not a controlled model comparison. The previous `latencyMs` covered most of the server pipeline, not just inference, and omitted some transport and post-answer persistence time. The historical sample cannot retrospectively attribute time to retrieval, Gmail planning, model generation, and persistence. Fast-model inputs averaged about 10,000 tokens per request. Source evidence and routing need attention before changing model families.

## What causes the wait

1. **Sequential model work.** A Gmail answer can run a query-planning model before Google retrieval and final synthesis. Public-web research runs a separate model request before synthesis. The public/private separation is necessary because private workspace context must not enter public search. The new linked investigation adds useful evidence gathering, so its work must remain bounded and measured.
2. **Serial network fan-out.** Gmail message details were fetched one by one, up to eight messages for a live chat search. Learning/audit dependencies were also read one by one after the answer had been saved.
3. **Unnecessary pre-model reads.** Every request loaded up to 200 full source aggregates, memories, wiki records, and cross-conversation matches. Source aggregates can hold 60,000 characters each. Indexed document retrieval can examine 120 results / 7 MB before final selection. Even greetings paid for this work. Mailbox-only requests also loaded saved documents that were subsequently discarded.
4. **Reasoning defaults.** Oron did not specify synthesis reasoning effort. The configured GPT-6 Luna and Sol models default to medium effort. Short, direct tasks therefore used the default despite being routed as fast requests. [OpenAI model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna), [reasoning guide](https://developers.openai.com/api/docs/guides/reasoning).
5. **Buffered answer delivery.** The AG-UI gateway streams progress milestones, but the main transcript waits for the entire structured answer, citation validation, access rechecks, and atomic append. It does not yet stream answer text. This affects perceived latency as well as the time before reading can begin.

## Implemented changes

| Change | Result |
| --- | --- |
| Metadata-first source loading | Source bodies and capture keys stay out of the initial workspace read. Legacy/manual aggregates are hydrated only after scope and document/live-Gmail selection are known. |
| Conservative trivial-turn gate | Standalone greetings, acknowledgements, and exact short repetition requests skip evidence loading. Explicit source scopes, attachments, personal questions, and uncertain/follow-up requests keep retrieval. |
| Skip unused mailbox-only document scans | Live mailbox requests avoid the saved-document scan whose results were discarded by the existing scope policy. |
| Gmail detail concurrency of three | Independent detail requests overlap while preserving Gmail result order, item/content caps, failure behavior, and cancellation. |
| Learning dependencies in batches of four | Dependency reads overlap; every provenance check still completes before guarded persistence. |
| Explicit fast-model effort | Documented GPT-6 fast routes use low effort. Standard routes keep medium; explicit reasoning uses high. Unknown model IDs retain their defaults. |
| Stable opaque owner cache key | OpenAI receives an owner-hashed `prompt_cache_key`. Cache-hit/write token counts are measured; no cache-hit or latency reduction is assumed from the key alone. |
| Numeric phase diagnostics | Request results/logs include wall time and named phase durations. Owner-scoped metrics aggregate phase samples and cached-token usage. No prompts, source IDs, Gmail queries, credentials, or source bodies enter the new diagnostics. |

Phase durations can overlap. In particular, `gmail_retrieval` contains `gmail_token`, `gmail_planner`, and `gmail_search`; document/Gmail work can run concurrently. Do not add phase averages together. The result/log total includes outcome persistence; the outcome record cannot include the duration of its own insert.

Source ownership, eligibility, TTL, exact revision/document nonce, explicit source selection, known citation URLs, Google connection guards, and atomic append remain authoritative. Cached or preselected evidence never bypasses those checks.

## Controlled verification

A live v51 Gmail request on 16 October at 17:48:02 UTC completed `ask()` in 7,606 ms: synthesis 3,406 ms, Gmail retrieval 3,197 ms (planner 2,063 ms and search 830 ms), workspace read 447 ms and document retrieval 0 ms. It recorded 8,738 input tokens, zero cached input and 8,735 cache-write tokens. This is one workload, not a before/after speed comparison. The later exact-message continuation fix avoids re-planning and re-ranking an already cited email; its primary purpose is event continuity.

- The isolated candidate passed the backend suite and TypeScript check, plus focused concurrency, revocation, metadata projection, retrieval-gate, cache-counter, and timing tests. Combined-release results are recorded in the publication handoff.
- With eight simulated Gmail details taking 40 ms each, the original code took 343/332/331 ms; concurrency three took 127/125/125 ms, returning the same eight ordered documents. This is an artificial network fixture, not a production speed guarantee.
- For 35 fixture sources with 60,000-character aggregates, the original serialized D1 result was 2,108,346 bytes; metadata projection was 5,406 bytes. This measures transfer size, not end-to-end response speed.
- An independent read-only review found no blockers and confirmed that the access/provenance guards survive these changes.

## Architecture recommendations from current primary sources

**Keep a bounded orchestration pipeline.** Use deterministic routing and scope decisions, parallel independent reads, and conditional evidence investigation. A general model-driven loop would add extra round trips for the current workload. OpenAI identifies fewer requests, fewer generated tokens, parallel work, and avoiding unnecessary model calls as the main latency levers. [Latency optimization](https://developers.openai.com/api/docs/guides/latency-optimization).

**Add true answer streaming as a deliberate next stage.** Responses can stream `response.output_text.delta`, and AG-UI supports text-message events. Oron uses strict structured JSON: forward only an incrementally decoded summary into a transient plain-text draft, retain the full buffer for schema/citation/access checks, then replace it with the validated durable result. Raw JSON or unvalidated citation arrays must not appear as a completed answer. Failures must discard the transient draft. This improves time to first visible text without promising faster final completion. [Responses streaming](https://developers.openai.com/api/docs/guides/streaming-responses), [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [Cloudflare Streams](https://developers.cloudflare.com/workers/runtime-apis/streams/).

**Use the new cache measurements before adding more cache state.** OpenAI prompt caching reuses a stable rendered prefix; put static policy/schema first and changing references, dates, history, and questions later. Inspect cached-input and cache-write tokens before altering explicit breakpoints or retention. Final-answer or live-mailbody caches are unnecessary for the current change and would require revision/TTL/revocation invalidation. [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching).

**If document retrieval is material in the new traces, add D1 FTS5 document preselection.** The current persisted source-document corpus already has exact parent revision/nonce checks and query-local excerpts. An FTS5 title/body index can rank 12–24 document IDs before hydrating their bodies, reusing those existing guards. Maintain the index transactionally or with database triggers; always join current authoritative source state. Chunk/vector infrastructure should follow measured lexical recall or scale failures, not precede them. [D1 SQL support](https://developers.cloudflare.com/d1/sql-api/sql-statements/), [SQLite FTS5 BM25](https://sqlite.org/fts5.html#the_bm25_function), [D1 batch semantics](https://developers.cloudflare.com/d1/worker-api/d1-database/).

## Parallel-work integration

The user authorized coordination with “Polish Oron UI and animations” and “Plan personalized digital assistant”. Changes were implemented in `/tmp/oron-latency-candidate`; canonical Desktop files were left untouched during their builds. The architecture chat owns the combined architecture/latency publication after merging the settled patches and running combined checks. Preserve the prior removal of the “Model configured” component. Avoid duplicate deployments of an already published source commit.
