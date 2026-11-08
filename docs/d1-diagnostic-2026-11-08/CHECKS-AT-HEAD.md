# Checks at head b985e3e46bb85586cf7610e5d93c0f34f2e33763 (site tree d79805a44ea1625d8158414ece21a69a57d6f9c8), branch from origin/main 61259c2b

Run from site/ with Node v24.22.2 on 2026-11-08; 'process exit' is the exit status of the node/npm process, not of a pipeline.

## tsc
```
$ npx tsc --noEmit -p .
process exit 0
```
## eslint (changed files)
```
$ npx eslint lib/oron/d1-diagnostic.ts lib/oron/store.ts 'app/api/[...path]/route.ts' tests/d1-diagnostic.test.ts tests/scheduler-tick-resilience.test.ts
/home/ubuntu/repos/Oron-diag/site/app/api/[...path]/route.ts
  50:58  error  Do not assign to the variable `module`. See: https://nextjs.org/docs/messages/no-assign-module-variable  @next/next/no-assign-module-variable
✖ 1 problem (1 error, 0 warnings)
process exit 1
```
## d1-diagnostic + scheduler resilience
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/d1-diagnostic.test.ts tests/scheduler-tick-resilience.test.ts
ℹ tests 33
ℹ pass 33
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
## combined regression (25 files from the PR #15 list, plus d1-diagnostic)
```
$ node --experimental-loader ./tests/node-loader.mjs --test $(cat ../docs/d1-overload-2026-11-05/regression-files.txt) tests/d1-diagnostic.test.ts | tee /tmp/diag-regression.log; exit ${PIPESTATUS[0]}
ℹ tests 337
ℹ pass 332
ℹ fail 5
✖ failing tests:
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (1.791451ms)
✖ Check now sends an explicitly requested current search-cited digest to Telegram (38.391905ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (4.697468ms)
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (67.447037ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (5.535548ms)
process exit 1
```
## build
```
$ npm run build | tee /tmp/diag-build.log; exit ${PIPESTATUS[0]}
  Build complete. Run `vinext start` to start the production server.
process exit 0
```
## Baseline: pristine current origin/main 61259c2b, detached worktree, same day, same Node
```
$ git -C /home/ubuntu/repos/Oron-v188 rev-parse HEAD  # 61259c2b6c4eb8e60683a302d298fbffb28db5d9
$ node --experimental-loader ./tests/node-loader.mjs --test tests/mastodon-lifecycle.test.ts tests/monitor-api.test.ts tests/watch-now.test.ts
ℹ fail 5
ℹ pass 18
ℹ tests 23
✖ Check now sends an explicitly requested current search-cited digest to Telegram (30.405766ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (4.50401ms)
✖ failing tests:
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (63.413819ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (6.326903ms)
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (1.749921ms)
process exit 1
```

The regression's failures are exactly these, identical on pristine current main the same day; none is caused by this branch, and the regression is not all passing (process exit 1).
