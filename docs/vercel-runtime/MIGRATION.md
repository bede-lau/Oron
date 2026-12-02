# Vercel migration: gated path

Status on `codex/oron-vercel-runtime`: a host composition seam and a fixture-only preview candidate are **implemented** and **verified** locally. Nothing is deployed. Sites remains production and the only writer. Every gate below is **intended** and closed until its evidence exists. No gate may be passed with production personal data, secrets or provider writes until its named owner approves it.

Known facts: the Vercel project `emanate-projects/oron` has no production deployment and no connected Git repository. The Sites inventory exposes three table names (`keys`, `records`, `telegram_updates`) and masks secret values, so secrets cannot be copied out of Sites; they must be provisioned again by their owners.

## What the candidate is

- `npm run build:vercel` (native Next.js 16.4.6, see DEPENDENCIES.md, `ORON_HOST=vercel`) with `site/vercel.json`. Vercel project root directory must be `site`, Node 22.13 or later (verified locally on Node 24 only).
- Storage is in memory and per function instance: data is lost on a cold start and is not shared between instances. It is a contract fixture, not a preview database.
- Identity is a signed synthetic session only. Providers, scheduler, webhooks, connectors, MCP service access and token encryption are closed.

## Gates, in order

### 1. Private preview deployment

- Enable Vercel Deployment Protection (Vercel Authentication) for all preview deployments before the first deploy; the synthetic session is a second layer, not the only one.
- Set, for the Preview environment only: `ORON_HOST=vercel` (build), `ORON_VERCEL_STORAGE=synthetic-fixture`, `ORON_PREVIEW_IDENTITY_SECRET` (new random value, never reused elsewhere). Set nothing in Production.
- Deploy by CLI upload of this branch or connect the repository with production deploys disabled. Do not assign a production domain.
- Evidence: the `tests/vercel-next-start.e2e.mjs` checks repeated against the preview URL, and a production-target build of the same commit answering 401 and 503.

### 2. Durable storage contracts (D1 and R2)

Update: the adapters and an offline export, restore and verification rehearsal now exist; see [PERSISTENCE.md](PERSISTENCE.md). The steps below remain gated: nothing hosted has been provisioned or tested.

Update 2: a `hosted-synthetic` storage mode is wired behind a restore gate, with a private CLI. It is verified locally only; the bootstrap steps and integration blockers are in [PERSISTENCE.md](PERSISTENCE.md).

- Choose and record the stores behind the D1 and R2 contracts (for example keeping Cloudflare D1 and R2 reached with scoped API credentials, or a Vercel Marketplace SQLite-compatible database and private object store). The adapter must keep: one atomic transaction per `batch`, per-statement `meta.changes`, SQLite JSON functions, `INSERT OR IGNORE` single-winner semantics, read-your-writes for leases, and private objects with no public URL.
- Run the contract tests in `tests/vercel-host-contract.test.ts` against the real adapter with synthetic data before any export.
- Export, restore and parity: freeze writers, export D1 with the platform export and R2 by listing, restore into the new stores, then compare per table row counts, per row digests of `keys`, `records` and `telegram_updates`, and per object key, size and digest. Exports contain personal data and encrypted tokens: they stay in owner-controlled storage, are never attached to a PR, log or agent session, and are deleted after parity.
- This needs paid or provisioned resources and owner approval. Not started.

### 3. Encrypted token continuity or reauthorization

- Stored Google and Notion tokens are sealed with `TOKEN_ENCRYPTION_KEY`, bound to the owner identity. Either the owner provisions the same key to the new host directly from its authoritative source (it is masked in the Sites inventory and must not pass through an agent), or the key is rotated and every connection is reauthorized.
- If account IDs change across hosts (gate 5), sealed values bound to the old ID will not open; plan reauthorization in that case.
- Evidence: a sealed synthetic value written on one host opens on the other, or a completed reauthorization for each connection.

### 4. Credential provisioning from authoritative owners

- Each credential is entered into Vercel by the person who owns it at the provider: OpenAI, Google OAuth client, Notion, Telegram bot, WhatsApp, scheduler and automation signing secrets, token encryption key. Scope them to the environment that needs them. Use new values for preview where the provider allows.
- The composition's allow list (`PREVIEW_ENV_ALLOW_LIST`) must be extended name by name in a reviewed change; it never becomes a pass-through of `process.env`.

### 5. Trusted identity and secure cross-host linking

- The Sites platform identity headers do not exist on Vercel. A production identity provider must be chosen and verified server side (signature, issuer, audience, expiry).
- A new identity is linked to an existing Sites owner or student ID only by a one-time, expiring link code issued inside an authenticated Sites session by that same account and redeemed inside an authenticated session on the new host, recorded with both IDs. Matching email addresses is never sufficient, verified or not.
- Until linking exists, new-host identities are new accounts with no access to migrated data.

### 6. Google and Notion callbacks

- Register the new origin's redirect URIs with each provider before cutover and keep the Sites URIs until rollback is no longer needed. `SITE_ORIGIN` must be the single canonical origin. Verify state, PKCE and nonce handling through the real callback routes with a test account, then a deliberately shared Notion page import and Google reads as `CONNECTION_SETUP.md` requires.

### 7. Telegram and WhatsApp webhooks

- A Telegram bot has exactly one webhook. The Telegram relay is itself a Sites deployment (`telegram-relay/`): cutover must either keep the relay on Sites and repoint its upstream to the new origin, or replace it with an equivalent on the new host, with the same secret-token check and update de-duplication (`telegram_updates`). Decide and record which before cutover.
- WhatsApp verification and signature secrets are provisioned by their owner; the callback URL is changed at the provider only at cutover.
- Evidence: signed synthetic updates accepted once, replays ignored, unsigned updates rejected, then account pairing plus a functional smoke test.

### 8. MCP auth

- `.openai/hosting.json` declares the `mcp` capability and Sites supplies the request-scoped connector binding. Neither exists on Vercel. `/mcp` on the candidate has no service access and connector calls report `binding_unavailable`. A replacement needs its own authenticated client design (OAuth or signed service tokens bound to an account) and a recorded decision.

### 9. One active scheduler and writer, with rollback

- The signed scheduler (`scheduler-service/`) supports 15-second intervals. Vercel Cron's finest schedule is one minute, so it is not a replacement. Keep the existing external scheduler and repoint its signed target, or move it explicitly to another always-on runner, keeping HMAC, timestamp skew, nonce fencing and the tick lock.
- Exactly one host may run ticks and accept provider webhooks at a time. Cutover order: stop Sites ticks and confirm, freeze writes, final export and parity, repoint scheduler, webhooks and callbacks, enable the new writer.
- Rollback: disable the new writer first, export its delta, restore or replay it on Sites, repoint scheduler, relay and callbacks back, then re-enable Sites. Keep Sites deployable and its bindings intact until the rollback window closes.

### 10. Request size parity

Update: chat attachments are staged per file on this host (`codex/oron-vercel-attachments`), verified locally only; the audit, contract, new write entry points and remaining work are in [ATTACHMENTS.md](ATTACHMENTS.md).

- Oron accepts 6 MiB of combined chat uploads. Vercel Functions accept request bodies up to 4.5 MB by default, so the single multipart request Sites accepts is refused before the function runs. On this host the browser now sends each file (at most 4 MiB) in its own authenticated request and then the message with an opaque reference; the original limits, retries and replies are the existing chat handler's.
- Still open: the inbox bridge image event (5.6 MB of JSON) and two export responses that can exceed the 4.5 MB response cap. The candidate must not be described as size compatible until those are closed and the chat path is repeated on a preview deployment.
- Alternative the owner may choose instead: Vercel's 20 MiB request body beta (Fluid compute, Performance memory, `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1`). Not enabled; it is a plan and project decision.

### 11. Background work and durations

- `waitUntil` maps to `after`, which is bounded by the function's maximum duration. Long agent turns, leases and reconciliation must be measured against the configured limit, and anything longer moved to a queue or the scheduler.

## Minimum account access needed next

- Vercel: a member role on `emanate-projects/oron` able to create preview deployments and set Preview environment variables, with Deployment Protection enabled. No production or billing access.
- GitHub: review of the draft pull request. Connecting the repository to Vercel is optional for gate 1.
- Nothing from Sites, Cloudflare, Google, Notion, Telegram, WhatsApp or OpenAI is needed for gate 1. Gates 2 onward each need their named owner.
