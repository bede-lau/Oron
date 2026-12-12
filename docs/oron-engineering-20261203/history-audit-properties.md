# Historical properties from the frozen audit

The [generated tests](../../site/tests/historical-audit-properties.test.ts) cover five fixes in the frozen history. They call the Telegram Calendar review handler, the scheduler job engine, the Calendar availability parser and renderer, and the workflow planner. All Calendar reads, scheduler delivery, planner output and stored records are synthetic fixtures. No external provider requests were made.

## Exact parent and fix replays

Seven separately selectable properties failed at the original first parent and passed at the exact fixing commit. Each replay used the historical runtime, its own test loader, and the current test source in a disposable Git archive.

| Fix and original first parent | Generated behavior | First failure before the fix |
| --- | --- | --- |
| `973a4dc3` / `431d29b8` | Twelve Calendar reads cross six event counts with complete and partial pages. A complete empty result, a partial empty result and a result capped at ten events have distinct, truthful wording. | A partial page with zero rows incorrectly announced that no events were found. |
| `973a4dc3` / `431d29b8` | Three confirmation gaps produce nine delayed older requests and three newer-review controls. An older update leaves the confirmed reply eligible for delivery. A genuinely newer review supersedes it. | A request at offset 1 displaced a confirmation at offset 2. |
| `8ad49e65` / `2b1a52f1` | Three job schedules cross a post-delivery failure finishing the run. The original delivery is never repeated or reported failed. A reminder with no durable delivery receipt becomes uncertain when its lease expires. | An accepted one-shot reminder produced one `job.run.failed` event. |
| `8ad49e65` / `2b1a52f1` | Three schedules cross a failure advancing the schedule after a sent run was stored. A later tick repairs the job from that run without resending. | The post-delivery schedule write failure produced one `job.run.failed` event. |
| `4abaef78` / `e7e9d04e` | Twenty interleavings cross five schedule or time zone edits, two states for the prior occurrence, and both owner acknowledgement outcomes. A same-millisecond edit retains its fields and determines the recomputed next time. | An updated daily 11:30 UTC schedule was assigned the stale schedule’s next occurrence at 09:00 UTC the following day. |
| `01c4b4f7` / `e3b63b14` | Six explicit Calendar requests cross three short durations with 12-hour and 24-hour clocks. Fixture reads show that a free interval keeps its exact endpoints and an overlap with its last minute makes that interval unavailable. | The 15-minute check from 15:45 to 16:00 was treated as a flexible one-hour query. |
| `8a3cfd7c` / `88e02e17` | Six explicit search-and-summary requests each have a selected-source control. A model that requests unnecessary linked pages recovers to a validated search-and-synthesis plan only when the request is public. | The explicit mountains-in-Wales summary stayed unsupported. |

## Reproduction and limits

The combined group passed **180 of 180** with zero skips on a disposable archive of exact baseline `0d77073b`. Scratch TypeScript and ESLint for the new file passed.

Run from `site/` to repeat the combined check.

```sh
node --experimental-loader ./tests/node-loader.mjs --test \
  tests/historical-audit-properties.test.ts \
  tests/student-telegram-calendar.test.ts tests/scheduler-tick-resilience.test.ts \
  tests/calendar-availability.test.ts tests/workflow-chat.test.ts
```

For a historical replay, unpack `git archive <revision>` into an empty directory. Copy the current property file into its `site/tests/` directory, link installed `site/node_modules`, and run only that file from the archive’s `site/` with `--test-name-pattern`. The matching prefixes in table order are `Partial Calendar pages`, `Older Calendar review`, `Delivered jobs survive finish run`, `Delivered jobs survive advance schedule`, `Acknowledging delivery recomputes`, `Explicit yes-or-no Calendar`, and `Explicit search summaries`.

The `01c4b4f7` property covers interval accuracy. The independent draft-field omission change in that commit still needs generated coverage. The monthly budget revision `6d6afe1a` remains open for replay. In the parent code, both internal abort paths already invalidate the request serial before aborting the transport. A normal late-response fixture could exercise the safety invariant, but the source currently gives no reason to expect it would fail the parent. No synthetic red or production correction is attributed to that revision here.
