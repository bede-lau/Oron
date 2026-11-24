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
- [x] Remove silent wrong-model fallbacks on those paths; unsupported and timeout states traced. Exceptions on normal entry points are listed in terra-policy.md (deterministic pre-router parsers). The two Agents API sessions (WhatsApp meeting, Sheffield event) were moved to the policy model `gpt-6.1-terra` in 0f139e5 and are no longer an exception; their live entitlement on `/v1/agents/sessions` is untested.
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
- [x] Link from web (pasted exact address) or Telegram to the owner's paired Browser Companion; draft bound to the newest fresh inspection of that exact address. Fixture and local UI only.
- [~] Session reuse: the form is read in the owner's own browser, no forced sign-in, with pairing and sign-in fallbacks shown. Login, payment, OTP and captcha handoff rule is tested, but the companion does not detect those page states on a form. Terms and consent boxes are never filled (refused at approval and in the companion).
- [x] Two Terra roles started together (private evidence; public drafter), bounded structured exchange, per-field draft. Stubbed model in tests; live Terra not run from the app.
- [x] Telegram edits / yes / no bound to conversation and revision; an edit invalidates the grant (review CAS and grant in one transaction).
- [x] Full review for the signed-in owner; masked Telegram values go to the protected exact review; evidence and unknowns shown. Local UI run: see Runs.
- [x] Privacy: public role and search get no private evidence; form address searched only with owner consent, without query; credentials withheld and evidence cut to form-relevant passages before the private role; page text treated as untrusted.
- [x] Device / tab / document / schema / grant / expiry protection; no autosubmit before review.
- [x] Guarded fill with field read-back (fixture and synthetic external page).
- [x] Submission: owned fixture only. External fill is a locked preview; the owner finishes by manual entry in a fresh tab.
- [x] Tests: parallel start, untrusted instructions, outbound payloads, negative paths, schema drift, choices, edits, fill, fixture submission receipt, approve/edit races, credential withholding.

## Phase 4: Dining
- [x] Reservation intent vs Calendar-only dinner
- [x] Collect / clarify venue or area, party, date, timezone, time (one question at a time)
- [~] Official site and booking link from public search with owner-written or approved text only, positively validated. Live search not run. Branch is verified only from the paired-browser reading.
- [x] Venue's own site through the paired browser or owner handoff only; no OpenTable or Google reservation APIs
- [~] Read-only table times from the paired browser: exact day, party, time, positive branch identity, explicit sold-out wording. Run only against a synthetic page; no real venue site is confirmed as supported.
- [x] Exact time, party, venue, deposit and cancellation shown before explicit approval (fixture browser only)
- [~] Booking with verified receipt works on the controlled fixture only. No real venue has a booking driver, so every real request ends in an owner handoff (also for login, captcha, payment, terms, unsupported).
- [x] Controlled booking fixture: available, no slots, changed slot, guest edits, no duplicate after uncertain result, receipt path, old yes vs edit vs new yes races

## Phase 5: verification
- [~] Node v24.22.3 in the working checkout (not a clean clone): tsc clean, lint 0 errors / 42 warnings, backend 2585 pass / 0 fail, build exit 0. install:ci and test:evaluations are left to CI on PR #25.
- [~] scheduler-service and telegram-relay tests: CI on PR #25 only, not run locally
- [x] Fixture browser e2e under a disposable profile: 1 pass (needs `ORON_E2E_TIMEOUT_MS`; times out at the default 25 s on this machine)
- [x] Local smoke: signed-in `/browser` form review driven in a real browser on the disposable fixture, with a stub at the model boundary (see Runs)
- [~] Phrasing: typos, word order, ambiguous, negative and failure cases are covered in the unit tests per area; no separate multilingual matrix was run
- [~] Live Terra: primary QA by the owner only (provider-only Responses smoke). Not run by Devin; no app end-to-end live run; Agents API entitlement untested. Harness: `site/scripts/terra-live-harness.mjs`.
- [x] Draft PR #25 opened; not merged, deployed or published

## Runs
| When (UTC) | Commit | Command | Exit | Result |
| --- | --- | --- | --- | --- |
| 2026-11-24 | 9cd84fe | tsc --noEmit; backend tests tests/*.test.ts (Node v24.22.3) | 0 | 2506 pass, 0 fail |
| 2026-11-24 | fbec758 | tsc --noEmit; npm run lint; backend tests tests/*.test.ts; npm run build (Node v24.22.3) | 0 | tsc clean; lint 0 errors, 42 warnings; 2585 pass, 0 fail; build ok |
| 2026-11-24 | fbec758 | tests/browser-companion.e2e.mjs (Chromium, Playwright 1.65.1, `ORON_E2E_TIMEOUT_MS=180000`) | 0 | 1 pass |
| 2026-11-24 | fbec758 | GitHub Actions CI, [run 45319183774](https://github.com/bede-lau/Oron/actions/runs/45319183774) | success | Site (install, types, lint, tests, evaluations, build): success; Scheduler service and Telegram relay tests: success |

## Failures and unverified live gates
Every failure and every live gate that was not run is kept here, not removed. Details and dates are in the edit checkpoints below.

Failures found and fixed on this branch:
- Phase 1: tests expecting the previous model IDs; invalid override logged a truncated raw value; timeout, network failure and cancellation were one state (fixed in 9cd84fe and 0f139e5).
- Forms (review of c3451cc): a grant could be created before the review compare-and-swap and be orphaned; a masked Telegram view could approve unseen values; evidence was memory only (fixed in ab1de6b).
- Forms (review of ab1de6b): the companion's guards block the owner's final click in the filled tab, and earlier wording said it worked; form address paths and model-chosen venue text could reach public search (fixed in 6bfdea2).
- Dining (review of c7ec69f): state was per Telegram message, so an older proposal stayed approvable after an edit; an unconfirmed outcome could be worded as not booked (fixed in 2b7f060).
- Forms privacy: raw connected document text, including credentials, could reach the private model (fixed in 2b7f060).
- Dining read-back review: same origin was accepted without positive branch identity, and an empty parsed list of times meant sold out (fixed in 6a45762).
- Forms UI run on 43ced4d: the older "Review inspected forms" panel let an approved value tick a terms box (fixed in fbec758; retested in the browser on fbec758: HTTP 403, no grant, box unticked).

Open, not fixed:
- The older "Review inspected forms" panel still offers the terms selector, and its refusal text shows at the top of `/browser`, away from the approval button.
- The companion E2E times out at its default 25 s on this machine and needs `ORON_E2E_TIMEOUT_MS`.
- The companion does not detect login, payment, OTP or captcha states on a form page.
- The CI run for 43ced4d ended as cancelled; the runs for 6a45762 and fbec758 succeeded.

Live gates, current state:

| Gate | State |
| --- | --- |
| Terra on the Responses API | Primary QA by the owner only: provider-only smoke, HTTP 200, completed, 3 of 3 synthetic intents. Not run by Devin. |
| Terra from the app, end to end | Not run |
| Agents API entitlement for `gpt-6.1-terra` on `/v1/agents/sessions` | Not run |
| Telegram | Not run (no live message sent) |
| Google Calendar, Tasks and Meet | Not run (fixtures only) |
| Public search for forms and dining | Not run |
| Real external form, including Luma | Primary QA by the owner only: read-only look at a live Luma page, Request to Join not clicked, no signup. Oron's draft, fill and handoff were not run on any real form. |
| Real venue page, read-only table times | Not run (synthetic page only); no real site is confirmed as supported |
| Real table booking | Unavailable by design: no venue has a verified booking driver |
| Deployment, publication, merge, production settings | None done. The nested Sites remote was not pushed, so the live Site does not have these changes. PR #25 is a draft. |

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
- 2026-11-24: Primary QA (owner): manual live Responses smoke (run by the owner on their own account, not by Devin; no key or output was shared): HTTP 200, model `gpt-6.1-terra`, status completed, 160 input / 30 output tokens, all three synthetic intents (Calendar, form edit, dining) classified correctly. This is a provider-only check. It is not an app end-to-end test, and it does not cover `/v1/agents/sessions`.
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
- 2026-11-24: Primary QA (owner): Luma live inspection (done by the owner, not by Devin): signed in, a public event that requires host approval and has scarce capacity. The page was only read. "Request to Join" was not clicked because it may submit, so there was no signup. This is a read-only observation of a real page; it is not a test of Oron's draft, fill or handoff on Luma, which remain unverified on any real form.
- 2026-11-24: Local UI run of the signed-in `/browser` form review (testing agent, on 43ced4d, isolated copy, real UI, owner sign-in, local database and the companion extension; synthetic data; stub at the model boundary; no live Terra, search, external submission or production write).
  - Passed (11): pairing fallback when unpaired; inspect and sign-in-yourself fallback when uninspected; exact address drafts and a changed query is refused; search consent box off by default and showing origin and path without query; evidence and quote shown; an unsaved edit disables approval and saving makes Draft 2 as owner-entered; approving Draft 2 makes a grant bound to revision 2 and the companion fills name and email; drop marks the draft declined with no grant; copy buttons and fresh-tab link on the approved review, copied value pasted into the empty fresh tab; locked-preview wording; terms unchecked and password blank in the new flow.
  - Failed (1): the older "Review inspected forms" panel on the same page let the owner choose Checked for a terms box, approve it, and the companion ticked it. Nothing was submitted.
  - Not exercised (2): the sensitive-field explanation (the companion excludes passwords from inspection) and the ten-minute inspection expiry in the UI.
  - Fix after that run: `CONSENT_CONTROL` in `browser-companion/protocol.mjs` is shared by the draft classifier, by `approve` in browser-forms.ts (403 for a terms, consent, waiver or marketing checkbox with any value, on every approval path) and by the companion fill (refuses to set such a box). Tests: `tests/browser-forms.test.ts` and the companion E2E (terms box approval returns 403). The older panel was not re-driven in a browser after the fix.
  - After the fix, Node v24.22.3: `npx tsc --noEmit` clean; `npm run lint` 0 errors, 42 warnings; backend 2585 pass, 0 fail; companion E2E 1 pass; `npm run build` exit 0; served ZIP rebuilt (15,643 bytes) and matches source.
- 2026-11-24: Retest of the formerly failing older "Review inspected forms" terms-checkbox path on fbec758 (testing agent; same disposable browser profile and local signed-in owner, paired companion, fresh inspection of the synthetic `https://example.test/form?invite=qa`; text evidence only, no recording).
  - Agree to terms = Checked, owner value confirmed, "Approve reviewed values for fill": the approve call returned HTTP 403 with body `{"error":"Oron never ticks terms, consent or marketing boxes. Tick it on the page yourself."}`. 0 grants existed for the fresh inspection afterwards (historical total stayed 2), the companion showed "No approved grants for this inspection.", and the terms box read back unticked on the page.
  - Agree to terms = Unchecked: the same 403, no grant, terms box unticked.
  - Control: approving name and email only succeeded, the companion filled those two fields, the single grant for the inspection held only name and email with status `filled`, and the terms box stayed unticked.
  - Remaining gaps on that panel: it still offers the terms selector, and the refusal text appears in the status area at the top of `/browser`, out of view from the approval button. Neither was changed.
  - No production action, external submission, live model call or search.
- 2026-11-24: Phase 2 release repair after merging main (Devin; no production, secrets, publish, registration, reservation or provider write).
  - Inputs: main 46b5fe736b2cee2e58939447f1c8dea87dafd300 merged by normal merge into this branch (previous head 557973dfa2f61af39145bc791204eb2a4e7c1696) as d1414657269de8d0781743ba2ac951994baea3b1, tree 7346031801a1b894bd38fea42da6d076a0a1aa09. No conflicts. GitHub CI run 45448607489 on that merge passed.
  - Reproduced form gap: the companion reported only fillable fields. A page with a password field, captcha, card field or payment frame, one-time code, or a required control Oron cannot fill produced an ordinary review that could be approved, and `required` was dropped, so a required phone field looked optional.
  - Form fix: the companion now records `required` per field and page blockers (`login`, `captcha`, `payment`, `otp`, `required_unsupported`). Blockers are part of the normalized snapshot and its hash. `approve` in browser-forms.ts returns 409 before any grant when the inspection has a blocker; `decideFormReview` refuses with `blocked`; the review stays `awaiting_owner`, stays editable, and its text tells the owner to finish the page. Nothing is filled or submitted. Companion version 0.1.1; served ZIP rebuilt (16,804 bytes) and matches source.
  - Reproduced Dining gap: `findVenue` in telegram.ts passed "venue area" as one name, so `officialSiteFrom` required the host to contain both (for example `dishoomkingscross`) and rejected the brand's own domain.
  - Dining fix: venue and area are passed separately. The host's registrable name must be the brand (optionally with "the", the area or a plain trade word), on https, not a platform or partner API. With an area, only pages whose address path names that branch, or site-wide booking pages, are offered. A one-phrase name is split into brand and branch only when the brand's host has a page for that branch. Branch comparison ignores apostrophes. The availability guard (exact origin, date, party, branch) is unchanged apart from that, and no booking driver was added.
  - Anonymous public reads (one GET each, signed out, no input sent): `https://luma.com/gtqwcdee` returned 200 and its page data states `name_requirement: full-name`, `phone_number_requirement: required` and registration questions starting with LinkedIn. `https://www.dishoom.com/kings-cross/` returned 200 and links to `/reservations/` on the same host. Offline check with those addresses plus an OpenTable link, another branch and a spoof host: Dishoom with King's Cross, and "Dishoom Kings Cross" as one phrase, both give `https://www.dishoom.com` with only `/kings-cross/`; the OpenTable, Covent Garden and spoof links are not returned. No slot was read or reported.
  - Tests added: `tests/form-flow.test.ts` (each blocker, pending review kept, no grant, required phone, hash covers required and blockers), `tests/telegram-dining.test.ts` and `tests/dining.test.ts` (generic brand plus branch, spoof hosts, other branch, apostrophes, venue and area passed separately), and the companion E2E (five blocked pages: blocker detected, required phone and LinkedIn kept, approval 409, page values unchanged, no POST).
  - Working-tree results on Node v24.22.3: `npx tsc --noEmit` exit 0; `npm run lint` 0 errors, 45 warnings; `npm run test:backend` 2620 pass, 0 fail; `npm run test:evaluations` 39 pass, 0 fail; `ORON_E2E_TIMEOUT_MS=240000 timeout 270 xvfb-run -a node --experimental-loader ./tests/node-loader.mjs --test tests/browser-companion.e2e.mjs` 1 pass (74 s, Playwright 1.65.1 Chromium installed outside the repo). The first E2E run failed because the test manifest lacked host access for the five new synthetic hosts; the test manifest was corrected, not the shipped one.
  - Limits: blocker detection reads the visible page only. A login wall on a later step, a captcha injected after inspection, or a custom widget with no `required` marker is not seen until the owner re-inspects. Luma's form was not inspected through the companion (that needs a signed-in owner browser); the Luma result above comes from the page's public data. No real venue availability was read.
  - Still unverified live gates: Terra entitlement per role and through the Agents API, live Telegram routing, live Calendar and Meet create with read-back, the `/browser` review against a real external form, the companion reinstall at 0.1.1, a real Dining request ending in handoff, Sites source push and publish, relay smoke test.
  - Candidate QA without publishing: run the built worker locally (`npm run build`, then the local preview with its own database and owner sign-in), load `browser-companion/` unpacked with the local origin added to host access, and drive Telegram through the handler tests or a separate test bot token held by the owner. The local preview and the published Site use separate databases, so nothing reaches production.
