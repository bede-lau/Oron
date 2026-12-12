# Calendar availability invariants

## Maximal free intervals

For one date, let `L` be the later of the configured start instant and the first quarter hour at or after `now`. Let `R` be the converted configured end instant and `D` the minimum requested duration. Suppose `L` and `R` are finite, `D > 0`, and every busy interval has finite ordered endpoints `start < end`. The function returns precisely the maximal components of `[L, R)` outside the union of the busy intervals, restricted to components of length at least `D`. Google Calendar defines an inclusive start and an exclusive end, including its all-day date fields. [Google Calendar Event resource](https://developers.google.com/workspace/calendar/api/v3/reference/events)

1. If `R - L < D`, every component is too short. Otherwise, only blocks intersecting `[L, R)` can affect its complement. Filter out the others and consider the blocks in nondecreasing order of start.
2. At each step, the cursor is the maximum of `L` and the ends of the processed blocks. If the next block starts strictly after the cursor, the span between those endpoints is unoccupied. The earlier processed blocks end at or before the cursor, and all unprocessed blocks start at or after the next start. This span is maximal within the window, so emit it exactly when it meets `D`. A start at or before the cursor produces no gap. Advancing to the larger of the current cursor and the current block's end preserves the invariant, including overlapping, nested and touching blocks.
3. After the last block, the span from the cursor up to `R` is the only remaining possible component. A block extending beyond `R` moves the cursor at or beyond `R` and suppresses this final offer. The same argument applies independently to each supported local date in scope.

This concerns occupancy after time-zone conversion. It assumes the provider returned all authoritative busy items and those items were projected to nonempty ranges. It does not prove the provider's snapshot remains current. [Interval selection](../../site/lib/oron/calendar-availability.ts)

The independent grid test marks each occupied minute, collects free runs and checks the actual `freeSlots` result. It covers all 441 ordered pairs of positive intervals made from seven endpoints, at three possible quarter-hour leads and three duration thresholds, for 3,969 combinations. This finite grid is a test witness for the arbitrary-endpoint argument. [Generated regression](../../site/tests/calendar-interval-invariants.test.ts)

## Empty provider interval counterexample

A provider item with equal timed start and end occupied no instant under the half-open contract, but the prior busy projection retained it. The flexible sweep split a free hour at that point, and the ordinary exact-overlap condition treated the same point as a clash. Both synthetic tests failed with a 09:01 UTC point event in an otherwise empty 09:00–10:00 UTC window. The generated cases insert an empty timed event at both boundaries and five interior positions, for both exact and flexible reads. Controls keep positive overlaps blocking while allowing regions that only touch or follow the exclusive end of an all-day event. The observed event count still includes a point-only event. An empty all-day event also failed in a pinned-baseline probe for an exact 23:30–00:30 UTC request. The corrected projection passed all five tests, including the cross-midnight case and a positive all-day control.

The provider projection is the shared correction point. Its output also feeds booking edits, draft conflict checks and explanations, approval-time availability, Gmail and WhatsApp invitation checks, and inbox advisory date-level and exact-add checks. Changing only the free-slot sweep would leave those other paths wrong. [Busy projection](../../site/lib/oron/calendar-availability.ts) · [Approval guard](../../site/lib/oron/actions.ts) · [Calendar commitment](../../site/lib/oron/calendar-commitment.ts) · [Inbox advisory](../../site/lib/oron/inbox-advisory.ts)

## Offer handoff and limits

For a positive requested duration and a visible flexible offer, the displayed instant range is the duration-long prefix of the stored free component. Recovering that structured component and calling `bookedInterval` for the same duration produces the same absolute timestamp pair. The prefix remains within the original free component by its minimum-length condition. Explicit changes in duration, date or time are new selections, and draft and approval recheck current availability. [Offer construction](../../site/lib/oron/calendar-availability.ts) · [Slot recovery and clipping](../../site/lib/oron/calendar-booking.ts)

A booking follow-up uses the newest valid availability receipt. A modern receipt with no valid offers supplies zero candidate intervals, even if it records the exact time the user requested. The writer marks a new incomplete read with an explicit empty `offered` array and leaves the check time unset. The reader keeps the distinction between an empty modern receipt and a legacy receipt without offer evidence.

| Saved receipt | Booking recovery |
| --- | --- |
| Modern nonempty offers | Use the validated timestamp pairs in stored order and preserve the check time for freshness. |
| Empty or malformed offers, or a check timestamp without any offer payload | Return zero slots. The newest receipt remains selected and cannot fall back to an older offer. |
| Existing incomplete completion with legacy fixed-time fields only | Return zero slots and no check time. The fenced chat history passes the persisted completion status into the handoff. |
| Original fixed-time format without offer or check-time fields or explicit incomplete status | Preserve the previously supported fixed candidate. Requires the existing fresh availability check before a draft and again before execution. |

Before `e6ef0919`, the structured availability fields and `evidence_ready` status were identical for a successful, taken or past exact result. Those older completed outcomes differed in their reply text. The preserved legacy path can therefore reuse a request from one of those indistinguishable rows as a candidate. It continues to require a fresh provider read and approval. Classification by legacy reply text is outside this change. [Offer parsing](../../site/lib/oron/calendar-availability.ts) · [Booking recovery](../../site/lib/oron/calendar-booking.ts) · [Fenced chat history](../../site/lib/oron/agent.ts)

Four focused cases reproduced the old behavior before the write and read correction. The durable `ask` fixture independently reproduced a draft from an old incomplete row both on the baseline and with only the writer and reader corrections. With the completion projection, the same fixture requests clarification, saves zero drafts and makes zero model or Calendar calls. It seeds an older verified offer to check that recovery cannot jump back to that turn. The existing positive v88 handoff still produced the exact reviewed draft. [Offer provenance tests](../../site/tests/calendar-offer-provenance.test.ts) · [Booking agent tests](../../site/tests/calendar-booking-agent.test.ts)

The old range label rendered a real one-hour New York offer from 05:30 UTC to 06:30 UTC as `1:30 am–1:30 am`. Availability and booking readbacks now show `1:30 am GMT-4–1:30 am GMT-5` for that offer. Both formats use the same formatter; a positive range whose endpoints are non-increasing on the same local date includes both offsets. The property checks equal and reversed wall times inside the repeat plus a normal control, and asserts the actual offer timestamps. The targeted Calendar run passed 75 tests with two existing skips.

Run from `site` with the local test loader. The availability checks supply synthetic responses and make no provider requests.

```sh
node --experimental-loader ./tests/node-loader.mjs --test tests/calendar-interval-invariants.test.ts tests/calendar-offer-provenance.test.ts tests/calendar-booking-agent.test.ts
```
