# Codex live verification continuation, 26 October 2026

## Ownership and scope

PR #1 is merged at `67aad964fcc954ff6037aae9abbc4accf5841ff4`. Cursor was stopped at the first refreshed usage meter at or above 50%, which showed 51%. Codex owns subsequent fixes and verification; Cursor was not resumed. Historical stashes were preserved.

The owner approved the existing Google account reconnect, then separately approved send-email, calendar-event-write and Tasks permissions on the actual Google consent screen. The owner also approved bounded labelled self-tests and cleanup. No third-party communication or unrelated provider-record mutation is included.

## New fixes

- Google saved sign-in and last successful live check are distinct. A revoked connection cannot appear connected merely because an encrypted token is saved. OAuth replacement clears old status, and delayed checks cannot overwrite the replacement connection or its settings.
- Saved Gmail and Drive capture counts have a deterministic, metadata-only chat route. It reports freshness and partial coverage, does not add overlapping captures together, and does not claim whole-account totals. A calendar count uses the bounded live calendar reader. Replies are bounded and malformed legacy timestamps cannot crash the count route.
- Exact official Notion page URLs select only current eligible saved page identities. An immediate URL follow-up can resume a typed ambiguous-title question. The submitted user URL remains intact in the transcript; source and encrypted-connection fences remain enforced. The official app.notion.com/p form is supported.
- Remote MCP supports bounded JSON and SSE responses, matching response IDs, transient stateful sessions, initialization notifications and best-effort session cleanup. Session IDs are not persisted. Redirects use Workers-compatible manual handling and cannot forward credentials to another destination.
- Unexpected runtime errors emit only allowlisted diagnostic categories. Provider bodies, SQL bindings and arbitrary exception text remain out of logs.
- D1 prefix maintenance and literal substring retrieval no longer exceed the 50-byte LIKE/GLOB pattern limit. Long owner IDs, wildcard characters, malformed JSON and long multilingual searches have regression coverage. The real WhatsApp outbox route returned HTTP 200 repeatedly after v136.
- The owned form accepts an authenticated navigation receipt in claimed or unknown state, while retaining the exact nonce, reviewed field hashes, live permission checks and atomic one-time transition. Replays and wrong nonce/fields remain rejected. This reconciles the companion marking a navigation unknown before its POST reaches the server.

## Live results after Cursor stopped

| Scenario | Actual production evidence | Result |
| --- | --- | --- |
| Google health on v131 | Card initially Not verified; Check all performed provider reads and changed it to Connected | Pass |
| Saved counts plus live calendar on v132 | Fresh chat returned 100 saved Gmail messages, 73 saved Drive items, partial labels and capture times, plus 2 events on 27 October; three source citations | Pass |
| Exact Notion URL on v132 | Imported only the private dedicated verification page, then asked through the exact app.notion.com/p URL; returned its actual title with the canonical source citation | Pass |
| Joined document and public specialists | `j6s3` read the connected repository capture and researched the explicit HTTP 304 MDN query; both children complete with evidence | Pass |
| Calendar specialist | `c7j2` performed the live 27 October calendar read and returned 2 items | Pass |
| Four-provider composition | `x4r2` completed Calendar, GitHub, Notion and explicit public research as separate steps; each returned evidence, five citations overall | Pass |
| Private Site service access | The documented service bearer header reached the real inbox status endpoint: HTTP 200, owner linked and WhatsApp connected; no token printed or persisted | Pass, metadata only |
| Scheduler ingress readiness | Authenticated real request reached Worker and returned HTTP 403, Scheduler ingress is not enabled on this Site; SCHEDULER_SECRET absent | Disabled setup, no tick claimed |
| Telegram calendar attempt | Native control changed from paired bot to another recipient before the send; action was stopped, no new test was sent to that recipient | Not a calendar pass; earlier Cursor bot round trip remains valid |
| Companion | Actual unpacked Chrome extension installed and paired. Three synthetic fields filled with hash/readback receipt `dd283a64-056a-4134-9467-ef115fdcd5f3`. Restart correctly blocked automatic submission. Fresh v137 approval `b207861e-a828-4a8c-9d33-606cfec69eaa` reached POST /api/browser/fixture-submit HTTP 200 at 22:10:32 UTC and persisted submitted receipt `dfd0d1ab-9931-4004-a595-1f330850d309`. Test device subsequently revoked and form tab closed | Pass on owned deployed form |
| Remote MCP | Official https://docs.mcp.cloudflare.com/mcp initialized docs-ai-search 0.5.0; only search_cloudflare_documentation approved. Real Oron chat call returned bounded official documentation. The test connection showed one call and was revoked afterward | Pass |
| Telegram voice to live calendar | Owner sent a real 2-second voice note at 22:04. Voice panel persisted transcribed text return my schedule for tomorrow at 22:05. The paired bot visibly replied at 22:05 with two events for 27 October | Pass |
| WhatsApp outbox | Actual connected bridge production poll repeatedly HTTP 200 after the long-prefix D1 fix; no outbound message was sent by Codex | Pass, live polling only |

The calendar, self-email, Task and Notion append tests performed by Cursor are recorded in LEDGER.md. All four provider artifacts were cleaned by Codex, with authoritative identities and readback in CODEX-HANDOFF.md. The historical Notion test page and older notes were preserved.

## Validation

- Backend: 1,531 passed, zero failed
- TypeScript: passed
- ESLint: zero errors, 27 existing warnings
- Production build: passed
- Focused regressions include Google reconnect races, stale/revoked source counts, leading calendar dates, reply bounds, malformed capture timestamps, exact selected Notion URL and resumed question, live-page revocation fences, MCP streaming, session-required servers, response IDs, output bounds, cancellation, revocation and redirect credential safety

Local regression fixtures are supporting evidence only. They do not establish live provider success for the remaining rows.

## Remaining boundaries

A recurring scheduler is not configured and was not enabled merely for this test. Voice passed using the owner's real incoming note. The real browser test used the deployed owned synthetic form; arbitrary external websites and sensitive personal fields were not tested. The temporary browser device and MCP connection were revoked, and only saved source `12c1883e-2fff-4b3b-a49b-7f9bddcbd5b3` was removed; the Notion page and historical notes remain. Provider failover is deliberately off with no second provider configured. Telegram Business has no connected account; Contacts is not a supported Oron provider. These are not reported as passing live integrations. No new paid service, broad fallback private-data grant, public Site audience or third-party recipient was introduced.

## Release and final state

- Private production v137 succeeded: https://oron-assistant-260929.bedelau59.chatgpt.site
- Sites source: `ad3876178b0eeea1a3c4e546b203e2c8f25d9ce7`
- Deployment: `appgdep_6adfce8b2978819185d650cbda6d4387`
- Archive: `sha256:ab437ea431affa7e88429a8ef2332f3331274a1236b481f324d2fec871023eeb`
- No new public audience, scheduler, secondary model provider or third-party message was introduced. The owner independently made a real calendar update while testing Telegram; that personal action is outside disposable test cleanup.
- Source-library navigation once showed a recoverable page-load error; a reload restored the library and exact-source removal succeeded. No reproducible server error was established.
