# Batch ledger, Oron Hermes/OpenClaw build

Coordinator, implementer, reviewer and release executor: Devin Ultra Cloud session https://app.devin.ai/sessions/6f486974ee9749a894185911795e3d63 (single session; no independent reviewer available, so each batch review is an explicit evidence-based pass recorded here).

## Source identity

- Repository: github.com/bede-lau/Oron (`origin`), verified via `git remote -v`
- Baseline: outer `main` = `926bdb1657f9975c91d06ab1bb2319ed03b66abf`, equal to `origin/main` after fetch (no drift)
- Recorded app snapshot: Site source `d7fc32bbcd635eb7cbbe6b31e7f83ace76f7e98c`, live v129 (docs/integration-reliability-2026-10-24/RELEASE.json). The Cloud clone has no nested `site/.git`; the Sites source remote exists only in the owner's `~/Desktop/Oron/site` checkout.
- Work branch: `codex/oron-hermes-openclaw-20261025` from the baseline commit
- Environment: Ubuntu VM, Node v22.23.4 via nvm, `npm run install:ci` (portable profile) exit 0

## B0 baseline reproduction (this environment)

Logs under the session's `/home/ubuntu/oron-evidence/b0/`, hashes in `sha256.txt`.

| Check | Command | Result |
| --- | --- | --- |
| Backend | `npm run test:backend` | exit 0, 1443 tests, 1443 pass, 0 fail |
| Evaluations | `npm run test:evaluations` | exit 0, 35 tests, 35 pass |
| Types | `npx tsc --noEmit` | exit 0, no output |
| Lint | `npm run lint` | 0 errors, 27 warnings |
| Bridges | `node --experimental-loader ./tests/node-loader.mjs --test tests/vault-bridge.test.mjs tests/personal-inbox-bridge.test.mjs tests/personal-inbox-connection.test.mjs tests/personal-inbox-keychain.test.mjs` | exit 0, 45 tests, 45 pass |
| Browser companion e2e | `ORON_PLAYWRIGHT_MODULE=<session playwright 1.56.1> node --experimental-transform-types --experimental-loader ./tests/node-loader.mjs --test tests/browser-companion.e2e.mjs` | logic passes (1/1) under DISPLAY=:0 with Playwright 1.56.1 + Chromium 1194 installed outside the repo; the fixed 25 s test budget times out on this VM (run takes about 46 s), so the pass was taken from an unmodified-logic copy with a 120 s budget. B8 makes the budget env-configurable |
| Build | `npm run build` | exit 0 (vinext build, client + server) |

## Release route

- Site project `appgprj_6abb1e9652448191a536aaedd345ff00`, owner-private URL https://oron-assistant-260929.bedelau59.chatgpt.site
- Capability check in this VM: no Sites source remote, no Sites plugin/publish tooling, no Site credentials in the environment (checked env, `~/.config`). Release from the Cloud VM is therefore a handoff: exact branch SHA + site tree hash + archive sha256 for the owner's `~/Desktop/Oron` checkout (pull, commit/push inside `site/`, publish via the Sites plugin).

## Batch status

| Batch | Status | Commit | Review | Notes |
| --- | --- | --- | --- | --- |
| B0 | done | fff21d6 (docs), ledger commit follows | pass (fresh counts match the v129 evidence) | baseline + docs + ledger |
| B1 | done | 8a07dbe | pass: tsc clean, eslint clean on touched files, continuation tests 7/7 + measurement 1/1, focused regression (agent-context, conversation-turns, conversations, forget-races, forget-records) 125/125 | `lib/oron/continuation.ts`, agent reference payload `continuation`, lineage guards, `GET /api/conversations/:id/continuation`. Measurement (synthetic held-out, 60-turn chat): window-only recall 0, window+digest recall 0.80 (12 quoted of 15 facts; cap maxQuotedTurns=12), digest 233 tokens vs 327 for replaying 44 covered turns, build 6.3 ms, extractive. Semantic indexing deferred: not needed to pass the gate |
| B2a | done | a8f9596 | pass: tsc clean, eslint clean on touched files, jobs tests 6/6, focused regression (jobs, runtime-workflows, schedule-time) 26/26 | `lib/oron/jobs.ts` (job + job-run records, leased claims, quiet hours, missed policy, uncertain hold + acknowledge), service tick hook, `/api/jobs` routes, `scheduled-job` turn channel. Review fixes: json_patch dropped null fields (switched to json_set), API ignores caller-supplied source, fixture Telegram mock must ignore getUpdates polling |
| B2b | done | addcfb3 | pass: tsc clean, eslint clean on touched files (react-hooks set-state-in-effect fixed with the abort-controller pattern used by the metrics card), events/health tests 5/5, focused regression (events-health, jobs, runtime-workflows) 30/30 | `lib/oron/events.ts`, `lib/oron/health.ts`, `/api/health*`, Settings health card, job runs emit events. Redaction covers tokens, URLs and e-mail addresses in traces |
| B3a | done | 66f95c1 | pass: tsc clean, eslint clean on touched files, skill-packages tests 4/4, focused regression (intelligence, forget-races, calendar-routing-feedback, calendar-routing-review) 69/69 | `lib/oron/skill-packages.ts` on top of the existing reviewed skill engine (learning.ts proposals/versions/rollback); promote carries packageMeta. No code installation path exists: packages are text + hashes + manifest |
| B3b | done | 5a25024 | pass: tsc clean, eslint clean on touched files, skill-improvement tests 3/3, focused regression (skill-improvement, skill-packages, intelligence) 25/25 | `lib/oron/skill-improvement.ts`; evaluate/promote routes verify the hash binding first. Review fixes: duplicate-input traces are all consumed by one candidate; an archived rejection keeps suppressing its hash |
| B4 | done | 03106f8 | pass: tsc clean, eslint clean on touched files, specialists tests 4/4, focused regression (specialists, research-subtask, research-subtask-workflow) 24/24 | `lib/oron/specialists.ts`; joined through the real research child entrypoints (createResearchChild/runResearchChild/joinResearchChild) with fixture adapter and parent probe; cancellation, parent revocation and fence supersession proven |
| B5 | done | 8686f08 | pass: tsc clean, eslint clean on touched files, mcp-remote tests 5/5 (owned fixture JSON-RPC server), focused regression (mcp-remote, mcp-operations, integration-operations-gates) 17/17 | `lib/oron/mcp-remote.ts`, registry op `mcp.remote.read` (provider mcp, executor mcp.client), `/api/mcp-connections*`. Tokens sealed at rest with TOKEN_ENCRYPTION_KEY and never returned by the API |
| B6 | done | bcfa090 | pass: tsc clean, eslint clean on touched files, voice-input tests 2/2 (fixture Telegram + fixture transcription adapter, no live Telegram message), focused regression (conversation-turns, agent-context, runtime-workflows) 104/104 | `lib/oron/voice-input.ts`, telegram.ts voice acceptance from the linked chat only, service purge. Review fixes: stranger voice updates are never queued; Telegram rendering drops the final full stop |
| B7 | done | caeeecb | pass: tsc clean, eslint clean on touched files, generation-failover tests 3/3 incl. real `ask` path with fixture providers | `lib/oron/generation-failover.ts`, agent synthesis hook (disabled by default, request path unchanged), env typing for GENERATION_FALLBACK_*. Review fix: final error status derived from the last failed attempt, not a skipped receipt |
| B8 | done | 104caec | pass: tsc clean, eslint clean on touched files, browser-observation tests 2/2, browser regression (browser-forms, browser-suggestions, browser-observation) 29/29, companion e2e 1/1 in 46.5 s with ORON_E2E_TIMEOUT_MS=120000 (default 25 s budget is tuned to the owner's Mac) | `browserForms.observe/observations`, `/api/browser/observe` and `/api/browser/observations`; fill-only and owner-reviewed grant boundaries untouched. Fixture-only: no live site visited |

## Final regression (branch tip before the final ledger commit: 2072edfd447ea0763746c23fd0acff24dded3c8d)

Logs under the session's `/home/ubuntu/oron-evidence/final/`, hashes in `sha256.txt`.

| Check | Command | Result |
| --- | --- | --- |
| Backend | `npm run test:backend` | exit 0, 1485 tests, 1485 pass, 0 fail (B0: 1443; +42 new fixture tests) |
| Evaluations | `npm run test:evaluations` | exit 0, 35 tests, 35 pass |
| SSR render | `npx tsx --test tests/reply-summary-render.test.tsx` | exit 0, 2 tests, 2 pass |
| Types | `npx tsc --noEmit` | exit 0, no output |
| Lint | `npm run lint` | 0 errors, 27 warnings (unchanged from B0) |
| Bridges | B0 command (vault-bridge, personal-inbox-bridge, personal-inbox-connection, personal-inbox-keychain) | exit 0, 45 tests, 45 pass |
| Browser companion e2e | B0 command + `ORON_E2E_TIMEOUT_MS=120000` | exit 0, 1/1 in 46.5 s (B8 made the budget env-configurable; default 25 s unchanged) |
| Build | `npm run build` | exit 0 (vinext build, client + server) |

Review finding fixed during the final pass: `mcp.remote.read` was registered as a read with `approval:'owner_review'`, which broke the registry invariant that reads carry no approval class (`integration-lanes-activation`). Owner review binds the MCP connection and tool subset in Settings, so the per-call operation is now `approval:'none'` (commit 2072edf).

## Release handoff (Cloud cannot publish the Site)

- Branch `codex/oron-hermes-openclaw-20261025`, pushed to GitHub `bede-lau/Oron`. Tested source = branch tip; `site/` tree hash at that tip: `83d7af512d4071451b92e0ffc61412c5ae257622`.
- Archive of `HEAD:site` (exact tested app source): `oron-site-2072edfd447e.tar.gz`, sha256 `9b2f29f4b93ff4895d7948fa80918ec604a6cb531b14d851335b0ddb52953143` (kept in the session evidence folder; reproducible with `git archive --format=tar.gz --prefix=oron-site/ HEAD:site`).
- Live Site today: v129 from Site source commit `d7fc32bbcd635eb7cbbe6b31e7f83ace76f7e98c` (outer tree `9528e5f6...`). Nothing was deployed from this run.
- Owner steps in `~/Desktop/Oron` (the only checkout with the Sites source remote): `git fetch origin && git checkout codex/oron-hermes-openclaw-20261025` (or merge into main), then inside `site/`: `git status` clean, `git add -A && git commit -m "Hermes/OpenClaw capability batches B1-B8"`, `git push origin HEAD`, publish that exact source commit through the Sites flow, then push the outer repository. Verify the published version's source commit matches and that `git rev-parse HEAD:site` in the outer repo equals `83d7af51...`.
- Rollback: republish Site source commit `d7fc32bb...` (v129) and reset the outer repo to `926bdb1657f9975c91d06ab1bb2319ed03b66abf`.
- New optional environment settings (all off by default, nothing required for the existing behaviour): `OPENAI_TRANSCRIBE_MODEL`, `GENERATION_FALLBACK_API_KEY`, `GENERATION_FALLBACK_BASE_URL`, `GENERATION_FALLBACK_MODEL`, `GENERATION_FALLBACK_USD_PER_MILLION_OUTPUT`. Owner opt-ins live in Settings data: `skillImprovementEnabled`, `generationFailover.enabled` + `fallbackDataRoutes`.

## Stop guard checkpoint (8% remaining)

Owner stop rule applied on 2026-10-25 after the final regression above. All run-owned test/build/browser processes were stopped. Resume from `RESUME-PACKET.md`. Nothing here claims a deployment; the last observed check results are recorded as observations to re-verify on resume.

## Resume round 2026-10-26 (owner revoked the 8% guard)

Executor: Devin Ultra Cloud only. Independent review: separate read-only Ultra Cloud session (https://app.devin.ai/sessions/8417fe21171c4ae0b22ecd4fccaadfbc), report REVIEW-FINDINGS.md attached in the owning chat. Browser QA: Devin testing agent against a fixture-backed local dev server (no live Telegram, no external accounts, fixture OPENAI key, no chat turns).

| Item | Commit | What changed | Evidence |
| --- | --- | --- | --- |
| Settings Automation UI | 34e8a0c | app/oron-capabilities.tsx: jobs (create once/daily/weekly, pause/resume/cancel, acknowledge uncertain runs), skills (opt-in switch, package inspect/import, proposals evaluate/promote/reject/archive/restore, disable/enable/export, propose improvement), specialists (read-only profiles), remote MCP (inspect/connect/tool subset/approve/refresh/revoke, token never shown), provider failover (opt-in + private route), voice notes list. Settings POST validates skillImprovementEnabled and generationFailover; /api/state exposes them; GET /api/failover, GET /api/voice-transcripts; jobsSummary.uncertain. | tests/capability-settings.test.ts 2/2 |
| B8 companion observe | 7c82ab5 | Popup "Observe page (read-only)": URL/title/headings/field+form counts only, POST /api/browser/device/observe; e2e observes before the first inspection and asserts 1 observation, 0 inspections. | b8/e2e-observe.log 1/1 (sha256 3901ff3d) |
| AGENTS.md routing bullets | 067d1bb | Owner-approved local edit reconciled (bullets 1 and 3 only). | diff |
| Review repairs F01-F14 | 20b4123 | F01 lease-expired run holds schedule, acknowledgement advances; F02 cooldown never fences the only provider allowed for a data route, cooldown 45 s; F03 invalid digest deleted on inspection and when a quoted memory is forgotten; F04 MCP redirect:'error' + wider private ranges; F05 anchored credential regex (3 modules); F06 quiet-hours lateness from quiet end; F07 health follow-ups owner-joined; F08 busy prompt job deferred not failed (max 6); F09 observation drops query string; F10 result discarded if connection changed mid-call; F11 auth_expired must refresh before approve; F12 traces need opt-in, SQL filter, 30-day purge; F13 voice notice without final full stop; F14 receipts capped 200 and shown in Settings; F16 owner in digest id; F17 control chars stripped. B3a injection phrasing rejected. B3b failed examples kept on proposals; skill-improve job action for background curation (proposals only). | focused suite 40/40 (repairs/focused.log d5c8356a), backend 1487/1487 (repairs/backend.log 4f6964dd) |
| Regression tests | 0cd3824, 220fa7b, f584eed | F01 acknowledgement advances and redelivers; F02 primary answers private turn while cooling down; hyphenated prose not credential-shaped; owner-scoped follow-up health. | tests |

Final regression at f584eed83543dec05cbe007c994f646b95a3798b (site tree 09506f5c4e01ed3751651d7292ae9956fcde3831), logs in the run's evidence folder final2/: backend 1487 pass / 0 fail (d6d02c7a), evaluations 35/35 (284f5f44), SSR 2/2 (77cfc48b), bridges 45/45 (a44a18af), tsc exit 0 (418a5c17), lint 0 errors / 27 pre-existing warnings (2b6d6241), build exit 0 (13987a84), companion e2e 1/1 with ORON_E2E_TIMEOUT_MS=120000 (e22656a8).

Browser QA (testing agent, recording kept): all Automation flows passed on desktop, dark theme and 390 px; no key material in page text or 82 captured API responses; no em dashes in new text. Untested: full MCP connect/approve/refresh/revoke lifecycle (needs a reachable HTTPS MCP server; covered by fixture tests), live delivery/transcription/generation (unconfigured by design). UX note from QA: skills first showed ids; fixed in 20b4123 (definition.title).

Open acceptance gaps, disclosed: no production caller yet for specialist fan-out or remote MCP tool calls beyond the owner's own Settings/API actions (B4/B5 "joined task" integration deferred; no inherited write authority exists to misuse); B2a authenticated external wakeup proof still fixture-only (no live scheduler in Cloud); B2b registry is record-and-inspect, no production handler consumes events; B1 measurement is a synthetic corpus; plan-named specialist profiles differ (public-researcher, fact-checker, venue-scout implemented).

Release artifacts (built from this exact tree, official Sites 1.1.2 helper package-site.mjs): oron-site-source-f584eed8.tar.gz (prefix site/) sha256 5e3a90ed222037a1cb6c6889ada587394995e7c2dde46692e21818946e541d50; oron-deployment-f584eed8.tar.gz sha256 7254ae89daed958228d0db4acef391e7c8d2a1e7fdf2dd0323e71fc3d96662e1 (dist/client, dist/server, dist/.openai/hosting.json, dist/.openai/drizzle); source-manifest-09506f5c.txt sha256 b436b5376bd4563958ff30128246cb779c07388857887c164bc88390134853ac. Publication: not performed from Cloud (no Sites credentials); the owning chat publishes the deployment archive with the native Sites connector. Rollback: republish the previous build from d7fc32bb (Site v129) and reset outer main to 926bdb16; new record kinds (job, job-run, event, skill-package, skill-trace, specialist-run, mcp-connection, voice-transcript, provider-receipt, browser-observation, continuation-summary) are additive rows in the existing records table, no migration to undo.
