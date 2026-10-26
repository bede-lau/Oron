# Scheduler and fallback setup, 26 October 2026

## PR 2 review and merge

Reviewed the full application diff at 24902ba4c5c691f81e5cd7ac1d47196f5050b401, including reconnect conditional writes, source/revision fencing, exact Notion identities, bounded MCP streaming/session lifecycle, literal D1 matching, owned navigation receipt nonce/CAS and UI health states. No blocking finding remained. Prior 1,531 backend tests, types, lint and build were verified against saved logs and matching published source. GitHub showed one successful check, no conflicts and no requested changes. The connector returned 404, so the authorized merge used the signed-in GitHub UI. Merge commit: 67088af (full SHA recorded below after fetch).

## Setup decisions

The owner explicitly chose an OpenAI backup model with the existing key. Primary models remain unchanged. Backup: gpt-5.4-mini at OpenAI's exact /v1 endpoint. Key reuse is refused on any other host/path, and no duplicate API secret is stored. Official model capabilities: https://developers.openai.com/api/docs/models/gpt-5.4-mini

The Railway scheduler runs one private worker every 60 seconds after the previous completed tick. It signs nonce/timestamp/path HMACs and includes the exact private Site service-access header. No public service domain is required. A 512 MB volume preserves only scheduler counters; execution decisions and receipts remain in the Site D1 database. Existing paused hourly AI automations remain paused to avoid duplicate triggers.

## Repairs

- Scheduler passes private Site access without changing its audience. Origin validation refuses credential/query/path destinations; redirects are refused; response buffering is bounded. Its request deadline allows the existing bounded service work to complete.
- Failover reserves a backup window within the shared turn deadline, bounds response buffering, preserves readable HTTP errors and rechecks fallback permission before dispatch and before accepting its result.
- Each provider has a stable distinct idempotency key. Actual backup model identity is recorded in chat metadata. Uploaded and historical attachments are treated as private.
- Owner-only synthetic checks are rate limited, fixed-prompt and tool-free. They can simulate a primary 503, timeout or auth error for that diagnostic call only, then use the real backup. No global outage is introduced. These are controlled failures with live API recovery, not evidence that OpenAI itself was down.
- Each new reminder can explicitly opt out of quiet hours; the default remains on. This enables a labelled owned check without changing global quiet hours.

## Verification in progress

- Backend: 1,535 passed, zero failed.
- Scheduler service: 5 passed, zero failed.
- TypeScript: passed after adding the environment flag type.
- Targeted lint: passed.
- Production build and live checks pending.

## Live evidence

To be completed after publication and cloud execution. Do not infer success from configuration alone.
