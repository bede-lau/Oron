# Calendar read consolidation

Agenda and availability now call the same Google Calendar Events reader. It validates the list of selected calendars, binds the read to one Google connection, applies a single request deadline, and paginates fully before the caller can report a result. It applies the existing six-calendar, eight-page-per-calendar and 512,000-byte-per-page limits. The response stream is cancelled when the body crosses its limit. The invite-evidence reader shares the bounded JSON parser and retains its 256,000-byte limit and separate lifecycle.

Each caller supplies its own fields, time window and event projection. Agenda requests titles, locations, links and provider revisions. Availability requests busy-state fields, adding summaries only when its caller requests titles. Agenda uses a generic incomplete-response reason for malformed entries and skips non-object rows. Availability uses specific event-list, event and date/time reasons. Both consume each page before requesting a continuation and return their existing unavailable result whenever a required page or connection cannot be verified.

| Verification | Outcome |
| --- | --- |
| Normal agenda, availability, invitation-evidence and email invitation workflow entry points | 246 passes, zero failures or skips. Fixtures covered route behavior, provider response bounds, recurrence expansion, failure reporting and delayed connection replacement. |
| Reader differential against `a887e307` | 90 agenda and busy comparisons matched both the full value and ordered request traces. Covered scoped field lists, early exits, provider statuses, pagination and byte-bounded stream cancellation. |
| Decoder differential against the exact `a887e307` evidence parser | 382 comparisons across both byte caps matched decoded data or rejection and stream cancellation. Covered every two-chunk split of Unicode with and without BOM, bytewise splits, malformed UTF-8 and JSON, missing bodies, oversized responses and stream errors. |
| Source size | The four affected production files totalled 1,279 nonblank lines before this change and 1,277 after. The scope includes the new shared module. |

The first wider run after adding the evidence reader also loaded a newly added numeric-date title property from the concurrent booking work. That run had 294 passes, two skipped opt-in uploads and one booking-title failure. The isolated Calendar read and evidence suite above completed independently. Provider calls in this change were stubbed.

From the `site` directory, run the focused suite with:

```sh
node --experimental-loader ./tests/node-loader.mjs --test tests/calendar-agenda*.test.ts tests/calendar-availability*.test.ts tests/calendar-evidence*.test.ts
```

The historical workflow suite runs from its [pinned Git replay](invitation-workflow-retirement.md#pinned-replay).

The subsequent interval correction keeps the provider event count and omits timed and all-day events whose resolved start equals their end from the busy projection. Google Calendar events use inclusive start and exclusive end bounds. Agenda still displays its own event projection. The combined suite passed all 250 normal and interval tests after the correction. It adds one nonblank production line to the transport-only total, giving a net reduction of one line across the four files. ESLint finished with zero errors and the existing `_terms` warning in `calendar-evidence.ts`.
