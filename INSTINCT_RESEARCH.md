# Instinct research and decisions for Oron

Checked **29 September 2026**. Four dedicated research/review subagents covered product experience, technical evidence, external sources and research lineage, and transfer to Oron. This is public-source research, not a hands-on Instinct trial or an implementation of Oron.

## Finding

There is useful product inspiration, but insufficient public detail to reproduce Instinct's internals. The meaningful additions for Oron are a source-linked follow-up queue, narrowly scoped task context, explicit memory corrections, independent action/outcome checks, and repeated workflow evaluation. The existing Telegram/Site, OpenAI router, personal retrieval, and Obsidian wiki architecture remains appropriate. No Instinct subscription, proprietary model, or new agent framework is selected.

## Public evidence

| Source | What it establishes | Strength and limit |
| --- | --- | --- |
| [Instinct homepage](https://instinct.com/) | Text/call interaction, connected apps/devices, phone/computer use, personal context, and proactive dropped-thread follow-up. | First-party product claims; no implementation or measured reliability. |
| [Privacy policy](https://instinct.com/privacy-policy), revised 26 August | Spear Street Technology is the operator. Google scope names Gmail, Calendar, Drive, Docs, Sheets, Slides, and Tasks. Disconnecting an integration does not automatically erase indexed data. Workspace API data is excluded from model training. | First-party data policy; not proof of a retrieval architecture. Notion is not named. |
| [Terms](https://instinct.com/terms), revised 26 August | Connected data can be indexed; the service can make commitments and purchases. Vault materials are excluded from model training. Safeguards are contemplated without a reliability guarantee. | First-party authorization/data terms; no Vault implementation or action-control specification. |
| [Original Colossus episode](https://colossus.com/episode/instinct-the-personal-agent/), 28 September, EP.493 | Confirms the Noah Shinn interview and chapters on trust, security, proactive compute, understandable design, goals, and personality. | Primary publisher; full transcript requires sign-in. [Public video](https://www.youtube.com/watch?v=Am7IWP8IpEc) captions were unavailable through the transcript tool. |
| [September 9 reporting](https://techcrunch.com/2026/09/09/viral-ai-assistant-instinct-now-has-its-own-email-address/) | Reports assigned assistant email addresses and forwarded-thread intake. | Reporting linked to a founder announcement; not an email API specification. |
| [Reflexion](https://arxiv.org/abs/2303.11366) and [official repository](https://github.com/noahshinn/reflexion) | Feedback and written episodic reflections can improve later attempts without changing model weights. | Original research co-authored by Shinn; not evidence that Instinct implements it. |
| [Tau-bench](https://arxiv.org/abs/2406.12045) and [official repository](https://github.com/sierra-research/tau-bench) | Evaluates user/tool/policy interactions by final state and repeated-run reliability. | Original research co-authored by Shinn; transferable evaluation method, not an Instinct benchmark. |

Useful original interview chapter starts are **23:25** (sensitive-data security), **44:43** (understandability), **56:58** (serving cost), **59:24** (proactive compute), **1:05:34** (future security), and **1:14:35** (personality). These are publisher chapter labels, not independently verified backend details. [Publisher show notes](https://colossus.com/episode/instinct-the-personal-agent/)

## What the deeper research could and could not uncover

We followed official links and legal pages, searched public company/founder/engineering material and repositories, inspected the public sitemap, reviewed launch reporting and an independent walkthrough, traced the founder's research papers, and located the original interview through the publisher's homepage. Public web assets showed ordinary frontend infrastructure; they do not reveal the agent backend. No private account, login bypass, or production-agent interrogation was used.

The [BidClub interview page](https://bidclub.ai/e/noah-shinn-building-instinct-personal-agent) contains a caption-derived, model-cleaned transcript and generated digest. It attributes input screening, a separate action monitor, preference adaptation, background work, staged releases, and relationship-scoped coordination to Shinn. However, it substitutes “Manus” in several Instinct passages. These remain **unverified technical leads**; we do not present its wording, scheduler examples, efficiency numbers, or security assurances as established implementation facts.

A [dated independent walkthrough](https://yungalgorithm.com/blog/thoughts-on-instinct/) describes a thin web setup surface, familiar messaging channels, OAuth connectors, and a credential Vault. The author explicitly says the proposed pre-synced retrieval database is speculative. This reinforces an API-first/browser-fallback design choice, but does not establish Instinct's indexing pipeline or context graph.

We did not locate a first-party developer API, model card, agent source repository, reproducible evaluation suite, or detailed memory/orchestration diagram in this search. That is a bounded finding, not proof that none exists. Public evidence does not identify model providers, routing rules, post-training, vector/graph storage, a wiki/Obsidian integration, a standard A2A protocol, or a method for changing persistent memory. A trusted-person relationship network must not be confused with a knowledge graph.

## Selected Oron changes

These are **our implementation decisions**, not claims that Instinct implements the same design.

| Decision | Concrete behavior | Delivery |
| --- | --- | --- |
| Familiar chat with a persistent task | Telegram starts the task, shows concise progress, supports cancellation, and links to the same Site review/history. Keep model selection out of ordinary conversation. | V1 grounded assistant |
| Task-scoped context | “Use only this thread/these notes” creates a source/revision allowlist enforced by retrieval and tools. Temporary captures expire and do not silently enter the wiki. | V1 grounded assistant |
| Follow-up queue | Source-linked unfinished threads, deadlines, reminders, and approvals feed the morning brief. Show the reason and provide correct/dismiss/snooze/stop controls. Daytime nudges require enabled watches and respect quiet hours/caps. | V1 daily brief |
| Explicit preference control | Remember/correct/forget controls expose evidence, scope, and revision. Inferred preferences are proposals; silence is not consent or a lasting preference. | V1 profile and knowledge |
| Separate policy and outcome checks | Treat external content as evidence; validate a typed action against permissions, fresh target, confirmed fields, and the approval record. Check actual results independently. A model classifier cannot authorize an action. | V1, before form execution |
| Workload-aware scheduling | Fast acknowledgement and editing use the interactive path. Ingestion, wiki maintenance, briefs, and longer research use resumable background jobs with deadlines and budgets. | Existing scheduler/runtime design clarified |
| Reviewed lessons and repeatable tests | Save observable outcomes and proposed lessons; review and version skill changes. Repeat critical fixtures five times and measure whether all runs reach the correct permitted state. | V1 learning phase |

Example: an email mentions a free event registration deadline tomorrow. Oron surfaces a sourced suggestion in the brief. You choose “prepare”; it creates a draft using confirmed profile fields. You edit and approve the specific non-paid submission. A timeout after submit leaves the result unknown until verification. The follow-up detector cannot register you by itself.

The separate checks use existing core/actions modules, not a second autonomous agent with duplicate privileges. Input screening cannot guarantee that malicious instructions are detected. Server-side capabilities, scoped retrieval, and the approval ledger remain the authority.

## Version 2 options and scope decisions

- **Gemini Notebook:** deferred completely from v1. Reassess supported access in v2; keep the earlier research as a decision record.
- **Assistant email relay:** consider only with an explicit workflow, owner-approved recipients, visible transcript, expiry, and account recovery ownership. A separate mailbox/provider would need its own cost check. Email relay, autonomous third-party outreach, and account creation are outside v1; owner-directed Telegram replies, briefs, and enabled nudges remain supported.
- **Trusted-person coordination:** consider narrow free/busy or event-proposal grants by recipient, purpose, and expiry. Raw inboxes and the entire wiki are not shared by default.
- **Credential integration:** a later browser module could use domain-bound, just-in-time credential injection. [1Password's Browserbase integration](https://marketplace.1password.com/integration/browserbase) advertises approval-based autofill in early access; this is a separate vendor feature, not evidence of Instinct's implementation. It is not needed for the initial supported form pilot.
- **Voice, device/screen context, continuous audio/location, telephone concierge:** independent future capabilities requiring separate providers or a local companion. None follows automatically from running a Telegram bot on a Site.
- **Purchases:** remain outside Oron's current scope. Scouting produces cited comparisons and merchant links; no cart, checkout, payments, or orders.

The additions do not change the hosting conclusion: Oron's bot endpoint and application logic share one Site, while scheduling, managed browser execution, optional full-corpus retrieval, and local Obsidian sync may use the supporting components already identified. Native Sites scheduling and the deployed webhook/auth behavior still need the Phase 0 proof.

## Outcome

Use Instinct as a product-experience comparator, and Reflexion/tau-bench as independently documented methods. Preserve Oron's transparent source-backed wiki, modular OpenAI routing, scoped connectors, draft/review flow, and durable Site-owned task state. The revised [build plan](AGENT_BUILD_PLAN.md) contains these selected changes. Research and documents are complete; construction has not started.
