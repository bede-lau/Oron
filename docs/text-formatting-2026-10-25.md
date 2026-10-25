# Reply formatting — 25 October 2026

Implemented by three gpt-6-luna workers at medium reasoning; independently reviewed, tested and visually inspected by root Codex. No Cursor. Production model routing/pricing was unchanged.

## Behavior

- Intentional summary paragraphs survive normalization; global inline-text equality/security normalization is unchanged
- Web replies use semantic paragraphs, compact heading/list spacing and narrow-screen wrapping
- Telegram keeps paragraphs between blocks and single line breaks within each list; source lists remain opt-in and UTF16 entity offsets/bounds remain valid
- Calendar agendas use day headings and event bullets; exact-five-event, overflow, all-day, overlapping overnight and DST boundary cases are covered. Existing short time answers and provider/date/approval behavior are preserved

## Root QA

1430/1430 backend tests, 35/35 evaluations, clean TypeScript, ESLint 0 errors/27 existing warnings, successful build. Actual ReplyCard and project CSS were rendered in an owned temporary fixture at 780px and 390px: two semantic paragraphs, two lists/four items, unchanged short reply, and no horizontal overflow in the direct fixture; visual mobile wrapping passed.

Visual proof: /tmp/oron-text-formatting-qa-20261025.png
Live v126 proof: /tmp/oron-text-live-20261025.png
Telegram transport proof: /tmp/oron-live-telegram-20261025.png

Site v126 source: 06b43ccea6022770f14b843cad0101cf49682fc9
Source tree: 75cd190131354f56f1557587669eabca787cdcc8
Deployment: appgdep_6add477734a48191855d4b284654cce6 (succeeded, owner-private)
Archive SHA256: f32c12a1d32a9a52cf29d8c5cf301bfb264a83f9e767c6d2ee4c1676ab5d78a5

Fresh Google service reads/shared Notion refresh and a newly structured owner-web Monday reply pass. The single explicitly approved Telegram query passed before formatting; new Telegram formatting is covered by serializer/entity/webhook tests without another live send. Temporary QA server is stopped. Full log paths/hashes are in integration-reliability-2026-10-24/MATRIX-RESULTS.json.
