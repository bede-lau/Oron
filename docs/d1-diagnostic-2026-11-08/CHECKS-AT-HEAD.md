# Checks at head 420b6646c5ef226b9b182909f887e867e4a807b5 (site tree e9bcd822255654d7fcce56f065485625a8a2ff7d), branch from origin/main 61259c2b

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
ℹ tests 30
ℹ pass 30
ℹ fail 0
process exit 0
```
## combined regression (25 files from the PR #15 list, plus d1-diagnostic)
```
$ node --experimental-loader ./tests/node-loader.mjs --test $(cat ../docs/d1-overload-2026-11-05/regression-files.txt) tests/d1-diagnostic.test.ts | tee /tmp/diag-regression.log; exit ${PIPESTATUS[0]}
ℹ tests 334
ℹ pass 329
ℹ fail 5
✖ failing tests:
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (2.374884ms)
✖ Check now sends an explicitly requested current search-cited digest to Telegram (37.128241ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (4.715003ms)
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (62.512121ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (5.961204ms)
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
✖ Check now sends an explicitly requested current search-cited digest to Telegram (32.860186ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (5.79758ms)
✖ failing tests:
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (68.12912ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (6.869338ms)
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (1.780157ms)
process exit 1
```

The regression's five failures are these five, identical on pristine current main the same day; on 2026-11-05 only the monitor-api one failed, so four are date-dependent fixtures. None is caused by this branch. The regression is therefore not all passing (process exit 1).
