# Checks at head 4abaef781e03a2ebda30c2fbef5b059dcb9ebe1a (site tree da324388ae5b93c46cab69ad018cd058e0cfba14, on origin/main 5ed6fd8c = v190 site tree 812db7ce)

Run from site/ with Node v24.22.2. node_modules was not modified during this run: the one-off Playwright install (npm i --no-save playwright; npx playwright install chromium) completed earlier and left package.json and package-lock.json untouched.

## tsc
```
$ npx tsc --noEmit -p .
exit 0
```
## eslint (changed files)
```
$ npx eslint lib/oron/jobs.ts lib/oron/service.ts lib/oron/accountability.ts lib/oron/event-consumer.ts 'app/api/[...path]/route.ts' app/oron-goals.tsx tests/scheduler-tick-resilience.test.ts tests/jobs.test.ts tests/service-whatsapp-advisory.test.ts tests/event-consumer.test.ts
  8:31  warning  'tickJobs' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)

exit 0
```
## scheduler resilience
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/scheduler-tick-resilience.test.ts | grep -E '^ℹ (tests|pass|fail)|^✖'
ℹ tests 23
ℹ pass 23
ℹ fail 0
exit 0
```
## jobs, ingress, whatsapp-advisory, event-consumer, accountability
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/jobs.test.ts tests/scheduler-ingress.test.ts tests/service-whatsapp-advisory.test.ts tests/event-consumer.test.ts tests/accountability*.test.ts | grep -E '^ℹ (tests|pass|fail)|^✖'
ℹ tests 57
ℹ pass 57
ℹ fail 0
exit 0
```
## combined regression (25 files, list in regression-files.txt)
```
$ node --experimental-loader ./tests/node-loader.mjs --test $(cat /tmp/d1-regression-files.txt) | tee /tmp/d1-regression.log | grep -E '^ℹ (tests|pass|fail)|^✖' | sort -u
ℹ fail 1
ℹ pass 326
ℹ tests 327
✖ Check now sends an explicitly requested current search-cited digest to Telegram (47.805156ms)
✖ failing tests:
exit 0
```
## scheduler-service
```
$ cd ../scheduler-service && node --test tests/service.test.mjs | grep -E '^ℹ (tests|pass|fail)|^✖'
ℹ tests 7
ℹ pass 7
ℹ fail 0
exit 0
```
## build
```
$ npm run build | tee /tmp/d1-build.log | tail -3
See https://rolldown.rs/options/checks#plugintimings for more details.


  Build complete. Run `vinext start` to start the production server.

exit 0
```
