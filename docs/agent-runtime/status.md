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
