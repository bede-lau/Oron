# Checks at head 2505a77aa0e0c50414b5ee4e3fb25b0b90dae397 (site tree 6df6acb0602e3d3083e6944b6e252a3161f564ef), branch from origin/main 61259c2b with v192 snapshot 0e14201f (site tree e678ac7f) merged

Run from site/ with Node v24.22.2 on 2026-11-08; 'process exit' is the exit status of the node/npm process, not of a pipeline.

## Real-D1 workerd probe (WORKERD-PROBE.md), node exit 0
```
{"D1_QUERY_DIAGNOSTIC":"on","D1_QUERY_DIAGNOSTIC_UNTIL":"2026-11-08T14:48:33.588Z"} -> active=True proxyIsNotRaw=True instanceof=True first="v1" raw=[["k1", "v1"]] batchLen=2 batchMixed=[[{"one": 1}], [{"two": 2}]] error="D1_ERROR: no such table: no_such_table: SQLITE_ERROR" sameResults=True logged=True calls=11 metaless=4
{"D1_QUERY_DIAGNOSTIC":"on"} -> active=False proxyIsNotRaw=True instanceof=True first="v1" raw=[["k1", "v1"]] batchLen=2 batchMixed=[[{"one": 1}], [{"two": 2}]] error="D1_ERROR: no such table: no_such_table: SQLITE_ERROR" sameResults=True logged=False calls=None metaless=None
```
## tsc
```
$ npx tsc --noEmit -p .
process exit 0
```
## eslint (changed files)
```
$ npx eslint lib/oron/d1-diagnostic.ts lib/oron/store.ts 'app/api/[...path]/route.ts' tests/d1-diagnostic.test.ts tests/scheduler-tick-resilience.test.ts
process exit 0
```
## d1-diagnostic + scheduler resilience + scheduler-ingress + jobs (v192 overlap)
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/d1-diagnostic.test.ts tests/scheduler-tick-resilience.test.ts tests/scheduler-ingress.test.ts tests/jobs.test.ts
ℹ tests 79
ℹ pass 79
ℹ fail 0
process exit 0
```
## inbox + service suites
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/*inbox*.test.ts tests/service-whatsapp-advisory.test.ts tests/scheduler-ingress.test.ts
ℹ tests 92
ℹ pass 92
ℹ fail 0
process exit 0
```
## goal-refresh-ui (v192 changed it; local Playwright/Chromium, no package changes)
```
$ node --test tests/goal-refresh-ui.test.mjs
ℹ tests 2
ℹ pass 2
ℹ fail 0
process exit 0
```
## combined regression (25 files from the PR #15 list, plus d1-diagnostic)
```
$ node --experimental-loader ./tests/node-loader.mjs --test $(cat ../docs/d1-overload-2026-11-05/regression-files.txt) tests/d1-diagnostic.test.ts | tee /tmp/diag-regression.log; exit ${PIPESTATUS[0]}
ℹ tests 338
ℹ pass 333
ℹ fail 5
✖ failing tests:
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (1.790285ms)
✖ Check now sends an explicitly requested current search-cited digest to Telegram (44.106208ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (5.36962ms)
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (67.637331ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (5.929729ms)
process exit 1
```
## build
```
$ npm run build | tee /tmp/diag-build.log; exit ${PIPESTATUS[0]}
  Build complete. Run `vinext start` to start the production server.
process exit 0
```
## Baseline A: pristine current origin/main 61259c2b, detached worktree, same day, same Node
```
$ git rev-parse HEAD  # 61259c2b6c4eb8e60683a302d298fbffb28db5d9
$ node --experimental-loader ./tests/node-loader.mjs --test tests/mastodon-lifecycle.test.ts tests/monitor-api.test.ts tests/watch-now.test.ts
ℹ fail 5
ℹ pass 18
ℹ tests 23
✖ Check now sends an explicitly requested current search-cited digest to Telegram (27.503433ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (5.139002ms)
✖ failing tests:
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (66.603453ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (6.439146ms)
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (1.76411ms)
process exit 1
```
## Baseline B: pristine v192 snapshot 0e14201f, detached worktree (node_modules linked from this checkout), same suites
```
$ git rev-parse HEAD  # 0e14201f782189ea363d24176c1204eb82904d1a site tree e678ac7f1033ed716df364fd274bdb6d3e6f08f4
$ node --experimental-loader ./tests/node-loader.mjs --test tests/mastodon-lifecycle.test.ts tests/monitor-api.test.ts tests/watch-now.test.ts
ℹ fail 5
ℹ pass 18
ℹ tests 23
✖ Check now sends an explicitly requested current search-cited digest to Telegram (27.906508ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (5.148391ms)
✖ failing tests:
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (65.170206ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (5.668062ms)
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (1.65431ms)
process exit 1
```
