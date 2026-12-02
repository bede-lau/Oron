# Agent runtime decisions

## 1. Reuse existing API adapters and approvals

Use `site/lib/oron/integration-operations.ts` and `action-providers.ts` as the authority for provider access. Keep OAuth tokens and owner-review validation with the Site. Preserve OpenAI function-call outputs across the Railway transport so the existing action-preparation loop can use them.

## 2. Add a dedicated Railway service

The production scheduler contains only the wakeup worker. Separate the new browser and inference service to keep failures and scaling independent. Authenticate with a body-bound high-entropy shared secret and require a timestamp and one-use nonce. Keep the first release to a single Railway replica because its replay cache is in-process.

## 3. Prefer an API and use browsers for registered gaps

No fallback on an API authentication failure, rate limit or uncertain write. Public browsing is read-only, uses an exact registered origin, and starts a new headless browser per task. Review any new provider scope and any browser write separately.

## 4. Preserve provider contracts across the Railway transport

Route canonical OpenAI calls through one signed transport. Allow only the methods and paths used by the existing clients. Preserve request bodies, cancellation, idempotency, streaming and status codes. Railway owns the upstream key. The Site retains provider routing policy, OAuth access and approval checks.

## 5. Prove browser process exit

Own each Chromium process independently of the Playwright connection. Initiate close immediately, escalate to process kill after one second if needed, and verify process exit. Log elapsed cleanup time without URLs or content. The E2B desktop executor has its own hard kill expiry and provider confirmation.

## 6. Release the E2B lease before final synthesis

The separate E2B executor installs its fixed Chrome network gate through a local DevTools pipe and proves the gate before opening the approved origin. The job's remaining execution time sets the provider kill deadline. The orchestrator starts teardown at the browser step's terminal event and requires an independent exact-ID absence check before recording release. The explicit model destroy tool remains idempotent. No provider credentials or pipe access are exposed to the page.

## 7. Register Gmail commitment extraction in the interpretation relay

The exact Gmail draft shipped on Sites with `email_commitment_extraction`, but the separately deployed relay denied the role. Admit it at the existing Railway allowlist. Keep credential ownership, signatures, replay protection, the Terra model policy and the function-tool contract at their existing boundaries. The change needs no Site configuration or data migration. Qualify new roles on the relay before enabling them in Sites. Run the signed runtime tests in GitHub CI.
