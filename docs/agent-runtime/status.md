# Agent runtime status

- [x] Inspect live Railway services and current GitHub main at `4edb5e5c`. Production has a scheduler wakeup, with action logic and OpenAI tool planning on Sites.
- [x] Inventory API coverage and browser-only gaps.
- [x] Implement and locally verify the signed Railway inference transport.
- [x] Test API precedence and ephemeral Playwright website fallback locally.
- [ ] Qualify and deploy the service, verify private transport and activate the Site relay.
- [ ] Qualify authenticated provider-specific browser flows independently.

Added the separate Railway service, signed request verifier, Terra Responses relay, API-first website registry and isolated Playwright reader. The production Site transport and capability tests are next. The existing wakeup service is untouched.

The Site's existing interpretation path can now send the same Terra payload over the signed Railway transport when configured. With the runtime URL unset, the existing call path is used. OAuth, revision checks, tool output processing and approved writes still reside in Sites. The runtime has not been deployed or enabled.

The Playwright driver now resolves the approved origin, pins public IPv4, routes only bounded read requests through a TLS-validating adapter, blocks redirects and cross-origin requests, and closes the browser immediately on abort. Verification is pending.

Five Railway runtime tests passed. A live loopback run of the same service returned Terra's forced fixture function call, official GitHub API evidence, and “Example Domain” from a real headless Chromium browser. The Site's 13 existing interpretation regressions passed. These are developer-host checks, not a Railway deployment or a production migration.

The signed Site transport now has explicit byte-level HMAC coverage and a fail-closed test for partial Railway configuration. All 15 Site interpretation checks, all five runtime checks, and all 13 desktop executor checks passed.

Candidate full Site suite on `4edb5e5c`: 3,094 passed, 10 failed, 15 skipped. All 10 failures also reproduced in an untouched baseline checkout, in the student calendar-capture and voice-reminder suites. The desktop executor now has 14 passing tests with the secure Keychain loader. Next, connect the public page path behind explicit origin registration and preserve its existing robots checks.

Connected the registered website reader to public-page watches behind an explicit Site origin setting. The adapter still checks robots rules first and rejects an unexpected page or challenge. Targeted suites passed 69 tests with five skips. Type checking found a runtime-environment structural type mismatch and two missing packages in the borrowed dependency tree. Next, fix the type and verify using a fresh install of the current lockfile.

Fresh lockfile dependencies resolved all earlier borrowed-tree failures. Final candidate results: Site TypeScript passed, Site backend 3,109 passed / 0 failed / 16 skipped, Railway runtime 5 passed, desktop executor 14 passed. Locally exercised Terra function calling, the official GitHub API and real headless Playwright. No Railway service or Site activation was performed in production. Additional direct model paths and authenticated browser writes remain outside this candidate.

Provisioned a separate Railway runtime service and submitted the scoped, committed service archive for smoke testing. The Site is still on its existing production source. Added the allowlisted OpenAI relay module for Responses, audio and the existing Agents and Decisions endpoints. Relay integration, client migrations and checks are pending. The wakeup service is unchanged.

Wired the signed OpenAI transport to its own Railway endpoint. Allowed upstream methods and paths are checked server-side, redirects are never followed, and response streams have a cancellation and byte bound. New client and regression checks are pending. The first Railway build is in progress.

Extended the existing body-bound HMAC client to support the narrowly scoped OpenAI relay path. New provider wrapper, call-site wiring and tests are pending.

Added the Site OpenAI transport wrapper with the normal caller deadline, provider headers required by existing clients, and bounded multipart serialization. Credentials and arbitrary headers are excluded from the signed envelope. Call-site migration and acceptance checks are next.

Routed `agent.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `auto-memory.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `calendar-venue.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `gmail-history.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `inbox-generation.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `memory-select.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `social-link.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `structured-web-search.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `voice-input.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `web-research.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `workflow-chat.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `behavior-semantic.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `workflow-planner.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `openai-agents-api.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `openai-decisions-api.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

Routed `generation-failover.ts` OpenAI calls through the configured signed transport. Provider policy, deadlines and test injection remain with the caller. Qualification checks pending.

The original Railway deployment is healthy. Signed live Terra, GitHub API and example.com Chromium checks all passed. Added a Chromium process lease with a minimal child environment and verified-exit teardown. Wiring and success, failure and cancellation checks are next.

The Railway reader now owns a Chromium process lease. It starts close immediately on success, failure or abort, escalates to kill after a one-second shutdown bound, and verifies process exit before returning evidence. No API-only request allocates a browser. Live cleanup evidence still needs to be collected from the updated deployment.

Added runtime regressions for provider method/query/header and stream preservation, multipart bytes, rejected upstream operations, and immediate single-flight browser cleanup on abort or navigation failure. Running package and Site qualification now.

Candidate Site TypeScript and all 3,131 backend checks passed, with 16 skipped. Added a Site-side contract test for HMAC, absence of credentials, stream headers, and multipart upload. Eight Railway checks and a local real Chromium process-exit smoke passed. The updated build still needs Railway and production Site verification.

Site v265 deployed with the signed client and live environment, then the first owner chat and Telegram probes failed before Railway received the requests. Cloudflare Workers rejects the Fetch API redirect mode used by the signed client at request construction. Restored the direct provider configuration while preparing the fix. The client now uses Workers-supported manual redirects and explicitly refuses 3xx without following them. Source checks and live reactivation are pending. Railway itself remained healthy and logged Chromium exit on success, navigation failure and a cancelled HTTP request.

Added a regression requiring manual redirects, rejection of a 307 and a single outbound call. Next verify the real Cloudflare runtime against Railway, then publish the repaired Site.

Real workerd confirmed the rejected redirect mode and returned HTTP 200 from Railway with the repaired signer and exact GitHub API evidence. The direct-path recovery deployment succeeded at environment revision 15. Seventeen focused Site tests passed. The corrected source is being built, type-checked and tested before reactivation.

## 28 November rollout follow-up

Railway deployment `4cc862fc-5a1a-41c7-a108-ebb49fa067c2` remains online. In v266, real web and Telegram turns reached Railway, Gmail/Drive/Calendar reads passed, Notion imported a previously shared page, and Calendar produced a blue Meet draft with the 24-hour workaround. Chromium exit was verified on success, failure and a disconnected request. E2B separately confirmed the previous disposable desktop VM was absent. GitHub merged the v266 source in PR #64. Forms and dining used their existing provider boundaries; the Luma public page did not disclose registration fields and the dining probe checked policy only.

The v266 Calendar smoke misclassified the day number in “Saturday 28 November” as a clock, then rejected a valid 12-hour range. Reused the date patterns for clock input isolation. Still need wire-up, regression tests and publishing access. The current context can read generic v269 metadata, but Sites lists no versions for this project and returns NOT_FOUND for write credentials.

Booking now resolves its calendar scope from the original request and parses clocks and ranges from the same message with date spans masked. Real invalid dates still fail independently. Regression evidence pending.

Added regression coverage for the production prompt, single-digit and numeric dates, genuine invalid clocks, date-only clarification and casual weekday clock input. Running the focused tests before broader qualification.
