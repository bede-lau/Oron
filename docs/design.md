# Design: lifecycles, limits and verification

Updated 28 November 2026. Stable contracts are in [architecture.md](architecture.md). Reasons are in [decisions.md](decisions.md). Status words are **intended**, **implemented** and **verified**.

## Draft a commitment from a selected Gmail message

Verify the selected message and both Gmail connections → choose Draft private commitment → inspect and edit the proposed fields → review the exact commitment → approve a private Your day save. A complete literal detail can prefill a field. A missing date or time, an unresolved person or a competing date stays open for review. Show the sender alongside the message subject. A current proof comes from the explicitly selected message body. Quote text and email instructions have no authority over a save. An expired proof, a different message body or a changed connection requires reopening the selected message. A dropped save response permits retrying the same approval. The save uses the existing private commitment lifecycle and stores only the reviewed fields and opaque Gmail origin.

| Component | Contract and check |
| --- | --- |
| Selected Gmail body | The commitment proof and the calendar proof have separate purposes. Validate the current message, exact consent, content digest and student scope. Verify another signed student and a changed or disconnected source. |
| Signed Gmail source verifier | A product supplies its captured signing purpose and eligible student flag. Preserve the capability and grant checks before opening or rereading, and recheck them after a provider result. Verify wrong purpose, wrong scope, malformed claims, expiry and zero fetches before verification in the signed-claim regression. Compiled Gmail-to-Calendar and commitment fixtures verify both consumers, including stale source and separate Calendar approval. |
| Draft editor | Existing commitment fields remain editable. Check literal people, an unmatched sender name, missing schedule details, and no save before review. |
| Private commitment | Approve one exact goal and provenance. Recover the same save after a lost response. Verify structured fields and zero model, Telegram or provider writes. |

## Watch one club’s upcoming matches

Select the exact club and cadence → review the source and private destination → confirm → establish a silent first baseline. A verified change to an exact match ID can add an update. A queued update waits through quiet hours, rechecks the fixture and then sends once through the approved private destination. A past or missing kickoff closes that alert. The next matchweek can become visible without an alert for fixtures already published before Oron started tracking that round.

| Component | Contract and stable behavior | Verification |
| --- | --- | --- |
| OpenLigaDB observer | Each watch chooses the fixture or results strategy. Both use the same exact roster, fixed read paths and source guards. The fixture observer owns the marker cache and schedule baseline. | Compare current and next fixtures with the public source. Check a moved kickoff, a missing row, rollover and the existing score observer. |
| Workspace and Telegram review | The existing review seals one source, club, cadence and destination. Fixture watches offer six or twenty-four hours. | Check peer isolation, rejection of another cadence, visible schedule evidence and existing result-watch setup. |
| Unattended delivery | The existing scheduler checks consent and transport. Fixture updates carry one exact kickoff and are eligible only while that kickoff remains current and in the future. | Verify suppressed stale quiet-hour updates, one qualifying alert and a repeated check that sends nothing. |

## Withdraw a shared availability window

Choose an exact window from your current availability → see its effect on the current plan → withdraw at the board revision. If the revision changed, reload the board and choose again. If the current plan still fits, its votes and ID continue. If it loses coverage, send the withdrawal through the existing opted-in notice flow.

## Deliver a queued group plan notice

Queue a notice for the exact opted-in recipient → defer during quiet hours or claim at the next eligible wake → recheck the plan, recipient and consent → send once or cancel. An expired, withdrawn or replaced plan cancels its pending proposal, time-change and response alerts. A withdrawal update still uses the existing membership and consent gates. A terminal delivery result remains available on the board.

## Save a private subscription renewal reminder

Choose one forecasted date → set a London reminder time → review the amount and date → confirm in the private workspace. An edited or stopped subscription invalidates a pending review. If a reminder already exists for this renewal, return its saved time. Stopping the forecast leaves the confirmed snapshot available in the workspace.

## Review reflections for a growth goal

Choose a saved goal → read its available dated entries, newest first → open one original reflection or clear the selection. The filter uses the current signed student's journal view. It stays private and works without weekly-report consent. Editing a reflection or pausing the journal clears the current selection.

## Review a pasted commitment

Open the note box → paste one note → explicitly extract an editable commitment → complete the required fields → review → save. Opening, typing or cancelling before extraction performs no request. A current draft must be resolved before opening another. A stale or failed review keeps the unsaved text available for correction.

## Reschedule a test appointment

Select a verified booking → choose an available time → review old and new details → confirm once → verify the existing receipt. During uncertainty the student can check the receipt again. A changed or expired review keeps the current booking visible. A verified update shows the new time and frees the old slot.

## Check live Tube arrivals

Enter a station name → search → choose an exact station → display current predictions, no predictions or a source error. Refresh uses only the selected station ticket while it remains current. Editing the search clears the old result. Each prediction displays its TfL time and the view shows when Oron checked. The action performs no scheduled reads.

## Review an event from a public link

Choose Public event link → enter the listing and display time zone → check the listing → review the timestamped snapshot → download the calendar file or open the separate Google approval. Changing the source replaces the capture review. An unavailable listing leaves the student at the link form so they can correct or retry it.

## Reviewed capture to Google Calendar

Complete source review → open a separate Google event review → approve the same account → create once → check the exact event. Discarding or replacing the source before the write invalidates the review. A later source change cannot erase an unresolved provider result. The student can still download the calendar file.

## Support after a missed study step

Choose a support action → see a tone-appropriate response → close it or choose an explicit goal revision. Opening support makes no server request. A different goal version ends the current support view. Editing the next step uses the same review and save as a scheduled goal change.

## Student subscription forecast lifecycle

Add, edit or stop → review exact schedule → confirm → update one private schedule. Changing the ledger period selects a month for the upcoming forecast. A bill that falls past the end of a shorter month moves to that month's last day. The following occurrence starts from the original billing day again. Stop removes future projections while keeping the stopped schedule in Oron.

Read the selected month's due occurrences → offer review for an unrecorded row or show its current linked ledger entry. Confirming one occurrence keeps its own receipt across reloads and retries. Correcting the ledger changes the visible linked fields. The forecast keeps the scheduled amount separate.

## Telegram watch alert and reply

Successful alert → a directly typed native reply → verify the current receipt → one watch state transition. A pause clears queued alert delivery. Snooze and resume reuse the existing fresh-baseline rules. Stop keeps the watch record and ends its schedule. Forwarded replies and messages from another chat, bot, or student cannot select a watch.

For Google News, choose public search terms and review the source in the workspace or send a direct private watch request. Confirm the exact pending review before tracking starts. A new dated item can alert after the silent baseline. The notification links to the Google News result and can identify its reported publisher.

| Component | Contract | Evidence |
| --- | --- | --- |
| Telegram ingress | Existing webhook identity and update receipt. Route explicit watch commands to the watch boundary. | Signed tests exercise watch and goal routing, replay and cross-chat refusal. |
| Watch state and scheduler | Existing mutations with a receipt and current binding check for Telegram. | Signed timer fixture checks that pausing one watch leaves the other student's next alert eligible. |

## Journal next-step reminder lifecycle

Select a saved next step → review an editable title and exact time → approve → one private reminder. Changes to consent or the source entry invalidate the pending review. A successful save creates a separate workspace copy that the student can dismiss. A retry returns the exact save result.

## Journal consent lifecycle

Read current preferences → choose enable, pause or toggle the overview → write against the reviewed revision → render the refreshed view. An uncertain or changed revision hides the old controls and overview. The next signed read restores the appropriate controls and retained entries. A report read spanning a consent change returns no overview for that read.

## Journal clear lifecycle

Open a review → read the scoped count and export if desired → confirm the same review → pause the journal and clear the reviewed entries → see the receipt. The user can cancel before confirmation. A changed entry or consent requires a fresh review. A lost reply can recover the same receipt. A separately saved growth reminder remains visible in Your day.

| Transition | Expected outcome | Verification |
| --- | --- | --- |
| Existing pause | Keep saved entries and disable reports. | Signed journal consent and browser export fixtures. |
| Review or cancel | Read the exact entry set, display its count, and leave saved rows intact. | Signed route and browser review. |
| Confirm | Clear only the reviewed journal and turn reports off. Return a timestamp and completion state. | Signed peer, changed entry and consent cases. Compiled Worker verifies the atomic result and independently saved reminder. |
| Interrupted confirmation | Recover the same receipt on an exact retry. | Browser lost response and compiled concurrent confirmation. |
| Resume | Reject an editor from the old journal and accept an entry after a fresh read. Replaying the old clear receipt leaves the new entry available. | Signed fences and compiled recovery. |

## Official venue reminder lifecycle

Read current listings → select an exact event → choose a reminder time → review → confirm. The venue reader treats the published start as a calendar time that may mean doors. Moved, omitted and cancelled listings require a fresh choice before saving. After a saved response is lost, retry that review to recover its receipt. Travel planning opens TfL's official planner.

## Google Calendar day in private Telegram lifecycle

Direct day request → expiring consent → one claimed read → private reply. An approved date expires when the local day changes. An unavailable or changed connection leaves the details withheld and the workspace brief still available. A partial result has its own coverage message.

| Component | Contract | Evidence |
| --- | --- | --- |
| Request and consent | Explicit Google intent, exact day and current private chat. Only the linked student can claim the current code. | Signed tests exercise replay, forwarded and cross-student confirmation, expiry and cancellation. |
| Read and reply | Exact read-only Google version and local date. Project titles and times with output bounds and recheck before sending. | Synthetic Google and Telegram fixtures verify two independent students, partial output, an in-flight disconnect and no event content persistence. |

## Shared task ownership lifecycle

Unassigned → offered → accepted → completed. An offer can be declined or withdrawn. A joined assignee may also return their open task to unassigned while remaining in the group. The group revision resolves a race between release and completion. The plan and notice lifecycle use their existing rules.

## Student public source discovery lifecycle

Type a public topic → submit → cited search leads → choose a supported page → existing review → explicit watch save. Search runs with an expiring per-student claim and a shared allowance. Access is checked before the provider call and before disclosing results. An unavailable search or a rejected lead leaves the student able to paste a known supported address. Search can open a public result link. Only the existing page policy can offer it as a watch source.

| Component | Boundary | Verification |
| --- | --- | --- |
| Signed search action | Current student grant, explicit public input, quotas and short-lived lease. The existing web search adapter owns provider requests. | Signed route tests exercise scope, consent, rate, loss of access and provider failure. |
| Source leads | Project cited, provider-listed safe links. Clean recognized tracking parameters and use exact page eligibility. | Compiled Worker fixture checks tracking deduplication, unsupported link handling, private and unlisted references, and no automatic target fetch. |
| Watch handoff | The source choice fills the existing review form. Approval and saving remain separate user actions. | Signed Chromium and compiled Worker checks exercise the handoff and independent student access. |

## Recurring topic watch lifecycle

Public topic → exact review of cadence and destination → confirmed due watch → claimed search → silent baseline or cited change. Partial and empty results preserve the last baseline. A cited change can enter the existing quiet-hours and delivery receipt lifecycle. Pause, stop, revocation and expiry guard both the search result and its alert. The dedicated wake-up returns aggregate counts and can retry after an interrupted claim expires.

The private Telegram command proposes the same exact topic and optional cutoff. The student can confirm or cancel using the current review code. The scope and linked chat are checked again on confirmation. The help reply includes the command for enrolled students with topic watches available.

| Component | Boundary | Verification |
| --- | --- | --- |
| Student topic review | Exact public query, normal watch scope and verified private Telegram opt-in. | Signed Chromium verifies review prior to save, watch creation, isolation and clearing consent for the next watch. |
| Railway topic timer | Separate signed path, timeout, overlap guard and backoff. | Service tests hold the topic request and verify ordinary ticks and shutdown. |
| Topic observation and delivery | Search evidence qualifies exact requested terms. An incomplete or empty observation keeps the prior baseline. A revision-fenced receipt binds private delivery. | Two signed students establish silent baselines. A later cited change reaches each simulated chat once and repeated reads stay silent. |

## Manual budget period lifecycle

All entries → chosen calendar month → screen-only comparison in one currency. A month is available without entries, so the user can compare their own limit and planned set-aside. A reviewed entry saved into that month updates its totals. Changing month or currency starts a fresh comparison. The two-student browser case exercises an upcoming month, exact reviewed entries, mixed currencies and isolation.

## Provider-side Inbox search lifecycle

| Stage | Behavior and verification |
|---|---|
| Ready | Offer Google search with a matching content grant. The recent-header and exact-subject tools retain their narrower scope. |
| Search | Send the exact typed query to Gmail on submit. Fixed Inbox filtering and a bounded list limit apply across queries. |
| Verify and show | Recheck candidate headers under the metadata grant. Hide archived, spam or trash results and show check time and omissions. Gmail supplied the matches. |
| Load more | Accept a short-lived cursor bound to the student, query and both grants. Recheck results on the next page and avoid duplicate display. The mailbox can change while paging. |
| Change or disconnect | Ignore earlier requests or cursors after a changed query, selection or grant. |

The feature sends no message text to a model and stores no search query or results. A result can enter the existing manual draft or body selection flow. Use signed fixture and compiled checks for exact query, two accounts, paging, redirects, stale grants and expired or transferred cursors.

## Selected Inbox message summary lifecycle

| Stage | Behavior and verification |
|---|---|
| Display | The specific message is read with its own consent. A configured summary feature can return a sealed proof of the exact text and header. This stage makes zero model calls. |
| Request | The student gives distinct consent to send that message text for a summary. Recheck both grants, selection and full message against the proof. Reject changed or expired evidence before sending. |
| Generate | Send only plain text to the configured Responses model. Treat it as untrusted email content. Limit time, size and cost. Disable response storage and request no tools. |
| Return or refuse | Revalidate the exact text and authorization. Return an ephemeral summary and source-check time only on success. Discard a result if the message or grant changed. |
| Close or revoke | Abort a pending browser request and clear visible source and summary. Keep no durable message or summary record. |

The existing read path owns all Gmail transport. Verify direct model mock and signed UI with independent student accounts, a changed body before and during generation, model errors and revocation. Production verification must cover both Google content consent and the configured model transport.

## Selected Inbox message content lifecycle

| Stage | Behavior and verification |
|---|---|
| Header read | Return bounded metadata and an opaque content selection for enrolled students. No body request is made. |
| Separate consent | Explain the mailbox-wide read permission. Approve the current Google identity explicitly. The existing metadata grant stays separate. |
| Read selected message | Verify exact selection, header and the two current grants. Request one message from the matching Gmail account. |
| Display or refuse | Decode valid inline plain text under the reader's bounds. Render it literally, identify the selected message and check time, or report an unavailable or unsupported source. |
| Close or revoke | Remove the shown body and ignore a delayed result. The app keeps no body record, attachment or model transcript. |

Gmail supplies a structured MIME tree. The selected reader can enforce limits and admit inline text from that tree. PostalMime and MailParser target raw RFC822 and were considered for a future broader parser. [PostalMime](https://github.com/postalsys/postal-mime) · [MailParser](https://github.com/nodemailer/mailparser)

## Assisted Inbox draft lifecycle

| Stage | Behavior and verification |
|---|---|
| Request | The student enters instructions and can paste an excerpt. Explicit consent releases only this text to the configured model. The signed route requires a current purpose-bound Inbox selection. |
| Generate | One call to the configured OpenAI Responses model has bounded inputs, output, time and cost. The provider request disables response storage and includes no Gmail metadata or tools. |
| Suggest | A checked, plain-text reply appears alongside the student's current editor. A changed source or grant, cancellation and malformed outputs clear or suppress the result. |
| Use or cancel | Accepting the suggestion puts it into the editable draft. Cancelling leaves the student's text intact. Neither action saves it. |
| Review and save | The existing draft route handles exact review, correction, cancellation and encrypted storage. |

The Inbox UI and API compose the new suggestion path. The Gmail adapter and exact save path keep their existing contracts. Signed route, Workerd and Chromium checks cover consent, independent students, a changed grant, output failure and retention of the previously saved draft.

## Calendar-aware day lifecycle

| Stage | Behavior and verification |
|---|---|
| Workspace brief | Display local reminders, study goals and imported events immediately. A signed local-only request makes zero live Calendar reads. |
| Request with Calendar | Accept an explicit Today or Tomorrow, valid time zone and optional expected date. Reject a superseded date before provider access. Reuse the current student's enrolled read grant. |
| Checked | Show verified event titles and times in the timeline. Identify Google as the source and show when the read finished. Label an incomplete provider page and allow a deliberate refresh. |
| Unavailable or disconnected | Clear live Calendar evidence and preserve the workspace agenda. A disconnect during the read fences the delayed result. |
| Selection or visibility change | Discard earlier responses on date or time-zone changes and recheck the connection on wake. |

The existing provider still owns exact OAuth consent, safe transport and field filtering. The new route composes rather than changes its capability. Review the two-identity compiled fixture and browser flow for scope isolation, partial results, stale dates and disconnects.

## Student Inbox reply lifecycle

| Stage | Visible behavior | Server contract |
|---|---|---|
| Open | Show the blank reply editor or the last saved text for this Inbox item. | Validate the signed student, exact current Gmail connection and the selected live header. The editor starts with the selected student's own stored state. |
| Review | Freeze the exact plain text. Display the sender and subject as source evidence. | Seal the text and selection in a short-lived browser approval. Store only the current review revision in D1. A later review in the same workspace supersedes it. |
| Edit or cancel review | Return to the editor with the text, or close the editor and keep the last saved text. | Retire the pending review under its exact revision. If the same revision already saved, return that verified result. |
| Save or retry | Show the saved text after confirmation. A lost confirmation response can be retried. | Recheck source and consent, then atomically match the review and prior revision. Store the text only now as an encrypted private record. The 200-source limit applies to saved drafts, and students can edit their existing drafts. |
| Copy | Copy text to the local clipboard after the student requests it. | Copying uses the browser clipboard. |

The signed route is the composition point for this draft handler. The Gmail verifier exposes a purpose-bound selection and a stable encrypted-storage key input. Existing Inbox reads and optional study follow-ups keep their separate authorization and review flows. Test the route and saved record in Workerd with two Gmail-only accounts, a changed or archived source, cross-account selection and simultaneous confirmation. Test the editor in Chromium with cancellation, stale responses and a lost acknowledgement.

## Commitment deadline and follow-up

Capture → clarify → exact review → unfinished commitment → corrected, completed, dismissed or forgotten. Each time has its own date, clock and named zone. An explicit no-follow-up choice places the commitment in the unfinished list while leaving the reminder queue empty. Older records and omission from an older review client preserve combined timing where it already exists. Editing the deadline keeps an independent follow-up. Moving the reminder keeps the deadline. The saved projection reports each time and uses the deadline to label an overdue commitment.

| Component | Contract | Verification |
| --- | --- | --- |
| Capture and lifecycle APIs | New exact review or edit records both decisions. Older edits to already-separated commitments preserve the independent reminder unless explicitly changed. | Signed and compiled fixture cases for parsed timing, revision fences, completion, legacy compatibility and no-reminder choice. |
| Student workspace | Display and edit each time independently. A deadline-only task stays accessible. | Two signed Chromium sessions exercise review, edits and isolation. |
| Existing queue and consent | Follow-up occurrence is private. A completed commitment or explicit no-follow-up has no due occurrence. | Compiled Worker checks exact date and time zone, no provider requests and no reminder for deadline-only or completed commitments. |

## Private provider verification

| Entry point | Lifecycle | Verification |
| --- | --- | --- |
| Plaid Sandbox | Start → pending → one exchange → connected or exchange unknown. Explicit disconnect preserves its state until confirmed. | The compiled fixture sends token, recency and removal redirects containing misleading Plaid error codes. It preserves the unresolved or connected state at each boundary and observes one exchange attempt before a separate reviewed fixture reset. |
| Isolated student appointment and owner restaurant sandbox | Exact review → one attempted write → independent provider readback. A redirected or unusable response keeps the write unverified. | Compiled signed appointments verify one provider write after a redirected submission and readback, and block another student. Restaurant contract fixtures verify the same outcome through ordinary owner chat. |
| Direct Telegram voice | One-use consent → attached note → transcription review or unusable note → typed approval. | The compiled Worker refuses a redirected Ogg response and exact replay, then accepts a separately consented M4A and requires typed confirmation. The other fixture student cannot approve. |

## Student Google provider verification

| Component | Stable boundary | Compiled evidence |
| --- | --- | --- |
| OAuth exchange and signing keys | Verify current student state, PKCE, exact client, nonce, signature and granted scope. Refuse redirects on the provider boundary. | Synthetic token exchange and key redirects stay disconnected, and a second student cannot consume the first student's consent state. |
| Calendar, Inbox and Contacts | Request the least data in the already reviewed project and return only the approved projection. A redirected read is unavailable. | Two signed students read their own scoped results. Redirect cases leave the existing read grant in place, and inaccessible credentials and private source content are excluded from output. |
| Confirm one Contacts match | No selection by default. Explicit choice checks a distinguishable saved contact against its current Google record. A stale, changed or expired choice needs a fresh search. Copy requires its own click. | Check hidden and identical matches, a search at the limit, revocation, browser cancellation, exact result and a peer's rejected selection. Verify that confirmation creates no workspace entry or provider write. |
| Add one existing Inbox label | Opt-in students need the existing Gmail metadata lane and a separate `STUDENT_GMAIL_LABEL_WRITE_` project, client and participant binding. Review one exact message and user label. Return from Google before final approval. An uncertain result can only be checked through the metadata lane. | Check a peer's proof, a changed account or label, an archived source, a cancelled review, simultaneous approvals and a lost response. Inspect the exact message and one label addition at the provider boundary. |
| Exact calendar write | Reviewed → ready → checking → verified through an independent read. Persist the exact ID before the single write and reconcile uncertain responses. | A simulated accepted POST returned a redirect. A redirected read kept the event in checking. Exact readback verified it after recovery. The fixture observed one POST and no redirected provider request. |
| Agreed group plan | Group agreement → private Calendar review → separate Google consent → explicit create → verified receipt. A plan change before dispatch blocks the write. | The signed compiled test checks two students against the same group, an exact private event, a withdrawn vote before the second student's write, and readback of the first student's event after that withdrawal. |
| Group pilot admission | Server-only roster checks exact signed IDs. The access page shows the visitor their own ID. Board membership and Telegram consent remain separate. A joined account losing admission pauses new group work, exports and alerts until the owner revokes membership. | Verify missing and malformed roster, signed outsider, uninvited admitted account, invite acceptance, pause, stale Calendar approval, pending Telegram notice, owner revocation and a fresh invitation after readmission. Keep roster changes at the policy boundary. |

## Public reader and delivery verification

| Component | Contract | Verification |
| --- | --- | --- |
| Public publisher, football and finance readers | Fixed source and manual redirect mode. Reject unsuccessful or mismatched data before creating evidence. | Focused redirect and ordinary read fixtures cover WordPress, YouTube, Vortex, OpenLiga, ECB and SEC. A separate opt-in test reads public publishers from compiled Workerd. |
| Public retail and travel readers | Exact product, region, stay or journey checks survive the mode change. Read requests yield validated results or unavailable. A merchant link is opened only through the existing handoff. | Redirect fixtures exercise legacy SwiSh, grocery, HotelDruid and Swiss fare. Independent reads matched the real grocery product and SwiSh variant. |
| Private grocery follow-up | Reviewed basket → local date and time → exact private review → confirm or recover a receipt. An expired or discarded unsaved quote invalidates the review. A saved task stays in Your day. | Signed browser and compiled Worker fixtures exercise a second student, an interrupted response, a conflicting time and zero retailer requests from the follow-up path. |
| Scheduled watch and Telegram transport | Silent baseline → source unavailable with prior baseline → verified new observations → private delivery receipt or existing retry state. | Compiled Worker test starts the actual signed scheduler service. Fixture due times advance while the real timer runs. Both independent students get one distinct simulated receipt after recovery and zero on the unchanged reread. |

## On-demand Tube status lifecycle

Unselected → exact line selected → deliberately requested → current status or unavailable. Changing the line retires an older browser result. The workspace checks the signed grant and enrollment around the bounded provider read and rejects access lost during the request.

| Component | Stable behavior | Extension and verification |
| --- | --- | --- |
| Student card and page | The student deliberately checks one selected line. Pending, current, expired and unavailable are distinct. | Two signed Chromium sessions verified no request on mount or selection, timestamp and link, replacement of a late result, expiry and lost access. |
| Signed API | Current enrollment, exact line ID and same-origin POST protect the read. | Signed route fixtures verified all eleven lines, invalid IDs, revocation, quota and provider faults. Compiled Workerd recorded zero watches or alerts from on-demand reads. |
| TfL provider | Exact official URL and response identity, at most five-minute-old evidence, shared 30-second lease and per-scope and global rate checks. | The fixed status and timetable readers reject redirects. Compiled Workerd tested real TfL status, a signed scheduled-watch baseline and the two live timetable sources. |

## Cloud computer executor

### Job lifecycle

```
queued -> leasing -> running -> finishing -> done | blocked | failed | cancelled | timed_out
                         \________________ teardown always runs ________________/
```

1. **Dispatch.** An owner-authenticated request or an eligible chat turn creates a job with a caller-supplied or generated idempotency key. The same owner and key return the same job. The feature gate, model setting, provider and per-owner concurrency are checked before anything is created. A bare chat link at the end of a sentence opens the same page as the link typed on its own. Wrap a link in angle brackets if its path ends with literal punctuation.
2. **Lease.** The first valid `create_sandbox_vm` writes the lease record (deterministic ID per job, so a duplicate cannot insert), then calls the provider with a provider-side TTL. If creation fails part-way, any external ID already known is destroyed and the lease is marked failed.
3. **Run.** `run_computer_task` runs the inner computer loop within the action, turn, byte and time caps. Each batch of actions is policy-checked before any of it runs.
4. **Finish.** The model's final structured answer is treated as claims. Links are filtered by the allow list and then verified by the existing reader where one applies.
5. **Teardown.** In `finally`: destroy the sandbox with an independent timeout, record `released` or `cleanup_failed`. A cleanup failure keeps the lease visible with its external ID and is retried by reconciliation.
6. **Reconciliation.** On service start and on a timer, list provider sandboxes carrying Oron metadata and destroy any whose lease is unknown, terminal or past its TTL. The provider TTL removes a sandbox even if no Oron process survives.

### Playwright and owner chat

| Case | Required behavior |
| --- | --- |
| Feature switched off or ineligible chat | No executor admission. An eligible owner chat explicitly asks for the browser and names one public HTTPS page or, on the web, one supported shop. |
| Same durable chat turn | Return the job already recorded for this turn. If the earlier dispatch lacks a confirmed response, report that uncertainty and avoid dispatching again. |
| Link changes after a screenshot | Compare the visible link layout and current location again. Stale targets stop the action. |
| Browser sees a product | Its title and price remain observations. Read the same product URL independently, resolve the exact option when available, and confirm title and explicit currency amount before showing evidence. |
| Verification retry | Return the saved receipt for the same owner and job. Verification never starts a second browser job. |
| Browser cleanup still pending | Report cleanup separately. The runtime must confirm removal, and the executor reconciles failed cleanup. |
| Telegram acknowledgment delivered and browser pending | The signed scheduler reads status in bounded batches. An unavailable status endpoint retries on the next tick. |
| Terminal Telegram result | Send one concise outcome to the original linked pair, even with the web app closed. When requested, label the original URL as the page requested. |
| Chat deleted, privacy revision changed or Telegram account relinked | Suppress the old update before sending to the current chat. |
| Telegram acceptance unknown | Keep the browser result in the owner’s web chat and leave delivery unconfirmed. Concurrent ticks cannot send it again. |

The browser runtime and executor stay separate from Vercel or Sites hosting. Enable the Playwright provider in a qualified environment only after testing the external isolation and expiry contract.

### Limits (defaults, all enforced in code)

| Limit | Default |
|---|---|
| New leases per job | 1 |
| Concurrent jobs per owner / per executor | 1 / 2 |
| Job runtime | 5 minutes |
| Provider-side sandbox TTL | job runtime + 2 minutes |
| Teardown timeout | 20 seconds, independent of the job clock |
| Outer model turns | 8 |
| Inner computer turns per job | 40 |
| Actions per job / per batch | 120 / 8 |
| Model request / response size | capped in the client |
| Stored jobs / retention of finished jobs | 200 / 24 hours (in memory, single instance) |
| Leads sent to Shopping per job | 4 |
| Screenshot bytes per image / per job | 2 MB / 40 MB |
| Instruction length | 1,000 characters |

### Cancellation

Cancel marks the job, aborts the in-flight model request and driver call through one abort signal, and falls through to the same teardown. Cancelling a finished job is a no-op that returns the stored result.

### Failure handling

| Case | Outcome |
|---|---|
| Invalid or oversized input, unknown host | Refused before any job exists |
| Duplicate start with the same key | Same job returned, no second lease |
| Second `create_sandbox_vm` | Existing lease returned; never a second VM |
| Wrong `job_id` or `lease_id`, unknown tool, malformed arguments | Tool error to the model, counted; three in a row fail the job |
| Disallowed action (typing, key, drag, non-link click, off-origin or sensitive link, count) | Batch refused, observation says why |
| Page guard missing or failing | Job fails closed with no action and no screenshot |
| Same key, different task | Refused (409) |
| Job store full of unfinished jobs | New job refused (429) |
| Sign-in, verification or payment page; pending safety check | Job ends `blocked` with the observation |
| Model or provider error, timeout | Job ends `failed` or `timed_out`; teardown runs |
| Provider create fails after an ID exists | Destroy attempted; lease `failed` |
| Teardown fails or times out | Lease `cleanup_failed`, visible on the job; reconciliation retries |
| Executor process dies | Provider TTL plus reconciliation |

### Verification matrix

| Behaviour | Intended | Implemented | Verified |
|---|---|---|---|
| Contracts, registry, fixture adapter | yes | yes | offline tests |
| Task policy (read-only actions, exact origin, link and redirect checks) | yes | yes | offline tests, including hostile link, redirect, add and payment controls |
| Responses loop (three strict function tools, built-in computer tool) | yes | yes | offline against a scripted OpenAI-shaped endpoint; not against the real API |
| Orchestrator (lease, caps, cancel, teardown, reconciliation) | yes | yes | offline tests |
| Second fixture adapter added with no stable edits | yes | yes | offline test |
| Owner API (`/api/computer`: status, start, jobs, job, cancel, verify) and chat routing behind the gate | yes | yes | offline tests; ordinary chat and Shopping unchanged when off |
| Shopping panel: status, results, cancel, opened leads sent to Shopping link verification | yes | yes | real Chromium against the local app, local D1 and simulated shop, with a fixture executor service (`tests/computer-panel.e2e.mjs`): chat start, unverified leads, Shopping reads the opened page itself, cancel. Fixture evidence only |
| Acceptance path: application to outer tool calls to computer calls to mock merchant to cleanup | yes | yes | offline test |
| Node executor service (signed requests, bounded single-instance store) | yes | yes | offline tests; starts and refuses without configuration |
| E2B Desktop adapter (no public ingress, outbound limited to the job's hosts) | yes | yes | against an SDK stand-in only; the locked SDK exports the calls used |
| VM browser gate and page inspector | yes | yes | real local Chromium with a local HTTPS shop: readiness with no request sent, writes and other sites blocked, asset host honoured, hit test |
| Human sign-in hand-off with capture and control paused | yes, future | reserved state only | no |
| Live cloud VM run (real E2B sandbox, real computer-use model, real store) | yes, only with an already provisioned credential | adapter present | **no**: no E2B credential or computer model setting exists in the development environment |

A fixture run is fixture evidence. It is never counted as a real cloud VM run or a signed-in result; a missing provider, model or account credential is reported with its prerequisites.

This table is updated in the same branch as the code. A row is **verified** only with the name of the test or run that observed it.

### Playwright cloud runtime

| Component | Contract and extension | Protected path | Evidence |
|---|---|---|---|
| E2B runtime | Fresh template VM, provider TTL, private WSS scoped to the VM, exact-ID removal | Job and lease orchestration | Signed live completion and cancellation canaries |
| Playwright driver | Existing screenshot and inspected link contract | Read-only task policy and Responses loop | Chromium fixture checks and IANA live read |
| Owner chat | One explicit HTTPS page read, status and cleanup receipt; Shopping uses its independent product verification | Owner authentication and signed request format | Local browser and production smoke checks |

## Owner Telegram invitation commitment

| Component | Contract | Verification |
| --- | --- | --- |
| Telegram and turn router | The shared model router chooses whether an owner text is a Gmail invitation draft, a commitment control or another conversation tool. The Gmail tool is available only to linked, typed, durable Telegram turns. Actions use a literal invitation name and an explicitly requested local reminder time. Normal turn replay retains one result. | The webhook fixture exercises conversational booking wording, multiple offered model tools before Gmail, a greeting detour with the commitment still active, and natural-language status. |
| Separate Luma notices | Compare the authenticated provider's canonical event link and exact title. Only a later confirmation with a complete invite attachment can clear an earlier pending notice across threads. Skip reminder and announcement text when determining registration status. Act on an explicit cancellation for the exact event. | Signed Telegram requests exercise exact Gmail and Calendar links with informational mail mixed in, an event link in the confirmed attachment, a different event link, mismatched sender authentication, a newer pending notice, a missing attachment and a newer cancellation. All cases must leave Calendar unchanged. |
| Existing entry recall | Preserve that the event was already on the calendar. Keep the two original source links and share them in Telegram on request. | Ask for the status twice after a confirmed existing entry. Check both replies, the link policy and the absence of further provider reads. |
| Commitment and source preflight | Save a bounded pending commitment separate from personal facts; link the exact authorized Gmail reference and matched Calendar action. Stop if the source or slot cannot be established. | One matching invite and decoy, no pre-approval POST, exact local time, connection revocation. |
| Approval and action | The original approval message, version and owner remain bound. Recheck invitation evidence and active tracking at the final execution claim. One stable event identity prevents a duplicate write. | Wrong owner, expired card, revoked evidence, replayed callback, lost provider response. |
| Scheduled follow-up | Check the bound Calendar action for completion, read back an uncertain outcome, and stop reminders after a verified outcome or cancellation. Deliver at most one reminder in the first requested slot and every 24 hours while it remains relevant. Respect quiet hours and the original linked Telegram account. | Scheduled delivery code with simulated time, duplicate wake, cancelled readback and exact successful readback. |

The current path supports one Gmail-backed Calendar create at a time. The owner can ask in ordinary language whether an invite was booked, request another lookup or stop following up in the same Telegram conversation. Negative or quoted wording cannot authorize a state change. An unverified Calendar result stays open for read-only reconciliation. The action and source references stay available in the private app. Daily reminders end when the event starts, and an unchecked request expires after 30 days. Deleting the original chat removes the tracking row and unexecuted draft.

## WhatsApp meeting review in Telegram

| Component | Contract | Verification |
| --- | --- | --- |
| Meeting preparation | Validate one supported meeting link, literal title and exact interval against the retained source and owner's request. An exact reply to a bound prompt can replace the original time. Perform duplicate and availability checks and save one reviewable draft. | Meeting tests cover a corrected conflict, ambiguous evidence and checked provider scope. |
| Private prompt claim | The meeting clarification and owner-source reply keep separate signed-in chat, prompt identity and lifetimes. The shared claim permits only the original update to recover after a strict one-minute lease. Completion checks the exact update and clears ciphertext. | The paired SQLite fixture seeds both existing record formats, verifies claim identities and race edges, and checks wrong scope, wrong completion, expiry and forwarding behavior. |
| Exact source witness | The action claim checks the normalized payload, source revision and event hash. A retained WhatsApp record also requires the same connected account and generation. Owner-supplied evidence remains explicitly unverified against WhatsApp. | SQLite action test verifies one approval and refuses a same-revision source hash change before the write. |
| Telegram review | All meeting entry points present the same local-time approval card. The owner must tap its one-use button before Oron writes to Calendar. An unknown result can be checked without resending it. | Webhook fixture verifies zero writes before approval, wrong sender, repeated approvals and a single provider receipt. |
| Background confirmation | After a Telegram approval, an uncertain result stays open for read-only checks for seven days. A confirmed event gets one short message in the original private chat, outside quiet hours. | Webhook and scheduler fixture loses the write response, rejects a cancelled event, independently verifies the matching event, respects a changed chat link and sends one notice. |

## Cross-app Telegram continuation

The owner can ask where a plan got to or ask to see the pending approval after an unrelated turn. A name quoted in both requests can recover the plan from a different private chat through a signed owner turn. Show one short status and include exact receipt links only when requested in Telegram. If several plans match, refer the owner to the original chat. Reopening reuses the pending action and starts a fresh approval review. A status read never writes to a provider.

In the web transcript, place one live review card for an action under its latest reply. The earlier messages retain their text. Moving the card avoids leaving a second approval button active after the owner cancels from the latest review.

An uncertain result gets “I’ll check and let you know” when the watch is saved. The worker checks the same provider execution and keeps each next draft behind a new approval. After verifying the first write, it reports the short outcome and opens the next review in the original linked chat. The review expires normally and can be reopened with `/review`. Scheduled messages respect quiet hours.

The webhook regression starts with a natural-language Telegram request, reads scoped Gmail evidence, loses a Calendar write response, then uses the exact verified event in the email draft. It checks that a concurrent workflow lease delays the next review without losing it. A separate approval sends and verifies the email. A cancellation test shows that an already-reviewed workflow draft cannot claim its write once its run is cancelled. The expiry regression reissues a read-only button on request, resumes an active plan only after checking its exact attempted action, and refuses a tap after the original Gmail evidence changes.

The named recovery regression creates the same workflow in web chat, then reopens its existing Calendar step from private Telegram. An unnamed lookup there cannot find the web plan. Approving twice still creates one event. The scheduler verifies the Calendar receipt and posts the email for a separate approval. A named status check shows both receipt links when asked.

A second webhook regression starts with a private Calendar event and a Google Task that depends on it. The reviewer sees the event's local time and private visibility on the first card. A mismatched provider readback keeps the Task pending. After confirming the event's exact details, Oron presents the Task in its own approval card.

If a planned action lacks a write permission, name the affected connection and keep both drafts pending until the owner retries with access. If the provider permissions are present, the planner retries an unsupported result within its existing call limit.

## Provider-confirmed Telegram outcomes

| Component | Contract | Verification |
| --- | --- | --- |
| Signed approval | The callback validates the exact pending action and arms a watch before execution. An ordinary action can use the shared watch without a workflow run. A Gmail label with no returned ID gets the existing manual status response. | Webhook fixture loses the response to an ordinary email send, claims a duplicate approval once, and preserves the exact action and receipt. |
| Provider proof | A verifier can only read during reconciliation. A Gmail result must have the expected ID, the sent label and matching reviewed content. A search after a missing send ID must also match the unique execution Message-ID. Existing Calendar, Notion, Tasks and Contacts providers verify their own evidence. | Provider checks and signed webhook reject a Gmail draft and a sent message with the wrong execution marker. The exact sent message verifies without another send. |
| Reviewed Google Task completion | The model selects a named same-chat commitment and quotes one reviewed task. The existing approval creates it. The shared observer reads the task from the exact approved list. Require original connection and permissions, the saved execution marker and a valid completed state. Stop preserves the open commitment. One private notice is eligible once verified. | Signed Telegram fixture verifies exact arguments, one approved write under replay, stop and rearm, pending or missing results, different or deleted tasks, a changed execution marker, wrong completion time, connection change, and one notice plus the original link only when requested. |
| Owner Google Tasks consent | **Enable Google Tasks** requests only the Tasks scope with Google incremental consent. An existing account and a one-use owner state are required. Save a renewable same-account grant with the existing scopes under an atomic Google settings fence. Existing action approvals retain their exact scope check. | Check the exact requested scope and callback, denial, missing or additional scopes, wrong account, missing refresh, connection or flow replacement, concurrent non-Google preference edits and same-account success. Live consent requires the signed owner. |
| Private delivery | Only one notification may be claimed. Quiet hours defer delivery, and a changed link or privacy revision prevents it. At the deadline, an inconclusive update replaces silent expiry. The grace window sends only saved outcomes and never starts another provider check. | Signed webhook and scheduler simulate relinking, a repeated tick, and expiry. No confirmed or inconclusive notice is repeated. |
| Gmail invitation handoff | The owner can request a reminder before approval. Once the exact approval starts a provider attempt, the shared watch checks only the action's receipt, whether or not a reminder exists. The original invite and exact action must still be bound to the current private pair. The owner can stop a held notice after verification while keeping the receipt. | A signed webhook fixture verifies the selected Gmail source, the approval gate, one attempt after a lost response, and exact provider readback. It repeats with and without a reminder, a legacy tracking record, explicit stops before verification and during quiet hours, a new pair, and an expired watch. |
| Cross-app review delivery | The workflow prepares the next exact draft after provider verification. Its outcome watch retains the next action ID and delivery stage. Telegram honors a definite rate-limit wait and retries an attachment against the same message and callback. For an uncertain text post or expired button, offer `/review` once. The next action still requires separate approval. | Signed Telegram fixtures run the Gmail to Calendar to Gmail plan with normal delivery, text refusal, lost text response, interrupted worker, button refusal, lost button response, and a relink before retry. Replay of approvals and scheduled ticks must never duplicate a provider write. |

## Calendar title corrections in chat

| Turn | Result | Regression evidence |
| --- | --- | --- |
| Start-only request and “12am, call it …” | Ask for the end first. Keep the prior date and start, and show the exact new title and next-day end for approval. | Fixture supplies a guessed end on the first turn and a mislabeled start on the follow-up. One draft and zero Calendar writes. |
| Correct the title on a draft already shown | Revise that draft without asking for its original date or title. Check for overlap if the requested end changes. The revised review needs fresh approval. | The selection input contains the current request and a matched-review flag. The earlier title, date, identifier and chat history stay out of the request. A malformed response or overlap leaves the existing revision intact. |
| Cancel a draft by title | Cancel only one matching open draft in the same conversation. A stale or ambiguous title leads to a short response. | After an unrelated reply, the old title matches no draft and the new title cancels the exact action. |

## Telegram rich restaurant replies

Lifecycle of one owner turn: route and answer as before, build venue cards from the validated reply and search evidence, read at most 3 venue pages in parallel inside one shared 2.5 s grace (existing page limits: 1,048,576 bytes a page, 3 s a request), keep each page's result as it completes, attach cards, then make one final send.

- **Extension seam:** `renderTelegramRich` returns typed blocks or `null`. A new reply kind adds a renderer; `sendReply` and the callers are unchanged.
- **Shapes:** one verified venue gets a heading, vetted photo, the reason and Website, Map, Menu, Book link buttons (Book is a link, never an action). Anything else, including one verified pick beside a venue the owner named, is a list entry with its name linked in place. A slideshow needs two or more photos of distinct visible venues, with numbered captions in slide order.
- **Opt-outs:** "no links" removes links and buttons, "no photos" removes photos, both together use the plain renderer. Source links appear only when asked for. `TELEGRAM_RICH_REPLIES=off` (also `0`, `false`, `no`) turns rich sends off without a webhook change; unset means on.
- **Areas:** with several areas in one request, a venue is held to the area written after its own name. Another venue's area never qualifies it.
- **Dead pages:** a page that completed with 404 or 410 is not linked in the text, buttons or sources. The search evidence stored with the turn is unchanged. A timeout is not treated as dead.
- **Fallback and replay:** see the delivery rule in architecture.md. Photos are fetched by Telegram, not by Oron.

| Evidence | Source | Result |
| --- | --- | --- |
| Dishoom King's Cross | Branch page JSON-LD (name, 5 Stable Street) and its Sanity image on the pinned `daku84np/production` path, no query | Photo and links |
| Dishoom King's Cross, branch page not in the search results | The catalogued canonical page `/kings-cross/` is read in place of a search result when the owner asks for a photo and names that exact branch, and the reply names it or cites the page. If it is refused, too large, timed out or declares nothing, the pinned record of that branch stands in. Trace `pageSource` is `catalog` | Photo and links; nothing after a 404, a redirect or a page declaring another place |
| Franco Manca Canary Wharf | Branch page completes 404; pinned first-party `Canary-Wharf-moodboard-3.jpg`, linked by the archived official branch page | Photo and brand home link only when that branch's photo is asked for; no branch link, no map, no claim about opening |
| Brasserie Zédel, The Delaunay | Home page JSON-LD and same-page image | Photo and links |
| Dishoom King's Cross, branch page refused (403), over the page cap, timed out, or loaded with no declared place (client-rendered) | Pinned record of that exact branch in `venue-media.ts` (address, canonical page, menu page, own Sanity photo), used only when the page read is that branch's own page from the search results, the reply names the branch whenever it names the brand, and the question names no other branch | Photo, Website, Map and Menu. A page that declares any place wins; a 404, 410, redirect or non-HTML answer is never replaced, and the brand home page never triggers it |
| Sibling branch, brand-only page, redirect, several addresses, foreign or query-bearing image | Rejected | Name link or plain text |

Follow-up after the first live test (fixtures in the live shapes; live retest pending):

- **Single or list:** rows labelled with a detail of one place ("Address", "Why go", the venue's own name) do not make a reply a shortlist. A second search host whose name is only the branch typed after a venue's name (an estate site for "King's Cross") is not a venue.
- **Order and numbers:** slideshow photos and the venue link list follow the reply's own list entries, and each carries its venue's position in that list, so a text-only venue in the middle leaves a gap (1 and 3). If a venue's position cannot be found, no numerals are shown.
- **Leftover picture markup:** `![Name]` with no address is removed when that venue's own photo is sent, and a "Photo from" lead-in goes with the image URL it introduced. Other venues' text stays as written.
- **Picture text:** when a verified photo is sent, literal image URLs, "Photo:" rows, credits and sentences about a generic or stand-in picture are removed, with their media sources. The answer and other requested sources stay.
- **Captions:** every photo is captioned with its venue. The pinned Franco Manca photo is captioned "archived official photo". With that archived card, the text does not call the dead branch page a verified official page, and picture markup the native photo replaces is removed even when its alt text is the only place the full branch name appears.

Status: implemented and verified with fixtures through the normal webhook (`site/tests/telegram-rich-replies.test.ts`). The four public image URLs were fetched anonymously (JPEG, 200). Not verified: Telegram accepting this payload live, including a URL photo inside a slideshow. No live message has been sent.

## Telegram rich agenda and research replies (batch 2)

Implemented and verified with webhook and renderer tests against a stubbed Bot API. Not verified against live Telegram.

**Selection.** The final Telegram send calls `renderRichReply`. A reply gets a layout only from its `display` marker, which Oron's code attaches where the reply was produced; the owner's wording and model output never select a layout. A reply without a marker, or one a layout cannot fit, takes the existing text path unchanged.

| Reply | Marker attached when | Layout |
|---|---|---|
| Calendar agenda | `answerCalendarAgenda` formatted a complete, day-grouped list from a verified read (not a one-line time answer, an empty result, a limited reply, or an authentication or error reply) | Summary, then per day a heading and a list. Each event is its title, its time in bold, and its location, on separate rows, with the formatter's exact wording for all-day, multi-day and time-zone cases |
| Public research | The answer came from this turn's broad public search, and is not a venue, action, attachment, source-scoped or scheduled turn | Takeaway first, then each section as a bold title and a native list |

**Agenda privacy.** Only the title, time and location the text path already shows are rendered. Location text is never made a link. A "Directions" link is added only when the owner asks for links and the formatter classified the location as a street address (a street word with a number, or a postcode, and no web address or meeting word). Descriptions, attendees and conference links are never read into the reply.

**Research rules.** One section becomes a two-column compact table only when it has 2 to 6 rows, every row is `label: value`, labels are unique and short, and every value is the same typed kind (money, percentage, number with a unit, year, yes or no). A section over 600 characters, or any section after the third, goes in a collapsed details block with its full text. At least two points are required, otherwise the reply stays text. Links in the text stay plain text.

**Sources.** Omitted by default. When the owner asks for sources or links (and has not declined links), the reply's own validated source list is appended, in order. Nothing is added to it.

**Exact source identity.** The research marker lists the only pages the layout may link: the reply's sources that are exactly an address the search returned (scheme, host, port, path and query) or, when none remain, the search's own citations. A changed query or port is a different page and is never linked. The layout itself no longer depends on the model's citations (v292).

**Addresses inside research text.** The rich body never shows a raw address or Markdown link. A Markdown link keeps its label; a bare address becomes the matching source's title, or the site name when it matches none. A label is clickable only when the owner asked for links and the address is exactly one of the reply's verified sources. Asking for no links (including "no meeting links") is not a request for links.

**Plain text.** "Plain text" or "text only" sends the classic `sendMessage` for every layout. "No links" stays eligible for a rich layout with nothing clickable.

**Bounds and delivery.** The same limits as batch 1 (32,768 bytes of text, 500 blocks counting list items, table rows and details). A reply over a limit returns `null` and the complete text path runs. Delivery is the batch 1 path: one `sendRichMessage`, no second send after an accepted, timed out or unreadable result, text fallback only after Telegram's explicit refusal. `TELEGRAM_RICH_REPLIES=off` turns every layout off.

**Telemetry.** `oron.telegram.rich` logs `{layout, outcome}` with fixed words only (`venue`, `agenda`, `research`, `none`; `sent`, `refused`, `legacy`).

| Verified by test | Where |
|---|---|
| Exact agenda payload, all-day, multi-day, escaped Unicode, no link without asking, no meeting link, description or attendee | `calendar-agenda-activation.test.ts` RICH-AGENDA-001, 002 |
| Finite window grouped by day, marker saved with the reply, duplicate update sends once | RICH-AGENDA-003 |
| Empty day and opt-out stay text; single event; long day complete | RICH-AGENDA-004, 005 |
| Marker validation, model replies stripped, row shapes, time zone day split, address rule, bounds | `telegram-rich-layouts.test.ts` |
| Research payload, sources off, on and declined, forged or unverified marker, short answer, opt-out, uncertain and refused delivery | `telegram-rich-replies.test.ts` |
| Altered query or port never linked; raw address and Markdown link become labels; clickable only when asked and exact; plain text stays classic; private-source turn stays text | `telegram-rich-replies.test.ts` (research citations, private note), RICH-AGENDA-006 |
| Pinned branch page is the selected read beside duplicates, other paths and any order; closed on 404, 410, redirect, other place. Archived card: no bare link row, store page as labelled source, replaced photo credit dropped | `telegram-rich-replies.test.ts` (v292 Dishoom shape, v292 Franco shape) |
| Research layout without final reply sources: marked from the search, exact citations offered only when asked, unreturned or altered address never linked, reason trace is one enum value | `telegram-rich-replies.test.ts` (v292 research shape; research citations; unreturned source) |
| Explicit public-web research ask naming a page is not shopping; retail comparisons still are | `shopping.test.ts` (public-web research ask), `telegram-rich-replies.test.ts` (v292 JPL probe shape) |
| Explicit public-only scope ("use only the public web", "no personal context"): earlier turns, digest, memory, wiki, sources and mailbox stay out of search and synthesis; mixed asks unchanged | `public-scope.test.ts`, `telegram-rich-replies.test.ts` (v294 public-only scope) | Stubbed transport |
| Pinned branch beside an estate site named "The King's Cross": one card for the branch, no estate card; a real second venue is still a shortlist | `telegram-rich-replies.test.ts` (v294 Dishoom shape, v294 shortlist regression) | Stubbed transport |

## Core model routing behavior

| Case | Execution boundary | Regression evidence |
| --- | --- | --- |
| Greeting or thanks | Use the model's short reply. No personal provider read. | Ordinary and pending-question greetings call the router once. |
| Explicit named source | Offer one scoped personal-source read or one clarification. A selected read stays within the owner's source. | Gmail, Drive, Notion, GitHub and vault tests keep exact scopes and evidence. Invalid tool selections do not touch the source or a pending event. |
| Calendar agenda, current class and conflict details | The selected Calendar tool reads the owner’s exact calendar and date or interval. A model clarification causes no read. | Telegram and web fixtures verify request order, named calendars, local dates, current class and paused drafts. |
| Exact booking and accepted overlap | Choose the booking tool before preparation. Code checks the human's exact event fields, interval and availability to draft it for review. | Telegram runs current and legacy conflict records. A differing model title and links cannot change the reviewed event. |
| Misclassified Calendar follow-up | Re-select from booking and clarification for a likely event detail. A standalone request mislabeled as booking re-selects from read-only tools with the pending event removed. A routing failure records a retry tied to the same conversation without changing the event. | Telegram turn tests cover failed selection followed by successful retry, title and time retained, a paused clarification and a standalone question that cannot draft. |
| Existing Calendar venue draft or an unrelated public question | Use two registered tools. Venue selection gets a neutral operation, and independent search gets only the screened public query. Original consent and candidate choice apply to the same unapproved revision. | Venue fixtures reject unavailable and unoffered decisions, retain the draft across clarification and detours, preserve the second candidate choice, and keep private fields and timezone out of separate public routing. |
| UK grocery, Tube or rail follow-up | The model may ask for clarification. The provider supplies an actionable prompt and preserves the expected input for ten minutes in the same conversation. | The chat regression makes the model ask for an item name and verifies that Oron requests a barcode, accepts the bare follow-up, and cites only its matching observation. |

The model-off setting is the local fixture and rollback path. Processor failures in normal model-first mode return a retryable error before providers are called.

## Telegram task selection

| Case | Execution boundary | Regression evidence |
| --- | --- | --- |
| Start or refine a form review | The model selects the tool. The handler reads the owner’s exact URL or exact prompt and original reply. | The webhook captures one form draft, rejects model-supplied approval arguments, and applies one revision from the unchanged owner text. |
| Replace an Inbox reply or ask a separate question | Offer a typed edit only for a fresh prompt in the original pair. Apply the exact human reply with row and prompt compare-and-swap. Natural text can instead use the original chat request, leaving the pending form or Inbox review intact. | Signed fixtures check ordinary Calendar questions, original multiline text, invented parameters, copied and forwarded prompt replies, a prompt replacement during routing, Telegram re-pairing and a single fresh approval card. |
| Check a table | Run dining extraction only after the model chooses the dining tool. | The clarification path performs no dining extraction. The selected tool starts one extraction. |
| Look up WhatsApp, provide a source or prepare a meeting | Admit the named operation or current bound prompt. Forwarded text is evidence only when the owner replies to the source prompt. | The webhook rejects an out-of-scope tool, a relink and an expired or cross-pair prompt. The meeting test prepares a draft and uses a separate signed approval. |
| Record a goal update | Offer the tool only for the bound check-in and require actual progress text in the existing handler. | Separate goal-store checks cover the check-in’s existing apply guards. |
| `/start`, `/form` and `/review` in a paired owner chat | Offer the corresponding Telegram tool before acknowledging or reopening the review. The form URL and exact action identifier stay local to the handler. | The webhook fixture rejects extra approval arguments and forwarded commands, and checks that a valid choice reopens the exact draft or starts the exact form review. |
| Recent dining detail | Offer ordinary-message continuation only for the current delivered detail prompt and exact pair. Pass the missing field to the model. Keep the prompt ID and revision in code, and check the pointer again in the atomic write. Consent, checkout and proposal replies require their existing explicit message binding. | The signed webhook leaves an unrelated Calendar turn alone, accepts a typed party size and asks the next question, ignores unbound approval text and expires the prompt. A newer prompt during extraction blocks the old revision. Terminal handoffs offer no continuation. |

Pairing challenges and signed approval buttons retain their checked transport endpoints. A text reply to a pending WhatsApp invitation is eligible for typed model selection only in the linked private chat. An exact time reply checks the selected calendars and creates a source-bound draft. The signed review is the separate approval step. A duplicate reply, a copied button, a changed account or a forgotten source cannot create an event. An unconfirmed write is checked by readback, and only a verified result sends the private booking confirmation. Failure to obtain a valid model decision for a registered task produces one short clarification and leaves the prompt and provider unchanged.

## Workspace tool selection

| Component | Contract | Verification |
| --- | --- | --- |
| Admission | Explicit workspace requests and bound replies are detected from the owner's text and current conversation. No connector runs during admission. | Chat commitment regression inspects offered tools and verifies the clarification and review create no reminder. |
| Shared router | Workspace tools are offered only when registered for the turn. Each has an empty argument object. A clarification preserves the admitted active review and its original version, expiry and source. | A forged model approval field is rejected. A later exact owner reply resumes the same review with no early save. General and Telegram tools retain independent scopes. |
| Execution | The selected tool passes the original request to its existing handler. The review, idempotency and source fences remain authoritative. | Tests cover confirmation from the exact owner message, ordinary Gmail and Calendar behavior, and the existing cross-app and composition flows. |

| Public watch component | Contract | Verification |
| --- | --- | --- |
| Draft and confirmation | The original request can prepare a watch. An exact confirmation is eligible only as its own tool, using the original proposal ID and authority from the human request. A clarification retains the prior proposal and expiry. | Model-on chat fixture refuses a model confirmation during preparation, keeps the exact review through a question and starts one watch only after the later owner confirmation. |
| Public read isolation | Public routing carries the current request without any private conversation history. A model response cannot supply a target or change a watch interval. The provider adapter retains its independent read and eligibility checks. | The watch fixture keeps a private earlier turn out of the model request and makes no public request before the deferred baseline. Existing watch and public source tests check bounded reads and rejected targets. |
| Private read scope | The selected brief date, Gmail inclusion and saved-source filters come from the owner text. A reviewed MCP read uses the locally validated original arguments with its saved connector policy. | The brief fixture rejects a model-supplied Gmail flag before any read. It then reads the exact requested Calendar day. Existing connector tests exercise the approved schema and read-only guard. |

### Ordinary owner commitments

| Component | Contract | Verification |
| --- | --- | --- |
| Shared router | Typed, unscoped owner input can choose a commitment capture command with literal fields. The tool leaves out generated prompts, voice transcripts, attachments and selected-source turns. The older exact capture command retains its existing review path. | Signed Telegram fixture inspects the offered tool and starts from ordinary wording. Existing voice and exact-command cases preserve their review behavior. |
| Capture and review | Validate each tool field against the current owner message. Distinguish a deadline day from a reminder day and clock. Ask about ambiguous dates. The active proposal lasts 15 minutes. After another topic, require an explicit commitment confirmation or cancellation. | Fixtures exercise fabricated fields, more than one possible day, a greeting, a bare “yes”, and cancellation followed by an attempted confirmation. |
| Save and delivery | The guarded save is keyed by the reviewed proposal. It binds to the paired owner conversation, the exact current review message and any selected Contacts connection. Deliver through the existing one-off Telegram reminder when due. | The signed fixture checks no save before confirmation, rejection of a different Telegram sender, a single save on replay, the stored review ID, and one delivery that leaves the commitment open. |
| Request-backed Calendar step | Use the quoted title and the single local interval from the owner's original plan. Recognize “private, no-guests” and a shared am or pm in “from 3 to 3:15 pm”. Ask about a range crossing noon or midnight when the first clock is ambiguous, and about an attendee exception. | The signed Calendar → Tasks fixture uses the reported Telegram phrasing and checks both verified actions. The field test checks quoted text, privacy, timing and ambiguous input. |
| Commitment outcome tool | The model selects status or an explicit verified finish condition. A durable typed turn must name the exact saved commitment. It can name a reviewed plan in the same chat or refer to it when there is only one candidate. Commit the link and its instruction together against the open commitment snapshot and plan revision. | Signed fixture rejects a negative directive, an invented title and a substring of an existing name. Explicit and contextual links save the instruction reference and leave both provider writes behind approval. |
| Provider completion | Reuse the run and action records. Verify the same plan, original action payloads, exact provider receipt IDs and links, and current source lineage. Keep the commitment open through an unknown response, one verified step, cancellation or missing evidence. The bounded recovery pass retries after restart and verifies before reminders are sent. | Signed fixture reads the saved status before and after two independent receipts. It checks an edited action, wrong receipt, deleted instruction, concurrent recovery, an omitted reminder and exact links when requested. |
| Status after a review changes | Read current action statuses from the same owner and plan before reporting that approval is pending. A discarded draft takes precedence over a pending workflow snapshot. Refuse to save a reply against a changed action revision or status. | The signed fixture cancels the exact draft without advancing the plan, checks that the shared model receives the verified same-chat commitment name, and verifies that the commitment stays open without a provider read. |
| Whole plan linked across private chats | An exact quoted title resolves each item outside the current chat. The link stores the original commitment confirmation, the plan’s original request and review, and the current acknowledgement separately. A fresh approval uses the linked plan’s current draft. Both provider receipts must match before settlement. | The compiled D1 fixture links a sourced web commitment and separately reviewed web plan from Telegram. It checks partial name refusal, an invalidated acknowledgement, replayed separate approvals, and exact receipt links on request. |
| One Calendar action | Use the same named commitment outcome tool. A typed owner instruction can name one reviewed Calendar event in this chat and make confirmed creation its finish condition. Bind the original review, exact Calendar payload and current evidence. The signed approval checks the provider first; the scheduler can repair the private completion without repeating the Calendar write. | Signed Telegram fixture prepares the draft, links the commitment without issuing approval, replays the approval once, recovers after an unknown response and checks the exact Calendar link. A different payload or missing review leaves it open. |
| One Gmail send | The direct action contract resolves a unique same-chat draft by the owner's exact quoted subject and explicit send finish condition. The approved payload and Gmail Sent receipt govern completion. A delivery, reply or other recipient outcome can’t use this condition. | A signed Telegram fixture passes active and passive wording, rejects a recipient-dependent condition and the wrong subject, stays open on a mismatched recipient during readback, and settles after the correct read without resending. The exact Sent link appears only on request. |
| One Notion append | The owner quotes the page title and names one saved commitment in the same chat. Link only one committed review. For a page with multiple reviews, the owner can quote the exact beginning of the intended note. Keep the existing one-time approval. Verify the exact untrashed paragraph, reviewed parent page, marker and text. Recovery allows one match in the bounded listing and confirms it again by block ID. An older page-only receipt stays in history; commitment proof requires a verified block link. | The signed Telegram fixture exercises missing review, wrong title, an extra condition and two notes on the same page, and rejects an ambiguous or wrong-case opening. It verifies that approval is replay-safe, leaves the commitment open with a wrong parent, duplicate, or trashed block, then settles via read-only recovery. The block link appears only on request. |
| Receipt recovery after web approval | A scheduled check admits a claimed, uncertain action only against an active, current commitment link. Use the same action-keyed lease as Telegram approvals and the existing provider readback. Reject a forgotten instruction or changed payload. Send at most one deferred notice to the originally paired chat after quiet hours when that pair remains current. | The Telegram fixture approves four variants through the signed bot webhook or authenticated web handler. Overlapping ticks recover the exact block once, a changed pair receives zero notices, quiet hours defer the original notice, and forgetting the conversation prevents later provider reads. |
| Verified stand-alone web receipt | The scheduler admits a verified effect when its original owner instruction already linked the action. Validate current private evidence and provider receipt before notifying the original Telegram pair. Manual checks use the same one-time delivery claim. A later link can show status without enrolling an old effect for notification. | Signed cases verify quiet hours, unlink and restore, forgetting, late linkage, concurrent manual claims, the exact provider link on request, and one write and one independent readback. |
| Multi-step receipt recovery after web approval | Admit only an attempted action on a current committed workflow. Pin the immutable plan, step, exact action payload, provider execution and human review. Reuse the action lease and existing runner. Continue with the next review and retain its separate approval. Deliver only to the original authenticated pair, subject to quiet hours. | A signed Telegram Gmail → Calendar → Gmail fixture uses the owner web handler to approve the Calendar draft. Missing provider proof leaves the email unprepared. Readback permits one email draft. The next Telegram approval sends exactly once. Test concurrent run claims, cancellation on either surface, re-pairing, quiet-hours web progress and a legacy plan without a delivery pair. |
| Immediate verified web approval | The authenticated execution claim records the web surface. A later tick discovers its verified result and reuses the same receipt, exact original plan, Telegram destination and review. A finished watch keeps only the execution identity and expiry for deduplication. | Signed workflow cases verify one Calendar readback, one next review after web success, no duplicate notice and no email until a separate approval. Exercise quiet hours, an existing armed Telegram watch, and replacement pairing. |
| Workflow receipt storage interruption | Only a definite action-store 404 represents absence. A storage exception leaves the run at its last durable step. After an independently verified effect, the watcher retries advancement on the next-review cadence and waits for the workflow lease if needed. | A signed Telegram Gmail–Calendar–Gmail test loses the first read of the saved Calendar receipt. The next wake recovers the committed receipt without another provider read or write. Telegram posts one email draft, and a separate approval sends it once. |
| Source refresh and workflow lineage | An unchanged observation refreshes sync time and preserves the revision. Compare other metadata and all captured bodies, including text beyond the aggregate preview. Legacy long snapshots get one full comparison baseline. A revocation clears the fingerprint. | Source lifecycle tests cover a different retrieval time, a real metadata change and changed text past the preview. The compiled signed wake refreshes the same Gmail source before publishing a separate Telegram review. |
| Exact Gmail workflow evidence | Match each live result against the same connected import before storing the message digests. On restart, read the original IDs in order. Approval and receipt SQL check the current import grant and every original digest. | Signed Telegram and scheduler fixtures cover new mail without a changed original, changed or removed evidence, and the later independently verified action. Older references and results outside the saved import keep the revision fence. |
| Model-owned workflow admission | The router selects a plan with literal current-turn instructions for its ordered writes, or an empty order for a read-only plan. Planning validates every write before any action draft. | Exercise an implicit sequence, a direct reply to a workflow-shaped request, ungrounded writes, database restart and independent provider approvals. |
| Pending Calendar routing | Recover the exact waiting event before model selection. A separate answer, lookup or greeting records a pause. A literal title-only reply preserves the saved interval, notes and venue. | Signed Telegram covers a shorthand public lookup with no inherited private text, a question-shaped title, separate approval and an exact provider readback. |
| Gmail recipient reply | The Gmail strategy observes one reviewed send through the shared Google approval fence. Metadata must match the approved recipient and original execution Message-ID, with one Gmail DMARC pass for the sender domain. The atomic proof, status link and notice require the exact original grant and current chat provenance. A legacy proof can be rechecked for a requested source. It cannot trigger a notification without recorded authentication. A replacement connection holds the observation open. Stop preserves the commitment and blocks further provider requests. A private notice waits for quiet hours and requires the original pairing. | The signed Telegram fixture rejects an agreement condition, excludes automatic, unrelated, discarded and unauthenticated mail, and confirms that only the Gmail receiver result counts. It retries a temporary failure, races overlapping ticks, stops after a claim and between Gmail reads, resumes, performs no reads on the replacement grant, and delivers once with the exact reply link on request. The legacy status test requires the same authenticated reply before including a link. Google Tasks continues to use the shared authorization check. |

### Exact owner Calendar questions and optional fields

| Surface | Contract | Regression |
| --- | --- | --- |
| Availability | A yes-or-no question naming one date and both times gives the exact interval to the Calendar reader. A search for a slot within a larger window keeps its own duration and search behavior. | Test the same 15-minute slot with no explicit duration, a conflict over that interval, and a separate flexible window. |
| Booking review | Coordinated omissions such as “no guests, location or notes” clear only the named optional fields before a Calendar draft is shown. A quoted venue or note that mentions those words does not change other fields. An explicit private event remains private through review. | Check that both optional values are blank, visibility is private, and no venue lookup runs. |

### Luma signup handoff and follow-up

| Step | Contract | Evidence |
| --- | --- | --- |
| Review the free signup | Show the exact public event as a clickable Open Luma signup link in web chat and Telegram. Keep this handoff separate from citations and accept it only from the signup handler. The owner checks the ticket price on Luma and submits there. Reject private, query, join and ambiguous links. The companion can provide the separately reviewed field values. | Signed Telegram rejects a model-substituted URL and an invite code. The review does not create a monitor or make a provider write. |
| Opt in and resume | After the handoff, the same private chat can ask to track the exact event. A matching approved companion form and fill grant can serve as the handoff record. Save the consent with the chat reply. | Signed regression rejects an absent review or mismatched form revision, prevents duplicate tracking, and stops after the form is replaced. |
| Confirm and notify | Search Gmail only while the claimed watch still has its original review, consent and mailbox read scope. A newer authenticated Luma notice must match the exact event path. An approval also needs a complete invite whose title and time are consistent. Keep a waitlist or pending notice open. Retain terminal proof when the owner turns off updates. | Signed scheduled checks exercise a mailbox replacement after a claim, read scope lost during refresh, a temporary 503, an older email, a forged sender, a different event, a missing attachment, overlapping claims, quiet hours, one Telegram notice and the exact Gmail link only on request. |

## Gmail decisions and deadlines

Use “Watch Gmail for a decision from maya@example.net on [Gmail message link] by 2026-12-15 at 17:00 Europe/London.” A date without a clock uses the end of that local day. The owner has 15 minutes to say “confirm decision watch.” “Decision watch status” and “stop decision watch” can name the original link and sender to distinguish active watches.

| Component | Contract | Verification |
| --- | --- | --- |
| Chat review | The model selects a named tool. The Site validates a literal HTTPS Gmail link, exact sender and future local date or clock before it reads the selected message metadata. The saved review pins the Gmail thread and Telegram pair. | Signed webhook checks that review creates no watcher and a different Telegram account can neither read nor confirm. |
| Gmail adapter | Each check reads bounded metadata from one exact thread and up to four recent matching plaintext replies. Gmail authentication, sender, references, labels and deadline must match. A clear current decision and exact message ID are required. Uncertain or quoted material cannot settle the watch. | Fixture covers sender mismatch, a forged authentication domain, unrelated reply references, automated mail, quoted consent and late decisions. |
| Watch and receipt | A watch runs only after the confirm turn commits. Polls use an atomic claim and retry while the deadline is open. The final check reports either a decision, an unverified deadline, or an incomplete Gmail check. Quiet hours hold a pending notice. The pair, current provider connection and original review fence disclosure. | Signed conversation and concurrent scheduler fixtures cover quiet hours, the final check, read failure, stopping, relinking, forgetting and one send. |
| Status and brief | The private brief uses retained pending state. An explicit status request includes the exact proof source when available. Proactive messages include a Gmail link only when the owner opted in during setup. | Fixture checks owner isolation, retirement from the brief, the exact proof link, and default replies without links. |

A new decision provider needs a separate read adapter with exact review and proof identity. It can use the watch and delivery state transitions once registered. Gmail watches support one decision about the topic of the chosen thread. A sender's reply about a different topic or a message without verified plaintext stays unresolved.

## Review and verify an existing Calendar cancellation

The direct request may be written as `Cancel Calendar event “Dinner” on 2026-12-15`. Include a start time if there is more than one match. Review displays the provider title and local time or the all-day date range. The owner can explicitly approve the cancellation or discard the draft. The Google snapshot is immutable in Drafts. If it changes or a deletion races a concurrent edit, request a fresh review. Receipt and follow-up reflect independently confirmed provider state.

| Component | Extension and protected contract | Evidence |
| --- | --- | --- |
| Model selector and agenda | Register an empty-argument review tool. One complete read of the requested local day and one exact event read. The shared selector and read-only Calendar entry points keep their existing authority. | Signed Telegram checks cover no provider reads for a missing date, ambiguity, invited/recurring events, exact matching and no private title in the selector. |
| Approval store and provider adapter | One new action kind under the existing one-shot approval loop. Drafts cannot be fabricated through the generic action editor. Provider reconciliation checks the exact Calendar event and never retries a write. | Signed Telegram checks cover a different user, replay, stale snapshots, a conditional race, lost responses, a wrong tombstone and bare absence. |
| Chat and Drafts reviews | Same snapshot is rendered on each surface with separate labels for approving a cancellation and discarding a review. | Signed Telegram checks cover local time, all-day review, discarding and rejection of a stale review button. |

### Rebook the same slot

Make a fresh booking request with the title and time after Oron verifies the cancellation. The booking requires a separate approval. The proof applies to the exact original Calendar ID and account. A cancelled draft, a different account or provider ID, or an unresolved write cannot open that slot for an identical booking. Oron still checks live Calendar for a restored event. An event deleted directly in Google Calendar does not create an Oron cancellation receipt.

| Component | Contract and compatibility | Evidence |
| --- | --- | --- |
| Calendar reservation | Keep one canonical slot identity. Compare-and-swap transfers a verified old primary-account reservation to one replacement. Fresh receipts and readback bind a new execution ID. Old reservations and earlier receipts retain their identity. | Signed fixtures cover an old-format reservation, two competing replacements, stale pre-write approval, a definitive rejection, and one read-only recovery after a dropped response. |
| Telegram dialogue | A cancellation review has no venue-edit state. A new private event request goes to the booking tool and requires a fresh approval. | Signed fixture goes from verified cancellation to new review, then verifies the new Google event ID after one insert. Exact wrong-account, stale, unverified and restored-event checks block the write. |

### Owner grocery review through a chat detour

| Component | Contract and extension point | Regression coverage |
| --- | --- | --- |
| Workspace selector | Registers an empty-argument return-to-chat tool only for a possible response to a grocery review. The selector receives the owner message and the relative position of the review. It follows the existing authority policy and enters the normal selector for a different request. | Signed owner chat exercises both the detour choice and selecting the grocery tool on a later size reply. The scoped selector receives no prior messages. |
| Conversation state and grocery adapter | Resolve one same-thread review marker before checking expiry and privacy fences. A different task neither copies the basket nor refreshes its expiry. The grocery adapter rechecks the selected merchant variant and uses the existing explicit request for a handoff link. Older unmarked reviews can still continue directly from the previous message. | Signed fixture checks exact selected pack, quote, official handoff URL, one successful handoff, expired review and no grocery metadata copied to the detour. |

### Review an update by exact Calendar title

| Step | Contract | Verification |
| --- | --- | --- |
| Identify | Use the complete quoted title and the event’s date. A missing date asks one question, and a missed match accepts a corrected title or day. | Similar titles stay out of the review. Shorthand, weekdays and punctuation inside an exact title stay literal. |
| Review | Show the current event and proposed change. Preserve a quoted replacement venue separately from the title. Retain prior request fields through the follow-up. | Signed Telegram checks an exact title and date over two turns, with no provider call until the date is known. A suggested different event or time from the model cannot replace the original fields. |
| Verify | One approved conditional write for the reviewed event. Keep a linked commitment open during an uncertain response, then finish it when Google verifies the update. | Signed Telegram checks one PATCH and a current receipt from the exact event ID after a stale read. |

### Calendar update and cancellation as commitment outcomes

| Component | Contract and extension | Regression evidence |
| --- | --- | --- |
| Outcome registry and selector | Adds separate typed update and cancellation conditions. Existing single-target dispatch and same-conversation checks revalidate the literal instruction. The title cannot bind a create receipt to a move or cancellation. | Signed Telegram tests reject a different title and the creation field, then attach one exact review while the commitment stays open. |
| Shared settlement and provider proof | Binds the matching payload, destination, provider and event ID. An unknown result stays open while the scheduler reads back evidence. A missing event, another event's tombstone or an update with the wrong fields cannot settle it. | Signed callbacks each perform one conditional write. The simulated provider loses the cancellation response and gives an inconsistent update. Later readbacks settle each commitment without another write. |
| Receipt link | The optional registry link uses the same authenticated Oron review path as Telegram action buttons. Other outcomes keep the provider receipt link. A source is available for an explicitly requested Telegram citation. | Signed status requests verify the exact Google event and Oron cancellation URLs. |

### Stop a reviewed plan in chat

| Component | Contract and extension | Verification |
| --- | --- | --- |
| Private router and resolver | Register an empty-argument stop tool. Match a unique exact quoted name across the owner’s chats, or interpret “this plan” and “latest” in the current chat. Forwarded and generated text cannot authorize a stop. The model receives only the operation. | Signed Telegram fixtures reject a forwarded or partial name and a current-chat request for a plan saved elsewhere, then stop the exact web plan. |
| Conversation transaction | Append the guarded acknowledgement, revoke the run fence and retire unattempted drafts in one transaction. Changes to the run, action, either chat, privacy revision or current Telegram pair block the commit. | Signed fixtures exercise stops before approval and after an uncertain write, replay both messages, and verify that the retired action disappears from pending review. Re-pairing during dispatch invalidates the stop. |
| Outcome watch and manual check | A stopped plan cannot send scheduled results or create later steps. The progress tool can reopen its earlier attempted action via a fresh read-only callback on demand. The existing action reconciliation checks the exact provider result. | A signed fixture lets the old button expire, verifies that the scheduler leaves the stopped plan alone, then requests a fresh check and reads back the earlier provider result once. |

### Commit a personal commitment atomically

| Component | Contract and extension | Verification |
| --- | --- | --- |
| Chat and capture store | The model selects the review operation. Capture validation binds the literal current proposal, exact review message, expiry, contact access and turn. A new follow-up and the chat receipt share one database transaction. A retry can repair an exact unchanged legacy split insert. | Signed fixtures interrupt the confirmation insert, retry the same update, and verify one follow-up and acknowledgement. A legacy split record sends nothing until repaired. |
| Telegram and due worker | A changed pair blocks capture before commit. The old inbound update is retired. A due reminder requires its saved chat confirmation and, when present, its original pair. Delivery rechecks the pair before contacting Telegram. | Signed fixture relinks during model dispatch and again before delivery. The replacement pairing receives nothing. Restoring the original pair delivers once. |
| Outcome resolver | New rows use the exact confirmation message as evidence. Previously confirmed rows without a stored confirmation ID can resolve their same-chat acknowledgement. | The full workflow suite exercises a captured commitment through separately reviewed actions and independent provider evidence. |

## Student workout routine

| State | Evidence and transition |
| --- | --- |
| Draft | Student supplies the name, their own weekly sessions, time zone and tone. Show the exact local times and session labels in a private review. |
| Active | One signed review saves the plan. The next explicit weekday and clock time advances using the same calendar math as other check-ins. A late or unreported session does not produce an outcome. |
| Outcome and revision | Record an explicit completion or deferral for the exact current occurrence. Preserve a bounded history of confirmed outcomes when revising or stopping the plan. Compare the plan version and scheduled occurrence on concurrent actions. |
| Delivery | Keep the existing per-goal Telegram opt-in, quiet-hour window, exact reply binding, pause and stop. Check the plan version and active destination before dispatch. |

Use Workerd to verify two signed students, crossed session times, a quiet-hour wake, replay and a stale reply. Use Chromium to verify editing, review, a save and a recorded outcome through the goal workspace. Check ordinary study goals and one-time reminders against their existing tests.

### Review an owner commitment from Gmail

| Component | Contract | Verification |
| --- | --- | --- |
| Scoped selector and Gmail reader | A direct Gmail message link admits the private review tool. The model receives neither the task nor the link nor earlier chat. The reader requests only metadata for one exact message on the connected account. | The signed fixture checks the model input and exact Google API request. The wrong message ID cannot supply evidence. |
| Commitment and outcome | The first review supplies a fingerprint. Confirmation rechecks that fingerprint, the Gmail connection and the Telegram pairing before the existing atomic capture. A provider action still needs its own approval, and status combines the independently verified receipt with the original citation. | The signed Telegram fixture runs capture, failed then successful confirmation, separate Calendar approval, independent readback and completion. It checks both links and suppresses the original Gmail link after revocation. |

## Student merchant draft lifecycle

| State | Contract | Verification |
| --- | --- | --- |
| Editable | Choose one request kind, own merchant, optional literal email and exact message text. Provide category-specific guidance outside the draft body. | Signed browser edits two independent student sessions and validates the complete review. |
| Reviewed or saved | Encrypt one exact approved version. An intervening draft change invalidates an unused edit review. A repeat returns the exact saved receipt. | Signed route tests cover stale review, peer access and duplicate confirmation. Browser simulates a response lost after persistence. |
| Copy and follow up | Copy uses the latest verified version. An optional exact follow-up goes to the private workspace. | Compiled fixture verifies changed-draft refusal, a single task and zero outbound fetches. |

### Owner commitment with an exact Notion or Drive document

| Document body flow | Contract and verification |
| --- | --- |
| Selected item | Verify the connected account and saved source scope before reading the selected body. Check permission and provider version again before sending candidate lines for interpretation. Signed Telegram fixtures exercise missing scope, wrong Drive folder and exclusion of foreign or completed Notion blocks. |
| Proposal and confirmation | The handler accepts a literal unchecked item or first-person commitment. An explicit deadline must use YYYY-MM-DD. A wrong model span cannot replace the grounded task. Save requires a second owner message and an unchanged body digest. Signed tests exercise a changed body without a version change, a fabricated task and exact citation on request. |
| Outcome | The saved task and exact source use the existing commitment and action registries. Signed Drive cases preserve separate Calendar approval and idempotent provider readback. Model deployment uses the signed service role with its own contract check. |

| Component | Contract | Verification |
| --- | --- | --- |
| Private model selector | Admit a typed capture with a named provider and direct link in owner web or paired Telegram. Select the document review tool with a neutral request. Continuing the typed review keeps previous turns, the supplied link and the task out of the selector. | Signed Telegram requests and confirmation assert the isolated model inputs. |
| Document adapters | The registry admits a supported provider. Read only the selected ID's metadata with the authorized connection and existing imported scope. Record a caption, exact ID and the reviewed version fingerprint. | No scope produces no provider request. A Drive file outside the selected folder yields no review. A modified Notion page or Drive file requires a new review. |
| Confirmation and status | Use the existing atomic commitment capture. Confirmation independently rereads the selected version and passes its current scope and credential guards into the same transaction. A fresh status can cite the original evidence and an independent action receipt. | Signed Telegram confirmation keeps the exact deadline and original source. The Drive fixture approves one Calendar write, reads back the exact event and completes the linked task. Revocation hides the original citation and avoids further provider calls. |

## Group plan format and place

| State | Contract | Verification |
| --- | --- | --- |
| Proposal | The proposer submits a time inside the current shared availability, plus the format and its displayed place. Older time-only plans remain readable and show their missing format. | Signed two-member browser displays the exact new proposal and separate personal preferences. |
| Changed proposal | A change to time, format or place creates a new plan ID and clears its votes. Each vote applies only to the displayed current proposal. | Test a format or place change without moving the time and refuse a delayed vote for the old proposal. |
| Calendar review and receipt | After agreement, the group record and its revision authorize a private calendar review carrying the same displayed location. The Google readback must return that exact location. | Compiled fixture refuses a wrong provider location and verifies only the matching record. |

### Owner inventory and cross-chat commitment status

| Component | Contract | Verification |
| --- | --- | --- |
| Private selector | A typed owner web or paired Telegram request admits the read tool. The ordinary turn router sees whether a current list is available and masks saved inventory output in its history. Reads require a genuine owner turn. | Signed Telegram requests inspect model input and record ownership. |
| Inventory and selection | List six confirmed active or snoozed records in deadline order and paginate from a stable cursor. Keep positions in the current chat for 15 minutes. The confirmed record and originating conversation must still exist. | The signed fixture lists one page, reads a selected record after another turn, pages forward and rejects a removed confirmation. It excludes another owner and an unconfirmed record. |
| Named status and pending review | One exact literal title can open status or a scoped approval without an inventory. Check the originating confirmation, its privacy fence and the current exact action. Reject ambiguous names, model-invented names and foreign or unconfirmed records. | Signed Telegram checks the task by name before listing, reopens its cross-chat draft, then verifies the original Calendar event and exact source. A duplicate title shows no button. A completed task no longer has an approval to reopen. |
| Verified outcome | Resolve the current status against the exact stored origin and reuse its action receipt and source checks. Bind the reply to the current record, earlier list and paired Telegram identity. | An owner web turn saves a Gmail-sourced task and drafts Calendar. Telegram opens it while waiting, then shows independently verified completion and both exact sources when requested. The fixture sees one provider write after approval. |




### Schedule from a private Telegram image

| Stage | Contract | Verification |
| --- | --- | --- |
| Admission | A linked owner's photo or image document enters the existing webhook queue. A stranger's image is not stored. A captionless or forwarded image is recorded as a reference and answered with nothing. | `site/tests/telegram-image-scheduling.test.ts` through `webhookRequest`: stranger, forwarded caption, forwarded text. |
| Binding | Caption, explicit reply, or one recent captionless image for the exact deictic request. Several recent images, or an album caption, ask which. An expired window, a claimed image, a former chat or a changed privacy revision never supplies an image and is never downloaded. | Fixtures assert zero `getFile` calls, an empty router attachment list and no extraction for each stale case, and the exact bytes for the named image. |
| Media | 4 MB, JPEG, PNG, WebP or GIF, signature checked. Empty, oversized, unsupported, mislabelled or undownloadable media gets one notice and reaches no model. | Fixture per case; a duplicate delivery sends no second notice. |
| Turn | The image is stored inside the durable turn and passed to `ask`. The workspace router is offered `clarify_request` and `review_sourced_calendar_event` only. The extraction receives the bytes as `input_image`. No provider write happens in a review. | Fixture asserts the exact tool list, the base64 payload and zero non-GET Google requests. |
| Intent | "Schedule this" with a dated invitation reviews a calendar copy. An explicit provider booking with an accepted attachment states the limit for either model selection or a temporary failure to route. A slot only on offer asks copy or booking before any draft. | Signed caption and reply-to-image replays assert that an already uploaded poster stays attached with zero extraction, drafts or writes even when the model asks for it again or has a temporary outage. A Calendar outage still asks the owner to retry. |
| Approval | The model selects whether to handle "Prepare calendar draft", a correction or cancellation for the existing review. The handler applies the literal request and checks current evidence and expiry. A Calendar write still needs Approve & run and an independent read-back. | A clarification retains the review and makes no change. A stale review cannot draft. A lost acknowledgement stays `unknown` until `reconcile` reads the event back. The same callback cannot write twice. |
| Failure and cleanup | A storage error leaves the update pending for Telegram's retry. A definite selector failure sends one routing notice and releases the upload. A reader error or the third failed attempt sends one media notice. A re-link during download retires the turn. Disconnect removes all references. | Fixtures cover temporary storage, selector outage and explicit retry, deleted upload, mid-download re-link and disconnect. |

| Media binding and replay | Provider verbs need an explicit calendar destination. An unresolved slot intent survives each correction until the owner expressly asks for a calendar copy. A committed turn replays before image resolution. Media payloads and references have bounded lives with tombstones. | A standalone meeting request adopts no image. A rejected send replays the same review even after image expiry. Redelivery and drain retire a stale payload. Privacy change during download retires the turn. |

Status: implemented and verified with fixtures only (synthetic JPEG and PNG bytes, fake Telegram, model and Google). No live Telegram, model or Calendar run was made. Not covered: a live model's reading of a real poster, PDF or other document types sent in Telegram, and albums as one multi-image review.

### Reopen a linked review in Telegram

| Component | Contract | Verification |
| --- | --- | --- |
| Turn router | Choose a typed inventory operation alongside ordinary replies and provider reads. Send only page availability to the model and mask inventory replies in its history. | The signed case asks what the owner still owes, switches topics, then asks about the second item. |
| Commitment reader | Validate the literal numbered position against the latest visible unexpired view. An invented or ambiguous number and a retired latest page do not fall back to another item. Resolve the original instruction and one current action. A terminal action or ambiguous workflow yields no approval. | The signed case rejects an invented slot, an ambiguous slot and a fenced latest page. It also reopens an existing Calendar draft from another chat without a provider write. |
| Telegram adapter | After the receipt commits, authenticate the original owner, exact linked action and current scope before and after inspecting its destination. Bind the existing challenge to that receipt, pairing, payload and exact message. | The signed test changes the link after the card was sent. The old button is refused. |
| Action store | On a tap, revalidate the scope. Check its authority inside the existing approval and execution writes. Keep the ordinary revision, destination, validity, lease and receipt checks. | The Calendar fixture changes the link while the provider duplicate check is outstanding. The send is fenced. Opening a fresh review and tapping it twice yields one independently verified provider write. |

### Bind a direct action from another owner chat

| Component | Contract | Verification |
| --- | --- | --- |
| Direct outcome resolver | A durable typed owner turn must name the confirmed commitment and one positive exact condition for a direct action reviewed in this chat. Matching titles in the current chat get priority. An ambiguous owner-wide match requires disambiguation. | Signed Telegram tasks reject duplicate commitments and invented Calendar titles. A commitment saved from the exact Gmail message can link to a separately reviewed Telegram Calendar draft. |
| Binding and approval | The current acknowledgement and original commitment revision commit together. A temporary D1 claim evaluates the exact compound proof within that transaction. For a cross-chat link each proof retains its own starting conversation. The existing one-use approval checks that linkage and the exact action at execution time. | Removing the commitment’s original conversation after reopening its scoped approval blocks the old button. A valid replay writes one event. |
| Settlement and observation | Readback and notifications reuse both scopes and the original paired chat. The owner can stop or restart a direct watch in its linked action chat. | Signed fixtures recover a lost Calendar result with readback only and quote both exact sources on request. A paired Task watch ignores mismatched provider records, supports stopping, and completes once the original account reports success. |

### Recover a direct action linked across private chats

Save a commitment in one private chat, then link it to a reviewed action in another. If a web approval leaves the provider result uncertain, the scheduler checks the exact action after the existing grace period. It marks the commitment done only when the original receipt verifies the chosen finish condition. Telegram sends one notice to the original paired chat after quiet hours. An already verified receipt can settle the commitment without another provider read. Forgetting either chat’s evidence stops recovery.

| Check | Expected result |
| --- | --- |
| Lost Notion or Calendar readback after approval | Reconcile the original action. Never repeat the write. |
| Lost Google Tasks response after approval | Search the approved list for one matching execution marker, then verify the live task by ID. A deleted, changed, unavailable or ambiguous Task keeps the plan open. Report the exact provider link when available. |
| Verified result during quiet hours | Settle the commitment and send one notice after quiet hours. |
| Original commitment chat forgotten | Perform no recovery read and send no result notice. |
| Action and commitment in the same chat | Use the existing watch and preserve its receipt. |

### Review a linked commitment in ordinary language

| Component | Contract | Verification |
| --- | --- | --- |
| Link intake and turn router | Expose a typed stated or extract operation for one exact direct link. The selector has only current owner wording and redacted link labels. A quote, refusal, invalid target or multiple candidate links cannot authorize extraction. | Signed Telegram tests use informal requests and inspect scoped model inputs. A fabricated field, negated request, quotation or competing links make no provider read. An unrelated message returns to normal chat. |
| Existing provider adapters | A stated task uses literal owner fields and metadata only. An extraction uses the current authorized body and existing bounded interpretation. Saving still rechecks the original proof. | Signed Gmail, Notion and Drive cases test both modes, revocation or source changes, original evidence, and separate exact Calendar approval and readback. |
| Telegram source sharing | Requesting use of a source is separate from asking to see a source link. | The signed Gmail case uses the provided message as evidence, then requests its exact link in a later status question. |

### Draft the commitment from a selected owner email

| Component | Contract | Verification |
| --- | --- | --- |
| Gmail adapter | Only read the exact linked message under the current owner scope. Share the inline MIME decoder with the student flow. Require Gmail's Sent label or a single direct recipient matching the connected mailbox. | Paired Telegram fixtures reopen a sent promise and a directly addressed request. A different recipient yields no model call. Attachments and forwarded content are excluded. |
| Candidate interpreter | The separate bounded call receives current plain text and direction only. Accept one literal task from a current sentence with an explicit promise or request. Interpret relative deadlines from the email date in the owner zone. | The fixture rejects an invented task, omits a forwarded injection from the prompt and verifies the exact date after a day has elapsed. |
| Review and confirmation | Save the task only after the owner confirms and Oron rereads the same body. Keep the message reference and digest. Show source links in Telegram when requested. | The signed case rejects a changed body before confirmation, saves once after a valid recheck and keeps the exact source link. The metadata-only flow still passes. |

## 2 December · Student Calendar cancellation lifecycle and checks

The exact event comes from the private student record. Review uses the current record version and Calendar connection. The existing same-account OAuth permission enables explicit confirmation. Confirmation moves the record to checking atomically and spends the write token once. A second exact read checks the marker and ETag before dispatch. Google HTTP 412 records a refused attempt. An interrupted request, absent event or wrong returned ID keeps checking open. A matching cancelled tombstone settles a seven-day receipt. Discarding the review before dispatch restores the previous verified event.

| Component | Contract and expected changes | Stable behavior and verification |
| --- | --- | --- |
| Student Calendar panel | Present one current action state and send exact review, approval or readback requests. Render removal effects and receipt separately. | Existing create and move screens keep their controls. Signed Chromium verifies explicit review, account authorization, confirmation and receipt. |
| Student event route | Validate phase-specific keys and derive the event ID from scoped state. The finite actions stay in the existing signed route. | The route adds two operations. Existing request shapes keep their behavior. Signed cases reject peer, stale and substituted data. |
| Event state and storage | A versioned, encrypted per-student record owns the review, OAuth token and result. An exact state change burns write authority before contacting Google. | Reuse the existing account binding and database compare-and-swap. Fixtures cover discard recovery, a competing ETag, concurrent approvals and GET-only recovery. |
| Calendar adapter | Translate exact-ID snapshot, conditional delete and tombstone read into bounded requests. The layer uses the same provider and existing private auth. | Create and move keep their existing reads and writes. Compiled tests cover HTTP 412, exact source identity, absence and a mismatched tombstone. A signed-in student provider check remains open. |

## 2 December · Recipe ingredient preview and grocery selection

Recipe link → bounded read → matched and unmatched ingredients → explicit product and pack selection → existing quote review. The preview never infers retail pack quantities, asks for product prices or writes a basket record.

| Component | Contract and expected changes | Verification |
| --- | --- | --- |
| Recipe publisher adapter | Canonical fixed-origin URL, publisher access rules, bounded content read and exact article ingredients. Changes to publisher markup belong here. | Synthetic article and bounded read cases, plus one direct read of a public example. |
| Student recipe projection | Interpret original ingredient lines against the current catalogue aliases. Keep units, alternatives and unmatched text visible. | Signed compiled checks validate allowed actor, normalized URL, no quote side effect and revocation during the read. |
| Grocery panel and quote | A fresh preview clears previous selections and acknowledgments. The student selects a product, a pack and quantity explicitly. | Chromium exercises the transition into the existing quote without replacing the typed basket flow. |


## 2 December · Student apprenticeship watch lifecycle

| Stage | User experience | Implementation and test contract |
| --- | --- | --- |
| Review | Choose the named GOV.UK feed, cadence and private delivery destination in the workspace or Telegram. | Review binds the exact topic and actor. No custom URL or publisher query. |
| Active baseline | Oron confirms the watch and starts quietly. | The first scheduled read records recent IDs. A provider error retains the old boundary and verified time. |
| New announcement | See the headline, feed timestamp and original GOV.UK link with licence attribution. | A newly observed ID must have an eligible timestamp. The existing quiet-hours queue and transport claim send a held alert once. |
| Pause or end | Pause from the workspace or by replying to the exact Telegram alert. | Existing scoped controls and optional expiry prevent further runs and delivery. |


## 2 December · Review a changed study step in Telegram

| State | Student interaction | Durable behavior |
| --- | --- | --- |
| Current check-in | Reply with “change my next step to read two pages”. | Recognize deliberate wording for an active daily or weekly study goal. Check the exact private sender, delivered message, active binding and occurrence. |
| Pending | Compare the current step and proposed step. Reply to the original check-in with the displayed confirmation or cancellation code. | Store only a sealed draft, its short code, expiry and inbound update cursor in the delivery receipt. Each newer proposal replaces the previous code. |
| Confirmed | Read the acknowledgment and continue on the same check-in schedule. | Claim the exact draft and goal version in one write. Keep any due time, history, quiet hours and provider receipt. |
| Canceled, expired or stale | Keep the current plan. | Revoke the draft. Cancellation and timed cleanup retain the update cursor until the receipt changes. |


## 2 December · Complete a shared task with a handoff

| State | Member interaction | Durable behavior |
| --- | --- | --- |
| Open and assigned | Enter a short optional handoff note and choose Mark done. The field explains that joined members can see it. | Check joined membership, assignment and the exact board revision. Validate the single-line text and resolve the author from the session. |
| Done | Joined members see the completion and any note after refreshing. | Keep completion immutable. Only the author can withdraw its note, and the task stays done. |
| Author leaves or is removed | Remaining members still see a completed task. | Retire the former member’s note and attribution in the same write as the membership change. Invited and former members cannot read group task contents. |


## 2 December · Review a public Luma event before adding it to Calendar

| Stage | Student experience | Implementation contract |
| --- | --- | --- |
| Before check | Paste one public Eventbrite or Luma event link, choose a display time zone and ask Oron to check it. | No list discovery, page request or model call before the explicit read. Legacy lu.ma URLs resolve locally. |
| Snapshot | See the verified title, times and published venue with a source link and checked time. | A single bounded exact page and the publisher’s robots controls determine eligibility. Public status and scheduled structured evidence are required for Luma. |
| Review and save | Correct the fields, approve a calendar download or open the separate Google Calendar review. | Current actor, active revision and expiry gate export and provider writes. Snapshot metadata stays in review. Google receives only approved private event fields. |
| Expired or unavailable | Select a fresh listing if the page or publisher access changes. | Replaced, revoked, ambiguous or unavailable sources yield no usable review. |

## 2 December · Review a public education deadline

| Stage | Student interaction | Implementation contract |
| --- | --- | --- |
| Read | Paste a public education deadline page and choose to check it. | Fetch the supported, exact page after consent. Separate distinct published deadlines. |
| Select | Choose a source excerpt, enter the task, then check or correct the date, local time and time zone. Pick a follow-up if useful. | Keep the publisher's evidence unchanged. Missing times remain blank in the candidate. Bind all editable fields to the selected source and current student. |
| Approve | Save the exact private commitment or cancel the review. | Keep one active approval. Reject expired, replaced and cross-student tokens. Retrying an accepted approval keeps one commitment. |
| Reopen | Open the saved commitment to see its source, excerpt and check time. | The approved task and follow-up use their existing lifecycle. Corrections preserve the original source evidence. |

## 3 December · Durable turn queue and local-time checks

| Operation | Contract | Verification |
| --- | --- | --- |
| Admit and claim | Preserve queue capacity and FIFO among open turns. Use the fence from the same statement that grants the lease. The claim index limits its lookup by owner, conversation and open status. | SQLite-backed conversation suite and a bounded transition model. The queue benchmark seeds short and long histories, completes one turn exactly once, and verifies receipt replay through the same entry points. |
| Reopen a saved result | Replay the existing receipt without generating another response. Preserve older turns and receipt fields across migration. | Run the same assertions against the pinned release and candidate migrations, then compare p50 and p95 completion and replay and record SQLite page counts. |
| Schedule through a clock change | For gaps, select the first valid local minute. During a repeated hour, defer an active quiet window to its earliest future end. | Generated wall minutes span real hour, half-hour and whole-day gaps, with repeated-hour quiet-window cases and scheduler fixtures. |

## 3 December · Calendar review and offer handoff

| Operation | Contract | Verification |
| --- | --- | --- |
| Matched sourced Calendar review | The router gets a fixed confirmation of the exact review binding with the scoped control. Only the handler accesses the review or changes a draft. Approval is a separate action. | Caption and split Telegram photo cases read a synthetic image through the model, prepare one draft, and write exactly once to the fixture Calendar after repeated approval delivery. Provider booking controls create no draft. |
| Follow up on checked availability | Select an exact current offer. Persist explicit empty results and keep older incomplete records from becoming a legacy fixed candidate. | A seeded legacy failure followed by “book that slot” returns a clarification with no provider read and no draft. A positive legacy fixture can draft after its normal fresh check. |

## 3 December · Check a ride after opening Uber

| Stage | Rider interaction | Implementation contract |
| --- | --- | --- |
| Prepare | Review the pickup and destination, then ask for the Uber link. | Bind a new local handoff ID to the reviewed route. The rider controls when and whether to open the link. |
| Return | Ask “Check my last ride handoff” in the same private chat. | Show the latest place labels and report state, even after other conversation turns. |
| Report | Use one displayed command for booked, not booked or unsure. | Require the exact current ID and stick to the rider’s own reported result. A duplicate leaves the same outcome in place. |
| Unsure | Check Uber Activity before requesting another ride. | Keep the report available without fetching a fare or asserting a booking. |
| Clarify | Oron asks a short question if it cannot place the turn. | Model dispatch receives an isolated request. A clarification, rejected operation or forwarded copy cannot record a result. |

## Linked vault retrieval

The vault route and an explicitly selected vault scope admit only currently authorized candidates. The adapter reads the Obsidian Markdown captured by the bridge. It resolves path-qualified targets, safe relative targets and unique names or aliases. Body links inside fenced examples, inline code, comments and embeds are ignored. Catalog pages supply no traversal edges. The ranking policy allows three seeds, three hops and 24 visited notes. It reserves up to three of the usual eight context slots for linked passages when lexical matches fill the budget, gives originals priority, and preserves the wider excerpt for a direct match. Declared raw evidence must be present, eligible and at least as old as its wiki summary. Original evidence takes priority in synthesis. A summary and the evidence it cites count as a single line of support.

| Component | Contract and extension | Verification |
| --- | --- | --- |
| Vault adapter | Normalizes paths and reads links from imported vault notes. An additional capture format would enter through a separate adapter. | Block and inline properties, nested lists, path ambiguity, and rejected traversal from code and embeds. |
| Traversal | Expands the authorized shortlist without fetching new documents. It returns existing source records, evidence IDs and optional target headings. | Three-hop evidence found beyond keyword matching, scope caps, absent and changed evidence, cycles, and a 200-note stress case. |
| Chat and reviewed workflows | Supply bounded passages to the existing private prompt or the saved-source reader. Their citations and provenance use current source revisions. | The chat and reviewed reader tests create real saved notes in SQLite and check citation URLs, strict source selection, revocation, same-path account isolation and a revision change during synthesis. |

Retrieval uses the latest successful vault snapshot. A rename publishes the new path and fences the previous path in the same transaction. A local edit is visible after the next successful scan. Graph resolution is limited to the existing scoped capture window.

## 3 December · Continue a sourced Calendar review

A recognized draft, correction or cancellation control addresses the confirmed review in the same chat. The model selects the sourced Calendar tool with a fixed binding instruction. The handler validates the existing review before preparing or discarding a draft. An approval callback is still a separate action. Caption and split-image tests assert the raw routing context and run a simulated duplicate approval with exactly one Calendar write.

For an owner invitation, verified evidence can resolve the existing event or prepare the exact draft for inspection and approval. The signed chat regression checks complete, pending, cancelled and unavailable evidence, request ID replay, and one verified effect after explicit approval. [Current route and pinned replay](oron-engineering-20261203/invitation-workflow-retirement.md)

## 3 December · Follow the channel that published a YouTube video

| Stage | User interaction | Implementation contract |
| --- | --- | --- |
| Choose | Select YouTube channel uploads and paste a public video link, or ask in chat to watch a video link for new uploads. | Check the format, cadence and destination before reading the video. An ambiguous chat request asks the user to name the desired upload watch. |
| Review | See a link to the selected video and a separate link to the verified channel. | Confirm the exact IDs and explicit public visibility. The watch targets future public uploads. |
| Confirm | Approve the detected channel and the selected notification destination. | Reuse the existing upload-watch approval, canonical feed and silent baseline. |
| Alert | See the date and source link for a new upload. | Preserve deduplication, quiet hours, opt-out and recipient isolation. |

### YouTube public push lifecycle

A saved direct-channel watch registers a bounded local reference on its first authorized check. A new lease reserves its exact subscribe intent in D1 before making one request to Google. An accepted request is still pending. The callback must match the opaque capability, channel topic, intent and challenge window before activating the lease. A short granted lease renews before it expires. Renewal retains the verified activation cutoff while coverage is continuous. A gap closes the old intake and starts a new cutoff at successful verification. Maintenance checks that a saved watch is still active, drops expired internal records and requests unsubscribe when no eligible reference remains.

| Component | Stable contract and extension | Evidence expected |
| --- | --- | --- |
| Protocol adapter | Fixed Google endpoint and topic. HMAC-SHA1 over bounded exact bytes, accepted only with the channel and video IDs in the Atom notification. Source URLs are regenerated from the verified IDs. | Schema, malformed or foreign evidence, signature and old timestamp fixtures. |
| Lease and inbox | The existing records table stores at most 60 private leases, 32 watch references and 100 entries per channel under an internal scope. The notification path deduplicates by video ID, bounds retention, and acknowledges a bad HMAC without storing the body. Atomic compare-and-set coordinates verification, renewal and concurrent notifications. | Wrong challenge, provider 503, verified start, replay, uninterrupted renewal, lapse and unsubscribe. |
| Owner and student runner | Both read the same publisher snapshot. The watch's own start or resume and the current subscription activation bound event publication and arrival. A verified empty mailbox confirms a quiet baseline. An unavailable one keeps prior observations and schedules a retry. | Signed chat or workspace review, recipient scope, approval controls, restart, quiet baseline, one unattended alert and one replay. |
| Settings and source views | An exact keyless channel review shows that push must be verified. Existing video-link and keyed watchers continue through the official Data API. Older saved channels can adopt a verified push source on a successful check. The original video link and date appear for an accepted public event. | Browser flow and opt-in production callback check. |

Signed push events report first-seen videos with a publication time after the active watch cutoff. Google does not attach an event type or guarantee that an item is still public by the time an alert appears. The alert preserves the source link and publication date. Receiving the provider's challenge proves subscription verification. A real qualifying notification is needed to establish live end-to-end delivery.

## Workspace history and recall verification

| Entry point | Contract | Evidence |
| --- | --- | --- |
| Page messages | Project attachment scope across timestamps and cursors without updating history. | SQLite conversation tests and pre/post migration checks on local D1. |
| Hydrate ranked parent conversations | Recheck each eight-match group with one owner/kind-scoped read, sharing duplicate parent pointers and preserving rank positions. A missing or newly foreign parent drops its own matches. | The fixture gates hydration after ranking, deletes and replaces parents, verifies two bounded groups, and checks the numeric legacy parent case. |
| Resolve adjacent history | Use the immediate tuple neighbor in the owner’s conversation. Check role and private admission before applying strict attachment and selected-source scope in the same snapshot. An excluded immediate row ends that adjacency. | SQLite fixtures exercise both directions, ties, legacy scope, a changed neighbor before lookup and incompatible stored claims. The signed chat benchmark compares model history and persisted receipts with prior eligible conversations. |
| Strict recall | Apply the identical attachment boundary, then check source selection; test the immediate neighbor independently. | Generated conversation store regression across six encodings and tied timestamps, plus frozen/candidate paired timings. |
| Student read routes | Keep initial feature and grant checks, request semantics and each existing post-read recheck. | 127 local route cases and 389 exact comparisons through the exported HTTP handlers. |

## Reviewed provider settlement

Approve exact payload and connection → claim the single execution → persist verified completion or a recoverable outcome. A concurrent read can supply verified proof or leave the attempt unresolved. A definitive Calendar rejection settles the action and releases its reservation in one transaction. If the first claim failed before sending, cancel the old approval and review a new draft for the same event. The recovery fixtures cover stale workers, competing clicks, retained verified receipts and interrupted database writes.

## Saved-source lookup and refresh verification

| Entry point | Contract | Evidence |
| --- | --- | --- |
| Chat, named artifacts and wiki sampling | Enforce the exact current source and bounded projection. Preserve tied capture order and scope. | Local D1 migration comparison and seven paired SQLite workloads. |
| Refresh | Publish parent and current documents in one batch. Remove old rows only for the same source while that revision is current. | Real D1 refresh fixture and paired 150-document reindex runs. |

## Read and attachment cleanup verification

| Entry point | Contract | Evidence |
| --- | --- | --- |
| Student read APIs and panels | Keep read guards, ticket compatibility, latest request, field validation and focus. | Signed HTTP differential, browser comparisons and unchanged route fixtures. |
| Bounded responses | Keep budgets, cancellation semantics and provider-specific decoding and error shape. | 42 exact fixture comparisons and normal Apple, public page and feed suites. |
| Attachment cleanup | Apply the exact saved intent. Rotate pending fails and retry without duplicate model or upload work. | Generated local storage and native multipart route fixtures. |

## Commitment confirmation read verification

| Entry point | Contract | Evidence |
| --- | --- | --- |
| Inventory and exact named read | Return the same pinned or legacy receipt for exactly the current confirmed commitment. | SQLite migration comparison, exact frozen result digests and paired local D1. |
| Saved ordinal | Keep the chosen receipt and revalidate the commitment and chat. | SQLite fixture with parallel legacy confirmations and fixed ordinal pointers. |

## Compare durable draft and owner watch transitions

| Entry point | Contract | Evidence |
| --- | --- | --- |
| Resume a workflow | Read the same review key after an interrupted draft acknowledgement. Preserve the invocation cap and the connection and cancellation fences. | Local workflow faults, a real changed-connection control and concurrent resumed claims. |
| Owner watch check | Preserve provider and rendering boundaries while sharing matching claim, receipt and send order. | Exact stored-output and wire comparison against the pinned Git implementation. |

## Concurrent readback and recall

A verified provider read can finish after a different check reported an unknown result. The same action can then show its saved verified receipt and its existing provider operation is never retried by a status check. When context has been forgotten, the next turn excludes affected recall even when unaffected messages from the same history can still inform the reply. The final saved result rechecks its own lineage.

## Approve a Calendar replacement once

Two confirmations of the same current approval can reference the same replacement reservation. The attempt that claims it first owns the provider write and receipt. The competing request encounters an action conflict while the saved result remains available. An exact stranded hold from the old pre-dispatch failure can be recovered under a newly reviewed approval. The prior failure remains visible in its history.

### Preserve reminder order through old history

The due selector reads at most twenty eligible reminders in exact effective due and ID order. Completed and dismissed history has no index entry. Snoozed items use their saved snooze time. A malformed row can still be skipped safely during migration and scheduling. Existing quiet hours, proof requirements and replay handling continue to decide whether a read candidate is sent.

### Reviewed open-commitment counts and private timeline

The agenda review, confirmation receipt and encrypted schedule represent commitment inclusion as an optional true flag. Existing schedules without the flag continue with the same eligibility and copy. A reviewed schedule sends only an aggregate into its bound private Telegram chat. It exports no commitment details. The independent private Day projection continues to show the original commitments and uses their confirmed deadline or follow-up in the selected day.

| Component | Contract | Verification |
| --- | --- | --- |
| Private timeline | Only unfinished saved commitments. Render an explicitly stored deadline and a distinctly timed follow-up in the selected time zone. Equal timestamps yield one row. Preserve the original identity at the scheduled time and keep the reminder label for legacy records that store only one reminder time. | Signed Day fixture, selected-date conversion, edit or close and peer isolation. |
| Scheduled count | Count each still-open commitment at most once. Include deadlines before the end of the chosen day, including overdue ones, and follow-ups inside the day. Keep separate reminder, study goal and workout counts. | Signed review, overlapping times, overdue and tomorrow, explicit opt-in, older schedule, completed and dismissed exclusion. |
| Consent and delivery | The count is evaluated at the scheduler's attempt, respecting the reviewed chat, grants, quiet hours and per-day receipt. A change to the scoped record set suppresses the old observation. If an unreadable private record can affect the aggregate, label it unavailable and keep the ordinary available counts. | Late change, checked zero, unavailable status, peer denial, two unattended wakes and duplicate suppression. |

## Retain watch refresh and public provider behavior

An aborted or superseded list response cannot replace the current watches or retire a newer review. Public social watch checks still apply each provider’s exact scope, redirect, policy, throttling and invalid-content behavior before changing a baseline. The exact replay covers successful posts, unusual URLs, response sizes, timeout and robots outcomes for both adapters.

## Retain exact Telegram photo selection across busy chats

A reply to a specific photo can resolve it within its normal retention window even after many arrivals. A short typed request pointing at an image asks the owner to choose when multiple eligible photos exist. Forwarded or ineligible images never change the set of implicit candidates. Cleanup that resumes after a re-link preserves the currently linked chat’s images. The image review still goes through separate draft and provider authorization. The crowded-image replay verifies the exact image after 24 newer uploads and a single receipt after approval.

## Keep student model approvals and recovery behavior stable

The student use cap still allows eight operations per quarter hour under the current saved grant. Gmail draft suggestions and summaries keep their separate response requirements and failure messages. Scheduler action recovery still chooses its four entries in the exact existing order before checking current proof and sending a notice.

## Keep a newer Telegram link during an older disconnect

A newer pairing keeps its saved connection and media if an earlier disconnect completes late. The older request reports a conflict. Concurrent edits to independent preferences survive a successful disconnect. A provider error leaves the saved connection available for an explicit retry. The application cannot guarantee which webhook remains at Telegram if another setup operation overlaps a delete already in flight for the same bot.

## Workflow history and response stream verification

Workflow history checks cover cross-owner records, absent and legacy numeric keys, equal timestamps, replay immutability, stale and current run fences, and D1 migration. Ordinary and large accounts are measured separately, with query plans, rows read, and write costs.

Connector fixture replays compare exact outputs and reader side effects for empty, split, invalid and oversized payloads. Calendar and Gmail fixtures exercise their normal read entry points without contacting a provider.

## Check Telegram readiness under concurrent setup

Normal signed HTTP fixtures hold provider calls during credential replacement, disconnect and unrelated edits. A stale response returns conflict and leaves the newer connection's readiness untouched. A provider refusal or unknown acknowledgement cannot file a verified local receipt. The exact-retained-image property varies newer upload counts across the former 20-row boundary.

## First workflow response compatibility

The append fixture covers immutable replay, same-owner duplicate request IDs in different conversations, exact owner and role, and head changes with equal timestamps. Compare ordinary and high-history cases and preserve the outcome digest. Archived migration 0011 in the isolated candidate is still pre-release.

## Verify deferred Telegram settings operations

Exercise the signed Settings API, integration check, and pairing webhook while the provider has not completed. A late token replacement, disconnected link request or obsolete code cannot re-establish the prior pairing. An unrelated preference remains present after verified token replacement. A fresh code pairs the current bot and is then deleted. The signed Settings handler preserves simultaneous unrelated writes and rejects token replacement if its captured generation changed before the provider check.

## Verify workspace evidence and provider compatibility

Whole signed workspace responses retain their ordered, exact evidence. Synthetic owner Gmail and Calendar replay exercises incomplete and approved invitations, MIME traversal limits, and redirects. The current YouTube subscription receives signed WebSub callbacks or uses the configured Data API.

## Verify active YouTube upload routes

The current watch tests preserve exact channel scope, signed keyless callback verification, and the rule that a missing Data API key causes no unauthorised fetch. The historical parser-specific cases reproduce from the pinned Git archive.

## Verify workspace evidence and read cost

Normal workspace requests cover ordinary and large histories, duplicate and foreign references, rejected or malformed source data, expiry, sync generation, and exact content hashes. Compare the complete response body and record statement count, rows read, and cold or steady-state latency.

## Verify Gmail message and Calendar evidence projection

Synthetic owner Gmail and Calendar evidence replays cover part ordering, empty plaintext, links crossing HTML part boundaries, malformed data, and traversal limits. Compare output, error class and provider requests through the original readers.

## Test consent interleavings and retrieval pressures

The signed owner callback rejects an exchange when the owner disconnected or started a newer consent before settlement. Other submitted settings survive provider completion. A stale error handler can clear only its own claim.

The normal chat replay compares ordinary and large selected-note sets. Verify owner, source kind, current revision, nonce and expiry, and compare ordered model evidence and semantic response across frozen and pinned code.

## Verify a natural Calendar follow-up

Send a signed Telegram schedule request with an ambiguous offered poster. Mixed provider booking and Calendar instructions retain the intent question, including a waitlist and Calendar that share one verb. Negated or empty selections also retain the question. Ordinary periods in a time or venue name preserve a valid selection. A single explicit Calendar instruction shows the selected session from the same image. Verify zero writes and no action before Prepare, followed by a draft that still requires approval.

## Verify memory conflict status and resolution

Exercise the signed memory learning status with current, retained, foreign and stale evidence, and verify the visible results within the fifty-conflict window. Hold an acceptance or dismissal before its write and let the opposite decision commit. The stale request fails without changing the memory or recording another version. A failed transaction leaves both the conflict and the original memory available.

## Exercise expiry around reviewed acceptance

Hold a signed acceptance after an eligible source read until the source expires. The update must leave the memory, version history and pending review untouched. If the source expires after the update was admitted, the transaction still records its history and consumes the exact review.

For automatic learning, advance the clock when the pending mutation reaches D1. Creation, update, conflict creation and provenance rebase must leave the previously stored state untouched once the source expires. Verify that an intervening duplicate leaves both the original memory and the version history unchanged. Force a version insert to fail and check that D1 rolls back the preceding memory update.

## Measure a follow-up that leaves booking intent unresolved

Use the same signed image and owner reply against the frozen, immediate parent and candidate revisions. Check that the reply and stored unresolved review match, the uploaded bytes stay bound to their owner, the owner’s follow-up is retained, and no draft or provider write occurs. An explicit Calendar choice must still reach vision together with those earlier details.

## Check Card variants through hydration and interaction

Render each public Card export as the default element, a custom element and a custom render callback. Compare the original markup and hydrated DOM. Verify class and prop precedence, handler composition, ref delivery, and equivalence of the `CardContent` alias with `CardPanel`. Run representative owner and student surfaces through the normal browser fixtures.

## Verify wiki index sampling and capture consistency

Exercise a source refresh that preserves the document count, a token replacement at the same revision, and a source becoming ineligible before the reader selects evidence. The compiler must stop before making a model request when its capture has changed. Compare ranked document IDs, full guarded counts, excerpt text, and coverage with the original sample on steady sources. Measure returned D1 bytes and statements as part of the paired compile timings.

## Verify equivalent provider requests and results

Run Google Drive, Gmail and Notion reads against deterministic fixtures. Compare URL, query order, request method, headers, redirects, result shape and safe error outcomes. Include incomplete Drive and Gmail searches, exact Gmail identity, Notion siblings and cursors, and separate request, depth and text limits. Run the standard tests without Git history and reproduce the pinned comparison separately.

## Verify expiry across database reads and writes

Replay the same instant in UTC, positive and negative offsets, and epoch milliseconds. Exercise malformed text, exact equality, and expiry reached while the database write is waiting. Confirm valid evidence still reaches the caller, expired rows do not consume the ranked sample, and malformed source records do not reach memory learning. A wiki compilation admits every page or stores none. Exercise the compiled Worker through Telegram and the signed scheduler with private ride outcomes, workflow receipt checks and cross-chat commitment writes to cover the database expression depth limit.

## Verify watch receipt and lease compatibility

Compare outcomes, request order, raw persisted rows, and sent message bodies across public watch and reminder paths. Include existing leases, missing or malformed settings, malformed legacy receipts, uncertain delivery and quiet hours.

## Student roadmap state machines

These lifecycles are visible in the way Oron accepts an instruction, records its state and recovers after an interrupted response. A transition is authorized by the record and its current revision, the exact enrollment or provider grant, or both. The transition owns the receipt. An AI interpretation may prepare a proposal. The application decides whether the approved transition is still allowed.

| Roadmap | State and transitions | Storage and recovery | Representative verification |
| --- | --- | --- | --- |
| F00 · Workspace access | Unenrolled → enrolled → revoked or self-left → restored with new authority. | Scoped enrollment generation; every write checks the current grant and owner. An earlier review cannot act on a restored workspace. | [Workspace isolation](../site/tests/student-workspace.test.ts) · [Self-leave](../site/tests/student-workspace-self-leave.test.ts) |
| F00 · Telegram binding and receipts | Unlinked → expiring pairing request → incoming private chat proof → reviewed binding → linked → unlink or replacement. Outbound attempts settle separately as sent, not sent or uncertain. | Signed incoming identity and binding version; exact message receipt for reply controls; stale bindings cannot authorize new writes or sends. | [Student pairing](../site/tests/student-telegram.test.ts) · [Unattended fixtures](../site/tests/public-watch-workerd.e2e.mjs) |
| F01 · Watches | Review → active → silent baseline → verified change → optional held alert → recheck → claim → receipt. Pause, snooze, expiry and reviewed deletion govern eligibility. | Versioned watch record stores sealed config, baseline, queue and receipts. A resumed or snoozed watch establishes a new baseline. Source failure retains the last verified evidence. | [Watch lifecycle and races](../site/tests/student-public-watch.test.ts) |
| F01 · Source leases | An eligible YouTube reference opens a pending lease, verifies the callback, renews or expires, and ingests signed notices within the active window. That is independent of the user’s watch and alert states. | Per-channel lease, capability, HMAC material and bounded inbox; references determine whether maintenance keeps the lease alive. | [Callback protocol](../site/tests/youtube-websub-protocol.test.ts) · [Compiled watch](../site/tests/public-watch-workerd.e2e.mjs) |
| F02 · Goal and occurrence | Review → active goal → due occurrence → delivered or held by quiet hours → done, deferred, skipped or missed. Revision, pause and stop can change future eligibility. | Goal revision plus occurrence and attempt receipts. Telegram reply must name the check-in by reply binding. An unconfirmed attempt remains uncertain. | [Goal transitions](../site/tests/student-study-goals.test.ts) · [Delivery](../site/tests/student-study-delivery.test.ts) |
| F03 · Memory and commitments | Memory review → save or correct → forget. Commitment capture clarifies missing details → exact review → unfinished → completed, dismissed or forgotten. Calendar and contact proposals have their own approvals. | Private memory and commitment records use distinct versions, short-lived reviews and retained replay markers. Forget clears the remembered content. | [Memory](../site/tests/student-memory.test.ts) · [Commitments](../site/tests/student-commitment-capture.test.ts) |
| F04 · Agenda and connected actions | Agenda review → enabled schedule → due → empty, deferred, attempted or settled. Connected draft → authorized → executing → verified, failed or uncertain. | Reviewed private destination and source revisions govern each agenda. External action outcomes require the exact provider record; a lost response enters independent readback. | [Agenda](../site/tests/student-daily-agenda.test.ts) · [Compiled Google operations](../site/tests/student-google-workerd.e2e.mjs) |
| F05 · Booking and handoff | Quote → review → provider attempt → confirmation, definitive failure or unknown. Merchant handoff is separate and can record a user-reported outcome. | Encrypted provider quote and configuration witness; an unknown appointment retains its slot hold until exact readback. A ride report carries the user’s report without a provider confirmation. | [Appointment](../site/tests/student-appointments.test.ts) · [Ride](../site/tests/ride-handoff.test.ts) |
| F06 · Journal and Health import | Journal off → enabled → reports enabled or paused. A separate Health import can be reviewed, imported, cleared or disconnected. | Journal revisions authorize changes and reports; individual entries are encrypted. The Health import has its own revision and snapshot. Apple Watch verification is deferred. | [Journal consent](../site/tests/student-journal-privacy.test.ts) · [Health import](../site/tests/healthkit-import.test.ts) |
| F07 · Ledger and bank link | Ledger item review → save, correct or forget. Separate bank consent → opening → pending, connected or unknown → reauthentication or disconnect. | Encrypted ledger holds reviewed versions and replay markers. Bank reads recheck the exact connection witness; stale or partial data remains visible as such. | [Ledger](../site/tests/spending-ledger.test.ts) · [Bank link](../site/tests/bank-sandbox-route.test.ts) |
| F08 · Groups | Invited → joined, declined, left or removed. Members respond to plans; required agreement gates Calendar review. An assigned task can be released or completed; ownership changes require accepted transfer. | Versioned shared group record. Notices recheck membership and individual opt-in before dispatch. Private availability and connected calendars remain outside the shared record. | [Plan transitions](../site/tests/group-plan.test.ts) · [Task ownership](../site/tests/group-task-ownership.test.ts) · [Notices](../site/tests/group-notice-delivery.test.ts) |

For status surfaces, distinguish pending review, work in progress, a known refusal and an uncertain outcome. Give each uncertain outcome the smallest check that can settle it. Keep the approval and provider receipt available to the product and subsequent assistant turns. Tests should exercise one genuine transition, a race against changed authority, and a retry against the same receipt. Track live provider and participant evidence in [status.md](status.md).

### Hoopsfix clothing watch lifecycle

Choose the public product link with size selected → review the exact garment, size, GBP item target and destination → confirm → silently save the first fresh baseline. A price change alerts only when the exact size is in stock and its fresh item price drops from above the target to at or below it. For a quiet-held alert, Oron reads the exact child again before checking delivery permissions. A stale price, mismatched product or unreadable response leaves the last verified evidence visible. An unavailable size resets crossing eligibility when stock returns.

The same review and control surface covers both merchants. Saving a new target keeps the original watch and previously verified observation. Merchant and variant identity stay fixed. Changing the product or size requires a new review.

## Keep 2nd Brain citations current

| Component | Contract | Verification |
| --- | --- | --- |
| Mac scanner | Read the enrolled directory without following note symlinks. Check the inventory again after staging. A genuine empty scan can publish. A failed read or a replaced directory cannot publish. | Bridge fixtures move a file mid-scan, replace a directory with an empty one, and exercise size limits and separately edited app exports. |
| Private vault ingress | Require the Sites service bearer at Dispatch and the paired credential at the Worker. Rotate the service bearer on the Mac without re-enrollment. | The compiled fixture models Dispatch and rejects requests missing either credential. Launcher fixtures cover rotation and omission of both credentials from state and diagnostics. Verify real Dispatch after publication. |
| Vault pairing | Signed owner access grants or revokes an exact fingerprint. The dedicated credential is valid only for vault requests. Rotating it clears the old staging lease. | Compiled HTTP fixtures reject a different owner, missing or revoked credentials, and commit on an older scan after rotation. |
| Snapshot publication | The active lease and complete inventory must agree before atomically updating paths. Old links become ineligible at publication. A retained, content-free marker also excludes old source lineage from future prompts. Retries preserve the committed state. | Compiled Worker with local files and D1 checks edits, renamed citations, deleted originals, old evidence excluded from future turns, intact historical chats, overlapping scans and replay. |
| Retired evidence lineage | A retired source fences only its owning workspace's dependent messages. The recall cap and exact source reference forms remain in force. | Compare guard and recall results across direct and derived refs without forget tombstones. Verify SQLite uses the retired-source index and historic message reads still work. |
| Learning reads during erasure | An unfinished erase prevents publishing an owner learning projection. An intervening completed erase discards the earlier snapshot and reads the current outcome. A correction anchor can make one bounded outbox retry before rereading the committed result. | Hold a learning-list or exact anchor selection during actual pending and completed erases. In the compiled Worker, require the list, outcome detail and anchor to withhold retired content during a failed erase and recover after retry. Check unrelated outcomes and verify repeated anchor lookup records one observation. |
| Workflow lineage during conversation erase | The public workflow result requires exact retained origin evidence. Erasing an origin removes each proved descendant assistant answer under the existing durable erase operation. A provably current independent preview retains its exact text. | Interrupt normal signed deletion of a root with a transitive dependency and cyclic history, then require content-free responses until retry. Check the host thread, list, search, canonical pair and workspace after cleanup. Verify independent messages and emoji preview text, internal run status, and legacy history without a known origin. |
| Chat search chronology | The partial index preserves the exact newest candidate order through timestamp ties and leaves the existing rank and scope rules in place. Modern and legacy rows remain in the same primary table. | Apply the migration to saved records. Compare the complete search response in owner, exact chat and selected-source views. Verify a new append is searchable and an erased conversation disappears. Check common, sparse and empty search plans and timing separately. |
| Shared chat dependency erase | Source, wiki and memory inputs select their existing rows and use the same ordered storage batch. Sources return a deletion count. Memory and wiki erases with an operation ID return the existing durable receipt. | Exercise signed source revocation, memory and wiki deletion with live and stale generations, attachment cleanup failure, preview updates and in-flight writes. |
| Telegram references during source re-link | An obsolete source generation leaves fresh owner references, Telegram retry payloads and the privacy epoch intact. The current generation retires pending media while preserving unrelated text and other owners’ references. | Exercise direct source, dependent memory and dependent wiki cleanup with matching and stale generations. Repeat against an older database before the Telegram updates table existed. |
| macOS scheduling | A one-shot LaunchAgent runs at login and every five minutes. It keeps its local credentials private and saves a bounded status record. It retries failed scans at the next interval. | Fixtures validate the job definition and exercise the launcher with synthetic files and provider responses. Verify recurring execution on the enrolled Mac separately. |

## Verify independent capabilities and Calendar evidence

Gate both capability providers in the signed Actions list fixture to observe that neither request waits for the other. Exercise disconnected, denied and failed combinations, and verify that the exact stored receipt survives. In Calendar replay, compare result shapes, provider requests, deadlines and guard order across agenda, availability, exact-match and invitation paths.

## Verify native slot rendering

Compare the original and candidate for each selected Alert, Alert Dialog, Command, Empty and Input Group export. Render the default case and a caller override for class, slot and role. Check identical server markup, hydrated DOM, refs and event delivery in Chromium. A new native wrapper can supply its own attributes without changes to the shared renderer.

## Verify wiki revisions and publication cursors

Change a wiki note through its authenticated editor within the same millisecond as the previous write, while synthesis is running, and when the response batch is about to commit. The numeric version fences the new response in every case. Receipt recovery blocks an old answer with an exact changed proof and ordinary history remains readable. Exercise old timestamp-only and ID-only receipt shapes.

Compare publication cursor rows and provider requests across first loads, old and duplicate entries, malformed feeds, response caps, quiet-hours holds and released pending notices.

## Verify punctuation after ordinary chat routing

A typed ordinary reply still goes through the existing synthesis and saved reply path. The focused model-first case asserts which router and synthesis operations were used, then compares rendered text and persisted reply for a plain summary, sections, a distinct or duplicate follow-up, question marks and ellipses.

## Verify global style overrides

| Surface | Preserved contract | Check |
| --- | --- | --- |
| Global theme and workspace rules | Keep the import order and scope of each declaration. New themes and breakpoints stay in the existing stylesheets. | For every selector branch, locate a retained later declaration with the same branch text, layer, property and importance. Require identical media conditions or an unconditional later rule. Verify parser admission for each later selector and value. |
| Owner and student views | Preserve geometry, computed styles, visible state, focus and navigation across theme, width, motion and forced-color changes. | Compare the compiled Worker in Chromium on both revisions. Exercise the source picker, image attachment controls, conversation search and settings. Compare request counts, local preferences and persisted records using synthetic accounts. |

Recheck the override pairs if import order changes. A passing browser sample alone cannot prove an earlier rule redundant for every DOM state.

## Verify owner timestamp hydration

Compare the signed owner's initial response with the hydrated transcript in WebKit for December and September messages. A dated label retains the comma, fixed month abbreviation and London daylight-saving conversion. The full title, same-day clock and invalid-input behavior retain their existing contract. When hydration crosses London midnight, keep the server clock until React has mounted the transcript. Then show dated labels against the current browser clock.

## Verify student TfL selection

| Surface | Contract | Check |
| --- | --- | --- |
| Shared search form | Cancel stale result publication, keep each feature's copy and reset boundaries, and retain cycle hold and strict result validation. | Signed Chromium and Firefox search, retry, empty results, and stale responses across Tube, bus and cycle. |
| Provider read and ticket | Preserve gate order, exact provider paths, scoped ticket payloads, and the last authority/expiry check. | Native three-mode fixtures, signed browser routes and the compiled Tube and cycle Workerd cases. |
| Arrival rendering | Keep the same sorted six predictions and mode-specific line, destination, platform and timestamp evidence. | Check that old and new fixtures see the same ordered results and exact public source. |

## Check native and Base UI slot compatibility

Run `node --test tests/ui-slot-contract.browser.mjs` from `site` with Playwright WebKit installed and the v401 application revision available in Git. The test compares both revisions through the same server render, hydration and interaction sequence, once with defaults and once with caller overrides.

| Component | Extension and protected behavior | Verification |
| --- | --- | --- |
| Message and Attachment | A new native leaf supplies its tag and defaults. Root layout and attachment state stay local. | Exact rendered markup, event and ref traces for seven div and span leaves |
| Avatar and Field | The typed primitive receives merged props. Loading behavior, label logic and named exports stay local. | Mounted image, fallback, field and label observed in both cases |
| Collapsible and Radio Group | Shared props carry styles and slot overrides. Disclosure state and selection stay with Base UI. | The content alias keeps its identity, the panel collapses and the second option is selected |
| Alert Dialog | Backdrop, viewport, title and description supply their own defaults. The portal and popup own modal behavior. | Both viewport modes, portal slots, title and description render and hydrate without recovery |

## Recall and component verification

| Path | Required observation |
| --- | --- |
| Single and multi-term history | One case fold per candidate body, literal substring matches and stable ordering through the existing 200-row bound. |
| Selected sources | Nonempty string references must all be selected. Invalid records do not interrupt valid results. The closest ineligible counterpart leaves an empty adjacent result. |
| Exclude private calculations | Both message roles, including old nonboolean flags, follow JavaScript truthiness before ranking. |
| Student image and notice fixtures | Headless WebKit sends multipart bytes to an ephemeral loopback handler. Off-origin requests fail. Each test closes the server and browser. |

## Scheduler response checks

| Case | Required observation |
| --- | --- |
| Ordinary acknowledgement | Only literal true with a successful HTTP response qualifies. Duplicate must be a boolean when supplied. A duplicate cannot have a degraded segment. |
| Invalid success body | Return invalid_response and count a failed tick. Unknown degradation categories reduce to unknown before logging or restart. |
| Throttle or failed persistence | Honor bounded Retry-After even when writing local status fails. Never shorten the configured interval. |
| Transport | Exercise both byte limits at 4,000 and 4,001 bytes across UTF-8 boundaries. Oversized bodies get cancelled. |

## Combined booking and Calendar language

Verify mixed requests before and after an offer through Telegram. A mixed caption exposes the provider limitation. A mixed correction preserves the unresolved question and performs no additional extraction. In either case there are zero writes. Include positive controls for joint names, titles containing action words, ordinary time abbreviations and event URLs.

## Chat disclosure and keyboard checks

| Surface | Expected behavior |
| --- | --- |
| Sources | An empty list renders nothing. The disclosure opens by keyboard, shows the returned link destinations and hides closed links from the accessibility tree. |
| Activity | The busy label remains a status. Enter collapses and reopens the trace. |
| Adjacent controls | Refine retains keyboard focus styling. Refine, Shorten, Copy and the fallback prompt invoke their own handlers across light, dark and reduced-motion layouts. |

| macOS scheduling | A one-shot LaunchAgent runs at login and every five minutes. It keeps its local credential private and saves a bounded status record. It retries failed scans at the next interval. | Fixture validates the job definition; installation and recurring execution are verified on the enrolled Mac separately. |

## F01 · Combine retail and venue reviews

| Review | Verified change | Pending and closed states |
| --- | --- | --- |
| Exact UK retail variant | A fresh in-stock price crosses the saved target. | Editing the target keeps the watch and its last verified price. It clears a held alert for the previous target. |
| Official venue and optional title filter | A new listing matches the title filter after a silent baseline. | Recheck a held listing before delivery. A cancellation or removal keeps it from sending. A reply to a delivered alert can pause that exact watch. |

The compiled scheduler exercises these reviews on the same application build. The browser tests independently verify product settings and the two venue choices in signed student sessions.

## Exercise expiry around reviewed acceptance

Hold a signed acceptance after an eligible source read until the source expires. The update must leave the memory, version history and pending review untouched. If the source expires after the update was admitted, the transaction still records its history and consumes the exact review.

## A poster and a short request

For “Book this”, explain the limit and ask for the event link. A calendar copy is optional. For “Schedule this” with a clear invitation, show the details for review. A poster offering a slot still needs a choice between a Calendar copy and a provider booking. Never use the copy as proof of a reservation. When the owner includes both operations, explain the provider limitation before starting a separate Calendar flow.

The router may see a bounded description of a provider request. The caption and the selected upload remain with their owner. The attachment handler checks event evidence, including corrections and ambiguity. Test the rendered follow-up as well as the persisted review and the absence of an action.

### F03 · Chat notice verification matrix, 12 December

| Component | Contract and extension boundary | Evidence |
| --- | --- | --- |
| Student admission | One grant predicate for page, API and write. Existing static allowlist remains, and invited tickets include the exact admission and generation. | Signed invitation, peer denial, revoke at database write and restore |
| Student chat | One embedded source review reuses the standalone component. Selecting evidence and sending text are separate actions. | Signed empty conversation after capture, draft preservation in the original UI check |
| Event review | Download remains independent. A strict saveEventReminder request accepts only a current, complete, readable, timed non-Gmail preview and explicit approval. | Signed mutation, all-day, stale token and time-zone checks |
| Study ledger | One conditional batch with encrypted provenance, current access, expiry, capacity and identity checks. Reuse the original UID on retries. Private entries cannot be promoted to Telegram. | Concurrent retry, opt-in rejection, stop and forget, replay denial and compiled XLSX import |
| Recovery | A lost receipt offers the same request again. Stale or expired reviews require a new source review. | Synthetic signed requests and compiled Worker with two separate granted accounts |

Existing active event reviews keep their original format for static roster accounts. Invited students had no prior capture tickets. The change adds no migration. Live enrollment, provider accuracy and production latency remain separately measured.

## Sourced Calendar clarification checks

| Component | Contract and extension | Protected behavior | Local evidence |
| --- | --- | --- | --- |
| Owner chat and turn router | A pending question adds an isolated selection between review, ordinary chat and clarification | No review after expiry or a different source selection. The selector receives no file metadata or history. | Plain time, prefixed time, greeting, ambiguity and expiry fixtures |
| Attachment extraction | The review carries up to eight answers and their questions. Old answers have a null question when unknown. | The model sees only the selected evidence and review context. A question cannot authorize a write. | Two distinct times, original title, citation, one unapproved draft and zero provider writes |
| Source and presentation | Validate the original revision before extraction. Use the question as both summary and follow-up for existing duplicate suppression. | Revision changes require a fresh selection. Unresolved booking offers keep their separate warning. | Changed revision, changed selection and exact summary checks |

The direct local checks exercise the shared chat entry point with simulated model choices. Production interpretation accuracy and response latency require separate evidence.

### F07 · Private money verification matrix, 12 December

| Component | Responsibility and fixed boundary | Verification |
| --- | --- | --- |
| Workspace and signed API | Reuse the grant predicate for invitation and static pilot accounts. Owner and bank routes remain separate. | Two signed actors, denied owner routes, compiled Worker |
| Private ledger and targets | Keep encrypted data stable on grant rotation and scope review tokens to the exact admission. The database rejects expired writes. | Restore, stale approvals, cross-student denial, estimated KWD and GBP entries |
| Subscription schedule | Forecasts stay separate from recorded expenses. A reviewed reminder snapshots one occurrence. Existing study goal controls display and stop private reminders. | Leap-year dates, rejected expired reminder, replay, no implicit expense |
| Bill delivery | Reuse the signed scheduler and existing receipt pipeline. The message omits the amount, category and bill name. | Separate synthetic private chats, signed repeated wakes, one generic alert, quiet hours and invalidation |

The existing ledger cap, review lifetimes, source version checks and bounded scheduler remain in force. No storage migration is needed. The tests do not establish real account or device consent.

## Gmail research receipt metadata

Exercise the public receipt lookup with a matching Gmail read and a fresh, verified trace. For each participant, independently change the conversation, add another source, stale or expire the source revision, introduce unrelated context or set the unscoped flag. Each change must remove every returned pointer. A clean control must retain the original link order.

## Reject malformed research receipt metadata

Place nine newer messages with malformed source IDs, Gmail IDs or URL lists ahead of a valid older receipt. The valid links must survive the eight-candidate limit. Test each participant with null, scalar and nested dependency values and malformed scope flags. An invalid member of a legacy completion check must neither raise a database error nor authorize a link. Repeat fresh-read success and failure through the agent entry point.

### Mail polling, receipt retention and roster requests

Verify current mailbox access after acquiring the token and before each further provider read, classification and delivery. Recheck time after the authority lookup. A reassigned or expired lease prevents the old worker from saving another result. A pre-send binding change can restore an unattempted event under the original live lease. Once Telegram accepts the request, any private link change leaves a non-retryable uncertain receipt. Database overloads reach the signed scheduler breaker.

Migration 0014 groups JSON receipts by bucket, status, update time and key. The signed poll retains separate caps of 100 expired successful or ignored events and 100 exhausted failures. Cleanup requires the lease in the deleting statement. Tests in proactive-email.test.ts include matching prefixes, stale claims, one-millisecond retention boundaries, mailbox rotation, expiry without takeover and Telegram relinking. scheduler-tick-resilience.test.ts injects a single post-claim overload. telegram-image-scheduling.test.ts distinguishes adding someone to a roster from calendar titles mentioning a roster.

### Receipt deadline and session tests

Test absent, malformed, equal, earlier and later deadlines for each proof participant through the real SQLite receipt lookup. Use numeric milliseconds, decimal strings and ISO text. For identical dated sessions vary the offer flag and confirm that a time selection produces a review only on the timetable path. Recheck the distinction using synthetic posters and live extraction.

## Independent relay and Site packages

| Package | Local verification |
| --- | --- |
| Telegram relay | Build in isolation. In the compiled worker, reject the wrong method, route, query, secret, media type, malformed update and oversized body before forwarding. Forward valid fixture requests once to an intercepted service. Never expose the upstream body or follow a redirect. |
| Private Site | Apply all migrations to a local D1 instance. Verify owner-scoped reads, deletion and recovery. |
| Both | Start the local preview and confirm the connector bridge rejects requests without its preview capability. Cross-origin sign-in attempts must fail. |

## Source expiry and cleanup verification

Exercise the same timestamp in JavaScript, SQLite and the actual D1 source guard. Include direct sources, stored references and wiki ancestry, dates on either side of a cutoff, UTC midnight, invalid hour 24, and sub-millisecond digits with signed offsets. A stale or invalid value permits zero dependent writes. Retain compiled Calendar continuation, signed privacy reads and legacy receipt recovery tests to exercise fully nested statements.

For both student cleanup functions, upgrade a populated database. Compare surviving keys across multiple scopes, tied update times, missing and malformed fields and up to three cleanup batches. Confirm the scheduler still expires memory reviews at equality and retires at most 100 eligible watch tombstones per call. Inspect both plans and D1 rows read with unrelated messages present.

## Web approval and the next commitment reply

In `site/tests/calendar-evidence-preflight.test.ts`, the `web commitment readback` cases start with a linked Gmail commitment, prepare one Calendar draft and use the authenticated web action routes with simulated providers. Confirmation, separate execution and read-only reconciliation must return a verified action and make the next status reply include the original evidence and exact event receipt. Approval alone and a lost response leave the commitment active. A forced storage failure preserves the successful action, the scheduled pass repairs the linkage and a repeated confirmation writes no second event.

### 12 December · Daily planning and follow-up states

An active invitation opens a single Today or Tomorrow view in the selected time zone. A linked student can separately choose a scheduled agenda. The workspace shows its own read time. Connected account checks have their own permissions and freshness indicators.

Draft, review, save and acknowledgement are scoped to the admission, channel and workspace generation. A concurrent retry can acknowledge the same stored change. A replacement review, revoked grant or expired first write requires a new review. Previously saved work remains readable after restoration. Completing a task leaves other pending drafts intact.

| Check | Expected result |
| --- | --- |
| Signed student and peer | One private save, no peer access, unrelated draft retained |
| Delayed database statement | Reject expired import, clear, first save or changed deadline |
| One voice permission and duplicate update | One simulated transcription and no automatic save |
| Journal and public deadline | Only the reviewed step or selected evidence reaches the saved item |
| Rail participant and unlisted peer | Local search and official link only for the participant, with separate review for a reminder |
| Real timer with simulated destinations | One check-in per due goal and one morning alert across five watch ticks |

### 12 December · Understanding a monthly spending target

A native disclosure starts closed and resets on a different saved target. The comparison labels the saved month, category, currency and amount, so a pending edit cannot change the reported limit. It disappears during review and when there is no matching target. The earliest overage wins in the order recorded expenses, estimates, set-aside. A zero remainder means full allocation, even if only the set-aside consumes the target. Otherwise distinguish no matching expenses from a plan below target.

Check exact equality, scope filters, mixed currency scales and category privacy using Node. Verify the disclosure against the mounted component with a single read, draft edits, category changes and a missing target in hosted WebKit.

## Ranked history and result size checks

| Boundary | Required behavior | Verification |
| --- | --- | --- |
| From ranking to neighbor lookup | Preserve ranking, recheck each parent, pair by original slot even across missing neighbors or split reads. | Tied timestamps in 25 conversations, both directions, partial source admission, deletion and a scope change immediately before lookup. |
| Bounded projections | Handle a D1 result-size failure by halving independent sets of keys. Keep their order and stop on a single failed key or any other error. | Conversation read counts, forced splits, unrelated storage failure, memory evidence, conflicts and legacy source hydration. |
| Recall through chat | Return the same private history context, model requests and stored projection for equivalent fixtures. | Signed local Worker comparisons, simulated inference and actual local D1 queries. |

### 12 December · Shell style ownership

Check the shell while moving between wide and narrow layouts, changing themes and toggling reduced motion. Exercise navigation, conversation selection and keyboard dismissal with both success and error alerts present. Compare geometry, focus, accessible names and computed styles after transitions settle. Check that mixed selector lists preserve specificity and rule order.

## Verify older history pages

Migrate an existing conversation and generate interleaved owners, threads and tied timestamps with IDs out of insertion order. Traverse each API to exhaustion and compare every ID with an independent ordering. Check that SQLite seeks the cursor and avoids a temporary sort. Exercise the compiled API on new, shallow and deep pages and compare complete body digests with the prior release. Retain invalid cursor and missing owner checks.

### 12 December · Component slot styles

Mount the active message slots, source states, prompt controls and card fields under the built styles. Check keyboard activation, prompt selection and text input. Compare focus, geometry and computed styles across narrow and wide viewports, light and dark themes and reduced motion. Keep the specificity of shared selector lists.

### 12 December · Workspace cascade priority

For each removed layered default, verify an unconditional unlayered declaration covers every original selector and property in both authored and built CSS. Check browser acceptance of the selector, value and expanded shorthand. Compare computed properties on matching elements after animations settle. Preserve syntax fallbacks and important declarations.

## Verify short commitment follow-ups

The signed web fixture in calendar-evidence-preflight.test.ts covers status by name, position and local commitment, a status refresh followed by a review, a conflicting title or number, negation, expired and interrupted context, another chat, removed confirmation and changed commitment. A valid review must return the original action ID. A refresh keeps the original expiry. A separate signed approval can complete the action and a later status refresh must show the result without offering a second approval. The selector sees availability flags, without the private selection record.

### Student post review lifecycle and checks

Paste one supported post and optionally a question. Show a focused review below the composer. Confirm once to read the post, or cancel to release the review. Closing a result, refreshing chat or unmounting must not restore a usable approval. Keep pending task text independent. Describe only available evidence and make missing video, speech or text clear.

Verify with signed web and Telegram fixtures for independent channel grants, two invited identities, access withdrawal, duplicate updates, deadline and private history. Compiled Worker cases cover all four platforms with simulated sources. In WebKit check focus, cancel, confirm, close and draft preservation. Check M4A, Ogg and MP3 filenames, MIME types and unchanged bytes. Verify real model output separately from media availability.

### Hosted appointment test

Two different synthetic adult accounts review and approve free bookings. Drop one successful create response and one reschedule response. Reconcile through a read, check the provider's independent receipt and assert two creates, one update and no extra writes. Fail on image mismatch, test failure or skip. Stop the isolated containers on exit and leave the test network and stopped containers on the ephemeral runner until its lifetime ends.

## Multi-step follow-up checks

Use the isolated owner web turns in workflow-chat.test.ts. Put different pending drafts in two chats and ask about the remote plan by name. A short follow-up opens that draft, while an explicit latest-plan request opens the local draft. Check expiry, missing or replaced messages, cancellation, provider uncertainty, lost access and intervening topics. Verify the router receives no private plan details and the stored actions remain unchanged. The signed web route exercises separate Calendar and Gmail approvals with either, both or neither acknowledgement lost. It checks exact receipt links, repeated confirmation, and a status request 32 minutes later. A late status cannot switch to a different plan.

### F02 · Question, snapshot and action

| Component | Contract and expected change | Protected boundary | Evidence |
| --- | --- | --- | --- |
| Question matching | Closed set of read intents. Extend wording in one parser. Name matching is exact after case, apostrophe and Unicode normalization. | No actions, general chat or channel changes. | Positive and negative phrasing tests. |
| Projection | Use existing scoped goal and commitment readers and a fixed response shape. Sort by absolute deadline with a stable identity tie break. | Preserve draft, history, account isolation and the 100-goal cap. | Signed fixtures and compiled Worker tests cover two students, time zones, overdue, completion and revocation. |
| Chat result | Ephemeral list with incremental display, a close control and a versioned request to focus a task. | No new task writer or contact lookup. Dismiss on changes. | WebKit covers duplicate names, draft preservation and focus recovery. |
| Your day | Read the selected version before focusing. If the row changed, clear the snapshot and explain. | Reuse the existing confirmation contract. | Signed WebKit test covers saving, opening, completing and querying again. |

For the additional local integration check from site, run `node --experimental-loader ./tests/node-loader.mjs --test tests/student-open-commitments.browser.mjs` with Playwright WebKit available. Every HTTP response comes from isolated Oron routes. A question alone cannot change a record.

### F03 · Notice review and verification

1. Selecting one readable notice yields an editable suggestion. Missing dates, conflicting times, an unresolved person or an invalid zone need correction. Evidence and external instructions never authorize an action.
2. Reviewing exact fields rotates the source revision. A competing review cannot also win. The approval expires at the earliest of five minutes, source expiry, due time and the optional follow-up. Going back rotates again. A saved event ID blocks later cancellation, including after a lost response.
3. Saving accepts only the approval and explicit consent. A lost receipt is retried with the same token. A new document, a different actor, an old revision or a revoked invitation cannot authorize a save. There is no Calendar, Gmail or Telegram write.
4. Check signed private routes with two students, an injected late change and exact retries. Upload a real XLSX fixture to the compiled Worker, check the selected row in D1 and confirm chat omits provenance. In WebKit, paste a notice with an unsent message, edit the task, drop a successful save response and recover one receipt. Exercise PDF and image extraction separately using synthetic documents and the configured model.

### 12 December · Outcome discovery and style extension checks

| Component | Stable contract and variation | Verification |
| --- | --- | --- |
| Learning retry selector | The storage predicate admits all eligible rows. Runtime policy handles owner, optional message, attempts, deadline, lease and oldest-first limit. New failure reasons use the existing status mapping. No lease writer or policy changes. | The generated retry test compares old and migrated schemas, equal-time candidates, capped limits, malformed rows and a lost claim. Existing routing tests exercise actual claims and settlement. Verify no sort and a sparse seek on local D1. |
| Root tokens | Theme variants extend scoped CSS. Retain import order and variable names. System dark and explicit theme states must remain distinct. | Check later declarations for all removed selector branches, compiler-generated color-scheme rules, and computed values at multiple widths, accents and motion settings. |
| Source and prompt controls | Components consume existing tokens and slots. Keyboard and focus behavior stay in the controls. | Compare the compiled views in WebKit at six widths, including keyboard activation, input, focus and accessibility attributes. |

For each canonically encoded record, the original due test implies status is retryable. For other encodings the index predicate admits the record unconditionally. Intersecting the candidate set with the original test therefore gives the original eligible set. Ties retain the same index key sequence, without adding an API guarantee of tie order. A large backlog of future or leased retryable entries can still cost a scan of that subset.

The student WebKit checks use the runtime's pinned Playwright. Verify bytes by extracting from the received file, separate actors, private reminder destination, retry of the same reviewed token, stale result rejection, exact filing timestamps, both budget views, deferred recap clipboard content in an isolated sink, and URL field focus after the scheduled frame. An in-memory clipboard only tests data and ordering. System clipboard integration is outside this fixture.

## Verify a commitment across three chats

Use the isolated web cases in workflow-chat.test.ts. Capture the promise in one chat, start a plan in another, then look it up from a conversation with a different pending plan. Link “that plan” and open its approval. An expired, changed or missing selection must leave the commitment untouched. Simulate lost Calendar and Gmail confirmations, reconcile each once and check that both verified results are required for completion. Removing the selecting status before settlement leaves the promise open.

## Compound commitment conditions

Vary a named plan's verification clause through the signed owner web turn with two reviewed plans and a third conversation holding the commitment. Ordinary punctuation and a polite ending must preserve the exact named run. A second subject, a second verification, an alternative, a dependent event, a separate line or a receipt requirement must trigger clarification with no saved binding, action or provider call.

### F04 · Brief request, display and invalidation

- A schedule question selects the current or next civil day in the student's time zone. Generic questions stay local. Naming a source or pressing its clearly labelled button requests that source once. Selecting both rechecks both. A definition question, quoted request or proposed write never grants source access.
- Keep a separate ephemeral result outside the conversation. Display scheduled items in time order, unresolved overdue work and at most three recent Inbox headers. Render source text literally. Mark limited results and state when each source was checked. No claim of availability follows from an empty or incomplete calendar.
- An edited task and unsent message survive these independent reads. Clear the snapshot on close, replacement, data change, account change, tab hide, page exit or five minutes. Reject a refresh after midnight. A late reply cannot repopulate a cleared snapshot.
- Verify signed reads for two students, no model or durable history writes, local-only requests, exact provider selection, partial data, account replacement, outages, midnight rollover and revoked grants. Exercise a dropped source in WebKit at 375 pixels and both provider states in the compiled Worker. Use fixture accounts for these checks.

## Check a commitment linked after execution

Run the isolated web readback and plan approval fixtures. Link after a verified Calendar result and after both Calendar and Gmail steps succeed. Verify the next reply and receipt links, including for a snoozed promise. Change a payload or receipt, remove a proof or withdraw one during the write. Force a storage error, check that both the acknowledgement and completion roll back, and retry without another provider write. A second condition before or after a named plan must keep the promise open.

## F04 · Show only the verified saved detail

1. An exact saved-name request uses name fields. A specific address request adds email fields. Ask for clarification on combined actions. General questions, commitments and schedule requests retain their existing routes.
2. Stop on absent permission, a missing record, ambiguous results, the search cap or a changed source. Show an explanatory state with an appropriate link back to the existing connection panel.
3. For a single verified result, show the checked time and saved detail in a private card. Keep any pending task edits. Closing the card returns focus to the composer.
4. Test name-only and explicit email masks, identical names across accounts, revoked access, changed email, Unicode names, unsupported compound requests, account changes during a slow reply, cross-tab task updates and a fresh transcript. Run phone-width WebKit and the compiled signed Worker with simulated providers.

### F01 · Review a watch in the conversation

Start with “Watch Google News for London gigs daily” or “Keep an eye on https://www.gov.uk/student-finance every 6 hours and alert me on Telegram”. A topic search is available only when enabled. The review shows the exact subject, coverage, interval, destination and optional end. Students can edit the original request, dismiss the review without saving or confirm the terms. A pending study draft stays intact. A late response after the page hides cannot reopen a review.

Verify a lost response after the database write, a receipt with a different watch ID, a successful retry returning the only watch and a refreshed list. Check expired terms, unlinked destinations, revocation, unavailable sources, duplicate destinations, unsupported schedules, cross-student replay and explicit public search. Run the compiled signed chat and scheduler against simulated public content and Telegram. Expect a quiet baseline, one changed-page receipt and no additional alert on an unchanged read.

### Scheduler rotation and eligibility changes

Reserve the successor of the first available task before work. After processing a nonempty prefix, save its next eligible slot. An overload after reservation leaves the rotation advanced. The deferral count includes eligible work only. A pre-existing numeric cursor may resume at a different position on the first wake. The signed scheduler regression changes watch membership over 22 exhausted-budget wakes. Verify maintenance is reached twice, only one eligible task consumes each remaining turn, and existing overload, delivery order and scheduled check-in tests still pass. The progress claim assumes serialized successful wakes and durable cursor updates. It does not promise provider completion.

## Delayed study goal confirmations

Review → confirm → check the version and the current database time at insert or update → read back the matching approval. The signed study-goal deadline property advances the clock just before each write. Check one millisecond before, at and after the bound for creates and revisions, unchanged rows on refusal and exact replay after expiry. A daily creation can be due immediately. An edit cannot move an already due one-time reminder.

## From a promise to a reviewed Google Task

After confirmation or an explicit status lookup, ask to put that commitment in Google Tasks. Show a single review for the default list, with the saved title and due date and no private notes. Only start tracking when asked. Task creation leaves the promise open until a separate read proves completion. Exercise signed web requests with simulated Gmail, Notion, Drive and Tasks, including changed access, stale selections, missing reviews, repeat approvals, cross-chat duplicates, revoked tracking and expired credentials. Check all four tracking choices across cancellation and redrafting. Interrupt review storage and retry with one draft.

### Verify mixed record reads

After model work, check sources, memories and wiki references together, preserving their order. On replay, resolve the conversation and both messages before reading dependencies, then check recalled messages and their conversations together. Preserve the single final read that guards disclosure. Compare results with point reads in local D1 for foreign owners, mixed kinds, missing and duplicate rows, malformed text, empty groups and the binding limit. Mutate the caller array during the read, inject an aggregate size failure and verify other failures propagate. Compare signed compiled replies and durable outcomes before evaluating latency.

Check chat styles at seven widths in both theme and motion configurations. Compare computed styles and geometry at rest, after hover and with composer focus. Finish finite transitions before comparing endpoints. A changed header gap must fail the comparison.

### Mixed plan references

Select a reviewed plan outside the active chat. Keep a second plan in that chat and a confirmed commitment in a third chat. Vary this or that, both titles, current or expired selection and changed revision. Only the two current references with a matching name may link. Require the selection message on both. Every other result asks which plan to use, creates no link and issues no action. Repeat with an omitted title and separately verify that a standalone name still selects the named review.

## Calendar interruption and Settings verification

| Path | Required behavior | Verification |
| --- | --- | --- |
| Crash after reservation | A moved event can finish, and a new reviewed draft can claim the original identity. A revised location or connection needs a fresh matching approval. | Calendar reservation recovery tests with and without verified history. Check the exact execution IDs and send counts. |
| Busy, lost authority or concurrent review | Record busy before sending, clear the unused approval and allow a new draft. Cleanup cannot remove a newer revision or an attempted hold. Existing holds without a revision retain the original no-attempt cleanup. | Interrupt between reservation and execution. Reapprove in a second worker, deny authority on legacy and current records, and change the evidence immediately before transfer. |
| Database transition | Read the current hold and prior action together. Reclaim only against unchanged evidence. Compute history in the insertion statement. Verified replacement still requires the matching primary account, event, receipt and cancellation. | Calendar identity index test checks membership, first sibling, query plan, malformed records, edits and deletion on upgrade. Recovery tests change cancellation timing and transfer evidence. |
| Settings | Require both Google fields for setup and either field for a change. Failure retains the fields for retry. Success clears sent credentials. Pending source tokens stay separate until their own save. | Historical workspace controls browser test verifies labels, masking, keyboard submission, retry, selective payloads and cleanup against an isolated API. |

Extensions stay at the existing registration points. These changes neither add a provider nor change the tool contract. The Calendar store alone interprets reservation evidence. Private UI controls have no access to provider execution or approval.

## First active Calendar copy

| Operation | Preserved contract | Check |
| --- | --- | --- |
| Read, edit or reuse | Match the exact owner and event, exclude the current action, then choose the first eligible copy in update and row ID order. Avoid evaluating later malformed candidates before the first match. | Calendar identity index tests cover both bucket orders, ties, wrong owner, excluded and unreadable rows. Require two index searches without an intermediate sort. |
| Review and cancellation | A draft, approval or executing action remains active. Only a successful booking needs a verified matching removal. | Local D1 covers all three pending states, then crosses wrong event, premature removal, unverified receipt, wrong account and an exact verified removal. |

The action store calls the reservation module for reads. One shared predicate governs status and removal for admission and retrieval. Adding a provider does not require changing this read strategy. The adapter interface, model loop and execution authority stay unchanged.

## Personal reply review after queue admission

| Stage | Observable result in the bridge fixture |
| --- | --- |
| WhatsApp image admitted with generation paused | Background work is registered and the bridge receives its response. No review or contact message has been sent. |
| Processing settles before inspection | Exactly one review is bound to the draft. A duplicate event creates no second review. Only the matching approval makes the reply claimable. |
| Restart, rejection or edit | An uncertain receipt cannot repeat the send. A rejected or superseded draft never sends. Wait for outstanding work before resetting the fixture. |

## Calendar removal evidence

| Stored evidence | Expected outcome |
| --- | --- |
| Missing booking start with an otherwise verified receipt | Compare the removal start with the original update time, including equality. |
| Missing removal start, invalid timestamp or numeric verification flag | Keep the original action active and refuse another create or transfer. |
| Wrong event or account, or matching identifiers with invalid types | Preserve the hold even if the two stored representations compare equal in SQLite. |

The store suite mutates one proof condition at a time after a simulated successful booking. Local D1 crosses five booking starts with ten removal starts. Both use the same action store as the user-facing workflow.

## Roster and admission verification

| Fixture | Required observation |
| --- | --- |
| Accept an invitation, enter and leave the configured roster, vary five feature flags | For all 96 states the displayed defaults follow admission precedence. Study and Telegram labels agree with the signed routes. |
| Mix 64 configured students and 64 invited students | The signed owner request prepares at most three database statements. Each generation, withdrawal restriction and rail setting belongs to the correct actor. |
| Repeat entries, include the owner or supply a malformed or oversized configured roster | Omit the owner and duplicates. Reject invalid lists as a unit while keeping eligible invitations. |
| Revoke during a lookup or return a provider failure | Preserve route-specific eligibility checks, response status and wording. Tube fare lookups recheck on errors. |

The automated roster cases live in site/tests/student-access-list.property.test.ts. The route comparisons use simulated services. Signed fixture tests exercise real admission and database reads.

## Student request verification

| Synthetic flow | Observable result |
| --- | --- |
| Search both Tube terminals, change selection and check fares | Show fares for the chosen station pair and date with source and freshness. |
| Lose the private rail reminder acknowledgement | Offer a status check and reconcile the saved reminder. |
| Lose a booking, reschedule or cancellation response | Reconcile the matching review before allowing another approval. A cancellation receipt check must never repeat deletion. |

Run the Tube fare, rail journey and three student appointment browser suites with synthetic providers alongside their endpoint tests.

## Owner editor verification

Mount each editor with synthetic data, edit through its visible labels, then exercise its close and save actions. Compare request data at the simulated transport.

| Flow | Observable result |
| --- | --- |
| Switch among the six source types | Each selection retains the matching labels, input types, required flags, number bounds and provider payload. |
| Enter a draft manually or from a URL | Preserve the field format, URL help, and saving lock. Closing the editor sends no request. |
| Save a personal memory or edit a wiki note | Focus the title on opening. Preserve the details, reset review on edits and keep the note description associated. |
| Configure Google with pending source tokens | Keep Google setup and token changes separate. Password controls retain their autocomplete settings. |

## Outcome recording and recovery

Read the message pair and the optional existing outcome together. Validate the pair before observation. Pin both message texts and creation times when recording a new outcome. After an insert conflict, revalidate the original pair against the persisted rows. A successful retry can finish observation without claiming creation again.

| Boundary | Observable check | Extension point |
| --- | --- | --- |
| Positional store | Missing rows keep position, cross-owner rows remain absent, oversized responses split | Existing kind and ID tuples |
| Learning and replay | Invalid pairs suppress observation, changed pairs fail guarded inserts and conflict recovery, matching pairs survive capture expiry | Existing message and evidence contracts |
| D1 persistence | Four simultaneous recoveries produce one creator and a single outcome, mixed evidence stays batched | Existing database adapter |

The generated cases live in calendar-routing-review.test.ts and store-get-many.test.ts. Provider selection, approval policy and the model loop have no dependency on these storage details.

## Queue maintenance and provenance

Admission and acquisition each reconcile the indexed open set. Pending rows check the fence first. Queued rows check ordinary abandonment, privacy revision and durable expiry in that order. A match closes the row once. Append builds each optional predicate and its positional bindings from the same tuple before committing the pair.

| Boundary | Observable check in conversation-turns.test.ts | Extension review |
| --- | --- | --- |
| Turn store | At and around each cutoff, verify reason, lease, status, timestamp, other owners and other chats | Existing open statuses and channel policy drive expiry. New providers use the existing turn contract. |
| Conversation store | All 128 array combinations commit with valid references. Changing any one supplied reference blocks the pair. | Independent predicates can supply their own tuple. Callers keep the same append contract. |

## Retrieval vocabulary verification

| Entry point | Contract | Check |
| --- | --- | --- |
| knowledgeQueryTerms | Preserve Unicode terms in order, including supplementary characters. Drop source labels and filler. | Compare generated strings with an independent token and vocabulary oracle. |
| resolveTaskPlan | Apply corrections before extraction. Keep unique topic and search prefixes of 24 and 16 in independent arrays. | Generate mixed words around both bounds and cover explicit corrections and inherited context with the existing planner suite. |

A correction can disappear before approval or during classification. Reject it before dereferencing the row and retain the stale status on approval. An undated feed item advances the seen list without sending a notification. Exercise both transitions through semantic behavior, memory proposal and student watch tests. No routing or provider behavior changes.

## Joined read verification

The specialist tests inject calendar dates on both sides of leap years, control the clock at both budget boundaries and delete each subset of two child records. They race cancellation against the final parent and child writes with a fixed clock. An aborted adapter can remain pending while the owner receives a cancelled response. A rejected parent write must produce no completion event. A source revoked while a sibling finishes contributes no evidence to the join.

At both child and parent writes, inject revocation, expiry and privacy changes immediately before SQL runs. Check the stored answer, the returned result and the completion event. Exercise a source refresh mid-read, chat message provenance, expiry on lookup and legacy child-to-parent removal through the normal revocation operation.

## Draft editor verification

| Operation | Observable contract |
| --- | --- |
| Creation, removal and reload | Keep unsaved edits when creating another draft. Respect both discard and remove confirmations. |
| Save and approve | Send current fields and revision once. Offer reload on failure. Keep the manual handoff separate from the internal test. |
| Submit and reconcile | Submission includes the approved revision. Receipt checks send an empty object. Preserve distinct approval consumption, reload and notice policies. |
| Every operation | Suppress overlapping calls, preserve the failure message, re-enable actions after success or failure. |

Exercise the editor with controlled responses and the form-handoff route fixtures. Keep all external providers disabled.

## Calendar correction grammar verification

| Owner correction | Parser contract | Regression check |
| --- | --- | --- |
| `Notes: "meeting room"` | Save `meeting room` only as description and keep a previously supplied title. | Direct extraction and normal `ask()` continuation retain the title, create no action and make no provider write. |
| `Notes: "as agreed"` or `Notes: "ask for a room called Cedar"` | Words inside the masked note never activate the title grammar. | Generated note variants produce only description updates. |
| `Notes: "meeting room", call it "Renamed meeting"` | Mask the note alone. An explicit title clause still applies. | One update has both the description and title. |
| `end at 7` / `at 3 and end at 7` | Suppress only the generic hour embedded in the explicit end clause. | The first asks only for end am/pm. The second asks independently for start and end am/pm. |
| Contractions, nested locations and a note at the 8,000 character limit | Preserve the whole description. Never interpret its contents as a new day, location or Meet request. | Compare every merged field across 2,016 generated notes and 96 ambiguous-hour cases. Exercise nested quotes in both directions and check Calendar continuation through chat. |

## Commitment reference verification

| Input | Observable result |
| --- | --- |
| Explicit numbered status or review | Accept only the supplied matching position. Reject a model-selected previous reference for the same text. |
| Short reference to the commitment just shown | Require unchanged ownership, the correct confirmation, a valid presentation turn and the original expiry. |
| First item awaiting approval, user asks for item two, router selects previous item | Return no action ID. Preserve the first draft and perform no external write. |

Use the inventory parser and simulated web chat cases in calendar-evidence-preflight.test.ts. They verify deterministic handling of supplied model outputs.

For named and numbered commitments, replay indirect follow-ups across interrupted chats, changed evidence, expiry, titles and negation. Cross owner, item, confirmation and operation independently. Check that a reviewed item stays a draft. For a plan selected by name from another chat, replay the legacy latest selector with both indirect and explicit phrases immediately before, at and after 15 minutes. Only an explicit recency request may use the competing local plan. These reads leave both provider calls and persisted actions unchanged.
