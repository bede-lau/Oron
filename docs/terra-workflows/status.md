# Terra workflows: status

Branch `codex/terra-calendar-forms-dining` from `origin/main` f460e46fe2bac002c1c16e4e6ac5f4c13038d4cc (verified 2026-11-24 before edits).
Synthetic data only. No deploy, no merge, no production settings change, no live messages, no real bookings or form submissions.

Legend: [ ] pending, [~] in progress, [x] done with evidence (commit + run recorded on the row). Nothing is marked done without a recorded run.

## Phase 0: tracking
- [x] Branch created from verified main head
- [x] status.md and decisions.md pushed before any source edit (5f422ce)

## Phase 1: Terra model policy (gpt-6.1-terra, OpenAI Responses API)
- [x] Trace every current interpretation / intent / field / revision model call on web and Telegram (decisions.md, read-only)
- [x] One authoritative configuration for interpretation roles (`site/lib/oron/interpretation-model.ts`)
- [x] Remove silent wrong-model fallbacks on those paths; unsupported and timeout states traced. Exceptions on normal entry points are listed in terra-policy.md (deterministic pre-router parsers; two Agents API sessions still on gpt-6-luna)
- [x] Deterministic safety gates preserved (no gate code changed; full backend suite green)
- [~] Outbound payload `model` asserted: router (shared by web and Telegram), classifier, preparation, planner, behaviour classifier in `tests/interpretation-model.test.ts`. New Forms/Dining roles asserted in their phases
- [x] Production policy doc: `docs/terra-workflows/terra-policy.md` (no settings changed)

## Phase 2: Calendar and Tasks
- [x] Optional title / description / location; omitted vs explicitly blank (new `noTitle`; location/description omission already on main)
- [x] Tasks: title, notes, date-only due were already on main; new explicit alternative question for location / colour / Meet / times / guests
- [x] Colour name / palette choices (already on main, unchanged; existing tests pass)
- [x] Timezone and relative dates (already on main, unchanged; existing tests pass)
- [x] Location search privacy and confirmation (already on main, unchanged; existing tests pass)
- [x] Pending-event continuity (already on main; Meet and noTitle now carried through it, tested)
- [x] Google Meet (fixture-tested only, no live Google call): conferenceDataVersion=1, stable unique createRequest requestId, bounded pending readback of a genuine Meet URL, no duplicate on timeout or delayed conference
- [x] Approval through existing reviewed actions; exact optional payloads and provider receipt verified against fixture responses. Web edit form and Telegram preview show Meet and a blank title

## Phase 3: Forms
- [ ] Link / intent from web or Telegram to the authenticated owner Browser Companion path, schema inspected from the exact URL
- [ ] Logged-in session reuse, explicit login handoff; login / payment / OTP / terms boundaries
- [ ] Two Terra roles started simultaneously (private evidence researcher; public researcher + drafter), bounded structured exchange, final per-field draft
- [ ] Telegram edits / yes / no bound to exact conversation and revision; changes invalidate grants
- [ ] Full readable review to the linked owner; sensitive values protected; evidence and unknowns shown
- [ ] Privacy: no private data in public searches or external pages before exact field / destination approval; page instructions untrusted; provenance and revocation
- [ ] Device / tab / document / schema / grant / expiry protection; no autosubmit before review
- [ ] Guarded fill with verified field readback
- [ ] Submission policy: trusted fixture / provider flows only; manual final click otherwise
- [ ] Tests: parallelism, instructions, outbound payloads, negative paths, schema drift, multi-choice, edits, fill, submission receipt on controlled target

## Phase 4: Dining
- [ ] Reservation intent vs Calendar-only dinner
- [ ] Collect / clarify venue or area, party, date, timezone, time
- [ ] Branch and booking link resolution from public sources without private identifiers
- [ ] Authorized provider / browser integration only
- [ ] Current slots verified; schedule vs availability vs confirmation distinguished
- [ ] Exact time, party, venue, cancellation / deposit / terms shown before explicit approval
- [ ] Supported free booking with verified receipt; owner handoff for auth / captcha / payment / terms / unsupported
- [ ] Controlled booking fixture: available, no slots, changed slot, guest edits, no duplicate after uncertain result, receipt path

## Phase 5: verification
- [ ] Clean clone, Node 24: install:ci, tsc, lint, test:backend, test:evaluations, build
- [ ] scheduler-service and telegram-relay tests
- [ ] Fixture browser e2e under a disposable profile
- [ ] Local smoke
- [ ] Phrasing matrix: typos, word order, ambiguous, multilingual, negative, conflicts, failure controls
- [ ] Live Terra runs (only with existing securely scoped test auth)
- [ ] Draft PR opened; head and evidence shared

## Runs
| When (UTC) | Commit | Command | Exit | Result |
| --- | --- | --- | --- | --- |
| 2026-11-24 | 9cd84fe | tsc --noEmit; backend tests tests/*.test.ts (Node v24.22.3) | 0 | 2506 pass, 0 fail |

## Failures and unverified live gates
None recorded yet. Every failure and every live gate that was not run is kept here, not removed.

## Edit checkpoints
- 2026-11-24: created status.md and decisions.md. No source edits yet.
- 2026-11-24: decisions.md: trace of main and Phase 1 plan. No source edits yet.
- 2026-11-24: site/lib/oron/interpretation-model.ts (new): single Terra policy + callInterpretation with named unsupported/timeout states. Not wired yet.
- 2026-11-24: wired turn-router.ts, action-preparation.ts, composition.ts, agent.ts (classifier, preparation, draftForm, failed-dispatch receipt) to interpretation-model.ts. Tests not yet run.
- 2026-11-24: workflow-planner.ts, behavior-semantic.ts, behavior-learning-store.ts, workflow-chat.ts wired to the policy after the owner's audit note; tests/interpretation-model.test.ts added; terra-policy.md written.
- 2026-11-24 run (Node v24.22.3): `npx tsc --noEmit` clean; `node --experimental-loader ./tests/node-loader.mjs --test tests/*.test.ts` 2506 pass, 0 fail.
- 2026-11-24: Phase 2 edits: calendar-event-state.ts (meet, noTitle), action-types.ts (meet), turn-router.ts (meet/noTitle args), actions-store.ts (blank title, meet), action-providers.ts (conferenceDataVersion=1, stable requestId, bounded Meet readback, reconcile). Tests not yet run.
- 2026-11-24: review of 9cd84fe applied: Agents sessions on the policy model, `invalid` literal, timeout/network_failed/cancelled split. Phase 2 tests in `tests/terra-calendar-meet.test.ts` (11). Run on Node v24.22.3: `npx tsc --noEmit` clean; backend `tests/*.test.ts` 2520 pass, 0 fail. Not run yet: `npm run lint` (full), `npm run build`, browser e2e. Live Google Calendar/Meet and live Terra inference: not run (fixtures only).
- 2026-11-24: Phase 3 edit: new site/lib/oron/form-terra.ts (two-role draft, review state, reply interpretation). Tests not yet run.
- 2026-11-24: Phase 3 edits: browser-api.ts (form-draft, form-reply), browser-forms.ts (invalidateGrant), agent.ts (formEvidence). Tests not yet run.
- 2026-11-24: Phase 3 edits: new telegram-forms.ts, telegram.ts hook (reply-bound form review, /form). Tests not yet run.
- 2026-11-24: Phase 3 (Forms) checkpoint. Two Terra roles (`form_private_evidence`, `form_public_drafter`) start together with one bounded structured exchange; draft assembled in code; review bound to conversation, revision and schema; Telegram reply-to-message binding; edit withdraws the earlier grant; auto submit only for the owned fixture, manual final click elsewhere; sign-in asked for only at a login wall with no form.
  - `node --experimental-loader ./tests/node-loader.mjs --test tests/*.test.ts` on Node v24.22.3: 2542 pass, 0 fail.
  - `npx tsc --noEmit`: clean. Targeted eslint on the changed files: clean.
  - Not verified: Browser Companion UI E2E with the new review path, any real Luma page, live Terra inference, live Telegram. The companion extension itself is unchanged, so `formRequirement` (login/payment/OTP/captcha handoff) is not yet fed by page detection in the extension.
