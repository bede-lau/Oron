# Historical planning and review properties

Six distinct historical fixes now have generated regressions in three permanent test files. All six full SHAs were checked against the previous 42 replay rows covering 38 distinct fixes. None was previously counted. Every original first parent failed a runtime assertion and every exact fixing commit passed.

## Exact original-parent and fix replays

| First parent / fix | Property and covered cases | Observed original failure |
| --- | --- | --- |
| `7f21d4fa` / `2904b2bb` | Seven real workflow-planning turns use the same public research topic with different follow-up instructions. Search and synthesis alone, recap, and two explicit no-page-read forms do not offer linked-page reads. Three forms that explicitly request original pages retain the capability. | The planner was offered `links.read` in all four summary or no-page-read cases. All three affirmative controls passed before the fix. |
| `de446502` / `ee21f5b1` | Six SQLite fixtures cross malformed follow-up and workflow-run data with three invalid legacy JSON shapes. Direct and run-scoped commitment lookups finish, preserving unrelated rows and issuing no sends. | All six original lookups threw `malformed JSON`. |
| `64c5204e` / `d1711945` | The next-check dialog holds its opening minimum after a controlled time advance and unrelated rerender. Three clock advances verify it still separately rejects past submissions and sends the intended future schedule with the original due time. | One minute after opening, an unrelated watch transition advanced the existing field’s minimum from 10:10 to 10:11. |
| `20d7b13a` / `53e7bd4a` | Three pasted descriptions cross single-line, multiline and Unicode text. Editing retires each exact token, restores the input, and preserves accessible focus on first review. | The initial edit returned to the textbox without sending a discard for `review-1`. |
| `09e9002b` / `01eb24a7` | Two companies crossed with a year boundary, leap day and same-day accepted timestamp. Every item displays its official filed day and the check timestamp remains real and separate. | The first row showed the December 31 acceptance timestamp in place of the January 1 official filed day. |
| `713ca8de` / `fd936621` | Three synthetic content-connection transitions preserve the selected recent Inbox header. A provider-search results list clears on version rotation. No message content request occurs. | Changing content access to disconnected removed the selected recent header. |

The previously audited scheduler overload injection for `ee21f5b1` passed on both historical snapshots at the existing delivery interception point. The replay above measures the independently changed SQL guard. The new Gmail property uses the historical search-results list as its control because that revision did not yet mount the separate selection renderer inside search results. Adjacent checks on current HEAD still exercise that renderer.

## Verification and reproducible entry points

Pinned scratch HEAD `3b505a63177ceab171a07237c4b0bf7c7d8f1eda` passed **176 backend tests and 10 Chromium tests**, with zero failures or skips. All 17 new named tests passed. The full site TypeScript check and ESLint on the three changed source files passed. All replay inputs, records, browsers, model decisions and providers operated as local fixtures.

From `site/`, run the same focused groups.

```sh
node --experimental-loader ./tests/node-loader.mjs --test --test-concurrency=2 \
  tests/workflow-chat.test.ts tests/scheduler-tick-resilience.test.ts
node --experimental-loader ./tests/node-loader.mjs --test --test-concurrency=2 \
  tests/historical-student-ui-properties.browser.mjs tests/student-pasted-calendar.browser.mjs \
  tests/student-gmail-content.browser.mjs tests/student-sec-filings.browser.mjs \
  tests/watch-controls-ui.test.mjs
./node_modules/.bin/tsc --noEmit --incremental false --pretty false
./node_modules/.bin/eslint tests/workflow-chat.test.ts tests/scheduler-tick-resilience.test.ts \
  tests/historical-student-ui-properties.browser.mjs
```

On the audit host, `output/oron-engineering-20261203/wave12-history-replays/` contains the original witness blocks and browser fixture, 12 exact per-revision TAP logs, both pinned suite logs, static-check logs, a full-SHA manifest and the `run-replays.sh` command. Invoke the runner as `bash run-replays.sh /absolute/path/to/Oron /absolute/path/to/new-output` with Node v24.21.0, installed site dependencies and local Playwright Chromium. The runner reconstructs each archived head, appends only the two new backend property blocks or copies the browser fixture, and checks for an assertion failure on the first parent and success on the fix.

For manual replay, use `git archive <revision>` into a new temporary directory and link `site/node_modules`. Append only the property block starting with its historical fix comment to the archived backend file, or copy the complete browser test. From the archive’s `site/`, use `node --experimental-loader ./tests/node-loader.mjs --test --test-name-pattern <pattern> <file>`.

| Fix | Test file and pattern |
| --- | --- |
| `2904b2bb` | [workflow-chat.test.ts](../../site/tests/workflow-chat.test.ts) · `Workflow planner exposes` |
| `ee21f5b1` | [scheduler-tick-resilience.test.ts](../../site/tests/scheduler-tick-resilience.test.ts) · `Commitment outcome lookup skips` |
| `d1711945` | [historical-student-ui-properties.browser.mjs](../../site/tests/historical-student-ui-properties.browser.mjs) · `Opening a next-check dialog` |
| `53e7bd4a` | Same browser test · `Editing a pasted Calendar review` |
| `01eb24a7` | Same browser test · `Each SEC result` |
| `fd936621` | Same browser test · `Only selected recent Gmail headers` |

## Additional frozen records classified

These six source-and-test changes are reachable from frozen `7081d99eac20d324dc20fed0a68d0d6c2df1bc7b` and absent from the prior 79-record classification and 38-fix replay manifests. Source and existing test assertions were inspected. These rows have no new archived replay.

| Revision and source | Classification and directly observed diff | Existing evidence |
| --- | --- | --- |
| `9332ea85` · `site/app/student-public-watches.tsx` | Functional presentation repair. Gives the official government feed a readable link label instead of presenting the full long address in review. | `site/tests/student-watch-sources.browser.mjs` asserts one exact official-feed link name and destination. Additional narrow viewport widths have no independently established property in this audit. |
| `761f4053` · `site/app/student-public-watches.tsx` | Wording and date-display correction. Describes an item’s feed date and clarifies the material covered by an apprenticeship news watch. | `site/tests/student-watch-sources.browser.mjs` directly checks one item date and visible review flow. No generated coverage across item dates was found. |
| `30413906` · `site/app/student-groceries.tsx`, `site/lib/oron/student-grocery.ts` | Feature. Adds review, confirmation and status for a private follow-up tied to a saved exact grocery basket. | Direct cases in `site/tests/student-grocery.test.ts`, `site/tests/student-grocery.browser.mjs`, and `site/tests/private-providers-workerd.e2e.mjs` cover saved receipt, conflict and replay. |
| `4fff4acc` · `site/app/student-gmail-provider-draft.tsx` | Functional recovery fix. A lost create response moves the browser to an uncertain checking state instead of offering another create. | Original direct, single lost-acknowledgment example in `site/tests/student-gmail-provider-draft.browser.mjs`. Repeated lost responses and a later known receipt are candidates for a parameterized local test. |
| `0ad4a671` · `site/lib/oron/student-public-watch.ts` | Functional reporting fix. Separates new cited matches, a complete empty result, and an incomplete public search. Empty/error paths retain the baseline. | `site/tests/student-topic-watch.test.ts` distinguishes the conditions sequentially in a shared lifecycle. No separately isolated generated cross-product was found. |
| `8af05b2b` · `site/lib/oron/student-topic-observation.ts` | Functional retrieval fix. Retains already-seen items in a 200-entry bounded recency history so ranking omissions cannot cause false new alerts. | Direct stateful example in `site/tests/student-topic-watch.test.ts` removes and restores one result, then changes it. A temporary-omission duration and history-cap matrix would be a new property. |
