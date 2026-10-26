# Resume packet: stop guard checkpoint (8% remaining), 2026-10-25 [superseded: see "Released" at the end; the stop guard was revoked and the work was completed and published as v130]

Written when the owner's stop guard fired. This is a checkpoint, not a release claim: nothing is claimed green or deployed beyond the exact observations below.

## Where the source is
- Repository: github.com/bede-lau/Oron. Branch `codex/oron-hermes-openclaw-20261025` (pushed). Baseline `origin/main` = `926bdb1657f9975c91d06ab1bb2319ed03b66abf`, untouched.
- Last code commit: `2072edfd447ea0763746c23fd0acff24dded3c8d` (fix(B5) registry approval class). Final ledger commit `dbca2fde74c882d164fc2bef0c9c7a4794ad490b`. This checkpoint commit follows and changes docs only, so `git rev-parse <tip>:site` stays `83d7af512d4071451b92e0ffc61412c5ae257622`.
- Exact tested `site/` archive: `git archive --format=tar.gz --prefix=oron-site/ 2072edf:site`, sha256 `9b2f29f4b93ff4895d7948fa80918ec604a6cb531b14d851335b0ddb52953143`.

## Completed batch commits (all on the branch, each followed by a ledger commit)
B0 fff21d6 (docs/baseline), B1 8a07dbe, B2a/B2b (see ledger rows), B3a (ledger 9789d06), B3b (ledger 3acd1fd), B4 (ledger 50c2f65), B5 (ledger 4358eca) + fix 2072edf, B6 bcfa090, B7 caeeecb, B8 (ledger 2980af1). Full table: BATCH-LEDGER.md.

## Last observed check results (Cloud VM, Node 22.23.4; logs hashed in the session's /home/ubuntu/oron-evidence/final/sha256.txt)
- `npm run test:backend`: 1485 tests, 1485 pass, 0 fail (run after 2072edf).
- Integration-registry regression: one failure was observed in the first final run (`integration-lanes-activation`: reads must carry approval `none`; `mcp.remote.read` had `owner_review`). Fixed in 2072edf (approval moved to the connection, op is `approval:'none'`); the three affected test files passed 86/86 and the full backend rerun passed. Treat as "fixed, last observed green", re-verify on resume.
- `npm run test:evaluations` 35/35; `npx tsx --test tests/reply-summary-render.test.tsx` 2/2; `npx tsc --noEmit` exit 0; `npm run lint` 0 errors / 27 warnings; bridges (B0 command, 4 files) 45/45; `npm run build` exit 0; companion e2e 1/1 only with `ORON_E2E_TIMEOUT_MS=120000` (46.5 s on this VM; default 25 s budget still times out here).
- Not run after the stop guard: nothing. No checks were started after the stop message.

## Review state
- Every batch had its own review/repair pass recorded in the ledger (duplicate-trace consumption and archived-rejection suppression in B3b; registry approval class in B5; stranger voice updates never queued in B6; final error status from the last failed attempt in B7; observation ordering by rowid in B8).
- Not yet done: an independent end-to-end review of the whole branch diff against main, and a Settings UI for the new opt-ins (skillImprovementEnabled, generationFailover, MCP connection review, specialist profiles are API-only so far).

## Blockers
- Sites publication: this VM has no nested `site/.git`, no Sites source remote, no Site credentials or publish tooling. Release must be done from `~/Desktop/Oron` (steps in BATCH-LEDGER.md "Release handoff"). Live Site remains v129 / source `d7fc32bb...`.
- No live Telegram message was sent; voice ingestion and job delivery are fixture-proven only.

## To resume
1. `git fetch origin && git checkout codex/oron-hermes-openclaw-20261025`, `cd site && npm run install:ci`.
2. Re-run the final table above; confirm 1485/1485 and `integration-lanes-activation` passes.
3. Independent diff review vs main, then the owner's Desktop release steps, then verify published source commit = outer `site/` tree `83d7af51...`.


## Superseded 2026-10-26

The owner revoked the 8% stop guard and the remaining work was completed in the resumed run: Settings Automation UI, companion read-only observation, independent review and repairs F01-F14, regression round at f584eed83543dec05cbe007c994f646b95a3798b (site tree 09506f5c4e01ed3751651d7292ae9956fcde3831). See BATCH-LEDGER.md "Resume round 2026-10-26" for counts, log hashes, artifacts and the remaining disclosed gaps. Publication from Cloud is still not possible; the owning chat publishes the deployment archive.


## Functional-gap round 2026-10-26 (supersedes the checkpoint above)
- Branch tip (code) d212558d477c216117def36ee822390999bd9589, site tree c4786e46e969dc59f71ed1db3acb2d1d82537a7b; origin/main untouched at 926bdb1657f9975c91d06ab1bb2319ed03b66abf. PR #1 carries the branch.
- Closed: B2b consumer wired into serviceTick; B4 joined document/calendar/public specialists with chat, API and Settings paths; B5 reviewed MCP tools in the planner/chat pipeline with a real-HTTP owned fixture; B2a separate scheduler deployable plus authenticated Site ingress. Independent review round 3 (16 findings) repaired in 6e95165/d212558.
- Checks at d212558: backend 1511/1511, evaluations 35/35, bridges 45/45, SSR 2/2, tsc 0, lint 0 errors / 27 warnings, scheduler-service 4/4, build 0.
- Artifacts: oron-site-source-d212558d.tar.gz, oron-deployment-d212558d.tar.gz (official Sites helper), source-manifest-c4786e46.txt, SHA256SUMS.txt (hashes in BATCH-LEDGER.md).
- Still owner-side only: Site publication through the native Sites connector (Cloud has no Sites credentials). Still fixture-only: Telegram delivery, calendar/MCP production servers.


## Released 2026-10-26 (final status, supersedes everything above)
- Oron private Site v130 published by the owner through the native Sites connector: deployment appgdep_6adf9fa6617881919d8fafeb76163184 at 2026-10-26T18:45:33.734408Z, version appgver_17f287f016948191a8d49c2ea6dcfd07, Sites source bb0428d91d67ba323f23e6b8ba1f4a08fbab1dc9 = site tree c4786e46e969dc59f71ed1db3acb2d1d82537a7b from code d212558d477c216117def36ee822390999bd9589; branch tip at release bd2e41697f7335eb9a328fb3e3c55741d71dd836.
- Nothing is left to resume for this plan. Follow-ups are owner setup choices, not open work: deploy scheduler-service and set SCHEDULER_SECRET to enable background ticks; connect a production HTTPS MCP server and review its read-only tools in Settings; opt in to failover/TTS/providers as wanted.
- Rollback remains: republish v129 (d7fc32bb), reset outer main to 926bdb16, unset SCHEDULER_SECRET.
