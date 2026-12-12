<p align="center"><img src="site/public/images/oron-avatar-v1.webp" width="220" alt="Oron avatar: a small ringed planet" /></p>

<p align="center">
  <b>One owner. Connected sources. A draft, until you approve the exact write.</b><br/>
  <sub>Next.js on a private ChatGPT Site, with Cloudflare D1 and R2. Each chat turn is one required OpenAI function call. Mail, calendar, tasks, and Notion stay reviewable until then.</sub>
</p>

<p align="center">
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js-16.3.4-111?style=flat-square&logo=nextdotjs&logoColor=white"/>
  <img alt="React" src="https://img.shields.io/badge/React-19.2-111?style=flat-square&logo=react&logoColor=white"/>
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.9-111?style=flat-square&logo=typescript&logoColor=white"/>
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind-4.2-111?style=flat-square&logo=tailwindcss&logoColor=white"/>
  <img alt="Cloudflare D1 and R2" src="https://img.shields.io/badge/Cloudflare-D1%20%C2%B7%20R2-19c37d?style=flat-square&logo=cloudflare&logoColor=white"/>
  <img alt="Drizzle" src="https://img.shields.io/badge/Drizzle-0.45-19c37d?style=flat-square"/>
  <img alt="OpenAI Responses API" src="https://img.shields.io/badge/OpenAI-Responses%20API-111?style=flat-square&logo=openai&logoColor=white"/>
  <img alt="Node.js" src="https://img.shields.io/badge/Node-%3E%3D22.13-19c37d?style=flat-square&logo=nodedotjs&logoColor=white"/>
</p>

<p align="center">
  <img src="oron-preview.png" alt="Oron chat with one source selected and a citation chip under the answer" width="100%"/>
</p>

---

## ▍The problem

Mail, files, calendar, notes, and a local vault do not share a search box. A general chat model will still answer, and it will treat "yes" as permission to send.

Oron is a private assistant for one owner. It answers from the accounts that owner connected, from public web research, and from a reviewed personal wiki. Anything that writes to an account is prepared as one exact draft. **Approve & run** authorizes that revision once. A conversational "yes" does not.

The web app is Chat, Agents, Morning brief, Drafts, Memory, Sources, and Settings. Telegram can reach the same assistant after bot setup and owner pairing. Shopping is research only.

## ▍The pipeline at a glance

`routeUserTurn` runs before any request parser or connector. It calls the OpenAI Responses API with `tool_choice: required` and `parallel_tool_calls: false`. The model is `OPENAI_MODEL_FAST`, or `gpt-6-luna` when that variable is unset. The call is a plan. Executors still check dates, scopes, payloads, and provider state. `MODEL_FIRST_ROUTER` defaults to on. Set it to `false` to roll back to the older branches. Many tests set that flag so they can exercise those branches alone.

`search_public_web` is omitted when public search is off, or when the owner has selected a source scope.

```mermaid
flowchart LR
    classDef input fill:#0b0f0e,stroke:#19c37d,color:#e8f3ec,stroke-width:1.5px
    classDef stage fill:#ffffff,stroke:#111,color:#111,stroke-width:1px
    classDef model fill:#111,stroke:#111,color:#fff,stroke-width:1px
    classDef output fill:#19c37d,stroke:#0b3d31,color:#04120d,stroke-width:1.5px

    IN["Web message<br/>or paired Telegram"]:::input --> GATE["Validate the turn<br/>load this conversation"]:::stage
    GATE --> ROUTER["Responses API<br/>one required function"]:::model

    ROUTER --> SOCIAL["reply_directly<br/>answer_with_context"]:::stage
    ROUTER --> READ["search_personal_sources<br/>search_public_web<br/>calendar availability or agenda"]:::stage
    ROUTER --> DRAFT["prepare_calendar_booking<br/>prepare_external_action"]:::stage
    ROUTER --> STATUS["check_action_status<br/>cancel_action"]:::stage

    READ --> SYNTH["Synthesis call<br/>when the evidence answer needs one"]:::model
    SYNTH --> CITE["Citation and guarded save<br/>sources stay in the web app"]:::output
    DRAFT --> REVIEW["Review card<br/>exact payload and destination"]:::output
    REVIEW --> RUN["Approve & run once<br/>then a provider receipt"]:::output
```

| Tool | What the turn may start |
| --- | --- |
| `reply_directly` | A short social reply. Factual answers and action claims stay on other tools. |
| `answer_with_context` | An answer from profile, conversation, or memory, or text written in chat for the owner to copy. |
| `search_personal_sources` | A read of the providers named in the call: `gmail`, `drive`, `notion`, `github`, `vault`, `memory`, `wiki`. |
| `search_public_web` | Public research. Removed from the tool list when web is off or a source scope is selected. |
| `check_calendar_availability` | A live calendar free/busy read. |
| `read_calendar_agenda` | A live read of calendar events. |
| `prepare_calendar_booking` | A calendar draft. Fields are validated after the model returns them. |
| `prepare_external_action` | A reviewable email, task, Notion append, or other supported write. The tool does not claim the write happened. |
| `check_action_status` | A status read. Ambiguous results stay unknown and can be checked again without resending. |
| `cancel_action` | Cancel a draft or pending action. |

Telegram pairing, `/start`, review buttons, and approval callbacks stay on their own checks. They are not routed as chat.

Personal-source reads are limited to the connected account and the scopes selected in Oron. GitHub public repositories can be connected without a token. Private repository access needs a scoped credential. Notion pages have to be shared with the read integration. Google uses the redirect `<SITE_ORIGIN>/api/google/callback`. A Google or ChatGPT subscription does not supply an OAuth client secret.

## ▍The demo

The private app named in the source docs is [oron-assistant-260929](https://oron-assistant-260929.bedelau59.chatgpt.site). It is owner-private. The local preview uses a different database, so a working localhost does not show production connections.

These stills are files already in the repository. They are interface evidence, not a benchmark.

<table>
<tr>
<td width="50%"><img src="oron-preview.png" alt="Desktop chat with a source chip and a citation"/><br/><sub><b>Chat.</b> One source selected. The answer keeps a citation chip. Web can be left on auto.</sub></td>
<td width="50%"><img src="evidence/live-source-citation.jpg" alt="Mobile chat citing a saved note and a public page"/><br/><sub><b>Citations.</b> A selected-source reply and a public page, both linked from the message. Telegram replies omit this source list.</sub></td>
</tr>
<tr>
<td><img src="evidence/ui-delivery-mobile.jpg" alt="Morning brief with scheduled delivery off"/><br/><sub><b>Brief.</b> Preferred time and quiet hours are saved. This still shows <b>On demand · schedule off</b>. Enabling Telegram does not by itself schedule delivery.</sub></td>
<td><img src="evidence/ui-vault-mobile.jpg" alt="Memory wiki with an import from exported notes"/><br/><sub><b>Memory.</b> Profile memory and a knowledge wiki. Import accepts exported <code>.md</code> notes, 50 files max, 25 KB each.</sub></td>
</tr>
<tr>
<td><img src="evidence/live-form-receipt.jpg" alt="Internal test form receipt in Drafts"/><br/><sub><b>Drafts.</b> The committed still is the internal pilot receipt, titled "Release QA — internal receipt". The card says only the internal test form is supported for a one-use submission. Other forms are a manual handoff.</sub></td>
<td><img src="site/public/illustrations/morning-brief.png" alt="Paper illustration used by the morning brief"/><br/><sub><b>Illustration.</b> Static art shipped in <code>site/public/illustrations/</code>, not a capture of a sent brief.</sub></td>
</tr>
</table>

```mermaid
sequenceDiagram
    autonumber
    actor Owner
    participant App as Web or paired Telegram
    participant Router as routeUserTurn
    participant Model as Responses API
    participant Exec as Executor

    Owner->>App: message, optional attachment
    App->>Router: this conversation, scope, pending draft
    Router->>Model: one required function call
    Model-->>Router: tool name and arguments
    alt read, social, or in-chat writing
        Router->>Exec: search, calendar read, or reply
        Exec-->>Owner: answer, citations kept on the web
    else write
        Router->>Exec: prepare one draft
        Exec-->>Owner: full payload and destination
        Owner->>Exec: Approve & run
        Exec-->>Owner: provider record, or unknown plus Check status
    end
```

Saved provider tokens are encrypted with owner-bound authenticated data. They are not returned to the client and are not placed in model context.

## ▍Run it

Requirements: Node.js 22.13 or later, from `site/package.json`. There is no Makefile and no Python requirements file. The app starts through `site/scripts/run-framework.mjs` (vinext on the Sites runtime).

```sh
git clone https://github.com/bede-lau/Oron
cd Oron/site
npm run install:ci
npm run dev
```

Working from another coding environment or account? See [CONTRIBUTING.md](CONTRIBUTING.md) for GitHub access, the CI checks, a credential-free local smoke test, private staging, and the release handoff.

The local preview uses the Sites development authentication mock. Use it to work on the app. It does not validate production identity or private service access. Model routing throws if `OPENAI_API_KEY` is missing, so a preview without that key is not a working assistant. Put secrets in the ignored `site/.dev.vars`, or in private Site environment settings. Never commit them.

| Command | Purpose |
| --- | --- |
| `npm run install:ci` | Install locked dependencies with the repo install wrapper. |
| `npm run dev` | Start the local app preview. |
| `npm run build` | Build with the framework wrapper. |
| `npm run start` | Serve the build with local Wrangler on `127.0.0.1`. |
| `npm run lint` | ESLint, ignoring `dist` and `.next`. |
| `npm run test:backend` | Backend `node:test` suite via `tests/node-loader.mjs`. |
| `npm run test:inbox` | Inbox tests only. |
| `npm run test:evaluations` | Local task-quality fixtures with intercepted provider calls. |
| `npm run bench:memory` | Memory benchmark suite test. |
| `npm run bench:formation` | Memory formation live-path test file. |
| `npm run bench:injection` | Memory injection live-path test file. |
| `npm run db:generate` | Generate Drizzle artifacts for the SQLite schema. |

`npx tsc --noEmit` is the documented TypeScript check. It is not an npm script. Do not use real provider credentials or send live Telegram messages as part of routine automated checks.

`npm run test:evaluations` compares executor output with explicit facts, identifiers, provenance, abstention, and action-claim checks. It does not establish general semantic correctness or a measured live-model improvement. See [site/docs/LEARNING.md](site/docs/LEARNING.md).

### Runtime variable names

Values are omitted on purpose. The typed list is `OronEnv` in [site/lib/oron/store.ts](site/lib/oron/store.ts). Code also reads `OPENAI_OUTPUT_RATES_JSON` and `ORON_WORKFLOWS_ENABLED`.

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | OpenAI Responses API. |
| `OPENAI_MODEL_FAST`, `OPENAI_MODEL_DEFAULT`, `OPENAI_MODEL_REASONING` | Optional model routing. Fast defaults to `gpt-6-luna` in the router. Workflow planning falls back to `gpt-6-sol` when default is unset. |
| `OPENAI_REASONING_ENABLED` | Optional reasoning escalation. |
| `OPENAI_CHAT_SERVICE_TIER` | Optional. The value `fast` is applied only to an explicitly configured direct GPT-6 Luna or Sol request. The router call does not set a service tier. |
| `OPENAI_MAX_OUTPUT_COST_USD`, `OPENAI_OUTPUT_RATES_JSON` | Optional output-cost ceiling and per-model rates. |
| `OPENAI_TRANSCRIBE_MODEL` | Voice transcription model. Code falls back to `gpt-4o-mini-transcribe`. |
| `MODEL_FIRST_ROUTER` | Set to `false` to disable the model-first router. |
| `ORON_WORKFLOWS_ENABLED` | Set to `false` to skip adaptive workflow planning. |
| `GENERATION_FALLBACK_API_KEY`, `GENERATION_FALLBACK_BASE_URL`, `GENERATION_FALLBACK_MODEL`, `GENERATION_FALLBACK_USD_PER_MILLION_OUTPUT`, `GENERATION_FALLBACK_USE_PRIMARY_KEY` | Optional second generation provider. |
| `TOKEN_ENCRYPTION_KEY` | Encrypt saved provider credentials and private settings. |
| `SITE_OWNER_PRIVATE` | Require the private owner Site configuration. |
| `SITE_ORIGIN` | Canonical published Site URL, including the Google OAuth callback origin. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional Google OAuth client. Credentials can also be saved in Oron settings. |
| `TELEGRAM_BOT_TOKEN` | Optional bot token. A token can also be saved in settings. |
| `TELEGRAM_WEBHOOK_URL`, `TELEGRAM_WEBHOOK_SECRET` | Public relay callback and shared webhook secret. The secret must be at least 16 characters before the relay is treated as available. |
| `AUTOMATION_SECRET` | Authenticate automation endpoints. |
| `SERVICE_TICKS_ENABLED` | Enable supported private service tick routes. |
| `SCHEDULER_SECRET` | Shared HMAC secret for `POST /api/scheduler/tick`. The scheduler process needs at least 32 characters. |

### Optional processes

These are separate from `npm run dev`. The scheduler sends no ticks, and the relay serves no webhooks, until their variables are set. The commands below are the scripts and files in each package.

**Scheduler** (`scheduler-service/`, Node 20+). Signs an empty tick to the Site. It stores no owner data. Opt-in requires `ENABLED=true`, `ORON_SITE_URL`, and `ORON_SCHEDULER_SECRET`. Private Sites also need `ORON_SITE_ACCESS_TOKEN`. Optional: `ORON_TICK_INTERVAL_MS` (15 seconds to 1 hour, default 60 seconds), `ORON_STATE_FILE`, `PORT` (health on 8787). Loopback HTTP is accepted only with `ORON_ALLOW_HTTP_FIXTURE=true`.

```sh
cd scheduler-service
npm start          # node index.mjs
npm test           # node --test tests/*.test.mjs
```

A `Dockerfile` is included. Stopping the process leaves the Site without scheduled wakeups.

**Telegram relay** (`telegram-relay/`). Forwards `POST /api/telegram/webhook` to the private Site. It has no UI, database, bot token, or model key. Runtime names: `TELEGRAM_RELAY_SECRET`, `ORON_SERVICE_ACCESS`. The public root is written to return 404.

```sh
cd telegram-relay
node --test tests/telegram-relay.test.mjs
```

**2nd Brain vault sync**, from `site/` on the Mac that holds `~/Desktop/2nd Brain`:

```sh
node scripts/vault-sync.mjs --check
node scripts/vault-sync-macos.mjs --prepare
```

`--check` counts Markdown captures without uploading. Paste the fingerprint printed by `--prepare` into **Oron → Sources → 2nd Brain vault → Pair Mac** while signed in as the owner. The Mac keeps the pairing secret in a file readable only by its account. The Site stores its fingerprint.

The private Site also needs its own Sites service-access bearer. On the enrolled Mac, run `node scripts/vault-sync-macos.mjs --set-service-token` and paste the raw Sites token at the hidden prompt. This saves it in an owner-only file separate from the pairing secret. Run the same command when the Sites token changes. The existing pairing, enrollment and scheduled job remain in place. If the Mac already runs an earlier bridge, run `--install` once from the updated source to replace its installed scripts.

```sh
node scripts/vault-sync-macos.mjs --install
node scripts/vault-sync-macos.mjs --status
```

The Mac job checks at login and every five minutes while awake and connected. A complete scan updates renamed paths and retires deleted captures and their old citation links. Remove the Mac's ability to sync in Sources with **Disconnect Mac**, or stop the local job with `--stop`. A replaced vault directory needs a new enrollment because a missing mount or another folder must never be interpreted as deleting every note. Original Obsidian files stay on the Mac. They are read by the bridge and uploaded to Oron as private source captures.

For the bidirectional Oron export workflow, run `node scripts/vault-sync.mjs` and provide both the private Sites token as `serviceToken` and the Mac pairing token as `vaultToken` in the hidden stdin JSON. Scheduled runs sync source captures only.

**Personal WhatsApp bridge** (`site/scripts/personal-inbox-bridge/`, Node 22.13+):

```sh
npm run check      # node bridge.mjs --check
npm run start      # node bridge.mjs --run
```

Personal reply drafts stay off until the owner connects and enables them. See [site/docs/PERSONAL-INBOX.md](site/docs/PERSONAL-INBOX.md).

Publish the app through the Sites source workflow and keep this repository's `site/` snapshot aligned with that source commit. Preserve the private Site audience and `SITE_OWNER_PRIVATE=true`. The canonical working copy named in [AGENTS.md](AGENTS.md) is `~/Desktop/Oron`. In that checkout, `site/` is also the ChatGPT Sites source repository. Push app-source commits from inside `site/`. Push this outer repository to GitHub (`bede-lau/Oron`). Do not push the outer repository to the Sites remote.

## ▍Repository map

```
Oron/
├── site/                         application source, also the Sites snapshot
│   ├── app/                      workspace UI, API catch-all, browser and composition routes
│   ├── lib/oron/                 turn router, retrieval, providers, Telegram, memory, actions
│   ├── components/               shared UI, vendored react-bits and reui
│   ├── db/ · drizzle/            SQLite schema and generated migrations
│   ├── scripts/                  install, dev wrapper, vault-sync, personal-inbox bridge
│   ├── tests/                    node:test suites and fixtures
│   ├── public/                   avatar, illustrations, favicon
│   ├── README.md                 setup and operations
│   └── PRODUCT.md                scope and production boundaries
├── telegram-relay/               webhook forwarder
├── scheduler-service/            optional signed tick
├── docs/                         research and dated verification
├── evidence/                     committed UI stills
├── AGENTS.md                     source alignment and voice
└── CONNECTION_SETUP.md           dated connection runbook
```

The workspace views (Chat, Agents, Morning brief, Drafts, Memory, Sources, Settings) are client pages on `/`. Other App Router entries under `site/app/` include `source/[id]`, `chat-source/[id]`, `browser`, `compositions`, and `mcp`.

| Doc | |
| --- | --- |
| [site/README.md](site/README.md) | Setup, connections, Telegram, vault bridge, learning |
| [site/PRODUCT.md](site/PRODUCT.md) | Product scope and what is not claimed |
| [site/docs/MODEL-FIRST-TURN-ARCHITECTURE-2026-10-22.md](site/docs/MODEL-FIRST-TURN-ARCHITECTURE-2026-10-22.md) | Router before and after the model-first shift |
| [site/docs/EXTERNAL-ACTIONS.md](site/docs/EXTERNAL-ACTIONS.md) | Reviewed Gmail send, Calendar event, and Notion append |
| [site/docs/PERSONAL-AGENT-COMPLETION.md](site/docs/PERSONAL-AGENT-COMPLETION.md) | Completion boundaries and risks |
| [site/docs/LEARNING.md](site/docs/LEARNING.md) | Corrections, proposals, evaluation limits |
| [site/docs/PERSONAL-INBOX.md](site/docs/PERSONAL-INBOX.md) | Personal Telegram and WhatsApp drafts |
| [CONNECTION_SETUP.md](CONNECTION_SETUP.md) | Dated live checks, including one closed-app Telegram reply on 15 October 2026 |
| [scheduler-service/README.md](scheduler-service/README.md) | Tick service |
| [telegram-relay/README.md](telegram-relay/README.md) | Webhook relay |
| [AGENTS.md](AGENTS.md) | How the Desktop copy, this snapshot, and the published Site stay aligned |
| [AGENT_BUILD_PLAN.md](AGENT_BUILD_PLAN.md) | Build plan |
| [PRD_AUDIT.md](PRD_AUDIT.md) | PRD compliance audit |

Choose **Correct memory** beside a saved answer, or open **Memory → Proposals**. Submitting creates a proposal. **Approve** applies it. **Reject** leaves active memory unchanged. **Compile sources** creates unreviewed wiki notes and does not approve profile memories.

## ▍What this is, and isn't

- Oron is one private owner. It is not a multi-user product. Local preview and the published Site do not share a database.
- The router picks one tool per turn. It is not an open loop that calls the model again after every connector result.
- Shopping compares offers Oron read on product pages and, after your approval, can add one to the basket on Amazon UK in your paired browser. On other stores you add it yourself. It never signs in, pays, answers a verification page or places an order. See [docs/shopping-agent/README.md](docs/shopping-agent/README.md).
- Email, calendar events, Google Tasks, and Notion appends are drafts. **Approve & run** covers one revision and expires after 10 minutes. Several writes need several reviews. A chat "yes" is not an approval.
- Form submission in the product is the configured internal pilot. The Drafts still in this README is that pilot's receipt. Other sites need a manual handoff.
- Wiki notes from **Compile sources** need review. Profile changes go through proposals.
- Morning brief delivery needs a configured trigger and a paired Telegram account. The brief still in `evidence/` shows the schedule off. [CONNECTION_SETUP.md](CONNECTION_SETUP.md) records one closed-app Telegram reply on 15 October 2026. That note is one dated check.
- A private Site does not receive Telegram webhooks itself. Immediate intake uses the relay or an authorized poller. Pairing alone does not schedule briefs.
- Gemini Notebook is deferred.
- Task-evaluation scripts use fixtures and intercepted provider calls. Passing them is not a live quality score.
- This repository does not declare a project license. Vendored UI keeps its own terms: [site/components/react-bits/LICENSE.md](site/components/react-bits/LICENSE.md) (MIT with Commons Clause), [site/licenses/REUI-LICENSE.txt](site/licenses/REUI-LICENSE.txt) (MIT), [site/licenses/COSS-LICENSE.txt](site/licenses/COSS-LICENSE.txt) (AGPL-3.0).

## ▍Credits

| | |
| --- | --- |
| App | Next.js 16, React 19, Tailwind CSS 4, vinext, Wrangler |
| Data | Cloudflare D1 and R2, Drizzle ORM, SQLite schema in `site/db/` |
| Models | OpenAI Responses API. Router fallback `gpt-6-luna`. Workflow planner fallback `gpt-6-sol`. |
| Chat UI | [CopilotKit](https://github.com/CopilotKit/CopilotKit) React core, used by the composer |
| Components | HeroUI, Radix UI, shadcn, [ReUI](site/licenses/REUI-LICENSE.txt) (Keenthemes), [react-bits](site/components/react-bits/LICENSE.md) (David Haz) |
| Channels | Telegram Bot API. Optional WhatsApp companion uses Baileys and is off until the owner enables it. |
| Avatar | `site/public/images/oron-avatar-v1.webp` |

<p align="center"><sub>Private, single-owner assistant. Application source lives in <a href="site/">site/</a>. This repository does not declare a license.</sub></p>
