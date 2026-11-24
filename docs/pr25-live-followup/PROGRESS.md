# PR 25 live follow-up: progress

Branch `codex/pr25-live-form-and-empty-location`, based on main 8e1fa67d993e7da7b3a4898a7339e75ff0938940 (site tree bfb5e4ae64ad254748d17ed457f79c0b5318f07b, verified before branching).
Checkpoints were written with the edit they describe, in the same command, not as a separate step after each save.

## Log

- Luma repro (anonymous, signed out, every non-GET request aborted, nothing typed or submitted): with no form open the page script throws "No supported visible form was found in this tab", Chrome returns `result: null`, and the worker reported "Choose one supported form with at most 30 fields". With the Request to Join dialog open the same capture returned 8 fields, one form, one `role=dialog`, stable schema hash and navigation id across two reads. The "Would you like to share a demo" control is a script-built menu (`input[role=combobox]`) that the old capture reported as a plain text field.
- Edit: `browser-companion/background.js`: capture and fill are one page function `pageForm` that returns `{error}`; `readForm` turns a null result or an error into its own message; one open dialog scopes the read, more than one is refused; menu inputs are no longer text fields; on luma.com a menu question matching the page's own question list is reported as an owner-made choice (`manual`), never set by Oron; a lone wrapper label names an unlabelled field (Luma phone).
- Edit: `protocol.mjs`/`.d.mts` accept and hash `manual` (select with options only); `form-terra.ts` carries it through plan, draft, review text and leaves it out of the fill; `browser-forms.ts` approve returns 403 for a manual field.
- Edit: `tests/browser-companion.e2e.mjs`: Luma-shaped section (test-served luma.com, no real request).
- Edit (calendar): new `lib/oron/calendar-location.ts`; no-location handled in `calendar-event-state.ts` (noLocation/literalLocation state, text + router args, merge, draft), `calendar-booking.ts`, `calendar-update.ts` (remove = empty patch), `agent.ts` (message passed to arg reader), `actions-store.ts` validator and `action-providers.ts` write/readback. `literalLocation` marks a venue really named e.g. Blank (quoted or "called").
- Edit (dining): companion `captureAvailability` reads the SevenRooms venue page (guests pill, date pill checked against `?date=` or today, primary grid `data-time` only, venue name as branch), manifest 0.1.2; `dining.ts` accepts a `provider: sevenrooms` reading only when the page names the requested venue and branch; `telegram.ts` passes the venue.
- Edit: `tests/pr25-live-followup.test.ts` (calendar no-location incl. exact Google create bodies, SevenRooms reading, manual form choice).
- Edit: `calendar-location.ts`: a placeholder after "location" counts only at the end of its clause (Blank Street Coffee stays a venue).
- Edit: handoff wording mentions opening an embedded SevenRooms box in its own tab; telegram-dining test updated; companion ZIP rebuilt at 0.1.2.
- Edit: companion E2E gains a SevenRooms-shaped fixture (test-only host permission).
- Edit: `form-terra.ts`: an unknown required manual choice no longer blocks approval of native fields (never filled); test added.
- Edit (review round 1): stored payloads stay exact (`normalizeAction` no longer rewrites location; `draftLocation` at draft entry points; `locationMatches` on readback); unchanged update location kept; "leave the location unchanged" not a removal; quoted titles not venues; provider page name must equal venue+branch; provider reading filtered per venue; undated provider reading keeps retry prompt; fixtures use invented names.
- Edit (review round 2): provider execution writes and verifies the exact stored location (no write-boundary rewrite); no-location is only a new-draft responsibility (`draftLocation`); regressions for legacy literal create/update after approval.
- Edit (review round 2): provider page name counts each word once (venue given with its branch); quoted venues keep apostrophes; "leave the location unset" is a removal.
- Edit (review round 3): provider page name compares repeated words exactly; "rather than / do not leave the location unset" is not a removal.
- Edit (review round 4): provider page heading may append the branch even when the venue name contains the area.
