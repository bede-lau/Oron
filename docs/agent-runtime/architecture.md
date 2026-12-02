# Oron agent execution on Railway

The existing Railway wakeup only signs and sends scheduler ticks. The Site owns Oron's interpretation, integration scopes, approvals, records and provider adapters. Run the agent runtime as a separate Railway service so a browser crash or an OpenAI timeout cannot interrupt scheduled wakeups.

The Site authenticates the owner, bounds the input and signs a request for the runtime. Railway invokes the OpenAI Responses API with Terra and storage disabled. It exposes a separate public website reader that uses a registered API first and starts an ephemeral Playwright browser when the site has explicitly been registered as browser-only. The Site retains private provider tokens, review revisions and write receipts. A Railway response cannot approve a write.

| Component | Contract | Extension seam |
| --- | --- | --- |
| Site interpretation transport | Preserve the Terra policy, request bodies, output items, aborts and bounded retries | Signed backend mode or the existing direct transport during rollout |
| Railway inference | Accept bounded signed requests and call the fixed Responses endpoint | Register interpretation roles and keep the provider adapter injectable |
| Website reader | Choose one API adapter or a public read-only Playwright fallback | Register exact origins and API adapters |
| Site provider operations | Perform authenticated reads, prepare reviews and dispatch approved writes | Reuse the existing integration operation registry |
| Sandbox lifecycle | Close a fresh browser on task completion or abort | Inject an isolated Playwright launcher |

An exact Gmail commitment review uses the signed interpretation route with `email_commitment_extraction`. The Site reads one authorized message and prepares bounded evidence. Railway transports the strict interpretation request, and the Site validates the returned task and retains approval authority. New Site interpretation roles require an earlier compatible relay rollout.

Deploy the new service with the Site transport disabled, run an owned fixture, then enable the signed endpoint per environment. Real provider writes continue to use the Site's proven approval and idempotency paths while qualification proceeds.

## Vercel-hosted candidate

The signature check, interpretation policy, relay allowlist and public-address rules are host-neutral modules. `index.mjs` composes them for Railway with the local nonce map and local Chromium. `vercel-composition.mjs` composes them for a Next route with a durable SQL nonce store, a bounded part transfer for `/v1/openai`, and a gated provider-sandbox browser adapter. A new host is a new composition root; the policy modules do not change. Contract and gaps: [vercel-agent-runtime](../vercel-agent-runtime/README.md).
