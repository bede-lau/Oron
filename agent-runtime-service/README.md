# Oron agent runtime service

Set the Railway service root to `agent-runtime-service`. The service uses the Node runtime and Playwright image pinned in its Dockerfile.

- Set `OPENAI_API_KEY` in Railway's private variables.
- Set a unique `ORON_AGENT_RUNTIME_SECRET` of at least 32 random characters on the service and Site.
- Set `ORON_AGENT_RUNTIME_URL` on the Site only after the runtime passes signed staging checks. Use that service's HTTPS origin.
- Public websites eligible for a read-only Playwright fallback may be registered as exact HTTPS origins via `ORON_PLAYWRIGHT_ORIGINS`.
- On the Site, use `ORON_AGENT_RUNTIME_WEBSITE_ORIGINS` to enable the signed reader for approved public-page monitor origins after staging validation. Existing host and robots rules still apply.

Run one Railway instance while its nonce cache is local. Use `GET /healthz` for deployment health. The HTTP service accepts signed requests on `/v1/interpretation`, `/v1/openai` and `/v1/website`. The OpenAI relay only accepts the existing client routes and uses the Railway credential. Launches start a fresh Chromium process with no application credentials and close it before returning evidence. Existing Site approvals and scheduler routes keep their own authorization. Keychain credentials used for the E2B desktop smoke test stay on the Mac.

Run `npm ci` and `npm test` to test locally. Qualify Chromium sandbox support on Railway before enabling website traffic. See the [runtime status](../docs/agent-runtime/status.md) for release gates.

A Vercel-hosted candidate built from the same modules lives in `vercel/` with durable nonce claims; it is fixture-verified only and closed by default. See [the candidate notes](../docs/vercel-agent-runtime/README.md). Its checks: `cd vercel && npm ci --ignore-scripts && npm run build && npm run test:compiled`.
