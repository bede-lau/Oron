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
