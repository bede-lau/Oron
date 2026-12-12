# Oron

Oron is a private, single-owner personal assistant. It answers questions using connected personal sources, researches the public web, helps compare purchases, prepares form drafts for review, creates a morning brief, and maintains a reviewed personal wiki. The web app supports text, image, and document attachments. Telegram can provide paired access to the same assistant.

Oron is deployed as a private ChatGPT Site. Its Next.js/React application runs on the Sites runtime, with Cloudflare D1 and R2 for persistent application data. The current private app is [oron-assistant-260929](https://oron-assistant-260929.bedelau59.chatgpt.site).

## App areas

- **Chat:** persistent conversations, source-aware answers, public web research, and selected-source mode.
- **Agents:** built-in skills, task and action activity, and reviewable proposed actions.
- **Brief:** timezone-aware brief preferences, quiet hours, source watches, and follow-up controls.
- **Drafts:** editable form answer drafts and review of proposed actions before approval or execution.
- **Memory:** owner-managed profile facts, reviewed wiki notes, and correction proposals linked to saved answers, with provenance and forgetting controls.
- **Sources:** connected-source status, bounded source browsing, and saved evidence.
- **Settings:** integrations, Telegram pairing, brief delivery, model routing, metrics, and appearance.

The current read-only source integrations include GitHub, Notion, Gmail, Google Drive, and Google Calendar. Access is limited to the connected account's permissions and the scopes/ranges selected in Oron. Shopping is research only: there are no purchase or payment tools. Form submission is limited to the configured internal pilot; unsupported external forms require manual handoff. Generated wiki notes and action drafts require owner review.

Evidence and source records remain available in the web app. Telegram replies and scheduled briefs use the same grounded answers without showing a separate source list; follow-up/watch notifications also omit appended source URLs. Action receipts keep direct verified result links. Telegram requires a configured bot token and owner pairing. Immediate incoming chat requires a secret-validated webhook relay or an authorized poller. Briefs and follow-ups also need an active trigger and a paired Telegram account; enabling Telegram alone does not schedule delivery.

## Complete an action in chat

Ask for an email, a timed or all-day Calendar event, a Google Task, or a text append to a shared Notion page. For example, “Put Renew Gemini on my calendar on 18 October 2027, all day” prepares a date-only Calendar event. Explicit Google Tasks requests use the separate Tasks provider.

Oron reads current connection capabilities, prepares one exact action, and shows its complete contents and verified destination. Choose **Approve & run** to authorize that revision once. The card then shows the provider record ID, verification time, and result link. Telegram offers the same review through a short-lived button bound to the linked owner and exact review message. Conversational “yes” is not an execution approval.

Google Tasks requires its additional Google OAuth permission; reconnect from Action review if it is not granted. Existing Calendar permission continues to support all-day events. Ambiguous execution results stay **unknown** and offer **Check status**, which reads the provider without resending. Multiple external writes require separate reviewed actions. See [the action contract and derived personal-agent risks](docs/PERSONAL-AGENT-COMPLETION.md).

## Development

Requirements: Node.js 22.13 or later. From this directory:

```sh
npm run install:ci
npm run dev
```

The local preview uses the Sites development authentication mock. Use it to work on the app, not to validate production identity or private service access. Available package scripts:

| Command | Purpose |
| --- | --- |
| `npm run install:ci` | Install locked dependencies with the repository's install wrapper. |
| `npm run dev` | Start the local app preview. |
| `npm run build` | Build the app with the configured framework wrapper. |
| `npm run start` | Start the built app in local Wrangler mode. |
| `npm run lint` | Run ESLint. |
| `npm run test:backend` | Run backend tests. |
| `npm run test:evaluations` | Run local paired task-quality evaluations and real answer-path fixtures with intercepted provider calls. |
| `npm run db:generate` | Generate database artifacts with Drizzle Kit. |

The app checkout is the source for the private Sites deployment. Publish through the native Sites source/build/package workflow and keep the Sites source checkout aligned with the outer repository snapshot. Preserve the private Site audience and `SITE_OWNER_PRIVATE=true`. The local preview does not reproduce all production Sites dispatch and identity boundaries.

## Configuration and connections

Never commit credentials. For local development, put runtime values in the ignored `.dev.vars`; configure production secrets through private Sites environment settings. The runtime recognizes these variable names (values are intentionally omitted):

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | OpenAI Responses API access. |
| `TOKEN_ENCRYPTION_KEY` | Encrypt saved provider credentials and private settings. |
| `SITE_OWNER_PRIVATE` | Require the private owner Site configuration. |
| `SITE_ORIGIN` | Canonical published Site URL, including the Google OAuth callback origin. |
| `OPENAI_MODEL_FAST`, `OPENAI_MODEL_DEFAULT`, `OPENAI_MODEL_REASONING` | Optional model routing choices. |
| `OPENAI_REASONING_ENABLED` | Enable optional reasoning escalation. |
| `OPENAI_MAX_OUTPUT_COST_USD`, `OPENAI_OUTPUT_RATES_JSON` | Optional configured output-cost ceiling and per-model output rates. |
| `TELEGRAM_BOT_TOKEN` | Optional runtime bot token; a token may also be saved in Oron settings. |
| `TELEGRAM_WEBHOOK_URL`, `TELEGRAM_WEBHOOK_SECRET` | Configure the public relay callback and shared webhook secret. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional runtime Google OAuth client credentials; credentials may also be configured in Oron settings. |
| `AUTOMATION_SECRET` | Authenticate automation endpoints. |
| `SERVICE_TICKS_ENABLED` | Enable supported private service tick routes. |

GitHub public repositories can be connected without a token; private repository access requires an appropriately scoped credential. Share the intended Notion pages with the read integration. Google connections need Gmail, Drive, and Calendar APIs enabled as applicable, OAuth test users where required, and the exact redirect URI `<SITE_ORIGIN>/api/google/callback`. A Google or ChatGPT subscription does not provide an OAuth client secret.

Saved provider tokens are encrypted with owner-bound authenticated data and are not returned to the client or supplied as model context. Oron's connection settings show which integrations are configured and their access status.

## Telegram and scheduled work

Personal WhatsApp and Telegram reply drafting is available in Settings → Personal reply drafts, disabled until connected and enabled by the owner. It prepares source-backed replies for exact Telegram review, editing, rejection and approval before a send. Personal Telegram intake uses a connected Business Bot; personal WhatsApp intake uses an optional unofficial linked-device companion. See [setup, limits and reliability](docs/PERSONAL-INBOX.md) before activation. See the canonical root release report for current deployment and account verification results.

For interactive incoming Telegram chat while the Site is closed, configure a public relay at the HTTPS `TELEGRAM_WEBHOOK_URL` and a matching `TELEGRAM_WEBHOOK_SECRET` on the relay and private Site. The relay should forward only the Telegram webhook path into the private Site. Oron's Telegram setup registers the callback and checks Telegram's webhook status. Incoming updates are owner-filtered and deduplicated. Webhook setup does not itself enable brief or reminder scheduling.

Private service routes support bounded source refresh and delivery work when the Sites service-access boundary and `SERVICE_TICKS_ENABLED` are configured. The `POST /api/service/tick` route processes a bounded update batch; `POST /api/service/state` exports app-owned vault notes, and the `/api/service/vault` routes stage complete snapshots or accept app-note edits. Vault routes require both the Sites service bearer for Dispatch and the separate paired vault token for Oron. The `/mcp` route exposes private status and an update tick through the platform-managed Site plugin. These routes do not grant provider consent or create a schedule. Configure and verify a supported trigger separately; delivery may wait until its next tick. Automation endpoints additionally require `AUTOMATION_SECRET`.

Delivery receipts distinguish retryable failures from sends with an uncertain outcome, so uncertain deliveries are not blindly replayed. Check the Brief screen's trigger and delivery status. Gemini Notebook integration is deferred.

## Local vault bridge

The optional `scripts/vault-sync.mjs` bridge syncs selected Desktop/2nd Brain Markdown with Oron's app-owned notes. Check the configured scope without uploading:

```sh
node scripts/vault-sync.mjs --check
```

The manual bridge accepts `serviceToken` and `vaultToken` together as hidden stdin JSON. The scheduled Mac bridge keeps the two credentials in separate owner-only files. After pairing in Sources, use `node scripts/vault-sync-macos.mjs --set-service-token` to provision or replace the raw Sites bearer via its hidden prompt. Rotation keeps the existing Mac pairing and enrollment. Use `--install` when first scheduling the bridge or updating previously installed scripts, and `--status` to check it. Original vault Markdown stays untouched. App-owned exports are written under the Oron subfolder, with revision conflicts preserved for review.

## Code layout and contributions

- `app/`: screens, chat interface, API routes, and app styles.
- `lib/oron/`: retrieval, assistant orchestration, providers, Telegram, scheduling, and persistence.
- `components/`: shared interface components.
- `migrations/`: database migrations; `public/`: static assets.
- `scripts/`: local development, installation, and vault tools; `tests/`: backend coverage.

Keep changes focused, update the relevant documentation, and keep source selection, owner authorization, and review-before-action boundaries intact. `npx tsc --noEmit` checks TypeScript. Run the relevant backend tests when verifying behavior; do not use real provider credentials or send live Telegram messages as part of routine automated checks.

## Learning from corrections

Choose **Correct memory** beside a saved answer, or open **Memory → Proposals**. Select the answer, choose an existing memory or a new one, and write the corrected details. Submitting creates a proposal; **Approve** applies the reviewed change and **Reject** leaves active memory unchanged. The proposal shows the previous and proposed text. Changed or unavailable evidence requires a fresh correction. Older answers are resolved directly rather than being limited to the recent activity list.

The local task-evaluation runner compares actual executor outputs against explicit facts, exact identifiers, source provenance, abstention and action-claim checks. Its workflow fixtures exercise Oron's answer path and the memory proposal lifecycle without outbound model calls. These checks do not establish general semantic correctness or measured live-model improvement. See [learning behavior and evaluation contracts](docs/LEARNING.md).

## Project notes

The outer repository contains product, build, QA, and design references. Start at the [repository README](../README.md) for those links. This project does not currently declare a license.
