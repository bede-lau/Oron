# Agent UI and Telegram verification — 16 October 2026

This report records the agent-runtime and Telegram checks completed on 16 October 2026. It supplements, and does not replace, the earlier QA reports linked from the repository README.

## Implementation reviewed

- The browser loads `CopilotKitProvider` beside the persistent workspace and uses the public `useAgent` and `runAgent` APIs for text-only requests.
- The provider connects only to Oron's authenticated same-origin, Worker-compatible AG-UI SSE gateway, which delegates to the existing authorized `ask` pipeline.
- There is no Copilot Cloud key, dependency, account, or conversation store. Native multipart attachments continue through `/api/chat`.
- The exact sidebar, PromptBar, and agent cards read live application state. The Agents view requires user action to navigate or prefill work and uses recorded outcomes, metrics, sources, and decisions; it has no demo timers, invented insights, or chain-of-thought display.
- The application favicon uses the supplied Oron avatar asset.

## Checks recorded

- Backend suite: 255 tests passed, including concurrent runs, abort/retry, successful/failed replay, source revocation and uncertain post-append marker writes.
- TypeScript: `npx tsc --noEmit` passed.
- Browser acceptance: hydrated CopilotKit run, exact source disclosure, file-only request with strict zero-source scope, question-to-composer handoff, skill availability and prompt staging, full-message history search, recommendation selection/navigation, task selection, keyboard flow movement, and compact drawer Escape/focus restoration passed.
- Visual review: desktop 1280px, intermediate 706px, mobile 390px, light and dark captures reviewed. All four independent-review findings were fixed and confirmed: dark field contrast, duplicate search, mobile action labels, and nonfunctional single-question paging. No page-level horizontal overflow observed at those widths.
- Telegram: 4 of 4 checks passed between 17:06 and 17:08 Europe/London. A historical Gmail invitation, a Notion technical note, and a Drive growth SOP each produced accurate answers within their 55-, 70-, and 80-word limits. A separate persona check returned one witty, actionable line without sources.
- Exact citation URLs were confirmed in saved conversation replies. Native labels were observed but not clicked.

This report deliberately excludes private source URLs, quotes, people’s names, credentials, tokens, and screenshots.

## Publication and alignment

Durable attempt claims prevent a same-attempt retry from starting duplicate model work; terminal replay reads current owner-scoped records, and ambiguous writes remain pending.

- Published private Site version: 47.
- Source commit: `444ab514201178636166dd302fe50563c2ec62f1`.
- Source tree: `5dcbfe088822a58e3f8a3571f9d0a6b70df4e423`.
- Saved version: `appgprj_6abb1e9652448191a536aaedd345ff00~appgver_8ba107817bd081918d6c9637435306c2`.
- Deployment: `appgdep_6ad2576c27d08191840f4f137d76f2d5`, succeeded at 16:57:36 UTC, environment revision 6, MCP enabled.
- Live URL: https://oron-assistant-260929.bedelau59.chatgpt.site/
- Production browser confirmed CopilotKit composer and agent transport, the avatar favicon, one rendered clarification question, and the new Agents view with real skills and outcomes.
- Post-release Telegram smoke: a historical Gmail answer with a source label passed at 17:53; the concise one-sentence persona check passed at 17:59 Europe/London, without extraneous sources.

The outer GitHub snapshot must contain the exact source tree above; the repository commit records that snapshot alongside this report. Local preview processes were stopped after verification.

Final live validation found an identical summary/follow-up question. The web card now renders it once, and the Telegram formatter suppresses the duplicate while retaining the structured question. A regression covers whitespace/case-equivalent text. The provider response schema requires a non-empty summary, matching the existing reply validator.
