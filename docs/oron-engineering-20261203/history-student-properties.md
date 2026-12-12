# Historical student workflow properties

The [backend properties](../../site/tests/historical-student-properties.test.ts) and [browser properties](../../site/tests/historical-student-ui-properties.browser.mjs) add permanent generated coverage for five previously uncovered fixes. The fixtures use synthetic data and deterministic input matrices. Backend fixtures use in-memory SQLite and simulated Telegram delivery. The browser bundles mount the production components and reject any request beyond the synthetic local fixture routes.

## Exact original-parent and fix replays

| Fix / first parent | Generated behavior | Observed first-parent failure |
| --- | --- | --- |
| `78c54c1f` / `79093062` | Four population sizes with both terminal and pending Gmail reviews. Each pass independently deletes and minimizes at most 20 eligible rows in deterministic order. Future rows remain eligible for a future pass. Minimized reviews retain their source and label IDs while clearing display and selection fields. | At 21 or 43 eligible rows per class the first pass processed all 21 or 43 in both classes. The 19- and 20-row controls passed. |
| `9fd0f409` / `ccdb8419` | London winter, London summer and Tokyo. For each zone, a missed 18:00 check-in stays missed when a later wake-up falls in quiet hours. A check-in originally due at 23:00 is correctly released in the morning. The original due timestamp survives in both cases. | All three daytime occurrences gained a new grace window at the morning wake-up and were not reported missed. All three within-quiet-hours controls passed. |
| `cb01cfce` / `506ad530` | Daily-to-daily, daily-to-weekly and weekly-to-daily changes retain the identity and next occurrence of a workspace-only goal without inventing a Telegram preference. Repeating the exact approval returns the same goal. | All three revised goals unexpectedly exposed a new Telegram preference with `enabled: false` and `nextAt: null`. |
| `aeb2ee91` / `652d85d1` | Vary the confirmation’s item type, empty ID, count and status across six malformed responses. The UI keeps the approval pending and only announces completion after the original approval is retried and returns one nonempty string ID per row. | A same-count response containing an empty ID rendered the success panel. |
| `29919caa` / `4c21c982` | Cross a public topic and an ordinary page with two concrete timestamps and the absence of a timestamp. Topics use cited-search wording, pages use verified-read wording, and both preserve the exact timestamp when present. | The first topic card printed “Last verified read” for a cited search. |

Each matching test group exited 1 on the exact original first parent and 0 on the exact fixing commit. The original failures above are assertion failures from runtime behavior. The ten historical test runs used separate `git archive` directories and each revision’s own loader under Node v24.21.0.

## Pinned verification and reproduction

At `092b7bbcb9cc3675ba9c638782ce90418d56b262`, the focused backend group passed **106 tests** with five opt-in live public-provider cases skipped. The focused Chromium group passed **4 tests** without skips. All 15 new named tests passed within those groups. Full site TypeScript and ESLint for both test files passed. No live calls were made.

Run these commands from `site/`.

```sh
node --experimental-loader ./tests/node-loader.mjs --test --test-concurrency=2 \
  tests/historical-student-properties.test.ts tests/student-gmail-label.test.ts \
  tests/student-study-goals.test.ts tests/student-study-delivery.test.ts \
  tests/student-deadline-workbook.test.ts tests/student-public-watch.test.ts
node --experimental-loader ./tests/node-loader.mjs --test --test-concurrency=2 \
  tests/historical-student-ui-properties.browser.mjs \
  tests/student-assessment-deadlines.browser.mjs tests/student-watch-sources.browser.mjs
```

The backend file follows the repository’s `test:backend` test pattern. The browser file follows the repository’s opt-in local `.browser.mjs` convention and requires Playwright Chromium. For a historical replay, unpack `git archive <revision>` into an empty folder, copy the relevant test file into its `site/tests/`, and link installed `site/node_modules`. From the archive’s `site/`, run the applicable test file with `--test-name-pattern` set to `Gmail scheduled`, `Study check-in quiet`, `Workspace-only study goal`, `Assessment deadline review`, or `Only public topic watch`.

The audit host retained `witness.tap` under each full revision in `/tmp/oron-student-wave10.vO58Lp`. That folder also contains `backend-pinned.tap`, `browser-pinned.tap`, `tsc.log` and `eslint.log`.

## Newly classified frozen records

Six additional revisions were verified reachable from frozen `7081d99eac20d324dc20fed0a68d0d6c2df1bc7b`. Each is a source-only, non-merge record without a subject keyword signal. These assessments describe source and frozen test inspection. The six revisions have no new replay in this batch.

| Revision | Classification and changed paths | Frozen evidence and a targeted check |
| --- | --- | --- |
| `962db338` | Functional fix in `site/app/oron-app.tsx`. Keep one review card per action, attached to the newest eligible assistant message, even if action IDs repeat. | Adjacent workflow tests in `site/tests/workflow-chat.test.ts`. No direct card-count assertion was found. Mount a synthetic chat with repeated IDs within and across turns and count review cards attached to each turn. |
| `d1711945` | Functional UI fix in `site/app/oron-watches.tsx`. The next-check dialog holds the opening time as the input minimum while the user edits. | `site/tests/watch-controls-ui.test.mjs` checks that a formatted minimum exists. Add a controlled clock and unrelated rerender while the dialog is open, then exercise the separate submit-time validator. |
| `bf7bf26f` | Refactor in `site/app/oron-watches.tsx`. Moves the same submit-time clock comparison into a module helper. | Next-check submission is exercised by the existing watches browser example. No distinct functional change was established for this revision. |
| `4df08737` | Navigation alignment in `site/app/about/[[...document]]/page.tsx`. Restores native anchor behavior while keeping destination and current-page annotation. | No direct navigation fixture was found. A local navigation request and current-page annotation can be checked independently. |
| `6398342d` | Functional responsive change in `site/app/oron-memory-knowledge.css` and `site/app/oron-memory-page.tsx`. Suppresses the visual tab count at 600 pixels or narrower. | `site/tests/memory-knowledge.test.ts` covers adjacent Memory behavior. No assertion for the tab count across the breakpoint was found. Check 599, 600 and 601 pixel views with a nonzero count. |
| `2d0491a3` | Visual change in `site/components/oron/marks.tsx`. Uses the Obsidian mark for manual and note entries with the original decorative SVG accessibility semantics. | No direct rendering assertion for the provider aliases was found. A component render with the two aliases and an unrelated provider can establish that mapping. |
