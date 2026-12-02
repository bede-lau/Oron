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

The exact Calendar regression and focused suite passed (43 tests, two live inference skips). The live public-form Playwright check on HTTPBin filled synthetic values, blocked submission, and passed its owned-fixture and negative-control scenarios. PR #59 merged separately while testing. Its E2B provider previously accepted kill without checking provider state; it now requires an exact getInfo not-found result, including for a late allocation on cancellation, and explicitly configures an automatic kill TTL. Tests and real-provider verification are next.

Added SDK regressions asserting exact-ID verification after kill and visible failure when the provider still sees the VM. Next run the focused computer suites and verify the adapter against a real E2B sandbox.

The real E2B provider created a desktop and closed it with verified absence (503 ms), but Chrome 156 never loaded the extension from the old command-line flag. A second diagnostic confirmed the gate timeout and zero tagged VMs afterward. Added a guest launcher using Chrome's documented local DevTools pipe installation. The network gate still must prove GET allowance and reject POST and cross-origin requests before the task can navigate.

The E2B provider now writes and starts the guest launcher from fixed source. The extension install pipe remains inside the VM and task input supplies no path or command. The prior provider smoke remains a negative result until rerun.

Updated the E2B adapter contract test for the blank Chrome startup and local extension installation. Requalification of the actual sandbox follows.

The repaired launcher passed a real E2B run: the gate verified, the disposable browser opened the exact approved public page, and teardown confirmed the VM gone in 271 ms. No tagged VMs remained. The real TastyIgniter fixture independently verified two sandbox bookings in MySQL. Removed the separate two-minute VM lifetime extension from the executor limits. Orchestrator wiring and real model-loop verification follow.

The cloud orchestrator now starts teardown when the actual browser work settles, before requesting any further model response. Its lease timeout is the remaining job budget. The destroy tool and job-final cleanup still reconcile or confirm the same lease. Regressions and the live model loop are next.

The orchestrator acceptance test now asserts that the VM is already gone when the outer model receives its final observation. It still exercises the explicit idempotent destroy tool. Cleanup-failure coverage retains repeated failure and reconciliation.

The local Chromium gate fixture reported a host-dependent viewport aspect ratio and therefore correctly failed closed on clicks. The fixture now explicitly matches the emulated screen dimensions, allowing it to check the actual gate and hit-test behavior without relaxing the guard. Live OpenAI/E2B verification is running separately.

The local Chromium request gate passed with exact viewport dimensions. Fixed the cleanup regression's TypeScript fixture callback. The first real Terra loop allocated and successfully destroyed its VM, but its initial browser address check ran before navigation settled. The live observation did not pass; fixing readiness next.

The VM navigation call now waits for the expected origin and a ready document, and stops on a DevTools transport error. The fixture and exact live Terra run will be repeated.

After adding navigation readiness, the local gate fixture had to let its HTTP server answer concurrently with the guest process. Its navigation call is now asynchronous. Site types and the full backend suite on the source changes passed (3,190 tests, 17 skips); live model and final browser evidence are pending.

The real Terra/E2B loop completed with a screenshot-grounded transcription, confirmed against the captured image. The test page's current copy has no heading, and Terra correctly reported that and transcribed the visible text. E2B returned not found and no tagged VMs remained. The intermediate model policy refusal also cleaned up. Added a Railway Dockerfile for the separate executor; deployment should use a minimal archive containing only this package and its shared computer modules.

The isolated Railway executor deployed and rejected unsigned requests. The hosted canary found two gaps: the initial IANA page model turn stopped at a policy check, and cancellation during VM allocation returned a terminal result before the newly allocated VM was absent. The canary independently removed its tagged VM. Allocation now waits on its own bounded provider request limit and passes known sandbox IDs to the orchestrator on cancellation, so cancellation reporting can await teardown. The existing late-allocation kill remains a backstop when the provider responds after the independent bound.

Kept the job registered as active until final teardown settles and corrected the model's page context to refer to the requested page, including general non-shopping jobs.

Added an E2B fixture that cancels between server allocation and receipt of the sandbox ID. It requires no Chrome launch and independently verified teardown of the returned ID.

Vercel-hosted candidate added on `codex/oron-vercel-agent-runtime` from `6d26b5860293`. Implemented and fixture-verified: durable nonce claims across two instances, streaming, cancellation, part transfer, closed-by-default composition, compiled Next route. Not verified: any hosted behaviour, including the libSQL store, Vercel ingress and the Sandbox browser, which stays gated. Not deployed.

Review amendments to the Vercel candidate, implemented and fixture-verified only: single-statement part admission with both byte bounds, parts encrypted at rest under a scoped key, a cron-authorized bounded cleanup route, one deadline signal bounding body reads, store calls, dispatch and response reads, and a closed composition unless the Vercel secret differs from the declared Railway secret. Not verified on any hosted store, Vercel deployment or cron.

Vercel candidate, fixture evidence only: Site destination approval for Vercel mode with wrong-origin, cutover and rollback tests; Sandbox adapter verified against the installed SDK's request shapes with intercepted HTTP (stop polling and in-sandbox command timeout added); `npm audit` clean after one override. Provider-side enforcement of the sandbox network policy remains unverified.
