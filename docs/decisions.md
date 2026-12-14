# Student roadmap decisions

**Watch one public Lemmy.World community.** Verify the exact community URL and numeric identity with the public API during review. On each check, read the latest twenty returned rows and retain only public local posts from that community. Use the original publication time and a bounded list of seen IDs. Cite the Lemmy.World post link. The first check is silent. A quiet-hours alert requires a fresh public read and drops posts that disappear or become ineligible before release. [Lemmy API documentation](https://join-lemmy.org/docs/contributors/04-api.html) · [Glance community widget](https://github.com/glanceapp/community-widgets/blob/main/widgets/lemmy/README.md) · [Lemmy.World terms](https://legal.lemmy.world/tos/)

**Draft a private commitment from one selected Gmail message.** Reuse the explicit message read and the editable commitment fields. Issue a distinct five-minute proof for the selected body, bound to the student, both Gmail connections and the verified header and body digest. A deliberate draft action can suggest one task, a literal person and a date and time when the text supplies them. Use the verified message date and the student's chosen time zone to interpret a relative date. The sender is shown as source context. Save the approved fields and opaque Gmail origin after rechecking the source and consent. Leave unsupplied fields open for correction. An optional follow-up has its own exact time. [KMail source](https://api.kde.org/legacy/4.12-api/kdepim-apidocs/kmail/html/messageactions_8cpp_source.html) · [Thunderbird Date2Cal](https://github.com/dynaroars/date2cal) · [Chrono parsing fields](https://github.com/wanasit/chrono)

**Watch Premier League fixtures separately from full-time results.** Register a fixture observer for the current and next matchweeks. Reuse the exact OpenLigaDB club roster, checked provider reads, signed review and alert delivery. Keep the baseline for fixtures separate from scores. Date changes use the stable match ID and the earlier observed time, including when a known fixture moves into another matchweek. A new matchweek seeds silently for previously unknown fixtures, since the feed does not record when a match was announced. An omitted or finished row cannot establish a cancellation. Before releasing a delayed alert, recheck that the fixture still has a future kickoff. Use shared provider caching and a six- or twenty-four-hour cadence. [OpenLigaDB terms](https://openligadb.de/en/terms-of-use) · [Provider examples](https://github.com/OpenLigaDB/OpenLigaDB-Samples) · [OpenFootball schedules](https://github.com/openfootball/football.json) · [Fixture update comparison](https://github.com/jamesholland-uk/football-fixture-calendar-sync)

**Review a private grocery follow-up separately from the shop.** Grocy distinguishes planned chores from recorded execution. Tasks.org attaches an alarm to an exact task and scheduled time. Oron keeps those decisions separate from the retailer handoff. A current basket quote can support a separately approved, one-time task to check whether the student completed the basket. The private task keeps the date, time and time zone. Basket contents, price and retailer link stay out of the task. The quote identifies one task, and a receipt can recover a lost confirmation response. [Grocy chore API](https://raw.githubusercontent.com/grocy/grocy/master/grocy.openapi.json#L3691) · [Tasks.org alarm](https://github.com/tasks/tasks/blob/main/data/src/commonMain/kotlin/org/tasks/data/entity/Alarm.kt)

**Choose an earlier journal overview by its end date.** Obsidian Mood Tracker supports an explicit ending date and opens daily evidence. DailyMood keeps weekly trends alongside its calendar. Oron keeps its existing seven-day summary and adjacent comparison, using the student’s chosen date at the existing consent boundary. A day contributes one median regardless of how many ratings it contains. Each displayed comparison still needs three rated days in each period. Cancelling a growth reminder returns focus to the exact originating entry. [Obsidian Mood Tracker](https://github.com/dartungar/obsidian-mood-tracker) · [DailyMood](https://github.com/ThoHi/DailyMood)

**Use a student-selected CSV debit as a self-reported expense.** Actual Budget identifies imported transactions and can reconcile close matches. Firefly III configures explicit CSV field roles and duplicate detection. Oron uses explicit Date, Debit and Currency columns, with an optional local Description, and requires review of one exact row. It identifies another selection of the same file and row within the same student workspace. Matching dates and amounts from distinct rows remain distinct. Only the normalized expense, optional category and row number are saved. [Actual Budget import](https://github.com/actualbudget/actual/blob/master/packages/docs/docs/transactions/importing.md) · [Firefly CSV field mapping](https://github.com/firefly-iii/data-importer/blob/main/config/csv.php) · [CSV Parse browser build](https://csv.js.org/parse/distributions/browser_esm/)

**Interpret grocery text before checking exact offers.** Grocy binds its product operation to a catalogue ID and amount. Tandoor distinguishes a simple list entry from a complete food, unit and amount. Oron uses that distinction to keep a grocery request private during interpretation and require deliberate selection of the exact product, pack and quantity before the existing catalogue quote. An unmatched line stays visible until the student edits the request or accepts a partial quote. The budget comparator stays private. Only an approved set of fixed retailer product IDs leaves Oron for the quote. [Grocy OpenAPI](https://github.com/grocy/grocy/blob/master/grocy.openapi.json) · [Tandoor shopping list design](https://github.com/TandoorRecipes/recipes/issues/114)

**Check a private recap immediately before copying it.** TanStack Query broadcasts cache changes between tabs. Excalidraw compares versions and rereads on focus. Oron sends a change signal within the same signed workspace, carrying no note text, and keeps the existing focus refresh. The Copy action still checks the exact selected versions on the server so a correction or forget from another device or Telegram can invalidate it. The browser sends source IDs and versions only. The guard returns only a current receipt. Use the verified text through the browser's normal clipboard permission. [TanStack Query broadcast](https://github.com/TanStack/query/blob/main/packages/query-broadcast-client-experimental/src/index.ts) · [Excalidraw tab versions](https://raw.githubusercontent.com/excalidraw/excalidraw/master/excalidraw-app/data/tabSync.ts) · [WebKit clipboard API](https://webkit.org/blog/10855/async-clipboard-api/)

**Watch one Premier League team's final scores.** Use OpenLigaDB's public team roster and exact matchweek endpoints for the F01 sports example. Require a student to review one roster ID and season, a cadence of one, six or twenty-four hours, and a private destination. Match the exact team ID. Use a provider finish flag and its explicit `After90Minutes` score type together. OpenLigaDB is community-maintained and can lag live play. Show the exact match evidence and attribute the provider and ODbL. [OpenLigaDB API](https://api.openligadb.de/index.html) · [Provider terms](https://www.openligadb.de/en/terms-of-use) · [License](https://www.openligadb.de/en/license)

The official samples show the marker-first integration. The independent Bundesliga Elo reader shows a simple fixed season and round URL, which Oron also uses after verifying the provider's current round. Checks cover the current and previous rounds, compare each opaque marker as stored, and skip the full match list while the markers stay unchanged. The official Premier League schedule and match report were used to cross-check sampled live fixtures and scores. [OpenLigaDB samples](https://github.com/OpenLigaDB/OpenLigaDB-Samples/blob/master/README.md) · [Bundesliga Elo adapter](https://github.com/Mori22/bundesliga_elo/blob/main/openligaapi.py) · [Official Premier League schedule](https://www.premierleague.com/en/news/4675097/all-380-fixtures-for-202627-premier-league-season) · [Official Nottingham Forest–Chelsea result](https://www.premierleague.com/en/news/4772242/match-report-nottingham-forest-3-2-chelsea)

**Delete one reviewed student watch.** changedetection.io exposes distinct controls for pausing, deleting a watch and clearing its history. Miniflux binds feed removal to both the user and feed and removes its entries. Oron requires a current signed confirmation, drops the watch's source and history, and keeps a brief receipt to prevent an older approval from creating the same watch again. Alerts already sent remain in Telegram. [changedetection.io watch API](https://github.com/dgtlmoon/changedetection.io/blob/master/changedetectionio/api/Watch.py) · [Miniflux feed storage](https://github.com/miniflux/v2/blob/main/internal/storage/feed.go#L1956)

**Review one Gmail label for one selected Inbox message.** n8n and Activepieces both use exact Gmail message and label IDs. Oron lists existing user labels on explicit request through the Inbox metadata connection. It shows the selected message, label and account before the student authorizes the separate Google action. Final approval claims a single addition. Readback through the Inbox metadata connection checks the same message. A lost response leaves an explicit status check. [n8n Gmail node](https://github.com/n8n-io/n8n/blob/master/packages/nodes-base/nodes/Google/Gmail/v2/GmailV2.node.ts) · [Activepieces Gmail label action](https://github.com/activepieces/activepieces/blob/main/packages/pieces/community/gmail/src/lib/actions/add-label-to-email-action.ts) · [Google label list](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels/list) · [Google message modification](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/modify)

**Confirm a contact from the current Google Contacts record.** Nextcloud makes contact selections keyboard operable and shows context beside the name. THContactPicker requires a deliberate selection and returns the selected contact. Oron uses a five-minute selection tied to the student and their current Contacts connection. At the search limit or when two contacts cannot be distinguished using the information shown, leave the choice unconfirmed. For an explicit confirmation, check only the selected record and only the fields the student has chosen to see. A changed record requires a fresh search. Copy is a separate action, and the selected contact stays out of workspace history. [Nextcloud Contacts](https://github.com/nextcloud/contacts/blob/main/src/components/ContactsList/ContactsListItem.vue) · [THContactPicker](https://github.com/tristanhimmelman/THContactPicker) · [Google People exact read](https://developers.google.com/people/api/rest/v1/people/get)

**Show TfL predictions for one selected Underground station.** The TfL MCP server resolves names before fetching arrivals. The tfl-ts library uses a broader station and line topology. Oron uses the official Tube-only search with hubs excluded, then reads the exact station the student selects. The ticket binds current student access and can be refreshed until it expires. Filter expired or stale predictions and keep the provider time distinct from the check time. Use the existing anonymous TfL read limit and attribution. [TfL example requests](https://content.tfl.gov.uk/example-api-requests.pdf) · [TfL MCP server](https://github.com/oneill9/tfl-mcp-server) · [tfl-ts](https://github.com/ghcpuman902/tfl-ts)

**Let a student deliberately review a pasted note from Your day.** Logseq quick capture takes selected text as a source. The Vikunja Quick Add extension lets a user edit task details before adding them. Oron accepts a note through a separate action and keeps the original in the sealed, temporary review. Commands inside the note stay literal. The student checks the person, date, time and time zone before using the existing private save flow. No contact, calendar or Telegram request is needed. [Logseq quick capture](https://github.com/logseq/docs/blob/master/pages/Logseq%20Protocol.md) · [Vikunja Quick Add](https://github.com/Philantrop/vikunja-quick-add)

**Use the public Google News RSS search feed for query watches.** RSSHub extracts headlines and result links from the Google News site. Miniflux uses a dedicated RSS parser and an effective feed URL. Oron constructs a bounded UK-English RSS request from reviewed public terms, checks the exact host and article path, and sends a safe Google result link with the publication date and reported publisher. Search coverage can be delayed or incomplete. The first successful read establishes a quiet baseline. [RSSHub Google News route](https://github.com/DIYgod/RSSHub/blob/master/lib/routes/google/news.tsx) · [Miniflux RSS parser](https://github.com/miniflux/v2/blob/main/internal/reader/rss/parser.go)

**Send a group proposal alert only for the current plan.** Nextcloud checks for a valid uncancelled event before sending a reminder. Cal.com also represents cancelled scheduled reminders. Oron applies its existing delivery guard to proposal and time-change notices, both at claim and at the final send check. A withdraw action can still deliver one generic private notice. Keep the original result when delivery already happened or its outcome is uncertain. [Nextcloud reminder guard](https://github.com/nextcloud/server/blob/master/apps/dav/lib/CalDAV/Reminder/ReminderService.php#L89-L132) · [Cal.com reminder cancellation](https://github.com/calcom/cal.com/blob/main/packages/prisma/migrations/20230217230604_add_cancelled_to_workflow_reminder/migration.sql)

**Show the current private ledger entry for an exact due occurrence.** Actual Budget looks up posted transactions when it derives the schedule status. Firefly III records the recurrence and its date with the transaction. Oron already stores the exact occurrence link when the student reviews and reports an expense. Reuse that link when opening the month, show the current recorded fields, and keep scheduled and reported amounts distinct. [Actual Budget schedule status](https://github.com/actualbudget/actual/blob/master/packages/loot-core/src/shared/schedules.ts) · [Firefly III recurrence jobs](https://github.com/firefly-iii/firefly-iii/blob/main/app/Jobs/CreateRecurringTransactions.php)

**Review cancellation of one confirmed test appointment.** Keep the feature off unless its isolated bridge enables it. Show the current booking, fee and removal effect before accepting approval. An uncertain request can only be checked. Treat the exact pinned provider’s marked empty 404 as verified absence and keep the original receipt and check time. A definitive refusal plus a current matching booking permits a fresh review. Cal.com exposes a dedicated cancel action and readback. The pinned Easy!Appointments API removes the booking and provides a separate read result. [Cal.com cancel a booking](https://cal.com/docs/api-reference/v2/bookings/cancel-a-booking) · [Easy!Appointments 1.6.1 API](https://github.com/alextselegidis/easyappointments/blob/1.6.1/openapi.yml)

**Let students include a Google Calendar count in a scheduled Telegram agenda.** Require a separate opt-in and review the selected primary Google connection and private destination. Confirming stores the current connection revision without making an event read. At delivery, use one bounded Calendar request chain per signed wake and request date and status fields only. Retain whether the result was checked, partial or unavailable, and any check time. A provider page token means the count is a lower bound. A replaced account requires fresh review and can no longer contribute a count to that schedule. Home Assistant uses a bounded date-range read for agenda automations. Google Calendar documents day-window filtering, field selection and pagination. [Home Assistant Calendar](https://github.com/home-assistant/home-assistant.io/blob/current/source/_integrations/calendar.markdown) · [Google Calendar events list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list)

**Offer a private commitment from an ordinary reminder review.** Present the literal candidate person and proposed local day separately from a missing time. A student can keep the one-time reminder path or deliberately move the draft into the existing editable commitment review. Treat the proposed reminder day and time as editable suggestions for the task deadline. Preserve the original text only in the encrypted temporary review. The choice does not read an address book, write a calendar event or send a Telegram message. Nextcloud Mail also opens a separate task form from message context, and Tasks.org supports reminders independently of a task’s due date. [Nextcloud Mail task form](https://github.com/nextcloud/mail/issues/6127) · [Tasks.org reminder behavior](https://github.com/tasks/tasks/blob/main/CHANGELOG.md)

**Answer a current student check-in in the selected tone.** Ordinary encouragement uses the current private Telegram receipt and the student’s quiet hours. A reported win can be acknowledged before the student explicitly records the planned step. A report of difficulty can get a small next step without changing the schedule. The existing urgent-support wording can answer a recognized disclosure in that same private thread during quiet hours. The goal, receipt, occurrence and chat must still be current. Keep the Telegram message ID for deduplication and leave the body outside the goal record. Loop makes habit outcomes explicit and Rasa’s form demo puts confirmation in a separate turn. [Loop habit tracker](https://github.com/iSoron/uhabits/discussions/96) · [Rasa forms demo](https://github.com/RasaHQ/forms_bot) · [NHS urgent mental health help](https://www.nhs.uk/nhs-services/mental-health-services/where-to-get-urgent-help-for-mental-health/)

**Record one paid subscription occurrence in the private ledger.** Actual Budget allows a schedule to post either its scheduled date or a selected recorded date. Firefly III updates recurrence definitions separately from transactions. In Oron, show the exact due occurrence next to the student's reported date, amount and category. Keep the billed currency and the original forecast. Confirm one recorded expense using the student and logical occurrence as its identity. A committed receipt can be read after the forecast is edited. A changed forecast blocks an uncommitted preview. [Actual Budget schedules](https://master.www.actualbudget.org/docs/schedules/) · [Firefly III recurrence service](https://github.com/firefly-iii/firefly-iii/blob/main/app/Services/Internal/Update/RecurrenceUpdateService.php)

**Watch TechCrunch through its official RSS feed.** Make TechCrunch selectable in the student workspace and accept its name or exact feed URL in private Telegram setup. Reuse the existing publisher parser, student source quota, signed review, scheduled delivery and alert controls. The first successful check sets a silent baseline. Later alerts use the original article URL and publication time. Track both the feed identifier and the normalized article URL so an edited or reidentified story does not alert again. FreshRSS stores article IDs within each feed, and Miniflux retains an article’s publication date when entry details change. [TechCrunch RSS](https://techcrunch.com/feed/) · [FreshRSS feed identity](https://github.com/FreshRSS/FreshRSS/blob/edge/app/Models/EntryDAO.php) · [Miniflux entry storage](https://github.com/miniflux/v2/blob/main/internal/storage/entry.go)

**Keep explicit cross-app actions in one reviewed plan.** Offer the model a workflow tool before single-action handling. The plan must cover each explicitly requested write and preserve any stated order. Every write gets its own approval. A dependent draft waits for verification of the previous write. Use the original request for explicit Calendar details and use connector evidence when the owner asks to resolve those details from a source.

**Ground reviewed-workflow availability in the connected account.** Tell the owner directly when a required write permission is unavailable. In a connected plan, the existing action step includes separate approval and provider readback. If the planner asks for a standalone verifier, give it bounded feedback and keep the existing approval and readback contract.

**Continue a reviewed plan from its original conversation.** A model-selected status or review tool reads a committed run and its current action records. Match an explicit name against the original owner's request and clarify when several plans match. Use verified receipts for completed steps and reopen only the existing pending review. Keep the original evidence, approval, and reconciliation boundaries.

**Check current group membership after an interrupted reply.** Synapse handles room membership as an authenticated action with its own state. Zulip separates permissions to leave and to remove a member. Oron keeps its signed current-membership read as the source for what the participant can see. If join, decline or leave returns an uncertain response, hide the old board, read the current group and render the result for the signed account. If that read is unavailable too, let the participant check again. This check sends only a read. [Synapse membership handlers](https://github.com/element-hq/synapse/blob/develop/synapse/rest/client/room.py) · [Zulip membership handlers](https://github.com/zulip/zulip/blob/main/zerver/views/user_groups.py)

**Export the private manual ledger for the chosen period.** Actual Budget’s CLI exports transactions for a chosen account and date range. Firefly III exposes separate data exports for transactions, budgets and bills. Oron reuses the signed manual ledger read when the student clicks, then selects all saved entries or the chosen month for a local JSON download. Each entry carries its date, currency, amount in minor units, type and recorded or estimated basis. The file contains the requested period and only the corresponding manual ledger fields. [Actual Budget CLI](https://github.com/actualbudget/actual/tree/master/packages/cli#examples) · [Firefly III export routes](https://github.com/firefly-iii/firefly-iii/blob/main/routes/api.php)

**Read current private reflections before exporting.** Wattle leaves trashed entries out of its readable export. Ediurnum treats export, backup and optional AI review as different actions. Oron refreshes the signed journal when the student asks to export. It downloads local JSON only after that read succeeds. Fresh data also updates the journal history and weekly evidence. Preserve a new draft and any editing text for an entry that still exists. A removed entry closes its edit and reminder review. [Wattle export](https://github.com/mattiach/Wattle#search-export-backup) · [ediurnum](https://github.com/ZZELAV/ediurnum)

**Require current private journal consent for preference changes and reports.** Journiv groups mood analysis with the private journal. Kubernetes uses a resource revision to protect concurrent updates. Oron applies an exact revision to the journal and overview choices together. An old tab has to read current preferences before increasing access. A pause or other choice that reduces access can still take effect. A report read spanning a consent change needs a fresh read. [Journiv](https://github.com/journiv/journiv-app) · [Kubernetes resource versions](https://github.com/kubernetes/website/blob/main/content/en/docs/reference/using-api/api-concepts.md#updates-to-existing-resources)

**Let a student leave their own private workspace.** Require an explicit review scoped to the signed student and the current access grant. Confirmation uses the existing atomic revocation to end access and disconnect the student’s delivery and Google connections. The owner can restore saved work, and the student can reconnect services after restore. Existing shared group memberships stay recorded. Zulip supports organization-scoped self-deactivation with administrator reactivation. Mattermost documents admin-managed account deactivation. Oron uses a student-initiated version of its existing workspace transition. [Zulip self-deactivation API](https://zulip.com/api/deactivate-own-user) · [Zulip implementation](https://github.com/zulip/zulip/blob/main/zerver/views/users.py) · [Mattermost account settings](https://docs.mattermost.com/administration-guide/configure/user-management-configuration-settings)

**Copy one reviewed private reply into Gmail Drafts.** Start with a saved Oron reply and the exact original Inbox message. Verify its one reply address, original Message-ID and Gmail thread, then show the final subject and entire reply. Use a separate Google project with short-lived compose authorization for the same account. Google’s compose scope includes sending. The Oron adapter calls the draft creation endpoint and verifies the returned draft through the connected read-only Gmail permission. A database claim is committed before creation. An uncertain response locks the original attempt. A known ID allows readback only. Activepieces and n8n demonstrate Gmail draft composition and thread links. Oron adds an approval and a durable one-attempt record around the provider operation. [Gmail draft create](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/create) · [Gmail draft readback](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/get) · [Gmail threading](https://developers.google.com/workspace/gmail/api/guides/threads) · [Activepieces Gmail action](https://github.com/activepieces/activepieces/blob/main/packages/pieces/community/gmail/src/lib/actions/send-email-action.ts) · [n8n Gmail drafts](https://github.com/n8n-io/n8n-docs/blob/main/docs/integrations/builtin/app-nodes/n8n-nodes-base.gmail/draft-operations.md)

**Check London bus arrivals from one chosen platform.** Use Transport for London's public stop search, boarding-point details and arrivals feed. TfL can return a hub or group for a search match. Resolve its exact entry, show the physical boarding points and their directions, and read the feed for the one selected point. Keep each selection in a short-lived student-scoped ticket and use the shared TfL request budget. Show official predictions and their check time. The TfL MCP server demonstrates the Unified API route. ESP32Departures documents the Countdown feed for a board with a preconfigured stop. Oron uses the Unified API because it supplies both stop discovery and live predictions. [TfL API](https://api.tfl.gov.uk/) · [TfL Open Data](https://tfl.gov.uk/info-for/open-data-users) · [TfL MCP server](https://github.com/oneill9/tfl-mcp-server) · [ESP32Departures](https://github.com/OktaneZA/ESP32Departures/blob/main/REQUIREMENTS.md)

**Review a calendar event from one selected Gmail message.** Start with an explicitly opened plain-text Inbox message. Use its own short-lived proof to check the current workspace, both Gmail connections, selected header and exact displayed text. Oron reads event details on its own server and asks the student to fill in anything uncertain. The source body stays out of model requests and durable storage. Reuse the existing editable event review, approved calendar-file export and separately authorized private Calendar write. The Google Workspace sample illustrates a deliberate selected-message read. The Email to Calendar project illustrates an editable review before saving and interprets messages with a hosted model. Oron uses a bounded parser with explicit correction for this Gmail flow. [Google Workspace Gmail sample](https://github.com/googleworkspace/add-ons-samples/blob/main/apps-script/enterprise-ai/Sidebar.gs) · [Email to Calendar](https://github.com/stamod1/email-to-calendar) · [Google Calendar event insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert)

**Let a member withdraw one displayed availability window.** Use the current board revision, exact merged window and signed member. Recompute whether the existing plan still fits. If it loses coverage, withdraw the plan and suppress pending proposal and time-change notices. Rallly's separate participant choices and Cal.com's availability and booking controls informed the boundary. [Rallly](https://github.com/lukevella/rallly) · [Cal.com starter](https://github.com/calcom/developer-starter-kit)

**Remind a student about one reviewed forecasted renewal.** Confirm the displayed forecast and chosen London reminder time, using the same occurrence rules as the ledger. A pending approval checks the current subscription, while a saved workspace reminder keeps its own time. Actual Budget calculates occurrences and Firefly III treats recurrence as independently editable. [Actual Budget schedules](https://github.com/actualbudget/actual/blob/master/packages/loot-core/src/shared/schedules.ts) · [Firefly III recurrence updates](https://github.com/firefly-iii/firefly-iii/blob/main/app/Services/Internal/Update/RecurrenceUpdateService.php)

**Show private reflections for a chosen growth goal.** Filter the journal entries already loaded for a student. Show exact dated notes and authored next steps for one saved goal. Opening a reflection uses the existing editor and preserves its version. Pausing the journal or changing an entry refreshes the visible history. The weekly overview, provider access and reminders keep their original consent. [Ediurnum](https://github.com/ZZELAV/ediurnum) · [Nightlio](https://github.com/shirsakm/nightlio)

**Reschedule a verified test appointment with its original receipt.** Show the existing time and candidate time before confirming the change. The isolated provider receives one update, and a separate read verifies the same appointment and exact new interval. While the result is uncertain, show the original confirmation and both held times. Recover through the original receipt. Easy!Appointments 1.6.1 can notify and sync after an update, so the provider test uses a private internal network and synthetic customers. [Easy!Appointments 1.6.1 update controller](https://github.com/alextselegidis/easyappointments/blob/1.6.1/application/controllers/api/v1/Appointments_api_v1.php) · [Cal.com starter](https://github.com/calcom/developer-starter-kit)

**Use a public Eventbrite listing as calendar evidence.** Start with one explicitly requested, unsigned event listing and its structured title and exact times. Record when Oron checked the page and let the student choose a display time zone. Ambiguous, cancelled and incomplete results stay out of the calendar review. The original page is discarded after extraction. The selected event enters the existing review and Google approval through a short-lived capture ticket. [Extruct](https://github.com/scrapinghub/extruct) · [JSON-LD Extractor](https://github.com/akamai-consulting/jsonld-extractor) · [Schema.org Event](https://schema.org/Event)

**Review an extracted event for the student's own Google Calendar.** Carry a current, complete event review into the existing private primary-calendar write flow. Keep a short-lived witness for the selected source revision and derive an opaque provider ID from the exact approved event and source. Recheck the witness before the write. Once Google may have received it, check the provider receipt independently. Nextcloud Calendar lets the user choose an import destination. Google's open-source sample creates a structured event in the primary calendar. Oron adds a same-account approval and source check before that write. [Nextcloud Calendar import settings](https://github.com/nextcloud/calendar/blob/main/src/components/AppNavigation/Settings.vue) · [Google Calendar sample](https://github.com/googleworkspace/apps-script-samples/blob/main/advanced/calendar.gs) · [Calendar events insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert)

**Offer a smaller next step after a student asks for support.** In the private workspace, an active recurring goal can offer support after the student says they missed its step or asks to make it smaller. Use the student's chosen tone. Keep that response in the current view. An actual change to the step uses the existing editable and confirmed goal revision. Tududi distinguishes unjudged and pending periods from failures. The GOV.UK check-answers pattern keeps edits in a review flow. Oron uses both ideas without recording a failure from the support request. [Tududi habit lifecycle](https://github.com/chrisvel/tududi/blob/main/docs/21-habits.md) · [GOV.UK check answers](https://design-system.service.gov.uk/patterns/check-answers/)

**Forecast manually entered subscriptions separately from spending.** A student reviews the name, billed amount, currency, starting billing date and monthly or yearly cadence. A schedule only forecasts upcoming costs for the chosen month. Keep currency totals separate and calculate with integer minor units. An edit or stop changes future estimates. Actual Budget calculates occurrences from schedule definitions, and Firefly III updates a recurrence as its own resource. Oron keeps these schedules separate from ledger entries and from the bank connection. [Actual Budget schedule source](https://github.com/actualbudget/actual/blob/master/packages/loot-core/src/shared/schedules.ts) · [Firefly III recurrence update](https://github.com/firefly-iii/firefly-iii/blob/main/app/Services/Internal/Update/RecurrenceUpdateService.php)

**Control a watch by replying to its Telegram alert.** Use the native reply to identify the watch and a short typed command to select the action. Require the current private bot and chat, signed student and successful alert receipt. Use the same watch state transitions as the workspace. A stale or ambiguous receipt asks the student to use the workspace. Python-telegram-bot keeps the native reply field and Home Assistant passes the replied-to message ID into its event handler. Oron verifies the ID against its own delivery receipt before changing state. [Telegram Bot API](https://core.telegram.org/bots/api#message) · [python-telegram-bot Message source](https://github.com/python-telegram-bot/python-telegram-bot/blob/master/src/telegram/_message.py) · [Home Assistant reply event test](https://github.com/home-assistant/core/blob/dev/tests/components/telegram_bot/test_telegram_bot.py)

**Turn one journal next step into a private reminder.** The student deliberately selects a saved next step and approves one editable title and reminder time. Bind the review to the exact entry and current journal consent. Keep the resulting workspace copy out of Telegram. The student can dismiss that separate reminder in the workspace. Joplin’s explicit command creates a to-do from supplied text, and Logseq attaches task state to the selected block. Oron keeps the original journal entry in place and makes a separate scoped reminder only after confirmation. [Joplin new to-do command](https://github.com/laurent22/joplin/blob/dev/packages/app-desktop/gui/WindowCommandsAndDialogs/commands/newTodo.ts) · [Logseq task documentation](https://github.com/logseq/docs/blob/master/pages/Tasks.md)

**Review a private reminder from an official venue listing.** A deliberate read of the Vortex Jazz Club calendar shows eligible upcoming listings. The student selects one and chooses a future reminder date and time in London. On confirmation, check the exact listing again before saving to the student's workspace. The published calendar start may be doors. The TfL Journey Planner opens separately. Nextcloud distinguishes absolute alarm times from event-relative offsets, while Home Assistant can trigger from a calendar event start. Oron uses an absolute time explicitly chosen by the student and the existing private one-off reminder. [Nextcloud Calendar settings](https://github.com/nextcloud/calendar/blob/main/src/components/AppNavigation/Settings.vue) · [Home Assistant calendar trigger](https://github.com/home-assistant/core/blob/dev/homeassistant/components/calendar/trigger.py) · [TfL Journey Planner](https://tfl.gov.uk/plan-a-journey/)

**Read one connected Calendar day in private Telegram.** An explicit request names today or tomorrow and shows the exact local date and time zone in a short-lived review. The linked student approves sending event titles and times to that chat once. Bind the approval to the current read-only Google connection and private Telegram link. Check them again before sending, and keep the existing workspace brief available on its own command. The Google sample caps its event list, and Home Assistant uses a calendar adapter to project entries for a shared interface. Oron reuses its existing signed day reader and private chat delivery. [Google Calendar sample](https://github.com/googleworkspace/python-samples/blob/main/calendar/quickstart/quickstart.py) · [Home Assistant calendar adapter](https://github.com/home-assistant/core/blob/dev/homeassistant/components/google/calendar.py) · [Calendar events list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list)

**Let the assignee relinquish a shared task.** The joined assignee can return an open task to the unassigned pool and stay in the group. Bind the action to the signed actor and current board revision. The next owner still accepts through the existing offer flow. Wekan removes a specific assignee from a card, and Kanboard resolves self-assignment from the signed-in user. Oron uses the same signed identity for withdrawing accepted ownership. [Wekan card model](https://github.com/wekan/wekan/blob/main/models/cards.js#L3538-L3544) · [Kanboard task controller](https://github.com/kanboard/kanboard/blob/main/app/Controller/TaskModificationController.php#L40-L51)

**Set up a recurring public topic from private Telegram.** An explicit topic-watch request opens the existing short-lived review for the linked student. Show the exact topic, cadence, cutoff and destination before confirmation. Require a directly typed confirmation in the same linked private chat. grammY waits for subsequent Telegram updates inside a conversation, and Telegraf advances through registered wizard steps. Oron joins the existing sealed watch review at the Telegram command boundary and uses the same scheduled search and delivery lifecycle as a browser-created watch. [grammY conversations](https://github.com/grammyjs/conversations/blob/main/README.md) · [Telegraf wizard source](https://github.com/telegraf/telegraf/blob/v4/src/scenes/wizard/index.ts)

**Run recurring student topic searches on a separate scheduler request.** A reviewed student watch stores its exact public topic and selected delivery settings. Its due time and fenced claim serve as the durable work record. Add an opt-in poll to the existing Railway service and authenticate the distinct route with the current path-bound scheduler credential. Bound each search below the observed proxy limit. Keep durable claim recovery and private delivery decisions in the Site. Graphile Worker and pg-boss illustrate durable claims, recovery and drain behavior. [Graphile Worker failure handling](https://worker.graphile.org/docs/error-handling) · [pg-boss](https://github.com/timgit/pg-boss)

**Discover a public source before reviewing a watch.** Accept a deliberately submitted public topic from an enrolled student. Reuse the bounded public search adapter and the shared search quota. Show cited public leads, keeping watch eligibility with the existing exact page policy. Search results introduce a source choice. The student still reviews the page, frequency and destination before saving. SearXNG exposes separate search parameters, and changedetection.io registers an exact chosen URL. The two existing Oron workflows can be joined at that same boundary. [SearXNG Search API](https://github.com/searxng/searxng/blob/master/docs/dev/search_api.rst) · [changedetection.io API](https://github.com/dgtlmoon/changedetection.io/blob/master/docs/api-spec.yaml)

**Choose the budget month independently of entries.** Let a student select a calendar month before logging any expenses. The existing spending comparison uses the selected currency, separates recorded and estimated expenses, and includes money the student chooses to set aside. These inputs belong to the current comparison. Actual Budget separates month navigation from its budget rows, and Firefly III explicitly queries a chosen period and currency. Oron can reuse its private manual ledger and select the period in the browser. [Actual Budget month picker](https://github.com/actualbudget/actual/blob/master/packages/desktop-client/src/components/budget/MonthPicker.tsx) · [Firefly III budget controller](https://github.com/firefly-iii/firefly-iii/blob/main/app/Http/Controllers/Json/BudgetController.php)

Updated 28 November 2026. These decisions apply to the [student product plan](student-plan/PRD.md). Current release evidence and remaining gates are in the [status register](status.md).

**Personal Calendar review from an agreed group plan.** Start from the exact current plan and group revision after all current members accept. Use the existing one-event Google review, separate same-account consent, and independent readback. The resulting event is a private copy for the requesting student. Bind the write claim to current membership and agreement, and keep the provider event ID stable for re-review of the same plan. Cal.com's Google adapter builds an attendee list for shared bookings. Google's Calendar quickstart shows the independent read flow. Oron uses its existing one-event review to retain explicit approval for the private copy. [Google event creation](https://developers.google.com/workspace/calendar/api/guides/create-events) · [Cal.com Google adapter](https://github.com/calcom/cal.com/blob/main/packages/app-store/googlecalendar/lib/CalendarService.ts) · [Google Calendar quickstart source](https://github.com/googleworkspace/python-samples/blob/main/calendar/quickstart/quickstart.py)

**Provider-side student Inbox search.** Keep the recent exact-subject feature. A separately requested search sends the typed query to Gmail with the current read-only content grant. Restrict results to Inbox and verify display headers with the matching metadata grant. Bind pagination to the student, query and both grants. Identify checked header results as Gmail-provided matches and display their check time. Avoid automatic body reads or model requests. The official samples use list, cursor and individual reads. Oron applies its independent grant and Inbox checks to that sequence. [Gmail listing guide](https://developers.google.com/workspace/gmail/api/guides/list-messages) · [Google Workspace sample](https://github.com/googleworkspace/apps-script-samples/blob/main/advanced/gmail.gs)

**Grounded summary of one selected Gmail message.** Add a distinct model request after a student opens the body. A short-lived encrypted receipt binds the exact displayed text and header to the selection, current workspace and both Gmail grants. Recheck before model transfer and before returning a result. Configure this model separately. Send only the selected plain text, disable Responses storage, and keep summaries ephemeral. Thunderbird LLM Composer combines mail reading with a compose-time summary action. Oron limits generation to the one displayed message and requires separate consent. [Thunderbird LLM Composer](https://github.com/TNG/tb-llm-composer) · [Google Workspace data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy)

**Explicit Gmail message content read.** Retain the existing Gmail metadata connection. Add separately enrolled read-only content consent for the same Google identity and one deliberate Inbox selection. Oron enforces the selected-message limit because Google's content grant is broader. A bounded reader displays literal decoded text. Reading leaves attachments, models, drafts and durable storage outside the flow. [Gmail response formats](https://developers.google.com/workspace/gmail/api/reference/rest/v1/Format) · [Gmail OAuth scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)

**Assisted student inbox replies.** Offer an explicitly requested suggestion from the student's own instructions and optional context. Reuse the existing private reply editor and exact save review. The selected Gmail header stays inside Oron, and the model request contains only supplied text. A separately configured model bounds the feature. Thunderbird extensions demonstrate an editable draft from a short prompt and a separate send action. Oron keeps assisted composition within its private draft flow. [Thunderbird LLM Composer](https://github.com/TNG/tb-llm-composer) · [Thunderbird Auto Reply AI](https://github.com/ruverav/thunderbird-auto-reply)

**A Calendar-aware private day brief.** Compose workspace and connected Calendar evidence in one explicitly requested web brief. Reuse the current read-only Google grant and expose source status, check time and incomplete pages. Load workspace records when Google cannot be read. Existing local-only entry points and scheduled Telegram delivery retain their own consent boundaries. The Home Assistant calendar card uses explicit source selection, and Google's list contract identifies an incomplete page through `nextPageToken`. [Home Assistant calendar card](https://github.com/home-assistant/home-assistant.io/blob/current/source/_dashboards/calendar.markdown) · [Google Calendar pagination](https://developers.google.com/workspace/calendar/api/guides/pagination)

**Private student Gmail reply drafts.** Add a separate draft handler to the existing signed Inbox API. Use a purpose-bound selection for one current Gmail header. Save reviewed reply text under the existing private workspace encryption and exact Gmail connection. Before confirmation, store only a review revision in D1. Reuse the current read-only grant and show the sender and subject as source evidence. Save and copy are distinct, deliberate actions. Gmail drafts use a provider mailbox write and distinct scopes. Thunderbird’s explicit save-as-draft lifecycle is the reference for retaining a draft independently of sending. [Gmail drafts](https://developers.google.com/workspace/gmail/api/guides/drafts) · [Thunderbird composition](https://searchfox.org/comm-central/source/mail/components/compose/content/MsgComposeCommands.js#2251)

**Separate student commitment deadline and follow-up.** Store an independent reviewed deadline and an optional in-workspace follow-up in the existing encrypted commitment row. The one-time occurrence serves the follow-up only when one was chosen. A deadline without a follow-up stays visible in the commitment and creates no queued reminder. Existing saved commitments without separate timing metadata retain their combined deadline and reminder. Review and revision fences still govern saving, editing, completion and forgetting. Use exact dates, times and named zones for both. [Vikunja task and reminder model](https://github.com/go-vikunja/vikunja/blob/main/pkg/models/tasks.go)

**Private provider transport on Workerd.** Use manual redirect handling on fixed Plaid Sandbox, OpenAI transcription and sandbox booking endpoints. Reject redirects before interpreting their bodies. A redirected read, bridge handshake or transcription gives no verified result. When an attempted mutation may have reached a provider, retain its unknown outcome and require the existing reconciliation before another action. Keep every provider credential scoped to its configured origin. Test the compiled app with fake credentials and isolated provider transports. [Cloudflare Workers request contract](https://developers.cloudflare.com/workers/runtime-apis/request/#properties) · [Plaid Items API](https://plaid.com/docs/api/items/) · [Easy!Appointments REST API](https://easyappointments.org/documentation/rest-api/)

**Student Google transport on Workerd.** Use the runtime's manual redirect mode for the exact Google token, calendar, Gmail and Contacts endpoints. Refuse redirected responses before parsing or using their body. A redirected read or token exchange is unavailable. An attempted calendar write with an unusable response remains uncertain until a separate read-only connection verifies the exact reviewed event. Keep OAuth projects, grants, scopes and recovery rules distinct. The pinned JOSE client already refuses redirects and requires HTTP 200 for keys. Exercise the compiled app with synthetic OAuth identities and provider responses before release. [Cloudflare Workers request contract](https://developers.cloudflare.com/workers/runtime-apis/request/#properties) · [Google OAuth web-server flow](https://developers.google.com/identity/protocols/oauth2/web-server) · [Google Auth Node client](https://github.com/googleapis/google-auth-library-nodejs)

**Public reader transport on Workerd.** Apply the TfL redirect decision to existing scheduled news, concert, football, finance and retail readers, then to public travel and shopping lookups. Fetch one approved host with manual redirect handling and reject every redirect before decoding the body. Retain each reader’s existing status, identity, timeout and size checks. A failed observation must preserve the last verified baseline and cannot create an alert. Scheduled catch-up, source identity and the user’s reviewed action contract stay with their existing modules. Node-level response fixtures cover parsing and failure states. Compile and run the app on Workerd to verify transport. [Cloudflare Workers Request documentation](https://developers.cloudflare.com/workers/runtime-apis/request/#properties)

**On-demand student Tube status.** Reuse Oron's exact-line validator, freshness policy and shared TfL rate and lease controls. A separately enrolled student chooses one line and requests one status check. The workspace shows the observation time and official source. The status response adds no watch, alert or saved result. The open-source Lattice Grid demo illustrates current-status displays and source citations. A user-initiated read fits this student workflow and avoids opening a continuous polling stream. [TfL Open Data](https://tfl.gov.uk/info-for/open-data-users) · [Lattice Grid TfL example](https://github.com/toclocoinc/lattice-grid-demo-tfl)

**TfL redirect handling on Workerd.** A minimal compiled runtime probe showed that Workerd raises a TypeError before making a request when fetch uses redirect mode `error`. Use `manual` in the shared TfL reader and continue rejecting non-success status codes. Apply the same correction to the existing student timetable transport for its two fixed public endpoints. Both paths reject redirects and preserve the existing source validation. The scheduled path retains its existing baseline and delivery policies. [Cloudflare Workers Request documentation](https://developers.cloudflare.com/workers/runtime-apis/request/#properties)

**Pasted calendar notices.** For pasted class notices or chat excerpts, use the existing private plain-text extraction and one-event calendar review. Send text to OpenAI only after the student chooses Extract. Keep the original visible during review and use a generic filename. Ambiguous or conflicting event details require correction. Editing the source withdraws the original review before reopening the editor. A server response reporting lost access clears the private source and draft. The student explicitly downloads one calendar file and chooses where to import it. [Chrono strict date parsing](https://github.com/wanasit/chrono) · [Nextcloud Calendar import](https://docs.nextcloud.com/server/stable/user_manual/en/groupware/calendar.html)

**Workbook assessment reminders.** The assessment reminder importer reads the same bounded workbook format using a distinct inspection purpose. Inspect visible Title and Due or Deadline values, and require a deliberate row selection and a reviewed future date, clock time and named timezone for every reminder. A missing clock or ambiguous local time needs correction. Save up to ten private reminders in one guarded database statement or save none. Check the existing workspace cap and retain one content-free receipt per student. Encrypted source evidence stays with each saved reminder. The full workbook and unused cells are excluded from storage and external calls. [Vikunja import](https://vikunja.io/help/import-and-export/) · [Nextcloud Calendar import](https://docs.nextcloud.com/server/stable/user_manual/en/groupware/calendar.html)

**Student shoe price comparison.** For the private student UK basketball shoe lookup, use one explicit request and the existing public SwiSh men’s performance collection. Examine at most the first 32 products and 40 variants each, then recheck up to two exact matches. Verify current GB context, GBP item price, size, stock and the canonical publisher variant link. The item budget uses the reviewed strict or inclusive comparison. Delivery and total cost remain unverified until the merchant shows a quote. Only fixed catalogue queries and public variant IDs go to the publisher. A variant ID may reveal its size. Oron stores no query or result. Keep the retailer handoff and price-watch activation separate. [SwiSh collection](https://swishbasketball.co.uk/collections/mens-basketball-performance) · [Shopify collection documentation](https://shopify.dev/docs/api/storefront/latest/queries/collection) · [Saleor storefront guidelines](https://docs.saleor.io/developer/storefront/guidelines)

**Reviewed public post read in the student workspace.** An independently enrolled student explicitly reviews one normalized public post URL and optional question for Instagram, Facebook, X or YouTube. Approval delegates one read to Oron's existing reader. Samples and transcription stay bounded. Show post text, sampled visuals and speech as separate pieces of evidence only when each is available. The browser holds the sealed review token. Oron stores only an opaque ID, phase and expiry, and retains no fetched media or generated summary for this action. A newer review, cancellation or revoked access fences subsequent processing and blocks a stale result. [YouTube metadata](https://developers.google.com/youtube/data/reference/rest/v3/videos/list) · [YouTube caption permissions](https://developers.google.com/youtube/data/reference/rest/v3/captions/list) · [yt-dlp source coverage](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md)

**Private recap from selected notes.** Build a private recap only from one to ten deliberately selected, exact saved note revisions. Use the student's own wording and report its title, source and date. Revalidate all selected revisions and the current student grant at a common database read before returning anything. The student may edit and copy the draft. Oron makes no model request and stores no draft. Clear draft and selected evidence on refresh or on leaving the tab. A change, forgotten note or access revocation invalidates a stale recap request. [Open WebUI memory management](https://docs.openwebui.com/features/chat-conversations/memory/) · [Mem0 scoped recall](https://docs.mem0.ai/platform/quickstart)

**Reviewed daily student agenda.** Let each student explicitly review one recurring Today or Tomorrow agenda using a named local time and their existing verified private Telegram chat. Send only the date and counts of individually opted-in study goals and plain reminders. Keep titles, imported and connected sources, commitments and bills in the workspace. Share the existing signed scheduler budget and enforce one agenda per local delivery date. Recheck the grant, binding, quiet hours and eligible sources at send time. Keep a dated workspace receipt for an empty day, failure or an uncertain response. Exact confirmation and stop can be safely retried. [Zulip digest implementation](https://github.com/zulip/zulip/blob/main/zerver/lib/digest.py) · [APScheduler DST behavior](https://apscheduler.readthedocs.io/en/3.x/modules/triggers/cron.html#daylight-saving-time-behavior)

**Reviewed Excel event.** Inspect a bounded standard .xlsx workbook in Oron. Show only visible rows with literal Title, Start and End columns and the exact worksheet and original row. Require a deliberate row choice and a second approval for the calendar file. Keep the input workbook out of storage and model requests. Preserve provenance through correction. Time fields use literal ISO values and a named time zone or explicit offset. Ambiguous local times need correction. Native Excel serial dates and formulas are outside this first slice. Existing CSV, PDF and image extraction preserves its own separate consent. [zip.js](https://github.com/gildas-lormeau/zip.js) · [Saxes](https://github.com/lddubeau/saxes) · [Excel date representation](https://openpyxl.readthedocs.io/en/stable/datetime.html)

**Check source now.** The student can explicitly read one active watch source. A cached status refresh remains available and performs no provider read. Use the existing source checks and a version-bound, per-watch request receipt. Coalesce an ordinary deadline that passes during the read; keep the next nominal check otherwise. Preserve the last verified baseline and any prior pending delivery on failures. An exact retry does not repeat the read. Leave notification delivery to the signed scheduler and existing destination and quiet-hour rules. [Miniflux scoped feed refresh](https://github.com/miniflux/v2/blob/main/internal/reader/handler/handler.go) · [changedetection.io single watch](https://github.com/dgtlmoon/changedetection.io/blob/master/changedetectionio/api/Watch.py)

**Student appointment sandbox.** Require separately enrolled student access and a dedicated loopback sandbox. Bind each grant to its own synthetic attendee. Review the precise UTC start, end, staff, service, terms and zero price. Atomically claim the staff interval before POST. Preserve the claim when an acknowledgement is uncertain, and reconcile by verifying the exact nonce, provider record and attendee. Never repeat an uncertain provider write. [Easy!Appointments REST write](https://github.com/alextselegidis/easyappointments/blob/1.6.1/application/controllers/api/v1/Appointments_api_v1.php#L194-L215) · [Provider model](https://github.com/alextselegidis/easyappointments/blob/1.6.1/application/models/Appointments_model.php#L49-L161)

**Venue listing alerts.** Review one exact public event calendar, the optional private title phrase, and the check interval and destination. Use stable venue event IDs and keep the first successful read silent. Revalidate a held event against its current listing before delivery. Keep the venue’s calendar-listed London time and link to the event site for stage time, admission and current ticket information. [Vortex events](https://www.vortexjazz.co.uk/events/) · [icalendar events](https://icalendar.readthedocs.io/en/stable/reference/api/icalendar.cal.event.html)

**Recurring goal achievement.** Explicitly review the exact active recurring goal before recording achievement. Record the server completion timestamp and disable future and held check-ins. Preserve the latest checked occurrence and provider receipt. Ordinary check-in and stop retain their separate meaning. [Todoist recurring completion](https://www.todoist.com/help/todoist/features/complete-a-task-with-a-recurring-date-dmI6SVqdP) · [Vikunja task model](https://github.com/go-vikunja/vikunja/blob/main/pkg/models/tasks.go)

**Journal edit focus.** Move to the reflection field during the explicit edit action. A deferred focus change can steal the focus from a subsequent field click. A signed browser probe verifies both the input and the saved journal entry.

**Achievement confirmation focus.** Move focus after the terminal state renders and the pending control completes. Preserve a deliberate focus change made while the request is pending.

**Private growth next steps.** Let the writer add an optional small next step to a private reflection with an exact named goal. Keep it with the encrypted entry and in the student's private export. The enabled weekly overview shows the newest dated step per goal with its exact source. Older editors preserve an omitted same-goal step, while changing the goal requires a fresh step. [Daily You tags](https://github.com/Demizo/Daily_You/releases) · [Loop habit questions](https://github.com/iSoron/uhabits/discussions/689)

**Private saved-contact lookup.** Keep Contacts in its own student Google OAuth project and token namespace. A student deliberately requests one saved display name after reviewing their linked account. Warm the provider search cache without the name and check the current permission before the query and before returning results. Preserve duplicate or Unicode display names. Return saved email addresses only on request. Names and results are not persisted. [Google People API](https://developers.google.com/people/v1/contacts#search_the_users_contacts) · [Nextcloud address-books](https://docs.nextcloud.com/server/stable/admin_manual/groupware/contacts.html)

**Public issuer filing evidence.** Use separate student enrollment and the existing pinned SEC issuer identities. Send only a selected issuer to the public source and admit default reads through one rate gate with backoff. Show the official filed date and source link. The submission clock has shifted for the same filing over time, so exact acceptance details are available on the official filing index. Without a configured operator contact, offer the official issuer page. [SEC developer guidance](https://www.sec.gov/about/webmaster-frequently-asked-questions#developers) · [Apple filing index](https://www.sec.gov/Archives/edgar/data/320193/000032019326000020/0000320193-26-000020-index.htm) · [EdgarTools reproduction](https://github.com/dgunning/edgartools/issues/1501)

**Reviewed SEC filing watches.** Confirm exact issuer, interval and destination after both enrollments. Treat the first verified read as a silent baseline. Watch up to 50 matching filings and retain up to 200 accession IDs; older records below the cutoff can be missed. Invalidate queued notifications when the current source permission or configured operator contact changes. Display the filed date and official filing link separately from the time Oron observed it. [SEC submissions API](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)

**Explicit group meeting preferences.** A joined member can share, replace or withdraw one meeting format on their current board. Current membership and the exact board revision fence every change. A new membership starts without a preference. Time agreement and Calendar export still depend on the current votes. [Rallly](https://github.com/lukevella/rallly/releases/tag/v4.16.0) · [Nextcloud Polls](https://github.com/nextcloud/polls)

**Grounded commitment drafts.** Keep literal task and person evidence in reviewed fields. Resolve a relative day against the exact asserted time zone. Preserve an exact clock time and ask the student to resolve the zone and local date when ambiguous. Replay a hand-labelled transcript corpus through both extraction and signed review. Record real transcription and document extraction separately. [dateparser](https://github.com/scrapinghub/dateparser/blob/master/docs/settings.rst) · [spaCy Scorer](https://spacy.io/api/scorer)

**Private follow-up from Gmail.** A separately enrolled student can select one Inbox header and review a personal task and due time. Check the exact source and current authorization on save. General responses only need the source indicator. Verify current Gmail authorization to show the original header. Corrections preserve the source and exact save acknowledgement. Forgetting retires the source. [Gmail add to Tasks](https://support.google.com/tasks/answer/13486720) · [Gmail metadata request](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get)

**Private growth reflections.** The active plan continues with the owner’s Apple Watch deferral. Let the student optionally enter a literal goal on each private journal entry. The consented weekly view links the exact dated reflections, including unrated entries. Edits, export and entry removal follow the existing private journal lifecycle. [Daily You](https://github.com/demizo/daily_you) · [Loop Habit Tracker](https://github.com/iSoron/uhabits)

**Reviewed student watch schedules.** Confirm exact changes to cadence or end date on the current watch revision. Keep the existing source, destination, evidence and next check. Preserve idle, paused and snoozed state. The same confirmed receipt can acknowledge a retry. Preserve the delivery evidence for an already submitted notification on its own attempt. [changedetection.io scheduling](https://changedetection.io/docs/api_v1/) · [urlwatch jobs](https://urlwatch.readthedocs.io/en/latest/jobs.html)

**Direct Tube timetables.** Verify exact named stations, line, direction, destination interval and ordinary England and Wales service date before presenting published times. Use a separate default-off student enrollment. The explicit lookup sends the public station and line IDs, and retains no journey selection or provider result. Official TfL Journey Planner covers the wider network and dated service changes. [TfL Unified API](https://api.tfl.gov.uk/) · [GOV.UK bank holidays](https://www.gov.uk/bank-holidays)

**Student bills.** Review a one-time due time and separate reminder from the exact revision of one manually entered expense. An edit or forget invalidates its schedule. The shared student delivery loop retains a receipt for an already submitted request. Optional private Telegram uses a generic message and no spending details. [Actual Budget](https://actualbudget.org/docs/schedules/) · [GnuCash](https://code.gnucash.org/docs/C/gnucash-manual/sched-editor.html)

**Group proposal responses.** Joined members can accept, say they are unavailable or clear their own response. Keep an aggregate unavailable count and never collect a reason. A different time needs fresh acceptance and unanimous acceptance still gates export. Only the latest eligible response can trigger a generic alert to a current opted-in recipient. Older queued responses without a current-response ID remain visible in the board history and cannot send. Group preview remains off by default. [Rallly](https://github.com/lukevella/rallly/releases/tag/v4.16.0) · [iCalendar participation states](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.2.12)

**Watch end dates.** Keep the optional inclusive local date and named time zone in the review. Freeze its exact next-day boundary on confirmation. Checks, queued alerts, retries and new sends are ineligible at that boundary. Keep prior verified source history and truthful receipts for already submitted requests. Derive expiry on read or scheduling, free the open slot and keep old saved rows without deadlines compatible. [APScheduler date-bounded scheduling](https://github.com/agronholm/apscheduler/blob/3.x/src/apscheduler/triggers/cron/__init__.py)

**Saved private commitments.** Keep the same record ID through an exact reviewed correction. Treat completion and dismissal as distinct. Forgetting requires a separate exact review and clears the record's private payload and any matching pending draft. A content-free receipt supports a lost-response retry. Exact prior acknowledgements remain available while the matching receipt and grant generation exist. The review expiry only gates an action that has yet to run. Old previews remain fenced by the revision, the student grant and the identity of the original record. Apply these actions in the private web workspace. [Nextcloud Tasks](https://github.com/nextcloud/tasks#features) · [iCalendar completed property](https://datatracker.ietf.org/doc/html/rfc5545#section-3.8.2.1)

**Student watch snoozes.** Present the last verified observation, last failure and due time separately. An explicit 24-hour or seven-day snooze cancels held notifications. The first successful read after it ends saves a fresh baseline quietly. Use the existing revision, enrollment and destination checks before any send. [changedetection.io watch model](https://github.com/dgtlmoon/changedetection.io/blob/master/changedetectionio/model/Watch.py)

**One recurring check-in deferral.** The student can defer the exact current occurrence by 30 minutes once from the web or by replying to that occurrence in their verified private Telegram chat. This preserves cadence and leaves progress unrecorded. Respect quiet hours and discard an obsolete deferred retry when the next regular occurrence arrives. [dateutil recurrence implementation](https://github.com/dateutil/dateutil/blob/master/src/dateutil/rrule.py)

**Weekly wellbeing evidence.** Each rated date contributes one day of coverage. All its rated entry IDs support the report. Show those entries only in the private journal while the overview is enabled, including weeks with sparse ratings. Turning off the report hides the derived view and preserves the journal. [Daily You](https://github.com/demizo/daily_you) · [DailyMood](https://github.com/ThoHi/DailyMood)

**Scheduled source reads.** The signed scheduler shares a 12-second read budget across one automatic provider wave. Keep manual source refresh behavior. Await started operations and preserve the source revision and cursor rules through deadline, authorization changes and database overload. A confirmed 401 keeps its authorization meaning if the error body cannot finish. An unreadable 403 lacks the evidence needed to change access. A nested transient failure cannot override a confirmed permission failure.

**Private student grocery handoff.** A student individually consents to read fixed public product IDs and reviews only their own exact packs, quantities, current GBP cost and entered cap. Consume the review once after the user clicks. Revalidate provider state and access before returning the official merchant link. A changed offer needs another review and action.

**Named commitments, budget and current deals.** Keep the optional person as literal reviewed text with the exact task and deadline. A private web commitment stays out of Telegram. A student can explicitly include Google Calendar in the web brief for the selected date and see the read timestamp. Keep budget set-asides local to the selected month and currency. A delayed price notification requires a current verified quote for the exact variant. Advancing failed retail retry deadlines preserves other students' watch slots.

**Private coaching and Inbox.** Offer supportive replies only for the currently verified Telegram occurrence, respecting quiet hours and preserving the goal on partial progress. Require exact one-time confirmation before opening an external public social link in a student chat. Apply a separately authorized Gmail metadata connector to one bounded Inbox page and run exact subject matching locally. Revocation clears outstanding student reviews and credentials.

**Shared tasks, calls and social evidence.** Require the invited joined member’s acceptance before assigning a new task. Only the accepted owner can complete it, and an open assignment is cleared on membership withdrawal. Phone handoffs open only the exact reviewed tel URI on an explicit click. For title-only public media, report the exact available metadata and bypass the synthesis model.

**Student Calendar write and status watches.** Keep the Google read client, write client, and owner connector separate. Use one short-lived online token for an exact reviewed private event and verify the result with the student's read connection. Student public YouTube and TfL watches share the existing consent and scheduler. Compare reported line status at the reviewed interval. A silent first check establishes the baseline.

**Grocery and budgeting.** Pin exact packs and quantities and recheck availability, price and budget before the user opens a reviewed merchant basket. The merchant handles delivery, final total and payment. Keep the monthly comparison in the browser, with a currency choice and separate estimates and recorded expenses.

**Student voice and check-ins.** A student's explicit command authorizes one voice note for ten minutes. Media goes to OpenAI for transcription after that consent. The workspace keeps the reviewed reminder and bounded replay metadata. Keep names editable without changing the date or time. Recurring goal revisions require a fresh preview. A skip preserves the cadence and leaves completion unchanged.

**Student Loans Company and rides.** Verify the official primary publisher and date for SLC news. Current coverage checks the three most recent stories and distinguishes revisions from publications. Keep reviewed ride drafts private in the existing conversation. For recognized station markers or explicit pins, share the reviewed route when the rider opens Uber. For text-only locations, open Uber for manual entry.

**Student calendar files.** Accept or remove calendar data only after showing the selected events or exact current snapshot. File review is private and has no Google credentials. Student attachment extraction passes the chosen file to the configured model and leaves no file body in Oron's persistent storage. A live student Google connector needs separate OAuth consent and provider identity. Use a separate Google Cloud project to isolate provider revocation from the owner connection.

**Restaurant sandbox.** Use a disposable provider with seeded tables and no external mail or payment. The reviewed action sends once. A lost response triggers only exact provider readback. A confirmed row includes the same date, time, party and assigned table as the approval. This evidence is scoped to the test restaurant.

**Student day and memory.** Generate brief entries from the student's own scoped reminders and study goals. Expose when a student calendar is unavailable. A one-time reminder keeps its own local date and timezone, and a saved reminder can be rescheduled after reviewing the change. Explicit memory review precedes any save. Corrections invalidate old drafts. Forgetting clears Oron's stored text and pending copies.

**Notification timing.** Each student's optional delivery zone applies only to quiet hours. The reminder's intended time retains its own timezone. Recheck settings and consent before sending. Batch public-page changes observed during quiet hours. Pause, stop and channel changes cancel pending watch alerts. Supported pages and checks are listed in Connection Setup.

**Student step data.** A student's reviewed export requires separate feature enrollment and their own in-app consent. Use a separate encrypted namespace and bind each review to that student's enrollment generation. An administrator revoking access blocks reads and writes while preserving the student's saved copy. The student's disconnect removes that copy. The optional recording-source check stays on the iPhone. Only the reviewed date and total fields cross into Oron, with the time zone, format and export time.

**Private student check-ins.** Enrollment grants access to a private workspace. Linking Telegram requires a separate, short-lived bot invitation and confirmation of the returned private account in that workspace. Each goal starts with workspace delivery and has its own Telegram switch. Bind a scheduled occurrence and every reply control to the exact goal, recipient and current link. Save the signed scheduler identity privately with the delivery receipt. Recheck permissions before sending. If Telegram may have accepted a request, do not send the same occurrence again.

**Venue monitoring.** Use the official event listing and the venue’s stable event identifier to recognize a reschedule. A missing listing alone cannot establish cancellation. Show the listed local start and the event page. Ticket availability and prices require separate evidence.

- **Pilot ownership.** Use separate test identities and private stores when participating students are unavailable. Recheck isolation and user experience with consenting students before calling the pilot validated.
- **Scheduled delivery.** Use the owner’s time zone and chosen quiet hours. Persist a baseline when confirming a watch, claim each notification before sending, and show ambiguous provider outcomes. A process wake, a provider receipt and a recipient reading an alert are different observations.
- **Research and shopping.** Identify the publisher, date and original result. Bind price, currency, size, stock and fees to the exact product variant and region. Show missing evidence and preserve the previous baseline when a direct source fails.
- **Private commitments.** Show ambiguities in person, time, destination or source before saving. A student can choose a specific saved contact or keep the name they typed. Each external write has an exact reviewed payload. A confirmed refund request or cancellation email leaves the merchant’s outcome open.
- **Health.** The iPhone pilot uses system HealthKit permission and a foreground, user-selected interval. The website previews the file locally before the owner confirms an encrypted import. Specify missing days and the limits of interpretation. The first device target is a signed iPhone build using Xcode 26.6 on the existing Mac.
- **Money.** Keep UK bank testing in the provider’s sandbox. Scope connections to an owner and stop reads when authorization changes. Record source, currency, observation time and missing figures. Use research-only public market sources and distinguish an official reference rate from an executable price.
- **Group consent.** Only shared tasks and explicitly entered availability belong on the group board. A personal calendar download follows individual consent and agreement on the current plan. Membership or availability changes invalidate a stale plan.
- **Group pilot admission.** Use an explicit Sites account roster in addition to each group’s invitation. The open preview switch alone grants no board or API access. The self-service page displays one signed visitor’s own ID so they can opt in privately with the coordinator. Keep scopes and membership separate from personal integrations. On removal of a joined account, pause the board so past votes cannot silently become a new agreement among fewer people. For durable group revocation, remove the membership before readmitting that account to the pilot. Existing groups require a valid roster on deployment, and old invitations remain subject to their original expiry.
- **Release.** Preserve the existing private Site’s audience, account, connections and data. Keep GitHub CI, independent public or sandbox reads, physical-device tests, live release checks and feedback as separately verifiable outcomes.

Use the same synthetic weekly export to verify the iPhone encoder and the web import, including a daylight-saving boundary and missing readings. The installation checklist uses the owner’s free Apple Personal Team and a compatible Xcode version. The owner handles Apple sign-in, provisioning approval and step permission. Production acceptance requires a signed physical run. [Device checklist](../ios-health/README.md)

Request Google Contacts write access separately and show the name, email and destination before approval. Resolve missing provider receipts by looking up the approved operation. For a possible repeating bank charge, ask the owner before retrieving 90 days. Withhold patterns when the history is incomplete or stale. A separate reviewed action can create a private, generic reminder.

Student journal enrollment uses an explicit list of platform identities. Each student has a distinct encrypted namespace. Revoking access in Settings invalidates outstanding operations. Owner Google, bank, health and messaging routes retain their existing authorization. A journal save receipt contains a random record ID so retrying a lost response cannot duplicate an entry or restore one the student removed.

Keep manually entered money figures separate from bank data. Store amounts in integer minor units and show totals for each currency, separating estimated and recorded entries. Present the exact dated change for confirmation before adding, editing or forgetting an entry. The owner can recover a lost response without writing it twice.

## Cloud computer executor (27 November 2026)

Contracts are in [architecture.md](architecture.md), lifecycle and verification in [design.md](design.md).

- **Executor.** Real multi-step computer work runs in Oron's OpenAI API executor on a disposable cloud VM. Codex computer use, a local browser, the Browser Companion and model-provisioned resources are excluded. The existing Browser Companion and production model routing are unchanged.
- **Tools.** Three strict custom function tools (`create_sandbox_vm`, `run_computer_task`, `destroy_sandbox_vm`) wrap the Responses built-in `{type:"computer"}` loop. The model requests; code decides. [OpenAI computer use](https://developers.openai.com/api/docs/guides/tools-computer-use)
- **Separation.** Provider factory and driver, task policy, Responses loop and orchestrator are separate modules joined by contracts. A new provider is a new adapter and one registration.
- **Provider.** The first cloud adapter uses the official E2B Desktop SDK. It runs in a Node service because the SDK needs a current Node runtime and jobs outlive a Site request. Its key stays in that service. [E2B Desktop](https://github.com/e2b-dev/desktop)
- **Model.** `OPENAI_COMPUTER_MODEL` is explicit and separate. Absent means off.
- **Leases.** One new lease per job, deterministic lease ID, provider TTL, teardown in `finally` with its own timeout, visible cleanup failures, reconciliation after a crash.
- **Shopping scope.** Read-only discovery and hand-off links verified by the existing shopping reader. The owner-reviewed basket and payment boundary is unchanged.
- **Default.** Off. With the gate off, chat and shopping behave as before.

## Playwright computer reads (30 November 2026)

- Register Playwright alongside E2B at the executor composition root. A trusted browser runtime owns per-job browser allocation, enforced egress, provider-side expiry, and cleanup. The executor uses the existing provider and driver contracts. The Playwright adapter navigates to the same concrete link it inspected and reads the current page again after the operation.
- Keep the signed executor protocol compatible with PR 71. Store independent Shopping verification on the Site side in a separate owner-scoped receipt. Establish a product and price match from the ordinary Shopping reader. An executor observation or successful HTTP response by itself does not establish the match.
- Keep the existing feature gate and owner authentication. An explicit, eligible chat turn passes its stable turn identity to the existing computer API, and the resulting chat card uses owner-authenticated status, cancellation, and verification. The existing E2B adapter and hosting configuration retain their separate ownership.

- Use a pinned Playwright E2B template in the signed executor to give each job a new VM without introducing a separate public browser gateway. Explicit owner requests can read one approved HTTPS origin. Model observations on shopping jobs still require the independent product reader.

## 30 November · Read availability at an exact London Cycle Hire dock

Use the direct TfL BikePoint reader and its exact dock identifiers and timestamped operating state. PyBikes and CityBikes offer a common model across systems. TfL’s exact detail provides both the official identity and the property update time. Its parallel occupancy endpoint confirmed the same counts without the property update timestamp. [TfL Unified API](https://api.tfl.gov.uk/swagger/docs/v1) · [CityBikes and PyBikes](https://github.com/citybikes/pybikes)

Reuse the existing student TfL enrollment and shared bus read budget. Bind a selected dock to the current student and expiry. Show provider update time separately from check time. If the total exceeds bikes plus free spaces, use the provider’s reported counts. TfL documents this discrepancy for broken docks. A closed dock has a separate state. Save no place, dock or inventory data.

## 30 November · Include a bounded Gmail Inbox read in Your day

The brief displays up to three recent Inbox senders, subjects and received times after an explicit click. Reuse the existing metadata grant with an exact connection check before and after retrieval. Roundcube uses a distinct header-listing action and Nextcloud Mail offers a concise dashboard overview. Gmail’s Inbox listing supplies the latest IDs. The brief projects metadata through the existing verifier and keeps no saved copy. [Roundcube message listing](https://github.com/roundcube/roundcubemail/blob/master/program/actions/mail/list.php) · [Nextcloud Mail](https://github.com/nextcloud/mail/blob/main/CHANGELOG.md) · [Gmail message list](https://developers.google.com/workspace/gmail/api/guides/list-messages)

The private Inbox preview clears when the connection changes, the tab goes into the background or a previous page is restored. Calendar and local items keep their existing state. The same release changes an unreliable Telegram venue test to hold the slow page until the response is sent. It preserves the slow-page fallback checks and leaves the runtime grace time in place.

## 30 November · Bring a consented Telegram voice commitment into the private composer

A student can explicitly permit one voice note for OpenAI transcription. The short-lived permission state binds the encrypted transcript to the current student and exact private Telegram connection. Telegram states when a draft is ready. The student chooses to load the editable text in Your day before invoking the existing commitment review. The voice flow uses the separation of transcription and interpretation documented by Home Assistant. The existing commitment review keeps deadlines and follow-ups distinct, as in Vikunja’s Task and TaskReminder models. [Home Assistant Assist pipeline](https://github.com/home-assistant/developers.home-assistant/blob/master/docs/voice/pipelines/index.md) · [Vikunja tasks model](https://github.com/go-vikunja/vikunja/blob/main/pkg/models/tasks.go)

A signed no-store request reads only the current transcript. An existing draft or late result leaves the composer content intact. The explicit review remains the only path to saving a commitment. The candidate becomes unavailable on expiry, cancellation, disconnect or withdrawal.

## 30 November · Record a study step outcome on the current recurrence

A student can mark a single due study step completed or deferred. Save the latest explicit outcome in the encrypted goal and advance the normal cadence atomically. A generic check-in records attendance at the check-in. The 30-minute defer changes notification timing. Achievement ends the recurring goal. Loop’s neutral skip illustrates a non-punitive outcome, and Habitica’s scheduled tasks illustrate how recurrence and activity state can have separate fields. [Loop Habit Tracker](https://github.com/iSoron/uhabits/discussions/689) · [Habitica recurring task API](https://github.com/HabitRPG/habitica/blob/develop/website/server/controllers/api-v3/tasks.js)

Recompute the current local occurrence separately from the delivery queue. The workspace mutation compares the active scope, goal revision and expected occurrence. The Telegram reply also requires the current signed private binding and exact sent receipt. A lost browser response reads the saved outcome without asking the student to repeat the change.

## 2026-11-30 · Owner Telegram commitment pilot

The first tracked action is a single Gmail invitation → Calendar draft. Use the existing typed interpretation, read-only invitation preflight, action approval and scheduler boundaries. The committed Telegram turn is the conversation anchor. Keep tracking state separate from profile facts, and close it only on verified Calendar evidence for the linked action. Other tracked operations will require their own verifier. Existing transport callbacks and provider authorization remain the source of write authority. Treat an uncertain write as read-only reconciliation work, bound reminders to explicit consent and stop at the event or on cancellation. This entry records the contract before implementation.

## 2026-11-30 · Shared model dispatch for Gmail invitation commitments

Offer the tracked invitation command to the shared turn router for owner Telegram text. Remove the Gmail-specific keyword gate and direct provider write from Telegram. The model chooses a typed operation and can use the last valid commitment’s title and status. The commitment handler validates authority and source evidence after selection. The action service still requires an exact approval callback for a Calendar write. This also protects ordinary “add it to my calendar” phrasing without requiring the user to request tracking. Existing records and action receipts need no migration. Other specialized transport routes migrate independently.

## 2026-11-30 · Review WhatsApp-sourced Calendar meetings

Reuse the shared Calendar draft, approval challenge and provider receipt. Treat the model's interpretation as a request to prepare a draft. The final execution claim checks the original evidence and, for a retained WhatsApp message, the connected account generation. Exact owner clarifications can replace the checked interval without changing the linked source. The existing read-only status check handles an unknown result. Telegram approvals also arm a seven-day outcome watch keyed to the exact action and its payload hash. The scheduler records uncertainty before independent readback and consumes the notice before delivery to the original chat. Previously verified receipts stay readable and require no migration.

## 2026-11-30 · Cross-chat recall, workflow durability and uncertainty

- Use bounded semantic selection when a personal-context question has weak lexical support. Preserve the owner, source scope, evidence checks and existing prompt budget. Keep the lexical results available if the selector produces no usable result.
- Give eligible multi-step requests a chance to enter the persisted workflow runner even when the router proposes a direct reply. Use the same atomic turn and conversation-head guards for fingerprinted workflow requests as for requests with explicit IDs. A replay must preserve receipts and required approvals.
- Apply reviewed communication habits to eligible everyday replies. The current request takes priority. When evidence is incomplete, offer the most useful supported next step and ask for a decision only when it affects the outcome or permission.
- Recall reviews the newest 200 scoped memory candidates. A single eligible record covering every meaningful word of a multi-word query can take the direct path. Otherwise, the selector can choose up to four of the newest 40 eligible candidates. Selected records enter the answer first, overlapping IDs count once, and the combined memory budget remains eight. Explicit source selection, attachment reads and direct provider reads keep their existing scope.
- Reviewed reply preferences share the factual memory evidence and forgetting checks. Ordinary notes, casual wording and pending proposals cannot set a global default. Oron can apply up to three approved defaults, taking the most recent eligible review per family.
- The offline cross-chat regression runs the memory extraction worker on a message from an earlier conversation. A later question about a luthier retrieves the violin restorer's name and original message evidence despite twelve newer depot-related records. Other cases cover ambiguous full-keyword matches, deleted evidence, an invalid selector response and source-scoped reads.
- The restart regression closes and reopens a file-backed SQLite database. With learning disabled and no client-supplied ID, Oron recovers the saved run, result and chat exchange without repeating planning, research or synthesis. Saving a run and promoting a reusable workflow template remain separate operations.
- A calendar request with a known start and missing end now suggests a local end time for a one-hour event. It keeps the end unset until the owner replies. Budget checks can return partial arithmetic, and source or workflow failures can name the missing evidence and suggest a way to obtain it.
- Final offline verification against the working tree based on `73b9b07` ran all 3,318 backend tests serially with external network access blocked. 3,300 passed, 18 skipped, and none failed. TypeScript, ESLint over all changed TypeScript files, and `git diff --check` passed. Model outputs were intercepted in the recall tests. These results verify storage, selection and prompt wiring. Live model relevance, voice quality and production deployment were outside this check.
- Production verification on v277 found that the stateful event dialogue had its own missing-end question. It now uses the same one-hour local end suggestion as action preparation and leaves the end unset. A non-existent or repeated local start requires clarification. The live memory probe correctly returned a stored fictional clockmaker when asked for a horologist alongside an unrelated API pricing keyword.
- A live read-only search-and-summary check exposed two avoidable detours. A factual web question naming a domain must stay on research routing, and a simple summary can consume web research evidence directly. Keep the linked-page reader for tasks requiring page inspection. The incomplete live run retained its step receipts after reload.
- The live planner could still insert a linked-page step after receiving prompt guidance. The workflow capability set now omits that step for plain web summaries and explicit requests to avoid opening pages. Fresh plans and saved-template selection both use this same set.
- The v281 live planner reported that a plain search summary required the unavailable linked-page step. If that is the sole blocker, a narrowly recognized read-only search-and-summary request can use the two registered steps directly. The existing plan validator still checks the public query, scope, dependencies and capabilities before any tool executes.

## 2026-11-30 · Typed Telegram rich adapter for restaurant replies

Render eligible restaurant replies as typed `InputRichMessage` blocks built by a pure function over validated reply and venue data. Do not ask a model to format Telegram output and do not add an HTML widget or web view: both would put unverified links, photos or buttons in front of the owner. Only the webhook's final owner reply opts in; jobs, approvals and notifications keep the existing send. Fall back to the existing photo or text send only when Telegram explicitly refuses the request, because any other outcome may already have been delivered.

## 2026-11-30 · Venue photo provenance

A photo is sent only when a first-party page for that exact branch declares it and it sits on the venue's own host, or on an exact owner path pinned in code (Dishoom's Sanity project). There is no general CDN allow list. Franco Manca Canary Wharf's branch page now answers 404, so one first-party image linked by the archived official branch page is pinned, used only after a completed 404 or 410 and an explicit request for that branch's photo, without a branch link or any claim that it is open. Pages known to be 404 or 410 are never shown as links; the stored search evidence is left as is.

## 2026-11-30 · Resume cross-app plans after an exact Telegram approval

Bind a workflow-created action to its owning run and require that run to remain active when claiming a write. Reuse the existing private outcome watch for a workflow action approved through Telegram. Its scheduled readback uses the action store's provider verifier. A verified result can advance the existing run and surface the next exact review. It cannot approve the next action. Persist the notice claim before Telegram delivery and preserve the original chat and privacy revision. Previously saved WhatsApp watches keep their record identity.

## 2026-11-30 · Pinned exact-branch record and truthful photo text

Live test: the Dishoom King's Cross page answered the Worker with 403 and its other page exceeded the 1 MiB cap, so the branch got no card. Do not raise the cap or widen the image allow list. Pin one record of that exact branch (address, canonical page, menu page, own photo) in the venue evidence adapter and use it only when the branch is named, the brand's site is in the results and the read gave nothing. When Oron sends a verified photo, remove the reply's text and sources about any other picture, and caption an archived photo as archived, so the message never describes media it did not send.

## 2026-11-30 · Use typed model selection for core conversation turns

Ordinary greetings, explicit personal source reads, Calendar agenda reads and exact Calendar drafts use the same model tool call as other chat turns. Code may narrow the offered tools and the authorized source from the owner's explicit wording. The model may choose the admitted operation or ask for a detail. The executor validates all arguments and retains existing evidence, availability, review and write gates. The explicit model-off setting retains the local fixture and rollback path. Narrow provider-specific chat entry points migrate independently.

## 2026-11-30 · Model selection for Telegram task handlers

Offer typed Telegram task tools through the shared turn router when the authenticated owner names a supported task or replies to its pending prompt. Candidate checks use the current message and prompt metadata. They do not read provider data, claim the prompt, or choose the tool. After selection, the original handler validates the exact URL, conversation, revision, account binding and approval. An unavailable or invalid model decision ends the turn before the handler runs. Signed buttons and explicit Telegram commands retain their checked transport paths.

## 2026-11-30 · Pinned branch also covers a page that loads with nothing declared

Second live test: the Dishoom King's Cross page reached the Worker as 833,563 bytes of HTML with no declared place (the same page read anonymously elsewhere declares it), so the pinned record did not run. Treat a read that returns no place at all as unavailable, but only for the branch's own page from the search results; a page that declares any place, a redirect, a non-HTML answer and a 404 or 410 still fail closed. Number shortlist photos and link rows by the venue's position in the reply's own list, so a venue without a card keeps its place.

## 2026-11-30 · Separate an invitation time from approval to book

A reply to a bound WhatsApp invitation prompt selects an availability check and an exact Calendar draft. Use the typed Telegram turn router for the prompt reply and the canonical action store for the draft. Bind the draft to the same invitation revision and connected account, where present. Only the signed action review can approve a Calendar write. Reuse the action receipt and private outcome watch for verification. Older completed advisory rows retain their previous outcomes.

## 2026-11-30 · A pinned branch's catalogued page is a read candidate

Third live test (v289): search returned another dishoom.com or estate page, not `/kings-cross/`, so the pinned Dishoom King's Cross record was never reached (`pageKind=page`, `place_not_declared`). The pinned catalog is first-party and checked by hand, so its canonical branch page is now offered as that branch's official page before the read, when the owner asks for a photo and names that exact branch (and no other branch of the brand) and the reply names it or cites that page. It takes the place of a search result in the same bounded read, with no extra read or model call. Everything after the read is unchanged: a page that declares a place wins, a redirect or a 404 fails closed, photo and link opt-outs apply, and the pinned record stands in only for that documented branch. `oron.venue_visual` gains `pageSource` (`catalog` or `search`). Verified with webhook fixtures only, not live.

## 2026-11-30 · A name that is only picture alt text does not block the photo clean-up

Live v289: a Franco Manca Canary Wharf reply kept `![Franco Manca Canary Wharf entrance](…)` as literal text under the native archived photo. The clean-up refuses to drop a venue's name, and it counted the name inside the image's alt text, which the owner never reads as a name; the rich heading shows the name anyway. Alt text is no longer counted, so the replaced image goes. When the one venue's card is the archived one (its branch page completed 404), wording that vouches for an "official store page" or "branch page" is removed too; the brand home button and the "archived official photo" caption stay. Shortlist rules are unchanged. Verified with a webhook fixture in the live shape, not live.

## 2026-11-30 · Rich layouts are chosen by a trusted display marker on the saved reply

Batch 2 adds native Telegram layouts for calendar agendas and public research. The layout is chosen by `display` on the validated reply, attached only by agent code where the reply is produced (`answerCalendarAgenda`; the broad public search answer whose sources all came from that search). `normalizeAssistantReply` checks the marker against the reply's own rows and `normalizeModelReply` deletes it, so neither the owner's wording nor a model can select a layout or supply blocks. The marker is saved and replayed with the reply; `telegramTurnReply` is unchanged. This extends the reply contract by one optional field (the same pattern as `venueCards`). Layouts are strategies in `telegram-rich-layouts.ts`; the transport calls the composition root instead of the venue renderer and is otherwise unchanged. A calendar location is shown as plain text exactly as the text path shows it, and gets a directions link only when it reads as a street address and the owner asked for links. No model or provider call is added. Verified with stubbed-transport tests only.

Batch 2 review corrections. Research sources are matched by exact address (scheme, host, port, path, query), because a host and path match let a reply cite a different query or port as verified. Addresses in research text are shown as labels and are clickable only when links were asked for and the address is exactly a verified source. "Plain text" and "text only" now mean the classic message for every layout, separate from "no links", which keeps the rich layout without links. A declined link word ("no meeting links") no longer counts as asking for links. For the classic single-venue path, image alt text still counts as the venue name, since that path has no heading of its own; only the rich card ignores it. The catalogued Dishoom page is not added when search already returned it with or without a trailing slash. Verified with stubbed-transport tests only.

## 2026-11-30 · Verify ordinary Telegram actions after an uncertain response

Reuse one private outcome watch for exact Telegram approvals. Register which provider can prove each action and what identifier the verifier requires. An existing Gmail invitation commitment keeps its own lifecycle. Gmail sends require the sent label and the exact message identity, in addition to matching the reviewed content. Google Calendar, Tasks, Contacts and Notion keep their existing read-only verifiers. A Gmail label with no returned ID cannot be found safely by name alone.

Preserve the existing watch ID and storage kind. Account, payload, owner conversation and privacy fences still apply. A watch that cannot confirm the action within seven days sends at most one inconclusive update during delivery hours. An expired watch can report the existing result but cannot make another provider request. Oron keeps the exact receipt in the action record.

v292 venue follow-up. The catalogued page of a pinned branch (Dishoom King's Cross) is now the selected read for its site whenever the question and the reply pass the exact-branch check, whatever else search returned for that site: the same page under another spelling ("www" or not, trailing slash or not), other paths, or another order. Before, two spellings of the branch page among the results counted as two branches and nothing was read, and the trace said `search` when search had also returned the page. The 404, 410, redirect, other-place and opt-out guards are unchanged, and no read or model call is added. For an archived single card, a row that was only "official store page: address" is removed from the text and its address kept as a labelled source (shown only when sources are asked for), and a third-party source whose title ends in "photo", "image" or "picture" is dropped when the native photo replaced it. Verified with stubbed-transport tests only; the exact live v292 Dishoom path (a read of the page ending in `place_not_declared`) was not reproduced.

v292 public research layout. A live pure public comparison came out as classic bullets (`layout:none`). The marker had required the final reply to keep at least one source, every one of them an exact page the search returned; a reply whose sources were omitted or filtered, or cited with a changed query, lost the layout. Decision: the layout is earned by the turn, not by the model's citations. A web-routed broad public search with sections and no private context, scoped input, action or venue card is marked. The marker now carries the only pages the layout may link (at most eight): the reply's sources that are exactly returned pages or, when none remain, the search's own citations for its answer. Uncited search leads are never attached, a model-written marker is still discarded, and an address that is not exactly a listed page is never clickable. No model call, fetch or search is added. Trace `oron.research_layout` reports one reason value per web-routed turn (`marked`, `no_web_evidence`, `not_broad_search`, `venue`, `action`, `scoped_input`, `generated`, `private_context`, `no_sections`, `error`) and nothing else. Which gate failed in the live case is not confirmed: the two candidates fixed here are the empty source list and the inexact source address; the new trace will show any other. Stubbed-transport tests only.

v292 follow-up, second round. (1) Dishoom reproduced: with the reply naming the branch loosely ("Dishoom in King's Cross") beside its canonical link, and no full name in the picture's alt text, the empty read left the pinned record unused because the fallback asked again for the exact name. The reply went out as plain text with the literal Markdown image, which is the live symptom. The fallback now accepts the page that the catalog selection already checked. The count of branches named in the question, 404, 410, redirect and conflicting place still block it. (2) An archived card's store row with an address that cannot be parsed is left as written and no longer throws. (3) Shopping: `parseShoppingRequest` treated a bare "compare" as a buying verb and any public host as a store, so an explicit public-web research ask that named a page to read ran the shopping flow. A message that asks for the public web ("use only the public web", "research the public web") and has no buying, price or stock word and no known or registered store is no longer a shopping request. Retail comparisons are unchanged. Stubbed-transport and unit tests only.

## 2026-11-30 · Ask the model to select workspace tools before dispatch

Extend the shared typed router with a workspace tool registry. Local input and the active conversation may make a capability eligible. The model chooses one admitted tool, asks a question, or replies socially. It cannot supply IDs or approval flags to these tools. The chosen executor validates the original human input and applies the existing source, privacy and approval fences. A missing or invalid decision stops the turn before a connector or write. Explicit transport buttons still use their signed endpoints.

First migrate grouped workspace requests and executable plans, including sourced Calendar reviews, commitments and goals, connected-account draft tools and explicitly requested read-only specialists. Keep the production model and timeout policy. Distinct provider handoffs and public-watch paths retain their existing checks pending their own migration.

## 2026-11-30 · Keep the active review when the router asks a question

A model-generated question can interrupt a running review without ending it. Copy only the pending state for the admitted workspace tools from the current fenced assistant turn and link that turn as a dependency. Preserve the original proposal ID, expiry, source revision and binding. A clarification never approves that review or creates a new one.

## 2026-11-30 · Separate public watch selection, approval, and provider reads

Offer separate typed tools for watch preparation and confirmation, immediate public evidence, private briefs, saved source counts and explicitly approved read-only connector tools. Local admission reads the current request and fenced reply state. Public routing receives the current message without private conversation history. The model supplies no watch target, approval or schedule. Confirmation requires the original owner text and the exact draft; its source baseline and watch records retain the existing atomic fence and idempotency key. A model clarification carries the same watch and expiry without starting it.

## 2026-11-30 · v294 follow-up: the pinned branch is the venue, and "only the public web" means the current request alone

Live v294 showed two confirmed causes.

Dishoom King's Cross: the estate site's name "The King's Cross" was compared with its leading article, so it was not recognised as the area the owner typed after "Dishoom", and the typed-name rule then dropped Dishoom and kept the estate. The area comparison now strips a leading article, and a site named only by the area of a branch whose catalogued page was selected for this question is that branch's location, never a rival venue. A real second venue still makes a shortlist. A 404 or 410 page, a redirect, a conflicting place and a second branch in the question stay closed. No new read or model call.

Public research: `oron.research_layout` logged `private_context` for a turn that began "Use only the public web". The private provenance came from earlier turns of the same thread and its digest, not from retrieval. A plain public read whose text explicitly limits it to the public web (or declines personal context) and names nothing of the owner's now carries no memory, wiki, saved source, mailbox search, earlier turn or thread digest into the public search or the synthesis (`lib/oron/public-scope.ts`). A declined item ends at its own noun phrase, so "don't use my notes but check my inbox" is mixed and unchanged. Scoped, attached, generated, action, approval and personal-source turns are unchanged, and the display privacy guard is unchanged. The existing turn router still receives recent turns, because it decides whether the turn is a read or an action. Its rewritten query is therefore not used under this scope: the plan, the public search and the synthesis start from the owner's own message. Stubbed-transport and unit tests only.

## 30 November · Bind a student watch to the WordPress.com publisher they choose

Use Automattic’s native site and post identities. Feedparser supports more feed formats, while the native API associates every post with the selected numeric site identity. The review resolves a public homepage or feed to the exact origin before sealing the ID and title. The existing Tao watch retains its fixed identity. [WordPress.com posts API](https://developer.wordpress.com/docs/api/1/get/sites/%24site/posts/) · [Calypso site client](https://github.com/Automattic/wp-calypso/blob/trunk/packages/wpcom.js/docs/site.md) · [Feedparser](https://github.com/kurtmckee/feedparser)

Revalidate the exact origin and site ID on every observation and before releasing a held alert. A confirmed identity or origin change clears any held alert and preserves the last verified baseline. Temporary failures have bounded retries. The first good poll stays silent. The latest 20 posts set the coverage limit.

## 2026-11-30 · Select handoff tools before provider work

Use the typed workspace router for shopping, travel, calling, appointment and sandbox handoffs. Local admission uses the same request grammar as the handler. The model chooses an offered tool without supplying a destination, identity or approval, and a clarification retains the original review state and expiry. Phone and ride details stay local during selection. Shop discovery remains read-only, and sandbox and production actions keep their existing approval boundaries. Calendar venue follow-ups and their independent public-search detours still use their existing consent-bound routes.

## 2026-11-30 · Route venue reviews and exact provider follow-ups

Calendar venue follow-ups now offer a dedicated workspace tool. Its selector gets only a neutral description of the operation. The tool runs against the owner’s original reply and the exact pending draft. A separate public search first checks its proposed query against that private draft and sends the standalone query under UTC, without draft data, history or attachments. Use the same typed tool registry and keep field validation, consent, evidence and draft updates with the handlers. A rejected selection leaves the active draft available for another turn.

The UK provider handler supplies the exact form of its input question after either a model clarification or a missing field. The reply carries only the provider operation and a short expiry, so a bare barcode can resume the lookup without a new request. The public result still requires an exact dated UK observation from the provider.

## 2026-11-30 · Keep Calendar routing retries attached to the same event

An incompatible booking decision is checked by a second model call using the same typed registry. A likely reply to an active event offers booking or clarification. An unrelated question gets only eligible read and reply tools and does not see saved Calendar fields or history in this retry. If the router is unavailable or returns an invalid choice, Oron sends a short retry notice and keeps the original event anchor. Provider work requires a valid choice. The owner’s explicit title, including “call it” and “name it”, wins over returned model text, and a reply with dates or times keeps the saved title.

Paired `/review`, `/form` and `/start` messages use the Telegram selector. The selector receives a neutral description for review and form commands. The exact action identifier or form URL stays with the original command. The owner’s signed callback remains the authorization for a reviewed action.

## 2026-11-30 · Distinguish a title correction from a new Calendar event

Keep a parsed, quoted start-only request in dialogue state when its end is missing. Let the model select the operation and use the owner’s literal correction to validate the end or title. A text request to rename a draft already shown uses the same action ID and advances its revision under the action-store guard. A named cancellation matches the owner’s original title against open drafts in the same conversation and compares the revision at write time. Calls that already completed on a provider retain their receipt history.

The first live amendment asked for the date and whether the owner meant a new event. Supply the model with a flag after Oron has matched the current unapproved review. The action ID, prior title, date and history remain local. The selector still chooses the tool, and the handler still checks the reviewed action and revision.

## 2026-11-30 · Send the verified invitation outcome even without a reminder

Use the shared Telegram outcome watch for new signed Gmail invitation approvals. Previously, recovery could verify a lost Calendar response and then suppress its Telegram confirmation when the owner had skipped the optional reminder. Commit the handoff and watch together, retain the source and owner anchor on the commitment, and link the action store's exact verified receipt back to that record. Stop, relink, deleted origin and revoked privacy revision fence the watch. Older approvals keep their recovery path and receive a notice if their scheduled readback verifies the booking. The connector adapters and review policy are unchanged.

## 2026-11-30 · Link authenticated Luma notices across Gmail threads

An authenticated Luma approval can supersede an older authenticated pending notice in a different Gmail thread when the first event links and exact titles agree and the approval includes a complete calendar attachment. A newer pending notice, an unverified sender or a different link leaves the registration unresolved. Use the exact Gmail approval as evidence and still check Calendar before offering a draft.

## 2026-11-30 · Use Luma registration status instead of organizer reminders

An organizer post can describe another attendee's waitlist, and a reminder can repeat a title and start time. Neither establishes the owner's registration. Disregard those authenticated notification templates for this status check. A newer authenticated notice that explicitly cancels the exact named event supersedes the earlier approval and is cited instead. For an approval whose event link follows quoted correspondence, use the matching link in its attached calendar description.

## 2026-11-30 · Keep the verified existing-entry outcome on later turns

Use the presence of the linked action to distinguish an approved booking from an existing entry verified by a read. The status reply about an existing entry describes what Oron observed and can show the exact Calendar and Gmail links on request. No new provider call is needed to recall the stored outcome.

## 2026-11-30 · Keep the next workflow review until Telegram confirms delivery

A workflow can prepare its next reviewed action after readback while Telegram rejects the card or its button. The existing outcome watch owns a durable handoff keyed to the next draft. Telegram can ask the watch to retry a definite rate-limit rejection before posting. Once Telegram returns a message ID, save the exact button and retry editing that message. A send that may already have reached Telegram is not repeated. If the card or button cannot be confirmed, offer the existing `/review` path once. These transitions preserve the workflow lease, owner pairing, privacy revision, and separate approval step. Existing watches without delivery state start at the normal handoff.

## 2026-11-30 · Capture natural owner commitments through the shared router

Add a typed capture command to the shared model router. The handler checks that every supplied field comes from the current owner message and resolves supported dates and times in code. It reuses the existing private commitment review and confirmation and keeps the exact review message as the save's provenance. Unrelated chat can intervene before an exact confirmation. Expiry, cancellation, deletion and a newer review limit what can be resumed. The original capture command and stored follow-ups remain compatible. No connector data is needed for the model to extract the commitment. A contact lookup in the existing review path remains separately scoped to an authorized Google Contacts connection.

## 2026-11-30 · Keep explicit privacy and exact times in reviewed Calendar plans

The model still selects the reviewed workflow. Its Calendar request reader accepts a compound “no-guests” modifier and preserves an explicit “private” before it. A spoken range like “3 to 3:15 pm” uses the same bounded shared-meridiem rule as “3–3:15 pm”. A request that actually names attendees or requests an invite still needs clarification. The Calendar write keeps the existing exact review and provider readback.

## 2026-11-30 · Finish a named commitment from its verified plan

An owner can explicitly ask Oron to mark a saved commitment done once a named reviewed plan in the same chat is verified. The shared model router selects the operation. The handler resolves the two names against the saved commitment confirmation and the committed plan. The chat transaction attaches the plan to the open commitment and saves the owner's instruction together. This changes only the private finish condition. Every external action retains its own approval.

The existing workflow and action stores supply proof. The commitment closes only once the current run succeeds and every action has its matching independently verified provider receipt. A cancelled or unverified plan leaves it open. The scheduled action watcher and plan runner continue using their existing recovery rules. A bounded pass can close a verified commitment after a restart. Forgetting a source, changing a commitment's title, or replacing its plan makes old evidence ineligible. The plan, messages and saved commitment keep their original storage identities.

Live acceptance showed that a UI cancellation can leave the plan snapshot at “awaiting approval” until reconciliation. A commitment status answer now reads the same scoped action snapshots as plan progress. It prioritizes a cancelled, failed or uncertain action over the cached plan stage and commits the reply against those exact action revisions and statuses.

A question about a named saved commitment is a commitment status read. A clause such as “after cancelling the Calendar draft” provides context for that read. The shared model selector distinguishes the subject from the background action and uses the existing commitment status tool to resolve the connection.

## 2026-11-30 · Finish a named commitment when its single Calendar event is verified

Allow an owner to name one reviewed Calendar event from the same chat as a commitment's finish condition. The model selects the existing commitment tool. The owner identifies the commitment and exact event title and explicitly says that verified Calendar creation should finish it. This does not authorize creation. The link records the exact reviewed payload hash and original chat evidence in the same transaction as the owner's instruction.

Use the existing verified Calendar receipt for that exact payload and destination. A cancelled draft, altered payload, lost source context or uncertain provider outcome leaves the commitment open. The signed Telegram approval and scheduled repair share the same idempotent completion check. The check updates the commitment after readback and never repeats the provider write. Marking the commitment done confirms the event was added. It does not imply attendance or that the event took place. Previously saved plan links keep their existing format.

## 2026-12-01 · Give the model verified commitment context when older turns fall outside its window

The first routing fix still asked where the named commitment was saved. When the current owner message quotes one exact commitment, resolve just that name against current confirmations in the same chat. Give the shared selector that verified name, which the owner already supplied. Offer the outcome tool alongside the normally eligible route so the model can distinguish a commitment question from a question about the attached action. Do not copy older conversation turns, personal data from the commitment or its provider receipt into the selector. The outcome tool rechecks the record and evidence when selected.

## 2026-12-01 · Use the whole stated interval when checking one Calendar slot

A yes-or-no availability question with one date and both times checks the exact interval. A request to find a slot inside a window still uses its stated duration or the normal activity default. Repeat the slot in local time and use the existing fresh Calendar busy-data check. The shared model still chooses the availability tool. A coordinated instruction like “no guests, location or notes” explicitly leaves the location and notes blank. Apply that instruction in draft building before optional values can reach the review or venue search. Keep explicit private visibility through a Calendar clarification and in the exact reviewed payload.

## 2026-12-01 · Close an explicitly linked send commitment from Gmail Sent

Use the same direct commitment lifecycle for reviewed Calendar creation and a reviewed Gmail send. Each supported action declares its exact selector field, provider and finish condition. Keep the stored Calendar target and workflow formats compatible. To link a send, the owner must name the saved commitment and quote the email subject in an explicit instruction to finish after the send. Resolve only a unique, committed draft from the same conversation. The exact approved payload and an independently verified Gmail Sent result are required. A reply, delivery to the recipient, or a merchant decision needs its own evidence. Link and original source provenance remain under the existing revision and privacy fences. Telegram and scheduled reconciliation reuse the same settlement and never repeat the send.

## 2026-12-01 · Finish an email follow-up using the recipient's reply

Add a distinct reply outcome to the direct commitment registry. The same-chat, exact reviewed Gmail send is still the anchor and the send still requires action approval. The reply adapter reads bounded metadata for that exact Sent message and its Gmail thread. It checks the original execution-generated Message-ID, approved sender and recipient, and a newer inbound reply from that recipient that refers to the original ID. Automatic replies, mailing lists, and discarded messages do not qualify. This proves an observed reply, without interpreting agreement or claiming delivery. Do not search by subject alone or read reply bodies for this check.

Reuse the private scheduled tick and existing commitment row. A leased read-only observation advances its next-check time so failed or unanswered threads cannot take the whole batch. Commit the exact reply ID under the existing source, action, owner and privacy guards and the current Google connection. A Telegram instruction may queue one short notice to its original private pairing outside quiet hours. Delivery is claimed before sending so an uncertain Telegram response does not duplicate it. The exact source is available on request. Stopping a watch preserves the underlying open commitment and cancels its pending observations. A new explicit link can restart it. Ordinary send and Calendar targets and old workflow links retain their stored formats.

The signed route reproduced a natural “Track my commitment … and let me know when …” falling into the broad public watch and goal selectors. An explicit, named, private reply condition now reaches the shared selector. That selector still chooses the tool, and the outcome handler checks the exact owner instruction again before saving.

## 2026-12-01 · Verify the result of a reviewed Luma signup

Use a public, exact Luma event link to prepare a reviewable signup handoff in the same private chat. The owner checks the ticket tier and final price and submits on Luma. The organizer API requires a calendar-scoped key and is unsuitable for registering the owner at arbitrary events. The existing form companion remains available for reviewing field values. Tracking starts only when the owner explicitly asks after the reviewed handoff. It asks Gmail for provider registration notices received since that review. The exact event page, authenticated Gmail delivery and complete invite are required for confirmation. A pending or waitlist notice remains open. A decline or cancellation does not count as a successful signup. No external form submit, payment, Calendar write, or credentials are part of this flow.

The existing private scheduler checks due watches, never resubmits a registration and queues at most one final notice to the original Telegram pairing outside quiet hours. Save the exact Gmail proof ID and its account binding. Repeat, stop, privacy revocation and simultaneous scheduler claims use the same chat and record fences as other reviewed outcomes.

## Telegram public browser reads

An explicit request from the paired owner can use the existing read-only cloud browser on a single approved HTTPS site. Oron’s chat model selects the tool, and the Site sends only the current public-page task to the signed executor. The job is linked to the original Telegram update and committed turn. The signed delivery tick can return a terminal result even after both apps close. Pairing and conversation privacy are checked before delivery. Potentially delivered results are never resent, and sources are omitted unless requested.

## Reviewed Gmail decision and deadline watches

An owner can review and confirm a private watch on one exact Gmail message, one decision-maker address and one deadline. The model selects the chat tool. Code validates the literal request, pins the reviewed Gmail thread and current pairing, and advances the saved state. A bounded Gmail adapter supplies only later messages from the selected sender with direct thread references. The existing Decisions API classifies explicit decisions from current plaintext. The Gmail message itself is the evidence. Pending and unknown replies stay open. The signed delivery tick handles the final check, quiet hours and a single outcome notice. No provider messages or external changes are made.

## 2026-12-01 · Review cancellation of an existing personal Calendar event

Add a separate action kind and model-selected chat tool for removal of one event on the connected primary Google Calendar. The owner identifies the exact quoted title and start date. Resolve it through a complete day read and an exact event read. Allow only a standalone event organized by that calendar, with no attendees or guest expansion. Keep draft cancellation separate. Raw event IDs and versions are read from Google and never accepted from model arguments. Freeze the reviewed snapshot and reuse the one-shot authorization and connection fence. The adapter checks the target again, sends a conditional DELETE using Google's ETag, and reads the exact event for a cancellation tombstone. Treat permission errors, bare absence and an uncertain write without a tombstone as unverified. The existing reconciliation and follow-up path can read again without repeating the deletion. Retain historical booking receipts independently from the reviewed cancellation. [Conditional Calendar modification](https://developers.google.com/workspace/calendar/api/guides/version-resources) · [Events delete](https://developers.google.com/workspace/calendar/api/v3/reference/events/delete)

## 2026-12-01 · Finish a commitment when its reviewed Google Task is completed

Add a Google Tasks observation to the direct commitment registry. A model can select it when the owner names one saved commitment and quotes one exact reviewed task from that conversation. Task creation keeps its existing review. The watcher reads the one Google task from the exact approved list and requires the reviewed title, notes, due date and execution marker, plus a valid completed status and timestamp. An existing creation receipt, deletion or similar title in another list cannot finish the commitment. Reuse the scheduled claim, provenance checks, stop action and one-time private notice. The observer registry supplies the source link and notice for each provider, with existing Gmail observations remaining readable. [Google Tasks get](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/get) · [Google Tasks resource](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks)

## 2026-12-01 · Request Google Tasks permission separately from other actions

Add a Tasks consent purpose for an existing signed owner connection. Settings and Task review can request the single Google Tasks scope using Google's incremental authorization. Bind the one-use OAuth state to the current connection generation and an account witness from the current Gmail profile. Before saving anything, verify that Google returned the Tasks scope, the existing scopes, a renewable grant and the same account. Keep the connection generation for this same-account upgrade. Store the granted scopes and encrypted tokens with a compare-and-set against current Google settings. A declined or obsolete consent leaves the working connection in place. Approving an individual Task still requires its own review. [Google incremental authorization](https://developers.google.com/identity/protocols/oauth2/web-server#incrementalAuth)

## 2026-12-01 · Rebook the exact slot after a verified Calendar cancellation

Keep the canonical duplicate key and the original booking receipt. A completed booking stops blocking an identical draft only when Oron has a later successful Calendar cancellation for its exact provider event ID on the same verified primary account. Draft discard, missing provider records and unverified cancellation preserve the fence. Both live duplicate checks still apply, including after a user restores the old event directly in Calendar.

The reservation stays single-winner per canonical identity. When a reviewed replacement wins, transfer the old reservation only if the database still holds the same booked action and exact cancellation proof. Give the replacement its own deterministic Google event ID derived from its durable action ID. Retain legacy IDs on the first booking and on any in-flight reconciliation. A subsequent fresh review can use a new ID after a definitive replacement rejection. Reconciliation of an uncertain replacement reads only its saved execution ID. No data migration or change to the write approval is required. [Google Calendar duplicate IDs](https://developers.google.com/workspace/calendar/api/guides/errors#409_the_requested_identifier_already_exists)

## 2026-12-01 · Finish a commitment after a reviewed Notion append

Add the Notion append to the direct commitment registry. One literal page title selects a unique committed draft in the same conversation using the provider-inspected destination. The selector contract holds the lookup and snapshot reader together so future targets can use a different reviewed field without changing settlement. The saved link pins the approved page and full note payload. Existing drafts and receipts need no migration. Earlier page-only receipts remain historical and cannot verify a new link. If two reviews name the same page in one chat, ask for the exact beginning of the intended note. The alternate typed selector compares that quoted text case-sensitively with the full reviewed paragraph and still requires a single review. This works for multiline notes because the owner can quote a short opening span.

The Notion adapter uses the returned block ID for an independent read after append. An uncertain append is resolved by a bounded read of the reviewed page, a unique marker and content match, and a fresh read of that exact block. A missing, trashed, duplicated, misplaced or edited block cannot supply a receipt. Recovering the receipt never appends again. Use the exact block anchor for new receipts. This follows an approved append and grants no additional write authority. [Notion block retrieval](https://developers.notion.com/reference/retrieve-a-block) · [Notion block links](https://www.notion.com/help/create-links-and-backlinks#link-to-a-block)

## 2026-12-01 · Recover a linked action after approval on either surface

A saved commitment links the exact reviewed action, payload and original owner instruction. A signed scheduler tick can discover that action after an uncertain provider response even when the owner approved in the web app or the Telegram watch was lost. Discovery requires the original conversation, current privacy and action evidence, and a claimed execution old enough for readback. Register it under the existing per-action watch identity so simultaneous ticks and existing Telegram watches share one lease. Recovery uses the existing provider reconciliation only.

Keep the original Telegram pair when a new link comes from Telegram. Use it for at most one background outcome notice, subject to quiet hours and current pairing. A web or older link without a paired destination can still recover its receipt quietly. Replacing a stale watch does not transfer its delivery destination. Keep the retry window bounded from the original execution and stop on invalidated evidence. No approval is widened or replayed.

## 2026-12-01 · Recover a multi-step plan after web approval

The web approval handler already records the attempted action. When the provider response is uncertain, the scheduler discovers that exact execution through its committed workflow review, owner, plan hash, step and approved payload. Use the same per-action receipt lease and provider readback as the existing Telegram and private-commitment watchers. Validate the plan and evidence when admitting recovery and before a provider read. A canceled plan, changed connection or forgotten review cannot resume. Recovered receipts use the existing workflow runner and can only prepare the next separately approved draft.

A new plan started in an authenticated Telegram turn records its original pair. Following a recovered receipt, send the status and the next review to that pair only while it remains current and outside quiet hours. An older or web-origin plan can recover and show its next review in the web app without acquiring a Telegram destination. This uses the existing retry window and at-most-once review handling after an interrupted delivery.

## 2026-12-01 · Select Telegram inbox edits before changing a draft

The Inbox transport keeps signed callbacks and incoming business events. An owner’s ordinary text reply to an Inbox edit prompt travels through the paired Telegram tool selector. Offer the edit only against the exact saved prompt, original pair and live expiry. The model may select an edit, ask one question or hand an independent request to ordinary chat. The model receives the current text without the stored draft, source message, prompt IDs or pair. A handoff passes the original unforwarded text into the normal model-selected conversation and leaves the pending review intact. Forwarded text cannot replace a draft.

An edit uses the original owner text and the saved revision. The existing store compare-and-swap also checks the same prompt bytes, expiry and current pair. Send the new private review only to its original pair if still linked. Editing supplies no permission to send the draft. Existing web edits, authenticated callbacks and the model-off fixture path retain their existing entry points.

**Keep grocery review state across detours, and let the model distinguish a reply from a new task.** An unrelated chat turn can strand a pending pack-size question, and a reply such as “never mind” can refer to a different task. The workspace selector now gets a return-to-chat choice on ambiguous basket turns. Only the owner’s actual message goes into this isolated selector, alongside whether the basket is open. A new request does not carry basket data or source dependencies. Resume from the latest marked grocery reply in the same conversation within the existing ten-minute expiry. Always record when a grocery tool handles a turn so closing or replacing a basket cannot expose an earlier review. Older replies without markers keep their original immediate-turn behavior. This avoids a new storage service or propagating private review state into unrelated answers.

## 2026-12-01 · Close commitments with verified Calendar changes and cancellations

Register Calendar update and Calendar cancellation as separate direct completion conditions. Reuse the existing conversation binding, one-shot approval, receipt check and read-only recovery instead of creating another watcher or treating an approval as evidence. Require the receipt to name the original event ID, with the same reviewed payload and target. For a cancelled event, the exact authenticated Oron action receipt is the proof link. Google’s Calendar landing page cannot prove the cancellation. No approval, inferred event title or provider write originates from the commitment link.

## 2026-12-01 · Stop a reviewed workflow from its chat

Register an owner-only stop tool. The model selects the operation and sees a neutral description. Code requires an explicit stop instruction, resolves one committed plan from the same conversation and validates the original review anchors, live turn, privacy and Telegram pairing in the message transaction. The stop and its acknowledgement commit together. The existing cancellation fence blocks later approvals, new drafts and follow-on actions. Earlier provider receipts remain authoritative. Quiet hours delay delivery of a verified workflow result and its next approval card. The internal recovery and draft may proceed.

## 2026-12-01 · Save a reviewed personal commitment with its confirmation

Use the existing conversation transaction for an exact commitment review, its owner confirmation and the follow-up record. Recheck the reviewed bytes, expiry, prior review lineage, current turn and Telegram pair before writing. This replaces a separate follow-up insert that could survive a failed chat append. A previously split insert can be confirmed by retrying the same exact review. New reminders keep the verified pair when one exists at confirmation. A chat-derived reminder requires its committed confirmation before it can be delivered.

## 2026-12-02 · Let students review a private weekly workout routine

wger puts sessions on a routine schedule and ties completed logs to the session. Loop distinguishes a user checkmark, a skip and an empty day. Oron uses student-authored weekly labels and explicit check-in outcomes, with local scheduling and opt-in Telegram inherited from the student goal. The plan can advance with the calendar. The history reports only outcomes the student recorded. [wger routines](https://github.com/wger-project/docs/blob/master/docs/manual/routines.rst) · [Loop checkmarks and skipped days](https://github.com/iSoron/uhabits/discussions/689)

## 2026-12-02 · Review an owner commitment from one exact Gmail message

An explicit capture can attach the Gmail message link selected by the owner. A private workspace tool selects the operation without seeing the URL, prior messages or the task text. Code reads only metadata for the selected provider message and retains its exact ID, safe subject, observation fingerprint and current Gmail connection. The obligation and any deadline/reminder come from the owner's words. Confirmation rechecks the message and commits the same reviewed source with the existing atomic follow-up. A saved commitment can cite that original email while its Gmail access remains current.

## 2026-12-02 · Prepare private merchant requests in the student workspace

Use the owner’s existing four request templates for refunds, subscription cancellation, bill review, and service rescheduling. Thunderbird scopes drafting and sending separately. Chatwoot inserts editable template copy into the composer. The student workspace uses editable plain text, a separately reviewed exact save, and a user-controlled copy to the clipboard. The optional follow-up names the reviewed request and stays in Your day. The merchant and email address come from the student. [Thunderbird compose permissions](https://github.com/thunderbird/webext-docs/blob/beta-mv2/compose.rst) · [Chatwoot templates](https://app.chatwoot.com/hc/user-guide/articles/1677501325-how-to-create-saved-reply-templates-with-canned-responses)

## 2026-12-02 · Extend reviewed owner commitments to exact Notion and Drive sources

Keep the original owner-written task, optional deadline and separate approval flow. Accept a selected Notion page or Drive file through one registry of metadata-only document adapters. A Notion page must be an eligible imported source; a Drive file must match an existing eligible type and folder selection. An explicit file link can trigger only that file's metadata request for the membership check. Scope, credentials and the exact observed version are checked again before confirmation. Verify current access and the reviewed version before citing the document in a status response. The saved task stays usable without the citation if the source changes or disappears.

Expose one private model-selected operation for document commitments. Keep literal tasks, URLs and provider data out of that selector. Share the existing transaction, exact review, Telegram pairing and provider-action approval. Keep the deployed Gmail record contract readable so existing confirmations and outcomes retain their evidence.

## 2026-12-02 · Agree on the meeting format and place

Rallly surfaces location and date options before confirming a poll. Cal.com includes the location on the event and exposes an explicit location change. Oron will show the selected online or in-person format on the exact group proposal. An in-person proposal needs a place. Member preferences remain individual, and the group can still agree to the proposed details. Changing the time, format or place produces a new proposal and asks each joined member to vote again. The private calendar review uses the current agreed details. Telegram notifications remain generic. [Rallly poll creation](https://github.com/lukevella/rallly/blob/main/apps/docs/workflow/create.mdx) · [Cal.com location changes](https://github.com/calcom/help/blob/main/webhooks.mdx)

## 2026-12-02 · Let the owner reopen commitments from any private chat

Use the same confirmed commitment records across the owner's chats. Register one read-only model tool to show unfinished commitments in deadline order, and to reopen a numbered item from the latest list. A short-lived list binds positions to saved commitment and confirmation IDs. An unrelated turn can intervene. The selected item uses its originating conversation to validate the existing outcome, source evidence and action receipts. Keep pending drafts, messages from other owners, and unconfirmed rows outside the inventory.

Listing and reopening use the existing turn, pairing and provenance fences. Numbered selections carry no authority to approve, link, stop or change a commitment, including when the selected commitment belongs to this chat. Existing named write paths keep their original conversation bindings. The selector receives a neutral request and sees no commitment titles, sources or previous messages.




## 2026-12-02 · Accept private Telegram images as evidence for the sourced Calendar review

The shipped Telegram handler dropped photos, so "Can you schedule this" reached the model with nothing attached, and the web review rejected the same phrase beside an upload. A new adapter (`telegram-images.ts`) records a minimal reference per owner image and binds one image to a turn by caption, explicit reply, or a single recent captionless image. `handleUpdate` and `enqueueUpdate` changed only to admit the image and to pass the stored upload to the existing `ask` call; the webhook registration, relay, model routing and provider permissions are unchanged. Contract changes: `requestsAttachmentEvent` accepts the exact deictic schedule command, the attachment extraction schema gains `offersBooking`, and `ask` answers a booking or registration request beside an upload with a stated limit. Typed text adopts an image only inside five minutes and only when exactly one is waiting, because a wrong picture is worse than one question. A booking is never answered with a calendar copy, and a slot on offer asks which outcome is wanted, because an image holds no verified provider link.

## 2026-12-02 · Image reference insert is conditional on the claim

A forget could land between an update's processing claim and its reference insert, and the unconditional insert then registered the forgotten photo at the new privacy revision. The insert now checks the claim, the admitted revision and the pairing in SQL, and finishing only advances the matching claim. The retire statement follows the source fence of the revision bump it accompanies, an upload is removed before an unlinked turn is retired, and a store without the Telegram table skips the retire statement.

## 2026-12-02 · Reopen the exact linked action from a numbered commitment

A distinct read operation can reopen the original pending review from the owner's latest commitment inventory. Resolve it through its saved confirmation and completion instruction. A direct action must still match the bound payload. A workflow must have exactly one currently eligible approval step. Reuse the existing action card and the one-use Telegram confirmation. Durable references carry the commitment, original instruction and exact action identity, with no provider credentials.

Recheck that linkage before posting, after destination inspection and when consuming approval. The action store accepts an optional scoped authority guard and checks it in the existing approval and execution claims. A changed linkage, expired selection, edited action, removed conversation, lost Telegram pairing, cancelled workflow or ambiguous next step cannot authorize a provider write. Other review entry points retain their existing contract.

## 2026-12-02 · Move a verified private student Calendar event

Cal.com identifies the original booking explicitly when proposing a new slot. Google's Calendar sample uses the event's resource tag to reject changes made since review. Oron starts from the student's current verified receipt for an upcoming timed event they created directly in Oron. Show the existing and proposed times before asking for one-time permission on the same Google account. Patch only the start and end with a conditional request. Verify the original event ID independently after the attempt, and use a read-only check to recover an ambiguous result. Shared plans, all-day events and evidence-based captures use their existing flows. [Cal.com tooling](https://github.com/agno-agi/phidata/blob/main/phi/tools/calcom.py) · [Google conditional-update sample](https://github.com/googleworkspace/apps-script-samples/blob/main/advanced/calendar.gs) · [Google events.patch](https://developers.google.com/workspace/calendar/api/v3/reference/events/patch)

## 2026-12-02 · Draft an owner commitment from one selected Gmail body

Keep typed commitments with Gmail metadata and add a distinct owner-requested body review. The model routes before the provider read. Read one direct message through the current Gmail read grant. Use an inline plain-text part and exclude attachments, forwarded material, signatures and quoted replies from the extraction prompt. A private bounded interpreter can suggest only literal task and deadline spans from one current sentence. The result of the interpreter is review material. It carries no authority to approve, schedule or send anything.

Use Gmail's Sent label or an exact direct recipient matching the connected Gmail profile to distinguish a promise from a request. Interpret relative deadlines relative to the email's date in the owner's time zone. Persist a digest rather than the body, and recheck both the same message and body before the existing atomic owner confirmation. Keep Gmail metadata-only commitments compatible.


## 2 December · Review an exact restaurant booking handoff

TastyIgniter verifies availability and then can create a booking. Leave the existing synthetic operator rehearsal separate from the student flow. DesignMyNight requires app credentials for its API. Use Cheeky Table's read-only opt-in directory for slot observations, and retain a few reviewed official venue links for cities where it has no listings. Show when only a direct handoff is available. The exact city and selected venue determine the public read. The student's optional search phrase, identity, contact details, and private follow-up do not go to a venue. Require review of the date, party size and selected time before opening the official page. A separately approved workspace reminder refers to the plan and has its own receipt. [TastyIgniter Reservation](https://github.com/tastyigniter/ti-ext-reservation) · [DesignMyNight API authorization](https://developers.designmynight.com/api/api-basics/) · [Cheeky Table read-only API](https://cheekytable.com/for/agents)

## 2026-12-02 · Draft an owner commitment from one selected Notion or Drive document

The explicit request to draft from a document selects the existing private document review tool. Resolve one link against existing source scope and read its body only after provider metadata proves access and scope. Read top-level Notion text and unchecked tasks or supported Drive plain text. Use the interpretation service to propose one literal task from a first-person commitment or unchecked item. Only an explicit, unambiguous deadline is eligible. The document cannot assign permissions or supply an approval. Recheck the original version and body digest before the existing atomic save. Keep typed, metadata-only reviews compatible. Release the new interpretation role on the signed relay before publishing the Site.

## 2 December · Save exact monthly budget targets

Actual Budget keeps the month, category, budgeted amount and spend distinct. Firefly III separates budget limits from booked transactions. Oron saves only the target and optional set-aside the student reviews for the selected month and currency. Category labels match the manual ledger after normalizing case and spaces. Compare integer amounts from recorded entries first, then add estimates as a separate scenario. The subscription forecast stays in its existing panel. An exact review permits saving or removing one target. A removed target retains an encrypted temporary receipt and scoped hash to block stale approvals. [Actual Budget API reference](https://github.com/actualbudget/actual/blob/master/packages/docs/docs/api/reference.md) · [Firefly III budgets](https://github.com/firefly-iii/docs/blob/main/docs/docs/how-to/firefly-iii/finances/budgets.md)

## 2026-12-02 · Return a verified web-approved workflow step to its original Telegram chat

Admission through the authenticated web action route records its surface in the same transaction that claims the one-use execution. The scheduled action watcher can then discover a directly verified receipt from a Telegram-origin workflow even if the web handler ended before its follow-on work ran. Reuse the original review, exact provider execution identity, run lineage, quiet hours and Telegram pair. A finished delivery leaves a bounded record at the existing watch key until that execution is too old to discover. Preserve older uncertain receipt recovery. A follow-on review still needs its own approval.

Treat a document's provider retrieval timestamp as a record of the fetch. Omit that single metadata field when testing snapshot equality. A successful identical refresh updates the sync timestamps without changing lineage. Changed text, provider timestamps, identity, coverage, other metadata and access still change or invalidate the snapshot. The signed scheduler refreshes evidence before it delivers action outcomes, so this distinction matters to an open workflow.

## 2 December · Let a joined member accept group ownership

GitLab promotes a successor before the former owner leaves. Nextcloud Deck updates board ownership in a transaction while keeping access to existing shared content. Oron gives the current owner a 24-hour offer to one joined member. Only that member can accept it, and either party can close the offer. Update ownership in the same revision check as the group state. Keep the existing tasks, plan and membership at handoff. The former owner can then leave through the ordinary member flow. A departure or revoked membership ends that candidate’s offer. [GitLab group ownership](https://github.com/gitlabhq/gitlabhq/blob/master/doc/user/group/manage.md) · [Nextcloud Deck transfer](https://github.com/nextcloud/deck/blob/main/lib/Service/BoardService.php)

## 2026-12-02 · Return a verified stand-alone action to its Telegram commitment

Extend the existing action-keyed scheduler to a verified web effect when the original commitment was already linked by the owner. Validate the exact review and its receipt before delivery. Reuse the original Telegram pair, quiet hours, and a bounded execution marker for one notice. An explicit Telegram status check which verifies the same web execution shares that claim, and observing an eventual recipient reply or task completion keeps its own finish condition. A new link to an already executed action supports status without a new proactive notice.

## 2 December · Review cancellation of one verified student Calendar event

Pipedream scopes cancellation to one exact event ID. The email-calendar-sync-engine guide uses a strong ETag to reject a changed event. Oron uses its last verified, directly created, upcoming private event and the student’s existing separate write consent. Before approval, check the exact ownership marker, organizer and visible event details, and exclude guests and recurring copies. Show the event and removal effect. Confirm once against the recorded ETag with Google notifications disabled. A matching cancelled tombstone is required to settle a receipt. An interrupted request and a generic missing result remain open for read-only verification. [Pipedream delete event](https://github.com/PipedreamHQ/pipedream/blob/master/components/google_calendar/actions/delete-event/delete-event.mjs) · [Calendar sync guidance](https://github.com/allodia-eu/email-calendar-sync-engine/blob/main/docs/agent-guidance/google.md#google-calendar) · [Google Calendar delete](https://developers.google.com/workspace/calendar/api/v3/reference/events/delete) · [Google Calendar conditional requests](https://developers.google.com/workspace/calendar/api/guides/version-resources)

## 2026-12-02 · Track the exact Gmail evidence used by a workflow

A whole-inbox revision can advance when an unrelated email arrives. A workflow may use a document-level fence when its live Gmail response matches every corresponding message in the current authorized import. Source sync records bounded message digests, and the workflow persists only the applicable digests and stable import grant. Owner, source access, connection, expiry and privacy fences still apply. A changed or removed message fails even if a revision was reused. A live result outside the current import and existing coarse references retain their snapshot fence. When resuming a verified Gmail read, fetch its saved message IDs in order rather than repeating the original query. Shared predicates cover workflow reads and atomic write and receipt checks.

## 2 December · Preview recipe ingredients before grocery review

Mealie imports structured recipe data. Tandoor uses shared parsing with publisher-specific support. The examined Hodmedod’s articles publish an Ingredients heading and ingredient lists. Start with those article links and read their published lists through a bounded source adapter. Keep original amounts and identify only exact names from the existing grocery catalogue. A student chooses the shop products, pack sizes and number of packs separately. Alternatives and preparation qualifiers stay visible for review. The preview shares the existing public publisher quota and retains no recipe or basket record. [Mealie source](https://github.com/mealie-recipes/mealie/blob/mealie-next/mealie/routes/recipe/recipe_crud_routes.py) · [Tandoor import discussion](https://github.com/TandoorRecipes/recipes/discussions/3243) · [Hodmedod’s recipe](https://hodmedods.co.uk/blogs/recipes/carlin-pea-pearl-barley-and-tomato-stew)

## 2026-12-02 · Let the turn model select cross-app workflows

The chat router owns whether an eligible owner turn starts a workflow. The same catalog offers a plan alongside ordinary replies and single tools. The plan tool declares supported writes in order and quotes each instruction from the current owner message. Validation checks literal grounding and preserves any explicitly recognized order. Unrequested, quoted or conditional writes are rejected. Provider scope, separate action approvals, readbacks, and durable stop/retry behavior remain code-owned. The model-first path does not fall back to keyword-triggered planning after a different selection. The legacy routing setting retains its existing entry point.

## 2026-12-02 · Let the router distinguish a Calendar continuation from a separate turn

An unresolved event stays available to the router until it expires or closes. A selected reply or read pauses that event, including an informal request without a question mark. A Calendar selection can use the owner's literal title as supplied, including punctuation. A title-only turn cannot contribute dates, times, notes or a venue. An explicit new event cannot inherit old fields, and a public detour must use only words from the current turn. Calendar creation still requires exact review and approval. The legacy route keeps its separate text-based behavior.

## 2026-12-02 · Let ordinary conversation navigate saved commitments

Register the existing owner commitment inventory in the ordinary model tool catalog, with a typed operation and a literal list position. The router sees whether a current list and another page exist. It receives no inventory rows or outcome text in routing history. The handler keeps the latest page as the only authority for a position, including across unrelated turns. An expired, fenced or missing page cannot expose an earlier page. The handler still resolves the exact commitment confirmation and independently checks its linked action. Telegram uses committed review metadata to bind the original scoped approval. No provider operation or approval authority changes.

## 2 December · Watch official GOV.UK apprenticeship announcements

Use the filtered Atom feed for the GOV.UK apprenticeships, traineeships and internships taxonomy. GOV.UK Finder Frontend documents its topic facet. A live comparison confirmed the unfiltered and filtered feeds share a feed ID, while only the filtered feed advertises the intended `rel=self` URL. GOV.UK describes the underlying Search API as unsupported. Miniflux demonstrates bounded feed reads and durable entry identity. Oron reuses its existing GOV.UK Atom parser and student watch state instead of adding another crawler or database.

The fetch checks the publisher’s robots rules, exact Atom self link and canonical article IDs. Keep the headline, original link and GOV.UK feed timestamp. Discard summaries and include Open Government Licence v3.0 attribution in the workspace and Telegram. The filtered topic covers government announcements. Individual vacancies remain a separate provider capability.

[GOV.UK Finder Frontend](https://github.com/alphagov/finder-frontend/blob/main/docs/faceted-search.md) · [Miniflux feed reader](https://github.com/miniflux/v2/blob/main/internal/reader/handler/handler.go) · [GOV.UK reuse terms](https://www.gov.uk/help/reuse-govuk-content) · [Published topic](https://www.gov.uk/education/apprenticeships-traineeships-and-internships)

## 2026-12-02 · Review a linked commitment in ordinary language

A linked Gmail, Notion or Drive source offers a typed commitment review tool alongside ordinary conversation. The selector receives the owner's current text with private URLs replaced by provider labels. Code keeps the target identity and admits only one direct source from the current owner turn. The selected operation can quote the owner's stated task and verify source metadata, or explicitly request one bounded commitment extraction from the selected body. Both use the existing provider scope, exact evidence, review, and confirmation. An unrelated message returns to chat. Prior exact review commands remain compatible.

## 2026-12-02 · Reopen a verified commitment by name from another chat

The ordinary turn model can request a status or a pending approval for one exact commitment title supplied by the owner. Resolve the same confirmed owner records as the numbered inventory. Accept an exact unique title and ask when more than one record shares it. Read status and post the review in the current chat while keeping the originating message, provider, commitment revision and action identity bound to the receipt. Reuse the existing one-use scoped Telegram challenge. Linking or stopping a commitment keeps its originating chat authority.

## 2 December · Bind Telegram step edits to the original study alert

Home Assistant gives each actionable notification a unique context for the run. Habitica keeps the next action and routine in an editable goal record. Oron combines exact alert identity with a versioned goal and a short, explicit review. Use the existing goal validator and receipt checks. A direct next-step edit updates the step without recalculating check-in dates or rewriting delivery history. The existing expiry segment retires unconfirmed draft tokens. Recent signed tests cover stale and forwarded replies and protect ordinary conversational setup.

[Home Assistant actionable notifications](https://companion.home-assistant.io/docs/notifications/actionable-notifications/) · [Habitica repository](https://github.com/HabitRPG/habitica)

## 2026-12-02 · Track a reviewed action against a commitment from another chat

A durable owner turn can bind one explicitly named direct action reviewed in the current chat to a unique confirmed commitment from another private chat. Retain the commitment's original conversation and its confirmation, and record the action conversation and its original review separately. The acknowledgement and binding share the existing guarded transaction. Provider verification and Telegram recovery check both lineages and the exact action payload. The binding leaves provider execution to the separate approval. Same-chat records use their original format. Whole-plan bindings keep their originating chat scope. D1 evaluates the nested proof in its own statement inside the append transaction, using a temporary claim that the same transaction consumes. Message-only source checks omit the recursion for record kinds they cannot reach.

## 2 December · Add an optional handoff to shared task completion

Vikunja models comments separately from task completion. Kanboard retains completion as a board action and can add a comment thread to a task. For Oron, a single optional handoff belongs to the assignee’s exact completion action. This gives peers context without another thread, alert, permission or external fetch. Show plain text to joined members under the current group revision. The note’s author can withdraw it. Existing leave and removal rules retire the former member’s contribution while retaining the completion status, including on future reinvites. Historical tasks remain readable without a completion record.

[Vikunja task model](https://github.com/go-vikunja/vikunja/blob/main/pkg/models/tasks.go) · [Kanboard task documentation](https://docs.kanboard.org/en/latest/user_guide/tasks.html)

## 2026-12-02 · Reopen a named plan in another private chat

The progress tool may resolve a uniquely named committed plan across the owner's private chats when both requests contain the quoted title. Unnamed requests keep the current-chat scope. Reuse the original run, receipts and action review challenge. A different-chat reply is turn-bound and checks the original conversation, exact run version, saved source and message lineage and, in Telegram, the current pair. The approval and outcome watcher use the original action and its run. This requires no new plan or provider permission.

## 2 December · Read scheduled public Luma events using structured metadata

Extruct reads structured metadata from a selected document. Google’s event format distinguishes active, cancelled and postponed listings with `eventStatus`. Oron reuses its bounded Eventbrite snapshot reader and strict scheduled-event validation. The real public LSE Luma listing identified one canonical event and explicit public visibility. The legacy lu.ma address redirected to the same luma.com path. Normalize only that known alias locally and require the published public signal. This keeps the student’s approval attached to one source and one event. Review captures the fields and source time without transferring full HTML, registration details or private links to Calendar.

[Extruct](https://github.com/scrapinghub/extruct) · [Event structured data](https://developers.google.com/search/docs/appearance/structured-data/event) · [Public LSE workshop](https://luma.com/xqp75m8n)

## 2026-12-02 · Track a whole plan against a commitment across private chats

An authenticated owner can link a saved commitment to one explicitly named reviewed plan. A cross-chat link uses the exact quoted name for each item looked up outside the current chat. Retain the commitment, plan request and review, and link acknowledgement under their original conversations. Reuse the bound workflow and action store, including separate approvals, revision checks and provider readback. The acknowledgement and link commit together. Earlier same-chat bindings retain their existing representation and receipt checks.

## 2026-12-02 · Route attached booking requests and Calendar review replies through the model

An accepted owner request for a provider booking from a file gets a read-free explanation tool and a clarification option. It cannot select the Calendar review tool. Prepare, correction and cancellation text for an active sourced Calendar review use its existing tool before reloading any evidence or mutating a draft. Keep the original message and its bound review as authority. The selector for those scoped turns receives the owner text with credentials redacted, without file contents, earlier chat or the saved review. Attachment validity and owner identity stay in transport, and Calendar writes still require their separate approval.

## 2 December · Save a selected public deadline as a private commitment

Nextcloud Tasks models a task with its own due date. Oron uses the existing private commitment for that deadline and lets the student separately choose a follow-up. A selected public source supplies dated evidence, while the student supplies the task and approves the editable fields. Show the original evidence alongside any corrected dates. [Nextcloud Tasks](https://github.com/nextcloud/tasks)

Read one supported HTTPS page after consent. Check robots, text size and response type, and keep separate publisher rows separate during extraction. A clock needs explicit time evidence. The same expiring, student-bound review controls save, replacement and discard. A saved item can appear in Your day without having a scheduled follow-up. Save the selected excerpt, source URL and checked time alongside the encrypted private commitment.

## 2026-12-03 · Stop a named reviewed plan from another private chat

The stop tool resolves a unique exact quoted title across authenticated owner chats. “This plan” and “latest” keep the current-chat scope. Save the acknowledgement in the invoking chat while comparing the original chat, review messages, current run, pending action versions and Telegram pair. Cancel the plan and close its unattempted actions in the same transaction. A claimed provider action retains its execution and receipt, and can be checked on demand without restarting the plan.

## 2026-12-03 · Resolve missing and repeated local times consistently

Use the existing shared time conversion for Calendar, scheduled jobs, briefs and follow-ups. A nonexistent wall-clock minute resolves to the first valid minute after the gap. For an ordinary Calendar conversion, preserve the exact instant already selected when a wall-clock minute occurs twice. Quiet hours must end at a future instant when the current instant is inside the window. If the preferred occurrence of its end is already past during a repeated hour, use the matching future occurrence. Delegate scheduled jobs to the shared quiet-hours calculation so the boundary is implemented once. Keep the time-zone database in the platform and reuse a bounded pool of formatters across conversions.

The forward-only fallback starting from the final conversion estimate can skip part of a gap. Search between the two estimates that straddle an ordinary forward clock change, and keep the existing bounded fallback for inputs without such a bracket. The general signature, existing exact-time choices and persisted representation stay compatible. Test every wall minute in the documented London, New York, Lord Howe and Apia gaps, and exercise both occurrences of quiet hours around an autumn clock change through fixed transition data.

## 2026-12-03 · Return a turn claim's own fence from the write

A pending turn grants authority to the holder of its current fence. Reading the turn after a successful claim can return a different claim's fence when the request pauses across expiry, reconciliation and a retry. Return the fence and conversation ID from the same SQLite UPDATE that created them. A worker delayed after that write holds only its original fence, so the existing write guard rejects it after the next claim. Preserve the failed-claim re-read, queue order, admission limit and receipt behaviour. D1 already supports UPDATE RETURNING through the prepared statement's first result. Build and regression checks use the existing SQLite turn fixture and production statement.

## 2026-12-03 · Index durable turn state and sequence by conversation

The old owner-and-kind lookup could scan completed receipts across the owner's conversations on every successful claim. Use partial indexes on turn records for owner, conversation and state or sequence. The claim makes its existing open-state restriction explicit so SQLite can use the first index. The separate sequence index supports allocation without filtering away retained receipts. Both indexes apply to existing records on migration. Track database pages alongside paired latency measurements to account for their storage cost.

## 2026-12-03 · Use the nearest configured quiet-hours end during an autumn fold

When the chosen exact wall instant is the second occurrence, the same end may also fall earlier on the current offset. Compare the ordinary selection with the instant derived from the current offset. Accept that candidate only when it is in the future, it precedes any already-future preferred instant, and a round trip produces the exact configured wall minute. This picks the earliest matching future end in an ordinary two-offset repeat. Tests cover both London occurrences and preserve the existing New York and Lord Howe selections for ordinary Calendar conversion.

## 2026-12-03 · Route a matched sourced Calendar review with its binding

When Oron has matched the owner's explicit control to its sourced Calendar review, the router gets a fixed instruction describing that binding. The model receives the original redacted message and an empty history and attachment list. The handler retains the event fields and checks the original control, exact review and available evidence. Any Calendar write still requires a separate approval. Attachment requests for provider booking use their distinct scope.

## 2026-12-03 · Preserve the difference between no Calendar offer and legacy metadata

A Calendar check stores an explicit offer list, including when it has no offers. Incomplete results omit a fresh check time and retain their completion state. A reply that refers to the latest result can select only that result's saved offers. Older rows with a fixed time and no modern evidence retain their compatibility path after a fresh Calendar read; a saved incomplete status suppresses that path. Non-empty intervals alone enter the busy projection used for availability.

## 3 December · Recover the outcome of a reviewed ride handoff

Uber’s open-source SDK passes trip parameters into Uber and requires provider permissions for API requests. OpenTripPlanner can combine public transport and mobility services in one itinerary. For an Oron handoff, keep the existing route review and let the rider check Uber for the result. Saving a rider report makes the trip recoverable in its original private chat. The report carries the reviewed place labels and a handoff ID. It has no fare, payment, provider receipt or booking authority. [Uber iOS SDK](https://github.com/uber/uber-ios-sdk) · [Uber ride request options](https://developer.uber.com/docs/riders/ride-requests/introduction) · [OpenTripPlanner](https://github.com/opentripplanner/OpenTripPlanner)

Store outcomes with the existing private chat messages. A signed text command can read the latest handoff in that conversation. An explicit report acts on its exact ID. Use the same chat append to save the report and its answer, and check that the record being updated is still the latest. When the rider is unsure, direct them to Uber Activity before trying another request.

## 2026-12-03 · Recover a direct action across private chats

The action receipt watcher now compares its conversation to the saved direct action scope. It uses the original commitment conversation for links saved without a separate action scope. Reuse the same watch identity and receipt adapters. This keeps both chat lineages intact without copying the commitment or changing records already saved. An independent provider read still controls settlement, and the original Telegram pair and quiet hours still control delivery.

## 2026-12-03 · Validate one-shot dates and identify repeated-hour endpoints

A one-shot job accepts only a date that round-trips through UTC midnight as the same ISO date. This rejects impossible input before persistence and keeps conversion of valid dates in the owner's time zone. Availability and booking share a range formatter which adds both GMT offsets when a positive range looks equal or backwards on the same local date. Both fixes have witnessed failures on the original source and passing entry-point checks after correction.

Removed selectors for the retired Source Picker, Brief follow-up panel and Learning panel, along with repeat declarations that lost resolution to identical later values. Retained 2,200 active declarations in cascade order and all seven keyframes. Six deterministic compiled browser cases and two existing browser tests verified the remaining styles.

## Linked Obsidian notes in owner retrieval

Use the existing saved source snapshot as the boundary for wiki traversal. The Markdown adapter builds a request-local index over eligible vault candidates and resolves typed evidence and related links. A deterministic traversal augments the existing keyword search with bounded, connected evidence. This extends source ranking without a new database, remote query, or model setting. The tradeoff is a bounded parse over the vault bodies Oron already reads. The existing import and retrieval limits still apply. Reconsider a persistent index only if profiling shows this work dominates retrieval. Keep vault evidence attached to ordinary source revisions and forgetting guards.

## 2026-12-03 · Dispatch private ride outcomes through the workspace model

Status and report commands previously bypassed selection. Add read and record as separate workspace tools and send only a neutral task description. The local handler still requires a signed matching instruction, the latest exact handoff and current Telegram pairing. The original wording, places, ID and reported outcome stay private. Clarification or a different choice leaves the local report untouched. The storage format and provider permissions remain the same.

## 2026-12-03 · Keep schedule identity and retry limits through time conversion

A workout shifted past a skipped civil date can recover its original label by checking that the previous date's slot resolves to the exact saved instant. A configured slot on the effective local date still takes precedence for a collision at the same instant. The schedule stores one occurrence per epoch and simultaneous distinct sessions would require a separate identity change.

Both forms of the scheduler HTTP Retry-After header use the existing capped delay. A date-based response must respect the same ceiling as a numeric response. Topic and ordinary scheduler lanes keep independent retry state.

## 2026-12-03 · Specialize the Sources picker to the shipped interaction

The single production consumer uses one inline combobox over a static provider group and its source list. Keep that behavior in the Sources component using the existing base combobox, Card and ScrollArea. Preserve provider grouping, focus, scrolling and accessibility. The removed generic component tree supported unused inputs and presentation modes. Keep the REUI license and attribution. The paired build and browser checks cover mobile, RTL, search, navigation and long source lists. The existing leaf Enter behavior has a separate test and correction path.

## 2026-12-03 · Select the highlighted source with Enter and keep the first search edit

Use the currently active leaf option for unmodified Enter so the same selection and focus operation handles pointer, touch and keyboard. Existing Base UI provider navigation still handles branch Enter. IME composition keeps its native key handling. Retain the query and visible level when typing opens the picker. Pointer opening still reveals the last selected provider, and Back and clear preserve their established roles. Fixture Chromium tests exercise both repairs and the existing RTL and mobile behavior.

## 2026-12-03 · Give the sourced Calendar router the confirmed review binding

A recognized follow-up for an owner-bound attachment review passes a fixed binding instruction to the router. The scoped model call receives the original redacted control and the existing empty history and attachment list. The handler keeps the event details and validates the review. External Calendar writes still require a separate approval, and provider-booking requests use their separate scope.

For an explicit Calendar request that refers to an accepted attachment, the router also receives a fixed read-only review instruction. This authorizes the existing handler to inspect the attached event before asking for missing fields. It does not prepare a draft or accept an approval.

## 2026-12-03 · Reopen an expired check for an active plan

Use the existing signed model-selected progress request to issue a fresh readback for the one attempted step blocking the plan. The button binds the exact action revision and reviewed execution. The callback rechecks the original plan and evidence before reading the provider. A verified step can open the next approval through the existing runner. A stopped plan keeps its existing read-only recovery and a new approval still requires its own tap. Already issued unscoped action challenges keep their original behavior until they expire.

## 3 December · Start a YouTube upload watch from one public video

RSSHub dispatches YouTube subscriptions through an exact channel ID. Use the same distinction in Oron. The video identifies the publisher at review. Confirmation pins the verified canonical channel to the existing upload feed, and future checks use that feed. YouTube documents channel IDs as stable identifiers for channel pages and publishes a channel feed for upload notifications. [RSSHub YouTube channel route](https://github.com/DIYgod/RSSHub/blob/master/lib/routes/youtube/channel.ts) · [YouTube channel URLs](https://support.google.com/youtube/answer/6180214) · [YouTube feed notifications](https://developers.google.com/youtube/data/guides/push_notifications)

YouTube restricts automated reading of watch pages, and its robots policy disallows polling the common channel Atom URL. Use Data API `videos.list` to match the exact video ID, explicit public status and channel ID. Require a server-configured key. A video-derived watch retains its API-only setting and uses the existing Data API uploads reader to establish a silent baseline. Meta and X recurring source access have separate approval and credential requirements. [YouTube terms](https://www.youtube.com/t/terms) · [YouTube robots policy](https://www.youtube.com/robots.txt) · [Video API](https://developers.google.com/youtube/data/reference/rest/v3/videos/list) · [Facebook Page access](https://developers.facebook.com/docs/graph-api/reference/page/) · [X post search](https://docs.x.com/x-api/posts/search/introduction)

## 2026-12-03 · Compute the legacy workspace attachment boundary once

Existing history associates unspecified context flags with the presence of an earlier attachment. Use the earliest attachment creation time for the exact owner and conversation. This retains inclusive timestamp ties and explicit context flags. Index only rows with a nonempty attachment array, and preserve cursor order and all saved records. Local D1 migration, paginated generated fixtures and repeated source-paired state checks verify the change.

## 2026-12-03 · Consolidate read-only student TfL request execution

Tube arrivals, bus arrivals and cycle hire share admission, structured request handling and an after-read workspace and connection check. The registry retains each route's path, enabled predicate, provider module and error text. Valid requests pass the existing input and abort signal to their provider. Completion and provider failure use the same final access check. Three existing route suites and 45 differential fixture comparisons cover the consolidation.

## 2026-12-03 · Keep sentence punctuation outside public browser addresses

Use the shared chat URL parser for exact web and Telegram reads. A bare link can end a sentence, and an explicitly delimited link preserves its literal path. Preserve the surrounding task text and keep the existing one-link and approved-origin requirements. This prevents a false browser startup failure when a valid public path is followed by a period in chat.

## 2026-12-03 · Share bounded feed parsing and keep configured scheduler cadence

The GOV.UK and publisher readers use the same bounded complete-body UTF-8 reader and XML token decoding. Each reader keeps its own source policy, feed shape, projection, error wording and acceptance bounds. Existing fixtures and direct old/new parser and mocked-transport comparisons verify equivalent behavior.

For unhinted retryable failures, the autonomous scheduler retains its configured base interval as a floor. A base interval above the retry cap therefore stays at that configured cadence. Explicit numeric and HTTP-date hints retain their existing normalization and ceiling. Topic and ordinary progress remain independent. The bounded scheduler model also records the distinct meaning of policy delay and already armed manual wake timings.

## 2026-12-03 · Use one indexed attachment boundary in history and recall

Use the same attachment predicate in strict recall, adjacent context and workspace projection. Recognize old encoded arrays and fence uncertain legacy text. Use the existing unreleased partial index for these checks and use a direct tuple comparison for the immediate chronological neighbor. The focused comparison gives the same match and pagination results for valid representations. [Verification](oron-engineering-20261203/indexed-recall-invariants.md)

## 2026-12-03 · Share guarded student request handling

Use one dispatcher for the exact gated JSON POST routes. Retain route-specific failure messages and before-response checks on both successful and failed operations where already required. Neighboring mixed-method routes share the initial grant lookup and keep their local completion checks and handlers.

## 2026-12-03 · Recover Google Tasks in the approved list

Send the one approved write to the inspected list ID and use the same list for recovery after a lost response. The mutable default alias stays in the saved draft. A complete marker scan supplies a candidate, and a direct read confirms the same non-deleted ID, title, notes, execution marker and due date before the original workflow advances. Use the web link returned for that task when present. Keep the Google Tasks dashboard as the existing fallback when Google supplies no exact link. [Google Tasks get](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/get) · [Task resource](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks)

## 2026-12-03 · Preserve reviewed outcomes and recover Calendar reservations

Settle a late provider response for the same execution ID using the current revision. Preserve already verified receipts and make Calendar failure and reservation release one ordered D1 batch. Transfer a pre-claim reservation only with durable proof of cancellation under the same owner and canonical identity, with no execution ID. [State traces and fault injection](oron-engineering-20261203/reviewed-action-invariants.md)

## 3 December · Move keyless YouTube channel watches to Google push

Use the documented Google PubSubHubbub subscription for an exact public channel when a saved watch has no Data API credential. Keep the video-link verification and keyed channel integrations on the Data API. Add a signed callback adapter that produces the existing publisher snapshot contract from D1. The callback owns provider verification and ingestion only. The owner and student schedulers retain consent, cutoff, quiet hours, deduplication, recipient binding and delivery receipts. The signed review pins the chosen transport. A key appearing after a push review leaves it on push. An API review that loses its key waits for a fresh review or the connection to return.

A server-only lease per channel holds an opaque callback capability and a sealed HMAC secret. A confirmed, current watch can register a reference and start a finite lease. Retry and renewal use a durable compare-and-set claim. Maintenance rechecks the remaining eligible watches before renewal, unsubscribes an unused channel, and lets expired capabilities fail closed. A new or recovered lease admits only videos whose publication and arrival follow verified activation. Each watch further fences the date it began or resumed. A verified lease can be empty and valid. An unverified or expired lease needs a retry and preserves the watch's last successful baseline. Google can delay or omit notifications. [Google YouTube notifications](https://developers.google.com/youtube/data/guides/push_notifications) · [Google hub](https://pubsubhubbub.appspot.com/) · [PubSubHubbub 0.4](https://pubsubhubbub.github.io/PubSubHubbub/pubsubhubbub-core-0.4.html) · [Open-source Ballerina subscriber](https://github.com/ballerina-platform/module-ballerina-websub)

## 2026-12-03 · Index saved document parents

Use a partial document index with owner, exact parent identity and update time. Preserve text affinity, tied capture order, current source guards, and exact raw equality for old-generation cleanup. Small refreshes cost about 1.44 ms more at the median in SQLite; large prior history makes the indexed cleanup faster. [Verification](oron-engineering-20261203/source-parent-index-invariants.md)

## 2026-12-03 · Share student read and complete-response handling, and rotate attachment cleanup

Use the shared student request controller and TfL read mechanics where the caller's provider-specific limits and errors stay explicit. Keep semantic decoding outside the bounded byte reader. Attachments use an explicit target list or an omitted-list conversation intent. Failed storage and acknowledgement steps rotate within the owner queue, including for damaged rows. The saved deletion targets stay unchanged through retry.

## 2026-12-03 · Bind quoted Calendar edits to the full provider title

Persist the exact quote in the existing Calendar task state. Remove quoted content when interpreting the date and requested operation. Separate exact matching from the conversational person matcher, and recheck the raw provider title on the exact event before drafting. Scope model selection to the existing Calendar edit operation while retaining the owner’s title, date and location in the handler. Preserve the legacy edit path for requests that name a person without a quoted event title.

## 2026-12-03 · Seek on saved commitment confirmations

Look up the corresponding assistant message through a sparse partial index. Preserve the observed old creation or update order where a legacy commitment has more than one associated confirmation. Keep explicit receipt and review guards and the original text-affinity behavior. [Proof and benchmarks](oron-engineering-20261203/commitment-confirmation-index-invariants.md)

## 2026-12-03 · Reconcile interrupted workflow drafts and share exact watch transitions

Use the existing workflow action key to distinguish an interrupted acknowledgement from a conclusive rejection. An unavailable lookup cannot authorize another attempt. A matching existing draft can recover at the invocation limit. Keep typed action and connection rejection behavior. Use one owner social watch lifecycle while preserving the separate Publisher and Search persistence order. [Workflow proof](oron-engineering-20261203/workflow-draft-acknowledgement-invariants.md) · [Watch parity](oron-engineering-20261203/owner-watch-lifecycle-parity.md)

## 2026-12-03 · Bind Google observations to the action’s original approval

Apply the Google Tasks grant check to Gmail reply follow-ups through the observer adapter. Before token acquisition and provider reads, match the connection and permissions recorded in the approved action. At proof, source and notice time, use that action’s approval hash even for older Gmail proof rows. A different grant keeps unverified work open, suppresses evidence and discloses the connection issue in status. Reusing the exact original grant preserves ordinary retry. This keeps provider and scheduler responsibilities intact and leaves verified completion history intact.

## Share student Google review mechanics

Calendar and Gmail review routes share OAuth callback admission, request handling, encrypted record loading and exact compare-and-swap helpers. Keep feature and grant check order, provider scopes, connection and source fences, exchange rollback and provider-specific settlement in the callers. Qualify changes with the exact HTTP, durable state and synthetic provider differential in addition to native route fixtures. [Differential runner](../site/tests/student-google-review-differential.mjs)

## 2026-12-03 · Require Gmail receiver authentication for recipient replies

Use one receiver-reported Gmail DMARC pass for the exact From domain in the reply and decision providers. The shared header check rejects absent or ambiguous Gmail results. The provider still checks the exact mailbox address, original Sent receipt, thread and execution reference. Older completed commitments keep their saved state. A requested legacy source requires an exact fresh read under the original grant. Automatic notices require stored evidence of the new check. [Gmail thread metadata](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/get) · [Authentication-Results](https://www.rfc-editor.org/rfc/rfc8601.html)

## Reuse the winner of a Calendar reservation transfer

Use a shared owner-scoped winner lookup for both existing Calendar transfer cases. Keep fresh approval, distinct action ownership and the exact removal proof at the current authority boundaries. Recognize only the exact historical pre-claim failure with no retained approval, execution or receipt for recovery. This avoids a broad eligibility change for generic failed or attempted records. [Bounded proof and regressions](oron-engineering-20261203/reviewed-action-invariants.md#duplicate-approvals-after-verified-calendar-removal)

## Seek due follow-ups by effective time

Index the existing eligible timestamp expression and use it in the signed scheduler’s ordinary bounded read. Keep the confirmation and pairing predicates outside the index and in the same selector, and retain the existing atomic write guards. No parallel record format or scheduler state is introduced. [Signed regression and proof](oron-engineering-20261203/followup-delivery-index-invariants.md)

## 3 December · Add confirmed commitments to the student agenda

Use the existing private commitment projection to show deadlines and distinct follow-ups in Your day. Keep the existing full unfinished list for items outside the selected day. Home Assistant's Todoist calendar uses explicit due windows and separates task state from presentation. Reuse Oron's saved local times, status, source identity and private workspace controls. [Home Assistant Todoist calendar](https://github.com/home-assistant/core/blob/dev/homeassistant/components/todoist/calendar.py)

Extend the reviewed Telegram agenda with a separate, default-off commitment count. Count each currently unfinished commitment once when its deadline falls before the end of the chosen local day, or its scheduled follow-up falls during that day. Include earlier unfinished deadlines so they remain visible. Only the aggregate leaves the private workspace. Existing agenda schedules, reminder counts, Calendar access and on-demand Telegram privacy keep their previous behavior. Recheck the owner's enrolled workspace, reviewed private chat and exact selected record revisions before handing off. A commitment source that cannot be checked gets an unavailable label, never a zero count. [Zulip digest](https://github.com/zulip/zulip/blob/main/zerver/lib/digest.py)

## 2026-12-03 · Recover a verified workflow action after storage interruption

Use one action lookup for saved IDs and stable draft keys. Return missing only for the action store's explicit 404 and propagate temporary failures. The watcher retries advancement of the same run on its existing next-review interval after provider verification. Keep the saved receipt and lease authoritative. This prevents a read failure from making the plan terminal or restarting an earlier action.

## Share common Bluesky and Mastodon transport work

Have the adapters configure the common read envelope while retaining their URL permit rules, response decoding and typed outcome mapping. Reuse one refresh function for the student watch list to keep initial rendering and explicit reload under a common sequence fence. Keep the exact provider replay in the repository and qualify the student UI through its normal Chromium fixtures.

## Filter Telegram image eligibility before limiting the result

Use the stored exact image ID for explicit lookup. Limit implicit candidate selection to two after owner, pair, expiry, privacy, opt-in and claim checks. Use the authoritative stored link inside the cleanup statement to avoid deleting fresh references based on a stale caller view. No provider, model or retention setting changes. Qualify with the authenticated synthetic webhook and a migrated local D1 database.

## Share exact model transport and seek action recovery candidates

Consolidate duplicate structured response requests and quota writes under the original model and configuration contracts. Verify requests, outcomes, parsing and grant fences with frozen-provider fixtures. Store the existing action recovery query predicates in sparse indexes. Both recovery paths retain their exact ordering, timing limits and durable approval checks.

## 2026-12-03 · Continue restaurant detail questions from ordinary Telegram messages

Keep a short-lived pointer to the most recently delivered dining message for each linked pair. Offer a dedicated model operation only for an open detail question. The router sees which field is missing, and the handler owns the original values. Recheck the exact pointer, pair and workflow revision before recording the owner's text. Confirming or declining a proposal, consenting to a search and checking an approval still require their existing reply bindings.

## Compare only Telegram connection fields before removing them

Resolve the bot from the original owner snapshot. Recheck before remote deletion and use a scoped JSON update for final local removal. Include a signed pairing revision to distinguish separate pairings with the same actor IDs. Keep credentials and provider state out of user-facing errors. Treat remote deletion without an acknowledgement as uncertain and leave the local connection unchanged.

## Indexed workflow history and shared bounded response consumption

Workflow reads use indexed expressions with the same SQLite comparison, filtering and ordering as the previous scans. Sparse write overhead remains part of acceptance. Connector reads share byte accounting and reader cleanup while each adapter retains its own content and error policy. Exact before-and-after traces protect those contracts.

## Scope Telegram setup readiness to its verified credential

A positive provider readback for a stale connection cannot verify a successor. Registration and disconnect share the scoped settings comparison and merge only their own fields. New disconnect revisions distinguish an acknowledged removal from an absent record. Telegram orders already dispatched requests independently of this local generation.

## Reuse the workflow request index at first commit

Order sparse equality keys by owner and request marker before conversation identity. Keep the existing owner-wide duplicate restriction inside the atomic append. Adjust migration 0011 before any production environment has applied it.

## Retire Telegram pairing codes with a connection change

Use the local conditional owner update to advance the link revision after verified token replacement or acknowledged disconnect. Retire a previously issued code in the same database batch and compare the revision when issuing or redeeming a current code. The provider orders changes already in flight independently of the local database. Field-scoped Settings writes avoid restoring a stale connection and preserve complete values for submitted objects.

## Retire unregistered booking and polling code

Delete the unused invitation prototypes and former direct YouTube Atom reader while preserving their original tests in a pinned Git archive. Production invitations use the signed chat and reviewed Calendar actions. Current source and evidence behavior is covered through those signed entry points.

## Archive direct YouTube Atom polling regressions

Delete the unreachable direct Atom polling adapter and retire its two test references. The archived old redirect fix preserves exact first-parent and fix evidence. The current adapters keep their redirect and verified-source policies.

## Retire the unregistered email invitation workflow

Keep the signed owner chat and reviewed Calendar actions as the invitation entry points. Remove the two source modules whose only consumers were their prototype tests. Preserve the original 43 cases through an immutable Git replay, and run active properties at the Gmail transport and signed chat and approval handlers. [Retirement evidence and reproduction](oron-engineering-20261203/invitation-workflow-retirement.md)

## Avoid one durable read per learned-memory anchor

Use a bounded exact-key workspace read and share same-key results in the returned order. Slim only unused fields from strict JSON. Split only when the database reports an oversized result and keep the original failure for a single oversized record.

## Keep MIME traversal separate from projection policy

Reuse one owner Gmail MIME traversal and inert HTML token visitor while preserving the caller-specific joining, per-part link deduplication, and Calendar attachment evidence.

## Fence consent settlement and batch legacy note reads

Keep the owner Google claim through external token exchange, and require it for settlement. Disconnect retires the claim atomically with credentials. A rescue callback retains its original expiry and cannot restore a completed disconnect.

Bound legacy note hydration by distinct typed keys per request and split only a D1 oversized result. Keep the existing owner/generation checks and don't cap explicitly selected older notes.

## Admit a natural Calendar-only instruction for an offered event

Use the latest affirmative instruction and an explicit Calendar destination. Keep the short Calendar copy command and reject mixed and negated directives. An ambiguity or missing details still requires clarification before an owner can prepare a draft.

## Resolve a memory conflict in one storage transaction

Require the captured conflict when recording an accepted version or updating a memory. Consume the conflict only after the scoped update succeeds in the same batch. Keep uses the same exact conflict identity. Read status with a grouped job inventory and bounded snapshots while retaining the existing evidence checks and legacy bindings.

## 10 December · Change the target of an existing price watch

Use the reviewed watch settings flow for a new GBP target on the same exact UK variant. The approval keeps the existing watch identity, size, source, destination and price history. A changed target clears an alert still waiting under the old condition. It preserves delivery receipts. This uses the existing version and operation receipt instead of creating a replacement watch with a second schedule. The next fresh shop read can qualify only by crossing the new target from its preceding verified in-stock price. [changedetection.io watch API](https://github.com/dgtlmoon/changedetection.io/blob/master/docs/api-spec.yaml) · [PriceWatch detection](https://github.com/ikergoncalves/PriceWatch/blob/main/src/pricewatch/detection.py)

## 10 December · Verify Hoopsfix clothing variants before watching prices

Use the existing reviewed retail watch for a second merchant. Accept a public Hoopsfix link that identifies one supported clothing size. At review, resolve the published parent product and verify its exact child variant. Each scheduled read checks the saved child ID, parent ID, size, canonical link, fresh quote, GBP and stock evidence. A different listing or variation needs a new review. The first successful in-stock read remains silent. The shared scheduler keeps its existing crossing, quiet-hour, consent and receipt checks.

The one-time catalogue search already verifies parent and child products but searches several products. Scheduled monitoring reads the one approved child instead, with a separate merchant lease and the existing bounded read allowance. Keep legacy SwiSh records and targets readable. Follow the Store API’s published product and variation contract and keep the source adapter separate from the shared price history. [WooCommerce Store API](https://developer.woocommerce.com/docs/apis/store-api/resources-endpoints/products) · [PriceWatch](https://github.com/ikergoncalves/PriceWatch)

## Keep commitment read permission tied to the active revision

Recheck the revision, action evidence and approval grant before acquiring Google credentials and before each provider request. A scheduler claim limits duplicates but cannot authorize a read after a signed stop. Status checks of legacy proofs use the existing revision guard because equivalent stored JSON can serialize differently. The final completion still requires the exact claimed plan and verified provider result.

## Bind Luma follow-up reads to the reviewed Gmail connection

Use the claimed record, original review, consent and read scope before resolving a token and again before the private Gmail search. The storage claim still limits duplicate reads, and the guarded save confirms the proof belongs to the original review. A reconnect during the claim can otherwise cause a query in the new mailbox even when the save rejects its result.

## Use one database admission point for memory acceptance

The conditional update checks exact memory and review identity, eligible evidence, suppression, and the source deadline. The following statements use the update outcome to record history and consume the review. One database clock decision avoids a second expiry check splitting the write from its audit history.

Use that admission point during automatic learning and reindexing as well. A timestamp captured while fetching evidence can age before D1 receives the mutation. Record automatic history after the guarded write so a lost compare-and-swap or a competing duplicate cannot create a version for a replacement that never occurred.

## Reuse the evidence for a pending booking choice

A vision call cannot resolve a recognized offer while the owner’s latest correction leaves the booking versus Calendar choice pending. Keep the established evidence from one attached file after loading it again, and retain the current owner detail for a later Calendar review. Any explicit Calendar choice or other evidence source continues through full extraction.

## Preserve named Card variants around the shared hook

Retain the exported component definitions around one private rendering hook. Variants continue to own their slot and class strings. This keeps established component identities, Base UI composition and the styling pipeline while removing repeated render bodies. If another variant is needed, it can supply its own defaults to the same hook.

## Rank and count wiki evidence from one SQLite snapshot

Separate reads let the wiki compiler compare a count and sample from different database snapshots. A refresh can also produce the same count as the originally selected capture. Count and rank the guarded index together, then compare the returned generation with the selected sources. Keep large bodies outside the window and remove learning-only text from the sampled transfer because wiki compilation only uses the excerpt and its evidence metadata.

## Preserve provider read timing and traversal policies

Share synchronous request builders and response projections. Keep awaits at the original callers so Gmail detail reads start with the same concurrency. Keep Notion continuations behind their same-depth siblings and ahead of descendants. Separate depth queues express that order without a map of queued levels.

## Use one clock and one eligibility decision

Decode supported source deadlines as instants. Preserve numeric epochs and ISO offsets and compare them at the database evidence boundary. Normalize fractional ISO timestamps to the app's millisecond representation. Use one guarded wiki insert so all pages share an admission decision, even when the expiry is close.

## Keep provider behavior beside the shared watch runner

Share watch setup and receipt transitions to remove duplicate authority checks. Keep the send format, lease duration, baseline policy and treatment of uncertain delivery with the existing provider path.

## Group conversation write guards inside each statement

The precise deadline predicate increased the expression depth of conversation appends. Group the guards inside each statement to keep the same conditions and bind order within Workerd's limit. Splitting eligibility into a separate read would allow the conversation or evidence to change before the write.

## Publish complete Mac vault snapshots

The Mac can read the vault and the hosted Worker can verify which evidence is current. Filesystem events alone can be missed during sleep, file replacement, or reboots. Poll the enrolled vault on the Mac and publish a snapshot through the existing authenticated service. A short staging lease, immutable batches, a manifest digest and one transaction keep incomplete and reordered runs from retiring valid captures. A rename replaces its path identity and the old citation stops resolving. For a missing path, erase its capture and retain a content-free retired revision. Existing lineage guards prevent reusing the withdrawn evidence and historical chats stay readable. The bridge writes only its own exports and state. Polling has a bounded delay while the Mac is awake and connected.

## Preserve both vault authorization checks

Use the documented Sites service bearer for private Dispatch and keep the vault pairing token for Worker authorization. Supply both only to the enrolled Site and reject redirects. Store the bearer separately in an owner-only file on the Mac so a service credential rotation preserves the device enrollment and vault staging rules.

## Check retired vault lineage through the existing recall guard

Share the owner-scoped lineage query between guarded writes and bounded message recall. Use a partial index for the retired source marker so the fast check requires neither an owner-wide source scan nor a separately maintained marker cache. Keep the history read outside this context filter.

## Overlap independent capability probes

Start Notion after the settings snapshot and collect its result with the Google checks. Both results already use that snapshot and retain provider-specific failure messages. Keep the target verification closest to the action write because a destination can change after approval.

## Share Calendar paging and keep distinct evidence policies

Use one bounded Events transport for agenda, availability and anchored invitations. Apply each reader’s existing deadline and account guard timing. Keep invitation matching and eligibility decisions with the caller.

## Use a shared renderer for plain HTML slot wrappers

Keep each public component function and pass its native element and defaults to one renderer. Repeating JSX would keep the prop-order and class-merge logic in each family. A factory could also share the rendering but would change how these exports are defined. Compare the named functions through a pinned Chromium build that checks markup and interaction.

## Pin direct wiki versions in ordinary chat

Capture the source note version with its timestamp because the same millisecond can hold more than one edit. Use that proof after synthesis, in the guarded write and in receipt recovery. Old timestamp-only proofs keep timestamp checks. ID-only receipts keep the current source graph checks. Earlier nested dependencies omitted from stored provenance remain a separate contract.

## Share the compatible feed cursor loop

Share the projection used by student GOV.UK and general publication feeds. Keep Lemmy's parser and ordering separate because they admit a different cursor sequence. Keep provider calls and send claims in their existing paths.

## Check the owner privacy revision on learning reads

Learning combines outcomes, proposals, traces and answer detail from stored evidence. Reuse the workspace revision check so all may be published at a verified owner revision. Keep correction-anchor recovery between guarded reads because the recovery can write and a changing revision can repeat a read.

## Share verification of purpose-bound Gmail source proofs

Use one claim decoder and exact message verifier for Calendar capture and private commitments. Keep the existing signing purposes and product eligibility checks, including the extra study selection in commitment proofs. A universal proof would let a token issued for one product be replayed in the other. This change preserves existing encrypted claims, requires no migration, and keeps product review and execution under their own controls. The generated claim matrix and compiled signed Gmail fixtures cover both products.

## Erase workflow answers with their exact conversation origin

Check the captured original message and conversation when reading the public run. Remove the directly derived host answer in the existing erase transaction, where retries can retain the exact content-free IDs and the earlier root is still available. Reading every host thread cannot recover a persisted preview safely by itself. Preserve an existing independent preview whenever the retained latest answer still verifies its text. Earlier completed erases and deeper ancestry need separate recovery evidence.

## Share the claim for two private WhatsApp continuation prompts

Keep the stored meeting and owner-source prompt formats and admission policies. Their existing identity, atomic claim, strict recovery lease and ciphertext cleanup can use one operation. A uniform message rule would either admit forwarded time clarifications or reject supported owner-supplied evidence. Preserve the distinct policies, ID namespaces and time limits, and verify the SQL and exact outcomes on both old row shapes.

## Close the workflow erase over all proved descendants

The first answer in an exact workflow chain can itself be recalled by a separate run. Materialize the recorded identity edges before the erase deletes any of their messages. In the same final transaction, traverse the graph with a distinct result to handle both branches and cycles, save only the reached IDs and remove their displayed copies. This covers newly executed origin erases with retained lineage. Older completed erases whose original messages are missing need separate recovery.

## Index the exact chronology used to find chat search candidates

Use a message-only SQLite index ordered by the existing creation time and record-ID tie-breaker. A frequent term can satisfy the existing 200-row candidate window without examining old turns or sorting the workspace. A rare or absent term still examines the available history. Keeping the index to ordering metadata preserves literal matching and lets inserts and erasures maintain it in the original transaction.

The kind column belongs in the partial predicate. Putting it in the key also made SQLite choose the chronology index for an exact workflow request lookup. Keep the two plans covered together so the workflow can still seek the specialized request index.

## Share the chat dependency erase transaction

Source, memory and wiki dependency selection differ. Keep that policy at each entry point and use the same bounded erase, receipt and retry logic once the predicate has been chosen. This keeps the generation fence, attachment snapshot and privacy revision together as the behavior evolves.

## Apply strict adjacent history scope inside the nearest-row read

Keep the bounded nearest-row lookup as the first step inside the statement. Filtering scope before selecting that row would admit a farther message after an ineligible predecessor. Reuse the existing selected-source and attachment checks on the chosen row, with a lazy role and private calculation check for legacy data. This removes the repeated scope binding without changing search ranking, owner checks, stored history or the model and append guards.

## Batch ranked history parent rechecks

Reuse the existing positional owner-scoped row reader after search ranking. Preserve the eight-match batches and their ordered placement. A join during candidate selection would remove the later freshness check that drops a parent deleted after ranking. Duplicate parents can share a snapshot without changing their positions. Legacy nonstring IDs keep the existing binding behavior.

## Bind waiting image cleanup to the same source generation

Use the existing source predicate in the waiting-image delete. A cleanup from an obsolete connection cannot retire the owner's new references when the same batch is already barred from retiring queued updates or advancing the privacy epoch.

## Keep attachment booking limitations grounded in accepted media

An explicit request to book through a provider from an accepted attachment has a known capability limit. A generic clarification selection or a typed temporary routing failure returns that limit. The failed model attempt stays recorded and the same owner attachment is retained. Ordinary Calendar review still needs a usable selection and retains its own clarification and retry behavior.

## Preserve duplicate follow-up equivalence when trimming the summary

When the summary is the final visible text, trimming its terminal period can make an already-duplicate follow-up appear distinct. Keep that hidden follow-up synchronized with the normalized summary and retain its existing slot. The renderers and completion checks continue to use the existing interfaces. Verify the old punctuation behavior and the current two-stage model protocol independently.

## Remove globally overridden declarations one selector branch at a time

Matching whole selector lists overlooks shared styles split among multiple later rules. Removing rules solely because a screen did not render them risks losing responsive or interactive states. Instead, retain the import order and prove a later applicable declaration for every branch of each removal. An unconditional declaration also covers a preceding conditional rule in the same layer. Keep uncertain syntax fallbacks, including different values that depend on dynamic viewport units, safe-area environment variables or color mixing. This change affects authored CSS only and needs no data migration.

## Render owner dated labels consistently across ICU versions

V8 and JavaScriptCore use different localized punctuation and September abbreviations for the same en-GB formatter. Build dated labels from numeric London fields and fixed display tokens. This avoids React discarding the initial signed page on hydration while keeping the established Workerd text and existing serialized timestamp format. The same-day decision still follows the existing local-day calculation.

## Use the owner render clock through chat hydration

The server and browser can format the same message on opposite sides of London midnight. Carry the initial owner render epoch through the hydration snapshot so the first transcript agrees with signed HTML. Later renders fall back to the browser clock. This changes the initial rendering context without changing persisted message data or silencing a hydration warning.

## Share student TfL choice collection and search layout

The three TfL features use the same search, list and disclosure structure. Reuse these through a typed panel and small server helpers. Keep lane-specific request dispatch, selection projections and ticket formats in the existing adapters. A single all-purpose controller would obscure where the three service contracts differ.

## Share ordered slot defaults while retaining named components

The same class merge and prop forwarding appeared in 18 more wrappers. Use a pure helper for those two operations. A generic component factory would also own component identity and prop inference, complicating refs and polymorphic Base UI rendering. Keeping each named wrapper preserves those contracts and permits new slots through local defaults. Explicit caller attributes still win, including data-slot. The helper has no lifecycle, data access or migration. The v401 differential fixture checks both native and Base UI families under headless WebKit.

## Project search text once and validate legacy records before ranking

Project SQLite text in a one-row subquery to avoid repeated JSON decoding for multi-term queries. This keeps current rows authoritative after deletion, import and row ID changes. A persistent posting index would require write and restore coordination. Bytewise matching could return false positives for UTF-16 text.

A null array member can escape a SQL exclusion through three-valued logic. Require text source IDs and validate attachment ID shape before accepting a selected-source match. Share the same private calculation test for both roles, even for nonboolean legacy values. Test file uploads over loopback because intercepted WebKit multipart messages can omit the file bytes.

## Validate scheduler receipts before reporting success

The Site returns a boolean acknowledgement and an optional boolean duplicate marker. A string containing false must never reset retry counters. Require a successful HTTP response and literal true before the ordinary wake accepts a receipt. Treat a simultaneous duplicate and degradation as inconsistent because a collapsed request executes no segments. Map unknown categories to a fixed label before recording health.

The two lanes share one bounded response reader and transport error classifier. Keep the paths, request bodies, timers, overlap guards and backoff independent. The ordinary lane still reads overload advice on errors. The student-topic lane cancels unsuccessful response bodies without interpreting them.

## Keep compound provider instructions outside Calendar-only review

The owner may join two actions with an ampersand or name another destination such as an RSVP or sign-up list. Apply the same provider test to an initial event directive and a correction to an open offer. A mixed caption keeps the booking limitation. A mixed correction leaves the offer unresolved without another extraction. Quoted titles and conjunctions joining names retain their Calendar meaning. No provider write or new permission is introduced.

## Retire the replaced chat shelf and pulse indicator

Commit `33ddb4dfd` switched both chat render sites to the shared activity and citation cards. The previous implementations remained only behind unused imports and internal exports. Remove those definitions and their exclusive style branches. Preserve shared focus, reduced-motion and reply-section selectors in their original cascade positions. The Site is a private package with no published component entry point.

## 10 December · Watch the official Hope & Anchor event feed

Use the venue’s documented Islington JSON feed and the existing signed student concert-watch flow. A bounded complete snapshot establishes which listings are current. Match an optional title phrase in Oron and keep the venue request fixed. The first accepted snapshot is silent. Later checks can alert on a newly seen matching event and link to its exact official listing. Label the published time as doors in London.

Keep the last successful baseline when the feed cannot be verified. Recheck queued listings against the current feed before Telegram delivery, so a cancellation, removal or title change can hold an alert. Use the existing watch permissions, provider budget, quiet hours and delivery receipts. [Hope & Anchor developer documentation](https://hopeandanchor.info/developers/)

## 10 December · Qualify the price and concert changes together

Use one candidate containing the target editor, exact Hoopsfix watches and Hope & Anchor watches. The separate branches changed the same review form and watch delivery code. Reconcile those shared paths and keep both underlying contracts. Use the current GitHub main as the candidate’s review base so the diff includes all three changes and excludes the already merged vault release. Keep the original drafts available for review. Production acceptance requires permission to publish the combined source and a verified live scheduler run.

## 10 December · Scope dining follow-up receipts to each student

D1 requires record IDs to be unique across workspaces. Derive the durable follow-up ID from the reviewed dining plan and the student’s stable private scope. Bind temporary reviews to the current access generation so revoking access stops old approvals while preserving reminders and their removal markers. A separate confirmation still controls whether Oron saves a reminder.

Keep historical receipts and removal markers under their original IDs. Only look up an older ID in the student’s own workspace, and check it again in the guarded insert so a retry cannot restore a removed reminder or duplicate an existing one. An older, still-valid approval can save to the student-scoped ID after verifying that the sealed proposal creates the same private reminder. This preserves already saved reminders and pending approvals without a data migration or provider write.

## 10 December · Prepare a student rail journey and private reminder

Keep station name and CRS code search inside Oron using an attributed index of active Great Britain stations from the Department for Transport’s NaPTAN feed. Refresh the index with `python3 site/scripts/generate-rail-station-index.py`. The generator skips codes with conflicting names and checks that the downloaded feed has enough coverage to replace the index. Contains public sector information from the Department for Transport licensed under the Open Government Licence v3.0. [NaPTAN data and licence](https://findtransportdata.dft.gov.uk/dataset/national-public-transport-access-nodes-17f0ce86368)

Reuse the planner link pattern demonstrated by uktrains, with both exact station codes and one reviewed departure time in London. Match the planner’s five-minute departure choices and let students choose the reminder time separately. Only opening the handoff sends the route to National Rail. National Rail handles its current services, fares and ticket options. An optional reminder uses the existing signed student review and private workspace receipt. It needs separate confirmation and has one receipt for that exact journey per student. Use the stable student scope for the receipt and the current access generation for its temporary approval. Restoring access preserves the saved reminder and requires a fresh review. This avoids importing a full routing engine, which would need current timetable and disruption data, and keeps access to licensed fare and ticket feeds separate. [uktrains](https://github.com/aaryan-gulia/uktrains) · [OpenTripPlanner](https://github.com/opentripplanner/opentripplanner) · [National Rail feed access](https://www.nationalrail.co.uk/developers/online-journey-planner-data-feeds/)

## 10 December · Choose automatic Calendar inclusion in Your day

Use the existing day brief and its Google Calendar source check. Keep manual inclusion as the default even for connected accounts. Students can opt in to automatic inclusion when opening the private day brief or changing its date. Save that choice on the exact Calendar connection with its own revision. A different connection starts with manual inclusion.

Keep the workspace timeline responsive during Calendar reads. Check the current connection and consent before and after an automatic provider request, and discard results invalidated by a date change, opt-out or disconnect. An outage leaves workspace items available with the source status visible. Home Assistant’s calendar card demonstrates a unified view of enabled sources, and Interactive Calendar Card separates manual refresh from optional synchronization. Oron reads the selected foreground day in response to the student’s choice. [Home Assistant Calendar](https://www.home-assistant.io/integrations/calendar/) · [Interactive Calendar Card](https://github.com/KragHorn/interactive-calendar-card)

## 10 December · Verify a previous test appointment after access is restored

Offer explicit recovery for an upcoming, already confirmed test appointment only when the current grant matches the original student scope, sandbox instance, configuration and synthetic customer. Reading the workspace status leaves the provider alone. On recovery, read the exact existing provider receipt, verify its booking fields and rotate only Oron’s local review revision in a guarded update. Keep the original provider confirmation marker for later verification. New management actions require fresh approval. Pending or ambiguous changes and appointments from a different binding remain unavailable for recovery.

Easy!Appointments and Cal.com both offer a direct booking read separate from cancellation or rescheduling. Reuse the existing isolated Easy!Appointments bridge and check the exact receipt before restoring management controls. Recovery never changes the provider booking. [Easy!Appointments REST API](https://github.com/alextselegidis/easyappointments/blob/main/docs/rest-api.md) · [Cal.com booking read](https://cal.com/docs/api-reference/v2/bookings/get-a-booking)

## 10 December · Qualify the reviewed student workflows together

Integrate dining isolation before rail because both use the reviewed study reminder writer. Use a different stable record ID for each feature and student. Only dining can recover an older approval whose original ID needs to be replaced at creation. Both workflows keep existing receipts and require current workspace authority for a new approval.

Keep the Google Calendar preference on its exact connection and the appointment receipt on its exact sandbox customer and provider instance. Combine the four existing drafts on the qualified watch branch so the same routed and compiled application verifies these boundaries. Leave the original review drafts available.

## 10 December · Find study groups through current membership

The study group dashboard lists the signed-in pilot participant’s owned and joined groups, with a separate section for pending invitations. The directory reads current membership records and returns only the group ID, title, access label and pending invitation expiry. A direct group link still checks access on the server. Keep the default-off pilot gate on both the page and the collection read. Use a bounded cursor so the directory stays available as more groups are added. [Outline collection access policy](https://github.com/outline/outline/blob/main/server/policies/collection.ts)

## 10 December · Answer a study group question from its shared board

Matrix uses current room membership to authorize access. Mattermost distinguishes who can request an agent from the channels it can read. Reuse Oron’s current pilot admission, group membership and board revision as the boundary for an explicitly submitted question. Send the question and the relevant data types from that group’s current shared plan and tasks. Use role labels for task ownership. Keep personal memory, calendars, mail, other groups and delivery details outside the request.

A single model call selects board facts by reference. Oron validates those selections and renders the facts from the same board snapshot. A second membership and revision check before delivery discards answers from a board that changed during the call. Keep the result in the requester’s view and use the existing group actions for decisions that change the board, send messages or create calendar events. [Matrix room membership](https://github.com/matrix-org/matrix-spec/blob/main/content/client-server-api/_index.md#room-membership) · [Mattermost agent access configuration](https://github.com/mattermost/docs/blob/master/source/administration-guide/configure/plugins-configuration-settings.rst)

## 10 December · Share reviewed board facts with current group members

A private question can lead to a separate review of the selected board facts. The review names current group members as the audience and says the snapshot stays visible until the board changes. One explicit confirmation publishes the latest snapshot. Bind the short-lived review to the requesting account, the group, the exact board revision and the selected facts.

Store references and the publication receipt in the group record. Build each view from its current facts and interpret task ownership relative to the reader. A compare-and-set writes one receipt even if confirmation is retried. Another board change or the end of a selected plan removes the snapshot from view. This keeps the private question in the requester’s view and gives the group a shared answer without adding a conversation history. [Matrix room history visibility](https://github.com/matrix-org/matrix-spec/blob/main/content/client-server-api/_index.md#room-history-visibility)

## 10 December · Verify group sharing after membership changes

Bring the My groups directory, requester-private questions and reviewed fact sharing onto the verified workflow branch. Keep the exact row comparison for group writes and the board revision on private previews. A member who rejoins must use a new review. After a refresh reports lost access, the open board clears shared facts and drops a late private answer. Calendar preference and group questions use distinct grant checks and routes.

Keep a reviewed plan card readable to current members until the exact meeting end. Re-evaluate the selected plan against its full availability window while the receipt is current. The usual planning view still uses the current time, so it stops offering actions when the meeting is underway. A changed board revision or revoked membership still removes the card immediately on the next read.

## Use one database admission point for memory acceptance

The conditional update checks exact memory and review identity, eligible evidence, suppression, and the source deadline. The following statements use the update outcome to record history and consume the review. One database clock decision avoids a second expiry check splitting the write from its audit history.

## 2026-12-10 · Preserve attachment intent through tool selection

A correct admission label alone left the isolated router asking what to book. A prompt hint helped on some phrasings. Passing the already established scope removed the missing-file ambiguity while keeping the clarification tool and the existing permissions. A narrow immediate-upload rule covers references to “the talk” without adopting a prior picture. The compiled webhook test separately checks what the owner wrote, what the model received and the number of verified writes after duplicate approval callbacks.

Keep the models and prices unchanged. In the [agent experiments](../evals/README.md), a local adapter improved a small three-way controller but still missed five regression captions. The CPU preference update gave no accuracy lift. Keep readback after uncertain execution, and gate future changes on matching provider records. A live benchmark that stops early or makes no model calls must fail. No production self-training, automatic prompt edits or promotion of evaluation examples.

## 10 December · Qualify reviewed memory, Gmail evidence and attachment intent together

Keep evidence expiry inside the guarded database update. Record the earlier memory version and consume the exact approval only when that update succeeds. A Gmail follow-up also verifies the connection and scope from its review before searching. For a provider booking requested with an attachment, preserve the action intent and tell the user what is available. A separate Calendar instruction can still prepare a reviewed event. Test these changes on the same candidate as the published group receipt behavior before release.

## 3 December · Review before clearing a private journal

Pause keeps saved entries and turns off reports. A separate journal action lets the person open a review of the current entry count, export a copy, and confirm erasing the entries and pausing the journal. The confirmation binds the current enrolment, consent revision and exact entry set. The store can clear only that reviewed diary and returns a receipt with no entry data. Existing growth reminders are separately saved workspace items with their own controls.

Use the reviewed Health import's separation of clear and disconnect with a journal-specific transactional fence. A new journal generation prevents a stale read or write from bringing back cleared entries. Prefer the existing revision-based preference and request-recovery patterns. Ediurnum separates entry clearing, full reset and local export. The Journal project keeps deletion markers so old synchronization state cannot restore deleted content. [Ediurnum](https://github.com/ZZELAV/ediurnum) · [Journal](https://github.com/olisimmonds/journal)

## 10 December · Confirm the selected CSV expenses as one ledger write

Actual Budget supports column mapping and duplicate reconciliation. For Oron’s fixed expense CSV format, preserve the exact workspace, file digest and row identity so two equal amounts can still be separate expenses. A student can review up to 20 selected rows together, with each date, amount, currency and category visible. Commit the whole batch with its expiring receipt in one guarded write. Reusing the same approval after a lost response reads the current ledger. If any selected row has since been recorded or recently forgotten, require a fresh selection. Keep the file, filename and descriptions on the device. [Actual Budget import](https://github.com/actualbudget/actual/blob/master/packages/docs/docs/transactions/importing.md) · [Firefly III importer history](https://github.com/firefly-iii/data-importer/blob/main/changelog.md)

## 10 December · Enforce journal and CSV review deadlines at the write

Confirm a journal clear only if D1 sees its exact entry set, unchanged consent, current workspace access and a review that has time remaining. The first statement admits the clear. The following statements remove the reviewed entries and record the confirmed action within that batch. Keep the existing receipt so a retry can recover a clear that already committed.

A CSV expense batch uses the same database clock for its one guarded ledger write. Sealing the preview, validating rows or retrying a conflict cannot carry the review beyond its deadline. The ledger keeps its existing scoped receipt, duplicate detection and all-or-nothing write. Synthetic tests advance time at the first write for both paths.

## 10 December · Keep student web chat replies and reminder approvals separate

The student study pilot opens a signed chat inside its web workspace. Scope and enrollment generation come from the session. One encrypted history holds up to 24 messages. The tool-free Responses adapter sends up to eight recent chat messages. Workspace agenda text and save receipts stay out of that input. The existing local day brief serves explicit schedule requests.

A reminder moves from draft through exact review to a claimed approval. A claim protects against a cancel operation racing with the save. The existing study-goal write checks scope and approval expiry during SQL admission. Retry after a successful write returns the original receipt. Access is checked again after provider calls. The owner and Telegram entry points retain their existing routing and access.

## 10 December · Tie Tube fare results to two exact TfL stations and the published fare table

The signed Tube pilot uses the existing bounded TfL transport and the same provider station search as arrivals. Scope, generation, purpose and expiry protect station selections. The UI requires an exact stop at each end and a London travel date. Only the TfL route pair is sent with the fare request. Oron checks the travel date against the response validity ranges.

Keep route, fare band, contactless restrictions and TfL notes together. Display adult pay as you go single fares in the Tube category. Show an empty result for a date with no eligible price and clear earlier prices after a new check. Booking and National Rail remain separate capabilities. [TfL FareTo example](https://content.tfl.gov.uk/example-api-requests.pdf#page=3) · [TfL route validation](https://tfl.gov.uk/corporate/transparency/freedom-of-information/foi-request-detail?referenceId=FOI-1357-2425)

## 10 December · Bind onboarding to the invited account and explicit consent

Invite codes expire and are shared manually. Oron stores only the random code digest and encrypts the recipient address. Read the current signed email and actor before they review or accept the fixed private scope. D1 pins the owner, versioned consent and invitation state at acceptance. Admission and workspace writes remain bound to the accepted actor. Existing separately enabled provider and group grants stay independent.

Owner-initiated revocation can be restored. Invited students who voluntarily withdraw consent cannot be restored by the owner. After voluntary withdrawal, a fresh invitation and the student’s consent are required for re-entry. D1 rotates the same workspace’s access generation, supersedes the earlier approval and preserves saved work. Saved private data follows the existing retention behavior. [Authentik invitations](https://docs.goauthentik.io/users-sources/user/invitations/)

## 10 December · Keep invited student Telegram pairing separate from enrollment

The invited student can open the existing private Telegram pairing and confirm the exact account after a one-time direct bot start. Merely opening the workspace or enrolling starts no message delivery. Google, social and group features retain their separate admission. Schedule setup and quiet hours remain explicit controls.

The scheduler discovers bounded candidates from accepted invitations and static rosters. Current enrollment, binding generation, recipient, bot and occurrence claim still control every actual send. Revocation drops the private binding, and re-entry requires a fresh connection. [Telegram deep links](https://core.telegram.org/bots/features#deep-linking) · [Bot API webhook](https://core.telegram.org/bots/api#setwebhook)

## 2026-12-10 — Let invited students explicitly start public watches

An active, accepted student invitation grants access to the Watches controls. Joining starts no watch and links no account. The student reviews the source, condition and schedule, then confirms. Telegram delivery also requires their own linked one-to-one chat and an explicit alert choice. Legacy access lists still govern legacy students. Optional SEC access, enabled search lanes, source verification and rate limits remain governed by their existing gates.

Reusing the existing watch and delivery engine keeps review, quiet hours, deduplication and visible delivery receipts consistent across web and Telegram. ChangeDetection.io also separates watch configuration, source filtering and notifications. Oron keeps ownership, authorization and per-student receipts in its own database. A verified scheduler wake considers a bounded, owner-scoped set of static and accepted student actors. Existing service and automation credentials retain their static watch scope. The current generation and admission guard control writes, and the linked chat is checked before delivery. Restoring a workspace leaves previous-generation watches inactive. [ChangeDetection.io configuration schema](https://github.com/dgtlmoon/changedetection.io/blob/master/docs/api-spec.yaml)

## 10 December · Pin group invitations to the student's accepted workspace

Keep the existing group preview flag and configured hosts. A student admitted by invitation can open My groups and see only their own active invitations and memberships. A host creates a one-group invitation for the exact signed account. Until that student joins, the board exposes only the invitation title and expiry. The student chooses which availability, plans or tasks to share.

Bind dynamic group membership to the exact accepted workspace invitation and access generation. Board revisions still fence every change. The current admission also fences shared reads, plan handoffs, answer publishing and notice delivery. Revocation blocks the student and pauses the board until an authorized host removes the affected membership. Restoring a workspace does not revive the old group membership. A new group invitation and explicit join are required. Matrix uses a distinct invited state with an explicit join transition. Oron also checks the underlying student workspace grant. [Matrix room membership](https://spec.matrix.org/v1.17/client-server-api/#room-membership)

A group notice requires separate provider eligibility, the student's private Telegram link and per-board opt-in. The external message names no group, plan or person. Personal Google Calendar authorization remains separate. Group members with an agreed plan can still download a personal calendar file.

## 12 December · Review a student notice inside chat

The normal student composer needs an attachment-only path. [Vercel Chatbot](https://github.com/vercel/chatbot/blob/main/components/chat/multimodal-input.tsx) stages files beside the composer and [Open WebUI](https://github.com/open-webui/docs/blob/main/docs/features/open-terminal/file-browser.md) distinguishes chat extraction from filesystem access. Oron will reuse the existing calendar capture panel inside chat to keep the message draft separate from evidence. Choosing a source sends nothing. The user explicitly selects extraction, workbook inspection or public listing lookup. Raw evidence stays out of chat history. A reviewed timed event can produce a private reminder at its exact start with its source name and fingerprint. File download and reminder save are separate choices.

Accept current invitation-backed grants for capture and deadline review. Retain the static pilot allowlist for other accounts, preserve independent Gmail and Google write eligibility, and bind sealed reviews to the exact admission. Use the existing revision, expiry and database guards for saves. Preserve the existing standalone panel for students without chat. Avoid a second active source panel, a second model channel or a new store.

### 12 December · Check notice expiry at the database write

An expiry check using only the Worker's earlier timestamp let a review expire while the write queued. The API returned a conflict but the database contained a reminder and receipt. The single conditional insert now compares the database clock with the earlier of the review expiry and first due instant. At equality it writes neither row. This applies to both single notices and workbook batches.

## 2026-12-12 · Keep sourced Calendar questions paired with their answers

A time alone can answer either the start or the end question. Keep the ordered question alongside each correction in the existing private review, bounded by the same eight corrections and original expiry. Legacy corrections have unknown questions. An isolated model selection may pass the current text to the existing review when a question is open. Its alternatives are clarification and ordinary chat. A time parser could confuse the fields and a general conversation replay would disclose unrelated history. The router needs only the pending state. Original evidence and question text stay inside extraction. The actual question is the reply, with the old prefixed control still accepted. Preparation, provider booking and approval remain separate.

## 12 December · Preserve v401 and pair Calendar answers with their questions

Build the student release on the exact published v401 source (Desktop 5fb91a58, Sites ab4d475d). The shared route guard checks the specific capability against the signed grant before and after work. Only the explicit invitation capabilities use grant-based checks. The owner privacy revision, prior student admission, provider permissions and the write-time source and notice expiry rules remain in force.

Include the Calendar correction from aa083209. A short answer can complete the previous unexpired question about a selected source. Provider offers retain their separate booking limits, and answering never approves a Calendar write. Local response checks use Node, SQLite and the compiled Worker. The existing hosted UI fixtures use headless WebKit to keep Chrome out of this test path.

### 12 December · One restaurant reminder per signed plan

The v401 review and the earlier scoped handoff use different fields for the original plan identifier. Derive the current student-specific identifier and both older aliases from that original plan. Validate the signed destination before looking up a receipt. The write checks all aliases and removal markers, so a retry cannot recreate a removed reminder or mix two students’ plans.

### 12 December · Preserve the v402 conversation privacy fix

Production advanced to 83093624 while the student release was in review. Base the combined release on Desktop 10cce2468. Preserve its private calculation exclusion, scoped history checks and shared UI slots. The hosted WebKit suite reads uploaded bytes through a loopback server with external requests blocked. Settings can fetch the separate invitation panel during the Telegram expiry scenario. The test permits only a GET there and continues to reject unexpected requests.

### 12 December · Preserve the v403 provider and scheduler boundaries

Keep the published v403 source (Desktop 72232153, Sites 4b8779ee) including its strict scheduler acknowledgement checks. Use a single provider-step check after normalizing polite owner requests. A request to copy or save an event can enter Calendar review. A compound request to book, pay or register still needs a separate provider workflow. Reuse the original question for a short Calendar answer without widening approval.

## 12 December · Keep the invited student ledger manual and private

[Actual Budget](https://github.com/actualbudget/actual) focuses on local-first budgeting. [Firefly III](https://github.com/firefly-iii/firefly-iii) manages distinct budgets and transactions. Oron already has a private ledger, so extend its grant policy instead of creating a second financial store. The panel opens on demand. It covers entries, reviewed CSV rows, monthly targets, subscriptions and optional bill notices. It grants no bank, payment, merchant or market-data access. A budget estimate does not establish an account balance.

Continue to encrypt saved data under the stable owner and student scope. Seal pending approvals to the current workspace admission and generation. Existing static roster accounts retain their review format. Explicitly selected Telegram bill reminders require the current private pairing, source revision, opt-in and current grant at delivery. A generic notice carries no financial fields. Use the database clock at conditional insert to prevent approvals crossing expiry.

## Gmail research receipt metadata

Keep the three provenance checks independent. Sharing the typed field lists and decoder prevents a dependency from being projected for one participant and omitted for another. Build the D1 query once from fixed metadata. Preserve alias order, bindings, freshness checks and the eight-message limit.

## Reject malformed research receipt metadata

Read array lengths directly from the record path. Re-parsing a scalar extracted from a JSON string can abort unrelated lookups. Keep the JSON representation of structured fields up to the decoder so a string containing an array cannot impersonate that array. Guard legacy completion member extraction by its JSON type. Apply the existing single-source requirement before limiting candidates.

### 2026-12-12. Bound mail receipt reads and check dispatch authority

A mailbox with many retained terminal receipts paid for repeated JSON scans on every poll. Use a partial expression index on the existing rows. This adds work on receipt writes and avoids maintaining a second queue or changing the persisted receipt format. Keep the key range in addition to the computed bucket so a delimiter inside an identity cannot expand the read. Combine the two retention classes in one lease-checked deletion with independent limits. Drizzle split expression commas when generating SQL, so migration 0014 uses the expression strings in its schema snapshot directly.

An injected fixed timestamp remains useful for deterministic tests. Production polls sample the clock again across awaits. A completed Telegram request proves acceptance, while the current destination also depends on the linkage remaining stable. Handle link changes explicitly and preserve the existing uncertainty policy. For a mixed request, a person followed by a provider destination indicates participation. A title containing the word roster by itself does not establish that intent.

### 2026-12-12. Reuse the source deadline contract and distinguish session choice

The receipt parser treated unreadable dates as missing. Numeric-text epoch deadlines consequently allowed expired references. Use the same expiry rule as other source reads. A live synthetic timetable also produced both a valid clarification and an incorrect booking flag. Clarify what qualifies as an offer in the extraction request. Retain the deterministic requirement for explicit Calendar intent when the evidence is classified as a provider offer.

## Independent relay and Site packages

Keep the relay independent from the main Site. Remove the unused relay sign-in, connector wrapper, connector context and D1 helper, plus the unused private Site Drizzle factory. The five helpers have no callers in either shipped package. The Site still obtains D1 through its runtime binding. Its authentication, connector context, migrations and schemas stay in place. Future channel adapters must use their own composition roots and preserve the relay’s single ingress route.

## 2026-12-12. Check the complete source clock at admission

SQLite normalized impossible times after 24:00. JavaScript and SQLite also disagreed on basic offsets. Validate the whole wall time, truncate valid fractions to milliseconds and apply the signed offset explicitly. Preserve JavaScript's two-digit offsets through 23:59 with minutes below 60. Keep the existing statement clock. The first inline expression exceeded D1's nesting budget in compiled Calendar follow-ups. Isolate parsing with one-row query boundaries to prevent repeated expansion.

Use one partial index per student retention queue. A broad index would add entries for every message and a combined queue would scan one kind's backlog to clean the other. The new indexes add maintenance only for entries in each queue, plus checks of their kind predicates on writes. Keep cleanup and authorization decisions at their existing call sites.

## Settle a verified direct action before the web response

The web action routes resumed linked workflows in the background, but a direct commitment stayed open until the scheduler ran. A background callback could still race the next chat turn. Await the bounded, action-specific settlement on the web path once the provider receipt is durable. Reuse the existing direct outcome contract and the sparse commitment recovery predicate. Keep the independent observation and workflow paths intact. A failed local settlement must preserve the successful receipt for scheduled repair.

### 12 December · Publish the student and budget release together

Publish the exact combination that passed both PR checks, preserving the v403 conversation, provider and scheduler changes. Keep the existing Site, audience, data and provider access. The production build uses the checked-in lockfile. Restored eleven missing local dependencies from a matching tested install without replacing existing packages. Local response tests use signed Node requests, SQLite and workerd. Hosted UI regression tests use headless WebKit and isolated, loopback-only uploads. Student health devices, live bank access and separately signed pilot accounts remain outside this verification.

### 12 December · An invitation opens Your day and keeps optional tools separate

Use the accepted student grant for private day planning, selected timetable events, reviewed deadlines and growth reminders. Preserve existing roster access. A linked Telegram account and explicit one-note consent are required for voice. Public deadline reads require a selected supported URL and consent. No additional Google, contacts, bank or merchant permission follows from admission.

Bind drafts and acknowledgements to the active admission and workspace generation. Check expiry when the database applies the change, including an earlier newly selected due time. This closes the gap between preparing a write and executing it. An exact retry can acknowledge a previously committed action. A fresh review cannot inherit approval from a different invitation.

Keep local rail planning restricted to the existing rail participant list. Let an accepted invitation satisfy the workspace prerequisite for a listed person. Use the same rail check for the page, route, service and access summary. Derive grant-aware route checks from the typed workspace exports so a new check need not extend a list of special cases. A student chooses whether to open National Rail. Only a separately confirmed private follow-up is saved.

### 12 December · Explain the saved monthly target without a new data flow

[Actual](https://github.com/actualbudget/actual) distinguishes the [tracking budget](https://actualbudget.org/docs/getting-started/tracking-budget/) from actual expenses. [Firefly III](https://github.com/firefly-iii/firefly-iii) supports budgets and category reports. [MoneyHelper’s student guide](https://www.moneyhelper.org.uk/en/family-and-care/student-and-graduate-money/budgeting-for-college-or-university) recommends checking regular and one-off expenses. Oron uses the existing manual comparison and gives one optional, plain-language explanation. This avoids extra financial data collection and keeps the result reproducible.

Keep the calculation and explanation separate. Use the saved target, month, currency and selected category. Distinguish a recorded overage from one caused by estimates or a set-aside. Hide the explanation while a review is pending. Changing the draft cannot silently change the saved comparison. No model receives transaction labels or amounts. No additional account access, automation, financial action or storage.

## Batch exact chronological neighbors after parent validation

A read per hit repeated database trips within each ranked group. A join at initial selection would lose the later parent recheck. Instead, bind up to eight requested positions and use the existing directional tuple order for each one. Apply scope after selecting that one row, since filtering first can expose farther context. A common read-only split handles oversize independent projections without changing their SQL policies. Each successful subread has its own snapshot. Existing history revision checks still govern final use and persistence.

### 12 December · Shell style ownership

Remove the earlier rail, banner and typing indicator styles after checking the current class producers and compiled client. Keeping generic classes such as `.account` and `.banner` would style unrelated future elements. Retain shared navigation rules and prune only the retired members of selector lists. The remaining `.chat-context button` preserves the specificity contributed by `.banner button` in the transition list.

## Seek directly to the older history boundary

Binding the same timestamp twice in separate OR branches prevented the deployed query planner from seeking past newer rows. Compare the ordered pair directly. The message index already includes the ID. The general owner and kind index leaves a temporary sort for tied conversation times. Add a partial index for conversation pages to avoid sorting arbitrarily large ties. This costs one extra index entry per conversation and maintenance when a chat moves, while leaving message inserts and unrelated kinds outside the index. Cursor encoding, API contracts, provider adapters, policy and dispatch remain unchanged.

### 12 December · Component slot styles

Remove remaining class selectors for the earlier message, field, card, source and prompt renderers. A data-slot value does not match a CSS class selector. Retain the selectors for active data slots, form controls, source selection fields and dynamically generated state classes. New variants extend their owning component.

### 12 December · Workspace cascade priority

Remove lower-priority defaults only where the unlayered workspace always supplies the same property for the same selector. This keeps one declaration responsible for the result without increasing specificity. Keep defaults when the replacement depends on conditional rules or features such as color mixing and dynamic viewport units. Unlayered CSS and layer order stay unchanged.

## Resume the commitment just shown

After a status reply, asking to open its draft previously required repeating a title or list number. Extend the read-only owner inventory tool with two references to the most recent selection. Reusing the last list position would confuse a named result with an earlier numbered entry. Instead, the assistant message stores the exact confirmation and commitment IDs, record revision and a fixed expiry. The selector receives a boolean. A review still resolves through the existing approval contract.

### 12 December · One reviewed social read from student chat

A social link sent in a student conversation could reach the general model before a student chose to share it with a reader. Start the existing one-use review from the server instead. Only an explicit confirmation of that canonical post may call the reader. Never save the link, question, approval or summary in the conversation. A fresh conversation read cannot resume the approval. Keep private task review independent. A monitoring request must not silently become a one-time read.

Use the existing web and Telegram participant lists independently. An active invitation satisfies student admission only. A student also needs a selected channel permission, plus an active private link for Telegram. Preserve static grants. Bind invited approvals to the exact admission, recheck access and expiry at the write, and keep unsupported media and missing evidence explicit. No new provider, model, scheduler or account access.

### 12 December · Preserve the supplied audio container for transcription

The reader labeled every clip as MP3. Sending the repository’s synthetic M4A through the real transcription endpoint returned HTTP 400. Using the same bytes with an M4A filename and audio/mp4 type produced HTTP 200 and the expected spoken content. Match known audio signatures before creating the multipart upload. Retain the original MP3 default for existing relay responses. Do not trust an arbitrary upstream filename, alter model selection or retry an ambiguous request. If transcription is unavailable, keep speech out of the summary sections and show the limitation.

### 12 December · Qualify the appointment adapter on a separate runner

Docker Desktop failed a bounded engine check and a direct socket ping. Keep Oron's pinned [Easy!Appointments](https://github.com/alextselegidis/easyappointments) harness and run it on a [GitHub Ubuntu runner](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md). [Testcontainers](https://github.com/testcontainers/testcontainers-node) can provision temporary services, but replacing the harness would also require rebuilding its private network, synthetic identity checks and deliberate lost replies.

Run only on relevant pull requests or manual dispatch. The job needs read-only checkout, no hosted secrets and no deployed provider. Leave the laptop's Docker state alone. Exercise test bookings and a move without requesting a cancellation.

## Preserve the selected plan across short follow-ups

A named status from another conversation could be followed by a review of the newest local plan. Store a short-lived reference on the status reply and resolve the original run directly, even when newer plans exist. Repeating a title can be ambiguous and exposing private history to the selector is unnecessary. If the draft or check changed, request a fresh review. Execution still requires separate approval.

### 12 December · F02 private commitment questions in student chat

[Taskwarrior](https://github.com/GothenburgBitFactory/taskwarrior/blob/develop/doc/man/task.1.in) provides status and due-date filters. [todo.txt](https://github.com/todotxt/todo.txt-cli/blob/master/USAGE.md) also supports text filtering. Use structured status and absolute deadlines for this workflow. Searching task text for a person's name could confuse the person responsible with someone mentioned in a note.

Extend the signed web chat reply with an optional transient list of open commitments. Only explicit lookup questions enter this branch. Use the saved person, commitment deadline and the student's chosen time zone for day filters. Exclude plain reminders, recurring goals, closed items, private source details and unsaved drafts. Never send lookup text or results to the model, write them to chat, change a task or infer payment debt. Reuse the existing exact, versioned Your day review controls. A stale selection cannot open a different task. Keep channel and study grants intact. No new schema or provider. Older clients can ignore the optional response field.

### 12 December · F03 private commitments from selected notices

[Paperless-ngx](https://github.com/paperless-ngx/paperless-ngx) archives and indexes documents. [Obsidian Tasks](https://github.com/obsidian-tasks-group/obsidian-tasks) links completion to a task in its source file. Oron needs a different retention choice for a one-off upload. Keep an encrypted filename and fingerprint plus the selected workbook row when available. Leave the original unchanged, retain no file bytes and reuse the existing consented extraction. Never treat source instructions as approval.

Allow a student with both capture and study access to turn a readable selected upload or pasted notice into an editable private commitment. A proposed event start is a suggestion. Keep uncertain times blank, require an explicit person choice when unresolved, and make the follow-up optional. Review and confirmation are separate. The capture boundary owns the current source revision. Give each review a new revision, and invalidate the approval on return to editing, replacement or discard. Seal the exact reviewed fields with the actor, grant generation and invitation. Add a narrow optional commitment payload to the private deadline writer so the existing atomic guard checks revision, expiry, capacity, grant and receipt together. Preserve provenance on edit and completion and exclude it from chat results. No independent storage or delivery path. Keep Gmail, public listings and bulk deadline imports on their own existing flows.

### 12 December · 1. Skip terminal outbox history in retry discovery

Two candidate claims after an answer could require inspecting every older failure. An index on raw JSON status would risk failing migration on old malformed payloads. A separate queue would require another transactional write and recovery path. Instead migration 0017 adds a partial index with the same owner, kind and update-time keys as the owner record index. It retains noncanonical data so eligibility and error handling stay in the original predicate. The additional cost is index maintenance on eligible or noncanonical records and a filter on outbox writes. The planner can fall back to the previous index before migration. Existing writes, expiry, diagnostics and retry limits keep their contracts.

### 12 December · 2. Keep a single effective value for shared root styles

Remove a superseded declaration only when a later unconditional declaration covers every original selector branch at the same importance and layer. This includes two sidebar widths inside media queries. Keep the automatic dark active accent under `:root:not([data-theme="light"])`, whose specificity can beat a later plain `:root`. Explicit light and dark themes alone miss this difference. The tradeoff is a dependency on the existing base and editorial import order in globals.css.

### 12 December · 3. Exercise file bodies through the browser transport

WebKit's intercepted multipart requests could produce empty files. The calendar and deadline checks now receive the original request on a per-student loopback server. Reconstructing a fake file from the expected bytes would mask an empty upload. These tests pay for a short-lived local server, shut it down after the case and retain the existing review, cancellation and retry assertions. The recap test uses a per-page clipboard sink to exercise deferred content without OS permissions. A focused CI group runs these checks with the existing headless WebKit installation.

## Respect the selected plan when linking a promise

Local discovery could silently attach an unrelated plan after the owner viewed one from another chat. Resolve an immediate reference against the selected run and ask for a name if that evidence has expired or changed. Keep an explicit new title authoritative. Linking grants no execution rights, renews no review window and cannot discard an additional finish condition.

## A named plan must account for the whole finish condition

A name identifies a plan. It cannot make unrelated requirements part of that plan's receipts. The existing single-plan policy now checks the full verification clause before saving a binding. A suffix-only check would still accept two subjects sharing the verb. Ask for clarification when a request exceeds the supported condition. Keep routing, provider adapters, confirmation and settlement unchanged.

### 12 December · F04 private schedule and Inbox brief in student chat

[gcalcli](https://github.com/insanum/gcalcli) supports date-bounded Google agendas. [khal](https://github.com/pimutils/khal) presents local calendars. Keep these two source types distinct. A workspace question should work without Google access. A student can name Google Calendar or Gmail in a request, or choose a one-time read from the result. Never extend the separate Your day preference to chat. Neither a schedule-only query nor “What needs my attention?” authorizes an Inbox read. The Inbox section is explicitly recent, independent of the day selected.

Use a short-lived, read-only chat response with a dated timeline, past-due commitments, source status, freshness and truncation. Limit Gmail to the existing three recent Inbox headers. The adapter checks the student's grants and exact account connection around each selected read and again after concurrent work. A failed or disconnected source cannot imply a free day. Reuse the signed workspace and provider readers. Do not pass the question or results to a model, store them as a chat turn, create permissions or change a pending task. Clear the result on relevant data changes and when the page is hidden. Preserve the existing task, message and post review paths. The prior local schedule branch persisted a summary. Replace it with this optional envelope to keep new private details out of durable conversation history.

## Close a newly linked promise when its result is already verified

An owner can link a commitment after approving and completing the action. Waiting for another scheduler pass leaves the next reply out of date. Add an optional verified binding to the internal transaction proof. Save the acknowledgement and completed commitment together only if the exact receipt and all existing authority checks still hold. A verified send or task creation is insufficient when the owner wants a reply or task completion. Those conditions stay with the existing observers. No tool schema, provider, model or execution policy changes.

### 12 December · Keep the day brief separate from a saved conversation

The published v420 contract returns the agenda in a temporary field. Rejoining a workspace must leave that question out of history and still permit a new private reminder conversation. Confirm this with two distinct reminder requests on either side of renewed consent, then read history again. Keep combined scheduler changes during concurrent releases and verify the resulting app tree before publication.

## 12 December · Check a saved contact privately from student chat

A student can ask for one saved name in Contacts or explicitly ask for that person’s email. A plain “Find Maya Chen” remains a general request. A name-only lookup never requests address fields. Keep this read out of history and model calls. Do not select from duplicates, guess from a prefix or infer uniqueness when the provider returns a full page.

[Google Workspace CLI](https://github.com/googleworkspace/cli/blob/main/skills/gws-people/SKILL.md) separates People resources. [Khard](https://github.com/lucc/khard) works with a local vCard address book. Oron uses the existing separate student Contacts connection and avoids a duplicate personal address book. [People search](https://developers.google.com/people/api/rest/v1/people/searchContacts) is prefix-based, so use the existing exact-name filter and independently verify that record before returning any saved details. A second provider read costs a round trip and catches changes after indexing.

### 12 December · v421 private results and release order

Only an explicit personal email or named Contacts request uses the existing student Contacts read grant. Recheck a single unambiguous selection against the provider. Never choose a duplicate on the student's behalf. Clear sensitive results on hide, local connection notices, a new request or one minute. Browser tabs invalidate local commitment snapshots through a payload-free signal. Other devices do not get immediate revocation of already displayed content. A local-only agenda still closes after five minutes.

When separate releases share multiple merge bases, reconcile the latest release in Git before publishing. #305 preserved the exact tested application tree when v420 was joined, then passed a fresh hosted run. No remote work remains on #304 or #305 outside their merge commits. Leave branch cleanup to the coordinating owner.

### 12 December · F01 watch proposals in student chat

Use the same signed review and scheduler for a watch started in chat or from the watch panel. [changedetection.io](https://github.com/dgtlmoon/changedetection.io) ties an alert to a source and its change conditions. [Huginn](https://github.com/huginn/huginn) separates source observations from downstream actions. Oron already checks sources, establishes quiet baselines and deduplicates alerts, so a second chat scheduler would make pauses and receipts harder to reason about. Share the Telegram source grammar while preserving independent confirmation authority on each channel.

“Here” in web chat means the private workspace. Only explicit Telegram wording selects a linked private destination. A public topic is a search query. A chosen product variant, price threshold, private source or unsupported schedule must not silently become a broader search. Show the destination and coverage before activation. No model decides to create a watch. An uncertain confirmation is retried with the original sealed token and the receipt must match the proposed watch ID.

### Keep scheduler positions stable as optional work changes

A saved position in a compact list can silently change meaning when watch eligibility changes. In a signed fixture with one available task per wake, the last maintenance task never ran in 22 wakes. Reserve fixed numeric slots for optional work after the existing permanent prefix. Skip a missing slot forward on read. This preserves numeric storage and the no-option order, unlike storing handler names, and avoids running dummy jobs that would consume the only available turn. Existing values from a different list shape may change the first starting position once. No cursor grants authority to execute a task. Keep the existing registration and credential checks, reserve before work, and record the next position after the completed prefix.

## Check student goal review times in the write

Request-time validation gives a helpful error but cannot cover a delayed save. Require the database clock to precede the signed review expiry and every applicable due time in the same conditional statement as the goal mutation. Keep receipt recovery ahead of expiry checks. A new recurring goal still permits an already due first occurrence. A revision requires a future replacement, and a one-time reminder being replaced must still be upcoming. No provider or channel gains authority.

## Draft a Google Task from a confirmed owner commitment

A generic proposal would have to reconstruct private fields hidden from routing. Register a selection-only task tool with no model-supplied payload. Resolve the immediately confirmed or selected promise in storage and recheck its original source. Extend the action binding and execution guard registration so a task cannot run from an uncommitted review, closed promise or changed source. Reuse the existing Google Tasks provider, account inspection, approval and completion observer. Only an explicit request to track completion adds an observation. No permissions, delivery preferences or model settings change. A cancelled draft must not trap its commitment. Use a review-only binding for a draft without tracking, so it can be reopened across chats without authorizing any background checks. Only replace an exact, cancelled task from this commitment. The new request determines whether to start tracking again.

## 13 December · Group independent turn reads by submitted position

Post-model validation and receipt reconstruction need the same current rows. Separate point reads make one database call per reference. Group independent reads at each existing boundary and keep the final disclosure statement. Bind each original kind and ID as a SQL parameter. JSON encoding changed how an unpaired surrogate compared with a point lookup in a prototype. Capture group positions before awaiting the database so a changed caller array cannot shift one row into another group. Use the existing read-only split policy for oversized results.

Retire an earlier owner style only when every selector branch has an unconditional stronger declaration of the same property in the shipped shell. The owner root always supplies the exact-ui class. Keep all shared components and other page styles available.

## 2026-12-13 · Check both references in a plan link

A live synthetic turn linked a local plan named after “that plan” even though the preceding status selected a different reviewed run. The earlier fixture always omitted the title in this case. A name can narrow a selection. It cannot replace it. Pass the optional exact title to the existing selected-run lookup so one SQL query checks both. Rejecting every combined phrase would discard matching references. Mutating the router prompt alone would leave authority to a model decision. Standalone named plans and unnamed selections retain their contracts.

## Bind Calendar holds to the review that acquired them

An interrupted worker could leave a hold on the original identity after the same draft moved to a different event. Its cleanup could also delete a newer approval's hold. Persist the approved revision on new reservations and compare it during execution and cleanup. Allow a transfer only with durable evidence of a superseded review, a recorded pre-send refusal, the existing unattempted dispositions or verified removal. A change of identity must be proved by a later revision of the same action. An attempted Calendar event must also identify the different execution. Legacy records without that evidence keep their existing restrictions.

Read the candidate hold, then use a conditional write against its exact bytes. Choose the provider identity inside the write so a stale cancellation lookup cannot reuse the original Google event ID. A competing worker can reuse only its own winning reservation. This keeps the transition in the Calendar store, without a provider callback, an expiry heuristic or a cleanup task.

## Seek Calendar identities without changing duplicate policy

Use one sparse action index for both active-sibling checks and replacement history. Index malformed rows under the empty key and include that bucket alongside the requested identity. The original JSON equality and verification checks still decide eligibility. Keep update order within each identity. Measure the extra storage and write work alongside the read gain before keeping the migration.

## Share Settings controls without combining saves

Reuse the Google editor inline during setup and inside Change credentials afterwards. Use the same eligibility check for keyboard and button submission. Keep provider credentials, pending source tokens and refresh state separate. Private controls accept labels, values and actions, with no change to provider or consent dispatch.

## Keep first-match Calendar reads in chronological order

A single ordered query can favor the owner-wide index over the sparse identity index. Sorting every result after checking eligibility would read malformed data beyond a valid first match. Instead, merge two ordered ranges for the exact identity and the compatibility bucket. Check the same action status and verified-removal rule as admission, after the merge. Keep the first eligible row in update and row ID order. This leaves draft admission, execution, provider APIs and the schema unchanged.

The local Worker also evaluated a removal lookup on an unsent draft. An unrelated malformed action could therefore hide a valid earlier draft. Use an explicit status branch so cancellation evidence is consulted only for successful bookings. Preserve the complete removal proof for successes. Unknown, failed and cancelled actions remain ineligible. This changes no permission to dispatch.

## Observe personal inbox reviews after background processing

The bridge can finish an upsert between draft persistence and the simulated review call. Delaying the fixture's review by 50, 150 or 300 ms reproduced a count of zero at the first assertion. Retain the service's asynchronous acknowledgement and register the test's observer through the existing Worker callback. Hold generation through acknowledgement, then wait for registered processing before inspecting the draft or counting duplicate reviews. This makes the ordering explicit without choosing a sleep duration or changing runtime delivery.

## Require typed proof before releasing a Calendar booking

SQLite can compare a JSON string or container as later than a numeric start, and JSON number 1 can pass a test intended for boolean true. On synthetic persisted rows, all nine malformed proofs hid an existing booking. Eight allowed another explicitly reviewed create to reach a simulated provider. Require a boolean verification flag and nonempty text for event and account identifiers on both receipts. Compare safe integer millisecond times. Only a booking with no stored start may use the legacy row update time. Keep the shared rule in Calendar reservations so retrieval, draft admission and reservation transfer agree.

## Match student access labels to the active admission

A student can accept an invitation before joining the configured roster. The workspace uses configured eligibility in that case, but the owner panel also counted the previous invitation for study goals and Telegram. In a signed test those labels disagreed with the student routes for 24 of 96 settings. Use the existing workspace precedence when listing access. Preserve the explicit participant requirement for rail, the separate Telegram prerequisite and the active, revoked and withdrawn generation values.

Read the exact bounded list of generation keys together. Parse each configured list at most once for this response, then discard the parsed lists. An application-wide cache could retain membership across requests. Keep single-actor entry checks live, and leave writes and their generation checks unchanged.

## Share the student request lifecycle and keep review authority local

Tube and rail already supersede in-flight requests when the inputs change. Both can use the existing generation-aware hook while retaining their cache policy, validation and receipt handling. Appointment mutations need an exclusive lock through reconciliation, so they share a local submission function. Action-specific guards still decide whether to submit. This leaves provider adapters, endpoint contracts and the shared hook unchanged.

## Keep student route checks in their observed order

Reuse the exact JSON POST dispatcher for Tube fares and the existing admission helper for ledger operations, team selection and chat. Keep the Calendar file route separate because it accepts multipart bodies. Keep the check order and failure handling of each operation. Switching the order of the checks in a local ledger test changed 12 responses when a simulated permission changed while a grant check was in flight. Reuse the unchanged URL pathname when comparing exact paths, including trailing slashes.

## Share owner text controls while each page owns its edits

A schema-driven form would also have to represent wiki review state, connection settings and source choices. Shared labeled inputs and close headings remove repeated event and accessibility wiring while leaving those decisions with the pages. The close button always uses button type. Adding an editor requires no change to provider policy, request handling or the shared field contract.

## Preserve the exact message pair during outcome recording and replay

A saved outcome identifies the answer, but that identity alone cannot establish that the supplied prompt still belongs to the recorded conversation. A second read of the answer while assembling evidence also allowed a newer message to replace the original bytes. Synthetic tests on 1fc05e613 triggered the observer on seven invalid replays and recorded five observations after changes to the pair.

Expose the raw rows underlying the positional store reader so the learning store can validate both messages and keep their exact text and creation times through the insert. Retain owner and kind filters, positional ordering, the binding limit and response-size fallback. Apply the same pair checks to an existing outcome before allowing observation. Preserve valid outcomes after the short-lived task capture expires. Creating a new outcome still requires that capture and the existing evidence checks. The alternative of reloading every dependency for an already recorded answer would make recovery of valid historical observations depend on the capture lifetime. No change to model routing, receipt format, ledger schema or provider execution is required.

## Reconcile the open turn set once

Admission and acquisition each evaluated five updates on the same indexed set of open turns in transactional batches. Only one update can close a row. Preserve the previous precedence in one SQL CASE over the same owner, conversation, statuses and time cutoffs. A pending row with an explicit JSON null fence still counts as fenced. Only interruption removes a lease. Keep both reconciliation points because the queue can change after admission. This reduces repeated SQL preparation without changing stored data, provider policy or retry authority.

When assembling the per-pair provenance query, skip only an explicitly serialized empty list in array-local NOT EXISTS checks. SQLite json_each('[]') yields no rows for any database state. Retain every other list, including malformed or unexpected legacy types, along with independent recursive provenance, forget, permission, turn and commitment checks. Keep each clause with its positional bindings so adding a list only requires adding one tuple.

## Share common retrieval words and scan the task topic once

Task planning previously extracted identical terms twice. The 16 search terms are always a prefix of the 24 topic terms, so one ordered distinct scan serves both. Document ranking and task planning share 36 ignored words. A single universal vocabulary would change the handling of provider names, timing and source references. Keep separate exclusions and token grammars, with a common pure selection function. Adding another query policy does not require changes to the selection loop, tool admission or provider dispatch.

## Represent missing correction and publication evidence explicitly

Synthetic deletions can make a previously valid correction lookup return null. The store already rejects that case. Keep the nullable type until the existing guard. A publisher may also omit a date. Use an explicit invalid numeric timestamp in that case. Avoid coercing null to a date string or skipping deduplication. Retain the existing rule that an undated publication is seen but never triggers an alert.

## Check specialist results at the join

A timer alone can fire after an adapter resolves, and a timestamp alone can remain unchanged across a cancellation. Check the clock on return and compare the stored status on writes. Waiting for each provider to cooperate with cancellation could hold the parent open indefinitely. Release the wait on abort, keep late provider results outside the state transition and discard documents that lose access before synthesis. Grouped positional reads reduce database calls and preserve missing slots. Reuse the shared source expiry rules and retain the existing evidence-only response format.

## Bind specialist evidence to the document read

An access check immediately before saving still leaves time for a change. Add the existing privacy, source revision and expiry checks to the accepting SQL statement. Include the references in the child, joined result and chat message so existing revocation and append controls apply. Keep these references out of the public task view. Legacy results have no pinned revision. Require unchanged source timestamps and retain their nested selection edges during revocation. No provider or model contract changes.

## Share the draft editor request lifecycle

Each draft action acquired the same synchronous guard and released it separately. Keep one typed request helper in the editor. Separate callbacks retain action-specific request bodies and receipt handling. Await only the request so applying its result and releasing the guard remain in the same continuation. Moving these actions into a global queue would couple independent editors and change their concurrency.

## Keep quoted Calendar notes distinct from event titles

Mask the first quoted value after an explicit Notes, Note or Description label once at the parser boundary. Handling it in the title fallback alone left independent date, venue and Meet rules able to reinterpret a note as a command. The scan consumes whole quoted fields so a label inside a title stays literal. It preserves the stored description limit of 8,000 characters. The bare-hour rule ignores only matches inside a qualified start or end clause. These changes are local to pending-event parsing and preserve existing tool, model and provider contracts.

## Keep explicit commitment numbers ahead of the previous selection

The inventory recognized “item two” as a numbered target while also accepting a model request to reuse the commitment just shown. Two synthetic commitments reproduced a wrong review link. Use the existing numbered parser for both checks so accepted number words stay in sync. Keep the broader veto on digits and the existing quote and negation checks. An inconsistent selection asks for clarification. The model cannot redirect the user to a different approval.
