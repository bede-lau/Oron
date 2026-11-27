# Agent runtime decisions

## 1. Reuse existing API adapters and approvals

Use `site/lib/oron/integration-operations.ts` and `action-providers.ts` as the authority for provider access. Keep OAuth tokens and owner-review validation with the Site. Preserve OpenAI function-call outputs across the Railway transport so the existing action-preparation loop can use them.

## 2. Add a dedicated Railway service

The production scheduler contains only the wakeup worker. Separate the new browser and inference service to keep failures and scaling independent. Authenticate with a body-bound high-entropy shared secret and require a timestamp and one-use nonce. Keep the first release to a single Railway replica because its replay cache is in-process.

## 3. Prefer an API and use browsers for registered gaps

No fallback on an API authentication failure, rate limit or uncertain write. Public browsing is read-only, uses an exact registered origin, and starts a new headless browser per task. Review any new provider scope and any browser write separately.
