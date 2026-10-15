# Full Gmail history and Oron voice — 15 October 2026

Ordinary web chat and Telegram now perform an on-demand, read-only Gmail search beyond the saved import's 100-message limit, inbox label and date range. Explicit selected-source chat remains capture-only. The source count in the interface describes that saved capture, not the searchable account history.

## Behavior and safeguards

- A fast query planner gets one attempt; a deterministic topic/header-date fallback handles a missing plan or a first query with no matches. Response-format instructions do not become search terms. Event dates are not treated as email sent dates by the fallback.
- Search reads at most eight matching messages and 48,000 characters across at most two queries. These bounds do not establish exhaustive mailbox coverage or absence.
- Answers cite the specific Gmail message using its All Mail URL. An email-only question cannot substitute unrelated Drive, Notion, profile, wiki or previous-chat evidence.
- Results stay transient. Existing owner/source authorization, source revision and Google connection checks cover retrieval and the final atomic chat write. Disconnecting or replacing the account during an answer rejects that answer. No new Google scopes were granted.
- Spam/trash require an explicit request. Personal email questions do not trigger public web research. No messages are sent, changed or deleted.
- Oron's base voice is relaxed, concise and capable, with occasional dry humour. It is based on the user's instructions; WhatsApp-derived vocabulary remains pending an exported sample. Raw chat exports and identifiable third-party quotes must stay out of Git.

The private metadata-only verification route uses the existing service authentication and connection guards. It cannot be selected through the public Telegram relay and does not expose message bodies or write chat history.

## Automated verification

Fifty focused Node test cases/groups passed across agent context, conversations, Gmail history, providers, provider selection, knowledge, document indexing and source lifecycle. TypeScript and the production build passed for the released source. Checks include older archived retrieval, exact citations, explicit saved-source isolation, absent-evidence behavior, query fallback, provider limits, owner isolation, forgetting/revocation races and atomic account replacement rejection.

## Live acceptance

The paired owner account sent these real questions through Telegram after publication. Provider originals were read independently before the comparison. Both exact Gmail citation destinations were inspected in the saved Oron conversation and matched the original message identifiers. The 2024 message was independently confirmed to lack the Inbox label, so this check includes genuinely archived mail.

| Check | Observed London time | Result | Answer words, excluding source labels |
| --- | --- | --- | ---: |
| Newsletter dated 29 December 2025: identify its top story | 21:56 | Correct story and exact original-email citation | 48 |
| Archived invitation sent 20 February 2024: dates, opening hours and venue level | 21:56 | All requested facts matched the original; exact email citation | 16 |
| Controlled unique-code search with no matching email | 21:56 | One-sentence no-match result limited to the search, with no invented source | 13 |
| One-line, relaxed and slightly funny nudge to begin a task | 21:57 | Useful suggestion, light humour, no unrelated sources or claim of external action | 19 |

The factual replies met their requested limits of 50 and 55 words. Initial newsletter attempts on earlier builds returned no matches, although a private direct query could retrieve the email. Testing prompted the focused topic/date fallback and reserved second query; the repeated real Telegram question then passed on the final release. These are observed acceptance checks, not an exhaustive accuracy or latency benchmark.

No polling, manual queue drain or source import was invoked to trigger these replies. Webhook transport remained confirmed; hourly automation and scheduled briefs remained disabled. The saved Gmail import was not enlarged to make the tests pass. No provider records, original vault notes, purchases or external forms were modified.

Private email bodies, account identifiers, exact message links and screenshots are excluded from this public repository; the owner's Telegram and saved Oron conversation retain the original questions, answers and source links.

## Release

- Owner-private main Site version 43, source `afdfd1c278627c0c506ee884e7f84a04bc518c08`, tree `a574f9bc19563c9c0011b6f33ace8912b8d1e45c`.
- Deployment `appgdep_6ad13dac231c8191ab1efd9b61f0e39d` succeeded at 20:55:23.355 UTC on 15 October 2026, environment revision 6.
- Approved public relay version 2 is unchanged, source `05e04daa33d20ae6a6e7a7902d5200df1ba00f74`.
- No new credentials, Google consent or account permissions were needed for this change. WhatsApp style analysis awaits the user's iPhone export; it has not been represented as completed.

See [the implementation notes](site/docs/GMAIL_HISTORY.md) and the earlier [saved-capture grounding QA](TELEGRAM_GROUNDING_QA_2026-10-15.md). The latter's historical Gmail import limitation is superseded for ordinary chat by this release; its original event-date question remains separate from these new checks.
