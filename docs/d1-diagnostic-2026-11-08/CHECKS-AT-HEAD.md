# Checks at head 92e7208c9f73e06933537cc2ba6c733d056cfa01 (site tree 3fb4ca175a67c94fcb1558687d76ef7fca66dad0), branch from origin/main 61259c2b

Run from site/ with Node v24.22.2 on 2026-11-08; 'process exit' is the exit status of the node/npm process, not of a pipeline.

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
## d1-diagnostic + scheduler resilience
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/d1-diagnostic.test.ts tests/scheduler-tick-resilience.test.ts
ℹ tests 31
ℹ pass 31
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
ℹ tests 335
ℹ pass 330
ℹ fail 5
✖ failing tests:
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (1.766309ms)
✖ Check now sends an explicitly requested current search-cited digest to Telegram (41.274652ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (4.822924ms)
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (70.860207ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (5.96475ms)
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
✖ Check now sends an explicitly requested current search-cited digest to Telegram (30.161173ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (5.126232ms)
✖ failing tests:
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (74.705042ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (5.966282ms)
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (1.990631ms)
process exit 1
```

The regression's failures are exactly these, identical on pristine current main the same day; none is caused by this branch, and the regression is not all passing (process exit 1).
