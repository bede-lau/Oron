# Oron reliability status

Complete within the finite documented fixture scope. Site v129 is live from d7fc32bbcd635eb7cbbe6b31e7f83ace76f7e98c; deployment appgdep_6addc2bec7688191a3a78bd2ecedf1f7 succeeded. Source alignment is recorded in RELEASE.json.

QA: 1443/1443 backend tests, 35/35 evaluations, 46/46 retained browser/bridge checks, clean TypeScript, full ESLint 0 errors/27 warnings and successful exact-source build. Fresh Google/Notion/web-calendar reads pass. The owner-approved single Telegram query returned its live agenda, closing the final transport gate.

Web and Telegram reply formatting now preserves paragraphs, groups headings/lists compactly and structures schedules by day/event. Three cheaper gpt-6-luna workers implemented; root performed code, test and desktop/mobile visual QA. No Cursor was used; production model routing/pricing was unchanged.

Original overlay remains in its named Git stash and baseline snapshot. Temporary workers and QA servers are stopped. Stop threshold remains 8% remaining usage; checkpoint and stop task-owned processes first. Companion installation/pairing in a personal browser remains owner setup.


Reply readability closeout: visible bullets and separate event rows; automatic ok prefixes removed from routine replies; full validated text survives persistence and Telegram chunking. Explicit summary lists render semantically. Root verified the 12-item live model reply beyond the old 1,000-unit cap, complete address tails, and owned sendReply multi-chunk transport. Additional summary SSR checks pass 2/2. Hard bounds are explicit validation; an oversized agenda asks for a smaller range with no partial event rows. Existing clipped historical messages cannot recover omitted text and require regeneration. See docs/text-formatting-2026-10-25.md.

Typography research and no-em-dash closeout: reviewed current Open WebUI, assistant-ui and AI Elements references. Shared relative reply roles now give 16px body, 14px headings and coherent spacing at the default root size. Desktop/mobile, dark contrast and 200% text with fallback-font narrow-container checks pass. The fresh live reply contains two paragraphs, three bullets and no em dashes. Source facts and historical wording are preserved. Current evidence is in docs/output-typography-2026-10-25.md and RELEASE.json.
