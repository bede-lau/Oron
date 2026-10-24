# Batch status — integration reliability (Devin, isolated branch)

Branch: `codex/integration-reliability-20261024` (isolated Cloud clone; the owner's shared checkout is untouched). Start: `b61c6d0`.

## Batch 0 — baseline (complete)
- `npm run install:ci` ok (Node 24.21). Baseline reproduced exactly: **1151 tests, 1144 pass, 7 fail** (`npm run test:backend`, 11.5 s).
- Failures: approval-inspection ×2 (legacy `Review Calendar event` header), calendar-availability-agent (wall-clock + trailing period), calendar-availability (wall-clock past-start), calendar-booking-agent (legacy header), calendar-routing-feedback (read detour absorbed into event chain with no router), PA-36 (link-based intent seeded into free-text event state).
- `npx tsc --noEmit`: 18 pre-existing errors at baseline (tests/calendar-booking-agent.test.ts payload narrowing ×8, tests/turn-router.test.ts ×10); unchanged by this work. No hooks/husky in repo.

## Batch 1a — seven baseline failures (complete, commit f82cb0c)
Causal fixes (source):
- `calendar-event-state.ts` `activePendingEvent`: a needs-input intent whose request contains a URL (Eventbrite/link flow) keeps its verified public-read path and is never seeded into free-text event state → PA-36 resumes to `approval_required` with the linked read retried.
- `agent.ts`: `zeroModelReadDetour` — with `MODEL_FIRST_ROUTER=false` a clear read-only calendar question (`isQuestionDetour` ∧ (`isCalendarReadQuestion` ∨ agenda wording)) is a paused detour, not an event-chain answer → `calendar_task_read` with `pausedIntent`, original create prompt resumes.
Presentation-only test updates (per coordinator rule; semantics preserved/added):
- Telegram review card contract is the concise human card (`Here’s the calendar draft:\n\n“<title>”\n<local date, time range + zone>` + optional `At <location>` / `Colour:` / `Note:`), no provider IDs/account lines. Tests now assert: card starts with that header, contains the fixture title **and** fixture local date/time text independently, equals the render of the **exact stored payload**, stored payload fields (calendarId/start/end/timeZone), verified target (`account`, `owner@example.com`), draft status, plus the unchanged expiry/replay/owner-only/one-tap-once assertions.
- Availability: voice keeps no final full stop; regex accepts `(London time)` followed by `.`+space or end; fixture clocks frozen (Tue 20 Oct 2026 11:27Z) / `now` injected; the past-start safety guard (`has already passed`) is untouched.

## Batch 1b — broad calendar read activation + bounded ranges (complete pending push)
- `calendar-agenda-intent.ts`: owner-scoped retrieval verbs (return/get/give/fetch/pull/read/grab/send me/tell me/share/display/retrieve…), nouns (calendar/schedule/agenda/events/appointments/meetings/plans/diary/work week), relative phrasings (`anything planned tonight?`, `what do I have today?`); exclusions for writes, availability, negation, hypothetical, quoted, third-party; `parseCalendarRange` (this/next week, weekend, work week, next N days, this/next month, `from X to Y`, `between X and Y`, ISO/explicit dates) with Monday week start, owner zone, **31-day cap**, reversed/oversized/unreadable → clarification; `isHighConfidenceCalendarRead` = standalone owner agenda request with explicit day/range.
- `calendar-agenda.ts`: `readCalendarAgenda(..., {endDate})` one bounded request per calendar (`timeMin`/`timeMax` from zoned local midnights, `singleEvents=true`), range ≤31 days enforced in the reader too; all-day events carry `day`.
- `agent.ts`: router failure (503 no key / 504 timeout / 502 malformed / network) is caught **only** when a high-confidence calendar read exists; a wrong router label (`answer_with_context`, `reply_directly`, …) is overridden for that read (`oron.calendar.router_override` info log, no owner data); owner's own words (not the router's rewritten request) are parsed; range answers grouped by local day; `calendarAgenda.endDate` persisted for follow-ups.
- `calendar-task.ts`: retrieval verbs admitted; multi-day ranges always route to the agenda reader.
- Evidence: `site/tests/calendar-agenda-activation.test.ts` (26 tests: Telegram `handleUpdate` → real `ask` → Google Events fixture; web `ask`; router wrong/503/network/malformed/no-key; wording variants; ranges incl. BST→GMT; Sydney zone; multi-calendar; pagination; 401; malformed; page cap; connection change; dedupe; non-owner chat), `calendar-agenda-intent.test.ts` (+4 tests). Full backend after 1b: **1174/1174**.
- Logs (Devin VM): `~/oron-work/logs/{baseline-backend,batch1a-focused,after-1a-backend,after-1b-backend,1b-activation*}.log`.

## Policies documented
- Deterministic read never creates an action, never widens scope beyond selected calendars + primary, never reads more than 31 days / 6 calendars / 8 pages per calendar; incomplete reads report `incomplete` with no sources.
- Explicit alternate time zones in text (`my New York calendar`) are not mapped: the owner zone is used and the reply label states the window (CAL-ACT-011 partial).

## Next
Batch 2 (provider lanes through real `ask` with generic/wrong/malformed/unavailable router fixtures; probes listed in planner guidance; vault as provider; inbox evidence policy), Batch 3 (research.subtask child, MV3 content-script fill path + owned fixture submit, C-01…C-21), Batch 4 gates.
