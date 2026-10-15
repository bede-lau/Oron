# Live Telegram grounding QA — 15 October 2026

Update: version 43 adds on-demand full-history Gmail search for ordinary chat and Telegram. The saved-capture limitation below describes version 39 and is superseded for those chat paths. See [the full Gmail history QA](GMAIL_HISTORY_QA_2026-10-15.md) for successful older/archived email checks, exact-citation verification and current bounds. Explicit selected-source chat still uses saved captures.

The paired owner account sent real questions to Oron through Telegram. Gmail messages, a Notion page and a Google Drive document were independently read through their provider connectors before comparing the replies. Private message bodies, document URLs and screenshots are intentionally excluded from this public source report. The exact source links remain in the owner's Telegram and Oron conversation.

## Results after release 39

| Test | Observed London time | Result | Answer words, excluding citation label |
| --- | --- | --- | ---: |
| Gmail: event RSVP status and host notification | 20:59 | Both facts matched the original email; citation identified that exact message | 14 |
| Notion: local startup command, working directory and local URL | 21:01 | All matched the independently fetched page; citation pointed to the original page ID | 12 |
| Drive: target universities and daily growth tracking fields | 21:02 | All four universities and the tracking fields matched the original document; exact document link | 28 |
| Drive: numeric sign-up targets absent from that SOP | 21:02 | Said the SOP does not specify them; no invented numbers; cited the SOP | 12 |
| Acknowledgement | 21:03 | Short reply with no unrelated sources | 2 |

All factual replies were below the requested limits (60, 70, 80 and 50 words respectively). Citation destinations were inspected in the saved conversation and matched the independently retrieved message/page/document identifiers. These are observed single-run acceptance checks, not a general accuracy benchmark or sustained latency measurement. The app was open for citation inspection; the earlier closed-app transport check is documented separately in [TELEGRAM_DELIVERY.md](TELEGRAM_DELIVERY.md). No polling, manual drain or update invocation was used to trigger the final Notion, Drive, missing-information or acknowledgement responses. The earlier source-refresh request had drained its queue before the Gmail test message was sent.

## Fixes prompted by testing

The first Gmail question failed because the 60,000-character aggregate source preview cut off before an imported event email. It honestly refused to invent details, but attached a generic mailbox citation. Previously, greetings could also acquire unrelated source links through automatic citation fallback.

The app now stores a bounded document index alongside the aggregate preview. Queries retrieve individual document bodies and their exact URLs, and citations can only use evidence supplied for that answer. Automatic irrelevant-record and saved-source citation fallbacks are disabled in chat. Indexed evidence retains parent-source provenance and is guarded against refresh, revocation and deletion races.

All 23 existing remote sources were successfully refreshed after publication: 100 Gmail messages, 71 Drive documents, 19 Notion pages, 14 Calendar events and one GitHub document. All 205 imported documents were indexed, with no additional document-index truncation. Provider-specific limits, recursive Notion bounds and attachment exclusions still apply. The 35 local note sources remain available through their existing capture path.

An initial connector bulk-refresh request timed out; the existing private service endpoint was used to complete the refresh batches and verify their final results. Telegram remained in confirmed webhook mode; hourly automation and scheduled briefs remain disabled.

## Scope limitation

This remains retrieval over selected saved captures, not live search of an entire account on every question. The Gmail source currently selects at most 100 inbox messages within its saved date range. During refresh, new mail pushed the original event-date test message out of that selection. The final Gmail test therefore used the event's still-imported RSVP email, independently verified before testing. The original event-date question has not been established as passing against the refreshed capture. Broader or older-mail questions require a matching source selection/import. Refreshing preserves the configured source scope and does not grant new account access.

## Release and automated checks

- Main Site version: 39, source `93cff5b2b9047a7950ad38d7f3f8ebbb7b4b3bb8`, tree `dd117f06e6c705a437461630937b87ff9d85ebe8`.
- Owner-private deployment `appgdep_6ad12f0adc1c819181791396e9a5a693` succeeded at 19:53:00.959 UTC using environment revision 6.
- Public relay version 2 is unchanged. Transport status remains `webhook`, `confirmed=true`.
- TypeScript and production build passed. Twenty-four focused agent-context, knowledge, source-document and source-lifecycle checks passed, including late-document retrieval, citation allowlisting, owner isolation and concurrent source-change rejection.

No provider records, original vault notes, purchases or external forms were modified by these tests.
