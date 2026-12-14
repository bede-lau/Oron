# Architecture: stable contracts

Updated 28 November 2026. This file holds contracts that change rarely. Lifecycles, limits and the verification matrix are in [design.md](design.md). Reasons are in [decisions.md](decisions.md). Durable working rules are in [AGENTS.md](../AGENTS.md).

Status words used here and in design.md: **intended** (agreed, not built), **implemented** (in source on the named branch), **verified** (observed by a named test or run).

## Read the private journal for a selected week

The student journal accepts one exact week-ending date up to the student’s local today. The signed route uses the existing scoped entries and stable overview consent. The response identifies both ends of the selected seven-day window. Source links identify the entries behind each rated day. A prior seven-day comparison appears when both weeks have enough rated dates. Returning to the latest week stays a read. A cancelled growth reminder focuses the control for the entry that opened it. [Journal reader](../site/lib/oron/wellbeing-journal.ts) · [Journal UI](../site/app/oron-wellbeing-journal.tsx)

## Draft a commitment from a selected Gmail message

Gmail issues a purpose-specific commitment proof only for an explicitly opened body. It binds the verified header and body digest, the exact message selection, both read connection revisions and the current student grant. The draft and review use opaque, expiring proofs and keep their proposed fields in the open browser view. Approval repeats the exact body check and confirms one private commitment with the current Gmail and workspace guards. The stored source reference comes from the same verified Inbox message and can reopen its header. An exact repeated approval reads the recorded receipt without another body read. [Gmail body proof](../site/lib/oron/student-gmail-content.ts) · [Commitment review and save](../site/lib/oron/student-gmail-commitment.ts)

Gmail-backed Calendar capture and private commitment reviews use one verifier for signed source claims and exact message readback. Each product keeps its own signing purpose and feature policy. Opening a signed claim stays local. Only a separate verification step rereads the selected message and compares its original header and body digest.

## Watch Premier League kickoff changes

The fixture source shares OpenLigaDB transport and roster verification with final scores. The watch registry names the source explicitly, and the signed review records the exact club and season. A fixture observation uses the current and next matchweeks and returns a distinct baseline, current upcoming evidence and any changes. The shared cache holds public schedule fields, matchweek markers and observation time. If a marker changes, the observer reloads that matchweek. Private watch state keeps the stable match ID and prior kickoff. A delayed alert can send only after a current source check verifies the exact fixture and a future kickoff. [Source registry](../site/lib/oron/student-watch-feeds.ts) · [Football provider](../site/lib/oron/student-premier-league.ts) · [Watch delivery](../site/lib/oron/student-public-watch.ts)

## Review and record selected CSV expenses

The browser parses an explicit UTF-8 CSV up to 64 KB and 200 data rows. The student chooses up to 20 rows with an exact ISO date, positive debit and supported currency. The file, filename, and descriptions stay on the device. A signed review receives the selected fields and row numbers with a file digest. The server derives an opaque per-workspace ID for each row and stores normalized expenses and CSV provenance in the encrypted ledger. One guarded write commits a batch and its short-lived receipt together. A conflict on any selected row stops the batch. A repeat of the same approval reads the current ledger through its receipt. [Browser parser](../site/lib/oron/spending-ledger-csv.ts) · [Spending ledger](../site/lib/oron/spending-ledger.ts)

## Prepare exact grocery choices from a private request

The student grocery route first interprets bounded literal text under the existing student grant. It returns editable candidates for fixed catalogue aliases, missing pack information, unmatched lines and the requested budget condition. This produces no provider call or saved quote. After resolving missing sizes and accepting any exclusions, a separate consented review sends exact product IDs through the existing UK price check. The sealed review carries the inclusive or strict ceiling through expiry and an offer recheck. Only the explicit open action can produce the retailer basket link. [Grocery adapter](../site/lib/oron/grocery-basket.ts) · [Student grocery lifecycle](../site/lib/oron/student-grocery.ts)

## Save a private grocery follow-up

A signed student with a current basket quote chooses a date, time and time zone. The follow-up review binds the current quote and the exact requested schedule. Explicit confirmation uses the existing private commitment and reminder record, checking the workspace and live quote as part of the write. The quote gives the task a durable identity. Its private receipt can distinguish a saved task, a conflicting time, and an unfinished review after an interrupted response. The existing commitment removal marker prevents an old confirmation from recreating a forgotten task. The merchant link and the follow-up have independent controls. The follow-up sends no provider requests. [Student grocery lifecycle](../site/lib/oron/student-grocery.ts) · [Private reminder write](../site/lib/oron/student-study-goals.ts)

## Invalidate a private recap when its source changes

Each recap pins one to ten saved note versions. The server checks every pin and the current student grant in one query before returning a draft or confirming that a draft can be copied. The confirmation returns only current status. A same-workspace browser signal after a confirmed or uncertain edit cancels older reads and closes any visible recap; focus refresh covers reopening a tab. A cross-device edit has no browser signal, so copying still checks the source. Changes to the editable draft stay on the device. A stale source or cancelled request cannot supply data to the clipboard writer. [Student memory](../site/lib/oron/student-memory.ts) · [Student recap UI](../site/app/student-memory.tsx)

## Watch the final scores of one Premier League team

The signed roster endpoint exposes club IDs, names and the current season. An exact roster selection or an unambiguous private Telegram request starts the existing watch review. Confirmation binds the exact ID and season, check interval and destination. The ordinary scheduler checks access before source reads. OpenLigaDB gets fixed public paths for the roster, current round and two exact rounds. Public payloads can share a short cache. The first verified read establishes a silent baseline. A later recorded final or correction follows the existing per-watch persistence, quiet-hours and recipient checks. A failed provider read preserves the previous verified score and check time. [Provider adapter](../site/lib/oron/student-premier-league.ts) · [Scoped watch lifecycle](../site/lib/oron/student-public-watch.ts)

## Cancel a confirmed test appointment

A current future appointment can move through cancellation review, one claimed provider call, and verified, failed or uncertain receipt. The isolated connection and exact original booking remain pinned throughout. When the provider response is lost, a check reads the same receipt without sending the cancellation again. The original interval stays reserved until the isolated provider returns its marked absence response. The historical receipt survives rebooking that slot. Cancellation and reschedule each require a current review and exclude a competing review or unresolved write. [`student-appointment-sandbox.ts`](../site/lib/oron/student-appointment-sandbox.ts)

## Include Calendar counts in a scheduled student agenda

Enable the option in an exact private Telegram agenda review. Bind the selected Google Calendar connection before confirming the encrypted schedule. On its due local day, the authenticated scheduler reads one bounded Calendar projection per wake, alongside the existing private local counts. Repeat or next-wake work preserves the normal agenda receipt fence. A changed Calendar, chat, schedule or delivery policy invalidates evidence before dispatch. Store the Calendar status and check time. Only the resulting count or an explicit partial or unavailable notice enters the Telegram message. [`student-daily-agenda.ts`](../site/lib/oron/student-daily-agenda.ts) · [`student-daily-agenda-delivery.ts`](../site/lib/oron/student-daily-agenda-delivery.ts)

## Carry a reminder draft into a private commitment

The ordinary web reminder review can show a candidate person, day, time and zone parsed from the request. A missing clock stays empty. A separate action pins the current draft version and signed student, then opens the existing editable commitment form. A transition has no calendar, contact or delivery side effects. The explicit private save uses the current field review and the same grant and draft guards. An expired or replaced draft, a peer version, and a reminder reschedule cannot convert. [`student-reminder-brief.ts`](../site/lib/oron/student-reminder-brief.ts)

## Review a pasted note as a private commitment

In Your day, a student can explicitly review a pasted note through a signed action. Ordinary reminder messages keep their existing grammar. The review keeps the original note in the sealed temporary draft and lets the student fill uncertain fields before a separate review and save. If the response is lost, the same note and requested time zone read the existing unreviewed draft. A different note keeps the current draft intact. A note that looks like a command stays literal. Opening the review sends no message and creates no saved commitment.

## Reply to a current student check-in

A signed private Telegram reply to the latest eligible recurring receipt can receive ordinary coaching in the selected tone or urgent human-support guidance. The matching active goal, receipt, occurrence, bot and binding must still be current at dispatch. The urgent direct response can be sent during quiet hours. Ordinary coaching respects the quiet-hours policy checked before dispatch. Neither records a step or changes cadence. An explicit `step done` reply uses the existing outcome transition. [`student-study-delivery.ts`](../site/lib/oron/student-study-delivery.ts) · [Signed checks](../site/tests/student-study-delivery.test.ts)

## Record a paid subscription expense

Due and past rows identify an exact occurrence for review. The student supplies the recorded date, amount and category in the billed currency, then approves those fields. A repeat uses the same private ledger identity for that student, subscription and occurrence date. The write checks the current student grant and exact subscription snapshot with the ledger revision. Readback uses the resulting ledger entry after an interrupted reply. Corrections keep occurrence identity. Intentional removal prevents older confirmations from restoring the expense. The scheduled forecast retains its own rows and totals.

The signed month read reuses the exact occurrence link in the current private ledger. A due row can offer review, show its current linked entry, or wait out the existing replay protection for a recently forgotten entry. Two months can link separate entries for the same subscription. Corrected ledger fields stay visible through the same occurrence link. A successful save or receipt readback updates only that row in the open view. A changed forecast leaves the linked manual entry intact.

## Watch the official TechCrunch feed

Deletion replaces the exact saved student watch in one guarded write. Active list, due-work selection, final dispatch and receipt settlement require the normal watch record kind. The removed record holds only a short-lived receipt, so old creation approvals cannot restore its data. The receipt expires after the original approval window and is pruned in bounded batches.

The student feed selector and private Telegram review pin TechCrunch to its official HTTPS RSS endpoint. The shared student watch flow reviews destination and schedule before confirmation. The publisher reader validates the feed and its article origins. The first qualified read seeds the private baseline. A later dated article qualifies only if it is newer than the previous baseline and unknown by both identifier and normalized URL. A failed read preserves the baseline. Delivery, quiet hours, revision guards and receipt deduplication use the existing student watch states.

## Watch a Google News query

Review an explicit public query, UK-English Google News source, schedule and destination. Construct the RSS request from the approved query and a fixed host and path. The source sees the query. The watch stores a silent first baseline and can alert on newly observed dated articles. It uses the Google News item identifier and canonical result link for duplicate checks. Show the reported publisher as text, where present. A failed read preserves the baseline.

## Recover the current group after an interrupted membership reply

Join, decline and leave still use the exact signed group revision. The board can show a current invitation, member view, closed access or an unresolved check. After an ambiguous mutation response, remove the old view and ask for the current signed state once. A fresh invitation or member response becomes current. A definitive denial closes access. A second unavailable response leaves the retry action as a membership read. The existing group data and applicable notices remain governed by the server’s membership revision.

## Transfer group ownership with a joined successor

The board stores at most one offer from its current owner to a joined member. Both can view and close it. The chosen member can accept the exact current offer under the existing revision guard until its deadline. An expired offer stays out of the current board, and leaving or revoking the member consumes the offer. Acceptance updates the ownership column and group revision together, preserving shared data and membership. The former owner has the ordinary member controls, including Leave. [Group coordination](../site/lib/oron/group-coordination.ts)

## Admit people to the group pilot

Oron uses its existing Sites sign-in. Set `GROUP_COORDINATION_PREVIEW=pilot` in Sites to expose the signed `/group-coordination/access` page, which reveals only the visitor’s own Site account ID. Older releases ignore the `pilot` value, so rolling back does not open a board. A coordinator admits people who chose to share that ID by setting `GROUP_COORDINATION_PILOT_PARTICIPANTS` to a JSON array of exact IDs. The list defaults to empty and is capped at 64. Only admitted accounts can start a board. An admitted participant must still accept a group-specific invitation before they can view shared tasks or enter availability. A group holds at most eight active members and invitations. Group access grants no private app or connector access.

The admission policy lives in `group-access.ts`. The domain checks it before accessing a board, accepting an invitation or yielding an agreed Calendar source. If an already joined account loses admission, the board pauses until the owner removes that membership. Its approval history is unavailable for new Calendar writes or deliveries during the pause. Removal releases assigned work and invalidates the old agreement through the existing board revision. Each Telegram alert still requires that member’s separate current student access, board opt-in and verified private Telegram binding. The pilot is designed for a small manual cohort. Multi-user field usability and live delivery latency still need pilot measurement.

## Deliver a current group plan notice

Before claiming a queued proposal, time change or response alert, require the exact current plan and a future start. Check the same plan and recipient again immediately before sending. For vote responses also require the latest response notice. Withdrawing a plan can send its own generic board update. It makes pending alerts for that earlier plan cancel and preserves the history of alerts already sent or uncertain.

## Download a selected period of the private manual ledger

The spending ledger can be closed, open, or open with an export read in flight. Export captures the selected month or all entries, then reads the current signed ledger. It writes the chosen rows to a local JSON file with currency and basis. An invalid or failed snapshot leaves the file absent. Closing the ledger cancels an in-progress export. Entry review, confirmation, forecasts and bank consent keep their separate states.

## Export current journal entries

The signed journal view is the source for saved reflections, goal history and weekly evidence. A confirmed removal targets one entry and revision. The next successful read recomputes evidence from the remaining entries. Export starts a fresh signed read before building the local JSON. A failed or cancelled read yields no file. Leaving the panel cancels the response. A deleted edit or stale reminder review clears with the newly read rows. A separately approved private reminder is a distinct workspace record.

## Review and clear a private journal

The existing journal route serves the owner and enrolled students within their original private scopes. A short-lived review shows the entry count. Confirmation pins the exact entry revisions, current journal preferences and grant. The database applies the pause, row removal and minimal receipt together. A repeat of that approved request can recover the same receipt without touching later entries.

A clear starts a new journal data generation. Entry writers check current preferences and withhold writes from older generations. A reader that crosses a completed clear withholds earlier entries and reports. Student growth reminders already approved as independent workspace records retain their existing controls.

## Change journal and overview consent

Journal off, journal on and journal with overview have separate consent revisions. A signed preference change checks the revision shown when the choice was made. An outdated choice can only reduce current access. After the first versioned choice, older clients have the same restriction. A rejected response leaves the old controls and overview hidden until a current read. A report read that crosses a consent change returns current preferences and withholds its earlier evidence. Pausing retains the student's saved entries and their existing export controls.

## Withdraw one current availability window

A signed member can withdraw one normalized interval at the current board revision. Recompute overlap in the same group update. A plan that still fits keeps its identity and votes. If the plan no longer fits, the same update withdraws it and invalidates obsolete pending proposal notices. Delivery receipts preserve any outcome already observed.

## A private reminder for a forecasted renewal

The subscription engine derives the exact occurrence. A reminder review binds its date and source version to the student's chosen time. The guarded confirmation checks the current source. One saved reminder identity represents one subscription and renewal date, including after re-enrollment. The saved schedule is a private snapshot.

## Move a verified test appointment

A move review references the signed student's existing booking and a newly available slot. The provider write uses the existing receipt ID. The unchanged booking claim and proposed interval both remain reserved from the first attempt until exact readback. Verification changes the confirmed time and frees the original interval. A read of the original time during uncertainty leaves both claims in place.

## Public listing capture

The student calendar ticket records the sanitized public source, selected fields and check time. Oron applies the publisher's access rules and reads one bounded Eventbrite response. The numeric listing ID gives equivalent event links one source identity. Google receives only the reviewed calendar fields through the existing approval boundary.

## Calendar capture to a student Google event

The capture ticket supplies exact reviewed fields and a current source witness. The student Google event flow owns the provider approval, one-shot write and independent readback. The original attachment and extraction output stay in the capture boundary. Only the reviewed event fields reach Google.

For Gmail, the student opens one Inbox message and requests capture with a short-lived proof of the checked body. A matching reread produces a proposed or incomplete event. The same review can lead to an approved calendar file or a separate Google Calendar approval. The source revision and both Gmail connection versions fence the pending write. Reconnection keeps the same provider event identity when the source and reviewed fields match.

## Private reply copy to Gmail Drafts

The current saved reply and exact Inbox selection enter a provider draft review. Separate, same-account Google compose authorization moves it to ready. The final approval claims one attempt for the stable Gmail message and mailbox, then removes write authority from the persisted state. Acknowledgment supplies a provider-generated ID for separate read-only verification. A missing acknowledgment remains unresolved. Expiry clears unused reviews while preserving attempted and verified receipts.

## Student workspace self-leave

The student requests an expiring review for their current access grant. Confirming uses the existing atomic workspace revocation and scoped integration cleanup. The private shell clears in the current tab and broadcasts only its opaque workspace scope to other tabs. Owner restoration issues a new grant generation. An older review cannot revoke restored access.

## London bus arrivals

Student search produces an expiring location ticket. Choosing the location produces tickets for the exact physical stops returned by TfL. Choosing one stop retrieves up to six future predictions and a source link. Each request uses the shared TfL rate limits and checks student access before retrieval and before returning results. Expiry returns the student to search. A location or direction change clears the view and discards late results.

## London Underground station arrivals

An enrolled student searches by station name. The bounded TfL search asks for Tube stops with hubs excluded. It issues a short signed ticket for each exact Underground station. Choosing or refreshing that station reads its fixed Arrivals endpoint. Validate the station and mode before keeping up to six fresh predictions. Preserve their reported times and show the separate check time. An empty result states that TfL supplied no current predictions.

## Scheduled study step outcomes

An active recurring goal exposes the current due occurrence calculated from the goal’s local calendar and saved due time. Workspace completion and deferral update the encrypted latest outcome and advance the regular cadence in one revision-checked write. The Telegram webhook adds its current signed recipient, sent parent receipt and attempt fence to the same write. Telegram advances its own delivery schedule independently. An unanswered older slot cannot turn a current reply into a change to a past one. Read-only reconciliation recovers a committed change after a browser response is lost.

## Private workspace support for a study step

The student study-goal component displays user-requested support for one active goal version. The view owns that state. Selecting a goal change enters the existing study-goal review, and the current server revision still governs any save.

## Manual student subscription forecasts

The student ledger routes a separate recurring schedule resource. An encrypted, student-scoped collection stores approved user-entered schedules and receipts for exact retries. The month projection is read-only. Compute occurrences directly from the original date and return integer totals by billed currency. The ledger keeps its own records and totals independently.

## Selected WordPress.com watch

The workspace or private Telegram review resolves the selected homepage or feed to an exact canonical HTTPS origin. A scope-checked and bounded publisher request verifies the WordPress.com numeric site ID. Confirmation seals the ID with the approved cadence and destination for the existing watch scheduler. A verified first observation sets a silent baseline. A new public post can queue a private alert with the original link. Quiet-hour release requires a current publisher check, with bounded retries for temporary failures. An identity or origin change clears the pending alert and preserves the prior baseline. The legacy fixed Tao watch uses its established site ID.

## Private Telegram watch controls

The Telegram update router supplies a verified private binding and native reply metadata. The watch module resolves a single current successful receipt in that student's scope, checks the exact saved Telegram connection, and applies pause, resume, snooze or stop through the ordinary watch mutation. The write verifies the same receipt, student, connection and watch version. The scheduler still reads the same watch state.

## Private follow-up for a journal next step

The journal and study permissions gate this handoff. The sealed review pins the source entry revision, current consent and student grant. The workspace write checks those witnesses atomically. The resulting reminder contains the reviewed title and schedule. The workspace-only property excludes it from Telegram projections and delivery.

## Official venue listing to a private reminder

The student watch and study permissions gate this flow. A deliberate action reads the existing fixed-host venue calendar, and a sealed review pins an exact listing and the chosen London date and time. A confirmed review revalidates the official listing and saves through the existing one-off workspace reminder. A retry can recover a previously saved reminder after the venue source changes.

## Google Calendar day in private Telegram

The linked student router accepts an explicit Google Calendar day command. A sealed approval pins the date, time zone, read-grant version, student scope and chat binding. The directly typed code claims one read. Reuse the existing primary Calendar reader to request the exact local-day interval. Return a bounded title and time projection to the current private chat after the final binding, date and grant check. The date review and its receipt carry no event content.

## Shared task ownership

The group record owns task status, current assignment and pending invitations. Use the signed actor and current record revision for every change. Only the joined assignee can return their open task to unassigned. A concurrent completion and release cannot both win the same revision.

## Student public source discovery

The signed watch workspace submits a public topic to a separate discovery action. The action resolves the active student grant, uses the shared durable search allowance and a short per-student lease, and passes the public query to the existing bounded web search. The display contract is a short list of cited public URLs with titles and page-watch eligibility. The browser owns the transient topic and leads. Current page validation, watch approval, storage, baseline, scheduling and delivery remain with the existing watch workflow.

## Recurring student topic watches

The reviewed topic, baseline and cited matches are encrypted within the student's watch record. The due time, lane marker and revision let the Site claim the next eligible watch in one bounded request. The existing Railway scheduler can run a second timer on a distinct signed route with a 30-second deadline. The search adapter uses the shared provider quota, caps its request at 18 seconds, and passes observations through the existing search qualification and private student watch delivery rules. Both ends opt in independently. The ordinary scheduler selects page and feed records in its own request.

Private Telegram can create the same review from a directly typed public-topic command. The Telegram identity and binding guard fence the review to the current student, chat and update sequence. Confirmation enters the existing due-watch flow and uses the student's explicit delivery choice.

## Manual budget period

The private ledger filters manual entries by the date the student entered. The owner calculator keeps its fields in the open view. An enrolled student can load private targets for one selected month and choose a currency and optional expense category. Comparisons use integer minor units and present recorded expenses, estimates and an optional set-aside separately. The selected month has its own loading, retry and current states.

A target can be absent, current or awaiting an exact save or removal review. Confirmation checks the student grant, target revision and the encrypted storage revision. A stale review returns to the current target and requires a fresh decision. After an uncertain response, a read-only status check can recover the exact receipt or show that the review is still ready. Removing a target leaves a short-lived replay fence and preserves ledger entries. [Student targets](../site/lib/oron/student-monthly-budget.ts) · [Ledger panel](../site/app/student-monthly-budget.tsx)

## Provider-side Inbox search

The signed search route accepts a typed query and optional sealed page cursor. It uses the current Gmail content grant to list Inbox IDs and the independently scoped metadata grant to verify displayed headers. The browser owns selection and navigation. The existing exact-subject action still matches the recent header page, and the selected-message reader and drafts keep their own explicit actions.

## Selected Inbox message summary

The reader can issue a short-lived proof of the displayed message when a summary model is configured. The summary handler owns explicit model consent, revalidation and bounded generation. It calls the existing exact selected-message reader before and after sending text, and uses the existing OpenAI transport. The browser keeps the summary with that message until the selection or connection changes.

Live verification requires the selected-message Gmail connection and `STUDENT_GMAIL_SUMMARY_MODEL` with the existing direct OpenAI configuration or signed runtime. The user-facing consent must describe the selected-text transfer. The request disables Responses storage. Keep the production Google OAuth and Limited Use disclosures in scope when enabling the feature.

## Selected Inbox message content

The signed Inbox keeps the existing metadata grant and adds a separate optional content grant for the same Google identity. A purpose-bound selection carries the exact header to the content handler. The grant adapter owns consent and current-account checks. The content reader owns bounded decoding of Gmail's structured MIME response. The browser renders the resulting text literally and clears it when the selected source or permission changes.

The content connection uses its own project and callback. Configure `STUDENT_GMAIL_CONTENT_PROJECT_NUMBER`, `STUDENT_GMAIL_CONTENT_CLIENT_ID`, and `STUDENT_GMAIL_CONTENT_CLIENT_SECRET` for the verified deployment. Enroll the permitted students with `STUDENT_GMAIL_CONTENT_PARTICIPANTS` in addition to the Inbox metadata enrollment. The Google OAuth application must authorize that deployment's `/api/student-workspace/gmail-content/callback` and the restricted read scope before the live consent test.

## Assisted student inbox replies

The private Inbox editor binds a suggestion to an exact current header and connection. The suggestion handler owns consent, request limits and source checks. It sends only student-supplied text to the configured OpenAI model and returns plain text to the editor. The existing Inbox adapter owns metadata reads. The existing draft lifecycle owns all confirmation and encrypted storage.

## Calendar-aware private day brief

The signed student day API composes the existing workspace brief with a deliberate read of the primary Google Calendar. The brief composer owns the selected date and source outcome. The Google adapter owns authorized reads, bounded provider responses and the check time. The browser merges verified events into the timeline and identifies their source. The local day endpoint and the Telegram scheduler use their existing routes.

## Student Inbox reply drafts

The Inbox page mounts a private reply editor for one deliberately selected header. A dedicated handler at the existing signed student Gmail endpoint owns draft review and storage. It uses the current Gmail read binding, the purpose-bound header verifier and the student workspace write guard. Draft text is held in the student workspace with the existing encryption. Gmail's existing metadata adapter owns all external requests. This handler adds no Gmail write, send, background job or model call.

## Exact TfL Cycle Hire read

A student in the existing TfL travel cohort can search for a dock, then check a selected result. The search seals the exact public dock identity and title for five minutes in the student’s scope. The shared TfL transport bounds outbound calls and size and refuses redirects. The check verifies the exact returned dock, common source time, valid inventory and closed status before returning. The browser maintains an independent selection and drops late results after an edit. The provider report and Oron check have separate timestamps.

## Recent Inbox in Your day

The signed day route accepts one explicit Gmail check. It resolves the student's current metadata grant, makes one Inbox list call and at most three verified metadata reads, and projects only sender, subject and received time. The provider connection fence also covers the existing Inbox picker generation. The browser preview has its own read state and drops results when the Gmail connection changes. The local day and Google Calendar projection stay independent.

## Private voice commitment input

The existing voice permission is purpose-bound to a reminder or a commitment. The Telegram webhook accepts a fresh, linked one-note grant and uses the existing bounded transcription adapter. Recognized commitment text is sealed in the same temporary permission state. The webhook response gives readiness only. The signed Your day endpoint checks the live scope and binding around decrypting that exact candidate. It makes no provider request or change to the typed draft. A deliberate browser action fills an empty composer, while concurrent user edits take precedence. The existing capture, review and private save handle the rest.

## Student commitment timing

An encrypted private commitment binds the reviewed deadline to the task and person. Its optional follow-up is a separate occurrence, reusing the one-time reminder queue only when the student chose a time. The unchanged record type projects previous combined times for older data. The existing student scope, generation and exact revision guard every save and lifecycle action. Follow-ups stay in the private workspace. The deadline drives the commitment's overdue state.

## Private provider transport

Fixed bank, transcription and sandbox booking adapters verify the configured host and refuse HTTP redirects before interpreting the provider response. The Plaid workflow guards one token exchange and preserves explicit uncertain and disconnecting states. The reviewed booking flow stores the approved revision and scopes readback to the precise submitted reservation. The Telegram voice flow consumes one consent before sending synthetic or user-provided audio for transcription. The interpreted task enters the existing reminder review and typed-confirmation flow.

## Student Google transport

The signed student API composes separate Calendar read, Calendar write, Gmail and Contacts projects and grants. The OAuth exchange, identity lookup, data fetch, event submission and reconciliation use their exact approved endpoints. Manual redirect mode keeps authorization and provider payloads within those targets. The pinned JOSE client checks the signing keys on its fixed endpoint. Provider-specific scopes, result projections and active student grants govern reads. The event orchestration commits its exact provider ID and consumes the write authority before dispatch. A separate read binding verifies the recorded event.

One Inbox label action binds the current metadata grant, its verified Google account, the exact message header and one existing user label. Reading labels uses the existing metadata grant. Oron uses a distinct short-lived Gmail modification grant for the reviewed addition. Its adapter sends only that exact addition. A final approval claims one provider call. An independent metadata read supplies the receipt. Recovery after an uncertain reply reads the selected message through the current metadata grant.

Contacts search can return five-minute selections for visibly distinguishable results. A sealed selection binds the owner scope, grant generation, connection version, exact provider record and displayed fields. A signed confirmation reads one Google People record through the same read-only connection. It compares the returned record with the selection before releasing the name and permitted emails. Search, selection and confirmation details remain transient. [Student Contacts reader](../site/lib/oron/student-contacts.ts)

The group board hands the personal Calendar lane a group ID, plan ID and board revision. The server loads the time and title from the current agreed plan and checks joined membership again at dispatch. The board still offers calendar-file export. The private copy has no guests or reminders. Its approved content and write authority are scoped to the student and their selected Google account. Once a write can have reached Google, the readback uses only the student's event receipt so a later group change cannot prevent verification.

## Public reader transport

Each public adapter owns its fixed origin, request shape, limits and evidence validation. Workerd fetch uses manual redirect mode and stops at any redirect. Trading, booking and checkout remain separate actions. For scheduled watches, the existing scheduler owns the approved cadence, freshness, baseline, alert eligibility, and delivery receipt.

## Student Tube line status

The signed student workspace adds a separate, default-off line status action behind `STUDENT_TUBE_STATUS_PARTICIPANTS`. The page and API compose the new card and route. The feature accepts an exact ID from the existing eleven-line registry and calls the established TfL validation and quota policy. No scheduler, timetable or model integration is required. The provider receives a public line ID. Oron retains content-free shared lease and quota metadata. The status result is transient in the requesting browser.

The shared transport boundary accepts the fixed TfL URL, checks freshness, source shape and exact line, and rejects unsafe or unusable responses. The scheduled-watch caller retains ownership of baseline and alert state. The new interactive caller has no notification permission.

## Cloud computer executor

Status: intended on `codex/oron-cloud-computer-executor`. This section is updated to implemented and verified as the branch progresses.

### Purpose

Oron's own OpenAI API executor carries out bounded, real, multi-step work on a disposable cloud desktop: it leases one sandbox VM, lets a Responses model look at screenshots and request mouse and keyboard actions, returns honest observations, and destroys the VM. The first eligible work is read-only shopping discovery ending in hand-off links. Codex, the Browser Companion, a local browser and the model are not the executor.

The optional Playwright provider implements the same driver and lease contract for Chromium. A dedicated runtime provides isolation, egress controls, and leases that can be enumerated independently of the executor process. The adapter checks the live origin and the link layout of the observed page, opens a specific inspected address without running the link's click handler, and verifies the resulting location. Provider selection stays at the composition root.

The Site uses the signed job API to dispatch once per eligible owner chat turn. The chat card uses the owner-authenticated status, cancellation and verification routes. For a public read requested by the paired Telegram owner, the same model-selected tool starts the job and records the exact pair, update and turn. The signed delivery tick requests terminal status by owner and job ID. It requires a committed chat receipt, a delivered acknowledgement, a current privacy revision and a matching pair before sending the result. The Telegram adapter accepts one public HTTPS address without query parameters or credentials. It sends no conversation history to the executor. Web and Telegram share URL extraction. Trailing prose punctuation on a bare link stays outside the exact address sent to the executor. Explicit URL delimiters preserve literal path characters, subject to the existing URL policy.

Independent Shopping verification calls the product reader and stores an owner-scoped receipt in D1. The signed executor job is the authority for the browser observation and lease state. The verification receipt is the authority for independently confirmed product and price.

### Layers and dependency direction

```
entry point (owner API, chat routing)
        |
   orchestrator ---------------> job store (contract)
        |        \
        |         +------------> task policy
        v
  Responses loop  -------------> OpenAI Responses API (fetch)
        |
        v
 sandbox provider factory -----> sandbox driver   (contracts; adapters plug in)
```

Each box is one module. Arrows are the only allowed dependencies. Adapters depend on the contracts; nothing stable depends on an adapter.

| Module | Owns | Must not |
|---|---|---|
| Provider factory and driver (`contracts`, `registry`, `adapters/*`) | Creating, addressing, listing and destroying a sandbox; translating a scoped action into provider input; screenshots | Decide whether an action is allowed; talk to a model |
| Task policy | Validating a job, its allowed hosts and limits; checking each requested action; classifying stop conditions | Call a provider or a model |
| Responses loop | The OpenAI request and response shapes: outer function tools, inner `computer` tool, `previous_response_id`, screenshots as `computer_call_output` | Create or destroy resources; persist jobs |
| Orchestrator | Dispatch, the single lease per job, TTL, caps, cancellation, teardown, reconciliation, the job record | Know any provider SDK or any OpenAI wire detail |
| Entry point | Owner authentication, input parsing, feature gate, replies | Run actions |

### Provider contract

A **provider factory** has a stable `id` and three operations: `create(spec)` returns a driver for one new sandbox, `destroy(externalId)` is idempotent and succeeds when the sandbox is already gone, and `list()` returns the sandboxes carrying Oron's metadata so that reconciliation can find leftovers. `spec` carries only the lease ID, the provider TTL, the screen size and the start address. It never carries a key, a cookie or owner data.

A **driver** exposes only `screenshot` and `act` with four actions: plain left `click`, `move`, `scroll` and `wait`, plus a required **page guard** (`location`, `hitTest`). There is no typing, key press, drag, address bar, shell, file, clipboard, stream or remote-desktop operation in the contract, so an adapter cannot be asked for one. A driver without a working guard gets no actions and no screenshots.

Adapters register themselves with the registry at a composition root (the Site for in-process fixtures, the executor service for cloud providers). Adding an adapter is a new file plus one registration line. The fixture test suite adds a second adapter this way with no edit to contracts, policy, loop or orchestrator.

### Tool contract (model-visible)

The outer Responses conversation is given exactly three custom function tools with `strict: true` schemas and `additionalProperties: false`:

| Tool | Arguments | What code does |
|---|---|---|
| `create_sandbox_vm` | `job_id` | Orchestrator creates the job's single lease on the job's configured provider. Arguments cannot name a provider, image, size, region or TTL. A second call returns the existing lease or an error, never a second VM. |
| `run_computer_task` | `job_id`, `lease_id`, `instruction` | Policy checks scope; the loop runs a bounded inner conversation with the built-in `{type:"computer"}` tool against that lease's driver and returns a text observation. |
| `destroy_sandbox_vm` | `job_id`, `lease_id` | Orchestrator tears the lease down. Teardown also runs in `finally` whether or not the model calls this. |

Every call is checked against the job's owner, job ID and lease ID held in code. A mismatched, unknown or malformed call is refused with a tool error and counted.

The inner conversation has only the built-in `computer` tool. Its `computer_call.actions` are executed in order after the policy check; the reply is a `computer_call_output` holding a `computer_screenshot`. Pending safety checks are never acknowledged automatically: the run stops and reports them.

### Authority outside the model

Input dispatch, provider choice, lease creation, TTL, limits and teardown are code. At most one new lease per job. The model sees a lease ID, never a provider handle, stream address or credential.

### Credentials and configuration

| Setting | Lives in | Notes |
|---|---|---|
| `COMPUTER_EXECUTOR` (`off` by default) | Site | Feature gate. Off leaves chat and shopping unchanged. |
| `OPENAI_COMPUTER_MODEL` | Wherever the loop runs | Distinct, explicit, required. No default and no fallback to the chat models. |
| `COMPUTER_EXECUTOR_URL`, `COMPUTER_EXECUTOR_SECRET` | Site and executor service | Signed requests between the Site and the Node executor service. |
| `E2B_API_KEY` | Executor service only | Never in the Site, a prompt, a VM or a log. |

### Node execution service boundary

The official E2B Desktop SDK (`@e2b/desktop`) needs a current Node runtime and a job can run for minutes, which a Site request cannot hold. The cloud adapter therefore runs in a small Node service (`computer-executor/`) that imports the same stable modules. The Site sends a signed job, polls its state and stores the result. The fixture provider can run in-process for tests and local development.

### Safety contract

- The job has one exact HTTPS origin and port, fixed in code. Navigation happens only by the code-owned start address and by clicks.
- A click is hit-tested against the live DOM first and is sent only for a plain link on that origin with no credential, session or redirect parameter and no sign-in, account, basket, checkout or payment path. Buttons, forms and inputs are never clicked.
- The live address is inspected before and after every action and before every screenshot. A redirect off the origin, or a failed inspection, stops the job.
- The first real provider adds a gate before requests: the VM browser loads a rule set that blocks every request except reads on the job origin and passive assets from `COMPUTER_ASSET_HOSTS`, and the VM network allows the same hosts only. Public ingress to the sandbox is switched off explicitly (`allowPublicTraffic: false`), so the browser's debugging port is never reachable from outside. The browser starts on a blank page; readiness is checked by asking the loaded rule engine for its verdicts (no request is sent anywhere), and only then is the store opened.
- Request and response sizes to the model and provider are capped.
- Page and screenshot content is untrusted and cannot change the task or grant permission.
- Sign-in, verification and payment pages end the task with a blocked observation. Nothing is typed into them.
- Real shopping is read-only discovery. Results are leads. A hand-off link is shown only after the existing shopping reader has read that product page; basket, review and payment keep the existing owner-reviewed boundary.

### Cloud executor and Browser Companion

| | Cloud computer executor | Browser Companion (existing, unchanged) |
|---|---|---|
| Where | Disposable provider VM, no owner account | The owner's own browser and sessions |
| What the model sees | Screenshots of the VM | Nothing; structured page captures go to Oron code |
| Who acts | Model requests scoped mouse and keyboard actions, code applies them | Fixed, owner-approved steps per store profile |
| Sign-in | Stops and reports | The owner is already signed in; Oron never signs in |

The two paths share no driver, permission or credential.

### Extension point: human sign-in hand-off (intended, not built)

A lease has a `control` state: `model` (default) or `human`. The contract reserves `human` for a future reviewed hand-off in which the owner authenticates inside the sandbox. While `control` is `human` the orchestrator must refuse `screenshot` and every action, the loop must send nothing to the model, and nothing typed or displayed is stored or logged. Returning to `model` requires an explicit owner action and a fresh policy check. Today nothing can set `human`; a blocked sign-in ends the job. Building the hand-off needs its own entry in decisions.md, and it adds a state and an adapter capability without changing the existing ones.

### Related stable contracts

- Playwright uses the existing provider registry. The E2B runtime owns allocation, private browser transport, tagged discovery and verified removal. The stable job, model and provider contracts are shared with Desktop. The runtime is selected only by executor deployment configuration.

- Shopping evidence, ranking and the purchase boundary: [shopping-agent/README.md](shopping-agent/README.md).

### Retention and deployment limits

- The inner loop continues with `previous_response_id`, so requests are sent with `store: true`. OpenAI therefore retains the task instruction, the model's actions and the screenshots of the public store pages as stored response state under its own retention policy. Oron keeps no screenshots: they are held in memory for one turn and never written to a store or log. This is one reason nothing private may enter the VM.
- The executor service keeps jobs and leases in memory and is single-instance: run one process. Jobs are lost on restart; sandboxes are not, so the service reconciles against the provider on start and every minute, and the provider TTL is the backstop. Stored jobs are capped (200) and finished jobs are dropped after 24 hours; a job whose sandbox is not confirmed removed is kept until it is. A request key names one task; reuse for a different task is refused.


## Tracked Telegram calendar commitments

The owner invitation path shares the Calendar evidence preflight and reviewed action store across web chat and Telegram. The preflight binds Gmail and Calendar reads to the current account and can verify an existing event or provide evidence for a single review. A provider write requires the exact owner approval and an independently verified receipt settles it. [Reachability and retirement verification](oron-engineering-20261203/invitation-workflow-retirement.md)

An ordinary owner commitment can start in typed, unscoped chat in Telegram or on the web. The shared model router selects `capture_personal_commitment` and proposes literal fields from that turn. The handler checks those fields, resolves a single local day and one-off reminder time, and uses the existing private review in chat. An exact confirmation can resume the latest review after a detour. The follow-up write checks that the review still exists, matches the proposal, and is current. It records that review message as evidence. A reminder is optional and delivery leaves the commitment unfinished. The provider-backed invitation path below uses its own evidence and approval rules.

The `track_commitment_outcome` tool resolves a saved commitment by exact name in the same chat. A plan is named explicitly or referred to as “this plan” when only one reviewed plan matches. Marking a commitment done after verified completion is an explicit finish condition. Oron saves its link atomically with the owner instruction and reply. When exactly one saved commitment matches a name quoted by the owner, the shared model selector receives that name as verified context, even after the original confirmation rolls out of recent history. The existing workflow advances through its own approvals and readbacks. Only the original plan's verified receipts can complete the follow-up. Until then, it remains open. A scheduled pass recovers a terminal update missed by the workflow runner. Commitment status reads the latest linked actions and can include the original provider receipts when requested in Telegram.

The same tool can bind a named commitment to a single reviewed Calendar event in that chat. The signed instruction and action link commit together. The action store checks the original payload, action approval, provider receipt and current source evidence. Telegram attempts to settle the private commitment after Calendar verifies the event, and the scheduled job retries if the immediate update is missed. There is no additional Calendar write or automatic approval. Existing multi-step links still use the workflow receipt checks.

The shared action outcome watch also discovers uncertain executions for saved direct commitment links. Discovery validates the current reviewed action, instruction, source lineage and privacy revision. It waits 15 minutes after execution starts and uses the same per-action key and lease as the Telegram approval path. Each tick admits at most four candidate links and checks at most four watches. The watch can recover for seven days from that execution. A link created from Telegram can carry its original pair for an outcome notice. The receipt can still be recovered after a pairing change, while delivery checks the original pair and quiet hours. The existing receipt adapters and approval and settlement transactions remain the source of authority.

A separate workflow receipt scope uses that same action key, age window and lease. Admission requires a committed human review, the live run’s conversation, plan hash, unique external step, approved payload and original provider execution ID. The watcher rechecks current source lineage before readback. The existing runner consumes the provider receipt and prepares only the next draft. Quiet hours defer Telegram delivery even if the draft is available on the web. A new Telegram run stores its signed origin pair for receipt and review delivery. Older runs and web-origin runs without a saved pair recover quietly.

The same direct settlement accepts an explicitly linked Gmail send. A provider contract specifies the draft selector and the receipt it can use. A Gmail link resolves the quoted original subject to one committed review in the same chat. Gmail readback matches the exact sender, recipient, subject and body in Sent. The same action identity, approved payload hash and evidence fences apply through the commitment update. A sent email proves that Gmail sent the approved message. A recipient reply or delivery has a separate lifecycle. The exact Sent link is available on request.

A direct Notion outcome uses the provider-inspected page title and the original same-chat review. The registry defines how to select and validate the saved review, either by its page title or by a unique case-sensitive opening span from the approved note. The existing link and settlement transactions pin the exact note and page through the action payload hash. The provider reads the paragraph by block ID after append. Reconciliation reads only, finds a unique exact execution marker and content match within the page limit, then reads that block independently. The receipt points directly to the block. Existing page-only receipts remain in action history.

The shared watch can discover an immediately verified web action from a current Telegram commitment instruction saved before the execution. It requires the exact effect proof and original pairing. Quiet hours defer the result. The scheduler and a manual Telegram check atomically share one action-keyed notice claim and a bounded terminal marker. Explicit recipient-reply and task-completion observations stay on their own verifier.

For a direct action linked to a commitment in a different private chat, the watch uses the saved action chat to match the execution. The commitment stays in its original chat. Older links with no saved action scope continue to use the commitment chat for both. A watch still checks the exact owner, saved binding and both chats’ source messages before a readback or notice.

The reply strategy in `commitment-action-observers.ts` adds a metadata-only read of the original Sent identifier and its exact Gmail thread. The direct commitment contract remains the composition point for each outcome kind. The shared observer claims at most four due exact links per tick, checks only approved and verified actions, and moves unanswered or temporarily unavailable checks to the back of the queue for at least 30 minutes. Gmail and Google Tasks share an access check for the current commitment revision, action evidence and original approval’s Google connection and permission fingerprint. Check these together before acquiring credentials and before each provider request. A stop that arrives while the Gmail Sent read is in flight prevents the subsequent thread read. Use the same approval and the read's connection fingerprint in the atomic proof and notice writes and when returning a saved source. A replacement grant leaves a pending commitment open and its status explains which connection is preventing verification. Earlier Gmail proof rows are checked against their saved action approval and need no schema migration. Keep only the reply ID and fingerprints. A private Telegram notice also checks the original pairing and quiet hours.

Gmail reply and decision-watch providers use the same Gmail receiver authentication check. The reply reader requires one Gmail result with a passing DMARC verdict for the From domain and independently matches the recipient address and exact execution Message-ID. This is a domain signal. The reply reader inspects headers only and persists the verified reply ID with its proof marker. Older completed commitments retain their historical state. Status can restore an exact legacy link by reading the same reply under the original grant and matching the current criteria. Delivery requires a recorded authenticated proof.

A Google Tasks strategy uses the same scheduler and completion transaction. Bind the owner’s explicit finish condition to one same-chat task review. After approved creation is verified, read the receipt ID from the resolved, approved list with the same Google connection and permission fingerprint. Accept completion only when the exact reviewed content and execution marker match, the task still exists and Google reports a valid completion timestamp. Save the proof ID and any exact provider link without copying task text. The observer registry owns the read, source link and notice for each result. The shared scheduler and approval controls need no provider-specific branches. Prior Gmail observations require no migration.

The existing owner Google connection accepts a Tasks-only incremental consent request from Settings or Action review. The OAuth state stores the current connection generation, client ID and a scoped account witness. Callback validation requires the same Google account, the existing scopes plus Tasks, and an offline refresh grant. A compare-and-set updates the Google token fields while preserving unrelated preferences. The same-account upgrade retains the connection generation. Approvals tied to the earlier scope fingerprint still need fresh review. The callback returns to Settings. Task creation and subsequent tracking require their existing separate approvals.

Task execution uses the concrete list ID saved in the approval. The original draft can keep the default alias for display and hashing. A readback after an uncertain write checks the same account and approved list, finds one non-deleted match for the execution marker and then reads the exact task by ID. The detail read must confirm the reviewed fields before its provider link is recorded and any linked plan can advance.

The owner’s typed Telegram request can open a Gmail invitation commitment. The shared turn router offers the tracked Gmail tool alongside ordinary chat, source search and calendar tools. It receives the last valid commitment’s title and status and chooses the operation. The transport contributes the linked owner channel and durable turn, and never calls the Gmail booking provider directly. The commitment service checks the owner’s unquoted authorization and retains one owner-bound record with the original turn, optional reminder, exact Gmail reference, linked action and verified outcome. Gmail invitation resolution, Calendar availability, duplicate prevention, exact approval and provider readback use the existing adapters and action store.

The action store accepts an optional application-level execution witness. For an invitation commitment, the witness requires the original source to still match and the linked commitment to remain active when execution is claimed. The scheduler reads the same action record and reconciles an uncertain result with a Calendar read. The scheduler cannot commit a draft or resend the Calendar write.

Gmail preflight can link Luma registration notices delivered in separate threads. A later approval must have aligned Gmail authentication, the same event link and exact title, and complete calendar attachment evidence. The pending notice also requires aligned authentication. The approval's attachment can supply the event link when the message includes a quoted note. Authenticated reminders and organizer announcements supply neither acceptance nor pending status. A newer explicit cancellation for the same exact event takes precedence over an older approval. Only the approved Gmail message can become the commitment's source.

An existing entry found by preflight is a verified outcome without a linked action. Status replies use that distinction to say the event was already on the calendar. They use the original Calendar and Gmail references for evidence.

WhatsApp-sourced meetings and the earlier invitation advisory use the same Calendar action store and one-use Telegram review callback. Replying with a time checks availability and creates a draft. It binds the exact payload to the private source revision and hash. The execution claim checks both and, for retained WhatsApp evidence, the connected account generation. Forgetting the retained message revokes the evidence even after the draft has discarded the message ciphertext. Owner-supplied text has its own source type and label. Both private prompt types share the atomic claim and completion checks, keyed by their existing prompt namespace and linked Telegram identity. Meeting clarification refuses a forwarded reply. The prompt for owner-supplied evidence permits bounded forwarded text directly from the linked owner. An exact Telegram approval also arms a private outcome watcher. The scheduled worker claims each due watch before calling the existing read-only action reconciliation path. The action record remains the authoritative receipt. A verified notice returns to the original linked Telegram pair.

## Scoped venue and provider turns

The workspace tool registry also covers existing-draft venue reviews and public searches during those reviews. The private venue selector receives a neutral operation description. The independent selector receives only the checked public question. The venue handler owns its draft revision, consent and candidate selection, and the separate search can only read public evidence. Neither selector can alter an event. The UK transport and grocery handler owns its input contract, keeps an expiring continuation marker in the conversation and verifies provider evidence using the original reply.

The turn router owns one additional selection when a result conflicts with the active Calendar task. The booking scope offers preparation and clarification. A standalone retry can choose only read or reply tools and receives no previous Calendar context. The agent retains the conversation anchor across a retry notice. Calendar parsing validates the exact owner title and keeps the previously supplied title on a time-only reply. Telegram uses the same registry for paired help, form and review commands. Signed review and the current paired identity continue to govern execution.

A quoted start-only request retains a typed event for an explicit title and end-time reply. The model selects booking, and the handler keeps the stored start time when the reply supplies an end. For a review already shown, the router can select a draft amendment. Its selector receives only the current request and confirmation that an unapproved draft is bound. The handler retains the other fields locally, checks Calendar availability before changing the interval, and advances the draft revision. A named draft cancellation requires the model to select cancellation, one exact title in the same conversation and the current draft revision. A provider write still requires approval of the revised review.

When an unexpired Calendar clarification exists, the shared router sees the saved event before classifying a reply. A separate read or social reply pauses the event using a turn marker. Public detours bind search and synthesis to the validated current topic. If the owner supplies only a literal title, its punctuation and spelling are preserved and only that field can change. An explicitly separate booking uses its own current fields.

## Resume a cross-app plan in Telegram

The shared turn router can choose a durable workflow for a multi-step owner request, alongside a direct reply or one ordinary tool. The workflow selection names the supported writes in order with a literal directive from the current message for each. The validator rejects ungrounded or unsupported writes, checks explicitly recognized order and binds each later write to its predecessor. Read-only plans use an empty order. Under model-first routing, a different tool selection cannot start workflow planning. A workflow selected during a Calendar dialogue can preserve the waiting event.

The workflow checks the connected account's required action permissions before asking the planner for a graph. The runner owns verification of each approved action. A planner request for a separate verifier gets bounded feedback to use the action's existing provider readback.

A workflow-created draft stores its run ID. The action store enforces that the same run and step are active when it claims the exact approved write. The shared Telegram watch follows the saved action receipt and delegates readback to its provider adapter. A verified result advances the existing workflow under its own lease. Each subsequent write gets a fresh review in the original chat. The workflow and action stores remain authoritative for progress and receipts.

Workflow action lookups return absence only for the action store's explicit not-found result. A failed storage read aborts the attempt and retains the last durable run state and its lease. After the action has a verified receipt, the Telegram watcher retries workflow advancement on its review cadence. A later owner or worker can resume under the existing lease rules. It reuses the exact stored action and receipt before preparing the next review.

An interactive web execution records its surface inside the approval claim. Scheduled workflow receipt discovery uses that marker to find a verified web action for an exact Telegram-origin plan, even if the web response and draft preparation already finished. It uses the existing dependency and lineage checks and never rereads an already verified provider receipt. The same action-keyed watch retains a content-free completion marker until the execution falls out of discovery, including when a Telegram callback armed the watch before the web claim.

Source refresh tracks observation time separately from revision identity. The source store compares provider metadata without its retrieval time and fingerprints the ordered imported bodies, including text beyond the aggregate preview. Stable refreshes preserve the source revision and index. A real body or metadata change advances the revision, and revocation discards the stored fingerprint.

Gmail workflows can use a message-level source fence. Import stores a digest for each eligible message and an owner, selection, and connection grant alongside the current collection. The Gmail adapter supplies that proof only when every live result matches the current import exactly. Workflow resume and atomic approval, chat and receipt checks use the same predicate. Snapshot-only sources and Gmail results without a matching import retain their original revision fence. A resumed Gmail read fetches the saved message IDs in their original order.

A progress tool can recall a committed plan after intervening turns. “This plan” and “latest” use the current conversation. A signed private web or Telegram turn quoting an exact title can also recover a unique plan from another conversation of the same owner. Check both messages from the original request, active evidence, and current action receipts. Reopen only the existing pending review in the current chat. The action, approvals and follow-up keep their original run. Commit the progress reply against the original conversation, plan, evidence and action revisions, and compare the current Telegram pair before committing a reply there.

The outcome watch also stores delivery progress for the next draft. The Telegram adapter exposes two operations: post the review text and attach the saved button to that exact message. The watch records the send before posting, applies Telegram's wait time on a definite rate-limit refusal, and stores a returned message ID and callback before the first attachment. It can then retry the same edit. An uncertain text send never posts a second copy automatically. The owner can reopen the pending draft through `/review`.

## Provider-confirmed Telegram outcomes

The same outcome watch accepts ordinary actions and Gmail invitation bookings approved in Telegram and bound to an owner conversation. The action store remains responsible for the write, connection checks and verified receipt. The watch delegates only readback, checks the expected receipt provider, and uses the current privacy revision and original chat and user before delivering. Its stable record identity keeps previously armed watches usable after upgrades. The Gmail commitment keeps the source, optional pre-approval reminder and verified outcome. The signed approval arms the watch and records the handoff together. A stopped or detached commitment cannot be read back by the watch. In-flight approvals from earlier releases retain their original recovery path.

Provider evidence depends on the operation. Gmail verifies the exact sent message and reviewed content. Calendar verifies the exact event or reviewed updated fields. Tasks, Contacts and Notion use their execution markers. Gmail labels require the exact returned label ID. A watch may check for seven days. It can report the saved receipt or one inconclusive outcome after expiry, within a one-day delivery window, without asking the provider again.

## Telegram rich restaurant replies

Three modules, each behind its own contract. None calls a model.

| Module | Role | Contract |
| --- | --- | --- |
| `site/lib/oron/venue-cards.ts`, `venue-public-page.ts`, `venue-media.ts` | Venue evidence | Turns a validated reply plus search evidence into `VenueCard[]`. A card needs a search-returned first-party page that declares one food place, one address and the requested area. A photo URL must be on the venue's own host or an exact pinned owner path. Menu pages are menu links only, never a branch or landing page. A pinned exact-branch record may stand in only for that branch's own page when it was refused, oversized, timed out or loaded with no declared place, never for a page that declares a place, was redirected or is gone. A page that answered 404 or 410 is removed from cards, reply text and the source list. The canonical page of a pinned branch in `venue-media.ts` may be read as that branch's official page without search having returned it, for an owner who names that branch and asks for its photo. |
| `site/lib/oron/telegram-rich.ts` | Renderer (strategy) | `renderTelegramRich(reply, options)` is pure: validated reply and cards in, typed `InputRichMessage` blocks or `null` out. No network, no clock, no model. `null` means the reply is not a rich one and the existing renderer handles it. |
| `site/lib/oron/telegram-rich-layouts.ts` | Layout strategies and their composition root | `renderRichReply(reply, options)` tries each strategy in `RICH_LAYOUTS` (venue, agenda, research) and returns the first message with its layout name, or `null`. Each strategy is pure and reads only the validated reply and its trusted `display` marker (`ReplyDisplay` in `format.ts`). The marker is attached by agent code at the point of provenance (`answerCalendarAgenda` for `calendar_agenda`; the broad public search answer for `public_research`), is validated against the reply it travels with, is deleted from every model reply by `normalizeModelReply`, and is saved and replayed with the reply. A new reply kind is a new strategy registered here; `telegram.ts`, the router and the providers do not change. Block types added to the typed contract: `table`, `details`, `divider`. |
| `site/lib/oron/public-scope.ts` | Explicit public-only scope | `publicOnlyScope(message)` is true only when the owner's text limits the turn to the public web or declines personal context and names nothing of their own. The agent then leaves earlier turns, the thread digest, memory, wiki, saved sources and mailbox search out of the public search and synthesis for that plain read. It grants nothing and adds no call. |
| `site/lib/oron/telegram.ts` `sendReply` | Transport (adapter) | Sends one `sendRichMessage` only when the caller passes `rich: true`. The webhook's final owner reply is the only such caller. |

Separation: the turn router, approvals, workflow confirmations, scheduled jobs, notifications and the web UI do not import the renderer and never pass `rich: true`, so they stay on their existing send path. A later reply kind (agenda, research) is a new renderer strategy returning the same block type; it does not edit the router, the approval path or the transport rules.

Delivery rule: a rich send is a delivery. Legacy photo or text fallback happens only after Telegram explicitly refuses the request (400 or 404). A timeout, redirect, unreadable or incomplete response, 5xx, 401, 403, 429 or a replayed update never causes a second send.

## Core conversation dispatch

The shared turn router selects one typed operation for social replies, explicit personal-source reads, Calendar agenda and class reads, and exact Calendar drafts. For an explicit scope, the request builder offers the matching operation and a clarification. The selected source, exact date window, exact booking fields and approval authority are checked independently in code. Compound requests keep their normal workflow and tool options. Specialized chat paths that have yet to migrate retain their existing entry points.

## Telegram task dispatch

The private owner bot offers scoped tools for form reviews, dining checks, WhatsApp lookup and meeting evidence, and goal check-in replies. The router sees the owner’s current text and the names of eligible tools. Prompt admission reads only metadata for the same paired chat and user. It never claims a prompt or requests a provider. The selected handler receives the original message, including its authenticated reply identity, and owns the exact validation and review rules. A relink during inference prevents dispatch and delivery.

A normal Telegram message can supply a detail to the last delivered dining question in that linked chat. A pair-scoped pointer records its message ID, workflow revision and delivery time. The selector gets the missing field and current text. The handler rereads the recent pointer and matching detail-stage workflow, then compares the pointer and current Telegram pair in the existing atomic workflow claim. The pointer expires for ordinary messages after 30 minutes. An unrelated question can use normal chat, and explicit replies keep the existing consent, availability and booking rules.

An Inbox edit reply leaves transport handling and uses the same paired Telegram selector as other typed prompts. Read only the exact prompt metadata before selection. If the model selects Inbox edit, the Inbox store applies the exact owner text to the saved revision and compares the prompt bytes, expiry and current pair in its write. The new approval card retains that pair. For independent questions, the registered chat handoff routes the original unforwarded text normally and retains the pending prompt. Only natural owner text can use that handoff.

## Workspace tool selection

The shared turn router also offers independently registered workspace tools for explicit requests in regular chat. Admission is a local check of the current request and fenced conversation. The model selects a capability or asks for clarification before the corresponding handler can start. Tool calls contain no destination, approval or record IDs. The handler uses the owner’s original text, source permissions and existing review and idempotency rules. The bounded cross-app planner and read-only specialists require selection before they reserve work. The model receipt is included in chat accounting.

Public watches use separate preparation and confirmation tools. The watch keeps its original proposal message, expiry and idempotency key across clarifications. Public evidence tools receive the current request without earlier private chat history. The private brief and source-count tools use counts, dates and Gmail scope from the original request. An explicitly approved connector read sends only its operation name to the router and validates its original arguments locally. Provider handoffs retain their earlier dispatch.

The model selects Calendar availability or booking. Availability uses the owner's original text for an exact time interval when it is complete, and the booking handler applies explicit optional-field omissions and requested private visibility before creating a review.

### Reviewed Luma signup and Gmail confirmation

The shared model selector offers a Luma signup operation for a private review, tracking request, status check or stop. The handler validates the literal public event link and owner intent. A handoff lets the owner check the ticket cost and submit on the official page. It can reuse an approved companion form from the same owner and exact chat when the URL, revision and fill grant agree. Nothing calls the organizer API or issues a provider write.

The private signup store commits the opt-in with the chat answer and retains the exact handoff, consent, privacy revision and Gmail connection. The scheduled worker claims up to three due registrations. It rechecks the claimed record, review and Gmail read scope before taking a token, before making the mailbox query and when saving the outcome. The mailbox query looks for authenticated Luma notices that arrived after the handoff, and a confirmation requires the exact event path and complete matching calendar invite. Pending, declined, and cancelled notices remain distinct. The observe-only Gmail adapter keeps no message bodies. A terminal proof gives the exact Gmail link on request and can queue a single private Telegram update outside quiet hours. Changing the original review, revoking access or changing the private pairing prevents stale delivery.

## Private decision watches

The private chat router admits the Gmail decision watch tool for an explicit review, confirm, status or stop request. The model selects the operation. The Site binds the literal message ID, decision-maker email and deadline to the review and authorizes the watch only through a committed owner turn. The watch uses the existing Gmail connection and the same private Telegram pairing shown during review.

The watch owns deadlines, leases and notice receipts. Its Gmail adapter owns exact message and thread lookups, sender validation and the existing Decisions API call. The signed scheduler invokes the watch without a client session. The brief reads a guarded projection of pending and overdue decisions. Classification reads only qualified current plaintext and produces a decision category. The saved proof points to the exact Gmail message.

## Review cancellation of a Calendar event

A signed text turn in the owner’s web chat or private Telegram chat can ask the model to select the Calendar cancellation review. The model sees a neutral operation description. The resolver uses the original title, local date and optional start time, limits the agenda read to that day on the primary calendar, and reads the single matching provider event again. It admits individually owned, non-recurring events with zero attendees. The stored draft keeps the approval’s exact event ID, title, interval and ETag, and its Google connection and chat lineage. Existing action confirmation and the registered provider operation own execution. The Calendar adapter checks the target again, deletes conditionally and verifies a cancelled record with the same event ID. The existing outcome watch handles uncertainty through readback.

`calendar-reservations.ts` owns the duplicate policy and reservation transition. The original booking receipt stays in history. A later verified cancellation on the same primary account lets an identical draft start a new review. The canonical event key still serializes competing creations. The approved replacement claims that reservation and uses its own provider ID. An exact Calendar duplicate or restoration can still stop the action at approval or execution. Claiming execution checks that the action still owns the reservation. An unattempted stale claim can be released, and an uncertain write keeps its ID for readback.

## Resume an owner grocery review

The shared web and Telegram chat router recognizes when an answer could belong to an open grocery review. In that case the scoped model selector receives the actual owner message and a hint saying whether the review is recent or earlier. It can choose the grocery tool or hand the message to ordinary chat. The grocery adapter still owns accepted packs, offer freshness, the read-only quote and the merchant link.

The conversation store holds the latest review marker and, if open, its existing ten-minute expiry and selection. An unrelated reply does not inherit this state. When a later grocery turn resumes it, use the newest marker in that owner's conversation and honor the conversation privacy fence. A result that closes the review also records a marker, so an older offer cannot reappear.

## Review an update by exact Calendar title

The first model selects the existing Calendar edit tool from a scoped prompt. The current title, date and requested change stay with the Calendar task handler. A quoted title is a full-title match across the authorized calendars for the selected day. A typed date or corrected title can resume the saved change. The handler rereads the exact event ID and title before preparing a draft. Duplicate titles ask the owner to pick a time or candidate. A provider revision change or a missing match leaves the update unprepared. The existing approval, conditional Calendar write and independent receipt still govern execution and any linked commitment.

## Complete a commitment after a Calendar change

The shared outcome registry distinguishes an event creation, an update and a cancellation. The chat selector proposes the typed condition and a review title. The commitment service matches exactly one committed owner review in the same conversation, then binds its payload hash and provenance. Neither the model nor the link can approve or execute a Calendar write.

Updates finish only when the existing verified receipt matches the exact reviewed event and its requested fields. Cancellations finish only when Google returns the exact reviewed event ID as cancelled. After uncertain provider responses, the existing scheduler checks the saved action with a read. Commitment status keeps its proof. An update uses the verified event link. A cancellation uses the exact authenticated Oron receipt.

## Stop a reviewed workflow from Telegram or web chat

The owner’s explicit stop instruction admits a private workspace tool. The model sees only that operation. The original text resolves a unique exact quoted name across the owner’s private chats. “This plan” and “latest” stay in the current chat. The durable chat write checks the plan’s original conversation, review anchors and current run and action snapshots. A Telegram turn also checks its exact pairing. The same transaction saves the acknowledgement, revokes the plan lease and retires unattempted actions. The exact web cancel route uses the same retirement. Provider work already attempted retains its receipt and uncertainty state.

The scheduler can use verified results to prepare the next approval while quiet hours are active. Cancelling stops the outcome watch and all later steps. The owner can reopen an expired check for an unresolved action from an active or stopped plan. Telegram binds a fresh read-only Check status button to the committed reply and exact action revision. Before readback it checks the same plan, step, execution, original review and saved source lineage. A verified active step can open the next approval. A tap on a stopped plan can record the provider result without reactivating the plan.

## Save the confirmation and commitment together

A reviewed personal commitment is admitted by the shared router, then its exact current proposal is bound to the conversation write. The transaction checks the review, original lineage, expiry, pending turn and any confirmed Telegram pair. It stores the chat confirmation and the follow-up together. The follow-up points to the exact confirmation, which the outcome resolver uses as its source. A split legacy save is repairable only when its stored data still matches the reviewed proposal.

The reminder worker requires a saved confirmation for chat-derived commitments. New commitments with a verified Telegram pair keep that destination. Selection and delivery recheck it; a replacement account cannot inherit the reminder. A commitment deliberately saved without a pair can use a later first pairing.

### Student workout routines

The existing private student goal stores a reviewed weekly routine with student-authored session labels. The shared local-time recurrence helper resolves the exact slot for the workspace, count-only agenda and scheduler. The Telegram setup uses the same signed goal review as the workspace and changes no delivery settings until the student opts in for the saved goal. Quiet hours, signed source attribution and delivery receipts use the existing tick. Replies can record only the exact current occurrence, and the encrypted history holds only explicit outcomes.

## Owner commitments with Gmail evidence

A typed owner capture can specify one direct Gmail message link. The workspace selector receives a neutral review request. The Gmail reader checks only the selected message metadata under the connected account. The task and date still come from the owner's words. The review stores a bounded subject, provider ID, metadata fingerprint and connection fingerprint. Confirmation reads the exact message again before the existing atomic save. The check, review and confirmation retain the original authorized Telegram pair.

The saved commitment can show its original message alongside a separately verified action receipt. A request for status checks the current Gmail scope before rendering the original citation. On Telegram, links appear on request.

### Private student merchant requests

The signed student workspace hosts editable drafts for four merchant requests. One sealed review binds the current grant, exact fields and target version. A conditional insert or update saves the encrypted draft. A status check can return the receipt after an interruption. Copy uses the exact saved version. A separately reviewed follow-up binds the current draft version and saves one workspace-only task through the student commitment store. The student makes the call or sends the message through their own provider.

## Exact Notion and Drive evidence for owner commitments

The document adapter can read an authorized body on explicit request. The review binds the selected capability, provider version, canonical source ID and a digest of the bounded text. Notion reads one page's top-level text and unchecked tasks. Drive reads one Google Docs export or approved plain-text or Markdown file. The interpreter sees eligible lines only. The Site verifies a literal task and deadline and confirms source access before committing the existing private capture.

The owner can attach a selected Notion page or supported Drive file to a typed commitment in Telegram or web chat. The private model selector receives a description of the operation. The adapter registry resolves the exact provider ID, checks the saved app scope and fetches only metadata. Notion requires the selected page to be imported and eligible. Drive checks the saved type and optional folder against the selected file. The task and due date come from the owner.

The shared confirmation transaction checks the current source and connection, the version observed during review and the exact chat review. Status still works after a source changes or loses access. The original citation drops from fresh status replies when it cannot be verified. Action approval and provider readback follow their existing separate lifecycle.

### Exact group meeting details

The group proposal carries the selected format and optional meeting details. The selected format is separate from a member’s preference. A change to the time, format or place creates a new proposal ID, clears votes and invalidates old approvals for an unstarted Calendar copy. A private calendar export and reviewed Google event name the same agreed place. A provider receipt must match the reviewed location. Telegram uses a generic notice scoped to the current proposal.

## Model-selected linked commitments

An authenticated owner message with a direct Gmail, Notion or Drive link can offer the linked commitment tool alongside normal workspace tools. The scoped selector sees the owner's words with provider labels in place of URLs and receives no prior turns. A separate intake component retains the literal identities and verifies that the owner named one source. For a stated commitment the same literal field validator used by chat checks the owner's task and dates before reading metadata. Finding one task inside the source requires an affirmative request, a scoped provider read, and the existing bounded extractor. Existing exact commands and review confirmations still use their original authorization and evidence contracts. An unrelated request can return to chat.

## Owner commitment inventory across private chats

The owner can list confirmed unfinished commitments across their private conversations. The inventory reader bounds each page, orders explicit deadlines first and stores short-lived positions against confirmed record IDs. A selected item uses its original conversation and the same outcome reader as named status. The read transaction rechecks the selected commitment, evidence and Telegram pairing. The page and its selection grant no write rights.

The ordinary turn router offers one typed inventory tool for listing, paging, status and reopening a linked review. Routing sees whether the latest page is available, whether it has another page and a placeholder for prior inventory replies. Slots and their saved commitment text stay with the reader. A numbered request requires one literal position in the current owner message and the latest visible unexpired page. A named request uses the exact title supplied in the current message and resolves one confirmed record under the owner across private chats. An explicit “in this chat” limits the lookup. A duplicate name asks the owner to select a numbered entry. An exact direct-action link can be made in the chat where that action was reviewed. A whole-plan link can use an exact quoted title for a saved commitment or reviewed plan from another private chat. The link separately fences the commitment, reviewed run and acknowledgement, and the plan’s approvals keep their original action identity. Telegram renders a scoped approval from the exact committed assistant message and binds delivery to the originating chat pair.




## Private Telegram images as turn evidence

`site/lib/oron/telegram-images.ts` is the image intake adapter for the linked owner's private chat. It reads a photo (largest size within the limit) or an image document (JPEG, PNG, WebP, GIF, 4 MB), and keeps a `telegram-image-ref` record per image message: chat, user, message and update IDs, the Telegram file identity, MIME, declared size, forwarded and album flags, the privacy revision, a five-minute adoption window, a 24-hour retention and the update that claimed it. It stores no bytes and no provider file path. The existing durable webhook (`telegram_updates` insert, claim, retry) admits the update; nothing new is registered with Telegram.

Authority is the owner's own words only. A caption on the owner's own photo, typed text, or a reply to an image can start a turn. A forwarded caption, a forwarded text and anything written inside the picture are evidence. Three bindings attach an image to a turn:

| Binding | Rule |
| --- | --- |
| Caption | The owner's own, unforwarded caption on one image. An album caption asks which image. |
| Explicit reply | The reply names the image. It is used through its reference while the reference matches the current chat, user and privacy revision, for 24 hours. A missing reference asks for a re-send. |
| Recent image | Typed text adopts an image only when it is a schedule or booking request that points at media (a bare "this", "that" or "it", or "the screenshot") and exactly one eligible image is waiting. Eligible means the owner's own captionless, unforwarded, non-album image (`implicit`), inside its five-minute window, earlier than the text and unclaimed. A request with its own subject ("Schedule a call with Ada tomorrow") never adopts. Several ask which. An image update still in flight asks for a reply. None, expired or already used leaves the turn with no upload and no download. Any use, explicit or adopted, claims the image. |

An image turn skips Telegram task dispatch. The bytes are downloaded with a bounded, identity-checked read, checked against their type signature, then the chat and privacy revision are checked again. Inside the durable turn the image is saved with `saveChatAttachments` and passed to `ask` as an ordinary upload, so the sourced Calendar review (`review_sourced_calendar_event`) reads it as `input_image` and the existing draft, approval and read-back apply unchanged. A definite failed attempt deletes its upload (or queues the existing cleanup record). The reply and any review card are bound to the original pair. Disconnecting Telegram deletes every reference; a new image purges expired references and those of a former chat.

Retry and lifetime. The request hash is keyed by the image message, and a turn the update already committed is found before any image is resolved, so a rejected send is retried from the saved receipt even when the file or its reference is gone. The turn is admitted through `executeTurn` at the privacy revision the image arrived under. The pairing, the reference and the update claim are checked after the download and again inside the turn before anything is stored. A `telegram_updates` row that names Telegram files keeps its payload only while unfinished and for at most one hour; after that the row stays as a dedupe tombstone with no payload and is never run. The reference insert is one conditional statement: it writes only while the update still holds its processing claim (update id and claim id), the privacy revision equals the one read when the update was claimed, and the chat is still the linked one. Finishing an image update advances only that claim or the notice it delivered, so a tombstone written by a forget is never advanced. Every privacy-revision bump (forget, chat deletion) also retires, in the same batch, each unfinished update that names a Telegram file: status `failed`, payload removed, so a webhook retry or drain cannot re-read a forgotten photo at the new revision. The fence is checked before the download, after it, and again after the attachment is stored (the upload is removed when it fails). Typed text asks for a reply whenever an earlier image update from the chat is unfinished, before any older image is considered. References are deleted by the scheduler tick (`telegram-image-purge`), by every privacy-revision bump (forget, chat deletion), on disconnect and on a later image.

The provider verbs book, reserve, register, enrol, RSVP, sign up and tickets ask for the provider's outcome. They are a calendar request only with an explicit calendar destination ("to my calendar") in the same instruction. "Reserve the court and put it on my calendar" still asks for the booking. A verified calendar copy whose evidence is only uploaded files replies "Added to your calendar". Other verified calendar receipts keep "Booked". On a typed "Prepare calendar draft", "Cancel calendar draft" or "Calendar detail: ..." for an active review, the model selects the sourced review tool or asks a question. The selector sees the current message, without prior text, the file or the saved draft. The handler checks expiry and original evidence and applies only the owner’s literal instruction. A slot only on offer stays unresolved until the owner explicitly asks for a calendar copy.

`attachmentBookingIntent` in `attachment-calendar.ts` limits the capabilities offered to the model. For an explicit provider booking with an accepted upload, either valid selection produces the same truthful limit and offers a separately requested Calendar review. A temporary failure in this scoped routing call also returns the known limit and records the failed model stage. Ordinary “schedule this” requests still extract the event and check whether the slot is only on offer before preparing a payload.

## Track direct action outcomes across the owner’s private chats

An authenticated owner can name a confirmed commitment and one exact direct action that Oron already reviewed in the current chat. Match a current-chat commitment first, then require a unique owner-wide title if needed. The atomic append compares the original commitment revision and validates the current acknowledgement and both evidence scopes before storing the link. Reopening, callback approval and scheduled verification use the same original scope, action payload and receipt. A stop can close a direct observation from the commitment chat or the action chat. Whole-plan bindings use the originating conversation.

## Resume a linked approval from the commitment inventory

A private owner can reopen a linked pending action by its commitment number. The shared outcome reader resolves the exact direct action or the single waiting workflow step. The committed reply keeps the original confirmation, binding instruction, action ID and payload fingerprint. Telegram rechecks the receipt, same owner pairing and target before creating its existing one-use approval card. When tapped, the ordinary approval and execution claims also check the scoped commitment authority. The original provider action, duplicate guard and independent readback remain authoritative.

## Owner drafts from the selected Gmail body

A typed owner request with a direct message link can open one Gmail inline plain-text body and use the existing interpretation model to propose a literal task. The private workspace selector sees neither the link nor email. The extractor receives only the bounded unquoted text and mail direction. Attachments, forwarded parts, quoted replies and signatures never enter its input. The result has no tools other than reporting a candidate. The existing atomic commitment confirmation reopens the exact message and verifies its text digest against the review.

## Cancel a verified private student Calendar event

Start from an upcoming, private timed event created directly in Oron. A review freezes the exact provider ETag and presents the original title and time. Check the private marker, Google organizer, event shape and current account before and after the explicit Google authorization. The exact approval spends its stored OAuth write token once. A fresh provider read and record revision fence the conditional delete. A cancelled state requires a matching Google tombstone. An unresolved state can read the original event again. Discard before dispatch restores the prior verified record. [Student Calendar state](../site/lib/oron/student-google-event.ts) · [Exact Google transport](../site/lib/oron/student-google-event-move.ts)

## Preview recipe lines before a private grocery quote

The signed grocery API gates one additional read-only operation. The recipe adapter accepts an exact Hodmedod’s recipe article, checks publisher rules and reads one bounded page. Student policy reuses the existing shared read quota and exact catalogue lookup. The response projects the publisher URL, title and ingredient names without a basket selection. The browser owns the preview until the student explicitly builds a selection and enters the existing quote review. [Publisher adapter](../site/lib/oron/hodmedod-recipe.ts) · [Student policy](../site/lib/oron/student-recipe-grocery.ts)


## GOV.UK apprenticeship news watch

The fixed source is a student public watch. The source key resolves to one exact GOV.UK topic Atom URL in both review and execution. The existing watch grant, seal, scheduler claim, provider budget, quiet hours and delivery controls apply. The GOV.UK adapter checks robots and returns a bounded metadata snapshot only after verifying its canonical Atom self link and article IDs.

The first successful check stores a silent baseline with the read boundary and seen IDs. Later checks accept only unseen IDs whose feed timestamp falls between that boundary and the check time. Known IDs stay silent even if GOV.UK edits their headline. A failed read retains the baseline. Eligible results enter the ordinary private workspace and optional notification queue. As with other feed watches, subscriber-level notification claims prevent a replay after an uncertain send.


## Telegram next-step revision for student goals

An exact private reply to a delivered check-in may open one sealed next-step review. It binds the student workspace, grant generation, goal version, Telegram binding, provider attempt and original occurrence. When the sender confirms on the original message, one conditional write updates only the sealed next step and record version. The existing Telegram row, quiet hours, cadence, prior outcomes and provider receipt remain intact. The same original message will have an older goal version after a successful change.


## Shared task completion and handoff

A task can move from open to done once under the current group revision and the existing accepted-assignee rule. A completion captures the server-resolved actor and an optional bounded note. The group read returns it only in the joined-member view. Withdrawing the note preserves the done state and author. When its author leaves or is removed, the existing membership cleanup retires both note and attribution while retaining the completed task. These actions use the same board record and generate no outbound notifications.


## Student Calendar capture from a public Luma listing

The student link form accepts one supported public event. A shared URL classifier normalizes legacy `lu.ma` links to the same `luma.com` event address. The bounded publisher reader checks robots, uses credential-free GETs and refuses redirects. Luma must explicitly identify the event as public, have no noindex directive, and publish one scheduled event with a matching canonical structured URL and exact offset-qualified start and end. Description, guest, registration and account data stay outside the snapshot.

The existing student review holds the source URL and checked time, validated fields and provider-qualified identity in the encrypted expiring token. Each network request rechecks the student’s access and active review. The editable download and separate optional Google review retain their existing approval gates. Eventbrite retains the original fingerprint.

## One public deadline in a private commitment

The signed Your day route reads one supported public page under the shared provider quota and robots policy. The reader extracts explicit date and time evidence from separate source blocks. It never sends task fields, student identity or authentication to the publisher. Recheck the current student grant and capture before each request and before returning the candidate list.

An encrypted, grant-bound source token carries the bounded evidence. A short-lived compare-and-set cursor identifies the current read and approval. Reviewing another selection replaces the old approval. Confirming uses the existing private commitment write with the approval cursor in its write guard. A retry identifies the same commitment. A confirmed row carries only the selected quotation, publisher URL and check time alongside the student's edited fields. A follow-up uses the existing private workspace schedule when independently selected.

## Durable turn ordering and local scheduling

A conversation's durable queue holds open turns and terminal receipts together. An atomic claim grants the worker the fence and conversation identity from that same write. Only a queued turn with no pending or earlier queued sibling can claim. Completion preserves the existing fenced message-and-receipt batch. The storage engine indexes open conversation states and all turn sequences. Receipt formats and request identities stay compatible with existing rows. [Turn queue](../site/lib/oron/turns.ts) · [Migration](../site/drizzle/0004_turn_queue_indexes.sql)

Calendar and scheduler operations share conversion from wall time to an instant. A nonexistent local minute resolves to the first valid minute after a forward clock change. Ordinary exact-time conversion preserves its established choice for a repeated wall time. An active quiet-hours window defers delivery to the next occurrence of its configured end. [Scheduling time](../site/lib/oron/schedule-time.ts)

New one-shot jobs check that the declared civil date exists in the Gregorian calendar before scheduling. Calendar readbacks attach both UTC offsets when a forward interval appears to end at or before its start in the same local hour. The persisted instants stay authoritative.

The scheduler applies one bound to both numeric and HTTP-date retry guidance. Workout labels derive from the same absolute occurrence timestamp used by delivery and recording. A nominal previous-day slot can match that timestamp after a skipped local date. An exact slot on the effective local day retains priority.

An explicit request referencing an accepted Calendar attachment and a scoped review continuation each carry their verified binding to the router. The local handler retains the source, event fields and required authority. Calendar availability preserves explicit zero offers and incomplete results across turns so a booking follow-up cannot inherit an unverified requested time.

## Private ride handoff outcome

After explicit route review, the prepared link shares approved pins only when the rider opens it. The assistant message stores a local handoff ID, reviewed place labels and a report state. The existing private-message tag excludes this content from memory and model context. For a status or report turn, the workspace model sees a neutral description and selects read, record or clarify. The exact text, ID, outcome and reviewed places stay in the local handler. It reads the latest handoff only if the model choice matches the signed typed command.

The signed turn retains the exact source message lineage and requires that outcome to remain the latest in the atomic conversation append. A changed report adds one private outcome snapshot and a receipt for the local save. Retrying the same report preserves its original status. Telegram requires the current user and chat pairing. A rider report never creates a provider receipt or triggers a provider request.

## Retrieve evidence through linked vault notes

The bridge's saved, owner-scoped Markdown captures form the input to linked retrieval. The Obsidian adapter resolves wiki paths, unique aliases, and declared evidence in a request-local index. Oron's existing source ranking finds starting notes. A bounded traversal supplies related passages and original evidence through the ordinary private context and citation path. Added source IDs and evidence dependencies participate in the existing revision and forgetting guards. The bridge, query runner, citation layer and storage contracts keep their existing roles. [Linked vault adapter](../site/lib/oron/linked-vault.ts) · [Plan](planning/LINKED_VAULT_RETRIEVAL.md)

## Browse loaded sources

The source picker is a static, two-level chooser over the already loaded private source list. The app owns provider names, filtering and the selected article. Base UI supplies combobox semantics. The chooser retains the active source focus and uses the existing scrolling boundary for the listed sources.

## Resolve a YouTube video to its upload channel

An explicit student review or selected owner watch task can use one public video to resolve a channel. Canonicalize the exact video URL locally and ask the official Data API for its ID, title, privacy status and channel. Require the same video ID, a valid channel ID and explicit public visibility. Use the video link as review evidence. The existing approval token binds the canonical channel and requires the official API for that watch's scheduled reads.

The student web panel explicitly chooses a channel-upload watch. Both chat surfaces require future-upload wording for a bare video link. The student preview rechecks admission and the publisher read budget at each read. The owner preview uses the same source budget and the existing signed watch confirmation. The upload scheduler and evidence format stay shared with the channel-ID entry point.

### YouTube channel push boundary

The public API route implements only Google's callback challenge and notification transport on an opaque channel capability. The WebSub protocol adapter verifies signature and exact public channel/video evidence. The D1 lease and local inbox adapter returns the same publisher snapshot used by the polling adapters. Watch ownership, relevance, snoozing, quiet hours, approved destinations and delivery receipts remain in the owner and student watch runners. The callback has no path to a recipient or messaging transport. It stores bounded public event evidence for an eligible saved watch. The main scheduler processes at most one due provider maintenance action per invocation and reuses the existing signed scheduler budget.

## Workspace history lookup

Workspace history loads the legacy attachment context boundary once for the current owner and conversation. A sparse message index supports the earliest attachment lookup. Explicit context flags and the persisted message payload stay authoritative.

## Scope stored attachments consistently across history entry points

Workspace paging and history recall use one stored attachment predicate for the owner and exact conversation. Existing explicit scope keeps its meaning. An inferred boundary applies from the first upload timestamp inclusively, and strict search still checks sources and rejects attached rows. The partial index follows the stored predicate. The same typed ordering finds the immediate neighbor before applying scope. Ranked recall rechecks parent conversations with one owner-scoped positional read per bounded group. A strict adjacent read checks the chosen row in the same database snapshot as its lookup. Recall still applies current lineage guards before model input and at the dependent write. [Conversation store](../site/lib/oron/conversations.ts) · [Indexed recall verification](oron-engineering-20261203/indexed-recall-invariants.md)

## Share admission for student HTTP reads

The guarded student JSON dispatcher keeps each path's feature predicate and provider boundary. Each route retains its method order, error wording and existing session recheck policy. The shared initial grant lookup also serves mixed-method routes whose later checks stay local. [API handler](../site/app/api/[...path]/route.ts)

## Settle the exact reviewed provider attempt

Provider execution is bound to the saved approval and its exact destination. A late result may settle the same execution while it is unresolved. A verified result remains terminal. Calendar failure and reservation release share one transaction. A new approved draft can recover the exact reservation from an owner-matched cancelled draft with no execution identity. [Reviewed action invariants](oron-engineering-20261203/reviewed-action-invariants.md)

## Retrieve saved documents through their exact source parent

The stored-document readers join only current owner-selected source revisions and sync markers. A partial index narrows the selected parents while the bounded output keeps current capture order. The same index supports stale-generation removal, which retains exact raw source equality and current parent guards. [Saved-source invariants](oron-engineering-20261203/source-parent-index-invariants.md)

## Bound student reads and retry abandoned uploads

Student travel adapters share signed ticket and read mechanics while provider policies and the six client panels retain their exact contracts. Complete-response readers share byte-budget handling while each provider still defines how to decode and report its body. Attachment cleanup preserves whole-conversation and exact-file scopes, handles malformed records without widening them, and schedules unsuccessful disposal behind the current cohort. [Read consolidation](oron-engineering-20261203/student-read-and-stream-consolidation.md) · [Attachment invariants](oron-engineering-20261203/attachment-cleanup-invariants.md)

## Index saved commitment confirmation evidence

Commitment inventory, exact named lookup and ordinal reads keep owner, conversation and receipt binding. A sparse index lets the lookup read only the possible confirmation messages for each matching followup. The reader retains explicit legacy ordering and honors saved ordinal IDs. [Commitment confirmation proof](oron-engineering-20261203/commitment-confirmation-index-invariants.md)

## Recover durable workflow draft acknowledgements

An external-step workflow prepares a keyed local draft under its current claim. A transport or storage error without a conclusive rejection preserves the prepared step for a later exact-key lookup. A verified missing row may use its remaining preparation budget. Explicit receipt, approval, lineage and cancellation authorities stay separate. [Workflow transition proof](oron-engineering-20261203/workflow-draft-acknowledgement-invariants.md)

## Reuse identical receipt transitions across owner watches

Mastodon and Bluesky share the guarded owner lifecycle. Publisher and Search share only delivery and receipt mechanics with matching state semantics. Source matching, timing floors and output remain specific to each provider. [Parity evidence](oron-engineering-20261203/owner-watch-lifecycle-parity.md)

## Bounded private lineage and reviewed receipts

The shared private-context guard follows the stored owner, kind and exact JSON provenance. Recall uses a sparse index to find exact forget targets. A positive combined check uses batches of sixteen message roots, and an independent persistence guard rechecks at write time. A provider readback can settle the same unresolved owner and action execution under its current checked connection. A verified result is stored once and reused by later reads. [Recall proof](oron-engineering-20261203/private-lineage-recall.md) · [Receipt proof](oron-engineering-20261203/verified-action-readback-invariants.md)

Signed learning reads use the same owner privacy revision checks as workspace state. The correction anchor first checks the stored outcome. If it is missing, the existing bounded outbox path may recover an observation. The response then comes from a fresh guarded read of the exact committed outcome.

Public workflow detail checks the owner’s privacy revision and the run’s exact stored origin message and conversation pairs before releasing its fields. The writer for a conversation erase records every reachable cross-chat workflow answer ID on the existing tombstone before removing its original messages. It follows only saved same-owner message pairs and visits each reached message and host once. In that transaction it removes the proved dependent answers and associated source proofs, and updates each affected host count and preview. The host chats, their independent answers and internal workflow execution state stay available.

Owner-wide history search can traverse a partial message index in descending creation and ID order. SQLite applies the existing owner, conversation and evidence checks while it seeks the newest 200 candidates. The stored ordering key contains only owner, timestamp and record ID. The partial predicate limits the index to messages. The existing ranking and final privacy checks consume the same candidate set.

Source, memory and wiki predicates use the same chat-message erase batch. Each caller supplies only its code-owned dependency predicate. The shared batch prepares attachment cleanup, checks the current source generation when one applies, and preserves the existing private receipt, Telegram retirement, epoch and conversation recount rules.

A source-fenced dependency erase retires waiting Telegram image references under the same source ID, connection generation, revision and revoking state as the queued media and epoch change. The database checks those facts in the reference deletion itself.

## Reuse the exact Calendar replacement claim

When a verified Calendar removal permits a replacement, concurrent requests for one approval may race to transfer the prior hold. A losing transfer reads and verifies the already transferred holder before execution. The existing exact action claim still binds approval, provenance, connection and hold. A new approval can recover the exact legacy held-before-dispatch row after confirming there is no approval, execution or receipt on that row. The Calendar adapter contract stays unchanged. [Verified replacement](oron-engineering-20261203/reviewed-action-invariants.md#duplicate-approvals-after-verified-calendar-removal)

### Indexed follow-up due selection

The normal signed scheduler reads an owner-scoped due range from the sparse follow-up delivery index. The shared storage expression matches every preexisting status, numeric time and delivery eligibility rule. Confirmation, Telegram pair and the atomic delivery claim remain with the scheduler. [Selector equivalence](oron-engineering-20261203/followup-delivery-index-invariants.md)

### Student commitments in the agenda

The private Day projection reads confirmed workspace commitments through the existing commitment lifecycle. It renders separately scheduled follow-ups and deadlines from the saved timestamps. A coincident deadline and follow-up yields one row. The on-demand Telegram brief still omits these private rows.

The recurring Telegram agenda can explicitly include an aggregate. Its local reader scans one bounded set of the student's existing goal and commitment records, applies the selected civil day, and returns a count or an unavailable status. The signed scheduler owns rechecking, quiet hours, the same verified chat, repeated-dispatch suppression and the dated receipt. Calendar metadata and the commitment aggregate remain independent sources.

## Share the social watch request envelope

Bluesky and Mastodon adapt their exact public hosts, request paths, content decoding and error policy to the shared transport. Robots admission, total and per-request limits, bounded reads, and content hashing have one implementation. The watch lifecycle and provider request order are retained. The student watch list uses the same sequenced load for initial render and refresh. [Transport differential](../site/tests/social-watch-transport-differential.mjs)

## Resolve a retained Telegram image by exact identity

Explicit replies use the existing image record ID, the current owner and chat, saved privacy revision and retention. Implicit selection checks eligibility before taking up to two rows. Two matches suffice to require a reply with the named image. Reads, claims and cleanup use the current durable Telegram pair in the SQL statement. [Image selection and cleanup invariants](oron-engineering-20261203/telegram-image-selection-invariants.md)

## Share model response reads and index recovery discovery

The workflow planner and behavior classifier share the existing bounded, traced structured response transport. They keep their own prompts, schemas, parsing and failure decisions. Student Gmail adapters share model response I/O while keeping their different stream and decoding checks. A guarded SQL helper retains the existing student extraction quota and exact grant proofs. Scheduler recovery seeks its sparse action and linked-commitment predicates, then uses the existing current approval, receipt, privacy and Telegram delivery guards. [Model parity](../site/tests/model-transport-differential.mjs) · [Recovery selection proof](oron-engineering-20261203/action-recovery-index-invariants.md)

## Scope Telegram disconnects to one saved connection

A disconnect pins the original bot credential, connection fields and signed link revision. It rechecks locally after reading the remote webhook and before sending its deletion. The final SQLite statement removes connection fields from the newest settings row only when the scoped connection still matches. Signed pairing advances the link revision even for the same actor. [Disconnect invariants](oron-engineering-20261203/telegram-disconnect-invariants.md)

## Workflow history lookup and connector response reads

Workflow replay and run fencing use the same indexed SQLite expressions as workspace chat history. Sparse indexes cover assistant request markers and same-owner run receipts. Run writes retain their lease, head, privacy, and status checks inside the original atomic statement.

The bounded response reader owns byte accounting and reader cleanup. Calendar, Gmail, Notion, Google and GitHub keep their existing limits, decode policy, error mapping and authority checks at their respective boundaries.

## Verify Telegram registrations for the current connection

Registration pins the bot credential, relay configuration and saved connection generation. It checks before each provider call and records verified relay state only in an atomic update of the latest settings. Acknowledged disconnects advance the same generation, including runtime-only connections whose settings row was absent.

## Index the first workflow commit

The atomic conversation append queries the latest conversation head and checks the client's request marker across the same owner's conversations. The sparse assistant request index puts request identity before conversation so both owner-wide duplicate checks and conversation-scoped replay can seek without changing their scopes.

## Scope Telegram identity and pairing to one generation

Token replacement captures the current connection before calling Telegram, then atomically updates only that connection and retires its pending pairing code. An integration check caches only the verified username. Pairing issuance and redemption check the current generation and the code remains single use. Previously issued codes retain their original expiry and are retired on successful replacement or disconnection. The Settings API writes only explicitly submitted top-level fields, and Telegram token replacement uses the connection captured on request admission.

## Batch workspace evidence and share provider projection

The workspace checks a bounded batch of owner-scoped typed anchors and their exact current parents before serving learned memory. Linked evidence keeps the existing privacy and source constraints. The current Gmail and Calendar adapters share bounded MIME and HTML traversal.

## Remove the retired YouTube polling parser

New public upload watches continue through the configured YouTube Data API or signed WebSub delivery for keyless channels. The former direct Atom polling adapter has no production import or bundle entry, and has been deleted.

## Batch workspace learned-memory evidence

The workspace reader batches exact typed evidence and its owner-scoped parent. The original JavaScript eligibility, quote, source URL and content-hash checks still determine acceptance. Non-text legacy parent references keep the original database binding path.

## Share bounded owner Gmail MIME primitives

Owner Gmail exact reads and searches share a bounded MIME traversal. Plaintext, HTML rendering and attachment evidence keep their separate projection rules. Both HTML projections share the same bounded token scan and HTTPS link parser.

## Scope owner consent and hydrate selected saved notes

An owner Google consent state has one active claim. A subsequent start or acknowledged disconnect invalidates the captured claim. Provider readback settles only against the matching claim and Google connection fields. Removing an integration changes only that integration's fields.

Legacy note hydration reads bounded groups of selected typed owner IDs, revalidates the exact current source generation, and preserves the original eligible ranking input order without changing the subsequent model invocation.

## Resolve a Calendar-only follow-up on an offered slot

A pending sourced review accepts an explicit owner instruction to add, put or copy the selected event to a personal calendar. Its image and review stay bound to the original request. Advance to details review only. Preparing the action and approving it remain separate.

## Bind memory conflict decisions to the captured review

A memory conflict decision uses the owner, exact conflict row, stored timestamp, memory revision and supporting evidence. Accept records the old version, changes the memory and removes the same conflict in one D1 transaction. Keep conditionally removes only its captured conflict. The status endpoint reads the newest fifty conflicts in their existing order and checks exact owner-scoped anchors and snapshots in bounded batches.

## Check reviewed source expiry at the update

The owner’s acceptance evaluates source expiry with the D1 statement clock. The conditional memory update is the admission point. Its prior-version record and exact review consumption run in the same transaction and follow the update result.

The same evidence guard applies to automatically created facts, updates, conflicts and rebased provenance. Automatic replacement writes its prior version in the same D1 batch, conditional on one changed memory row.

## Retain a pending choice for a recognized uploaded offer

The model still routes each follow-up. For a recognized offer from a single stored attachment, a pending booking or Calendar choice may keep its existing evidence and append the owner’s detail after the original file is loaded. An explicit Calendar choice still sends the original bytes and accumulated details for extraction. Preparing and approving a Calendar write remain separate.

## Share the Card rendering contract

Named Card variants use the shared Card slot renderer in `site/components/ui/card.tsx`. The renderer owns the default element and prop composition. Each variant supplies its existing slot and style literals, so variant differences remain local to their named exports.

## Read wiki evidence against the captured source generation

For each bounded parent group, one SQLite statement counts and ranks documents from the eligible owner and source generation. It loads body excerpts for the retained ranks. The reader checks the count, revision, and sync token against the caller's captured source before the wiki compiler sends evidence to the model.

## Share read-only provider request construction

Google Drive search and listing share URL filters and file-summary decoding. Gmail's read paths share message-ID validation and request builders. Notion reads share children URL construction, and the full-page reader drains each breadth-first level with separate current and next queues. Exact lookup, search completeness, and text-export acceptance remain decisions of their individual read paths.

## Check source deadlines where evidence is used

Source-document retrieval, wiki saves, and learned-memory claims share the same deadline predicate. SQLite compares instants using its statement clock. The app also rechecks read results before using them. Wiki compilation writes its complete collection of proposed pages against one statement snapshot. Conversation appends group the provenance, scope and proof predicates so the full guarded statement fits Workerd's expression depth limit.

## Share public watch admission and delivery receipts

Public watch providers share source admission, lease acquisition, the active-watch recheck and lease release. Reminder and watch claims share receipt storage. The caller selects how it treats malformed legacy receipts and keeps the provider-specific retry and delivery policy.

### Reviewed price watch edits

The watch settings review accepts an optional GBP threshold for an existing exact UK retail variant. The sealed review binds the new condition to the saved watch, enrollment, revision and expiry. Confirmation writes a single new revision. It retains the product, variant, cadence unless edited, destination, last verified price and delivery history. A changed threshold clears an alert held under its previous condition. Verification, stock gaps, quiet hours and transport settlement continue through the existing provider adapter and scheduler. The settings edit makes no retailer request.

### Exact product variants in retail watches

The approved retail source lane selects an adapter from the exact retailer URL. The SwiSh adapter retains existing numeric catalogue variants. The Hoopsfix Store API adapter resolves and verifies the public clothing parent and one selected child during review. A saved Hoopsfix watch reads the same child only and checks its reviewed parent, URL, size, freshness, GBP item price and stock. One lease per merchant and one existing publisher allowance reservation per request keep reads bounded. Both adapters return the same price observation to the existing baseline and crossing logic. The watch retains control of quiet hours, recipient binding and receipt settlement.

## Synchronizing the owner's local vault

The Mac bridge owns filesystem scanning and sends an authenticated snapshot to the Site. A login LaunchAgent invokes the same bounded scanner every five minutes. The installer pins the vault directory identity and the runner keeps a single last-run receipt. An alternate local scheduler can invoke the same one-shot entry point.

The owner pairs one device in Sources. The Site stores the fingerprint of its random vault credential and uses it only for the vault and its export routes. For unattended requests, the Mac sends both that credential and the private Sites service bearer. Sites Dispatch validates and consumes the service bearer before the Worker validates the vault credential. Chat identity and other integrations remain independent.

A staged inventory is separate from source records used in retrieval. The Site validates its digest and path count before publishing it in a D1 transaction. That transaction advances the snapshot, imports updates and makes missing source IDs ineligible. Retirement clears the old source body and queues its archived captures for removal. A content-free revision marker fences old evidence in guarded writes and bounded message recall. The retired-source index lets the recall guard check for markers without scanning the owner's active sources. Historical conversations remain readable. The retrieval and citation code keep using owner-scoped source IDs and revision fences.

## Keep provider reads separate from action approval

The Actions list checks Google and Notion independently after the owner settings read. The screen reports both providers' availability and keeps saved receipts. Approval and execution continue to verify the selected target. Calendar agenda, availability and invitation reads share the Events pager, with each caller retaining its existing connection-guard timing, bounds, and evidence rules.

## Share rendering for native slots

Named native slot exports own their default element, attributes and styles. The shared renderer composes the default class with the caller's class and applies the caller's remaining props in the same order as the original JSX. Component families remain responsible for their own variants and interactive behavior.

## Verify exact wiki evidence in chat

Ordinary synthesis pins the wiki notes supplied to its model. After the model responds, the append guard admits the response only while those timestamp and version values still match. The authenticated receipt query rechecks the saved proof before returning the answer. Chat history viewing keeps its separate contract.

## Share student publication cursor processing

GOV.UK and the general feed readers share cursor advancement and publication labels while each reader owns extraction, ordering and watch-specific eligibility. Quiet-hour holds and delivery receipts stay with the scheduler.

## Keep duplicate follow-ups hidden after final reply normalization

Ordinary replies omit one terminal sentence period from the final visible segment. When the follow-up already duplicates the summary, a terminal summary edit preserves their match in the reply consumed by web and Telegram. Earlier sentences, section items, source metadata, and genuine follow-ups keep their own content.

## Global workspace styles

The app layout imports `site/app/globals.css` once. Its ordered imports compose the shared Oron layer and the unlayered workspace, chat and component rules. The workspace can add a theme or breakpoint in its owning stylesheet without changing the React shell, route handlers or stored settings. Earlier declarations are redundant only where later rules cover every matching selector branch under all of the earlier rule's conditions.

## Owner timestamp presentation

The shared owner display formatter uses numeric London wall-clock values and an explicit English format for dated labels. Workerd SSR and browser hydration use the same formatter and owner page render epoch. Later renders use the browser clock. Persisted timestamps and the ISO value on the chat time element remain the source of truth.

## Student TfL search and selection

Tube arrivals, bus departures and cycle hire compose a shared search panel and abortable selection state. The owning view still validates its selected result, manages keyboard focus and renders the distinct service and attribution details. The server shares approved named TfL search and scoped arrival selection. Each lane keeps its own ticket purpose, permitted operations, eligibility and provider field checks.

## Preserve component ownership when sharing slot defaults

The ordered defaults merge in `site/components/ui/render-slot.ts` owns only class composition and prop forwarding. Seven Message and Attachment slots pass their native tag and defaults to `renderSlot`. Eleven Avatar, Field, Collapsible, Radio Group and Alert Dialog wrappers pass the merged props to their existing typed Base UI elements. Each named component owns its tag, default classes, children and public props. A new static wrapper supplies its own defaults without adding a variant to the helper. Stateful roots, portal placement, validation, disclosure state and focus handling stay with the existing components and primitives.

## History recall within selected sources

The conversation store owns lexical candidate selection. A single projected body per message serves every term in a multi-term query. Selection and immediate-neighbor reads share the source membership and private-calculation checks. A missing source list, a non-string member or unreadable attachment IDs cannot establish selected-source provenance. Unrestricted owner search remains available.

## Scheduler response boundary

The standalone sender validates signed wake responses independently of provider delivery. It owns no outgoing notifications. Both lanes use one byte-bounded reader and independent timers, cursors and failure counters. An acknowledgement says the Site accepted the wake. It makes no claim about messages sent.

## Uploaded offers and compound requests

Initial attachment routing and open offers share provider-intent checks. Calendar-only intent does not establish permission to register, join a list or reserve a place. The pending offer can be resolved by a later explicit Calendar selection. Quoted event names and URL parameters carry no authority.

## Chat citations and activity

Chat and the Agents workspace use `ExactSources` and `ExactThinking` for citations and activity. The private `beautiful-chat` module supplies answer actions, prompt cards, context selection and the composer frame. These four controls keep their existing callback contracts.

A staged inventory is separate from source records used in retrieval. The Site validates its digest and path count before publishing it in a D1 transaction. That transaction advances the snapshot, imports updates and makes missing source IDs ineligible. Retirement clears the old source body and queues its archived captures for removal. A content-free revision marker fences the old ID during routing and synthesis. Historical conversations remain readable. The retrieval and citation code keep using owner-scoped source IDs and revision fences.

### Keep retailer and venue watch identities independent

The watch review distinguishes a verified product variant from a fixed official concert feed and its optional title filter. Both use the existing watch record, scheduled read limits and private delivery receipt. For concert watches, Vortex keeps its existing source digest. Hope & Anchor adds its venue identity to the digest, so the same title filter can be saved for both venues without sharing a baseline or alert.

## Check reviewed source expiry at the update

The owner’s acceptance evaluates source expiry with the D1 statement clock. The conditional memory update is the admission point. Its prior-version record and exact review consumption run in the same transaction and follow the update result.

## Attachment routing and evidence

Owner intent, tool selection, event extraction and approval have separate jobs. The attachment classifier admits a Calendar review or identifies a request for a provider outcome. An explicit mixed request takes the provider path in either order. The isolated booking router receives only the established capability and the fact that a file was supplied. It may explain the limit or ask a question. It has no file, history, booking authority or Calendar tool.

A direct reference such as “the talk” can bind a single upload on the current turn. The Telegram resolver retains its separate rules for selecting a previous image. The sourced review handler reads the accepted bytes and stores a review. Preparing a draft and approving it remain separate actions. The experiment runners in `evals/` use synthetic inputs and disposable stores and have no production import path.

### F03 student chat notice capture · 12 December

The student workspace selects the capture capability from the current grant. The composer mounts one capture panel beside the unsent message. Students who have capture without chat retain their standalone panel. The panel sends evidence only through the signed capture route. Explicit extraction uses the existing restricted attachment reader. XLSX inspection runs in memory. Public links use the bounded event readers. None of those sources are copied to the conversation or grant Google access.

For an approved timed event, the server reconstructs a one-time study reminder from the sealed title, start and zone. The local time must map back to exactly the reviewed instant. The event UID and review revision fence a single encrypted record and a content-free receipt. Existing deadline batches use the same workspace-only restriction. No new database, provider, job, Google permission or outbound delivery path is introduced.

## Sourced Calendar answers in owner chat

The chat handler offers a scoped model choice for a short answer to the immediately preceding review. Only the pending state and redacted reply go to this selector. The file, question and conversation history stay outside it. Other workspace requests take priority. The model can return to ordinary chat or ask for clarity. Selecting review carries no permission to create a draft, write an event or make a booking.

The existing private review stores a parallel array of questions beside the owner's corrections. Extraction uses corresponding entries to distinguish a start time from an end time. Questions are untrusted context. Original evidence is rechecked and the original 15-minute deadline stays fixed. A changed saved document requires a new review. No migration, new provider, new storage or change to pricing is required.

### F07 · Private money tools for invited students, 12 December

The student workspace computes ledger availability from the signed grant. The existing panel stays closed until the student opens it. The shared ledger route delegates to the manual ledger, monthly target, subscription and bill modules. Each verifies the same current grant. Stable data uses the student's encrypted scope. Pending approvals additionally bind to the accepted invitation and grant generation. The SQL write checks the database clock, version and student authority together.

Subscription renewals create workspace-only reminders. Generic Telegram bill alerts require an explicit destination, current pairing, a reviewed expense and a live source revision. The scheduler checks admission before claiming and before sending. No new bank connector, money movement, external subscription cancellation, investment model or provider setting is involved.

## Gmail research receipt metadata

The research receipt reader uses one closed list of metadata fields for each of the assistant message, task outcome and task capture. It derives the D1 aliases and corresponding row keys from those lists. The scope decoder handles all three participants. No email text, message body or user-supplied SQL identifier enters the projection.

## Reject malformed research receipt metadata

The cross-conversation receipt reader distinguishes an absent legacy URL list from an explicit empty list, JSON null or a string. Only absence permits recovery from a verified trace. Optional dependency arrays must be absent or empty, and SQLite must decode the scope flag as absent, null or zero. The result remains a pointer that requires a fresh read.

### Email watcher and compound attachment destinations

A Gmail poll operates under the owner lease and current mailbox generation. The indexed receipt bucket narrows reads. The exact owner and connection key range remains the authority for every selection and deletion. Each private send depends on the chat, user, bot credential and link generation. Telegram acceptance during a link change leaves the destination uncertain and cannot authorize another send. A provider list or roster request involving a person stays distinct from a Calendar event title.

### Time-bound receipt evidence and event selection

Gmail receipt reuse requires a current source and current revision references on the message, capture and outcome. All four deadlines use the shared source expiry predicate. A timetable alone supports choosing between scheduled sessions. An explicit offer still requires a separate Calendar-only decision.

## Independent relay and Site packages

The Telegram relay is a separately packaged, stateless webhook worker. Its entry calls `relayTelegram` directly. The private Site owns account sessions, request-scoped connectors and D1 access through `lib/oron/store.ts`. Each package keeps its own preview plugin and Drizzle schema entry. The relay has no database binding.

## Source deadlines and scheduled student retention

Source reads and guarded writes accept numeric milliseconds or valid calendar instants. An absent deadline stays unrestricted. A date or clock without a zone uses UTC. Explicit offsets may include or omit their colon. Only exact midnight may use hour 24. Inside a write, evaluate the source and inherited references at the existing admission cutoff with no separate permission read. The SQL predicate keeps parsing in single-row common table expressions so that nested proofs fit D1's expression limit.

Memory review expiry and watch tombstone expiry use separate partial indexes on update time. They cover only the retained record kind for the respective cleanup. Existing expiry predicates and the 100-row watch cap remain authoritative. No new provider route or permission is introduced.

## Immediate web commitment settlement

The owner web adapter passes a successful, verified direct action ID to the existing commitment settlement service before returning the receipt. The service uses the indexed recovery set and rechecks the owner, original instructions, action payload, reviewed target, privacy revision and receipt in storage. Registry membership decides which effects qualify. An email send cannot establish a reply and creating a task cannot establish completion. Workflow advancement remains separate. The web adapter cannot grant approval or initiate another provider write during settlement.

### 12 December · Workspace access for day planning

The route registry accepts named checks from the workspace module. Checks ending in GrantEnabled must accept a StudentGrant and other enabled checks take the actor ID. The route authenticates the actor and resolves the active workspace before calling the selected check. The service and write predicates retain their own validation. A new grant check can be exported and registered without editing dispatch.

Private day planning uses the study grant. The calendar importer, growth reminder, voice permission and deadline reader each maintain their own review and consent requirements. Rail additionally requires explicit participant configuration for the same actor. Search uses the bundled station index and only creates a National Rail link. No booking, account access, model routing or scheduler behavior changes.

### 12 December · Budget guidance

The presentation module reads the existing StudentBudgetComparison only. The existing ledger comparison owns month, normalized category, expense basis and currency filtering. No entry labels, transaction IDs or balances reach the explanation function. Add future explanations at this boundary without extending provider adapters, ledger persistence or scheduler actions.

## Ranked recall with positional neighbor reads

The conversation store rechecks ranked parent conversations in groups of eight. Only live parents and explicit user or assistant roles produce neighbor requests. Each request carries its original group position, conversation ID, message time and ID, and expected counterpart. An indexed scalar seek selects the nearest message in the required direction for that owner and conversation. Its role, private status, attachment history and source scope are checked in the same read. Missing positions stay empty.

The shared splitRead helper handles the database result size error for independent, read-only message, source and memory projections. Query construction, evidence admission, authority and freshness stay with each caller. No query results are cached between requests.

### 12 December · Shell style ownership

ExactSidebar owns the rail and account controls. ExactThinking renders agent activity. The app shell positions the notification stack and each Alert owns its actions. New variants can use those components and their scoped styles. Shared navigation, button and SVG rules also serve other surfaces.

## History page ordering

The conversation store orders conversations by updated time and ID, and messages by created time and ID. Older pages start strictly below the last emitted pair. The partial conversation index contains only conversation rows. Message paging keeps its owner, kind and thread index. Neither index grants access. The API still checks the owner and thread and computes the legacy attachment cutoff across the whole thread.

### 12 December · Component slot styles

Message, Card and Field expose data slots. SourceStatus uses a source-state class and data-status. AgentPromptCards owns starter prompts. These contracts let components change their internal markup while shared field editors, badges and form controls retain their own styles.

### 12 December · Workspace cascade priority

The Oron layer provides defaults. For ordinary declarations, unconditional unlayered workspace rules win over those defaults for the same selector and property. Keep breakpoint and theme overrides in their owning sheet. Component resets that use revert-layer remain inside the Oron layer.

## Owner commitment selection across turns

The model chooses whether the owner is asking for a status refresh or to see the selected review. Only an immediately preceding visible owner status or review in this chat can supply the selection. A private lookup can find the original commitment in a different conversation. The reader reopens its exact confirmation under the current owner, checks the revision before presenting a draft and attaches the previous reply to the new evidence. Existing scope, source, expiry, payload and approval checks remain authoritative. A selection never executes an action.

### Student social review from chat

Student chat recognizes supported social URLs before conversation storage and model dispatch. A one-time question uses the existing web social review contract. The reply carries an ephemeral review only to the submitting session. Confirmation goes to the social endpoint and only the approved source can reach the reader. Audio multipart metadata follows known M4A or Ogg signatures with the existing MP3 fallback. Media and transcript processing stay in the social reader.

Student admission combines static and active invited access. The existing STUDENT_WEB_SOCIAL_READ_PARTICIPANTS and STUDENT_SOCIAL_READ_PARTICIPANTS settings grant independent channel access. Telegram requires an active private link. Bind each invited approval to current admission and generation. Recheck that grant when consuming and before external work. A review grants neither persistent monitoring nor general chat memory.

### F05 isolated provider qualification

The appointment workflow runs the existing signed student tests on a clean Ubuntu runner. Pull the MySQL and Easy!Appointments images by digest before constructing the internal Docker network. The current harness exposes only the loopback bridge with the test instance identity. No new app permission, connector, dependency or deployed service.

## Resume a reviewed plan from its status

A direct owner turn can refer to the immediately preceding plan status or review. The router sees an availability flag and a private placeholder. The server resolves the run, source conversation, original message pair, plan hash and revision from the saved reply. Every read checks current privacy, lineage, account and action state. A review also checks the displayed action, revision and kind. A receipt check cannot replace an approval. The original 15-minute deadline survives status refreshes. After expiry, a status request may freshly resolve a single plan in the current conversation. The preceding run ID can only veto a mismatch. An expired reference cannot reopen an approval or search a different conversation.

### F02 · Ask about unfinished work

The existing signed web chat endpoint routes an explicit open-work question to a local projection before any conversation or model write. Read at most the current 100 goals in the caller's scope. Use the existing commitment lifecycle to distinguish an active private promise from a dismissed or completed one. Keep source evidence, account bindings, notifications and follow-up metadata out of the response. The current grant is rechecked after decryption.

A temporary result carries the query filter and only the task, person, original deadline with zone, overdue flag and exact ID and version. Dates compare the deadline instant in the request zone, even if the reminder was scheduled separately. The chat view renders five rows at a time. Selecting one asks Your day for a fresh read. Only a matching unfinished ID and version can receive focus. Changes still use the existing review and approval transaction. No new storage or external calls.

### F03 · Turn a selected notice into a private commitment

The existing calendar capture route owns file validation, the consented extraction or local workbook selection, and the active source revision. The optional commitment draft only appears for students with both permissions and a readable upload, paste or selected event row. Neither account connections nor source bytes enter the draft. The title can suggest a task and a literal person. The event start suggests a due time only for a resolved timed event. An all-day date carries no assumed clock or time zone.

The notice adapter receives the existing revision and preview functions through a small interface. It uses the standard commitment validator and study schedule review. Only the server resolves source identity, fingerprint and optional sheet and row. A separate sealed approval binds these, the chosen fields, grant and short expiry. The event ID cannot be claimed twice. The deadline writer atomically checks capacity, identity, source revision and time before saving an encrypted private goal and its receipt. A matching replay returns that ID. Editing or completing the task preserves its original evidence in Your day. Chat lookup only projects the existing task fields. Forgetting uses the existing reviewed removal path.

### 12 December · Answer retries and root styles

The learning store owns discovery and atomic lease claims after a reply. Its shared storage predicate lets D1 limit discovery to a sparse subset of the owner's outbox. Only the existing eligibility and lease checks decide whether a record can be processed. The summary still counts all failed entries, including terminal failures. The schema extension is additive, and older Workers can ignore it.

The root theme uses the ordered Oron layer. The base sheet supplies spacing, semantic states, tab height and system dark overrides. The later editorial sheet owns the shared palette, font, page widths and motion. Add themes through scoped selectors and tokens in the owning sheet. The component API and stored preference format are unchanged.

Browser upload fixtures give each synthetic student an isolated loopback origin with a real multipart parser. Only the fixture transport joins that origin to the existing local capture handler. The browser blocks outbound traffic. Transport hooks support a deliberately lost acknowledgement, a late response or an expired identity without changing production handlers.

## Tie a commitment to the plan in view

The model selects a link with a literal commitment name and no plan title for “that plan”. The owner turn passes the preceding private selection to the same run resolver used by plan status. It checks the stored run, original request and receipt, plan hash, revision, and owner scope. A successful link records the status message in its own conversation alongside the plan and commitment evidence. The review reference keeps its original expiry. Settlement checks the saved evidence independently of that short window.

## Single-plan completion

The commitment policy checks the owner's full finish clause independently of the model's proposed plan name. Only verification of one reviewed plan can be represented by a plan binding. Additional requirements must leave the commitment unchanged, including when the owner explicitly names a plan in another chat. Provider dispatch and receipt checks use the existing interfaces.

### F04 · Private day and Inbox questions

The signed web chat delegates exact schedule and attention questions to a read-only adapter before any model request or history mutation. A dated refresh uses a separate strict operation with day, date, time zone and two explicit source selections. It cannot accept an actor, account, filter, email body, write instruction or provider token. Local records belong to the authenticated grant. The timeline shows scheduled items, and unresolved commitments past their deadlines appear separately.

The adapter reuses primary Calendar reads and the recent Gmail metadata reader. Independent provider checks run concurrently. Each read supplies an exact connection version. A final check after the local snapshot suppresses withdrawn or changed connections. Failure of one provider does not discard the student's other sources. The response has source labels and check times, with no connection versions, record keys, attachment metadata, contact lists, provider links or action capabilities in the brief. A student who lacks a provider grant retains the local brief. The existing web preference for Your day and Telegram's provider review remain separate.

## Verify a finish condition at link time

The outcome reader can return a verified binding within its private evidence guard. A direct effect requires an approved payload, exact target and verified provider receipt. A completed plan requires every action and its matching receipt, with the same transactional check used by scheduled settlement. The conversation transaction admits that proof and saves the reply, instruction and completion together. Pending results keep their existing recovery paths. A reply or Google Task completion always requires independent observation.

## Student web chat · verified contact result

The signed chat handler routes explicit contact questions before conversational inference. Search the current student's separately authorized Google Contacts using the smallest field mask. The existing adapter warms the index without a name, then checks at most ten contacts. Only one exact match below the cap may pass its sealed selection to the existing confirmation reader. Match generation, current connection, saved name and proposed emails before returning a temporary result. No proof, resource name, OAuth identity, contact notes or additional permissions reach chat. An unavailable source stays unavailable. The chat grant check runs again after the lookup.

Use local signals for immediate invalidation in the current browser. An open task view clears when other tabs signal a change. A Google result clears on page hide, connection change signals, the next submission or one minute, whichever comes first. Local-only day briefs expire in five minutes. A change on another device cannot recall an already displayed answer immediately. No background provider reads are scheduled.

### F01 · One setup path for chat and watch controls

The signed student web chat handler passes a dedicated watch request through cadence, destination and date normalization, then through the shared source parser. Reminders keep priority. Source-specific readers can verify identities and current product terms during review. A public page or search topic is scheduled only after confirmation. The response carries a temporary watchReview with reviewed terms, the masked destination, an expiry, watch ID and a sealed token. Neither the request nor the result enters model input or the transcript.

The existing signed watches route verifies the sealed token, current workspace generation, private channel version, time limits and duplicate-source rules. The chat card verifies the receipt against the proposed identity and settings and signals the existing watch list to reload. All ongoing checks, notification policy, deduplication and reply controls stay with the original worker. No schema or credentials change.

### Scheduler rotation

The signed wake handler keeps the fixed work prefix and registers optional work at stable offsets after it. The numeric cursor identifies the next eligible slot. A missing slot resumes at the first enabled successor and wraps to the start when necessary. The scheduler alone owns the cursor. Registration order is ascending and offsets must remain stable. A provider adapter never changes the rotation mechanism. A stored position is never evidence of consent.

## Student goal admission

The private goal writer combines its scope, version, capacity, channel and origin predicates with one exclusive timestamp bound. Take the earliest applicable review expiry, origin expiry, proposed due time and original one-time reminder due time. The original version guard binds the last of these to the reviewed row. A previously applied review can return its stored result without a new mutation.

## Draft from a selected commitment

The router offers prepare_commitment_task only for a current owner selection. The adapter resolves its confirmation, title, date and original evidence in storage. Both draft creation and the chat acknowledgement check the source and ownership. Execution requires a persisted review, the same open commitment and the original source and account. The existing Google Tasks action handles destination inspection, approval and reconciliation. An optional completion watch binds to the stored normalized payload and exact provider task. A review-only link can reopen the draft across chats and grants no background read. A fresh request can replace an unexecuted, cancelled task.

### Mixed record groups for verified turns

The store resolves submitted groups of kinds and IDs under one owner, returning the original group shape with nulls for missing or foreign records. Separate duplicate slots have independent decoded objects. Groups of 2 through 48 valid references share one indexed read with at most 97 parameters. Singletons, larger requests and legacy untyped IDs retain point reads. No data passes between requests. The agent and receipt reader remain responsible for eligibility and exact revision checks. The closing SQL snapshot still checks every dependency.

The owner shell supplies the exact-ui class on every page. Its matching higher-specificity chat rules provide the declarations previously repeated on the same descendants in earlier stylesheets.

### Plan links with two references

For a commitment following a plan status, “this plan” and “that plan” refer to the selected review. An explicit title attached to either phrase also has to match that same review’s original request. The selection reader intersects the title with the stored identity, checks revision and hash, and preserves the selection message as evidence. No competing title search can take over a failed selection.

## Calendar review revisions and Settings controls

The action store supplies the approved revision to the Calendar reservation store. The latter owns the single owner and identity hold, chooses the execution ID and checks supersession. The execution transition still requires the original action bytes, provenance, connection, approval, authority and owned hold. Once attempted, the action cannot be edited. A later review can therefore prove an earlier reservation became stale. A move followed by a Calendar attempt must show the execution ID for the new identity. Missing revision evidence on old records cannot establish a move.

Migration 0018 accelerates duplicate checks and replacement history by owner, action kind and Calendar identity. The empty key also selects noncanonical JSON for the original equality predicate. Read order is explicit when selecting one sibling. No provider, tool, approval route or model can choose a different duplicate rule.

Settings owns pending source tokens and its settings and status refresh. The Google connection editor owns its fields and separate save, with the same eligibility check for Enter and click. Refreshing connections merges only sources and settings. The shared headings and password fields accept display content and controlled values without changing consent, provider routing or API shapes.

The Calendar reservation module owns both the active-copy predicate and the first-copy lookup. The action store asks for the earliest eligible sibling for draft reuse and conflicts. SQLite merges two indexed ranges within the owner and action kind, one for the requested key and one for the compatibility bucket. The outer query applies the exclusion, exact key and shared eligibility rule before stopping at the first match. An explicit status branch prevents eager cancellation reads for drafts, approvals and executing actions. Successful bookings still require the existing verified-removal proof to stop blocking duplicates.

The WhatsApp service acknowledges durable admission. Its Worker registers background processing with `waitUntil`. A queued response proves neither review delivery nor permission to send a reply. The bridge test adapter collects that work without changing the production bridge, provider or approval boundary.

A stored cancellation can release a Calendar identity only when both receipts are verified booleans, their provider event and account identifiers are nonempty strings, and the cancellation names the exact event. The time comparison accepts nonnegative safe integer milliseconds. Only an absent original booking start uses the row update time. Calendar reservations enforce this rule for both reads and writes. Provider adapters and model dispatch have no override.

## Student eligibility and roster reads

The configured roster takes precedence over a previous invitation. Only an invitation used for admission enables the invitation defaults. An invitation alone never enables rail planning. The owner settings response reads up to 64 configured and 64 accepted actors, omits the owner and joins the exact hashed generation keys by key. An absent key means the initial generation. The access list is a snapshot for display. Each protected operation still resolves live eligibility and validates its own grant.

The exact student JSON POST dispatcher accepts a lookup descriptor for operations that recheck access on both success and failure. Specific grant, actor and method requirements stay with each route. Mixed methods, multipart uploads and provider-specific recovery keep their own handling.

## Student travel requests and appointment reviews

The Tube and rail panels share the request generation and abort lifecycle in `useStudentRead`. Tube opts out of caching. Rail owns follow-up approval and checks the request generation before reporting an uncertain save. The hook neither retries a request nor interprets a receipt.

Appointment reviews use a separate synchronous lock through error handling and reconciliation. The selected action supplies the review identity and revision. Cancellation and reschedule actions each require their own version and track unacknowledged approvals separately. Recovery retains its snapshot sequence check.

## Owner editor controls

The owner editors compose `EditorInput`, `EditorTextarea` and `EditorHeading` from `site/app/oron-editor-fields.tsx`. Each field binds one controlled string to a labeled Base UI control and forwards native settings and refs. With no explicit ID, Base UI owns label association. Each page owns validation, busy state, review and requests. New text fields compose these controls locally. File selection and other controls with different event contracts keep their original primitives.

## Outcome observation

The store owns positional, owner-scoped row reads and bounded fallback. Learning owns message identity, role, conversation, capture and timestamp validation. It retains the original dependency text through the guarded write. A matching recorded outcome can resume observation after capture expiry. Only a successful first insert reports creation. The replay caller keeps its own terminal-state checks. Adding a provider or channel requires no new branch in the store, learning or replay code.

## Turn maintenance and append preconditions

The turn store owns expiry. At each reconciliation point one statement classifies the open rows in the current owner and conversation, then updates only rows with a terminal reason. The conversation store owns provenance checks on each write. It may omit an array check only when the exact input to SQLite would be `[]`. Independent lineage, authority and lease checks still guard the writes in the same batch. No adapter, model loop, permission contract, channel registration or storage format changes.

## Retrieval term ownership

The pure query-terms module deduplicates in first-mention order. Document queries use locale-lowercased Unicode letter and number spans. Task planning uses lowercase ASCII words with optional internal or trailing hyphens and apostrophes. Each policy extends the shared ignored words on its own. Knowledge keeps its existing public export. Neither policy obtains evidence or chooses a provider.

Correction validation and publication eligibility own their nullable input checks. Neither depends on the caller or a provider-specific exception. New feeds and memory correction sources keep the existing contracts.

## Joined specialist reads

The planner checks civil dates and source eligibility before creating work. Child execution owns read deadlines and listens for cancellation even if an adapter ignores its signal. A state transition compares both the observed status and the version timestamp. The parent joins by requested child ID, rechecks privacy and document availability, and emits the stored outcome. An unavailable result occupies its original slot with no evidence. The read adapters retain their existing interfaces and have no approval authority.

Completed document children and their parent carry the source revisions observed before dispatch. The chat handler passes the same references to the existing answer writer. New history reads enforce privacy and current source revisions. Older results use the recorded child selection and require each source to be readable and unchanged since the task began. Revocation follows both formats.

## Draft editor operations

The editor owns a single pending request. Its helper acquires the guard before the first request, clears stale feedback, applies a successful result synchronously, then releases the guard even on failure. Each handler still owns its eligibility checks, confirmations, endpoint and response semantics. A new action can supply a request and a result callback without changing the guard. Server-side approval, identity, submission and recovery rules remain authoritative.

## Pending Calendar correction grammar

The pending-event parser separates a quoted note from event instructions before reading fields or ambiguities. The note is bound to the description only. The remaining text goes through the existing title, time, venue and omission grammar. Matching delimiters preserve apostrophes within words. A qualified hour belongs to its explicit clause. An independent hour can still need clarification. Parsing grants no new authority. Availability checks, draft review, approval and provider readback retain their existing contracts.

## Commitment references in a follow-up

The read-only inventory validates each explicit position using one grammar for digits, ordinals and the supported cardinal forms. A request for a previous selection must contain no explicit position. Only a valid selection can reach the existing owner, confirmation, revision and expiry checks. This changes no action execution or approval contract.
