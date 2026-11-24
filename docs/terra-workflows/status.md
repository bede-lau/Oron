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
- 2026-11-24: Owner-reported manual live Responses smoke (run by the owner on their own account, not by Devin; no key or output was shared): HTTP 200, model `gpt-6.1-terra`, status completed, 160 input / 30 output tokens, all three synthetic intents (Calendar, form edit, dining) classified correctly. This is a provider-only check. It is not an app end-to-end test, and it does not cover `/v1/agents/sessions`.
- 2026-11-24: Follow-up on PR #25 (review of c7ec69f, read-only availability, form evidence privacy, ZIP).
  - Dining revision safety (2b7f060). Finding confirmed: state was stored per Telegram message, so after an edit a yes on the older proposal could still book. Now one durable record per workflow (`dining-workflow:<owner>:<id>`) holds the current revision; a Telegram message stores only a pointer to workflow and revision. An edit or step supersedes the prior revision by compare-and-swap before any search, availability read or new message; a reply to an older message is refused without a model call, search or browser work. Yes claims the current revision by compare-and-swap before the venue is contacted. Tests: old yes after edit, old yes vs edit race, old yes vs new yes race (at most one booking call, and only for the winning revision), failure after claim.
  - Uncertain outcomes: a claimed booking with no confirmation is reported as "may or may not be booked", is never retried, and is reconciled only by read-back. The words "nothing booked" are not used once the venue may have been contacted.
  - Read-only table times. The companion's "Read table times (read-only)" reads what a venue page already shows (selected branch, day, party size, listed enabled times, and a login, captcha or card-field blocker) and posts it to `/api/browser/device/availability`. The server keeps the bounded reading without query or fragment, tied to the paired device and its pairing generation; readings from a revoked browser are ignored. Telegram uses a reading only when it is from the positively validated official origin, under 10 minutes old, and shows the exact requested day and party size, and a branch that matches the requested area when the page shows one. Then the exact time must be in the list. Anything else asks for a new reading and says what the page showed. The exact evidence (address, branch, day, party, times, read time) is kept on the booking record.
  - Real-booking limit: no venue site has a verified booking driver. The read-only browser's `book` sends nothing and returns a handoff; a read-only result is a handoff state that cannot be approved, and yes on it books nothing. The reply says the table is not booked and gives the venue's own link.
  - Limit of the reader: it is generic (date input, guest/party control, location select, time-labelled buttons). It was run only against the test's synthetic venue page. No real venue page was read, so no real site is confirmed as supported; a page it cannot read ends in a handoff.
  - Form evidence privacy (2b7f060). `formEvidenceForModel` in form-terra.ts runs before the private payload is built: passages are passed through the existing `redactWithContext` guard (title as context) and any passage holding a withheld credential is dropped; connected documents are cut to passages sharing a word with a non-sensitive form question (800 characters each) and left out when none match; memories are kept (2000 characters); at most 24 items and about 24,000 characters. A model answer can only cite the guarded text. Test: a synthetic API key, password and private key block in GitHub and Drive documents and a memory appear in neither model request nor the search query.
  - ZIP: `node scripts/build-companion-zip.mjs` rebuilds `public/downloads/oron-browser-companion.zip` reproducibly (14,970 bytes, 8 files); `--check` and `tests/browser-companion-zip.test.ts` fail when the served ZIP differs from `browser-companion/`. `unzip -t` reports no errors. The previous served ZIP was older than the source.
  - Live Terra harness: `site/scripts/terra-live-harness.mjs`. The owner runs `OPENAI_API_KEY=... node scripts/terra-live-harness.mjs --live`. It imports nothing from the app, sends three fixed synthetic sentences, and prints only model, HTTP status, state, token counts and per-intent correctness. Run here without a key only: dry run, missing-key refusal and invalid-override refusal. No live call was made by Devin.
  - Commands on Node v24.22.3: `npx tsc --noEmit` clean; `npm run lint` 0 errors, 42 warnings; `node --experimental-loader ./tests/node-loader.mjs --test tests/*.test.ts` 2583 pass, 0 fail; `ORON_E2E_TIMEOUT_MS=120000 ORON_PLAYWRIGHT_MODULE=... xvfb-run -a node --experimental-transform-types --experimental-loader ./tests/node-loader.mjs --test tests/browser-companion.e2e.mjs` 1 pass (59 s). With the default 25 s limit the same test timed out on this machine before the longer limit was set.
  - Not verified: any real venue page, live Terra from the app, Agents API entitlement, live Telegram, live Google, live public search. Nothing was deployed, published or merged.
- 2026-11-24: Dining read-back review (owner).
  - Branch: when a branch or area was requested, the reading must positively name it, through the page's selected branch or the page's address path. The same origin alone is not enough. A page that shows no branch is reported as branch unverified (handoff, nothing proposed); a contrary selected branch is a mismatch even when the path matches.
  - No slots: an empty parsed list of times no longer means sold out. `no_slots` needs the page's own words (for example "fully booked", "no availability") captured by the companion as `soldOut`; listed times override that phrase. An empty parse without those words is reported as unreadable, with "that doesn't mean it's full".
  - Tests added in `tests/dining.test.ts` and the companion E2E (empty page, then explicit "fully booked"). Node v24.22.3: `npx tsc --noEmit` clean; backend 2584 pass, 0 fail; companion E2E 1 pass; served ZIP rebuilt (15,316 bytes) and matches source.
- 2026-11-24: Owner-reported Luma live inspection (done by the owner, not by Devin): signed in, a public event that requires host approval and has scarce capacity. The page was only read. "Request to Join" was not clicked because it may submit, so there was no signup. This is a read-only observation of a real page; it is not a test of Oron's draft, fill or handoff on Luma, which remain unverified on any real form.

