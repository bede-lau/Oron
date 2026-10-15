# Oron Telegram ingress

This companion Site receives immediate Telegram webhooks and forwards them to the existing owner-private Oron Site. It has no user interface, database, bot token, model API key or provider credentials. All routes except `POST /api/telegram/webhook` return errors. That route requires Telegram's secret header, bounded JSON and a valid update ID. The private assistant still checks the paired Telegram user and chat and deduplicates updates.

Runtime secrets: `TELEGRAM_RELAY_SECRET` and `ORON_SERVICE_ACCESS`. The target origin is fixed in `lib/telegram-relay.mjs`; caller URLs, cookies and authorization headers are not forwarded. Service access is sent only to that private Oron origin. Never commit these values. If the private Site service bearer changes, replace this relay's secret and redeploy it.

The relay waits for private processing to complete and returns no private data. Non-success upstream responses become a generic 503 so Telegram can retry; redirects are never followed. It does not acknowledge first and depend on a short post-response background lifetime. The private queue's sending/uncertain states prevent blind duplicate delivery.

Run `node --test tests/telegram-relay.test.mjs`, TypeScript, and the Sites production build. Deploy through the Sites source helper; preserve this relay's explicitly approved public ingress audience and the main Oron's private audience. The public root intentionally returns 404.

References: [Telegram webhook delivery](https://core.telegram.org/bots/api#setwebhook), [Worker request lifetime](https://developers.cloudflare.com/workers/platform/limits/).
