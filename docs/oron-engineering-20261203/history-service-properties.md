# Historical service properties

The [service regression suite](../../site/tests/historical-service-properties.test.ts) generates 47 cases across five fixes and exercises scheduler recovery after each of three configurations. Calendar and Notion responses come from in-process fixtures. Source persistence uses in-memory SQLite and simulated object storage. Scheduler tests use injected responses and temporary state files.

## Historical replay

Each property failed with a behavior assertion at its first parent and passed at its exact fixing revision. Replays ran under the test loader from each Git archive using Node 24.21.0.

| Fix and first parent | Generated cases and expected behavior | First failure on the parent |
| --- | --- | --- |
| `86066608` / `985a1dc9` | Twelve failure cases cross three ordinary cadences with short, midrange, oversized numeric and HTTP-date retry hints. The topic response body is canceled and its delay adjusts independently. Successful recovery clears the topic failure count and restores cadence. | The topic lane reported no next-delay value after a 75-second retry hint. |
| `68ca5b9b` / `83d026e6` | Twenty-one Calendar cases vary meeting titles and shifts. Unrelated same-day word overlaps produce no match, plausible title variants at shifted times remain ambiguous, and exact title-plus-interval cases match. | An unrelated Harbour project hike 30 minutes later was treated as a possible duplicate of the review meeting. |
| `d0264641` / `834ae0cb` | Three source collections vary document length past the 60,000-character preview limit. A retrieval timestamp update advances freshness and preserves the existing revision and index token. An edit past the preview changes the revision and token, while the preview remains identical. | A timestamp-only refresh incorrectly advanced the source revision from 2 to 3. |
| `3dd02965` / `8e1a04be` | Six Telegram replies cross equivalent venue links with three distinct pages on the same host. The duplicate is omitted, and the distinct page remains a clickable source. | The venue menu disappeared from the source footer because it shared the venue host. |
| `b6140d08` / `0fec6435` | Four positive Notion requests use an exact URL or repeat the same URL with punctuation. The adapter reads the requested page and verifies its revision. One ambiguous two-page request is rejected before a provider read. | A request with one valid Notion URL was rejected because the page title was not quoted. |

## Reproduce

The combined test run against an exact `9d2b9189` archive passed 143 tests with zero failures and zero skips. From `site/`, run the same group with the following command.

```sh
node --experimental-loader ./tests/node-loader.mjs --test \
  tests/historical-service-properties.test.ts \
  tests/calendar-evidence.test.ts tests/source-lifecycle.test.ts \
  tests/composition-conflicts.test.ts tests/telegram-rich-replies.test.ts \
  ../scheduler-service/tests/service.test.mjs
```

To replay a historical property, unpack `git archive <revision>` into a disposable directory. Add the current test file under the archive’s `site/tests/`, and link the installed `site/node_modules`. From the archived `site/`, run only the generated test file under its Node test loader with `--test-name-pattern`. The prefixes in table order are `Topic scheduler retry`, `An explicit Calendar duplicate`, `Source freshness`, `Telegram source deduplication`, and `Combined Notion reads`.

## Topic scheduler retry ceiling

Before the fix, a simulated HTTP 503 with a one-hour HTTP-date retry hint produced a topic delay of 3,600,000 ms against a 600,000 ms ceiling. The [scheduler header parser](../../scheduler-service/index.mjs) now applies that ceiling to both retry formats. The [focused regression](../../scheduler-service/tests/service.test.mjs) failed before the change and passed afterward for five date and numeric cases. It also confirmed the topic delay still respects the configured cadence floor and leaves the ordinary lane at 30,000 ms.

The scheduler’s `npm test` passed all 17 tests. The generated scheduler property passed as well. These checks used injected responses or loopback fixtures and made no external network requests.
