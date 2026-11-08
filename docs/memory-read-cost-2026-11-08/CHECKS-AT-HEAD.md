# Checks at head dfdd6f7093016724a1d1477f6c384ca2cbdc4bb9 (site tree 70bfb5cab2f1f55be5cea7af4feb2ffb37ec9ca6), branch from origin/main bf4b469

Run from site/ with Node v24.22.2 on 2026-11-08; 'process exit' is the exit status of the node/npm process, not of a pipeline.

## tsc
```
$ npx tsc --noEmit -p .
process exit 0
```
## eslint (changed files)
```
$ npx eslint lib/oron/auto-memory.ts lib/oron/conversations.ts lib/oron/forget.ts lib/oron/d1-diagnostic.ts tests/memory-read-cost.test.ts tests/memory-read-cost-contracts.test.ts tests/auto-memory-selection-equivalence.test.ts tests/d1-diagnostic.test.ts
/home/ubuntu/repos/Oron-diag/site/tests/memory-read-cost.test.ts
  18:7  warning  'INDEXES' is assigned a value but never used  @typescript-eslint/no-unused-vars
✖ 1 problem (0 errors, 1 warning)
process exit 0
```
## new suites: contracts + equivalence + diagnostic
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/memory-read-cost-contracts.test.ts tests/auto-memory-selection-equivalence.test.ts tests/d1-diagnostic.test.ts
ℹ tests 18
ℹ pass 18
ℹ fail 0
process exit 0
```
## focused: conversations, turns, agent-context, continuation, forget, auto-memory, resilience
```
$ node --experimental-loader ./tests/node-loader.mjs --test tests/conversations.test.ts tests/conversation-turns.test.ts tests/agent-context.test.ts tests/continuation.test.ts tests/forget-records.test.ts tests/forget-races.test.ts tests/auto-memory-engine.test.ts tests/scheduler-tick-resilience.test.ts
ℹ tests 197
ℹ pass 197
ℹ fail 0
process exit 0
```
## combined regression (25 files from the PR #15 list, plus d1-diagnostic, contracts, equivalence)
```
$ node --experimental-loader ./tests/node-loader.mjs --test $(cat ../docs/d1-overload-2026-11-05/regression-files.txt) tests/d1-diagnostic.test.ts tests/memory-read-cost-contracts.test.ts tests/auto-memory-selection-equivalence.test.ts | tee /tmp/mrc-regression.log; exit ${PIPESTATUS[0]}
ℹ tests 347
ℹ pass 342
ℹ fail 5
✖ failing tests:
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (1.886738ms)
✖ Check now sends an explicitly requested current search-cited digest to Telegram (50.884923ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (5.190716ms)
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (68.257367ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (6.436604ms)
process exit 1
```
## read-cost harness (scale 0.25) + real-D1 replay on this head
```
$ MEMORY_COST_SCALE=0.25 MEMORY_COST_OUT=/tmp/mrc-final.json node --experimental-loader ./tests/node-loader.mjs --test tests/memory-read-cost.test.ts >/dev/null && node ../docs/memory-read-cost-2026-11-08/replay-d1.mjs /tmp/mrc-final.json ../docs/memory-read-cost-2026-11-08/final-d1-scale-0.25.txt
=== ensureLegacy warm (marker present): per list/search/defaultConversation call: 1 statements, rows_read 1, rows_written 0, D1 duration 0.0 ms (plan estimate was 1)
=== setup: drop legacy marker: 1 statements, rows_read 1, rows_written 1, D1 duration 0.0 ms (plan estimate was 1)
=== ensureLegacy cold (marker absent, no legacy rows): first call after marker loss: 4 statements, rows_read 2, rows_written 2, D1 duration 0.0 ms (plan estimate was 10001)
=== defaultConversation (Telegram, jobs, inbox advisories, scheduling): 5 statements, rows_read 54, rows_written 3, D1 duration 2.0 ms (plan estimate was 54)
=== list(owner) first page: 2 statements, rows_read 104, rows_written 0, D1 duration 0.0 ms (plan estimate was 102)
=== search(owner,'hello work'): 14 statements, rows_read 15014, rows_written 0, D1 duration 21.0 ms (plan estimate was 5014)
=== memoryLearningStatus (learning on): web status, end of every refresh: 7 statements, rows_read 16090, rows_written 0, D1 duration 7.0 ms (plan estimate was 18833)
=== refreshAutoMemory limit 4 (learning on; anchors skip without SITE_ORIGIN, so selection/backfill/claim only): 160 statements, rows_read 19353, rows_written 148, D1 duration 26.0 ms (plan estimate was 22019)
=== forgetSources(owner,[s1]) incl. whole-owner messageCount recompute: 5 statements, rows_read 24896, rows_written 1019, D1 duration 47.0 ms (plan estimate was 18772)
=== forgetMemories(owner,[mem1]) incl. whole-owner messageCount recompute: 7 statements, rows_read 21909, rows_written 192, D1 duration 24.0 ms (plan estimate was 17322)
=== remove(owner,c5): conversation delete: 15 statements, rows_read 5867, rows_written 52, D1 duration 2.0 ms (plan estimate was 21429)
=== forgetPrivateRecord(memory mem3): closure read, fences, chat cleanup, workflow purge: 20 statements, rows_read 38481, rows_written 116, D1 duration 25.0 ms (plan estimate was 28534)
process exit 0
```
## real-D1 differentials on this head
```
$ node ../docs/memory-read-cost-2026-11-08/equivalence-d1.mjs | head -1 && node ../docs/memory-read-cost-2026-11-08/recount-equivalence-d1.mjs
Real-D1 (workerd) differential check of UNQUEUED_ANCHOR_SQL vs QUEUED_ANCHOR_NOT_EXISTS_SQL: 42 identical, 0 different
Original counts: {"0":4,"1":5,"":1,"-0":0,"01":1,"1.0":1,"1000.0":0,"1e3":1,"9007199254740993":1,"ABC":1,"[1]":2,"abc":1,"null":1,"true":0,"x y":1,"ünï":1} (rows_read 529)
CTE grouped by raw value (branch before fix): DIFFERENT -> "0": original 4 vs 3; "1": original 5 vs 4 (rows_read 305)
CTE grouped by CAST(... AS TEXT): identical to the original (rows_read 118)
CTE raw groups, sum of matching groups: identical to the original (rows_read 433)
process exit 0
```
## build
```
$ npm run build | tee /tmp/mrc-build.log; exit ${PIPESTATUS[0]}
  Build complete. Run `vinext start` to start the production server.
process exit 0
```
## Baseline: pristine current origin/main bf4b469, detached worktree (node_modules linked), same day, same Node
```
$ git rev-parse HEAD  # bf4b4694c03d9119ab3ab6f8f69008a6cef58a34
$ node --experimental-loader ./tests/node-loader.mjs --test tests/mastodon-lifecycle.test.ts tests/monitor-api.test.ts tests/watch-now.test.ts
ℹ fail 5
ℹ pass 18
ℹ tests 23
✖ Check now sends an explicitly requested current search-cited digest to Telegram (28.453036ms)
✖ MCP goal check is service-gated, runs only due goals, and exposes a sanitized receipt (4.749808ms)
✖ failing tests:
✖ run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent (63.037333ms)
✖ run-now preview exposes the exact event date and price unit for a qualifying citation-linked event (6.990822ms)
✖ scheduled checks send a new status once and preserve unknown timestamp semantics (1.875387ms)
process exit 1
```
