# Live integration verification, 26 October 2026

Executor for this task: Cursor on this Mac, Grok 4.7 High Fast. The older Devin-only rule is overridden for this task only. Root publishes. Codex takes over if Cursor weekly usage reaches 50 percent. Do not buy credits or change model, runtime, vendor, or pricing.

## Source identity

| Checkout | Remote | Branch | HEAD | Notes |
| --- | --- | --- | --- | --- |
| Outer `~/Desktop/Oron` | `origin` = `https://github.com/bede-lau/Oron.git` | `codex/live-integration-verification-20261026` | `67aad964fcc954ff6037aae9abbc4accf5841ff4` | Created from clean `main`. `main` matches `origin/main`. Merge of PR #1. Two historical stashes left untouched. |
| Nested `site/` | ChatGPT Sites source remote | `main` | `bb0428d91d67ba323f23e6b8ba1f4a08fbab1dc9` | Matches `origin/main`. Tree `c4786e46e969dc59f71ed1db3acb2d1d82537a7b`. Two historical stashes left untouched. Working tree has the uncommitted saved-vs-live Google fix. Not published. |

Other worktrees were not used: `work/personal-inbox-site`, `work/shortform-voice`. The older ChatGPT work folder and `codex/manja-turn-memory` were not used.

Production named by the owner: private Site v130, `https://oron-assistant-260929.bedelau59.chatgpt.site`, project `appgprj_6abb1e9652448191a536aaedd345ff00`, published from the site commit and tree above. This ledger does not re-prove the publisher's version id from inside the app. The signed-in app loaded and served the v130 code paths (Settings Automation, integration health, source library).

## How production was inspected

Unauthenticated requests to `/`, `/api/state`, `/api/health`, `/api/sources`, `/api/jobs`, `/api/mcp-connections`, `POST /api/integrations/check`, and `POST /api/scheduler/tick` all return the Sites edge sign-in page, HTTP 401 HTML, before the Worker. The Cursor browser has no ChatGPT session. The owner's Dia browser was already signed in. Checks below were made in that signed-in session through the Oron UI. No tokens, client secrets, or message bodies are recorded here.

## Live connection check

Settings, Check all, UI time "Checked 26 Oct, 19:16".

| Provider | Route | Result | Evidence |
| --- | --- | --- | --- |
| GitHub | `POST /api/integrations/check` via Check all | Pass, connected | "GitHub token works. Repository access is checked when each source syncs." |
| Notion | same | Pass, connected | "Notion integration token works. Share each page with the integration to read it." Token presence is not a page-read proof. |
| Telegram | same, plus the Delivery card | Pass, linked | "Bot token works (@Oron_bot); your Telegram account is linked." Delivery card: linked, instant relay registered, token configured. |
| Google | same | Fail, needs attention | "Google access expired or was revoked. Reconnect in Settings." That string is the refresh failure in `site/lib/oron/google.ts` (`invalid_grant`, HTTP 401, or HTTP 403 from the token endpoint). |
| Google saved row | Settings Google card, not the live check | Saved token still present | Card still says Connected and "Google read access is saved." It also says to enable email and calendar actions from Drafts, Action review. Live refresh did not succeed. |
| Contacts | code inventory | Blocked, unsupported | No Google Contacts or People operation. Inbox "contacts" are private-message drafts, not an address book. |
| Tasks | code inventory | Blocked on Google | `action.task.create` exists and needs the Tasks scope, which is requested only when connecting for actions. Current Google refresh is dead, so no live task proof. |
| Scheduler ingress | `POST /api/scheduler/tick` with no owner session | Blocked | Edge 401 HTML. The app's own 403 for a missing `SCHEDULER_SECRET` is not observable from outside. No live scheduler process was found. Prior ledger: service not deployed and secret unset. |
| Remote MCP | not opened this batch | Not run | No production HTTPS MCP server was identified. |
| Browser companion | signed-in `/browser` | Not paired | Page loaded in the existing Oron tab. No paired device is listed, no form has been inspected, and approvals say "No browser approvals yet." No pairing code was created. External fill and owned-fixture submit were not run. |

Source library, fresh load of the existing Oron tab `#sources` after the 19:16 Check all: 59 connected, 55 available. Counts: Notion 19, Gmail 2, Google Docs 1, GitHub 1, calendar 1, Notebook 35. The four Google cards are Access revoked and are the four that dropped out of "available":

| Source | Badge | Last successful sync shown | Live failure |
| --- | --- | --- | --- |
| Selected Gmail messages | Access revoked | 19 Oct, 22:04, 100 saved items | Google access expired or was revoked. Reconnect in Settings. |
| Selected Drive files | Access revoked | 19 Oct, 21:03, 71 saved items | same |
| Sent Gmail context | Access revoked | 19 Oct, 19:04, 20 saved items | same |
| Calendar events | Access revoked | 15 Oct, 20:57, 14 saved items | same |

The library's one Google Docs row is the Drive source above. Notion and GitHub cards stayed Ready. These badges were read from the reloaded page before the read-scope reconnect. The later resync section records what happened after that reconnect.

Models shown for reference, not changed: fast `gpt-6-luna`, default `gpt-6-sol`.

## Read auth

The owner asked root to connect Google. Root reconnected read access only, with the previously held scopes `gmail.readonly`, Drive read, and Calendar read. No write scopes were added. Production `check_connections` at `2026-10-26T19:25:49.665Z` returned Google connected, "Gmail, Drive and Calendar read access are working", and GitHub, Notion, and Telegram connected. That check is setup confirmation. It is not a chat or source-sync proof.

The four Google source cards were still Access revoked after that check, because the earlier failed refresh had invalidated them. They were resynced individually through the Sources page Sync button. Sync all was not used.

The Settings Google card on production still treats a saved token as Connected. That is the defect under fix. Local change, not published: Check all stores `settings.googleLive` separately from the saved token. The card then shows Connected, Needs attention, Not verified, or Not connected. A new OAuth grant and Disconnect clear `googleLive`. A saved token whose refresh fails stays saved, is not printed, and is recorded as needs attention. New Gmail, Drive, and Calendar imports, plus Gmail-backed skills, are blocked only for that needs-attention state. `tests/integrations.test.ts` covers the persistence and the redaction. Four tests passed. Production still shows the old card until root publishes this source.

The owner then approved the action grant. Root selected send email, view and edit events on all calendars, and create, edit, and delete Tasks on the existing account, and OAuth returned to production Oron. That supersedes the read-only limit. Consent itself is not a test pass.

Reload of `#sources` after that grant: 59 connected, 59 available. The four Google cards were still Ready, with the same 19:44 to 19:46 sync times. The write grant did not flip them back to Access revoked, so they were not re-imported. A later Calendar Sync click did not change that 19:46 time, so this batch does not claim a new source sync. Live proof after the grant is the chat and Action review below.

## Completed live route

Telegram, paired @Oron_bot chat, ordinary owner message. Not a draft approval. No other chat was messaged.

| Step | Result |
| --- | --- |
| Send | 7:21 PM. Text began `ORON LIVE E2E 2026-10-26 k4m8` and asked for that marker only, with no other send or approval. Green bubble, two check marks. |
| Reply | 7:21 PM. Visible bot reply: "I'm here" plus a smile emoji. The marker was not in the reply. The string is not hard-coded in `site/`. |
| What this is | Inbound and outbound through the live bot. It is not a provider read, write, or read-back. Linked status from Check all is a separate, weaker check. |

Further Telegram sends are blocked in this session. The Oron chat window is not on the active space: Accessibility reports 0 Telegram windows. The earlier composer click was not repeated. Do not press Approve & send.

## Completed provider syncs

These used the signed-in Oron Sources page. Each Sync talks to that provider and rewrites the saved copy. They are not chat read-backs, and they are not writes.

| Source | Before | After | Result |
| --- | --- | --- | --- |
| GitHub `bede-lau/Oron` | Ready, synced 15 Oct, 21:00 | Ready, synced 26 Oct, 19:37 | Live sync. One saved item, repository description and README at a pinned commit. |
| Notion `Python Notes` | Ready, synced 25 Oct, 8:51 | Ready, synced 26 Oct, 19:38 | Live sync of the already shared page. One saved item, recursive page text. |
| Selected Gmail messages | Access revoked, synced 19 Oct, 22:04, 100 items | Ready, synced 26 Oct, 19:44, 100 items | Live Gmail read through source sync. Toast: "Source synced." Available count moved from 55 to 56 on this sync. |
| Selected Drive files | Access revoked, synced 19 Oct, 21:03, 71 items | Ready, synced 26 Oct, 19:45, 73 items | Live Drive read. 27 listed files skipped because they could not be exported as bounded plaintext. Partial coverage. The previous failure line is gone. |
| Sent Gmail context | Access revoked, synced 19 Oct, 19:04, 20 items | Ready, synced 26 Oct, 19:46, 20 items | Live Gmail read. Failure line gone. |
| Calendar events | Access revoked, synced 15 Oct, 20:57, 14 items | Ready, synced 26 Oct, 19:46, 6 items | Live Calendar read. The item count changed, so this was a new read of the selected range, not a badge flip. Failure line gone. |

No new Notion page was imported. No test paragraph was appended to the Python Notes parent. The labelled append is on the existing child page, recorded in the Notion write section below. Marker `k4m8` still has nothing to clean up.

## Chat read

A new web chat, not the older conversation that already held a calendar draft. That older draft was not opened, approved, or revised. Its visible error was that the Google account used to check the event had changed and a fresh draft was required.

| Step | Result |
| --- | --- |
| Marker `ORON LIVE E2E 2026-10-26 r8n4` | Sent 19:49. Asked for three counts only and forbade titles, names, and message text. Reply echoed the marker and said calendar, Selected Gmail messages, and Selected Drive files were unavailable. No source chip. Not a provider read. |
| "What's on my calendar tomorrow?" | Sent 19:52 in the same new chat. Reply: "I found 2 events." Date shown: Tue 27 Oct. Cited 2 sources. Event titles, times, and the location are omitted here. This is a live calendar read through chat. |

No Gmail or Drive chat read has returned a count. Their proof is the source sync table above.

## Writes, marker `ORON LIVE E2E 2026-10-26 w7k2`

New Action review drafts only. Older rows were not opened. Save, verify, approve, and execute stayed separate, except the calendar update, which used the chat review card's Approve & run after the before and after times were checked.

| Step | Result |
| --- | --- |
| Calendar create | Draft saved, destination verified, approved, then Create event. Receipt: "Calendar event created and verified." Queue: succeeded, 26 Oct, 8:11 PM. Primary calendar, Europe/London, Tue 27 Oct, 10:20–10:35 PM. No location, no guests. |
| Calendar readback | New chat, "What's on my calendar tomorrow?", 20:12. "I found 3 events." Tue 27 Oct. The labelled event was listed at 10:20–10:35 pm. 3 sources. Other titles are omitted. |
| Calendar update | Chat found that event and asked what to change. Answer: "to 10:50 pm". Draft: before 10:20–10:35 PM, after 10:50–11:05 PM, Europe/London, location none to none. Approve & run. Receipt at 8:15 PM: "Calendar event updated and verified." |
| Calendar readback after update | Same question at 20:15. "I found 3 events." The labelled event was listed at 10:50–11:05 pm. 3 sources. |
| Self-email | New email draft, subject and body are the marker, To is the connected account. Saved 8:17 PM, destination verified, approved, Send email. Receipt: "Email sent and verified in Gmail." Queue: succeeded, 8:18 PM. |
| Google Task | New task draft, list `@default`, title and notes are the marker, due 27 Oct 2026. Saved 8:19 PM, destination verified, approved 8:20 PM, Create task. Receipt: "Task created and verified in Google Tasks." Queue: succeeded, 8:20 PM. |

The calendar-update queue row later read Succeeded at 8:15 PM. It was not opened or run again.

## Notion append, marker `ORON LIVE E2E 2026-10-26 n4p8`

One new Action review draft. The older Python Notes row was not opened. The page was the existing private child page, not the Python Notes parent body.

| Field | Value |
| --- | --- |
| Page | Oron verification tests |
| Page id | `3feee538-94e2-81dc-a83b-d9c339ce9fbe` |
| Page URL | `https://app.notion.com/p/3feee53894e281dca83bd9c339ce9fbe` |
| Action id | `f0150382-b4ae-4e53-94bc-7cec7794a320` |
| Text entered | `ORON LIVE E2E 2026-10-26 n4p8` |
| Queue | Succeeded, 26 Oct, 8:26 PM |
| Oron receipt | "Note appended to the selected Notion page and verified." |

Destination verify read the title "Oron verification tests" for that page id. Approve and Add to Notion were separate. Oron's provider check reads the created block back and requires a paragraph, the same parent page, and the exact appended text.

The drafts receipt does not show the Notion block id. Opening the verified result showed only this new paragraph:

```
oron-action-f9dfe7fc-cb3a-4cca-98a0-8bb0ee4c1763
ORON LIVE E2E 2026-10-26 n4p8
```

`f9dfe7fc-cb3a-4cca-98a0-8bb0ee4c1763` is the execution id Oron writes on the first line. It is not the Notion block id. The block id was not on the receipt or on that paragraph's accessibility node, so it is not recorded here.

Chat could not quote the paragraph. A title search said a couple of Notion pages share that name. Sending the canonical page URL got the same answer. That chat path matches imported source titles. It does not select this child page from the URL. The write path did open the page by id, so this is not a sharing failure. Notion permissions were not changed. The page was not deleted. Other page text was not changed and is not copied here.

Root can remove only those two new lines with the existing Notion `update_content` path. This batch did not delete them.

## Cleanup still open

Oron has no reviewed delete for a calendar event, a task, or a sent email. The event edit URL for the verified calendar id returned a Google error page, which was closed. Nothing was deleted. Still present: the labelled calendar event on Tue 27 Oct, 10:50–11:05 PM, the labelled task due 27 Oct 2026, and the labelled self-email. Do not delete anything else.

## Tool discovery

This session's connector list was searched once for `oron_check_connections`, `oron_import_source`, and `oron_status`. None are exposed. No private endpoint, cookie, or bypass token was used. `run_updates` was not called.

## Chat counts after the write grant

New chat, not the calendar thread.

| Question | Time | Result |
| --- | --- | --- |
| What is the saved item count in my Drive? | 20:22 | No count. Reply said the available Drive evidence includes several saved files and does not show a Drive-wide count. No source chip. Not a pass. |
| Show me how many messages are in my Gmail | 20:23 | No mailbox total. Reply said a live search returned 5 matching messages and only checked a limited set. No subjects recorded. No source chip. This is a bounded live Gmail search, not the saved-source total. |

## Not claimed

No Drive chat count, no fresh Gmail mailbox count beyond the send receipt, no Notion block id on the drafts receipt, no voice transcript, no specialist join, no MCP call, no scheduler tick, and no browser fill has passed. The Notion append itself is verified. Fixture counts are not live proof. The Google card fix is local and tested, not published. The 19:44 to 19:46 source syncs were before this write grant.

## Usage and handoff

Cursor Settings, Plan & Usage, 2026-10-26 20:41 UTC: Premium, weekly limit **51% used**, resets Oct 31. The chat Context control had shown 48% and is not this figure. 51% is the handoff line. Further Cursor work stops. Codex takes over. No credits bought, plan unchanged. Detail: `USAGE.md`.

Google-state gates before the stop: backend 1512 pass / 0 fail (before a type-only annotation), lint 0 errors / 27 pre-existing warnings, `tsc --noEmit` exit 0 after annotating the OAuth callback settings object as `Data`. Build and `package-site.mjs` were not started. The fix is local and unpublished.

## Next batch

1. Delete only the labelled calendar event and the labelled task. Leave every other calendar event and task. The self-email can stay as the receipt, or be removed only if the subject is this marker.
2. A Drive chat count, and a Gmail count that is not the send receipt, are still open.
3. Root publishes the saved-versus-live Google card fix when ready. Production still has the old card.
4. Root removes only the new Notion paragraph above, through the existing `update_content` path. Do not delete the page or edit any other text. Browser companion stays unpaired. Voice, specialists, MCP, and the scheduler stay blocked. Contacts stay unsupported.
