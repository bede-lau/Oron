# Historical delivery and retrieval properties

Five previously audited fixes now have deterministic properties in the normal backend suite. The checks exercise in-memory records, the signed scheduler fixture, or production delivery and retrieval adapters with synthetic responses. No external model, Calendar, Telegram, browser executor, GitHub, or Lemmy requests were made.

## Original-parent and fix replays

| First parent / fix | Added property | Observed failure on the original parent |
| --- | --- | --- |
| `a10c0577` / `8d9aaa7d` | Nine group plan cases cross one through three reschedules with delivery one millisecond before, at, and after the revised start. Only the current, unexpired plan can send. Repeating the worker never sends the notice twice. | Before the new plan starts, an obsolete proposal remained eligible. At and after the boundary, the latest notice was marked sent instead of canceled. |
| `0374c2d9` / `b0b6014c` | Three held-job ages. The narrow accountability tick leaves the held run alone. The signed general tick reconstructs exactly one event for the actual held occurrence, ignoring a separate older run. Dismissal survives future ticks and the job remains held. | The general tick produced no uncertainty event for the held run. |
| `86cfd34f` / `d7c052f2` | Start one, two, or three source reads before the shared deadline expires. Every started provider read observes the signal, snapshots keep their last verified content and revision, and the tail and retry succeed on later clean batches. | One started read reported one success and zero failures even after the shared deadline expired. The two- and three-reader cases likewise reported successes. |
| `e977f0e7` / `3357bbf4` | Six browser-summary inputs cross default and explicit source reporting. Four leave an empty citation label after link omission and two retain real citation text. The delivery worker claims each job once and adds the original page only when requested. | The first reply contained “The basil has sprouted. Sources:” after stripping its URL. |
| `46b48863` / `a06b3541` | Vary nonpublic or nonlocal entries from zero through all 20 in the provider’s fixed result window. The observer returns the remaining local public posts. The review copy states the actual provider result bound before filtering. | The old review described the “Latest 20 local posts” even though the observer requests 20 results before filtering. The property checks wording. The observer already used the 20-result bound. |

All five first-parent groups failed with a runtime assertion and all five exact fixing-commit groups passed. The new cases exercise behavior beyond the original single examples. In particular the source test varies worker count and the Lemmy test relates the review wording to the actual query used in the fixture. No claim is made for untested branches of those historical revisions.

## Verification and replay commands

At pinned baseline `c4df9609e71c594e6ec033d78c310c4c0ea7454f`, the focused six-file run passed **215 tests with zero failures or skips**. All 22 new named tests passed within that run. Full site TypeScript and ESLint for the four changed tests passed.

Run from `site/`.

```sh
node --experimental-loader ./tests/node-loader.mjs --test --test-concurrency=2 \
  tests/group-notice-delivery.test.ts tests/scheduler-tick-resilience.test.ts \
  tests/source-overload-propagation.test.ts tests/historical-workflow-output-properties.test.ts \
  tests/student-lemmy-watch.test.ts tests/calendar-evidence-preflight.test.ts
./node_modules/.bin/tsc --noEmit --incremental false --pretty false
./node_modules/.bin/eslint tests/group-notice-delivery.test.ts \
  tests/scheduler-tick-resilience.test.ts tests/source-overload-propagation.test.ts \
  tests/historical-workflow-output-properties.test.ts
```

For each exact replay, unpack `git archive <revision>` into an empty directory and link installed `site/node_modules`. For the first three revisions, append only the block beginning with `// Historical property for <fix>` from the current test file to the same test path in the archive. This keeps the original revision’s fixture and loader. For the last two, copy the complete `tests/historical-workflow-output-properties.test.ts` into the archive. From the archive’s `site/`, use `node --experimental-loader ./tests/node-loader.mjs --test --test-name-pattern <pattern> <test-file>`.

| Fix | Test file and name prefix |
| --- | --- |
| `8d9aaa7d` | [group-notice-delivery.test.ts](../../site/tests/group-notice-delivery.test.ts) · `Current group notice` |
| `b0b6014c` | [scheduler-tick-resilience.test.ts](../../site/tests/scheduler-tick-resilience.test.ts) · `Held job reconstructs` |
| `d7c052f2` | [source-overload-propagation.test.ts](../../site/tests/source-overload-propagation.test.ts) · `Scheduled source deadline` |
| `3357bbf4` | [historical-workflow-output-properties.test.ts](../../site/tests/historical-workflow-output-properties.test.ts) · `Browser result delivery` |
| `a06b3541` | Same output test file · `Lemmy review describes` |

The audit host retains the three standalone appended fixture blocks, the new output file, exact archives and their per-revision `replay.tap` logs under `/tmp/oron-history-wave11.KakxJU`. The pinned group log and static-check output are `pinned.tap`, `tsc.log` and `eslint.log` there.

## Additional frozen records inspected

The following six additional source-only, keyword-negative non-merges are reachable from frozen `7081d99eac20d324dc20fed0a68d0d6c2df1bc7b` and disjoint from the preceding audit tranches. These classifications reflect actual source and frozen test inspection. They do not count toward the five replays above.

| Revision and changed source | Observed behavior and classification | Existing coverage and next entry point |
| --- | --- | --- |
| `7b962023` · `site/lib/oron/agent.ts` | Functional retrieval fix. Allows section-title extraction in ordinary Notion questions even when the explicit direct-source target did not match. | `site/tests/live-notion.test.ts` exercises an already-resolved section, and `site/tests/notion-page-section.test.ts` exercises the adapter. No direct generated coverage was found for ordinary “in Notion” phrases through `ask`. |
| `9fbe74ed` · `site/lib/oron/agent.ts` | Functional retrieval fix. Uses normalized section words from retrieved Notion content to target matching source pages, replacing the single-partial-candidate restriction when matches exist. | Related section and evidence examples in `site/tests/live-notion.test.ts` and `site/tests/direct-source-reply.test.ts`. A synthetic multi-page `ask` fixture can vary plural and exact heading matches and assert which page ID reaches the provider adapter. |
| `744f98fd` · `site/lib/oron/agent.ts`, `site/lib/oron/format.ts` | Functional reply-bound change. The structured response schema and prompt reference the renderer limits for complete short replies. | `site/tests/telegram-long-reply.test.ts` exercises renderer/delivery lengths. No direct assertion comparing schema limits with output normalization limits was found. A synthetic model receiver that captures the schema is the smallest end-to-end check. |
| `354f747a` · `site/lib/oron/followups.ts`, `site/lib/oron/format.ts`, `site/lib/oron/scheduling.ts`, `site/lib/oron/telegram.ts` | Functional rendering change. Suppresses structured source lists on normal Telegram replies and removes source URLs appended automatically to scheduled follow-ups. | Existing Telegram rendering examples in `site/tests/telegram-long-reply.test.ts` and `site/tests/calendar-evidence-preflight.test.ts`. A cross-entry-point property can cover direct, scheduled and follow-up sends under the same source fixtures. |
| `c11f3d86` · `site/app/api/[...path]/route.ts` | Feature. Adds a source-metadata list for the Specialists document picker via `GET /api/sources`. | Adjacent task and source selection cases in `site/tests/specialist-tasks.test.ts`. The list response itself can be checked through the student/workspace HTTP fixture using synthetic source metadata. |
| `f4505eac` · `site/app/oron-capabilities.tsx` | Feature. Adds the Settings UI for creating and canceling joined read-only specialist tasks and listing their evidence. | Existing task lifecycle and isolated-input examples in `site/tests/specialist-tasks.test.ts` cover backend operations. No generated mounted Settings UI case was found. |
