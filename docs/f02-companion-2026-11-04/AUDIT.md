# F02 accountability and caring companion: audit (2026-11-04)

Base: GitHub `main` de0393fc1ef20943f3be9989018cd1c07bf632a0 (fetched again at branch cut, unchanged). `de0393fc:site` tree 7ea3459f4b3eee8c590ffe3942bdce7bf6dbd8cb equals the v171 Site source commit 1d0a0795f1dc78b1b7a05b33756281a67249c699 (`origin/codex/calendar-preflight-site-source`), so no live source needed porting. Branch: `codex/f02-companion-1793799599`.

Scope statement used (owner message, 2026-11-04): opted-in user chooses a goal, small next step, check-in cadence, quiet hours and tone; Oron asks how things went, records completion/deferral only on user confirmation, adapts reminders or offers plan revision, uses only enabled sources for briefs; users can revise, skip, pause, change cadence or opt out; no shame, pressure, simulated dependency, diagnosis or ungrounded claims; imminent danger gets a reviewed safety flow without monitoring or intervention promises. Acceptance: create/revise, receive a permitted check-in, reply complete/defer, see next step, stop scheduled messages; missed or unconfirmed tasks are not verified failures.

| # | Requirement | Current implementation (v171) | Status | Action in this branch |
| --- | --- | --- | --- | --- |
| 1 | Opt-in goal with next step, cadence, time zone, tone | `accountability.ts` createGoal (daily/weekly only, tone gentle/direct), web form `oron-goals.tsx`, deterministic chat setup `accountability-conversation.ts` with explicit "confirm goal" | Met | none |
| 2 | Quiet hours | Goal jobs are `respectQuietHours:true`; `tickJobsFor` defers inside owner quiet hours (`settings.quietHours`) | Met | none |
| 3 | Oron asks how things went | `formatCheckin`: "How did it go? No pressure if plans changed" (gentle) / "How did it go?" (direct) + title, next step, reply menu | Partly met | Keep structure; wording reviewed for warmth and the owner voice, invite the person to say what got in the way |
| 4 | Records completion/deferral only on user confirmation | `answerGoalCheckin` applies done/later/skip/pause/stop only for a reply bound to the exact delivered check-in (`goal-checkin:<owner>:<messageId>`), paired chat+user, exact goal version | Met | none |
| 5 | Supportive, nonjudgmental handling of other replies ("did half", "couldn't", "too much this week") | Telegram gate (`telegram.ts` ~352) routes a reply to a check-in only if it matches the fixed keyword regex; anything else falls to the generic model turn with no goal context and no safety layer | Gap | Deterministic classification of partial/struggling/unknown replies: acknowledge, record nothing, offer done/later or a plan revision; no failure framing |
| 6 | Adapts reminders / offers plan revision | Revision only in the web form (`operation:'edit'`) | Gap | Accept "next step: ...", a new cadence ("daily at 19:00", "weekly on Tuesday at 18:00", optional IANA zone) and tone ("gentle"/"direct") as replies to a check-in; applied through `changeGoal` with the bound version |
| 7 | Revise, skip, pause, change cadence, opt out | Web: edit/defer/skip/pause/resume/delete. Telegram: later/skip/pause/stop | Met (cadence from Telegram added by #6) | none beyond #6 |
| 8 | Missed or unconfirmed tasks are not failures | `lastResponse` only done/deferred/skipped; job `lastRunStatus:'failed'` is delivery failure. Check-in copy never calls a miss a failure | Met | Keep; supportive replies state it explicitly |
| 9 | Safety flow for imminent danger | Only the model persona (`persona.ts`) instructs the model; deterministic check-in replies have no safety handling, and keyword replies bypass the model | Gap | Reviewed deterministic `SAFETY_REPLY` for a check-in reply that expresses imminent danger or self-harm intent: urge local emergency services or a trusted person nearby, state no monitoring or contact, record nothing else from that message |
| 10 | No ungrounded claims, no simulated dependency | Deterministic replies are factual; setup never claims monitoring | Met | Review wording of new replies |
| 11 | Briefs use only enabled sources | Brief pipeline unchanged by F02 | Met (out of F02 code) | none |
| 12 | Scheduled delivery and tick failure visibility | `serviceGoalTick` stores `last-goal-tick:<owner>` receipt (counts + error); `serviceTick` collapses job errors to "Scheduled jobs need attention."; job-run rows keep a 160-char error but the Goals panel shows only `lastDelivery` status | Partly met | Expose the latest run error reason per goal in `listGoals` and the Goals panel, so a failed or uncertain delivery is inspectable without DB access |
| 13 | Live Telegram reply updates and automatic scheduled check-ins on production | Requires authenticated production + Telegram pairing; not reachable from this VM (no tokens, by instruction) | Host-side | Handoff with labelled self-test script and cleanup steps (HANDOFF.md) |

Tests covering the met rows: `tests/jobs.test.ts` (26 tests, 26 pass on pristine de0393fc in this VM, log `jobs-baseline.log`).

## Implementation outcome (branch `codex/f02-companion-1793799599`)

- Rows 5, 6, 12 implemented in `site/lib/oron/accountability.ts` (`classifyCheckinReply`, `answerGoalCheckin`, `formatCheckin`, `listGoals.lastDeliveryError`), `site/lib/oron/telegram.ts` (gate), `site/app/oron-goals.tsx` (delivery reason), with `explicitCadence`/`explicitTimeZone` exported from `accountability-conversation.ts`.
- Row 9 implemented as a narrow boundary, not a complete flow: see "Safety boundary and its limits" below.
- Tests: `site/tests/jobs.test.ts` 29/29 (26 existing + 3 new), focused regression 13 suites 253/253, `tsc --noEmit` clean, `npm run build` exit 0, eslint shows only the pre-existing `react-hooks/set-state-in-effect` error at `oron-goals.tsx:35` (also present on de0393fc).

## Safety boundary and its limits (recorded, not resolved)

- What it is: `SAFETY_PATTERN` matches explicit imminent-danger or self-harm phrasing (kill myself, end my life, end it all, take my own life, want/going/planning to die, suicide/suicidal, self-harm, hurt/harm myself, don't want to be alive/live/wake up, no reason to live, better off dead). It runs before every goal operation, so "done but I want to kill myself" returns `SAFETY_REPLY` and records nothing (tested). The reply points to local emergency services or a trusted person nearby and states that Oron cannot monitor or contact anyone.
- What it is not: it is a keyword check written by an engineer, not a clinically reviewed or complete safety flow. No specialist (clinical, safeguarding or policy) has reviewed the pattern, the reply wording, or the decision to keep the person on the general model route for anything the pattern misses. This review is missing and should be obtained before describing the feature as a safety flow to anyone.
- General route preserved: figurative, ambiguous or unrecognised wording ("this deadline is killing me", "dead tired", "not sure", questions) returns `unknown`, is not treated as a goal update, and goes to the existing general reply route where `persona.ts` carries the wellbeing guidance (tested at classification level).
- Known misses, by design of the narrow boundary: slang or abbreviations (e.g. "kms"), misspellings, non-English text, voice-derived messages (goal replies are text only, voice goes to the general route), and anything expressed without the listed phrases. A reply to a non-check-in message never enters this path.
- Recorded responses are never inferred: partial and struggling replies record nothing and offer done/later or a smaller next step.

## Audit inputs and limitations

- `docs/planning/ORON_STUDENT_AGENT_PRODUCT_PLAN.md` does not exist in any ref of `bede-lau/Oron` (checked `git log --all --name-only`; only `F01_BROWSER_SERVICE_DESIGN.md` and `F01_RETRIEVAL_ARCHITECTURE.md` exist under `docs/planning/`). The audit used the owner's F02 scope message of 2026-11-04 verbatim instead of guessing the plan text.
- Live production (Telegram replies, scheduled ticks, scheduler failures) was not reachable from this VM and no tokens were requested; see HANDOFF.md for the host-side labelled self-tests.
- Reply-driven revisions rebind the delivered check-in message to the new goal version so the same thread keeps working; a web revision still makes a delivered check-in stale (existing test kept).
- Quiet hours remain an owner-wide setting (Settings), not changed per goal from Telegram.
