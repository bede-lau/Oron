# Reply formatting — 25 October 2026

Implemented by three cheaper gpt-6-luna workers; root Codex reviewed the diffs, tested the changes and performed desktop/mobile and live QA. No Cursor. Production model routing and pricing were unchanged.

## Behavior

- Web replies show visible bullets. Calendar event titles, exact times and full locations occupy separate rows
- Explicit multi-line summary bullet blocks and sequential numbered lists render as semantic lists. Intro/outro prose stays in paragraphs; inline hyphens, lone markers, years, leading-zero labels and long numeric IDs remain literal. React escapes all content
- Routine replies lead with the useful answer rather than automatic ok/okay prefixes. Verified action confirmations use Sent, Booked, Updated, Added or Saved. Literal source names such as OK, Computer remain intact
- Summary/item text and intentional line breaks survive validation, storage and rendering. Cosmetic 420/180/1,000-unit clips and calendar title/location clips were removed. Telegram's existing 3,900-unit chunker now receives the complete reply and delivers all chunks sequentially
- Validation remains bounded: 8,000-unit summary/item fields and 64,000 rendered units overall. Oversized replies are rejected explicitly; an oversized agenda asks for a smaller range without returning partial event rows or evidence. Provider read/page/date budgets, action approvals, receipts and source validation remain intact
- Already clipped historical messages cannot recover text that was omitted before storage. Regenerate those replies to get the complete answer

## Root QA

1,443/1,443 backend tests and 35/35 evaluations pass. The two additional ReplyCard SSR checks pass. TypeScript is clean; full ESLint has zero errors and 27 existing warnings. Exact-source build/publication succeeded.

The actual ReplyCard with the project CSS was visually checked at 780px and 390px. All eight summary bullets and their final marker/closing paragraph are visible. Full event address tails and a 2,165-character body item survive; simple Booked and the source name OK, Computer are preserved. No horizontal overflow was observed in the calendar fixture.

Owned transport regressions execute the real sendReply with SQLite settings, a sealed fixture token and mocked Telegram HTTP. Chunks are sequential, within Telegram bounds, concatenate to the full rendered text and preserve entity offsets and final source/follow-up tails. Above-limit output sends nothing. JSON roundtrip regressions verify full storage-to-render content.

Live v128: the prior eight-tip summary becomes a semantic list on reload. A fresh model answer returns all 12 requested bullets, 1,250 characters and END_OF_REPLY, without an initial ok. Live Monday and Wednesday reads show separate title/time/full-address rows. Google service reads, shared Notion import and Telegram token/owner pairing pass. The one explicitly approved live Telegram query passed on v125; it was not sent again.

Visual proof: /tmp/oron-declutter-summary-qa-20261025.png
Calendar proof: /tmp/oron-declutter-full-address-20261025.png
Live final proof: /tmp/oron-declutter-live-final-20261025.png

Site v128 source: 78705ac7b4408c77a9198df1f5ff365b14d3533f
Source tree: c83cb1c0970c714d6e8fff50613293c6b1ad4a15
Deployment: appgdep_6add680b4d38819185da2dfc6f827ed8 (succeeded, owner-private)
Archive SHA256: 96b52866035b6670304e727f929b19b8de3f3e4bb39fcf79cda020a97204f340

Complete log paths and hashes are in integration-reliability-2026-10-24/MATRIX-RESULTS.json. Temporary QA servers and agents are stopped/completed.
