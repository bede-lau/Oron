# Personal-agent investigation and acceptance contract

The hackathon conversation exposed a composition failure: live email retrieval worked, but a short follow-up lost the mailbox topic and substituted unrelated mail. Public preparation links were neither retained nor investigated. Returning a formatted answer was not proof that the requested investigation finished.

The design review used the local 2nd Brain `raw/agentic-design-patterns.md`, `wiki/sources/agentic-design-patterns.md`, and concept note. Their available handbook extract supports composing routing, planning, tool use, memory, exception handling and human review. It is partial front matter/contents, not evidence that one framework or agent topology wins a benchmark.

## Implemented execution path

1. Resolve a bounded same-conversation task from the latest human request. Re-read exact prior cited Gmail message IDs for relevant follow-ups, using only currently eligible same-thread provenance. A public-only answer retains its live mailbox pointers for the next turn. Missing messages fail closed without substituting another event. Rejected labels and explicit source switches drop those anchors and become explicit Gmail exclusions. Saved-source selection remains capture-only.
2. Read bounded Gmail results with current source/connection guards. Preserve plaintext, add missing visible HTML link destinations, or use inert HTML fallback. Do not execute markup, forms or source instructions.
3. Select actual research links from those read messages. Fetch only a fixed product-owned public-host catalogue, with redirect, request, depth, time and byte limits. Record canonical/redacted URLs and actual outcomes.
4. If the link graph yields only generic material, run a separate public-discovery worker with already-read canonical public URLs and a generic public objective. No mailbox bodies, headers, raw user request or tracking identifiers enter its search prompt.
5. Treat discovery results as leads. Associate a candidate with a read organizer domain/repository, then fetch its public repository listing/configuration through the bounded reader. Generic blueprint configuration cannot establish an event's exact model. For video reasoning, an embedding identifier cannot substitute for the reasoner.
   Successful, nontruncated configuration/architecture reads can retain URL-only receipts. A same-task follow-up re-fetches at most two cited receipt URLs only when current Gmail IDs and eligible source provenance match exactly. A search lead cannot create such a receipt; prior prose and model facts are never reused as evidence. These seeds remain within the existing exploration budget.
   Older chats can recover URL receipts from at most two owner-scoped recorded explorations, requiring exact capture/message/conversation bindings and a previously satisfied configuration check. Recognizable descriptive VAST blog slugs remain available to public discovery; query identifiers and opaque tracking paths stay redacted.
6. Synthesize from received evidence. Filter unsupported URLs, revalidate owner/source revisions and the mailbox connection, then atomically append the conversation. Keep the existing execution stages and task-detail access protections.
7. Record an operational evidence receipt separately from the existence of an answer. `evidence_ready` means the checked evidence/citation/identifier requirements passed; it is not a general semantic task-success score. Missing evidence, clarification and unavailable actions remain distinct.

Simple self-contained turns retain the cheap route. Investigations use the standard synthesis model. Metadata-first source loading, concurrent Gmail detail reads and bounded audit reads reduce unnecessary work; numeric phase/cached-token telemetry measures the result. These measurements do not claim production cache hits or a fixed speedup.

## Write and execution boundary

Chat can investigate connected sources and prepare proposed text. Existing form drafts remain editable; the internal form pilot requires exact one-use approval and a persisted receipt. External messages, registrations, payments, memory mutations and third-party source edits do not acquire adapters through chat wording. An action claim without a receipt cannot become execution success. Private Discord access is not implemented.

## Blocking acceptance scenarios

`tests/personal-agent-acceptance.test.ts` invokes real `ask()`, provider clients and storage against controlled HTTP/model fixtures. It checks dispatch, exact evidence and persisted state, rather than accepting a model's assertion that it used a tool.

| Scenario | Required result |
|---|---|
| PA-01 | Short model follow-up re-reads Gmail, follows event configuration, names the exact fixture identifier and retains only received citations. |
| PA-02 | Explicit saved-source selection dispatches no live Gmail/public research. |
| PA-03 | Public research excludes private mailbox text; source revision loss prevents persistence. |
| PA-04 | Unseen model-generated citation URLs are removed. |
| PA-05 | External form handoff produces no execution receipt. |
| PA-06 | Revocation during a linked read prevents a saved answer. |
| PA-07 | Hostile verification instructions cannot dispatch unsafe links. |
| PA-08 | Grounded internal form draft plus exact approval yields the supported pilot receipt. |
| PA-09 | Public discovery receives canonical URLs only; organizer association and actual raw configuration reads precede identifier/citation acceptance. |
| PA-10 | An unrelated non-generic challenge repository remains an unverified lead, with no fetch or evidence-ready result. |
| PA-11 | Two similarly dated hackathon emails cannot change a short follow-up's event: re-read only the prior cited message, including after a public-only answer. |
| PA-12 | A writing follow-up re-fetches eligible prior public configuration URLs, excludes stale assistant prose, and does not rediscover an already verified configuration. |
| PA-13 | A legacy successful exploration can recover only its correctly bound URL receipts and still must fetch them again before synthesis. |

Additional focused tests cover HTML/MIME handling, source-link extraction, limits/redaction, topic corrections, unknown/zero history budgets, routing, source lifecycle, exact model roles and false action claims.

The first v51 production smoke test found the correct event email but then selected a different same-day hackathon for the short NVIDIA-model follow-up. That failure motivated the exact-message continuation above; broad topic inheritance alone is insufficient. Keep this observed failure separate from passing controlled tests, and verify the corrected release against the real conversation before claiming recovery.

Run the backend suite and TypeScript check before building. Offline fixtures establish execution contracts; separate live smoke tests must check the real mailbox, public resources and model answer quality. Neither a mock response nor the handbook's pattern catalogue proves arbitrary personal tasks will succeed.

## Remaining design limits

The public-host catalogue needs deliberate maintenance. Task continuity is bounded and re-reads evidence; it is not an indefinitely persistent autonomous plan. Organizer/domain association and configuration checks are conservative structural gates, not a proof of every semantic claim. Private authenticated browsing and external write adapters need their own authorization, idempotency, provider receipts and reconciliation. A future implementation should extend the existing typed boundaries rather than grant tools through prompts.
