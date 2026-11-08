# Checks at head 84f8a28e51646323d90a882f4bd65a9b4493948e (site tree 3bc0ff8926554133b7e9d879792a4cb350976a57), branch from origin/main 61259c2b

Run from site/ with Node v24.22.2; 'process exit' is the exit status of the node/npm process, not of a pipeline.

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
ℹ tests 29
ℹ pass 29
ℹ fail 0
process exit 0
```
## combined regression (25 files from the PR #15 list, plus d1-diagnostic)
```
$ node --experimental-loader ./tests/node-loader.mjs --test $(cat ../docs/d1-overload-2026-11-05/regression-files.txt) tests/d1-diagnostic.test.ts | tee /tmp/diag-regression.log; exit ${PIPESTATUS[0]}
ℹ pass 328
ℹ fail 5
✖ failing tests:
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (2.237693ms)
✖ Check now sends an explicitly requested current search-cited digest to Telegram (44.499259ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (4.726872ms)
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (62.116608ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (5.46115ms)
process exit 1
```
## build
```
$ npm run build | tee /tmp/diag-build.log; exit ${PIPESTATUS[0]}
  Build complete. Run `vinext start` to start the production server.
process exit 0
```
