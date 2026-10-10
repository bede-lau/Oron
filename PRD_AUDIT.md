# Oron v1 PRD audit — 10 October 2026

**Verdict: the current app is a partial implementation of the finalized PRD, not the complete assistant described there.** It provides a useful chat, research, draft-review and wiki foundation. The primary Telegram, scheduled brief, connected personal-history, Obsidian sync and approved form workflows have not all reached their acceptance gates.

## Audit baseline

- Product version: Oron v1. Site publication numbers count deployments, not completed PRD milestones.
- Latest reviewed publication: **Site build 10**, source `da7476336a1de4d27e7fde6e4ae73ff417ce6cca`. Its production deployment was confirmed successful.
- Requirements: the original [build plan](AGENT_BUILD_PLAN.md), particularly sections 4–10 and the acceptance gates at lines 290–307, plus the user's GitHub connector and item-scouting-only instructions. The short `site/PRODUCT.md` and later implementation-status notes do not replace those requirements.
- Three independent sub-agents reviewed requirements, backend behavior and frontend/formatting. The main review verified publication provenance, read the live signed-in interface and reran checks against an isolated snapshot of the exact source.
- **28 test-runner entries passed; TypeScript checks passed.** Some entries contain several provider assertions. These checks do not prove the PRD's real-world OAuth, delivery, submission or repeated-outcome acceptance gates.

## Requirements matrix

| Requirement | Current state | Evidence and remaining gap |
| --- | --- | --- |
| Concise, consistently formatted web and Telegram replies | Implemented foundation | Shared structured schema, bounded output, linked sources, Telegram entities and UTF-16 tests. Telegram transport must still be connected and demonstrated. See `site/lib/oron/format.ts` and `site/tests/format.test.ts`. |
| Current web research and personal synthesis | Partial | Live web evidence is fetched separately from saved private context, then synthesized. Retrieval is bounded lexical ranking: at most 100 source records, eight selected contexts and truncated document text. There is no representative grounding/citation evaluation. `site/lib/oron/agent.ts:18–27,58–63`; `site/lib/oron/knowledge.ts:30–75`. D1 lexical retrieval is permitted by the PRD for a small initial corpus; absence of Supabase alone is not a v1 blocker. |
| Gmail, Drive, Notion and GitHub information | Partial; personal connections not operational in the inspected account | Gmail imports ten inbox messages from 30 days; Drive imports up to five Google Docs from ten recent files; Notion reads selected root page blocks with limited pagination; GitHub captures README and three releases. Provider code has wider read helpers, but the ingestion workflow does not expose all of them. The live UI showed zero sources and Google disconnected. `site/lib/oron/sources.ts:32–51`; `site/README.md:31–35`. |
| Previous-session retrieval | Missing beyond titles/previews | Conversation records persist, but search filters titles/previews rather than full messages. Answers receive only the active thread's latest sixteen messages. `site/app/oron-app.tsx:872–880`; `site/lib/oron/agent.ts:18–25`. |
| Strict “use only these sources” | Incomplete | Selected IDs filter raw source records, but all profile memories, reviewed wiki pages and recent thread history still enter synthesis. Task-scoped revision/expiry captures are absent. `site/lib/oron/agent.ts:18–25`; `site/lib/oron/knowledge.ts:36–38`. |
| Forgetting and access revocation | Incomplete; priority correctness issue | Source deletion removes raw records/captures but does not invalidate derived reviewed wiki claims or copied conversation content. Every failed refresh preserves an existing capture as stale, including access-denied/revoked cases; stale captures remain retrievable. `site/app/api/[...path]/route.ts:70,79`; `site/lib/oron/sources.ts:54`; `site/lib/oron/knowledge.ts:36–38`. |
| Telegram as everyday interface | Code present; not ready in live account | Token checks, expiring pairing, owner checks, queued webhook, polling and deduplication exist. The live UI showed Telegram unlinked and a token required. The private Site blocks an ordinary public webhook, and no always-on delivery trigger was verified. `site/lib/oron/telegram.ts`; `site/README.md:37–41`. |
| Scheduled morning brief, calendar and follow-ups | On-demand summary only | Preferred 08:00 time is saved. Live UI says automatic delivery is off; Sites metadata listed no schedules. Calendar integration, follow-up/watch records, snooze/dismiss/stop controls and reliable once-daily recovery are absent. A bearer-protected endpoint is not an enabled scheduler. `site/app/api/[...path]/route.ts:21–30,61`; `site/README.md:13,41`; PRD lines 241–253,298. |
| Item scouting, with no paid orders | Boundary implemented; quality acceptance unproven | Shopping requests can use current web research; no cart, payment or purchase tools are exposed. There is no dedicated verified variant/availability/shipping/returns result schema or representative shopping evaluation. `site/lib/oron/agent.ts:7–10,24`; PRD lines 231,243,299. |
| Editable form answers and approval | Draft/review implemented; submission pilot missing | Suggestions remain editable and unknown identity facts should stay blank. Approval records a reviewed content hash and `ready_to_use`; it does not execute or consume a one-use authorization. No proven Luma browser workflow, target revalidation, submission receipt or uncertain-outcome reconciliation exists. `site/lib/oron/agent.ts:46–55`; `site/app/api/[...path]/route.ts:113–115`; `site/docs/QA.md:11`. Manual handoff is a valid safe fallback, but does not complete the planned approved pilot. |
| Provenance-bearing wiki connected to Obsidian | Wiki and export implemented; two-way sync missing | Reviewable notes, links and Markdown/folder export exist. There is no Git/vault bridge, reading of Obsidian edits, revision merge, sync conflict handling or restoration exercise. `site/lib/oron/agent.ts:65–73`; `site/lib/oron/wiki.ts`; `site/README.md:15,47`. |
| Modular routing and future extensions | Partial architectural foundation | Separate provider, transport, knowledge, persistence and policy files exist. Production routing chooses Luna/Sol with regex/length rules. No calibrated escalation, task/tool capability contracts, resumable model continuation, measured cost/latency targets or repeat-run router evaluation is present. Jev is optional, not mandatory. `site/lib/oron/agent.ts:7–10,26–29`; PRD lines 170–190,286,300. |
| Self-evolution | Planned | Editable memory and wiki proposals are not procedural skill evolution. No outcome/lesson ledger, skill replay tests, reviewed promotion, privilege checks or rollback pipeline is implemented. PRD lines 269–286,300. |
| Gemini Notebook | Correctly deferred | The requested Notebook capability remains outside the first release. Its absence is not a v1 gap. PRD lines 261–267. |

## Acceptance-gate outcome

| Phase | Audit result |
| --- | --- |
| 0 — hosting, identity, Telegram and callbacks | Not accepted: the current owner session loads, but webhook delivery, production identity-header stripping, another-account denial and OpenAI completion callbacks have not been demonstrated. |
| 1 — grounded personal assistant | Partial: adapters and cited chat exist, but real personal-source onboarding, strict source constraints, revocation and prior-session retrieval remain incomplete. |
| 2 — wiki and daily brief | Partial: reviewed wiki/export exists; automatic brief, calendar/follow-ups and vault sync do not. |
| 3 — primary action pilots | Partial: scouting and editable drafts exist; the approved non-paid form pilot and its verified outcome do not. |
| 4 — learning and measured routing | Not implemented to the specified gate. |

The PRD calls Phase 1 the first useful release and Phase 3 the first release covering the primary workflows. The current app cannot be signed off as the full Phase 3 assistant or self-evolving design. No numerical completion percentage is assigned because requirements differ in importance and several operational gates remain untested.

## Recommended completion order

1. Enforce source-only context across raw sources, wiki, profile and history; distinguish temporary sync outages from revoked access; invalidate dependent claims on deletion/revocation.
2. Prove production identity isolation, configure personal source consent, and establish a reachable owner-only Telegram delivery path.
3. Activate a timezone-aware scheduled brief with recovery, calendar context and explicit follow-up controls.
4. Add full prior-message retrieval and the Obsidian Git/vault sync bridge with conflict preservation.
5. Prove one non-paid Luma/form workflow with exact approval binding, receipts and uncertain-result recovery.
6. Run the representative PRD evaluation set and repeated critical scenarios before adding skill evolution or more expensive routing.

Secondary UI QA: mobile chat uses several small text sizes and sub-44px controls in `site/app/oron-coss.css:438–475`; measure readability and touch usability on actual devices. This is separate from the functional blockers.

## Source alignment

At audit start, Desktop/Oron and GitHub were still on the earlier Site build 3 snapshot, while the Site was on build 9. Build 10 was published by another workflow during the review, so the audit was extended to its exact commit. The clean Desktop source was fast-forwarded to that already-published commit; the GitHub snapshot is updated alongside this report. No feature changes or deployment were made by this audit, and ongoing work in the Documents checkout was preserved.
