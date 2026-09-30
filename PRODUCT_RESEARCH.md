# Product repertoire and implementation choices

Checked **28 September 2026** using official product documentation, release notes, and project repositories. Features and prices may change; vendor claims are distinguished from measured results.

**29 September update:** the separate [Instinct research](INSTINCT_RESEARCH.md) adds product inspiration and evaluation methods to the plan. Gemini Notebook is deferred to version 2; its research below remains a future decision record.

## Dia: current paid plans and useful capabilities

| Plan | Advertised price | Paid capabilities |
| --- | --- | --- |
| Better Answers | $20/month | Contextual chat across tools, browser tabs, and documents; ask about the current page. |
| Better Days | $100/month | Above features, 6x tasks/chats, daily Morning Brief, reports/decks/recaps, meeting preparation and follow-up. |

The current pricing page also describes a 14-day Better Days trial, effort-based usage measured in Tasks, and optional $20 credit top-ups. Rollout/account/platform exceptions apply; these are advertised plan terms, not a statement about your account. [Dia plans](https://www.diabrowser.com/plans)

Its relevant repertoire includes connected-tool answers, Gmail drafting/search, calendar actions, web-form filling, reusable skills, meeting context, and browser-context retrieval. Recent releases add history/session/artifact search, Figma, broader Microsoft context, and richer attachment/transcript retrieval. The September 24 release places persistent Memory in retirement in favor of richer on-demand tools. Copy its contextual experience while keeping your own transparent, durable knowledge layer. [Dia release notes](https://www.diabrowser.com/changelog/mac)

Selected adaptations: source-aware answers, history search, morning brief, meeting preparation, editable drafts, reusable skills, and visible progress/cancel controls. Browser-history ingestion is optional and requires a separate capture adapter; Telegram cannot see your tabs by itself.

## Hermes Agent: capabilities and deployment distinction

Hermes Agent by Nous Research is an MIT-licensed agent framework. It is different from a Hermes-named language model. Its software is open source; inference and external tools still incur their own costs. [Repository](https://github.com/NousResearch/hermes-agent), [license](https://github.com/NousResearch/hermes-agent/blob/main/LICENSE)

| Capability | Relevant implementation lesson |
| --- | --- |
| Messaging gateways and OpenAI-compatible interfaces | Keep Telegram and future channels separate from assistant logic. |
| MCP and plugins | Add tools through explicit contracts and tool filtering. |
| Persistent personal context and session search | Combine compact recent context with evidence retrieval. |
| Skill creation/refinement | Turn repeat successful workflows into versioned skills. |
| Scheduled work and delivery | Implement a morning-brief skill plus a schedule and delivery policy. |
| Browser/web tools | Keep execution scoped and independently approval-controlled. |

Hermes documents OpenAI support, multiple messaging platforms, MCP integration, and plugin extension. A full Hermes runtime is a self-hosted process rather than a native Sites deployment. [Integrations](https://hermes-agent.nousresearch.com/docs/integrations/)

Its memory system includes bounded personal/context files and historical session search. Human review can be configured for memory persistence; this is useful for preference changes. Your canonical wiki should remain external to any one runtime. [Memory documentation](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory)

Its skills system can produce reusable procedural knowledge and stage writes for approval. Use that reviewable learning pattern with regression fixtures and rollback. A personalized morning brief is a configured workflow, not a promise that every Hermes installation has a complete inbox/calendar briefing automatically. [Skills documentation](https://hermes-agent.nousresearch.com/docs/user-guide/features/skills)

Browser options include managed providers and local/remote browser arrangements. Authentication/session access still needs deliberate setup; a browser tool does not by itself guarantee correct form completion or accurate product listings. [Tool documentation](https://hermes-agent.nousresearch.com/docs/user-guide/features/tools)

## Jev: findings from the supplied article

The [article you supplied](https://aiprofitboardroom.com/blog/jev-architecture/) was used as a research lead. The verified technical model is TypeSafe's typed System One decision API: state plus atomic questions, with structured choices/scores and confidence. It is not a prose-writing model or an OpenAI-compatible endpoint. [API](https://docs.typesafe.ai/api), [System One](https://docs.typesafe.ai/concepts/system-one)

Jev can support closed decisions such as candidate selection, skill choice, ambiguity checks, or model-tier routing. Code still defines permitted actions and enforces permissions. Schema compliance prevents invented output options; it does not prevent choosing an incorrect allowed option. [Confidence](https://docs.typesafe.ai/confidence)

The recommended adoption sequence is a deterministic/OpenAI-only baseline, then a shadow comparison on real tasks. Do not add a Jev network call to every easy request. Pin its version after calibration and minimize the personal data sent to it.

The blog's 70–500ms latency claim was not verified as a general vendor guarantee. Published browser prototypes have narrow, self-reported timing results rather than independent broad reliability evidence. Their useful contribution is the bounded element/action-table architecture and code revalidation before execution. [Browser prototype](https://github.com/browser-use/jev-ultrafast), [voice-browser prototype](https://github.com/moritzkremb/jev-voice-browser)

Open-source routers are separate projects, not the Jev model itself. The Pinutss router offers local heuristic routing with optional Jev judging; the dirien proxy targets coding-agent protocols and preserves session/model coherence. Borrow their patterns rather than deploying either as the whole assistant. [Model router](https://github.com/Pinutss/jev-model-router), [coding-agent router](https://github.com/dirien/jev-router)

## Open-source / managed alternatives

| Tool or approach | Adopt now? | Reason |
| --- | --- | --- |
| Karpathy LLM Wiki | Yes, as a design pattern | Portable, readable knowledge with sources and maintenance rules. |
| Obsidian + private Git sync | Yes | Human editing, links, revision history, conflict handling. |
| Supabase Postgres + pgvector | For full corpus retrieval | Hybrid search and scoped SQL through HTTPS. |
| Browserbase + Stagehand REST | For supported form pilots | Small observation/extraction/action primitives and hosted sessions. |
| Hermes | Reference/reuse selected patterns | Broad gateway, scheduling, memory, and skills; full runtime needs a different hosting shape. |
| LightRAG | Later benchmark | Incremental graph retrieval behind a replaceable API. |
| Microsoft GraphRAG | Later analytical option | Relationship/global-summary queries; additional indexing cost and complexity. |
| Mem0 / Graphiti / Zep | Optional | Derivative episodic/context memory, avoiding another competing source of truth. |
| QMD | Optional local adapter | Useful local vault retrieval; requires a local execution component. |
| OpenClaw | Reference/experiment | Broad personal-agent runtime; privileged tools must still be isolated and gated. |
| LangGraph | Alternative orchestration | Durable state and interrupts, useful if runtime needs outgrow the selected Site loop. |
| n8n | Optional scheduling/integration adapter | Commodity automation; never the authority for approving transactions. |
| Managed OpenAI Agents API | Later research specialist | Long-running managed harness; keep personal secrets and canonical state outside its sessions. |

Primary references: [Karpathy wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f), [Supabase hybrid search](https://supabase.com/docs/guides/ai/hybrid-search), [Stagehand](https://github.com/browserbase/stagehand), [LightRAG](https://github.com/HKUDS/LightRAG), [GraphRAG dataflow](https://microsoft.github.io/graphrag/index/default_dataflow/), [Mem0](https://docs.mem0.ai/open-source/overview), [Zep](https://help.getzep.com/overview), [QMD](https://github.com/tobi/qmd), [OpenClaw](https://github.com/openclaw/openclaw), [LangGraph](https://docs.langchain.com/oss/python/langgraph/interrupts), [n8n](https://docs.n8n.io/), [managed Agents](https://developers.openai.com/api/docs/guides/agents-api/overview).

## Instinct: product inspiration and evidence limits

The detailed source assessment and implementation decisions are in [INSTINCT_RESEARCH.md](INSTINCT_RESEARCH.md). Instinct's public positioning supports text/call interaction, connected personal context, and dropped-thread follow-ups. Oron adopts a source-linked follow-up queue, task-scoped context, explicit memory corrections, and independent policy/outcome checks. Its exact backend is not publicly reproducible from the materials located; generated interview transcripts are treated as uncertain leads. [Instinct homepage](https://instinct.com/)

Reflexion and tau-bench, both co-authored by Noah Shinn, independently support written-feedback learning and repeated outcome-based evaluation. They do not establish Instinct's implementation. Oron uses reviewed procedural lessons and repeated critical-workflow fixtures. [Reflexion](https://arxiv.org/abs/2303.11366), [Tau-bench](https://arxiv.org/abs/2406.12045)

## Gemini Notebook and Gemini API: version 2 decision record

**No Gemini Notebook connection is included in v1.** The following records the earlier research for reassessment when version 2 is planned; it does not authorize account connection or an unofficial access experiment.

Treat Notebook access, Gemini app access, and model generation as separate integrations. Google AI Pro raises consumer Notebook usage limits (currently four times standard limits), but does not provide a documented API credential or OAuth scope for an external assistant. Google's native Notebook/Gemini integration is useful in the two Google interfaces; it does not expose the Notebook to the separate Site-hosted agent. The standalone Enterprise notebook product is advertised at $9 per license/month after a 30-day trial, with a 15-license minimum ($135/month). [Gemini Notebook limits](https://support.google.com/gemininotebook/answer/17670842?hl=en), [Native Notebook integration](https://support.google.com/gemininotebook/answer/17003757?hl=en), [Enterprise pricing](https://cloud.google.com/gemini-enterprise/gemini-notebook)

| Access route | What it provides | Assessment |
| --- | --- | --- |
| Drive + exported Notes (supported consumer route) | Agent reads original Drive documents directly. Notebook can import Drive docs/slides and sync updates when opened. Notebook notes can be exported to a new Doc/Sheet for the agent to read; edits to that export do not flow back into the Notebook. | Recommended: keep Drive/Obsidian canonical; use Notebook as an optional synthesis surface with a human-mediated handoff. [Drive import](https://support.google.com/gemininotebook/answer/16215270?hl=en), [Note export](https://support.google.com/gemininotebook/answer/16262519?hl=en) |
| Google AI Pro + Gemini app | Lets the owner view/edit/chat with owned Notebooks in the Gemini and Notebook apps; changes sync between Google's interfaces. | Not a machine-to-machine permission for the owner's ChatGPT Site or Gemini Developer API. |
| `teng-lin/notebooklm-py` (unofficial) | Python, REST, CLI and preview MCP wrapper; claims list/read/manage notebooks and sources, ask questions, save notes, and generate/export artifacts. Its remote MCP docs mention connecting to ChatGPT's developer-mode connector. | Feasible as an experiment, not a supported integration. Uses undocumented Web `batchexecute` calls or an Android private service and browser/session credentials. ChatGPT Pro's Developer Mode supports custom MCP read/fetch; full write actions are limited to Business/Enterprise/Edu. That connector attaches to ChatGPT's chat surface, not the custom Site/Telegram runtime; the Site would need a separate hosted bridge/client. [Repository](https://github.com/teng-lin/notebooklm-py), [MCP guide](https://github.com/teng-lin/notebooklm-py/blob/main/docs/mcp-guide.md), [ChatGPT MCP availability](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt) |
| Playwright/browser automation | Drives the signed-in Notebook interface to inspect, query, or edit through visible controls. | Possible but brittle, dependent on a live Google login and UI changes; still automated access, not a stable API. Keep attended/local only if tested. |
| Gemini Notebook Enterprise APIs (Preview) | Official Cloud APIs to create/retrieve/list/share notebooks and add/retrieve/delete sources. | A distinct paid enterprise product and Cloud project, not unlocked by Google AI Pro. The public Notebook API pages document notebook/source management, not a consumer Notebook API or direct consumer chat endpoint. Standalone licensing is advertised at $9/license/month with 15-license minimum ($135/month). [Notebook API](https://docs.cloud.google.com/gemini/enterprise/notebooklm-enterprise/docs/api-notebooks), [Source API](https://docs.cloud.google.com/gemini/enterprise/notebooklm-enterprise/docs/api-notebooks-sources), [Enterprise pricing](https://cloud.google.com/gemini-enterprise/gemini-notebook) |

The unofficial route deserves an explicit security boundary: the project warns that its internal APIs are undocumented, may change or rate-limit, and that stored Google cookies can impersonate the account. Google's Terms restrict some reverse engineering and automated access, so compatibility with this method is not guaranteed. Do not store its cookie/master token in the Site's D1/R2 or model context. If ever explored, use a separate local companion, a non-sensitive test notebook, and read-only operations first; preserve Drive/Obsidian as the source of truth. Avoid public-sharing a personal Notebook as an integration shortcut: Google says viewers may still access the Notebook's sources and artifacts. [Project security notes](https://github.com/teng-lin/notebooklm-py/security), [Google Terms](https://policies.google.com/terms/embedded?hl=en-GB), [Notebook sharing](https://support.google.com/gemininotebook/answer/16206563?hl=en-IE)

The Gemini Developer API itself can be used on a free tier for selected models and quotas. Current paid rates vary by model; Gemini 3.1 Flash-Lite lists $0.25 per million input tokens and $1.50 per million output tokens. Gemini 3 Search grounding includes 5,000 monthly requests shared across Gemini 3 models, then lists $14 per 1,000 search queries. The standard pricing table warns that unpaid-tier content may be used to improve products; Google's terms say UK, EEA, and Swiss users receive the paid-service data protections even on free quota. Because this assistant may send personal history as context, confirm the terms that apply to your account and region before enabling the provider. A Gemini API key still does not authorize access to the consumer Notebook library. [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing), [Gemini API data terms](https://ai.google.dev/gemini-api/terms)

A Gemini model provider can be added independently and use the assistant's retrieved evidence. A Gemini API key does not itself authorize access to your personal notebook library. No direct consumer Notebook API was found; manual source/result exchange is a supported fallback to reassess in v2. No Notebook connector is selected for v1.

## Other external cost checks

| Service | Cost implication for this design |
| --- | --- |
| ChatGPT Sites | Public beta usage is included within account/workspace-specific limits. Eligibility, limits, and public publishing vary by plan/workspace. A custom domain is an optional registrar cost. |
| Telegram | Telegram says its APIs are free; it does not provide the runtime that handles bot updates or scheduled work. |
| Cloudflare Workers | Optional for the external morning-brief trigger; free plan is available, paid Workers starts at $5/month/account. |
| Supabase | Optional full-corpus vector store; free tier has 500 MB DB/5 GB egress and pauses after a week inactive; Pro starts at $25/month. |
| Browserbase | Not needed for ordinary item scouting; free tier includes 1 browser hour and 3 agent runs, Developer is $20/month before overages. |
| Google Workspace APIs | Standard Gmail/Drive use currently has no additional API charge under published daily thresholds. Google says future over-threshold billing will be announced with at least 90 days' notice; check current project quotas before launch. |
| OpenAI web search | $10 per 1,000 calls plus retrieved search-content tokens at the selected model's input rate, in addition to model tokens. |
| OpenAI and Jev | OpenAI API use is metered separately from ChatGPT subscriptions; Jev is an optional separate TypeSafe API key and currently lists $0.042 per million input tokens for Jev 1.13.0. |

Sources: [Sites account-specific beta limits](https://help.openai.com/en/articles/20001339-creating-and-managing-chatgpt-sites), [Telegram APIs](https://core.telegram.org/), [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Supabase pricing](https://supabase.com/pricing), [Browserbase pricing](https://www.browserbase.com/pricing), [Google Workspace API quota policy](https://developers.google.com/workspace/tools-safety), [Drive API limits and pricing](https://developers.google.com/workspace/drive/api/guides/limits), [Jev models](https://docs.typesafe.ai/models), [OpenAI API pricing](https://developers.openai.com/api/docs/pricing), [OpenAI web-search pricing](https://developers.openai.com/api/docs/guides/tools-web-search)

## Decisions that remain implementation checks

- Live Sites webhook routing, owner authentication, identity-header protection, account public-publishing availability, and runtime/library compatibility.
- Source OAuth scope and refresh-token lifecycle for the independent deployed app.
- Current hosting and API pricing/limits when implementation begins, because beta caps and vendor quotas can change.
- Version 2 only: supported consumer Notebook API availability if it changes, or Enterprise capability/entitlement if that route is later selected.
- Real latency, cost, and quality benchmarks before enabling Jev or a more elaborate graph index.
