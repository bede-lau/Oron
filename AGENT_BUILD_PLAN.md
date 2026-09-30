# Oron: personalized digital assistant build plan

Core research: **28 September 2026**. Instinct research and scope update: **29 September 2026**. This is a planning deliverable; no agent, bot, schedule, Site, or new account connection has been deployed.

## 1. Selected design

Build a **small modular TypeScript application hosted on one ChatGPT Site**, with Telegram as the main chat channel and an authenticated web interface for profile editing, source inspection, approvals, and knowledge maintenance.

The first-party bot endpoint and application logic share that Site. Use OpenAI's Responses API for generation and tools, a policy-based model router, D1 for operational state, and R2 for private evidence captures. Use an external HTTPS retrieval service for the full personal corpus, a hosted browser service for supported forms, and a local Git sync bridge for Obsidian. A small external scheduled trigger calls the Site to start briefs, sync work, and recovery checks. These are supporting services; the Telegram bot does not require a separate always-on bot server.

The assistant combines three capabilities:

1. **Remember and retrieve:** answer from Gmail, Notion, Drive, your wiki, and previous assistant sessions, with source links.
2. **Research and synthesize:** retrieve current web evidence, compare it with your history, and propose useful new ideas with assumptions identified.
3. **Prepare and act:** create editable form answers, shopping comparisons, and proposed actions; execute only the specific supported action you approve.

Use one orchestrator with specialist skills. Parallel read-only research can be added for complex requests; a permanent swarm is unnecessary for ordinary chat.

Make Telegram the everyday interface: acknowledge a request briefly, show meaningful progress when work takes longer, and return a compact result with sources. The Site provides editing, source controls, approval, and task history. Proactive suggestions enter a source-linked follow-up queue and your morning brief. Gemini Notebook is reserved for **version 2**, with no Notebook connector or credential setup in v1.

## 2. Can the same Site host the Telegram bot?

**Yes, as a server-backed, publicly reachable Site with protected owner features.** Telegram delivers updates to an HTTPS endpoint. The Site validates, deduplicates, and persists the update, starts bounded/background work, and returns promptly. Completion callbacks and the durable outbox deliver the reply through Telegram's API. This is an architecture supported by the documented primitives, rather than a live deployment result. [Telegram webhook documentation](https://core.telegram.org/bots/api#setwebhook)

The deployment has two access paths:

- Public machine endpoints: Telegram and OpenAI webhooks, plus authenticated service callbacks.
- Owner-only pages and APIs: chat history, personal data, profile, draft editing, approvals, and settings. Require platform sign-in and an explicit server-side owner check for every request.

A private/invite-only Site would normally prevent Telegram from reaching its endpoint. Publish a minimal public shell while protecting all personal application routes. Public availability, platform identity handling, and webhook delivery must pass the Phase 0 deployment checks. Sites documents public Sign in with ChatGPT, server-side authorization, hosted secrets, D1/R2, and HTTP/HTTPS/WebSockets. [Sites guide](https://learn.chatgpt.com/docs/sites)

### Important limits and decisions

| Requirement | Decision |
| --- | --- |
| Telegram chat and bot logic | Host in the same Site. |
| Editable drafts and approvals | Same Site, authenticated owner routes. |
| Long model calls | OpenAI background responses and signed completion webhooks; persist continuation state in D1. |
| Morning briefs and periodic ingestion | External scheduled trigger calling a narrow signed Site endpoint. Native Sites cron/queues/workflows were not established by the available documentation. |
| Browser sessions | Hosted browser provider called over HTTPS; the Site does not run Chromium. |
| Local Obsidian folder | Local Git sync bridge; the Site cannot directly read your device's filesystem. |
| Full corpus vector search | Supabase hybrid search over HTTPS, behind a replaceable interface. |
| Shopping | Scout and compare requested items; no cart, checkout, paid order, or purchase submission. |

The shopping workflow is deliberately research-only: it reports current listings and links to merchants, but cannot add items to carts, initiate checkout, or submit orders. This keeps the first release focused on scouting rather than transactions.

Sites is in beta, with account-dependent limits. This plan includes portability rather than assuming indefinite capacity or uptime. Its launch documentation does not promise data or inference residency. [Sites availability and limits](https://help.openai.com/en/articles/20001339-creating-and-managing-chatgpt-sites)

## 3. Architecture and module boundaries

```mermaid
flowchart TD
    T[Telegram] --> W[Site webhook and identity check]
    U[Owner web interface] --> W
    W --> O[Task orchestrator and model router]
    O --> K[Personal retrieval and current web research]
    K --> F[Source filtering and evidence checks]
    F --> O
    O --> L[OpenAI Responses API]
    L --> C[Signed completion callback to Site]
    C --> O
    O --> D[Editable action draft]
    D --> A[Owner review and approval]
    A --> G[Capability gateway]
    G --> B[Supported browser or API adapter]
    B --> R[Verified outcome and receipt]
    R --> M[Learning and wiki proposals]
    O --> N[Follow-up queue and morning brief]
    N --> T
    S[External scheduled trigger] --> O
    V[Obsidian Git bridge] <--> M
```

| Module | Responsibility and selected implementation |
| --- | --- |
| Channel adapters | Telegram webhook first; optional Site chat. All channels call the same task API. |
| Identity and permissions | Platform-authenticated owner identity; Telegram account linked from the authenticated Site with an expiring code. Separate source consent and action permissions. |
| Orchestrator | Short, resumable task steps. Own task contracts, context assembly, tool results, cancellation, deadlines, and model binding. |
| Model provider | OpenAI Responses first; other generators, including Gemini API, can be added independently. |
| Decision service | Deterministic policy first, structured OpenAI decisions for ambiguous routing; optional Jev adapter. |
| Tool registry | Typed manifests defining inputs, outputs, permitted domains/scopes, data disclosure, cost limits, approval needs, and outcome verification. |
| Content handling and verification | Separate source content from instructions; filter task context and sensitive data. Validate typed action plans and actual outcomes independently of the planner. |
| Approval gateway | Versioned action proposals and one-use owner approval. Every external mutation passes through this code. |
| Connectors | Gmail, Notion, Drive, Calendar; interchangeable direct API/MCP implementations. |
| Knowledge service | Source evidence, hybrid retrieval, entity links, compiled wiki, conflict handling, provenance. |
| Browser provider | Browserbase/Stagehand REST adapter with bounded actions and live human handoff. |
| Scheduler adapter | Small external Cloudflare Cron trigger calling a signed HTTPS endpoint; replaceable if Sites later exposes a supported scheduler. |
| Follow-up queue | D1 records for unfinished threads and explicit reminders, with source links, status, notification policy, and user corrections. |
| Learning/evaluation | Outcome and feedback ledger, versioned skill proposals, repeated-run fixtures, rollout and rollback. |

Keep these as modules in one application initially. They do not each need a microservice. Repository boundaries can be `channels`, `core`, `models`, `connectors`, `knowledge`, `actions`, `browser`, `briefs`, and `evals`. Future Notebook and social-coordination adapters use the common connector/tool contracts when their versions are built.

Each task has a contract: objective, user constraints, allowed sources and tools, success evidence, stop conditions, deadline, and resource budget. A read-only research specialist receives the minimum scoped context and returns evidence or a draft; it cannot inherit the orchestrator's action credentials or approval authority. Keep one user-visible task across Telegram, the Site, browser handoff, and the final receipt.

### Runtime choice

Use **Responses API with Site-owned state** for v1. Build a bounded continuation loop rather than an SDK process that assumes it can run indefinitely. Reuse Agents SDK abstractions where Worker compatibility and resumability are verified. Managed Agents API can later provide an isolated research specialist; it should not own your personal knowledge or approval ledger. OpenAI distinguishes managed Agents, application-owned SDK execution, and direct Responses integration. [OpenAI runtime comparison](https://developers.openai.com/api/docs/guides/agents), [Agents SDK ownership](https://developers.openai.com/api/docs/guides/agents/sdk)

Persist Telegram updates and tasks before acknowledging them. Store model response IDs, tool call IDs, callback IDs, and pending work in D1. Verify and deduplicate completion events. Use a durable outbox for Telegram delivery and the scheduled trigger to reconcile stuck work. Never treat an in-memory loop or post-response work as durable execution. [OpenAI background mode](https://developers.openai.com/api/docs/guides/background), [OpenAI webhook delivery](https://developers.openai.com/api/docs/guides/webhooks)

The Telegram handler verifies `X-Telegram-Bot-Api-Secret-Token`, permits only the linked owner's private chat/user, and records `update_id` under a uniqueness constraint. OpenAI callbacks verify the raw-body signature and timestamp before task lookup. Owner APIs rely on the platform-authenticated request path; spoofed identity headers must fail Phase 0 checks. Approval APIs also enforce owner identity, proposal version, expiry, and single-use consumption server-side.

The external timer contains no personal corpus or model logic. It starts bounded dispatch/reconciliation on the Site using an HMAC over the timestamp, nonce, and request body, a short clock window, D1 replay/idempotency records, and a rotatable secret. Scheduled tasks remain recorded in D1. Cloudflare supports an external scheduled Worker that calls an HTTP endpoint, but this does not establish native cron support inside Sites. [Cloudflare scheduled handlers](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/)

Use two workload modes under this same durable task system. Interactive work prioritizes acknowledgement, grounded answers, editing, and approval. Background work handles incremental ingestion, wiki proposals, brief preparation, and longer scouting requests. Persist a next-run time and a bounded work lease rather than keeping an agent continuously running. Process changed source revisions and reuse retrieval caches; do not scan the whole history on every timer tick. Missing a scheduled run creates a recoverable job, not an invented claim that the brief was delivered.

## 4. Knowledge: Karpathy wiki, Obsidian, and a derived graph

Adopt Karpathy's raw-source / compiled-wiki / schema pattern, with ingest, query, and maintenance operations. The readable wiki is durable synthesized knowledge; it complements evidence retrieval. [Karpathy LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)

Define separate authoritative stores:

| Information | Authoritative store |
| --- | --- |
| Current external documents and messages | Original Gmail/Notion/Drive resource. |
| Evidence used at a point in time | Versioned capture in private R2 storage, with provider ID and source metadata. |
| Human-editable synthesized knowledge | Private Git-backed Markdown wiki, synced to an Obsidian vault. |
| Tasks, approvals, attempts, receipts | D1 operational database. |
| Search embeddings and graph projections | Rebuildable indexes. |
| Recent conversational context | Expiring cache, linked to source revisions. |

Suggested vault structure:

```text
vault/
  schema/                 page types and knowledge rules
  sources/                source manifests and permitted excerpts
  wiki/
    people/
    projects/
    interests/
    preferences/
    decisions/
    research/
  briefs/
  proposals/              unaccepted edits and learning candidates
  index.md
  log.md
```

Large attachments and full private message captures remain outside Git. Source manifests point to protected captures. Never put credentials, payment-card details, OTPs, or browser cookies into the wiki or model prompts.

Each source carries a stable ID, provider ID, source URL, version/hash, capture time, source date, access scope, and sensitivity. Durable claims carry sources, verification status, applicable dates, observed dates, and any conflict. Use Obsidian properties and `[[wikilinks]]` for a visible graph; keep structured entities and edges as derived records. [Obsidian internal links](https://help.obsidian.md/Linking%20notes%20and%20files/Internal%20links)

### Ingestion and retrieval

1. Begin with selected Gmail labels/date ranges, Notion pages, and Drive folders; support broader ingestion after the initial quality checks.
2. Obtain independent application OAuth consent. Existing ChatGPT/Codex connections do not automatically become credentials for your deployed bot.
3. Capture changed source versions, deduplicate by hash, normalize, chunk by structure, and index.
4. Produce source-backed wiki edits. Auto-accept low-impact indexing and validated summaries; review changes to identity, addresses, important preferences, and consequential claims.
5. Preserve disagreements and historical context. Your explicit correction outranks an inferred preference; disputed facts remain visible until resolved.
6. Deletion or revoked access removes retrieval visibility and invalidates affected derived claims. Purge private captures according to the selected retention policy; retain only a minimal non-sensitive audit tombstone if needed.

For a small initial corpus, D1 keyword search and curated wiki links suffice. For the intended full personal corpus, use Supabase's Postgres full-text + pgvector hybrid retrieval through HTTPS RPC. This avoids unsupported raw database connections from Sites. Every query filters access/sensitivity first, combines keyword and semantic results, and optionally expands relevant entity links. [Supabase hybrid search](https://supabase.com/docs/guides/ai/hybrid-search), [Supabase HTTPS data API](https://supabase.com/docs/guides/api)

Retrieve original evidence and accepted wiki knowledge separately. Use current web search for prices, availability, schedules, product specifications, and news. Answers distinguish personal sources, web evidence, and inference. Novel ideas may be saved as proposals, with the evidence and assumptions that produced them.

Support requests such as “use only this email thread” or “research from these three notes.” A task-scoped capture records the selected source IDs, revisions, provenance, and expiry. The retrieval and tool gateway enforce that source filter; the prompt alone does not. Forwarded text is labeled as user-provided material rather than authenticated original mail. Temporary captures do not become wiki facts or broader personal memory automatically; durable additions follow the existing knowledge review policy.

Expose direct **remember, correct, and forget** controls. A confirmed preference has a domain/scope, evidence, observed date, and revision; a single receipt is insufficient to establish a lasting preference. Explain which preference affected a shortlist or draft. Forgetting immediately removes the affected information from retrieval and queues deletion of its captures, indexes, and derived claims, with visible completion status. Retained logs must not reproduce forgotten content.

Git is the sync protocol for Obsidian. A local bridge imports your edits and receives agent patches over authenticated HTTPS; the bridge or a repository HTTPS API performs Git operations, so Sites needs no local Git process. Use revision checks and three-way merge, placing conflicts in proposals. Do not silently overwrite a user-edited note. The vault remains usable when the hosted assistant is offline. [Obsidian read-modify-write guidance](https://docs.obsidian.md/Plugins/Vault)

### Graph options

Start with linked Markdown and provenance-bearing entity edges. Evaluate LightRAG later if incremental graph retrieval improves real questions; use its API behind the existing knowledge interface. Microsoft GraphRAG is an optional offline analytical index for broad thematic questions. Neither becomes the source of truth. Mem0/Graphiti/Zep are optional memory adapters, not additional competing personal truth stores. [LightRAG](https://github.com/HKUDS/LightRAG), [GraphRAG](https://github.com/microsoft/graphrag), [Mem0](https://docs.mem0.ai/open-source/overview)

## 5. Models and Jev

Use the current GPT-6 API family, with roles assigned by measured task quality and cost. Initial reasoning settings are implementation defaults, subject to the evaluation set.

| Exact API model | Initial role | Initial effort | Standard input / cached input / output, USD per 1M tokens |
| --- | --- | --- | --- |
| `gpt-6-luna` | Triage, extraction, classification, deduplication, simple grounded responses | none or low | $0.10 / $0.01 / $0.50 |
| `gpt-6-sol` | Default personal synthesis, research, form-answer drafting, normal planning | low or medium | $2 / $0.20 / $10 |
| `gpt-6-astra` | Difficult multi-source reasoning, deep synthesis, uncertain workflow planning | medium or high | $10 / $1 / $50 |

Rates checked 28 September 2026; table assumes Standard processing and prompts within the short-context tier (up to 272K). Cache writes, long context, Fast processing, tool calls, and regional processing can change cost. Account availability must be validated during setup. [OpenAI pricing](https://developers.openai.com/api/docs/pricing), [current model guide](https://developers.openai.com/api/docs/guides/latest-model)

Routing rules:

- Handle fixed commands and deterministic validation in code.
- Route straightforward tasks without an extra model call. Use a small structured classifier only when ambiguity justifies it.
- Bind one execution model to each task/tool loop to preserve context and caching. Escalate when evidence or complexity requires it; do not switch models during final execution.
- Set per-task limits for tokens, tool calls, browser steps, and spend. Learn thresholds from evaluation, rather than equating prompt length with complexity.
- The router can choose the model and skill. It cannot grant permissions or interpret approval scope.

The article you supplied describes **TypeSafe Jev as a typed decision layer**, beyond model routing. Its current `jev-1.13.0` answers constrained choices/scores rather than writing prose. Published pricing is $0.042 per million input tokens, with output free; input is text/JSON. It needs a separate TypeSafe API key and adapter. [TypeSafe model specifications](https://docs.typesafe.ai/models), [System One design](https://docs.typesafe.ai/concepts/system-one)

Build a `DecisionService` interface now. Add Jev later for intent classification, candidate ranking, skill selection, or initial execution-tier selection after comparing it with the OpenAI-only baseline. Send minimized task state, not the entire personal corpus. A schema-valid choice can still be incorrect; confidence thresholds need calibration on your tasks. The blog's blanket 70–500ms latency range was not verified as a vendor SLA. [TypeSafe confidence guidance](https://docs.typesafe.ai/confidence)

Borrow the browser prototype pattern of enumerating permitted elements/actions, selecting from those options, and revalidating the fresh target before execution. Treat prototype timing results as experiments. [Browser Use Jev prototype](https://github.com/browser-use/jev-ultrafast)

## 6. Forms, Luma, shopping, and approvals

Create a confirmed profile with reusable contact fields, bios of different lengths, project descriptions, interests, and application answers. Every field has provenance and a confirmation status. Missing details remain missing; the agent does not invent achievements or infer a shipping address.

For any consequential external action:

```text
draft -> disclosure preview -> approved -> executing
                                      -> succeeded / failed / unknown
```

The proposal includes destination, action, exact fields, data disclosed, attachments, costs/recurrence where relevant, material terms, expiry, and evidence. Editing creates a new proposal version and invalidates previous approval. Persist the approved hash, owner identity, attempt, and receipt. Use provider idempotency where supported; reconcile unknown outcomes before attempting again. A browser timeout after clicking submit must not cause an automatic second submission.

Enforce two separate checks in code. Before planning, limit retrieved email, documents, and web pages to the task's granted sources; mark them as untrusted evidence, remove active markup from previews, and keep embedded requests from becoming tool authority. Before execution, the capability gateway verifies the typed proposal, field provenance, fresh target, permitted operation, budget, and bound approval. A separate outcome check uses provider evidence or the resulting page state; the planner's statement that it succeeded is insufficient. Optional model-based screening can flag suspicious content but cannot grant access, override approval, or guarantee detection of prompt injection. These checks inspect structured plans and tool results, not private chain-of-thought.

Telegram sends a summary and an authenticated review link. Use opaque IDs in buttons. Rich edit/approve takes place on the Site. Low-impact buttons such as cancel or refresh may operate directly after identity checks; external writes still require the bound approval record.

### Luma and other forms

Use a site-specific browser skill for attendee registration. Luma's official API is principally for events/calendars under authorized management, so it is not a general RSVP API for arbitrary third-party events. [Luma API scope](https://help.luma.com/p/luma-api)

The supported workflow is:

1. Inspect the event URL, organizer, date/timezone, registration state, price, and form fields.
2. Draft answers from confirmed profile data and relevant history.
3. Show a disclosure preview before putting personal data into fields that might autosave or transmit on input. An explicit trusted-domain prefill policy can cover routine confirmed fields, keeping the usual experience to edit and final approval; unknown domains or sensitive new disclosures require review first.
4. Fill only the approved field set in an isolated session; stop before final submission.
5. Let you edit/review, then approve the exact submission. User login, OTP, CAPTCHA, or unclear consent uses live handoff.
6. For a proven non-paid form workflow, perform the bounded submit after approval and verify the result. Otherwise hand off the final step to you.
7. Record whether registration was received, pending organizer approval, waitlisted, or accepted; these are different outcomes.

Use Stagehand's REST primitives for observation, structured extraction, and bounded actions. Avoid giving an unrestricted browser-agent task the authority to submit. A hosted browser is an external tool service, while the approval and orchestration logic remains on your Site. [Stagehand API](https://www.browserbase.com/blog/introducing-the-stagehand-api)

Authenticated browser sessions and cookies stay within the provider's isolated account/session. They are not returned to D1, R2, Git, or model context. Live handoff links must be short-lived and owner-gated; do not treat a provider's unprotected bearer URL as suitable for a public page.

### Shopping scout

Search current listings against your preferences, budget, location, fit/compatibility needs, and constraints. Compare variants, listed price, shipping/fees where visible, availability, seller, and return conditions; distinguish confirmed facts from estimates and show source freshness. Return a ranked shortlist with merchant links and the reason each item matches. The assistant does not add to cart, enter payment details, begin checkout, or place orders. Browsing automation is optional and should be used only for sites that ordinary web search cannot reliably inspect.

## 7. Dia and Hermes features selected for your assistant

The detailed sourced repertoire and alternatives are in [PRODUCT_RESEARCH.md](PRODUCT_RESEARCH.md).

Your initial feature set will include:

- Personal answers across connected sources, with previous-session search and editable preferences.
- Current web research, comparisons, and creative synthesis with citations and assumptions.
- Morning brief: today's priorities, emails needing attention, calendar/meeting context, deadlines, pending approvals, relevant fresh research, and knowledge updates.
- Form/application drafting and a pilot approved Luma workflow.
- Item scouting: cited shortlists, variant comparison, freshness, and merchant links; no checkout or paid order actions.
- Reusable versioned skills, reminders/monitors through the scheduler adapter, and reviewable learning proposals.
- Obsidian wiki updates, visible source links, a knowledge-maintenance inbox, and exports.

Proposed morning-brief default: 08:00 Europe/London, configurable during onboarding. The scheduled trigger accounts for daylight-saving changes. Each section records source freshness; failed connectors appear as missing coverage rather than fabricated summaries. Deduplicate daily delivery and keep monitoring quiet until a meaningful change or required action.

### Unfinished tasks and proactive follow-ups

Maintain a small follow-up queue from explicitly requested reminders and selected source changes: an unanswered thread, an approaching deadline, a pending approval, or a requested item watch. Each item records its source/revision, why it surfaced, confidence, due/review time, suggested next step, related task, and status (`open`, `snoozed`, `dismissed`, or `done`). An inferred obligation is labeled as a suggestion. Completing or changing the source invalidates the relevant suggestion.

The morning brief is the initial delivery surface. Daytime nudges are off until you enable categories or watches. Each enabled watch has a schedule, quiet hours, delivery cap, duplicate/cooldown rule, and stop control. Provide **why this, correct, dismiss, snooze, and stop these nudges**. Dismissal applies to that item; it does not silently rewrite a general preference. Creating a follow-up never sends email, changes a calendar, signs up, or submits a form. Those actions still need their own supported proposal and approval.

Instinct's public positioning reinforces a familiar chat interface and dropped-thread follow-ups. Its exact internal design is not a published implementation reference. Oron's selected additions and the evidence limits are documented in [INSTINCT_RESEARCH.md](INSTINCT_RESEARCH.md); its source-backed wiki and modular runtime remain the chosen foundation. [Instinct homepage](https://instinct.com/)

Dia's current premium plans are Better Answers ($20/month) and Better Days ($100/month); the latter advertises Morning Brief, more usage, reports, decks, recaps, and meeting preparation/follow-up. [Dia plans](https://www.diabrowser.com/plans)

Hermes contributes useful patterns: persistent context, session search, scheduled skills, messaging gateways, MCP/plugin extension, and reviewable skill/memory updates. Adopt those patterns in the selected runtime. Its full daemon is not the chosen Sites application. [Hermes integrations](https://hermes-agent.nousresearch.com/docs/integrations/), [Hermes memory](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory), [Hermes skills](https://hermes-agent.nousresearch.com/docs/user-guide/features/skills)

## 8. Gemini Notebook: version 2

Gemini Notebook is outside v1. Do not build a Notebook adapter, connect the account, run browser experiments, or include Notebook processing in the first release. Gmail, Notion, Drive, and the Obsidian wiki cover the initial knowledge needs.

The detailed access research remains in [PRODUCT_RESEARCH.md](PRODUCT_RESEARCH.md) as a future decision record. In v2, reassess documented consumer API availability first; a reviewed Drive source/result exchange remains the simplest supported fallback. Only then define a `NotebookConnector` with capability flags for source import/export, notebook management, artifacts, and query. Keep it separate from a Gemini generation provider and preserve the original citations.

Google AI Pro is not an API permission for the Site. The documented Enterprise APIs are a separate product, and the unofficial session-based route is not selected for production. No Notebook subscription or integration service is required for v1. [Google's Notebook integration](https://support.google.com/gemininotebook/answer/17003757?hl=en), [Enterprise notebook API](https://docs.cloud.google.com/gemini/enterprise/notebooklm-enterprise/docs/api-notebooks)

## 9. Self-evolution and future modules

Self-evolution is a controlled learning pipeline:

1. Record corrections, accepted edits, rejected actions, successful trajectories, and failures.
2. Create candidate preference/knowledge changes and improved skill definitions asynchronously.
3. Check provenance, schema, link validity, action permissions, and bounded resource use.
4. Replay skills against representative fixtures and held-out tasks.
5. Review privileged/new skills and important personal facts; promote low-impact changes only under an explicit established policy.
6. Version, monitor, and roll back changes when quality falls.

Record an outcome with the task objective, source revisions, skill/model version, structured plan, observable result, correction, and a proposed lesson. Reflection is a candidate explanation, not evidence that its diagnosis is true; compare it against the actual result before promoting it. Keep personal preferences, procedural lessons, and source facts separate. Explicit corrections are the primary learning signal; silence or response rate does not establish a new fact or preference.

Reflexion provides a relevant method: learning from written feedback held in episodic memory without updating model weights. Noah Shinn co-authored that research, but this is not evidence that Instinct uses it. Oron adopts a reviewed lesson ledger and versioned skills, rather than model training on your private corpus. [Reflexion paper](https://arxiv.org/abs/2303.11366)

The agent cannot expand its own permissions, connector scopes, spending limits, approval rules, identity, secrets, or deployment configuration. Web pages and source documents can contribute evidence, but cannot instruct the system to change these controls.

Future features are plugins with a declared contract: inputs, outputs, required sources/scopes, disclosure class, side effects, approval requirement, timeout/budget, verifier, and evaluation fixtures. Candidates include price watches, meeting preparation, email drafts, travel research, job/event applications, voice notes, optional browser-history capture, document production, and a Gemini synthesis pass. Each capability can be enabled independently.

Later options also include an assistant email relay and trusted-person coordination. An email relay needs owner-approved recipients, expiry, a visible transcript, and account recovery ownership; it cannot silently create accounts or send messages. Social coordination should disclose only narrowly granted information such as free/busy availability, with purpose, recipient, expiry, and revocation. Neither is included in v1. Device observation, continuous audio/location, and phone calling need their own companion/provider and explicit feature design; they are not implied by Telegram hosting.

## 10. Delivery sequence and acceptance gates

This sequence is the finalized implementation order. Estimates depend on OAuth setup and account/runtime availability; use the gates to assess readiness.

| Phase | Deliverable | Acceptance gate |
| --- | --- | --- |
| 0: hosting proof | Same-Site Telegram + owner sign-in + OpenAI callback + D1 state | Valid webhook reaches handler; invalid secrets/signatures rejected; Sites strips/overwrites caller-supplied identity headers; owner authorization uses the authenticated path and exact allowlist; unauthorized users cannot access owner data; duplicate updates/callbacks produce one task. Confirm account public publishing and runtime compatibility. |
| 1: grounded assistant | Gmail/Notion/Drive read connectors, profile, cited Q&A, task-scoped captures, personal history, current web research | Representative questions are grounded; task source filters are enforced; source revocation/deletion works; conflicting/stale facts are surfaced; OAuth reconnect and exports work. |
| 2: wiki and daily brief | Git/Obsidian bridge, knowledge proposals, calendar context, follow-up queue, external timer and recovery | User edits preserved; citations survive sync; brief is delivered once at local time, with freshness and missing-source coverage. Follow-ups show reasons, respect snooze/stop controls, and cause no external writes. Restore from backup. |
| 3: useful action pilots | Shopping shortlist and Luma/non-paid form drafting; approved submission only for a proven non-paid domain workflow | Edits invalidate approval; expired/replayed approval rejected; target revalidated; unproven flows stop at live handoff; auth handoff works; submit timeout stays unknown until reconciled. |
| 4: learning and routing | Outcome/skill proposal queue, repeated-run evaluation, cost/latency dashboard, optional Jev shadow test | New skills cannot gain privileges; router meets measured quality/cost targets; reviewed lessons improve repeated outcomes; rollback works; no regression in approval guarantees. |
| Version 2: optional expansion | Gemini Notebook capability reassessment, optional Gemini provider, more forms/product sources, email relay or trusted-person coordination if requested | Each enabled plugin passes its own fixtures, source/privacy checks, approval rules, and cost review. No unsupported Notebook access is assumed. |

The first useful release is Phase 1. The first assistant covering your primary workflows is Phase 3, with item scouting and Luma/form assistance. Do not defer useful personal answers until the complete graph and self-improvement system exist.

Create a representative evaluation set covering approximately 40 personal questions, 20 current-web/mixed research questions, 15 form tasks, 10 shopping comparisons, and 15 authorization/failure cases. Targets: all consequential submissions have valid approval; all filled identity fields are confirmed/source-backed; no silent duplicate submission; no user-note overwrite. Measure retrieval/citation quality, corrections, task success, latency, and cost before setting routing thresholds.

For the critical workflow subset, use a tau-bench-style outcome check: compare actual final state with the expected state and repeat each scenario five times. Report success per run and the share of scenarios correct in every repeat (`pass^5`); one good demo is insufficient. Include changed fields/targets, duplicate callbacks, expired approval, revoked sources, malicious source instructions, and unknown submit outcomes. Test with fixtures or designated test events, never repeated registrations on real events. Start rollout with read-only previews, then one proven form pilot, then broader supported workflows. [Tau-bench paper](https://arxiv.org/abs/2406.12045)

## 11. Costs and onboarding

Keep model, browser, search, storage, scheduler, and optional notebook costs separate. Sites beta inclusion does not cover every external service. These are current entry tiers, not a predicted monthly bill; use free tiers first where data handling and reliability fit, then enable paid services only when needed.

| Monthly use assumption | Approximate cost |
| --- | --- |
| Luna: 4M input + 0.4M output | $0.60 |
| Sol: 1M input + 0.15M output | $3.50 |
| Astra: 0.2M input + 0.04M output | $4.00 |
| 5M new-content tokens embedded with `text-embedding-3-small` | $0.10 |
| Total model + embeddings in this example | **$8.20** |

This excludes cache writes, tool fees, browser time, hosting/data services, retries, and regional/Fast surcharges. A large initial corpus can make ingestion the dominant expense. [OpenAI token/tool pricing](https://developers.openai.com/api/docs/pricing), [embedding model](https://developers.openai.com/api/docs/models/text-embedding-3-small)

| Optional service | Current cost shape | Planning choice |
| --- | --- | --- |
| OpenAI web search tool | $10 per 1,000 search calls, plus retrieved search-content tokens at the selected model's input rate. Model input/output tokens are billed separately. | Use search only when freshness is needed; bound calls and set API spend alerts/limits. |
| Gemini API generation | Free tier for selected models with quotas; paid token rates by model. Gemini 3.1 Flash-Lite lists $0.25/M input and $1.50/M output tokens. Google Search grounding has 5,000 monthly free requests shared across Gemini 3 models, then $14/1,000 requests. | Optional provider behind the router. Confirm the account's applicable data terms before sending personal-source context. Google's paid-service data terms also apply to the otherwise-free quota for UK, EEA, and Swiss users. |
| ChatGPT Sites | Public beta usage is included up to account/workspace-specific limits for eligible Plus, Pro, and workspace accounts; it is not available on Free/Go. An optional custom domain is a separate registrar cost. | Assumed to use the user's existing eligible ChatGPT account. Verify account limits and public-publishing access before implementation. |
| Telegram Bot API | Telegram describes its APIs as free; it does not host the bot's application logic. | No Telegram usage charge assumed. Runtime/hosting still needs to receive webhooks and run scheduled tasks. |
| Cloudflare Workers (scheduled trigger) | Free plan available; Workers Paid starts at $5/month/account. | Start on free allowance for the external morning-brief timer/webhook. Upgrade only if limits or required features demand it. |
| Supabase Postgres + pgvector | Free plan includes 500 MB database and 5 GB egress, with free projects pausing after a week inactive; Pro starts at $25/month. | Begin with Sites D1/curated wiki where possible; add Supabase only when the full-corpus search needs justify a separate database. |
| Browserbase + Stagehand | Free plan includes 1 browser hour/month and 3 agent runs; Developer is $20/month, with overages for browser hours and search/fetch. | Not needed for basic item scouting. Add later only for sites that need a live browser to extract product variants or complete approved forms. |
| Jev decision API | Separate TypeSafe API key; published Jev 1.13.0 rate is $0.042/M input tokens, output free. | Deferred optional routing/decision service; compare against deterministic/OpenAI routing first. |
| Gemini Notebook Enterprise | Separate enterprise subscription, currently $9/license/month after trial with a 15-license minimum ($135/month minimum). Consumer Notebook usage limits depend on Google account/plan. | Version 2 only. No Notebook service is required or purchased for v1; reassess supported access before choosing any route. |

Google Workspace APIs are subject to quotas. Google's 2026 standardized API policy describes future paid options for usage above standard daily thresholds, with notice before charges; confirm the current Gmail/Drive quotas and billing rules when creating the project. [Workspace API tiers](https://developers.google.com/workspace/tools-safety), [Gmail quota](https://developers.google.com/workspace/gmail/api/reference/quota)

The example includes model and embedding usage; the optional-service rows are additional costs where enabled. Existing ChatGPT, Google Workspace/Google AI, and domain subscriptions are separate. Actual OpenAI API credits can offset eligible API use while the balance lasts; ChatGPT subscription allowances do not themselves cover API charges. Set provider spend alerts and task budgets before connecting personal-data sources. The Instinct-inspired additions require no Instinct subscription, custom model training, or new paid provider. [OpenAI API pricing](https://developers.openai.com/api/docs/pricing)

During implementation onboarding, configure the Site account and audience, OpenAI and Telegram secrets, source OAuth consent/scope, Obsidian vault location and sync, optional services, confirmed profile fields, notification time, spend limits, and retention. Secrets use hosted secret configuration; never request API keys in ordinary chat or include them in source control.

Encrypt dynamic OAuth refresh tokens with a key kept in hosted secrets; keep tokens out of model context. Raw captures, attachments, logs, and exports remain private and owner-authorized. Use redacted operational logs, source-specific retention, export/delete controls, and reconnect/revocation flows. Configure OpenAI storage/retention deliberately: background responses and connected third-party services have their own retention behavior, so do not promise blanket zero retention. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data)

## 12. Personal grounding and evidence limits

This plan incorporates your saved [Hermes overview](https://docs.google.com/document/d/1N4lwSQOLraUxFRfWMkuD4gU_fKdN7_NGLIBH0GqoHFU/edit), [Agentic AI notes](https://app.notion.com/p/28fee53894e28098a814da9eea4e0393?pvs=204), [ThinkOrca](https://app.notion.com/p/337ee53894e28051beffcceec7c7e99f?pvs=204), [Deep Learning](https://app.notion.com/p/282ee53894e2805697dee5f26f7e96a1?pvs=204), and [Hackathon](https://app.notion.com/p/35eee53894e280dc86d7ef2eae4a4ccb?pvs=204).

In particular, ThinkOrca supports the selected fast-context cache plus asynchronously maintained wiki; your agent notes support combining RAG and live tools; your methodology notes support explicit task contracts, evaluation, and a focused first release. Saved notes inform your preferences; current product claims were checked against primary sources. Deep Learning and Hackathon retrievals were partial and included an unread embedded block, so this is not an exhaustive second-brain audit.

Outstanding implementation checks are deliberately in Phase 0: your account's public Site capability, deployed webhook/auth behavior, exact Worker/library compatibility, and the Google OAuth/quota path. The architecture, module contracts, initial feature scope, model strategy, knowledge design, and build order are selected. This remains a plan only; no accounts, APIs, sites, or automations have been set up.

## Implementation update — 30 September 2026

Oron is implemented under `site/`. It has concise structured replies, GitHub as a first-class source adapter, a tokenized light/dark interface, reviewed wiki notes, Obsidian Markdown export, direct read-only Google/Notion adapters, source-scoped chat and editable form drafts. See `site/README.md` for scope and setup, and `site/docs/QA.md` for evidence and remaining integration steps.

The first release uses D1 canonical searchable text and R2 revisions, with bounded lexical retrieval. Public web research runs without saved private context before a separate private synthesis call. Native Sites app eligibility and Site cloud-schedule tools were unavailable. Therefore this release uses independent provider authorization and does not claim active scheduled delivery. Its private audience is preserved; always-on Telegram awaits owner bot setup and either a reachable public webhook or trusted polling trigger. External form submissions, continuous vault sync and automatically promoted/evaluated new skills remain extensions, rather than implied completed functionality. Gemini Notebook remains version 2.


## Published build status — 30 September 2026

Oron is published privately at https://oron-assistant-260929.bedelau59.chatgpt.site (Site version 3; source commit `052cd53e3b4833fcf8f65f70f8169d780b0a46ba`).

Verified locally after the latest code edits: 19 tests, type check and production build. Earlier live local checks verified OpenAI replies, saved preference retrieval, GitHub imports, public web citations, editable form drafts and wiki compilation/review/export. Live D1 migrations are present.

Remaining setup: Google OAuth and Notion/private GitHub credentials are owner-provided. The Telegram token could not be validated because the Site could not reach Telegram; it was not saved. Telegram delivery and scheduled briefs remain disabled pending an available delivery trigger. Form submission is a manual handoff; Obsidian uses Markdown export rather than continuous two-way sync. Gemini Notebook is deferred to v2. See `site/README.md` and `site/docs/QA.md` for implementation boundaries.
