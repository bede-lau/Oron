# Inbound provider ingress on the Vercel host

Branch `codex/oron-vercel-webhooks`, cut from `b70d870` on `codex/oron-vercel-attachments`. Everything here is implemented and verified with fixture stores, intercepted providers and synthetic data. Nothing was deployed, no provider setting was read or changed, and no live call was made. The relay Site and its registration are untouched.

## What the baseline does (verified by reading and by running it)

| Provider | Baseline path | Authentication | Bounds |
| --- | --- | --- | --- |
| Telegram | Telegram calls the public relay Site (`telegram-relay/lib/telegram-relay.mjs`), which forwards to `POST /api/telegram/webhook` on the private Site with the Sites service bearer. The handler is `webhookRequest` in `site/lib/oron/telegram.ts`, reached through the catch-all inside `fencedApi`. | `X-Telegram-Bot-Api-Secret-Token`, constant-time, in the relay and again in the handler | Relay: exact path with no query, `POST`, `application/json`, 150,000 bytes, JSON with a safe-integer `update_id`. Handler: 150,000 characters |
| WhatsApp | The Baileys sidecar (`site/scripts/personal-inbox-bridge`) on the owner's machine posts to `/api/service/inbox/*`. There is no Meta webhook in the source (no verify token, Graph API or `X-Hub-Signature`). | Sites edge bearer, then `serviceOwner()` | `eventBody` limits; one 4 MiB image |

The relay answers only `OK` (200) or `Request unavailable.` and maps every handler failure to 503 so Telegram retries. The handler stores the update in `telegram_updates` before generation, claims it, answers 503 while it is `pending`, `processing` or `sending`, and treats an ambiguous send as terminal (`uncertain`). Student updates are tried first (`studentTelegramUpdate`), then inbox business updates and review callbacks, then the owner's paired private chat.

Two baseline facts that matter for the move:

- `configuredWebhookUrl` accepts only an HTTPS `*.chatgpt.site` URL with the exact path, so the baseline cannot register a Vercel destination.
- The Vercel composition exposes only `SITE_ORIGIN` and `ORON_CUTOVER_FENCE` through `env`. `TELEGRAM_BOT_TOKEN`, `TOKEN_ENCRYPTION_KEY` and the model settings are not readable in a compiled Vercel build until the production composition, which is being built separately, exposes them.

## Telegram on the Vercel host

- **Route.** `site/app/api/telegram/webhook/route.ts`. On Sites it hands the request to the catch-all, unchanged. On the Vercel host it runs `telegramIngress` in `site/lib/host/vercel/telegram-ingress.ts`. `maxDuration` is 300 seconds because the handler answers after generation and delivery (the relay allows 180).
- **Order.** Path with no query (404), `POST` (405), settings present (503), routed origin equals `SITE_ORIGIN` (404), secret (401), `application/json` (415), body at most 150,000 bytes (413), JSON with a safe-integer `update_id` (400), then the write admission (`fencedApi`, admission kind `telegram`), then `acceptTelegramUpdate`. The routed origin is `https://` plus `Host`; forwarding headers and `request.url` are not consulted.
- **Answers.** As the relay: `OK` or `Request unavailable.`, `Cache-Control: no-store`, and 503 for any handler failure. A freeze refusal keeps its `Retry-After`.
- **Handler.** `acceptTelegramUpdate(update, ctx)` is the part of `webhookRequest` after the secret check, now exported. `webhookRequest` calls it, so Sites behaviour is the same code. Owner resolution, pairing, student and business handling, deduplication and delivery states are not changed.
- **Registration.** On the Vercel host `registerWebhook` accepts only `TELEGRAM_WEBHOOK_URL` equal to `${SITE_ORIGIN}/api/telegram/webhook`. On Sites the relay rule is unchanged.

## WhatsApp on the Vercel host

The path is the signed inbox ingress built on the attachments branch (`docs/vercel-runtime/ATTACHMENTS.md`, "Signed inbox ingress"): the sidecar signs each request, the server checks origin, proof, owner and nonce inside the write admission, and every answer is receipted. No Meta webhook was added.

## Settings

Names only. None was created or read from a real environment.

| Name | Where | Purpose |
| --- | --- | --- |
| `ORON_TELEGRAM_INGRESS` | Vercel runtime | `direct` turns the Telegram route on. New |
| `TELEGRAM_WEBHOOK_SECRET` | Vercel runtime (process environment and through the production composition) | Telegram `secret_token`; 16 to 256 characters of `A-Z a-z 0-9 _ -`. Existing name. The ingress and the handler's registration both read it |
| `TELEGRAM_WEBHOOK_URL` | through the production composition | must equal `${SITE_ORIGIN}/api/telegram/webhook`. Existing name |
| `SITE_ORIGIN` | Vercel runtime | canonical HTTPS origin. Existing |
| `TELEGRAM_BOT_TOKEN` or the owner's sealed token with `TOKEN_ENCRYPTION_KEY`; model settings | through the production composition | needed by the handler to answer. Not exposed by the fixture composition |
| `ORON_INBOX_INGRESS`, `ORON_INBOX_INGRESS_SECRET`, `ORON_INBOX_INGRESS_OWNER` | Vercel runtime | WhatsApp sidecar ingress (confirmed names) |
| `ORON_INBOX_INGRESS_SECRET`, `ORON_SITE_ORIGIN` | sidecar machine | signing and target |
| `TELEGRAM_RELAY_SECRET`, `ORON_SERVICE_ACCESS` | relay Site | unchanged; kept until acceptance |

## Verification

| Behaviour | State | Evidence |
| --- | --- | --- |
| Each scenario gives the same status, body, stored row, provider calls and model calls through the relay plus Sites handler and through the Vercel ingress: owner update and duplicate; owner text; 13 refusals (secret, content type, byte bound, JSON, update id, method, query); non-owner, group, bot and channel senders; business connection, message, edit, delete and callbacks; still processing 503; failure before send then retry; ambiguous send is `uncertain` and never resent | verified (fixture store, intercepted Bot API, stubbed model; the relay's own code) | `site/tests/telegram-ingress.test.ts` (9) |
| Frozen source: 503 on both hosts, no row, no provider call, no admission left; accepted after the thaw | verified (fixture, fence on) | same file |
| Vercel only: each missing or malformed setting is 503; five other hosts are 404 with forwarding headers naming the configured origin; the Sites bearer is 401 | verified (fixture; five mutation checks) | same file |
| Registration: Vercel registers only its own webhook and makes no provider call for another destination; Sites still requires the relay | verified (fixture, intercepted `setWebhook`) | same file |
| Compiled `next start`: Telegram route off by default and with the secret alone; with settings, nine gates, an ignored update acknowledged twice, the secret absent from logs | verified (local compiled build) | `site/tests/vercel-webhooks.e2e.mjs` |
| Compiled `next start`: signed sidecar ingress off by default; Sites bearer, wrong secret and moved operation 401; other host 421; a valid proof reaches the operation and is receipted; replay 401; enrollment for another owner 409 | verified (local compiled build) | same file |
| Provider dispatch, deduplication and delivery states inside a compiled Vercel build | **not verifiable yet**: the composition exposes no bot token or model setting | |
| Student Telegram through the direct Vercel ingress, synthetic students: wrong secret changes nothing; `/start` proof then browser confirmation links and sends nothing; a linked student's message gets exactly one delivery, a duplicate none, an unlinked chat none; a superseded link and a confirmation against a stale version are refused with nothing sent; group, other sender, bot and the other student's token link nothing; a store with no owner stores and sends nothing | verified (fixture store, intercepted Bot API) | `site/tests/student-telegram-ingress.test.ts` (3) |
| Student dining hand-off (`acbb17b`, PR #215) through the ingress | **not in this source**: `acbb17b` is on `main` only and this branch is based on `1089982`. To be covered when the branches are integrated | |
| Compiled route with a dispatch-mock composition (bot token and model reachable, providers intercepted) | **final gate, open**: needs the production composition | |
| Anything on the real platform or against Telegram | **not run** | |

## Needs hosted confirmation

- Telegram reaches a Vercel function directly: no deployment protection, bot challenge or redirect in front of `/api/telegram/webhook`, and the header `X-Telegram-Bot-Api-Secret-Token` arrives unchanged.
- The function's `Host` is the domain Telegram addressed.
- The function may run for the time generation needs (`maxDuration` 300 on the project's plan), and work handed to `waitUntil` finishes.
- `max_connections: 1` with a function that answers after generation behaves as it does on Sites.

## One-webhook cutover and rollback

Telegram holds exactly one webhook per bot, so the switch is one `setWebhook` call. The relay Site stays deployed and configured throughout.

Preconditions, all without touching Telegram:

1. The production composition exposes the handler's settings on Vercel, and the Vercel store is the restored one (same `owner`, same `telegram_updates`, same settings rows).
2. `TELEGRAM_WEBHOOK_SECRET` on Vercel is the value the relay and the Site hold today. Keeping one value is what makes rollback a single call.
3. `ORON_TELEGRAM_INGRESS` is unset. Check `POST /api/telegram/webhook` on the canonical origin answers 503.
4. Set `ORON_TELEGRAM_INGRESS=direct` and `TELEGRAM_WEBHOOK_URL=${SITE_ORIGIN}/api/telegram/webhook`. Check: no secret 401; correct secret with `{"update_id":0}` from a synthetic sender 200 `OK`; another host 404.

Cutover:

5. Record `getWebhookInfo` (URL, pending count, last error). It must show the relay URL.
6. Freeze writes on Sites with the cutover freeze. From here the relay answers 503 and Telegram keeps the updates queued.
7. Complete the store transfer and verification that the cutover plan requires.
8. From the Vercel app, as the owner, run `POST /api/telegram/webhook-register`. It calls `setWebhook` with the Vercel URL and the same secret, and confirms with `getWebhookInfo`.
9. Send `/help` from the paired account. Accept when one reply arrives, `telegram_updates` on Vercel shows that update `done`, and `getWebhookInfo` shows the Vercel URL with no last error. Updates queued during the freeze are delivered to Vercel in order; their ids are new to the restored store only if they were never stored on Sites, and a stored one is not replayed.

Rollback (any time before the relay is retired). Until the webhook is repointed Vercel can still receive real traffic, so the Vercel writer is closed first and Sites stays frozen until the stores agree. Sites has been frozen since step 6 and is not thawed before step 16.

10. Stop inbound delivery on Vercel: unset `ORON_TELEGRAM_INGRESS` (and `ORON_INBOX_INGRESS` for the sidecar). `POST /api/telegram/webhook` now answers 503 before any store access, so Telegram keeps new updates queued and retries them. The webhook still points at Vercel.
11. Freeze the Vercel store with the cutover freeze and wait for `drained` with zero admissions. This closes every other writer (browser, scheduler, sidecar) and lets in-flight updates finish or fail. No update may remain mid-flight: every `telegram_updates` row on Vercel is then `done`, `failed`, `uncertain`, or a `pending`, `processing` or `sending` row whose admission has ended.
12. Reconcile everything Vercel accepted since step 8 into the frozen Sites store, using the cutover transfer in the reverse direction (not a hand edit). This is required, not optional, and includes:
    - every `telegram_updates` row, with its status, attempts and reply. Terminal ids (`done`, `failed`, `uncertain`) so a redelivered update is never answered twice; `uncertain` stays `uncertain` and is never resent; `pending`, `processing` and `sending` rows keep their state so Telegram's retry of that update resumes or is refused exactly as it would have been on Vercel;
    - conversations, turns, actions and their outcomes, settings, student bindings and inbox state written in that window, including pending and uncertain inbox deliveries.
13. Verify parity before anything else changes: the transfer's digest of the Vercel source equals the digest of what Sites now holds, and the count and per-status set of `telegram_updates` ids match. If they do not, stop here with both stores frozen and the webhook still on Vercel (Telegram is queueing, nothing is lost) and resolve the difference.
14. Repoint the single webhook while both writers are closed. This is an operator-side change that must be explicitly authorized: one `setWebhook` call with the relay URL, the unchanged secret and the same `allowed_updates` and `max_connections: 1`, made by the operator with the bot token. It cannot be made through the app's `webhook-register` action, which is a write on a frozen store. Confirm with `getWebhookInfo` that the URL is the relay's. The relay answers 503 while Sites is frozen, so Telegram keeps queueing.
15. Leave the Vercel store frozen and its ingress settings unset. Do not thaw Vercel.
16. Thaw Sites only now, after parity (step 13) and the repoint (step 14). Queued updates arrive through the relay in order; ids that Vercel already handled are found in the reconciled rows and are not answered again.
17. Accept the rollback as in step 9, against Sites: `/help` gets one reply, the row is `done` on Sites, `getWebhookInfo` shows the relay URL with no last error, and the pending count falls to zero.

Retire the relay only after acceptance: remove its two secrets and its deployment, then rotate `TELEGRAM_WEBHOOK_SECRET` with one more `webhook-register`.

The WhatsApp sidecar has no provider-side registration. Its cutover is the sidecar's own environment: set `ORON_SITE_ORIGIN` to the Vercel origin and `ORON_INBOX_INGRESS_SECRET`, restart it. On rollback it is stopped before step 10, its inbox state is part of the reconciliation in step 12, and it is restarted against the Sites origin without the secret only after step 16. The sidecar keeps undelivered events in its spool across the switch.

## Commands

```
cd site
node --experimental-loader ./tests/node-loader.mjs --test tests/telegram-ingress.test.ts tests/student-telegram-ingress.test.ts tests/telegram-webhook.test.ts tests/inbox-image-event.test.ts
(cd ../telegram-relay && node --test tests/telegram-relay.test.mjs)
npm run build:vercel && node --test tests/vercel-webhooks.e2e.mjs
npx tsc --noEmit -p . && npm run build && npm run test:backend
```
