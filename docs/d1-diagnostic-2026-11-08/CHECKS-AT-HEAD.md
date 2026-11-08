# Checks at head b148c471dcb3be175e7bd18ba1c958f83115aa65 (site tree db7f293c605508582d9a4496bdf46027f1126a49), branch from origin/main 61259c2b

Run from site/ with Node v24.22.2 on 2026-11-08; 'process exit' is the exit status of the node/npm process, not of a pipeline. Real-D1 workerd probe: WORKERD-PROBE.md.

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
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (2.06605ms)
✖ Check now sends an explicitly requested current search-cited digest to Telegram (34.884728ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (10.395592ms)
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (72.068999ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (6.026561ms)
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
✖ Check now sends an explicitly requested current search-cited digest to Telegram (33.774908ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (5.517952ms)
✖ failing tests:
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (89.050589ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (5.908406ms)
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (1.690498ms)
process exit 1
```

The regression's failures are exactly these, identical on pristine current main the same day; none is caused by this branch, and the regression is not all passing (process exit 1).
