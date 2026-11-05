# Checks at head c37f8a965d8fe322ff5e63f640360bd899e65d5c (site tree 231c3fa842af35124f910614cbb43133a6bf9f16), branch on origin/main 5ed6fd8c (v190, site tree 812db7ce)

Run from site/ with Node v24.22.2. node_modules was not modified during this run; the one-off Playwright install (npm i --no-save playwright; npx playwright install chromium) completed before it and left package.json and package-lock.json untouched.

'process exit' below is the exit status of the node/npm process itself, not of any grep/tee pipeline. The combined regression exits 1 because of one baseline failure (see Baseline).

## tsc
```
$ npx tsc --noEmit -p .
process exit 0
```
## eslint (changed files)
```
$ npx eslint lib/oron/jobs.ts lib/oron/service.ts lib/oron/accountability.ts lib/oron/event-consumer.ts 'app/api/[...path]/route.ts' app/oron-goals.tsx tests/scheduler-tick-resilience.test.ts tests/jobs.test.ts tests/service-whatsapp-advisory.test.ts tests/event-consumer.test.ts
process exit 0
```
## scheduler resilience
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/scheduler-tick-resilience.test.ts
ℹ tests 23
ℹ pass 23
ℹ fail 0
process exit 0
```
## jobs, ingress, whatsapp-advisory, event-consumer, accountability
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/jobs.test.ts tests/scheduler-ingress.test.ts tests/service-whatsapp-advisory.test.ts tests/event-consumer.test.ts tests/accountability*.test.ts
ℹ tests 57
ℹ pass 57
ℹ fail 0
process exit 0
```
## combined regression (25 files, list in regression-files.txt; full output in d1-regression.log)
```
$ node --experimental-loader ./tests/node-loader.mjs --test $(cat /tmp/d1-regression-files.txt) | tee /tmp/d1-regression.log; exit ${PIPESTATUS[0]}
✖ Check now sends an explicitly requested current search-cited digest to Telegram (50.747465ms)
ℹ tests 327
ℹ pass 326
ℹ fail 1
✖ failing tests:
✖ Check now sends an explicitly requested current search-cited digest to Telegram (50.747465ms)
process exit 1
```
## goal-refresh UI (Playwright 1.64.1, Chromium headless shell 156.0.8078.4, installed locally with --no-save)
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/goal-refresh-ui.test.mjs
✔ Goals refresh on Brief return and focus, and ignore older overlapping reads (2065.10839ms)
✔ recent check-in history is collapsed, readable and does not claim a named automation (569.86113ms)
ℹ tests 2
ℹ pass 2
ℹ fail 0
process exit 0
```
## scheduler-service
```
$ cd ../scheduler-service && node --test tests/service.test.mjs
ℹ tests 7
ℹ pass 7
ℹ fail 0
process exit 0
```
## build
```
$ npm run build | tee /tmp/d1-build.log; exit ${PIPESTATUS[0]}
  Build complete. Run `vinext start` to start the production server.
process exit 0
```
## Baseline: pristine v190 (origin/main 5ed6fd8c, site tree 812db7ce) in a detached worktree
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/monitor-api.test.ts
ℹ fail 1
ℹ pass 7
ℹ tests 8
✖ Check now sends an explicitly requested current search-cited digest to Telegram (51.404377ms)
✖ failing tests:
process exit 1
```

The same single failure ('Check now sends an explicitly requested current search-cited digest to Telegram') is the only regression failure on the branch; it is not caused by this PR.
