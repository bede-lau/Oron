# Architecture: stable contracts

Updated 28 November 2026. This file holds contracts that change rarely. Lifecycles, limits and the verification matrix are in [design.md](design.md). Reasons are in [decisions.md](decisions.md). Durable working rules are in [AGENTS.md](../AGENTS.md).

Status words used here and in design.md: **intended** (agreed, not built), **implemented** (in source on the named branch), **verified** (observed by a named test or run).

## Read the private journal for a selected week

The student journal accepts one exact week-ending date up to the student’s local today. The signed route uses the existing scoped entries and stable overview consent. The response identifies both ends of the selected seven-day window. Source links identify the entries behind each rated day. A prior seven-day comparison appears when both weeks have enough rated dates. Returning to the latest week stays a read. A cancelled growth reminder focuses the control for the entry that opened it. [Journal reader](../site/lib/oron/wellbeing-journal.ts) · [Journal UI](../site/app/oron-wellbeing-journal.tsx)

## Draft a commitment from a selected Gmail message

Gmail issues a purpose-specific commitment proof only for an explicitly opened body. It binds the verified header and body digest, the exact message selection, both read connection revisions and the current student grant. The draft and review use opaque, expiring proofs and keep their proposed fields in the open browser view. Approval repeats the exact body check and confirms one private commitment with the current Gmail and workspace guards. The stored source reference comes from the same verified Inbox message and can reopen its header. An exact repeated approval reads the recorded receipt without another body read. [Gmail body proof](../site/lib/oron/student-gmail-content.ts) · [Commitment review and save](../site/lib/oron/student-gmail-commitment.ts)

## Watch Premier League kickoff changes

The fixture source shares OpenLigaDB transport and roster verification with final scores. The watch registry names the source explicitly, and the signed review records the exact club and season. A fixture observation uses the current and next matchweeks and returns a distinct baseline, current upcoming evidence and any changes. The shared cache holds public schedule fields, matchweek markers and observation time. If a marker changes, the observer reloads that matchweek. Private watch state keeps the stable match ID and prior kickoff. A delayed alert can send only after a current source check verifies the exact fixture and a future kickoff. [Source registry](../site/lib/oron/student-watch-feeds.ts) · [Football provider](../site/lib/oron/student-premier-league.ts) · [Watch delivery](../site/lib/oron/student-public-watch.ts)

## Prepare a recorded expense from one CSV row

The browser parses an explicit UTF-8 CSV up to 64 KB and 200 data rows. The student chooses one row with an exact ISO date, positive debit and supported currency. A description stays in the local preview. The signed import review receives the selected fields, the exact row number and a file digest. The server uses these to derive an opaque per-workspace identifier and keeps only the normalized expense and CSV row provenance in the encrypted ledger. The existing signed confirmation, compare-and-swap and receipt logic handle repeats and concurrent changes. [Browser parser](../site/lib/oron/spending-ledger-csv.ts) · [Spending ledger](../site/lib/oron/spending-ledger.ts)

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

The Site uses the signed job API to dispatch once per eligible owner chat turn. The chat card uses the owner-authenticated status, cancellation and verification routes. For a public read requested by the paired Telegram owner, the same model-selected tool starts the job and records the exact pair, update and turn. The signed delivery tick requests terminal status by owner and job ID. It requires a committed chat receipt, a delivered acknowledgement, a current privacy revision and a matching pair before sending the result. The Telegram adapter accepts one public HTTPS address without query parameters or credentials. It sends no conversation history to the executor.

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

An ordinary owner commitment can start in typed, unscoped chat in Telegram or on the web. The shared model router selects `capture_personal_commitment` and proposes literal fields from that turn. The handler checks those fields, resolves a single local day and one-off reminder time, and uses the existing private review in chat. An exact confirmation can resume the latest review after a detour. The follow-up write checks that the review still exists, matches the proposal, and is current. It records that review message as evidence. A reminder is optional and delivery leaves the commitment unfinished. The provider-backed invitation path below uses its own evidence and approval rules.

The `track_commitment_outcome` tool resolves a saved commitment by exact name in the same chat. A plan is named explicitly or referred to as “this plan” when only one reviewed plan matches. Marking a commitment done after verified completion is an explicit finish condition. Oron saves its link atomically with the owner instruction and reply. When exactly one saved commitment matches a name quoted by the owner, the shared model selector receives that name as verified context, even after the original confirmation rolls out of recent history. The existing workflow advances through its own approvals and readbacks. Only the original plan's verified receipts can complete the follow-up. Until then, it remains open. A scheduled pass recovers a terminal update missed by the workflow runner. Commitment status reads the latest linked actions and can include the original provider receipts when requested in Telegram.

The same tool can bind a named commitment to a single reviewed Calendar event in that chat. The signed instruction and action link commit together. The action store checks the original payload, action approval, provider receipt and current source evidence. Telegram attempts to settle the private commitment after Calendar verifies the event, and the scheduled job retries if the immediate update is missed. There is no additional Calendar write or automatic approval. Existing multi-step links still use the workflow receipt checks.

The shared action outcome watch also discovers uncertain executions for saved direct commitment links. Discovery validates the current reviewed action, instruction, source lineage and privacy revision. It waits 15 minutes after execution starts and uses the same per-action key and lease as the Telegram approval path. Each tick admits at most four candidate links and checks at most four watches. The watch can recover for seven days from that execution. A link created from Telegram can carry its original pair for an outcome notice. The receipt can still be recovered after a pairing change, while delivery checks the original pair and quiet hours. The existing receipt adapters and approval and settlement transactions remain the source of authority.

A separate workflow receipt scope uses that same action key, age window and lease. Admission requires a committed human review, the live run’s conversation, plan hash, unique external step, approved payload and original provider execution ID. The watcher rechecks current source lineage before readback. The existing runner consumes the provider receipt and prepares only the next draft. Quiet hours defer Telegram delivery even if the draft is available on the web. A new Telegram run stores its signed origin pair for receipt and review delivery. Older runs and web-origin runs without a saved pair recover quietly.

The same direct settlement accepts an explicitly linked Gmail send. A provider contract specifies the draft selector and the receipt it can use. A Gmail link resolves the quoted original subject to one committed review in the same chat. Gmail readback matches the exact sender, recipient, subject and body in Sent. The same action identity, approved payload hash and evidence fences apply through the commitment update. A sent email proves that Gmail sent the approved message. A recipient reply or delivery has a separate lifecycle. The exact Sent link is available on request.

A direct Notion outcome uses the provider-inspected page title and the original same-chat review. The registry defines how to select and validate the saved review, either by its page title or by a unique case-sensitive opening span from the approved note. The existing link and settlement transactions pin the exact note and page through the action payload hash. The provider reads the paragraph by block ID after append. Reconciliation reads only, finds a unique exact execution marker and content match within the page limit, then reads that block independently. The receipt points directly to the block. Existing page-only receipts remain in action history.

The shared watch can discover an immediately verified web action from a current Telegram commitment instruction saved before the execution. It requires the exact effect proof and original pairing. Quiet hours defer the result. The scheduler and a manual Telegram check atomically share one action-keyed notice claim and a bounded terminal marker. Explicit recipient-reply and task-completion observations stay on their own verifier.

The reply strategy in `commitment-action-observers.ts` adds a metadata-only read of the original Sent identifier and its exact Gmail thread. The direct commitment contract remains the composition point for each outcome kind. The shared observer claims at most four due exact links per tick, checks only approved and verified sends, and moves unanswered or temporarily unavailable checks to the back of the queue for at least 30 minutes. Persist the reply message ID and connection fingerprint, without body text. Use a current connection and current chat provenance to serve evidence. The dispatcher and approval writer keep their existing responsibilities. A private Telegram reply notice rechecks the original pairing and quiet hours and is claimed before transport.

A Google Tasks strategy uses the same scheduler and completion transaction. Bind the owner’s explicit finish condition to one same-chat task review. After approved creation is verified, read the receipt ID from the resolved, approved list with the same Google connection and permission fingerprint. Accept completion only when the exact reviewed content and execution marker match, the task still exists and Google reports a valid completion timestamp. Save the proof ID and any exact provider link without copying task text. The observer registry owns the read, source link and notice for each result. The shared scheduler and approval controls need no provider-specific branches. Prior Gmail observations require no migration.

The existing owner Google connection accepts a Tasks-only incremental consent request from Settings or Action review. The OAuth state stores the current connection generation, client ID and a scoped account witness. Callback validation requires the same Google account, the existing scopes plus Tasks, and an offline refresh grant. A compare-and-set updates the Google token fields while preserving unrelated preferences. The same-account upgrade retains the connection generation. Approvals tied to the earlier scope fingerprint still need fresh review. The callback returns to Settings. Task creation and subsequent tracking require their existing separate approvals.

The owner’s typed Telegram request can open a Gmail invitation commitment. The shared turn router offers the tracked Gmail tool alongside ordinary chat, source search and calendar tools. It receives the last valid commitment’s title and status and chooses the operation. The transport contributes the linked owner channel and durable turn, and never calls the Gmail booking provider directly. The commitment service checks the owner’s unquoted authorization and retains one owner-bound record with the original turn, optional reminder, exact Gmail reference, linked action and verified outcome. Gmail invitation resolution, Calendar availability, duplicate prevention, exact approval and provider readback use the existing adapters and action store.

The action store accepts an optional application-level execution witness. For an invitation commitment, the witness requires the original source to still match and the linked commitment to remain active when execution is claimed. The scheduler reads the same action record and reconciles an uncertain result with a Calendar read. The scheduler cannot commit a draft or resend the Calendar write.

Gmail preflight can link Luma registration notices delivered in separate threads. A later approval must have aligned Gmail authentication, the same event link and exact title, and complete calendar attachment evidence. The pending notice also requires aligned authentication. The approval's attachment can supply the event link when the message includes a quoted note. Authenticated reminders and organizer announcements supply neither acceptance nor pending status. A newer explicit cancellation for the same exact event takes precedence over an older approval. Only the approved Gmail message can become the commitment's source.

An existing entry found by preflight is a verified outcome without a linked action. Status replies use that distinction to say the event was already on the calendar. They use the original Calendar and Gmail references for evidence.

WhatsApp-sourced meetings and the earlier invitation advisory use the same Calendar action store and one-use Telegram review callback. Replying with a time checks availability and creates a draft. It binds the exact payload to the private source revision and hash. The execution claim checks both and, for retained WhatsApp evidence, the connected account generation. Forgetting the retained message revokes the evidence even after the draft has discarded the message ciphertext. Owner-supplied text has its own source type and label. An exact Telegram approval also arms a private outcome watcher. The scheduled worker claims each due watch before calling the existing read-only action reconciliation path. The action record remains the authoritative receipt. A verified notice returns to the original linked Telegram pair.

## Scoped venue and provider turns

The workspace tool registry also covers existing-draft venue reviews and public searches during those reviews. The private venue selector receives a neutral operation description. The independent selector receives only the checked public question. The venue handler owns its draft revision, consent and candidate selection, and the separate search can only read public evidence. Neither selector can alter an event. The UK transport and grocery handler owns its input contract, keeps an expiring continuation marker in the conversation and verifies provider evidence using the original reply.

The turn router owns one additional selection when a result conflicts with the active Calendar task. The booking scope offers preparation and clarification. A standalone retry can choose only read or reply tools and receives no previous Calendar context. The agent retains the conversation anchor across a retry notice. Calendar parsing validates the exact owner title and keeps the previously supplied title on a time-only reply. Telegram uses the same registry for paired help, form and review commands. Signed review and the current paired identity continue to govern execution.

A quoted start-only request retains a typed event for an explicit title and end-time reply. The model selects booking, and the handler keeps the stored start time when the reply supplies an end. For a review already shown, the router can select a draft amendment. Its selector receives only the current request and confirmation that an unapproved draft is bound. The handler retains the other fields locally, checks Calendar availability before changing the interval, and advances the draft revision. A named draft cancellation requires the model to select cancellation, one exact title in the same conversation and the current draft revision. A provider write still requires approval of the revised review.

## Resume a cross-app plan in Telegram

For an explicit sequence of writes, the model can select the reviewed-workflow tool before single-action preparation. The validator requires every requested write in order and links each later write to its predecessor. An exact Calendar request supplies its own title, local interval and visibility through a request-backed step. This step can verify a shared am or pm in written or spoken time ranges within the same half-day. It preserves explicit private visibility when the request includes a “no-guests” modifier. Source-dependent Calendar requests keep the existing evidence extraction step.

The workflow checks the connected account's required action permissions before asking the planner for a graph. The runner owns verification of each approved action. A planner request for a separate verifier gets bounded feedback to use the action's existing provider readback.

A workflow-created draft stores its run ID. The action store enforces that the same run and step are active when it claims the exact approved write. The shared Telegram watch follows the saved action receipt and delegates readback to its provider adapter. A verified result advances the existing workflow under its own lease. Each subsequent write gets a fresh review in the original chat. The workflow and action stores remain authoritative for progress and receipts.

An interactive web execution records its surface inside the approval claim. Scheduled workflow receipt discovery uses that marker to find a verified web action for an exact Telegram-origin plan, even if the web response and draft preparation already finished. It uses the existing dependency and lineage checks and never rereads an already verified provider receipt. The same action-keyed watch retains a content-free completion marker until the execution falls out of discovery, including when a Telegram callback armed the watch before the web claim.

Source refresh tracks observation time separately from revision identity. The source store compares provider metadata without its retrieval time and fingerprints the ordered imported bodies, including text beyond the aggregate preview. Stable refreshes preserve the source revision and index. A real body or metadata change advances the revision, and revocation discards the stored fingerprint.

Gmail workflows can use a message-level source fence. Import stores a digest for each eligible message and an owner, selection, and connection grant alongside the current collection. The Gmail adapter supplies that proof only when every live result matches the current import exactly. Workflow resume and atomic approval, chat and receipt checks use the same predicate. Snapshot-only sources and Gmail results without a matching import retain their original revision fence. A resumed Gmail read fetches the saved message IDs in their original order.

A progress tool can recall a committed plan after intervening turns. Resolve the current owner and conversation, check the original response plus active evidence, then read the current action status and provider receipts. Reopen only its existing pending review. Commit the progress reply against the same plan, evidence and action revisions so an intervening cancellation or privacy change cannot save an outdated answer.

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

An Inbox edit reply leaves transport handling and uses the same paired Telegram selector as other typed prompts. Read only the exact prompt metadata before selection. If the model selects Inbox edit, the Inbox store applies the exact owner text to the saved revision and compares the prompt bytes, expiry and current pair in its write. The new approval card retains that pair. For independent questions, the registered chat handoff routes the original unforwarded text normally and retains the pending prompt. Only natural owner text can use that handoff.

## Workspace tool selection

The shared turn router also offers independently registered workspace tools for explicit requests in regular chat. Admission is a local check of the current request and fenced conversation. The model selects a capability or asks for clarification before the corresponding handler can start. Tool calls contain no destination, approval or record IDs. The handler uses the owner’s original text, source permissions and existing review and idempotency rules. The bounded cross-app planner and read-only specialists require selection before they reserve work. The model receipt is included in chat accounting.

Public watches use separate preparation and confirmation tools. The watch keeps its original proposal message, expiry and idempotency key across clarifications. Public evidence tools receive the current request without earlier private chat history. The private brief and source-count tools use counts, dates and Gmail scope from the original request. An explicitly approved connector read sends only its operation name to the router and validates its original arguments locally. Provider handoffs retain their earlier dispatch.

The model selects Calendar availability or booking. Availability uses the owner's original text for an exact time interval when it is complete, and the booking handler applies explicit optional-field omissions and requested private visibility before creating a review.

### Reviewed Luma signup and Gmail confirmation

The shared model selector offers a Luma signup operation for a private review, tracking request, status check or stop. The handler validates the literal public event link and owner intent. A handoff lets the owner check the ticket cost and submit on the official page. It can reuse an approved companion form from the same owner and exact chat when the URL, revision and fill grant agree. Nothing calls the organizer API or issues a provider write.

The private signup store commits the opt-in with the chat answer and retains the exact handoff, consent, privacy revision and Gmail connection. The scheduled worker claims up to three due registrations, reads authenticated Luma notices that arrived after the handoff, and requires an exact event path and complete matching calendar invite to qualify a confirmation. Pending, declined, and cancelled notices remain distinct. The observe-only Gmail adapter keeps no message bodies. A terminal proof gives the exact Gmail link on request and can queue a single private Telegram update outside quiet hours. Changing the original review, revoking access or changing the private pairing prevents stale delivery.

## Private decision watches

The private chat router admits the Gmail decision watch tool for an explicit review, confirm, status or stop request. The model selects the operation. The Site binds the literal message ID, decision-maker email and deadline to the review and authorizes the watch only through a committed owner turn. The watch uses the existing Gmail connection and the same private Telegram pairing shown during review.

The watch owns deadlines, leases and notice receipts. Its Gmail adapter owns exact message and thread lookups, sender validation and the existing Decisions API call. The signed scheduler invokes the watch without a client session. The brief reads a guarded projection of pending and overdue decisions. Classification reads only qualified current plaintext and produces a decision category. The saved proof points to the exact Gmail message.

## Review cancellation of a Calendar event

A signed text turn in the owner’s web chat or private Telegram chat can ask the model to select the Calendar cancellation review. The model sees a neutral operation description. The resolver uses the original title, local date and optional start time, limits the agenda read to that day on the primary calendar, and reads the single matching provider event again. It admits individually owned, non-recurring events with zero attendees. The stored draft keeps the approval’s exact event ID, title, interval and ETag, and its Google connection and chat lineage. Existing action confirmation and the registered provider operation own execution. The Calendar adapter checks the target again, deletes conditionally and verifies a cancelled record with the same event ID. The existing outcome watch handles uncertainty through readback.

`calendar-reservations.ts` owns the duplicate policy and reservation transition. The original booking receipt stays in history. A later verified cancellation on the same primary account lets an identical draft start a new review. The canonical event key still serializes competing creations. The approved replacement claims that reservation and uses its own provider ID. An exact Calendar duplicate or restoration can still stop the action at approval or execution. Claiming execution checks that the action still owns the reservation. An unattempted stale claim can be released, and an uncertain write keeps its ID for readback.

## Resume an owner grocery review

The shared web and Telegram chat router recognizes when an answer could belong to an open grocery review. In that case the scoped model selector receives the actual owner message and a hint saying whether the review is recent or earlier. It can choose the grocery tool or hand the message to ordinary chat. The grocery adapter still owns accepted packs, offer freshness, the read-only quote and the merchant link.

The conversation store holds the latest review marker and, if open, its existing ten-minute expiry and selection. An unrelated reply does not inherit this state. When a later grocery turn resumes it, use the newest marker in that owner's conversation and honor the conversation privacy fence. A result that closes the review also records a marker, so an older offer cannot reappear.

## Complete a commitment after a Calendar change

The shared outcome registry distinguishes an event creation, an update and a cancellation. The chat selector proposes the typed condition and a review title. The commitment service matches exactly one committed owner review in the same conversation, then binds its payload hash and provenance. Neither the model nor the link can approve or execute a Calendar write.

Updates finish only when the existing verified receipt matches the exact reviewed event and its requested fields. Cancellations finish only when Google returns the exact reviewed event ID as cancelled. After uncertain provider responses, the existing scheduler checks the saved action with a read. Commitment status keeps its proof. An update uses the verified event link. A cancellation uses the exact authenticated Oron receipt.

## Stop a reviewed workflow from Telegram or web chat

The owner’s explicit stop instruction admits a private workspace tool. The model sees only that operation. The server resolves the original text to one committed, current same-conversation reviewed plan. The durable chat write checks its review anchors and current run and action snapshots. A Telegram turn also checks its exact pairing. The same transaction saves the acknowledgement and revokes the plan lease. The pending provider action can no longer be approved or claimed. Provider work that was already attempted keeps its receipt and uncertainty state.

The scheduler can use verified results to prepare the next approval while quiet hours are active. The Telegram outcome watch stops operating on a cancelled plan, and quiet hours defer the status and approval card to the original current pair.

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

## Owner commitment inventory across private chats

The owner can list confirmed unfinished commitments across their private conversations. The inventory reader bounds each page, orders explicit deadlines first and stores short-lived positions against confirmed record IDs. A selected item uses its original conversation and the same outcome reader as named status. The read transaction rechecks the selected commitment, evidence and Telegram pairing. The page and its selection grant no write rights.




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

The provider verbs book, reserve, register, enrol, RSVP, sign up and tickets ask for the provider's outcome. They are a calendar request only with an explicit calendar destination ("to my calendar") in the same instruction; "Reserve the court and put it on my calendar" still asks for the booking. A verified calendar copy whose evidence is only uploaded files replies "Added to your calendar" (`actionStatusReply`); other verified calendar receipts keep "Booked". "Prepare calendar draft", "Cancel calendar draft" and "Calendar detail: ..." are code-owned commands of an active review: `ask` sends them to the review handler with no router call (typed owner turns only), and the handler still checks expiry, the original upload and the connection. A slot only on offer sets `bookingIntent: 'unresolved'` on the stored review. Only the latest correction "calendar copy" resolves it; a review stored without the field behaves as before.

`attachmentBookingIntent` in `attachment-calendar.ts` separates a calendar copy from a provider booking or registration. Beside an upload, a booking or registration request has no reviewed hand-off, so `ask` states that and asks intent before any routing; it never drafts a calendar copy in its place. The extraction also reports `offersBooking`: for "schedule this" beside a slot that is only on offer, the review asks copy or booking before a payload exists.

## Resume a linked approval from the commitment inventory

A private owner can reopen a linked pending action by its commitment number. The shared outcome reader resolves the exact direct action or the single waiting workflow step. The committed reply keeps the original confirmation, binding instruction, action ID and payload fingerprint. Telegram rechecks the receipt, same owner pairing and target before creating its existing one-use approval card. When tapped, the ordinary approval and execution claims also check the scoped commitment authority. The original provider action, duplicate guard and independent readback remain authoritative.

## Owner drafts from the selected Gmail body

A typed owner request with a direct message link can open one Gmail inline plain-text body and use the existing interpretation model to propose a literal task. The private workspace selector sees neither the link nor email. The extractor receives only the bounded unquoted text and mail direction. Attachments, forwarded parts, quoted replies and signatures never enter its input. The result has no tools other than reporting a candidate. The existing atomic commitment confirmation reopens the exact message and verifies its text digest against the review.

## Host composition (Sites production, Vercel preview candidate)

Status: **implemented** on `codex/oron-vercel-runtime`, **verified** with fixtures only. Sites is the only production host. Nothing here is deployed.

Application modules depend on five host contracts and never on a host:

| Contract | Sites composition | Vercel composition (`site/lib/host/vercel/composition.ts`) |
| --- | --- | --- |
| `cloudflare:workers` `env` | Platform bindings and private settings | A proxy exposing `DB`, `BUCKET` and the allow-listed `SITE_ORIGIN` only. Every other name, including every credential and signing secret, reads as absent |
| D1 (`DB`) | Sites D1 | In-memory SQLite (`node:sqlite`) behind the same `prepare`, `bind`, `first`, `all`, `run`, `raw`, `batch`, `exec` and `withSession` shapes. `batch` is one `BEGIN IMMEDIATE` transaction; `meta.changes` reports the statement's own changes |
| R2 (`BUCKET`) | Sites R2 | An in-memory object map with `put`, `get`, `head`, `delete` and `list` |
| Trusted account identity | Platform-injected `oai-authenticated-user-*` request headers | A header set built only from a verified signed preview session cookie. Request headers are never copied |
| Background work (`waitUntil`) | Worker `waitUntil` | Next.js `after` |
| Request-scoped connector binding | `ctx.props.CONNECTORS` bound by the Sites worker | None is supplied; calls report `binding_unavailable` |

The host is chosen at build time. `ORON_HOST=vercel` makes `next.config.ts` alias `cloudflare:workers` to the Vercel composition root; with it unset the config is empty and the Sites build (`vinext`) is unchanged. `lib/host/identity.ts` is the single identity seam: it uses the host's `trustedIdentityHeaders` and `accessRoute` when the composition exports them, and the request headers and a 404 otherwise.

Rules for the Vercel composition:

- Fixture storage exists only when `VERCEL_ENV` is `preview` and `ORON_VERCEL_STORAGE` is `synthetic-fixture`. In any other case `DB` and `BUCKET` are absent and the application answers with its existing unavailable errors. There is no network storage, no local file and no call to Sites.
- An identity is a HS256 token signed with `ORON_PREVIEW_IDENTITY_SECRET` (32 characters or more, read only inside the composition root), with the fixed issuer and audience, a subject under `vercel-preview-synthetic:`, an email under `oron-preview.invalid` and a lifetime of at most 12 hours. Anything else is no identity. The fixture owner is the pinned subject `vercel-preview-synthetic:owner`; ownership is never derived from an email, and no Sites owner or student ID can be expressed.
- The fixture database is per process and is lost on restart. It is not a store and must never hold real data.

The remaining path to a real preview and to cutover is gated in [vercel-runtime/MIGRATION.md](vercel-runtime/MIGRATION.md).

## Persistence adapters and migration rehearsal (not bound to any host)

Status: **implemented** on `codex/oron-vercel-persistence`, **verified offline** with synthetic data. No hosted database or object store has been used.

- `site/lib/host/persistence/libsql-d1.ts` implements the D1 contract over a `SqlPort` (a libSQL primary). `batch` is one write transaction, `meta.changes` is per statement and counts returned rows for a write with `RETURNING`, and `withSession` is the same primary.
- `site/lib/host/persistence/blob-r2.ts` implements the R2 methods Oron uses over a `BlobPort` (a private Blob store). Objects are private, keys are escaped reversibly, reads bypass the cache, pages are capped at 1000, and only `contentType` is kept.
- `site/lib/host/persistence/rehearsal.ts` exports a store to row and object manifests with SHA-256 digests, restores it under a lease into an empty target, and verifies it. A composition may bind a restored store only after `assertRestoreVerified` passes for the approved manifest digest.

Sites imports none of these modules. The Vercel composition binds the adapters only in the explicit `hosted-synthetic` mode described next; `synthetic-fixture` still serves the in-memory fixtures. Constraints, the choice and the gates are in [vercel-runtime/PERSISTENCE.md](vercel-runtime/PERSISTENCE.md).

### Hosted synthetic mode (wired, never run against a hosted store)

Status: **implemented**, **verified offline only**. No database or Blob store has been provisioned, and no credential exists.

| Setting | Meaning |
| --- | --- |
| `ORON_VERCEL_STORAGE=hosted-synthetic` with `VERCEL_ENV=preview` | selects the mode; any other value or environment is closed |
| `ORON_PERSISTENCE_DATABASE_URL` | `libsql://` or `https://` URL of a remote primary; no file, memory or replica URL, no credentials in the URL |
| `ORON_PERSISTENCE_DATABASE_TOKEN`, `ORON_PERSISTENCE_BLOB_TOKEN` | one token per store, read only in the composition root, never readable through `env` |
| `ORON_PERSISTENCE_MANIFEST_DIGEST` | the operator-approved manifest digest the store must hold a verified restore of |

- `lib/host/persistence/hosted.ts` reads the settings and builds the gated bindings. `lib/host/persistence/gate.ts` puts one check in front of every D1 statement, batch and `exec`, and every R2 call: a verified restore of exactly that digest, and a store whose owner and record owners all carry the synthetic prefix. A failed check throws and is retried on the next call.
- `lib/host/vercel/hosted-connect.ts` is the only module that opens a hosted store (`@libsql/client/web`, `@vercel/blob`).
- Incomplete settings leave `DB` and `BUCKET` absent. An unreachable or unverified store is an error. Neither case selects the fixture, Sites or a file. Identity is unchanged: the signed synthetic preview session only.
- `lib/host/persistence/store-error.ts` turns a driver `TypeError` or `RangeError` into a plain error, so the application reports a failure instead of a bad request carrying driver text.
- Operator path: `npm run persistence -- synthetic-export | restore | status` (`scripts/persistence-cli.ts`, `lib/host/persistence/workflow.ts`). The durable archive is one operator-chosen directory (`file-archive.ts`), which no host composition imports. The CLI has no source other than an invented data set, refuses production, and requires `ORON_PERSISTENCE_SCOPE=hosted-synthetic`.

### Pair binding (database and object store)

A verified restore is a pair. Each restore record carries a `pair` identity chosen at the first claim and kept across lease takeovers. `restoreSnapshot` claims the database (the restore record), then claims the object store by creating the marker `{ version, manifest, epoch, pair }` at `.oron-migration/restore-pair.json` with the store's own create-if-absent write, before any application row or object. Whatever that write reports, the marker then in the store decides: this restore's own means claimed (including a lost response); another, or an unreadable one, is `pair_mismatch` and nothing is written. Claimed is not certified: `verifyRestore` confirms the claim and never writes the marker, then runs the expiry-fenced certifying statement. `assertRestoreVerified({ db, bucket }, digest)` is the single check used by the runtime gate, `hostedStatus` and the CLI.

Conditional primitive per adapter, requested through the R2 contract as `put(key, body, { onlyIf: { etagDoesNotMatch: "*" } })`:

| Store | Primitive | Evidence |
| --- | --- | --- |
| Blob adapter | `put` with `allowOverwrite: false`; a refusal rejects (the SDK does not name it) | fake port only; hosted behaviour unverified |
| Preview fixture R2 | check and write with no await between; refusal returns `null` | verified in process |
| Cloudflare R2 | native `onlyIf`; refusal returns `null` | not exercised by this branch |

Both adapters reject every other condition instead of ignoring it. A store whose `put` ignores `onlyIf` cannot be detected by the caller and must not be used as a restore target.

- The prefix `.oron-migration/` is reserved: it is skipped by export, by the empty-target check and by verification, and the gated bucket refuses the application any read, write, delete or listing of it. The restore record stays under `migration:` in `keys`, which is also outside the export.
- An object store that already carries a marker is never restored into by another database (`target_not_empty` for a fresh database, `pair_mismatch` for a resumed one), and a marker is never overwritten.
- Failure order: a claim without certification is closed and is completed by a rerun that keeps the same marker; certification without the claim cannot happen. No code path deletes or replaces a marker; removing one is an operator action.

## Request size seam (chat attachments on a host with a smaller body cap)

Status: **implemented** on `codex/oron-vercel-attachments`, **verified locally** with fixtures. Sites is unchanged. Nothing is deployed.

| Contract | Sites | Vercel |
|---|---|---|
| Chat attachment transport (`site/lib/host/request-limits.ts`) | `multipart`: one request to `/api/chat` | `staged`: one request per file to `/api/chat-uploads`, then `send` |
| Who decides | the composition root (`HOST_KIND`), never a request value | same |
| Limits | 5 files, 4 MiB each, 6 MiB combined (`lib/oron/attachment-types.ts`) | the same constants, checked at open, at send and by the chat handler |

Module boundaries: `lib/oron/chat-upload-staging.ts` owns staging records (`records.kind = 'chat-upload-staging'`) and objects (`chat-upload-staging/{owner}/{reference}/`) through the existing `db()` and `BUCKET` ports. `app/api/chat-uploads/[[...path]]/route.ts` owns HTTP and depends on the chat route only through its exported `POST` handler, which it calls with the rebuilt multipart request. The chat handler, `auth.ts`, `attachments.ts` and the host composition do not know staging exists. The full contract is in [vercel-runtime/ATTACHMENTS.md](vercel-runtime/ATTACHMENTS.md).

## Response size seam and the inbox image event (hosts with a 4.5 MB body cap)

`lib/host/response-stream.ts` is the response-side twin of `lib/host/request-limits.ts`: it reads the host kind from the composition root and sends a finished download as a stream of bounded chunks on the Vercel host, unchanged on Sites. `app/api/export/route.ts` and `app/api/wiki/export/route.ts` use it around the existing handler, which they call in process. `app/api/service/inbox/image-event/route.ts` accepts one inbox event with its image as raw multipart bytes, rebuilds the JSON event and calls the existing `events` handler in process, under `fencedApi`. None of the three owns policy, storage or identity: each is transport only. Caller authentication for the inbox bridge is per host: the Sites edge bearer plus `serviceOwner()` on Sites, and on the Vercel host only `lib/host/vercel/inbox-ingress.ts`, a default-off HMAC ingress for inbox operations with an explicitly configured owner that must equal the store's owner, one configured HTTPS origin compared with the routed `Host`, a proof bound to that origin, path, operation and body, a one-use nonce claimed inside the write admission, and a receipt on every answer. `app/api/service/inbox/[...operation]/route.ts` selects between them by host kind, so the private-Site flags cannot open the inbox on Vercel. The Telegram webhook follows the same split: `app/api/telegram/webhook/route.ts` hands to the existing handler on Sites (behind the relay Site), and on the Vercel host runs `lib/host/vercel/telegram-ingress.ts`, the relay's checks in process (default off, canonical origin, secret, 150,000 byte JSON bound) ahead of the write admission and the shared `acceptTelegramUpdate`. Contract and cutover: `docs/vercel-runtime/WEBHOOKS.md`. Contract and evidence: [docs/vercel-runtime/ATTACHMENTS.md](vercel-runtime/ATTACHMENTS.md).

## Cutover write freeze (synthetic, off by default)

Intended use: stop every writer on the source, prove it has stopped, then export. Implemented and verified on fixture stores only. Nothing here runs unless `ORON_CUTOVER_FENCE` is exactly `synthetic`; with it absent, `db()`, `runtime()`, the route exports and `handOff` return what they were given.

**Contract** (`site/lib/host/cutover/`)

| Module | Owns |
| --- | --- |
| `admission.ts` | The durable records and their state machine. No host, no environment. |
| `fence.ts` | Storage bindings that require an admission to write, and the request scope. |
| `runtime.ts` | Binding the fence to the host: `hostDatabase`, `hostEnvironment`, the outbound `fetch` wrapper, `fencedApi`, `fencedMcp`, `handOff`, `retainStarted`. |

**Records**, all in `keys` under `migration:` (outside the application namespace and the export):

- `migration:admission:<id>`: one row per admitted writer, with its instance and kind. No expiry, no heartbeat.
- `migration:freeze`: `{ epoch, status: draining | drained | failed, deadline, digest }` plus the operator's token.
- `migration:freeze-epoch`: the last epoch used. Each freeze takes the next one in the same batch that creates it.

**Fencing.** Admission is one statement: `INSERT ... SELECT ... WHERE NOT EXISTS (freeze row)`. The freeze is one insert into the same table. The database serialises them, so a writer is either a row the drain can see or is refused. This holds for any number of host instances on one database.

**Where the fence sits.** At two boundaries, not per route.

- *Storage.* `db()` and `runtime().BUCKET` in `lib/oron/store.ts` are the only places the application reaches storage (a test asserts this), and with the fence on both return fenced bindings: a single plain `SELECT`, `get`, `head` and `list` pass; every other statement, any batch containing one, `exec`, `put` and `delete` first require an admission.
- *Outbound.* Providers are called through the global `fetch` across the application. The first time the fence is found on, `runtime.ts` wraps it once: a request with any method but `GET` or `HEAD` is dispatched only after an admission is held; reads pass. The wrapper consults the fence on every call and passes straight through when it is off.

- *Storage transport.* A storage client that speaks HTTP sends every statement as a POST, reads included (libSQL: `POST /v2/pipeline`). The host hands such a client its own transport at construction (`lib/host/cutover/transport.ts`, imported only by `lib/host/vercel/hosted-connect.ts`; a test asserts this), so it never resolves the wrapped global `fetch`. What may be written is still decided by the storage fence in front of the client. The Blob SDK bundles its own transport and does not use the global `fetch`.

A route is therefore open during a freeze exactly when it neither writes storage nor sends a mutating request, whatever its own method. Both fences take the admission before the write or dispatch happens.

**Request scope.** `fencedApi` and `fencedMcp` run the handler in an `AsyncLocalStorage` scope. The first storage write or mutating dispatch takes one admission for the whole request, so a provider call and the receipt written after it sit under the same admission and the drain cannot complete between them. It is released when the handler returns (for an event stream, when the body ends). If anything in the scope was refused, even something the handler caught, the answer is replaced by 503 with `Retry-After: 30`, so a request that could not act never reports success. Authentication is the handler's own and runs first: an unauthenticated scheduler or Telegram call is still 401, and an authenticated one is refused at its first write, which is the scheduler nonce or the Telegram update insert, before any lock or update is consumed.

**Entrypoints wired.** The API route and the MCP route (their exports), and on Sites the Worker entry `build/sites-worker.ts`, which answers `/api/telegram/webhook` itself without reaching the API route.

**Background work.** A `waitUntil` call site passes `handOff(() => work())`. It adds a holder to the scope synchronously, before the request returns, takes the admission, and only then calls the factory; a refused admission rejects without calling it, so handed-off work never starts during a freeze. The row is marked `background` and released when the work settles. With no open scope the work gets a scope of its own. One interface can only pass a promise that is already running (the Telegram update context, used by the agent's post-answer work); it goes through `retainStarted`, which retains and admits it the same way, and whatever it did before that admission is bounded by the two fences above.

**Provider callbacks.** A `GET .../callback` is admitted before the handler runs. During a freeze it gets 503 with no `Retry-After` and a page asking the user to start again: no provider code is spent and the pending state is not consumed. Nothing retries a provider redirect, and none is promised. After a thaw the pending state follows its existing rules unchanged (Google: ten minutes from start, single use).

**Drain.** `awaitDrain` polls the admission rows. Zero rows: it records the source digest and marks the freeze `drained`. Deadline reached with rows left: it marks the freeze `failed`; the source stays frozen and no row is removed. A process that crashed holding an admission is never assumed stopped; only `removeAdmission` with an operator's attestation removes its row. `confirmQuiescent` proves, at the moment of the call, the epoch, the drained status, zero admissions and an unchanged digest.

**Control.** No route starts, ends or reports a freeze. The controls are library functions and the private CLI (`freeze`, `freeze-status`, `thaw`, `release-admission`), which reaches the hosted synthetic store only.

**Limits.** The outbound fence is the global `fetch`: a reference to `fetch` captured before the fence is first found on, or egress that is not `fetch`, is outside it (none exists in the application today). A provider call made with `GET` that changes something at the provider would pass, and a provider read sent as `POST` is refused (MCP `oron_status` reads Telegram webhook status that way and answers 503 during a freeze). A page that writes while rendering shows an error during a freeze rather than a 503. A write through a raw binding bypasses the fence; `confirmQuiescent` detects the resulting change.

## Vercel Queue wake-up candidate (not live)

Intended replacement for the Railway wake-up sender; implemented and fixture-verified, not deployed. `site/lib/host/scheduler/contract.ts` holds the ports: `SchedulerSql` (single statements on `keys`, judged by `meta.changes`), `WakePublisher` (one delayed message; a rejection means "unknown, publish again") and the message `{v, kind?, generation, seq, dueAt, token}`. `engine.ts` owns every decision. The control row is the only commit point: `start` (never started, stopped, or a restart by the owner), `promote` (moves an active chain to this deployment from a named generation) and `stop` are each one compare-and-swap against the exact value observed, with no re-read. Chain rows are keyed by generation and rebuilt from the control row; each chain write and each lane admission is one statement fenced on the exact control value the caller read. `handle` claims a sequence number and records the successor in the same write, publishes it, then admits each due lane under its own lease. A watchdog chain and the pacemaker repair each other, and `recover` repairs only the chain of the deployment the control row names; it never starts, restarts or moves it. `sender.ts` signs with the Site's `signSchedulerRequest` and sends only to the exact configured origin with redirects refused. `vercel-queue.ts` is the only module that imports the queue SDK and is loaded lazily. `http.ts` is the composition root for three entries that answer 404 unless switched on: the queue consumer, a signed admin entry (`start`, `promote/<deployment>/<generation>`, `stop`, `repair`, `recover`, `health`) and the repair-only cron sweep. `start` and `promote` also require the request to be addressed to the production host, and a promotion to have reached the deployment it names. Receivers and the Railway service are unchanged.

## Vercel production composition (review branch, fixture-verified only)

Contract: [vercel-runtime/PRODUCTION.md](vercel-runtime/PRODUCTION.md). A third composition root, `site/lib/host/vercel/production-composition.ts`, selected at build by `ORON_HOST_MODE=production`, binds `site/lib/host/production/host.ts` to the process environment and the hosted store connector. It is closed unless the deployment, host name, owner, store pair, approved export, sign-in and link settings all check out, and it exposes only an explicit list of existing setting names.

Optional composition exports extend the host contract; a host that exports neither (Sites, the preview roots) behaves as before:

- `applicationDatabase(binding)`: a write condition placed under the cutover fence. `lib/host/cutover/runtime.ts` `applicationDatabase` applies it and `lib/oron/store.ts` `db()` uses that. The production host uses it to refuse application writes unless the store's durable `migration:activation` record is `active` for the configured export.
- `outboundCondition(input, init)`: checked by the cutover fence after the admission is held and before a mutating outbound request is dispatched (`cutover/fence.ts` `outbound`). The production host uses it to refuse application provider mutations unless the store is active, allowing only its own sign-in code exchange.
- `prepareRequest()`: run by `fencedApi` and `fencedMcp` before the handler. The production host reads the activation record there so provider settings close as soon as a store is deactivated.
- `signedLaneOwner()`: the owner for the two HMAC-signed scheduler lanes, reached through `lib/host/service-owner.ts` only after the exact-path signature check. `serviceOwner()` and the Sites service flags are not consulted on a host that exports it, and remain the only path for `/api/service/*` and the `/mcp` service fallback, which such a host therefore leaves closed.


## Cancel a verified private student Calendar event

Start from an upcoming, private timed event created directly in Oron. A review freezes the exact provider ETag and presents the original title and time. Check the private marker, Google organizer, event shape and current account before and after the explicit Google authorization. The exact approval spends its stored OAuth write token once. A fresh provider read and record revision fence the conditional delete. A cancelled state requires a matching Google tombstone. An unresolved state can read the original event again. Discard before dispatch restores the prior verified record. [Student Calendar state](../site/lib/oron/student-google-event.ts) · [Exact Google transport](../site/lib/oron/student-google-event-move.ts)
