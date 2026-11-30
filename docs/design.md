# Design: lifecycles, limits and verification

Updated 28 November 2026. Stable contracts are in [architecture.md](architecture.md). Reasons are in [decisions.md](decisions.md). Status words are **intended**, **implemented** and **verified**.

## Review an event from a public link

Choose Public event link → enter the listing and display time zone → check the listing → review the timestamped snapshot → download the calendar file or open the separate Google approval. Changing the source replaces the capture review. An unavailable listing leaves the student at the link form so they can correct or retry it.

## Reviewed capture to Google Calendar

Complete source review → open a separate Google event review → approve the same account → create once → check the exact event. Discarding or replacing the source before the write invalidates the review. A later source change cannot erase an unresolved provider result. The student can still download the calendar file.

## Support after a missed study step

Choose a support action → see a tone-appropriate response → close it or choose an explicit goal revision. Opening support makes no server request. A different goal version ends the current support view. Editing the next step uses the same review and save as a scheduled goal change.

## Student subscription forecast lifecycle

Add, edit or stop → review exact schedule → confirm → update one private schedule. Changing the ledger period selects a month for the upcoming forecast. A bill that falls past the end of a shorter month moves to that month's last day. The following occurrence starts from the original billing day again. Stop removes future projections while keeping the stopped schedule in Oron.

## Telegram watch alert and reply

Successful alert → a directly typed native reply → verify the current receipt → one watch state transition. A pause clears queued alert delivery. Snooze and resume reuse the existing fresh-baseline rules. Stop keeps the watch record and ends its schedule. Forwarded replies and messages from another chat, bot, or student cannot select a watch.

| Component | Contract | Evidence |
| --- | --- | --- |
| Telegram ingress | Existing webhook identity and update receipt. Route explicit watch commands to the watch boundary. | Signed tests exercise watch and goal routing, replay and cross-chat refusal. |
| Watch state and scheduler | Existing mutations with a receipt and current binding check for Telegram. | Signed timer fixture checks that pausing one watch leaves the other student's next alert eligible. |

## Journal next-step reminder lifecycle

Select a saved next step → review an editable title and exact time → approve → one private reminder. Changes to consent or the source entry invalidate the pending review. A successful save creates a separate workspace copy that the student can dismiss. A retry returns the exact save result.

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
| Exact calendar write | Reviewed → ready → checking → verified through an independent read. Persist the exact ID before the single write and reconcile uncertain responses. | A simulated accepted POST returned a redirect. A redirected read kept the event in checking. Exact readback verified it after recovery. The fixture observed one POST and no redirected provider request. |
| Agreed group plan | Group agreement → private Calendar review → separate Google consent → explicit create → verified receipt. A plan change before dispatch blocks the write. | The signed compiled test checks two students against the same group, an exact private event, a withdrawn vote before the second student's write, and readback of the first student's event after that withdrawal. |

## Public reader and delivery verification

| Component | Contract | Verification |
| --- | --- | --- |
| Public publisher, football and finance readers | Fixed source and manual redirect mode. Reject unsuccessful or mismatched data before creating evidence. | Focused redirect and ordinary read fixtures cover WordPress, YouTube, Vortex, OpenLiga, ECB and SEC. A separate opt-in test reads public publishers from compiled Workerd. |
| Public retail and travel readers | Exact product, region, stay or journey checks survive the mode change. Read requests yield validated results or unavailable. A merchant link is opened only through the existing handoff. | Redirect fixtures exercise legacy SwiSh, grocery, HotelDruid and Swiss fare. Independent reads matched the real grocery product and SwiSh variant. |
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

1. **Dispatch.** An owner-authenticated request or an eligible chat turn creates a job with a caller-supplied or generated idempotency key. The same owner and key return the same job. The feature gate, model setting, provider and per-owner concurrency are checked before anything is created.
2. **Lease.** The first valid `create_sandbox_vm` writes the lease record (deterministic ID per job, so a duplicate cannot insert), then calls the provider with a provider-side TTL. If creation fails part-way, any external ID already known is destroyed and the lease is marked failed.
3. **Run.** `run_computer_task` runs the inner computer loop within the action, turn, byte and time caps. Each batch of actions is policy-checked before any of it runs.
4. **Finish.** The model's final structured answer is treated as claims. Links are filtered by the allow list and then verified by the existing reader where one applies.
5. **Teardown.** In `finally`: destroy the sandbox with an independent timeout, record `released` or `cleanup_failed`. A cleanup failure keeps the lease visible with its external ID and is retried by reconciliation.
6. **Reconciliation.** On service start and on a timer, list provider sandboxes carrying Oron metadata and destroy any whose lease is unknown, terminal or past its TTL. The provider TTL removes a sandbox even if no Oron process survives.

### Playwright and owner chat

| Case | Required behavior |
| --- | --- |
| Feature switched off or ineligible chat | No executor admission. The owner must explicitly ask for the browser and name one supported shop. |
| Same durable chat turn | Return the job already recorded for this turn. If the earlier dispatch lacks a confirmed response, report that uncertainty and avoid dispatching again. |
| Link changes after a screenshot | Compare the visible link layout and current location again. Stale targets stop the action. |
| Browser sees a product | Its title and price remain observations. Read the same product URL independently, resolve the exact option when available, and confirm title and explicit currency amount before showing evidence. |
| Verification retry | Return the saved receipt for the same owner and job. Verification never starts a second browser job. |
| Browser cleanup still pending | Report cleanup separately. The runtime must confirm removal, and the executor reconciles failed cleanup. |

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
| Human sign-in hand-off with capture and control paused | yes | yes, off by default | fixtures and stand-ins only; see the hand-off matrix below |
| Live cloud VM run (real E2B sandbox, real computer-use model, real store) | yes, only with an already provisioned credential | adapter present | **no**: no E2B credential or computer model setting exists in the development environment |

A fixture run is fixture evidence. It is never counted as a real cloud VM run or a signed-in result; a missing provider, model or account credential is reported with its prerequisites.

This table is updated in the same branch as the code. A row is **verified** only with the name of the test or run that observed it.

## Cloud computer: owner sign-in hand-off (branch `codex/oron-cloud-temu-handoff`)

Status: implemented and verified with fixtures and stand-ins only. **No real E2B sandbox, stream, computer-use model, Temu page or signed-in account has been used**: no E2B credential exists in the development environment.

Off by default. It needs all of: `COMPUTER_HANDOFF=on` in the Site (adds the request to shopping searches), `COMPUTER_HANDOFF=on` with a relay address and sign-in hosts in the executor service, and a provider whose driver offers the capability for that start host. Otherwise (including a Site that asks a service that offers none) a sign-in or verification page ends the job `blocked` and the sandbox is destroyed, exactly as before.

### Contract (extension only)

- `SandboxDriver.handoff?: HumanHandoff` (optional, provider-owned):
  - `open(window, ttlMs)`: switches the sandbox to the window's rules, starts the provider's private stream and returns an `exposure` for the owner. The orchestrator has already withdrawn the driver from the model.
  - `close()`: ends the stream, restores the read-only rules and proves them again. A failure fails the hand-off and the sandbox is destroyed.
  - `project()`: a structured reading of the current product page, taken inside the sandbox: address, title, selected options, payable price, crossed-out price, stock, delivery, and basket total and minimum when shown. Never a screenshot, cookie, storage value or page text.
- `SandboxProvider.verifyDestroyed?(externalId)`: provider evidence that the sandbox no longer exists, recorded on the lease as `destroyVerified` and shown as `cleanup.verified`.
- `JobStatus` gains `awaiting_owner`; `JobInput.handoff`, `ComputerJob.handoff` and `JobResult.projection` are optional additions.
- `site/lib/oron/computer/handoff.ts` owns the owner's marks, their order, expiry and the reading's acceptance rules.

### Lifecycle

```
model run -> stop at sign-in or verification, job asked for a hand-off, driver offers it
  -> job `awaiting_owner`, lease.control = 'human'; no model call, screenshot or action from here on in this job
  -> owner: handoff-open (once)      -> exposure returned in that one response only; sign-in window timer starts
  -> owner: handoff-resume           -> close(): stream off, read-only rules restored and proven -> project()
  -> reading on the job as an unverified reading
  -> owner: handoff-read             -> Shopping's own reader judges it (the same path as "Read this shop page")
  -> owner: handoff-checkout (once)  -> a second window in the same sandbox, for the owner alone
  -> owner: handoff-release, or any window or the total deadline -> teardown in finally -> verifyDestroyed
```

Since the merge with main (30 November 2026): a job's cloud computer is released as soon as its computer task ends, before the model's final response. The only exception is the stop above (job asked, service and driver offer the hand-off, sign-in or verification); that stop ends the model loop. The lease and the provider lifetime end at the job deadline counted from the job's start, plus the hand-off total only for a job that asked; there is no provider grace.

Limits (defaults): 5 minutes to open the window, 10 minutes signed-in window, 10 minutes checkout window, 25 minutes in total; the provider TTL is extended by that total only for a job that asked. Cancel, a failed open, a failed restore, a failed reading and every expiry destroy the sandbox. Marks from another owner answer "not found"; marks out of order are refused and change nothing; a repeated resume returns the same reading.

### Reading rules

- Accepted only on the job's own origin, on a page that is not a sign-in, basket, checkout or payment address.
- The price must be one amount in a strict money format. The provider reads it from the store profile's own price slot (the same profiles the Browser Companion uses), outside instalment, delivery, related-item and offer sections, ignoring hidden and crossed-out amounts. More than one remaining amount, or a disagreement with single-offer structured data, yields no price and the reading is rejected. A host with no profile is read from single-offer structured data only.
- Text containing an email address, a long digit run, a greeting, a recipient or a postcode is dropped. Unknown fields never pass through.
- The reading is labelled unverified in the panel until Shopping has read it.

### E2B specifics (locked SDK 2.5.0; stand-in tests only)

- Public ingress stays off (`allowPublicTraffic: false` at creation). `updateNetwork` on a running sandbox replaces outbound rules only and has no ingress field, so it cannot change that.
- The desktop stream is noVNC on the sandbox's web port. With ingress private it answers only requests carrying the sandbox's traffic access token as a header, which a browser tab cannot send. `computer-executor/stream-relay.ts` relays it: a single-use ticket becomes an `HttpOnly`, `SameSite=Strict` cookie; the relay serves its own page, which receives the stream password in the page body (never in an address, redirect or history); only noVNC's script files and its one socket are relayed; the socket needs the relay's own `Origin`; upstream redirects are refused; the token is added server-side. Nothing is logged.
- **Assumptions about real E2B**: that the sandbox object exposes `trafficAccessToken` when ingress is private, that the header name is `e2b-traffic-access-token`, and that the template serves noVNC's client and `/websockify`. The owner's signed-out run on 30 November 2026 (below) opened the window, loaded the client and connected the socket through the relay, which needs all three. That `updateNetwork` takes effect for an already running browser was reported as a successful call in that run; its effect on a running page was not observed separately. If any is false the capability is not offered or `open` fails, and the sandbox is destroyed.
- Window rules: the browser gate switches between three rule sets (read-only, sign-in, checkout) and the VM network is widened to the same hosts, in that order, and narrowed in the reverse order.

### Verification matrix (hand-off)

| Behaviour | Implemented | Verified |
|---|---|---|
| Owner marks, fencing, order, repeats, expiry, cancel, failures, one sandbox per job | yes | offline, fixture provider (`site/tests/computer-handoff.test.ts`) |
| No screenshot, action or model request after the stop; signed-in price never in a model request | yes | offline, fixture event log and recorded model requests |
| Reading acceptance rules | yes | offline |
| Deletion evidence, visible when the provider still lists the sandbox | yes | offline, fixture; E2B against an SDK stand-in |
| E2B capability: order of gate, network, stream and relay calls; fail closed without configuration or token | yes | SDK stand-in only (`site/tests/computer-e2b-handoff.test.ts`) |
| Stream relay access rules | yes | local stand-in upstream; on real E2B, signed out, by the owner (see live status below) |
| Gate rule sets and switching; projection with the Temu profile | yes | real local Chromium with a local HTTPS stand-in shop (`site/tests/computer-handoff-gate.e2e.mjs`); not Temu |
| Panel: failure, spinner, click-through link, single use, reading, Shopping check, checkout window, release, confirmed removal | yes | real Chromium, local app and D1, fixture executor and a loopback stand-in window (`site/tests/computer-handoff-panel.e2e.mjs`) |
| Real E2B sandbox, real stream and relay, window open, return to read-only, release, exact sandbox absent | yes | **signed out only**, by the owner on the owner's machine at `1c1c07c` (see live status below) |
| Real Temu sign-in by the owner, signed-in reading, displayed price checked by Shopping, checkout window | adapter and relay present | **no**: needs the owner to sign in during a live run |

### Hand-off deadlines and stage timing

- One provider step (open, close, read) is abandoned by the service after `HANDOFF_STEP_MS` (60 s). The Site waits for a mark for `handoffCallMs(mark)`: open and checkout 70 s, resume 130 s, release 190 s. Every other signed request keeps 10 s.
- If the requester has gone before a window address can be returned (open or checkout), the step is abandoned and the hand-off fails closed: window revoked, sandbox removed, nothing stored. There is no retry that hands out a second address.
- Service log lines, ids and fixed words only: `handoff_step` with `<step> ok|timeout|requester_gone|cancelled|error <ms>ms`, and from the E2B adapter `handoff_stage` with `step`, `stage`, `ok`, `ms`, and on failure `error` (`aborted`, `exit` or the error's class name), `exitCode` and the sandbox script's own `Class:short words`.
- Stages: open is `gate_mode`, `gate_mode_check`, `network`, `stream_start`, `stream_address`, `grant`; close is `stream_stop`, `network`, `gate_mode`, `gate_check`; read is `location`, `read`. `TimeoutError:timed out` means the browser did not answer.
- Gate calls (`gatecheck`, `gatemode`) go to the pinned gate extension: its worker if running, otherwise its private `control.html`, opened in the background for the one call and closed. A stopped worker is not an error. `word` values in `gate_mode` or `gate_check`: `RuntimeError:control missing` (the control page did not load), `RuntimeError:control open` (an extension page could not be closed).
- Verified by `tests/computer-handoff.test.ts` (deadlines) and `tests/computer-e2b-handoff.test.ts` (stages): fixture and SDK stand-in only.

### Local acceptance (owner's machine)

1. `cd computer-executor && npm ci`. Copy `local.env.example` to `~/.oron/executor.env`, `chmod 600` it and fill it in. The file stays on that machine. Provider keys may stay out of it: `OPENAI_API_KEY` from the shell environment, `E2B_API_KEY` from the environment or the macOS login Keychain (the first run shows a Keychain access prompt).
2. `npm run check:local` (shows which settings are present, never their values), then `npm run start:local`. The service and the relay listen on 127.0.0.1 only.
3. In `site/.dev.vars`: `COMPUTER_EXECUTOR=on`, `COMPUTER_HANDOFF=on`, `COMPUTER_EXECUTOR_URL=http://127.0.0.1:8787`, the same `COMPUTER_EXECUTOR_SECRET`, `SITE_ORIGIN=http://127.0.0.1:5173`; then `npm run dev`.
4. Ask in chat for a cloud computer search on Temu, then use the Shopping panel: get the window, sign in yourself, open the item, resume, check in Shopping, optionally the checkout window, release.
5. `npm run verify:teardown` asks E2B directly which tagged sandboxes remain (exit 0 when none; `-- --kill` removes leftovers). `-- --lease <lease id>` (the id in the service's `lease_active` line) asks about that one lease.

Live status (30 November 2026, reported by the owner from the owner's machine; nothing here was run by the build agent, whose evidence is fixture and stand-in only):

- **Verified, signed out, at `1c1c07c`** (local Site, signed executor, real E2B desktop): the job stopped for the owner; opening the window returned 200; the private noVNC client and session loaded and the socket connected through the loopback relay; a replayed ticket and an unauthenticated request got 404. After 50 s in the window: stream stop, network restore, gate switch to read-only and its re-verification all succeeded; resume returned 200; the relay address then got 404; release returned 200; the E2B API returned 404 for that exact sandbox.
- **Also run, signed out**: real model computer turns for the search. Temu showed no results, and one known item was sold out, so there is no live product lead.
- **Not verified**: the owner's own sign-in in the window, a signed-in reading (the signed-out reading was empty), a live displayed price or its Shopping check, and the checkout window. These need the owner to sign in during a live run; no live price or checkout result is claimed.
- **Found and fixed on the way** (see docs/decisions.md): the Site's 10 s wait for a 60 s window step, the gate extension's stopped worker on return, and the browser launcher's 15 s command deadline.

Boundary: Oron never signs in, solves a verification, pays or orders. E2B bills sandbox time and OpenAI bills model calls on the owner's accounts. An order is placed only if the owner places it in the checkout window.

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
| Commitment and source preflight | Save a bounded pending commitment separate from personal facts; link the exact authorized Gmail reference and matched Calendar action. Stop if the source or slot cannot be established. | One matching invite and decoy, no pre-approval POST, exact local time, connection revocation. |
| Approval and action | The original approval message, version and owner remain bound. Recheck invitation evidence and active tracking at the final execution claim. One stable event identity prevents a duplicate write. | Wrong owner, expired card, revoked evidence, replayed callback, lost provider response. |
| Scheduled follow-up | Check the bound Calendar action for completion, read back an uncertain outcome, and stop reminders after a verified outcome or cancellation. Deliver at most one reminder in the first requested slot and every 24 hours while it remains relevant. Respect quiet hours and the original linked Telegram account. | Scheduled delivery code with simulated time, duplicate wake, cancelled readback and exact successful readback. |

The current path supports one Gmail-backed Calendar create at a time. The owner can ask in ordinary language whether an invite was booked, request another lookup or stop following up in the same Telegram conversation. Negative or quoted wording cannot authorize a state change. An unverified Calendar result stays open for read-only reconciliation. The action and source references stay available in the private app. Daily reminders end when the event starts, and an unchecked request expires after 30 days. Deleting the original chat removes the tracking row and unexecuted draft.

## WhatsApp meeting review in Telegram

| Component | Contract | Verification |
| --- | --- | --- |
| Meeting preparation | Validate one supported meeting link, literal title and exact interval against the retained source and owner's request. An exact reply to a bound prompt can replace the original time. Perform duplicate and availability checks and save one reviewable draft. | Meeting tests cover a corrected conflict, ambiguous evidence and checked provider scope. |
| Exact source witness | The action claim checks the normalized payload, source revision and event hash. A retained WhatsApp record also requires the same connected account and generation. Owner-supplied evidence remains explicitly unverified against WhatsApp. | SQLite action test verifies one approval and refuses a same-revision source hash change before the write. |
| Telegram review | All meeting entry points present the same local-time approval card. The owner must tap its one-use button before Oron writes to Calendar. An unknown result can be checked without resending it. | Webhook fixture verifies zero writes before approval, wrong sender, repeated approvals and a single provider receipt. |
