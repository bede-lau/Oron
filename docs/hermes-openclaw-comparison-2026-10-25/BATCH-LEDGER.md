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
| Backend | `npm run test:backend` | see table update below |
| Evaluations | `npm run test:evaluations` | see table update below |
| Types | `npx tsc --noEmit` | exit 0, no output |
| Lint | `npm run lint` | 0 errors, 27 warnings |
| Bridges | `node --experimental-loader ./tests/node-loader.mjs --test tests/vault-bridge.test.mjs tests/personal-inbox-bridge.test.mjs tests/personal-inbox-connection.test.mjs tests/personal-inbox-keychain.test.mjs` | exit 0 |
| Browser companion e2e | `ORON_PLAYWRIGHT_MODULE=<session playwright 1.56.1> node --experimental-transform-types --experimental-loader ./tests/node-loader.mjs --test tests/browser-companion.e2e.mjs` | pending |
| Build | `npm run build` | pending |

## Release route

- Site project `appgprj_6abb1e9652448191a536aaedd345ff00`, owner-private URL https://oron-assistant-260929.bedelau59.chatgpt.site
- Capability check in this VM: no Sites source remote, no Sites plugin/publish tooling, no Site credentials in the environment (checked env, `~/.config`). Release from the Cloud VM is therefore a handoff: exact branch SHA + site tree hash + archive sha256 for the owner's `~/Desktop/Oron` checkout (pull, commit/push inside `site/`, publish via the Sites plugin).

## Batch status

| Batch | Status | Commit | Review | Notes |
| --- | --- | --- | --- | --- |
| B0 | in progress | | | baseline + docs + ledger |
| B1 | pending | | | |
| B2a | pending | | | |
| B2b | pending | | | |
| B3a | pending | | | |
| B3b | pending | | | |
| B4 | pending | | | |
| B5 | pending | | | |
| B6 | pending | | | |
| B7 | pending | | | |
| B8 | pending | | | |
