# Historical workflow properties

The [workflow regression suite](../../site/tests/historical-workflow-properties.test.ts) exercises five independently replayable properties across four Git fixes. The inputs are finite sets of synthetic cases. The watch property uses the actual workspace API with an in-memory SQLite store. Its test rejects external requests.

## Historical replay

Each property returned exit 1 from a behavior assertion at the first parent and exit 0 at its fixing revision. Replays used independent Git archives and the test loader from each revision on Node 24.21.0.

| Fix and first parent | Property and cases | First failure on the parent |
| --- | --- | --- |
| `d06b4e69` / `b4e5752b` | The booking parser preserves exact start and end across 48 date and time-range combinations. Sixteen date-only controls request a time. | The ISO date in `Prepare a calendar event called Fixture for 2026-11-07 from 1:40 pm to 2:05 pm Europe/London.` led to an end of 14:40 instead of 14:05. |
| `7c031268` / `be0e4597` | In 16 reply fixtures, tracking query parameters do not protect a dead link from cleanup. A live sibling path or semantically different query remains available with its source. | An unavailable programme link with `utm_source=sample` remained the visible summary. |
| `6c1c8ec8` / `c63ed1ce` | In 24 spoken commitment fixtures, the task retains the method, the named recipient stays separate, and a following explicit deadline still parses. | `send the draft to Maya by this route` lost `by this route`. |
| `6c1c8ec8` / `c63ed1ce` | In 30 spoken clock fixtures, unsupported zone labels preserve the clock and withhold the zone. Relative dates wait for a zone, while explicit dates and UTC/GMT controls stay resolved. | `tomorrow at 09:20 jst` silently used Europe/London and lost the stated clock. |
| `2c5c2fcb` / `42da60d5` | Eighteen clock positions straddle six reviewed local midnights, including daylight saving transitions, leap day and a 45-minute offset. The review pins the exact UTC instant one millisecond before expiry and rejects the input at or after it. | The review omitted the exact expiry for 28 March 2027 in Europe/London. |

## Current verification

The target group ran 185 tests with 180 passes, zero failures and five environment-gated live skips. The five new properties all passed. The live skips were SwiSh, WordPress, TfL status, YouTube and Student Loans Company reads.

Run the same group from `site/`.

```sh
node --experimental-loader ./tests/node-loader.mjs --test \
  tests/historical-workflow-properties.test.ts \
  tests/calendar-booking.test.ts \
  tests/student-commitment-corpus.test.ts \
  tests/student-public-watch.test.ts \
  tests/telegram-rich-replies.test.ts
```

To replay a property, unpack `git archive <revision>` into a temporary directory. Copy the current test file into the archive’s `site/tests/` directory and link the current installed `site/node_modules` into the archive. From the archived `site/`, use the test command above with only the new test file and `--test-name-pattern` followed by the matching prefix. The prefixes in table order are `Calendar date notation`, `Dead-link cleanup`, `Spoken commitment methods`, `Unsupported spoken time zones`, and `Student watch reviews`.

## Calendar title counterexample and fix

`Book called QA for 7/11 at 9am` produced a draft with the correct 7 November start under a fixed 20 October 2026 London clock, but used `QA for 7/11` as the title. The existing booking test expects the literal title before a dated clause with a weekday-prefixed slash date. The same numeric date without a weekday exposed the gap. The owner web `POST /api/chat` and Telegram webhook reach the booking fallback through `ask` when the turn selects that path.

The [booking parser](../../site/lib/oron/calendar-booking.ts) now requires a date preposition, a scheduling boundary and a valid parsed date before treating a slash date as the end of an unquoted title. Quoted titles keep their literal date and apostrophes, and the written date outside the quotes determines the start. The [focused parser regression](../../site/tests/calendar-booking.test.ts) failed on the contaminated title before the repair and passed afterward across 11 date and title combinations. An additional failing check showed that an internal apostrophe let a quoted 7 November override the written 8 November. It also passed after the quote mask was corrected to preserve the full quoted span.

The final combined run covered the historical group above plus `calendar-booking-agent`, `calendar-title-phrase-regression`, `calendar-availability-agent`, `calendar-venue-agent`, and `agent-context`. It ran 355 tests with 348 passes, zero failures and seven environment-gated skips. A separate two-case run through `ask` with the existing simulated router and Calendar fixture created drafts with the exact titles and dates and issued zero provider writes. ESLint reported zero errors and five existing unused bindings in the booking module.
