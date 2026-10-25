# Oron reliability status

Complete within the finite documented fixture scope. Site v128 is live from 78705ac7b4408c77a9198df1f5ff365b14d3533f; deployment appgdep_6add680b4d38819185da2dfc6f827ed8 succeeded. Source alignment is recorded in RELEASE.json.

QA: 1443/1443 backend tests, 35/35 evaluations, 46/46 retained browser/bridge checks, clean TypeScript, full ESLint 0 errors/27 warnings and successful exact-source build. Fresh Google/Notion/web-calendar reads pass. The owner-approved single Telegram query returned its live agenda, closing the final transport gate.

Web and Telegram reply formatting now preserves paragraphs, groups headings/lists compactly and structures schedules by day/event. Three cheaper gpt-6-luna workers implemented; root performed code, test and desktop/mobile visual QA. No Cursor was used; production model routing/pricing was unchanged.

Original overlay remains in its named Git stash and baseline snapshot. Temporary workers and QA servers are stopped. Stop threshold remains 8% remaining usage; checkpoint and stop task-owned processes first. Companion installation/pairing in a personal browser remains owner setup.


Reply readability closeout: visible bullets and separate event rows; automatic ok prefixes removed from routine replies; full validated text survives persistence and Telegram chunking. Explicit summary lists render semantically. Root verified the 12-item live model reply beyond the old 1,000-unit cap, complete address tails, and owned sendReply multi-chunk transport. Additional summary SSR checks pass 2/2. Hard bounds are explicit validation; an oversized agenda asks for a smaller range with no partial event rows. Existing clipped historical messages cannot recover omitted text and require regeneration. See docs/text-formatting-2026-10-25.md.
