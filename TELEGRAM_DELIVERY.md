# Immediate Telegram delivery

The main Oron Site remains owner-private. A separate, explicitly approved public relay exposes only `POST /api/telegram/webhook`. It accepts Telegram's secret header and bounded JSON, then forwards the update to the fixed private Oron origin with Sites service access. It never returns the assistant's response or private upstream data to the caller. Oron sends the answer directly through the Bot API.

The private handler persists and deduplicates the Telegram update before generation, then waits for processing before acknowledging delivery. Failed work before sending remains retryable. Sending with an ambiguous transport result is marked uncertain and never blindly replayed. Unsupported senders and group messages cannot access the private assistant. Browser polling is disabled after verified webhook registration; hourly schedules are separate from incoming chat.

## Configuration

Main Site runtime: `TELEGRAM_WEBHOOK_URL` points to the relay's exact HTTPS webhook path; `TELEGRAM_WEBHOOK_SECRET` holds a strong random secret. Existing bot/model/provider credentials remain exclusively in private Oron.

Relay runtime: `TELEGRAM_RELAY_SECRET` matches the private webhook secret; `ORON_SERVICE_ACCESS` holds the existing private Site service bearer. Both are secrets. The private target origin is fixed in source. If service access is rotated, update the relay's secret and redeploy it. Never put credentials in this document, source, query strings or logs.

Deploy the relay and private Site with their own source helpers and exact pushed commits. Preserve the relay's explicitly approved public audience and Oron's owner-private audience. Register via private `POST /api/service/telegram-setup`, then read `POST /api/service/telegram-status`; no bot token is returned. Do not delete pending updates during cutover. Confirm Telegram reports the configured webhook, then test an actual paired-user message while the web app is closed. Test that unauthenticated relay requests fail and duplicates do not generate another reply.

## Verification status

Private backend build 38 is deployed from source `5527c9bad6fe49dd125169a1b44d965d6e8ff267`; the main Site remains owner-private with environment revision 5. Eleven focused private-webhook tests, four relay tests, TypeScript and both production builds pass. The relay is prepared locally but has no Site identity yet; its manifest intentionally has no `project_id`. Explicit public-relay approval remains pending. No live instant-delivery acceptance is claimed until the relay is approved, deployed, registered and a closed-app message round trip has passed.

References: [Telegram webhook delivery](https://core.telegram.org/bots/api#setwebhook), [Cloudflare request lifetime](https://developers.cloudflare.com/workers/platform/limits/). The request remains open while Oron generates; generation is not left solely to the short post-response `waitUntil` lifetime.
