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
- 2026-11-24: Phase 4 edit: new site/lib/oron/dining.ts. Tests not yet run.
- 2026-11-24: Review-fix edits: form-terra.ts (consent never filled, masked approval refused, public research cites retrieved URLs, wider evidence kinds), browser-suggestions.ts (export facts). Tests not yet run.
- 2026-11-24: Review-fix edits: browser-forms.ts (review-fenced grants, atomic approve), browser-api.ts (exact URL binding, facts evidence, public retrieval, protected web review), telegram-forms.ts/telegram.ts (URL-bound request, exact-review link). Tests not yet updated.
- 2026-11-24: Review-fix edits: app/browser/form-review.tsx (visible exact review, edits, approval), view.tsx include; tests updated (form-terra, form-flow, telegram-forms).
- 2026-11-24: Forms review fixes (review of c3451cc).
  - Grant race: a Forms grant carries `formReviewId` and `formReviewRevision`. The review compare-and-swap and the grant insert run in one D1 batch, and claim and fixture submit both require, in the same SQL statement, that the review is still approved at that revision and names that grant. Tested: yes/yes, yes/edit in both orders, replayed yes, orphan grant row, edit after claim.
  - Telegram masks saved private values and can no longer approve a draft that fills a masked value; it sends the link to the signed-in exact review. Terms and consent boxes are never filled and cannot be set in review.
  - Evidence: current memories, connected sources (GitHub, Drive and other connectors) and their documents and wiki pages through the existing `facts()` reader; citations keep `sourceId` and `sourceRevision` and are re-checked by the existing grant evidence guard. Public retrieval is wired through `researchWeb` with a query built only from the page path and non-identity labels; a public value must cite a retrieved https address.
  - Exact address: the draft is bound to the pasted address, which must equal the newest fresh inspection; pairing, inspection and sign-in fallbacks are returned as messages. Web review UI added at /browser (`app/browser/form-review.tsx`).
  - `node --experimental-loader ./tests/node-loader.mjs --test tests/*.test.ts` on Node v24.22.3: 2550 pass, 0 fail before the API test was added; `tests/form-flow.test.ts` alone: 12 pass after. `npx tsc --noEmit` clean; eslint on changed files clean.
  - Not verified: the new web review UI in a real browser, the companion extension E2E against the review path, live `researchWeb`, live Terra, live Telegram, real Luma. The public research model is `PUBLIC_RESEARCH_MODEL` (a retrieval workload, not Terra interpretation).
- 2026-11-24: Dining core tests (site/tests/dining.test.ts, 11 pass). Full backend on Node v24.22.3: 2562 pass, 0 fail; tsc clean. Dining is not yet connected to Telegram or web.
- 2026-11-24: Review of ab1de6b, edits: external fill is a locked preview with fresh-tab manual handoff (form-terra formHandoff, browser-api view, form-review.tsx, companion popup/background/README, Telegram wording); public search needs owner approval of the exact address (forms) or owner-written/approved plain names (dining). E2E not yet extended.
- 2026-11-24: Review of ab1de6b (external final click, public search privacy).
  - Finding confirmed: after a fill the companion's tab-wide network block and submit guard stay on for every external form, so the owner's own click sends nothing. The earlier wording ("you press the final button yourself") was wrong and is removed from the review text, Telegram reply, web review and popup.
  - Guards kept. A fill on an external form is now described as a locked preview. Handoff: the popup's "Open form in a fresh tab to finish yourself" opens the inspected address in a new unguarded tab where the companion fills nothing, and the approved web review lists the reviewed values copy-ready with a link to the form.
  - Browser test (`tests/browser-companion.e2e.mjs`, Chromium via Playwright 1.65.1 installed outside the repo, `ORON_PLAYWRIGHT_MODULE`): 1 pass. It proves the owner's click, `requestSubmit()` and `submit()` in the locked tab send nothing, the fresh tab is unfilled and unguarded, and the owner's manual entry there posts once. `example.test` is routed by the test; the fresh tab is reloaded under routing after asserting the address the companion opened.
  - Public search: a form address is sent only when the signed-in owner ticks the box showing the exact address (origin and path, no query); Telegram never searches. Dining sends a venue or area only when it is a plain name the owner wrote word for word or approved.
  - `node --experimental-loader ./tests/node-loader.mjs --test tests/*.test.ts` on Node v24.22.3: 2566 pass, 0 fail. `npx tsc --noEmit` clean. eslint on changed files clean.
  - Not verified: the web review page (copy buttons, consent box) in a real browser, any real external form, live search, Terra, Telegram. Dining is not connected to chat.
- 2026-11-24: Dining edits: telegram-dining.ts (reply-bound steps, CAS claim before booking), dining.ts officialSiteFrom, telegram.ts wiring (no real-site driver: handoff only), tests/telegram-dining.test.ts (9 pass).
- 2026-11-24: Final checks on Node v24.22.3 after Dining wiring: `node --experimental-loader ./tests/node-loader.mjs --test tests/*.test.ts` 2575 pass, 0 fail; `npx tsc --noEmit` clean; `npm run lint` 0 errors, 42 warnings; `npm run build` exit 0. The companion E2E (1 pass) was last run before the Dining wiring, which does not touch the companion.
