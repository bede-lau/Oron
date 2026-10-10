# Oron

Private app: https://oron-assistant-260929.bedelau59.chatgpt.site

Private personal assistant hosted on one ChatGPT Site. React 19 / Vinext / TypeScript, D1 state, R2 source captures, OpenAI Responses API. Coss UI / Base UI controls, Geist typography, REUI source browsing, React Bits micro-interactions and Lucide icons. See DESIGN.md and UI-REFINEMENT-AUDIT.md for the interface implementation and validation record.

## Features implemented

- Persistent conversations with searchable history, new-chat and selected-chat deletion controls, inexpensive deterministic model routing, selected-source retrieval, separately isolated live web research and cited answers.
- GitHub public/private read connector; Notion page reads; Google read-only OAuth with Gmail and Google Docs imports. Settings can verify connector credentials and read scopes; the Sources page refreshes the shared library in one action.
- Editable profile memory. Compile sources into reviewable wiki notes with provenance and links; only reviewed notes are included in future answers.
- Shopping research without purchase tools. Form-answer suggestions from pasted labels or public search, editable review and manual handoff. No arbitrary form submission adapter is installed.
- On-demand morning brief. Preferred delivery time is saved; no cloud schedule has been enabled.
- Telegram token validation, expiring owner pairing, polling, secret-verified queued webhook, update deduplication and bounded recovery drain. Requires a bot token and a delivery configuration.
- Markdown export and browser folder export for Obsidian. Folder export needs a compatible browser and creates a fresh dated folder, preserving existing notes. Continuous two-way vault sync is not enabled.

## Run locally

Node 22.13+ (tested Node 24). `npm run install:ci`, `npm run db:generate` after schema changes, apply migration SQL to local D1, then `npm run dev`.

The Sites development sign-in is deliberately local-only. Production uses Sites' authenticated visitor headers and the private Site audience; a stable owner ID is pinned on first access. Keep `SITE_OWNER_PRIVATE=true` only while Sites access is owner-private. Before enabling public webhook access, first initialize the owner, turn that flag off, verify the platform strips forwarded user headers, and retain owner checks on all data routes.

Use `npx tsc --noEmit`, `node --test tests/*.test.ts`, and `npm run build`. Generated schema-only migrations live in `drizzle/`. The Sites build plugin packages them under `dist/.openai/drizzle/`.

## Secrets

Runtime secrets: `OPENAI_API_KEY`, `TOKEN_ENCRYPTION_KEY` (32-byte base64 AES-GCM), `AUTOMATION_SECRET`, `TELEGRAM_WEBHOOK_SECRET`; canonical `SITE_ORIGIN`, model names, and private-public bootstrap flag. Local values belong in ignored `.dev.vars`. Connector tokens are AES-GCM encrypted with owner-bound additional data in D1, never returned by state APIs or sent to model context.

## Connect sources

GitHub: add owner/repository; optionally save a fine-grained token restricted to selected repositories with Contents read access. Repository capture includes README plus up to three releases. The reusable adapter also supports bounded file, issue, PR and release reads.

Notion: create an internal integration, grant read content, share selected pages with it, save its token and add a page URL. Root page blocks are read with bounded pagination; nested blocks and long pages may be partial.

Google: create a Google OAuth web client, enable Gmail and Drive APIs, add the owner as a test user if appropriate, and register `<SITE_ORIGIN>/api/google/callback`. Save client credentials in Settings, then Connect Google. Access is read-only. Gmail import reads the latest 10 inbox messages from 30 days; Drive import reads up to five Docs among ten recently modified files. No Google credentials were supplied during this build, so the real authorization flow remains unverified.

## Telegram and scheduling

Create a bot with verified @BotFather. Save the token, generate a link code, open the bot through its expiring link, then Check link. In owner-private mode a platform sign-in gate prevents Telegram from reaching the webhook. Manual polling is available while configuration is completed. Always-on operation needs either a public webhook with every data route owner-protected, or a trusted external poller with Sites service authorization. Neither is silently enabled.

`POST /api/automation/poll`, `/api/automation/drain`, and `/api/automation/sync` require `Authorization: Bearer AUTOMATION_SECRET`; a private Site additionally requires platform service authorization. `/api/automation/sync` refreshes up to ten external sources per call and resumes its per-owner cursor on later calls. The Sources page automatically continues batches until the whole library has been attempted. Partial failures keep prior captures usable. `POST /api/automation/brief` requires a unique `Idempotency-Key` per scheduled run. Its delivery is at-most-once: an ambiguous send is not blindly retried. Telegram queue recovery also needs the drain endpoint called after interrupted jobs. These are endpoints, not an active scheduler.

## Extension boundaries

`lib/oron/providers.ts` and `github.ts`: read-only source adapters. `agent.ts`: model calls and private synthesis. `format.ts`: validated response format and Telegram entities. `policy.ts`: routing and approval utilities. `wiki.ts`: pure export. `telegram.ts`: transport and durable update state. `store.ts`: persistence/encryption. API routes enforce owner access.

D1 contains searchable canonical text as well as operational records; R2 contains immutable source revisions. Removing a source deletes its complete capture prefix. Reviewed wiki pages derived from it remain until the owner removes them. One retrieval pass ranks selected and saved GitHub, Notion, Gmail, Drive, and notebook sources together; stale captures remain usable and are marked out of date if a refresh fails. Retrieval is bounded lexical relevance ranking, not an embedding/vector graph database. Gemini Notebook, background two-way Obsidian sync, more form adapters, automatic scheduler provisioning and fuller semantic retrieval are extension work.
