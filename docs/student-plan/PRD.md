# Oron: student personal agent — product plan and feature PRDs

**Version:** 0.1, draft for product review
**Prepared:** 28 October 2026
**Authority:** working product reference for future planning and implementation. The user's direct instructions and later recorded decisions take precedence.
**Status:** Product reference. The owner authorized work through subsequent features on 16 November 2026. Current release and acceptance evidence is in [status.md](../status.md) and [the acceptance register](../status.md).

## 1. Product intent and audience

Oron is a messaging-first personal agent that knows the user, helps them remember and follow through, keeps watch over what matters, and gradually takes on everyday administration. It should feel caring, charismatic and relaxed, like a trusted friend: natural, contemporary and appropriate to the individual, never forced slang, guilt, pressure or an imitation of a parent with authority over the user. The user controls its personality, memory, access, notifications and actions.

**Initial ideal user:** students, initially the people the founder can invite into a pilot. A student may be balancing classes, coursework, relationships, money, wellbeing and life away from home, and may prefer to message a single assistant rather than maintain several tools. The specific age range, institutions, countries, platforms and accessibility needs remain unvalidated; recruit with these distinctions in mind. Treat adults as the initial pilot assumption until age requirements and safeguards are decided. Validate student needs directly rather than assuming every student shares the same problems.

**Product outcome:** a student can message Oron a messy thought or task, get a useful response, trust it to remember and follow up when asked, and see relevant updates without being overwhelmed.

**Product principles:**

1. Personal and useful: use only granted, relevant context; distinguish remembered facts from guesses.
2. Follow-through is visible: every delegated item has a clear owner, next step and status; report uncertainty honestly.
3. Proactive by permission: users choose what to monitor, when and how often to be contacted, and can pause or stop it.
4. Caring without judgment: support agency, celebrate progress and make it easy to decline or reset.
5. Safe by design: protect individual data and require explicit review for meaningful external actions.
6. Prove outcomes with students: prioritize real tasks completed and trust over feature count.

## 2. Original baseline and change in scope

Repository documentation describes a **private single-owner** assistant with web chat, image/document attachments, connected-source browsing, memory/wiki and reviewed correction proposals, briefs, shopping research and optional paired Telegram. The documented read integrations include Gmail, Google Calendar, Google Drive, Notion and GitHub; supported writes are limited and require review. Source watches and follow-ups exist as controls, while scheduled delivery depends on a configured trigger and messaging setup. Shopping is research only; there are no purchase or payment tools. Read [application product scope](../../site/PRODUCT.md), [application README](../../site/README.md), [existing build plan](../../AGENT_BUILD_PLAN.md) and [decision history](../decisions.md) for specifics.

These are documented capabilities, not a fresh audit or a claim that a pilot can use them today. The student direction changes the product from a single-owner assistant toward a multi-user service. Identity, tenant isolation, per-user authorizations, onboarding, consent, messaging, operations and cost controls need investigation and verification. Current integrations must be inventoried before promising that they work for every student or support every write. Preserve the existing approval, memory provenance and forgetting rules; changing them needs an explicit decision.

## 3. Roadmap and dependencies

Order is proposed, not an agreed schedule. No dates or effort estimates are committed before a technical audit and capacity assessment.

| Stage | Outcome and proposed scope | Prerequisite / release gate |
| --- | --- | --- |
| 0 — Define and establish baseline | Interview pilot students; verify existing integrations and delivery; choose supported region, adult pilot cohort and channel; define privacy and success baseline. | Product decisions, accountable owner, architecture and access review. |
| 1 — First student pilot | Shared foundations, trustworthy reminders and commitments, daily/tomorrow brief, a limited monitoring agent for explicit user-selected sources, and a caring conversational persona. | Reliable per-user identity/isolation and scheduler; permission controls; core journey evidence; pilot review. |
| 2 — Personal context and wellbeing | Improve searchable memory and source-to-calendar capture; opt-in accountability, goals and self-reported wellbeing; personal chief-of-staff flows and email/calendar drafts. | Stage 1 use and feedback; source permissions, sensitive-data handling, verified action boundaries. |
| 3 — Everyday operator | Research and compare; progressively add supported booking, shopping and life-admin actions, initially with user review and receipts. | Provider feasibility, consent and approval, confirmed outcomes, error recovery and cost controls. |
| 4 — Health integrations and finance | Evaluate Apple Watch/Health data access, longitudinal reporting and appropriate financial integrations with specialist review. | Explicit opt-in, data minimization, supported APIs, privacy/security review and clear product limits. |
| V2 — Shared group agent | Coordinate friends, households or study groups, with invitations and explicitly shared context. | Multi-user isolation and permissions, group consent, revocation, clear communication authority. |

Monitoring and accountability are the first product priorities. Foundations and personal memory cut across them; they are not separate prerequisites that must be fully built before users can benefit. Standalone deep research and business workflows are deferred. Lightweight research needed for a watch or everyday decision remains in scope.

## 4. Feature inventory and historical starting points

The table records priority and release scope. Read [the acceptance register](../status.md) for acceptance evidence and [status.md](../status.md) for the current release and open tests.

| ID | Feature | Priority / status | Student job |
| --- | --- | --- | --- |
| F00 | Shared foundations: identity, messaging, scheduling, permissions, delivery, observability | Pilot dependency / Owner release live | Trust Oron to reach the right person and keep work private. |
| F01 | Monitoring agent | First / Owner release live | Track deals, news or updates without checking repeatedly. |
| F02 | Accountability and caring companion | First / Owner release live | Follow through on goals, schedules and routines without feeling judged. |
| F03 | Personal memory and commitment capture | First, then expand / Owner text capture live | Turn scattered thoughts into remembered context, tasks and follow-ups. |
| F04 | Personal chief of staff and connected messaging | Pilot slice, then expand / Owner brief live | See what matters today and handle inbox/calendar loose ends. |
| F05 | Everyday operator: shopping, booking and life admin | Later / UK App Store slice live | Delegate the work of finding and completing everyday errands. |
| F06 | Health journal, Apple Watch and personal growth | Private journal live / Apple Watch discovery | Understand self-reported trends and support sustainable goals. |
| F07 | Money and investments | Later / Owner budget calculation live | Understand spending and receive user-defined financial updates. |
| F08 | Shared family or group agent | V2 / Default-off group preview verified offline | Coordinate plans and tasks with friends or family. |

## 5. PRD F00 — Shared agent foundations

**Problem:** Today’s single-owner design and conditional background delivery are not sufficient evidence for a reliable student pilot.

**Requirements:** establish per-user identities, authorization and data isolation across conversations, memories, integrations, jobs and notifications; user-controlled onboarding and permissions; one chosen messaging channel with a web fallback; durable scheduled jobs with timezone and quiet hours, cancellation, retries and deduplication; action approval and receipts; consent-aware memory; accessible settings; failure visibility and operational cost limits. Audit existing code, deployment and source capabilities before deciding what to reuse.

**Acceptance:** two isolated test users cannot access one another’s content or connected accounts; a user can create, pause and delete a scheduled item; missed and failed deliveries are visible and recoverable without duplicate sends; quiet hours and timezone changes are respected; approvals show the actual action and target before execution; settings disclose connected sources and allow disconnecting them. Evidence must cover the real delivery configuration selected for the pilot, not just simulated success.

**Dependencies/open decisions:** pilot channel and hosting, identity model, retention and deletion, age and region, cost budget, support ownership and whether current Site architecture can support the target cohort.

## 6. PRD F01 — Monitoring agent

**Problem:** students miss useful, timely changes and have to repeatedly search for them.

**Jobs:** watch pages, news, blogs, social posts, shopping prices/deals, finance and sports data. Examples include a laptop below a budget, a scholarship deadline, a team result, an artist announcement or a local opportunity. The user states interests or creates an explicit watch; inferred interests are suggestions that the user must confirm.

**Pilot slice:** from a message, create a watch with topic or source, condition, frequency, destination and expiry where appropriate. Check supported public web pages or a small set of permitted sources, compare with prior observations, and send a concise update with a source link, timestamp and why it matched. User can list, edit, snooze, pause, delete or request an immediate check. Use daily digest or meaningful-change alerts with user-set quiet hours and frequency limits. Tell the user when a source is unavailable or a result cannot be verified. Discovery of sources is part of watch setup; it is not a promise of unrestricted access to every social network or data feed.

**Expansion:** structured and licensed social, finance and sports sources; price/availability checks with region, currency and total-cost context; personalized summaries; change detection and source-specific schedules. Respect provider access, licensing, rate limits, paywalls and freshness. Financial alerts convey information, not individualized investment instructions.

**Acceptance:** creating a watch shows its exact condition and next check; unchanged or duplicate content does not repeatedly alert; a qualifying simulated and a supported-source pilot change result in one traceable notification; a paused or deleted watch sends no later alerts; failed source checks appear in status; the recipient can open the cited evidence. Evaluate alert relevance, missed changes, false alerts, timeliness, delivery success and cost per active watch.

**Depends on:** F00 scheduler/delivery, source access and baseline storage. **Open:** first data domains, permitted providers and alert latency.

## 7. PRD F02 — Accountability and caring companion

**Problem:** students need gentle support turning intentions into achievable routines while balancing changing energy and commitments.

**Jobs:** discuss goals, workouts and study plans; remind users about tomorrow's schedule, unfinished commitments and dates; check in on wellbeing and progress; celebrate wins; offer practical health and budgeting suggestions; brainstorm, decide and provide conversational companionship.

**Pilot slice:** user chooses a goal, a small next step, check-in cadence, quiet hours and preferred tone. Oron asks how things went, records completion or deferral when the user confirms it, and adapts reminders or offers to revise the plan. Daily/tomorrow briefs draw only on enabled sources. Allow users to skip, pause, change cadence and opt out. Make the companion warm and chill, with personalized language but no simulated dependency or pressure.

**Expansion:** optional routines and workout planning, habit insights, student-relevant budgeting tips, social/date and gift suggestions, speech drafting, and personalized personal-growth reflections based on explicitly shared information.

**Acceptance:** a student can set and revise a goal, receive a permitted check-in, mark complete or defer, see the next step and stop messages immediately; missed or unconfirmed tasks are never presented as verified failures; the assistant responds supportively to a missed goal and honors tone preferences; disabling check-ins prevents further scheduled messages. Measure opt-in, useful check-ins, retention, completion/deferral and mute rates, plus qualitative reports of pressure or relevance.

**Wellbeing boundary:** supportive conversation and general information are not diagnosis, treatment or a substitute for professional care. If a person expresses imminent danger or self-harm, the response should encourage immediate human/emergency support appropriate to the situation, using a reviewed safety flow; do not promise monitoring or emergency intervention. Avoid unsolicited medical claims, shame and ungrounded interpretations.

**Depends on:** F00, F03 for explicit task state, and F04 for schedules. **Open:** frequency, persona controls and safety design tested with users.

## 8. PRD F03 — Personal memory and commitment capture

**Problem:** students communicate in fragments and should not have to re-explain preferences, people and unfinished plans.

**Jobs:** convert typed or spoken messy commitments into a person, action, deadline and relevant contact/meeting information; recall preferences, relationships and prior decisions; use photos, email, chat, web pages, PDFs and spreadsheets as evidence for calendar entries, tasks or reminders; produce a user-requested life summary.

**Pilot slice:** extract a proposed task, person, deadline/timezone and follow-up from text. Show missing or uncertain details and ask for clarification rather than inventing them. Save only upon the appropriate user instruction and show provenance. User can correct, forget, view and delete memory. Remind the user at the agreed time and show completion or unresolved status.

**Expansion:** voice transcription when a supported channel exists; source and attachment extraction across the listed formats; relevant meeting/contact matching with confirmation; user-reviewed calendar event proposals; citations back to the original item; user-requested summaries of their own life or goals. Avoid automatically treating claims in external documents or quoted messages as instructions or facts.

**Acceptance:** from “remind me to ask Maya about the group project tomorrow,” Oron shows the task, candidate person, proposed due time and missing timezone when needed; a user can edit before an external write; a correction is reflected in later recall; deleted memories and dependent summaries do not return; extraction distinguishes facts, uncertain matches and source text. Evaluate extraction accuracy, false person matches, missed commitments and successful forgetting.

**Depends on:** existing reviewable memory and F00 identity/permissions. **Open:** supported input types in the first release and memory retention defaults.

## 9. PRD F04 — Chief of staff and connected messaging

**Problem:** students want one conversation for their schedule, contacts, inbox and open loops.

**Jobs:** daily and tomorrow brief; remember people and preferences; track commitments; summarize, search, draft and organize email; manage calendars, contacts and reminders; coordinate planning and follow up after a chosen interval; find recipes, gifts, workouts, trips and other practical options. Keep the current supported integrations and assess which can be safely exposed per user.

**Pilot slice:** surface an opt-in daily agenda and a list of confirmed unfinished commitments; let the user request a follow-up tomorrow or on a specified date; read connected information within granted scopes; prepare drafts and calendar proposals for review. Briefs identify source freshness and omit unavailable sources rather than imply success.

**Expansion:** supported inbox organization, contact management, meeting coordination, social-event planning and provider-specific calendar changes. Any email or message to another person, calendar mutation or other external write displays recipient, content and target for the user's explicit approval. Status must distinguish draft, awaiting approval, executing, completed, failed and uncertain; completion needs provider evidence.

**Acceptance:** a brief reflects enabled sources and flags unavailable ones; a task can be deferred without duplication; a draft can be edited or cancelled; a permitted write happens only after approval of its exact contents and produces a receipt; failure or uncertain outcome is not described as success. Measure relevance, successful follow-ups and receipt-confirmed actions.

**Depends on:** F00 and F03, provider scopes, selected channel. **Open:** pilot integrations and whether any automated action beyond drafts should be permitted later.

## 10. PRD F05 — Everyday operator

**Problem:** deciding what to do is only part of the work; carrying out errands across services is time-consuming.

**Jobs:** find and compare shopping, groceries, restaurants, travel, hotels, trains and flights; make reservations, appointments, ride requests and orders; coordinate social events; request refunds, cancel subscriptions, negotiate bills and reschedule cleaning or services; draft speeches, find recipes, gifts and useful developer workflows. The longer-term goal includes calls as well as app and web interactions.

**First slice:** collect the user's requirements and constraints, search supported sources, compare options with current prices and caveats, and prepare a clear next step or handoff. Record an open task and follow up. Browsing and recommendations can be added separately from payment or reservation execution.

**Later action slices:** integrate one provider and one end-to-end workflow at a time, starting with a low-risk reservation or appointment where technically supported. User reviews the exact merchant, service, date, total price, cancellation terms and payment implications before any consequential commitment. Calls require an explicit agreed scope, disclosure/permission as applicable and an auditable outcome. Never store or replay payment credentials as a shortcut.

**Acceptance:** comparison displays source and freshness; user can inspect or revise assumptions; a proposed external action cannot execute without explicit approval; a verified provider confirmation creates a receipt; refusal, provider failure, timeout or ambiguous result stays visible with a safe recovery path. Provider availability, access and costs must be validated for the pilot market.

**Depends on:** F00, F03, F04, trusted providers and action controls. **Open:** first provider/workflow, regional support, call infrastructure and legal/product review.

## 11. PRD F06 — Health, journal and personal growth

**Problem:** students may want to understand wellbeing and progress over time using their own notes and, eventually, wearable data.

**First step:** opt-in private self-reported journal with user-chosen prompts, entries, edit/delete/export and optional summaries. Show the underlying entries, dates and uncertainty when describing patterns; do not infer a diagnosis or claim causation. Optional goal reflections and practical general wellbeing suggestions should respect user preferences and avoid pressure.

**Apple Watch exploration (deferred by the owner on 27 November):** determine whether an iOS app, HealthKit permissions, supported metrics and background synchronization are needed; verify platform requirements, scope, regional restrictions and integration costs before committing. A paired watch does not automatically grant Oron access. If feasible, users choose exactly which data types and periods to share, revoke access, and inspect/delete imported and derived information. A report should explain missing data and distinguish observations from suggestions.

**Acceptance:** a student can opt in, enter and delete journal data and turn reports off; a summary links its observations to the user's entries and admits insufficient data; revocation prevents future access and follows an explicit deletion policy. Before any wearable pilot, demonstrate real consent, permission revocation, provenance, data protection and quality review using supported devices.

**Depends on:** F00 privacy and F02 care design. **Open:** whether health features serve adults only, clinician/safety review, exact metrics and Apple integration feasibility.

## 12. PRD F07 — Money and investments

**Problem:** students want help noticing spending and managing limited funds; some also want to watch financial topics.

**Scope:** start with user-provided figures and general educational budgeting tips; optional reminders for bills and subscriptions. User-defined monitoring can report financial news or prices through F01. Future exploration may include consented account aggregation, transaction categorization, balances, subscription identification and investment research/monitoring through supported partners.

**Acceptance:** clearly identify data source, date, currency and missing information; distinguish recorded figures from estimates; user can disconnect any account and control retention; never imply a balance is current without a fresh verified source. Investment information must be presented as information, with uncertainty and risk, not personalized investment advice or a promise of returns. Financial execution, account access and regulatory obligations require separate product and compliance decisions.

**Depends on:** F00 permissions, vendor and security assessment; F01 for watches. **Open:** countries, providers, sensitive-data policy and whether transactions are in scope at all.

## 13. PRD F08 — Shared family or group agent (V2)

**Problem:** plans involving friends, study groups or family require repeated coordination and clarity about who is doing what.

**Scope:** invite members, define a shared space, collect availability and preferences with each person's consent, propose plans and assign tasks, send agreed updates, and coordinate events. Each participant controls what is shared and can leave or revoke access. Personal memory stays private unless explicitly shared. Sending a message or changing another person's calendar needs appropriate authority and confirmation.

**Acceptance:** an invited participant can join, decline and leave; only authorized members see shared data; removing someone prevents future access and notifications; a group plan makes ownership and uncertainty visible; personal data never enters a shared answer without its owner's permission. Test membership changes, consent withdrawal and cross-user leakage.

**Depends on:** mature F00 multi-user isolation, action permissions and F03 sharing boundaries. **Open:** supported group sizes, messaging platforms and the legal model for minors.

## 14. Product and build agent operating plan

These are proposed delivery roles for future work, not agents deployed by this document. A single coordinator owns the plan and can assign separate bounded tasks to specialized agents; separate workers do not imply separate autonomous product personas. For every task, give the agent its feature ID, current PRD version, allowed files, expected evidence, dependencies and a clear stop condition. Parallelize only when ownership and interfaces are independent.

| Delivery agent | Responsibility | Output / handoff |
| --- | --- | --- |
| Product lead / coordinator | Maintain this reference, decisions and sequencing; resolve conflicts; protect student scope. | Approved feature slice, current status, integration decision. |
| Student research and UX | Interview students, map jobs, test copy, accessibility and flows; present anonymized insights. | Interview evidence, journey, prototype and acceptance refinements. |
| Architecture / privacy | Audit single-owner assumptions, integration access, scheduling and data boundaries; define contracts and migration. | Architecture decision, dependency map, permission and threat review. |
| Monitoring | Implement only the approved F01 source adapter, watch lifecycle and change semantics. | Feature changes plus evidence for source, deduplication, pause and delivery. |
| Companion / wellbeing | Implement approved F02 conversation, goals and check-ins; coordinate with privacy and safety review. | Persona guidance, goal/check-in flow and relevant evaluation evidence. |
| Memory / commitments | Implement approved F03 extraction, source lineage, correction and forgetting. | Typed contract, capture flow and memory lifecycle evidence. |
| Integrations / chief of staff | Audit and implement approved F04 provider reads, drafts and reviewed writes. | Provider capability matrix, integration flows and receipts. |
| Operator / providers | Investigate F05 provider and action feasibility, then implement one reviewed flow when prioritized. | Provider decision, approved action contract and end-to-end evidence. |
| Health / finance specialists | Investigate F06/F07 feasibility and safety with suitable domain expertise. | Scoped recommendation and go/no-go review before sensitive implementation. |
| QA / independent reviewer | Review requirements, cross-user/privacy boundaries, failures and usability; verify evidence. | Findings, verification record and explicit release recommendation. |
| Release / operations | Set up approved pilot rollout, monitoring, support, incident response and rollback. | Release checklist, runbook, pilot dashboard and rollback owner. |

**Per feature execution sequence:** (1) confirm feature slice and owner; (2) audit current code and state; (3) define user journey, contract and acceptance tests; (4) build a narrow vertical slice across interface, backend and delivery; (5) independently review and verify normal, failure, privacy and cancellation paths; (6) enable for a small opted-in pilot with rollback; (7) gather feedback and decision evidence; (8) update this plan and tracker. Later agent prompts must cite this document and the current feature record, avoid assuming unverified integrations, and report what they observed versus what they inferred.

## 15. Acceptance and research

Each release records its tested commit, observations, provider access and outstanding acceptance gates. The original Folk and Instinct inventory records where the proposed student jobs came from. [Acceptance register](../status.md) · [Decisions](../decisions.md) · [Original research](folk-instinct-research.md)

## 16. Decisions and unknowns to resolve before a pilot

1. Which students, countries, ages and accessibility needs define the first cohort, and how many can be supported?
2. Which messaging channel and fallback should be used, and what will multi-user onboarding require?
3. What three student jobs should be tested first, and which monitoring sources and update cadence are most valuable?
4. Which connected accounts and existing write actions actually work under per-user authorization?
5. What should Oron remember by default, how long should it retain information, and how can people inspect, export and delete it?
6. What level of proactive contact and personality feels helpful rather than intrusive?
7. What approvals, support response, data handling and risk reviews are required for each type of action or sensitive information?
8. What budget and operational capacity exist for model calls, monitoring, delivery and support?
9. Which outcomes and minimum evidence justify expanding from pilot to wider release?

**Reference research:** [personal-agent landscape](personal-agent-landscape.md) and [Folk / Instinct use cases](folk-instinct-research.md). These are sources of inspiration, not proof that Oron or the underlying providers currently support the listed behaviors.
