# Oron

Private app: https://oron-assistant-260929.bedelau59.chatgpt.site

Oron's canonical working copy is `~/Desktop/Oron/site`. Its Sites source checkout and the outer GitHub snapshot must match the deployed source. See the outer repository's AGENTS.md and PRD_AUDIT.md for alignment and acceptance evidence.

## Implemented capabilities

- Persistent full-message conversation search and cited answers; explicit selected-source mode filters source, profile, wiki and history context together. Source revisions expire task captures, and late model writes cannot revive forgotten context.
- Read-only GitHub repository/files/issues/PR/releases, recursively bounded Notion pages, selected Gmail labels/search/date ranges, Drive folders/types and Calendar event ranges. Coverage limits, refresh dates, partial captures, stale transient outages and revoked access are distinguished.
- Owner-reviewed profile and wiki notes with provenance. Forgetting invalidates dependent notes, versions, conversation copies, drafts and skill records. A local vault tombstone prevents automatic reimport undoing Forget.
- Shared bounded response schema, safe Telegram link entities, merchant links and owner-protected saved-source citation pages. Shopping remains research only; no purchase tools exist.
- Editable form drafts, exact field/target approval hashes, expiring one-use execution and receipts for the internal non-paid form pilot. External Luma and other unsupported forms require manual handoff. The internal pilot is not evidence of a Luma submission capability.
- Timezone-aware daily brief preferences, quiet hours, source watches and follow-up snooze/dismiss/stop. Durable claims distinguish retryable pre-send failures from ambiguous delivery. These need an actual trigger and paired Telegram account.
- Expiring owner pairing, token checks, durable Telegram update queue and polling leases. Immediate closed-app chat uses an explicitly configured public relay into this private Site. Verified webhook registration disables browser polling; polling and discrete scheduled updates alone are not an always-on chat listener.
- Two-way app-note import/export with revision conflicts, preserved local backups and reviewed conflict resolution; an explicit GitHub SHA bridge. `scripts/vault-sync.mjs` imports selected Desktop/2nd Brain Markdown and writes app-owned exports only under its Oron subfolder, rejecting symlinks. It does not make the cloud Worker able to read a local disk without a local bridge run.
- Outcome records, replay evaluation, owner-promoted deterministic reply-template skills, privilege checks and rollback. This is a template-based learning foundation, not autonomous procedural learning or model training.
- Modular providers, retrieval, transport, scheduling, vault, forms and learning modules. Routing uses bounded deterministic rules, optional explicitly enabled reasoning escalation, usage/latency records and optional configured output-cost ceilings. There are no calibrated quality/cost thresholds yet.
- Settings shows model request counts, failures, token usage and latency from the latest 100 recorded outcomes, with sample coverage. Missing cost data is shown as unavailable; API credits are not inferred from token usage.

## Local development and verification

Node 22.13+; run `npm run install:ci`, then `npm run dev`. Local authentication uses the Sites development mock only. Production visitor identity and service access are enforced by Sites dispatch and owner checks. Preserve owner-private access and `SITE_OWNER_PRIVATE=true`.

Run `npx tsc --noEmit`, `npm run lint`, and `npm run test:backend`. Publish through the native Sites source/build/package workflow. Tests include actual orchestration with fake model transport, SQLite race checks and a frozen 100-case repeated synthetic contract corpus. They do not establish real-world merchant, OAuth, Luma or autonomous-learning performance.

## Connections and secrets

Never commit credentials. Local values belong in ignored `.dev.vars`; production secrets use native Sites environment settings. Names: `OPENAI_API_KEY`, `TOKEN_ENCRYPTION_KEY`, `AUTOMATION_SECRET`, `TELEGRAM_WEBHOOK_SECRET`, optional `TELEGRAM_BOT_TOKEN`, `GOOGLE_CLIENT_SECRET`; configuration includes `SITE_ORIGIN`, `TELEGRAM_WEBHOOK_URL`, `GOOGLE_CLIENT_ID`, model names, `SITE_OWNER_PRIVATE` and `SERVICE_TICKS_ENABLED`. Saved provider tokens are encrypted with owner-bound authenticated data and never returned to clients or model context.

GitHub public repositories work without a token. Private repositories need a narrowly scoped token. Notion needs a read integration shared with the selected pages. Configure Google Gmail, Drive and Calendar APIs, OAuth test users if applicable and the exact `<SITE_ORIGIN>/api/google/callback`. Save the client secret privately in Settings and use Connect Google; Google Pro/ChatGPT subscriptions do not supply an OAuth client secret.

## Unattended work

An owner-private Site's supported service access may call `POST /api/service/tick` to poll, refresh a bounded batch and deliver due briefs/reminders. `/api/service/state` reads source metadata and app-note exports; `/api/service/vault` accepts bounded bridge imports. These routes rely on the private Sites dispatch boundary and an explicit runtime capability flag. They do not create visitor identity or connected-app consent. Source access uses only the separately authorized provider credentials.

`POST /mcp` exposes private status and one update tick through the platform-managed Site plugin. Discovery contains no personal data. MCP publication alone does not prove a plugin is installed or connected. Activate a native Site-linked schedule only after checking existing schedules and exercising its unattended writer. An hourly update tick supports periodic briefs and sync, but messages may wait until the next tick. Prompt interactive Telegram needs an additional public secret-validated webhook ingress or persistent authorized poller; preserve the private Site audience.

`POST /api/automation/*` additionally requires the independent AUTOMATION_SECRET. Delivery receipts and uncertain-send states prevent blind duplicate retries. Check Brief's trigger and delivery indicators separately. Gemini Notebook remains deferred to version 2.

For immediate incoming Telegram chat, configure `TELEGRAM_WEBHOOK_URL` as the approved relay's HTTPS `/api/telegram/webhook` URL and give both Sites the same webhook secret. The relay holds only that secret and private Sites service access; it forwards only this fixed path and never returns private upstream data. `POST /api/service/telegram-setup` registers the configured callback and verifies Telegram's `getWebhookInfo` before saving transport mode; `/api/service/telegram-status` reads its current status. Incoming requests are secret-validated, owner-filtered and durably deduplicated. Processing is awaited before acknowledgement, rather than depending solely on post-response background execution. Failed pre-send work remains retryable; uncertain sends are not blindly replayed. This incoming path does not enable a brief/reminder schedule.

## Vault bridge

`node scripts/vault-sync.mjs --check` validates the configured Desktop/2nd Brain scope without uploading. An authorized run accepts a fresh private Sites service token through hidden stdin, never an argument or saved credential file. Original vault Markdown is not modified. App-owned export revisions are backed up under `Oron/.history`; conflicts stay visible in Oron's Wiki. Cloud deployment does not itself schedule this local process or restore deleted original notes.
