# Oron output typography research and refinement

Researched on 25 October 2026 by a scoped gpt-6-luna research agent. A separate cheaper agent assessed Oron's existing typography without detector findings; root verified the public sources, chose the refinement and performed QA. This compares current implementation patterns, not a ranking of agent quality.

## Primary-source findings

| Reference | Verified pattern | Relevance to Oron |
| --- | --- | --- |
| [Open WebUI prose styles](https://github.com/open-webui/open-webui/blob/main/src/app.css) | `.markdown-prose` uses an explicit `.9375rem` body, relaxed leading, separate paragraph/list margins and a restrained heading hierarchy. Root text scaling is configurable | Tune prose roles and spacing as a system. Its exact font size is an implementation choice, not a universal optimum |
| [Open WebUI markdown renderer](https://github.com/open-webui/open-webui/blob/main/src/lib/components/chat/Messages/Markdown/MarkdownTokens.svelte) | Tables have a constrained horizontal overflow wrapper and semantic column headers | Keep unusually wide content within its own column. Oron's current typed plain-text replies retain safe wrapping |
| [assistant-ui Markdown Text](https://www.assistant-ui.com/elements/markdown-text) | Semantic paragraphs, headings, lists, tables and code have individual style hooks; the renderer supports streaming content | Preserve explicit semantic blocks. The docs do not mandate a font, body size, leading or reading measure |
| [Vercel AI Elements Message](https://elements.ai-sdk.dev/components/message) | Documents responsive markdown messages, light/dark rendering, code controls, keyboard access and ARIA labels | Typography belongs to the host interface. This is an implementation reference, not a new package recommendation; the page announces migration to shadcn/ui |

The recommendation is an inference from those patterns and Oron's rendered state: preserve the current family and output structure, use consistent relative text roles, strengthen section headings and test wrapping directly. No renderer dependency or font replacement is needed for this refinement.

## Implemented refinement

Geist remains locally served with its existing variable weights, preload, system fallback and font-display swap. The 72ch reading measure, semantic bullets, paragraphs, calendar title/time/location rows and source disclosures remain.

Reply body text now uses 1rem with 1.7 leading. Section headings use .875rem with 1.45 leading, weight 650 and workspace ink. Block gaps are .75em; list-item gaps are .5em. Summary, section and follow-up roles share tokens across the base, chat, exact and narrow-screen layers. At the default root size this gives 16px body text, 14px headings, 12px block gaps and 8px item gaps.

The shared system guidance says not to use em dashes in Oron-authored prose. Chat, direct-source answers and action clarification inherit it; user-facing workflow synthesis, inbox drafts, form prose and wiki generation receive it too. Literal deterministic reply wording was updated where needed. Exact source titles, quotations, identifiers, URLs, calendar facts and reviewed payloads are preserved. No output punctuation replacement pass was added.

## Verification

Root inspected the actual ReplyCard and project CSS in a desktop 780px frame and a dark-theme mobile 390px frame. Computed values match the role sizes and spacing above; both retain complete content and three event rows without horizontal overflow. Measured body/heading contrast is 12.79:1 on light and 13.52:1 on dark. A separate 320px container at 200% root text size with a system-font fallback retains all text and rows without local or document overflow. This is a text-scaling/container check, not an operating-system browser-zoom audit.

The scoped typography detector returned no findings before and after. Its context launcher lacked executable permission, so PRODUCT.md, DESIGN.md and the established implementation were read directly; the detector ran successfully through sh. No unrelated configuration repair was made.

Visual proof: /tmp/oron-typography-qa-20261025.png
Computed role and contrast evidence: /tmp/oron-typography-qa-20261025.json
Scaled fallback-font evidence: /tmp/oron-typography-stress-20261025.json

Final checks: 1,443 backend tests, 35 evaluations and two SSR checks pass. TypeScript is clean; full ESLint has zero errors and 27 existing warnings. Exact-source build passed. The live v129 reply contains two paragraphs, three semantic bullets and no em dashes, with the measured typography above. Google service reads, shared Notion import and Telegram token/owner pairing pass. Telegram's existing transport fixtures pass; no additional live Telegram message was sent.

Live proof: /tmp/oron-typography-live-reply-20261025.png
Site: https://oron-assistant-260929.bedelau59.chatgpt.site
Source: d7fc32bbcd635eb7cbbe6b31e7f83ace76f7e98c
Source tree: 9528e5f645339742ef585b5c05ec08e8dad5a43d
Deployment: appgdep_6addc2bec7688191a3a78bd2ecedf1f7 (succeeded, owner-private)
Archive SHA256: e3bc3853beb5e06ad734e451866e706265bcc2c48149fd73574a4090cd2d027f

Full log paths and hashes are in integration-reliability-2026-10-24/MATRIX-RESULTS.json. Temporary QA servers are stopped and scoped agents are complete.
