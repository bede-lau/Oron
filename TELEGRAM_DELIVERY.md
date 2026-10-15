# Immediate Telegram delivery — live, 15 October 2026

Instant Telegram delivery is active and passed a real closed-app round trip. The main Oron Site remains owner-private. The separately approved public relay is [oron-telegram-relay](https://oron-telegram-relay-261015.bedelau59.chatgpt.site/) and exposes only `POST /api/telegram/webhook`. It accepts Telegram's secret header and bounded JSON, then forwards the update to the fixed private Oron origin with Sites service access. It does not return assistant replies or private upstream data to the caller. Oron sends answers directly through the Bot API.

The private handler persists and deduplicates the Telegram update before generation, then waits for processing before acknowledging delivery. Failed work before sending remains retryable. Sending with an ambiguous transport result is marked uncertain and never blindly replayed. Unsupported senders and group messages cannot access the private assistant. Browser polling is disabled after verified webhook registration; hourly schedules are separate from incoming chat.

## Configuration

Main Site runtime: `TELEGRAM_WEBHOOK_URL` points to the relay's exact HTTPS webhook path; `TELEGRAM_WEBHOOK_SECRET` holds a strong random secret. Existing bot/model/provider credentials remain exclusively in private Oron.

Relay runtime: `TELEGRAM_RELAY_SECRET` matches the private webhook secret; `ORON_SERVICE_ACCESS` holds the existing private Site service bearer. Both are secrets. The private target origin is fixed in source. If service access is rotated, update the relay's secret and redeploy it. Never put credentials in this document, source, query strings or logs.

The live endpoints are configured and registered. Setup via private `POST /api/service/telegram-setup` returned 200 with `configured`, `active` and `registered` true and `pendingUpdates=0`. Native `oron_status` reported `transport.mode=webhook` and `confirmed=true`. Relay root returned 404, an unauthenticated webhook POST returned 401, and an authorized ignored-update POST returned 200 without reflecting private data.

## Verification status

Main Site version 43 adds live Gmail history search beyond saved imports and Oron's base voice. It deployed owner-private at 21:55 London time on 15 October, source `afdfd1c278627c0c506ee884e7f84a04bc518c08`, deployment `appgdep_6ad13dac231c8191ab1efd9b61f0e39d`. Real Telegram tests for a 2025 newsletter and genuinely archived 2024 invitation returned correct facts with verified exact-email links; controlled no-match and casual-voice checks also passed. No polling, queue drain or additional import triggered them. See [the full Gmail history QA](GMAIL_HISTORY_QA_2026-10-15.md) for test limits and results. Webhook confirmation, relay version 2 and disabled schedules are unchanged.

Main Site version 39 subsequently added document-level retrieval and tighter citation filtering. It deployed successfully on 15 October at 20:53 London time, source `93cff5b2b9047a7950ad38d7f3f8ebbb7b4b3bb8`, deployment `appgdep_6ad12f0adc1c819181791396e9a5a693`. Real Gmail, Notion and Drive questions plus missing-information and acknowledgement checks passed over Telegram after the source refresh. See [the grounding QA report](TELEGRAM_GROUNDING_QA_2026-10-15.md) for the checked facts, coverage limits and exact verification scope. The relay and disabled schedules are unchanged.

The current relay is version 2. Its only change from the first successful live chat test is excluding a generated TypeScript build cache from source; the request handler is unchanged. A second closed-app `/help` round trip passed on version 2 at 20:31 London time.

Main Site build 38 source `5527c9bad6fe49dd125169a1b44d965d6e8ff267`, tree `4c0006ac8c8c90339c937cb561645650a69e9dc2`, was successfully redeployed to owner-private environment 6 at 20:24:12.674 Europe/London (`appgdep_6ad1284ba3208191918b036c309da826`). Relay project `appgprj_6ad12811be948191a3afef7946da384d` uses source `05e04daa33d20ae6a6e7a7902d5200df1ba00f74`, tree `e0f3a816b41ba6bef8d44b3572a23d702bdb51cf`, version `appgprj_6ad12811be948191a3afef7946da384d~appgver_ccab02b78c1481919a01f05fe827ea63`, and successful deployment `appgdep_6ad129d37b408191a2f549833cf8138f` at 20:30:45.879 Europe/London.

At 20:26 London time, the paired account received the unique reply “Oron instant check 2041 passed.” while the Oron app was closed and its in-app browser showed about:blank, visible about 18 seconds after sending. This is the time at which the reply was observed, not a precise delivery latency. No polling, `run_updates` or manual drain was called for this test; the existing hourly task remains disabled. No local daemon or Mac process is required. Eleven focused main-webhook tests, four relay tests, TypeScript and production builds pass. These checks do not establish sustained reliability, and provider/source imports were not retested in this activation turn. Brief delivery remains disabled/on-demand.

References: [Telegram webhook delivery](https://core.telegram.org/bots/api#setwebhook), [Cloudflare request lifetime](https://developers.cloudflare.com/workers/platform/limits/). The request remains open while Oron generates; generation is not left solely to the short post-response `waitUntil` lifetime.
