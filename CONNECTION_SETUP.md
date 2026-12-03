# Connection setup runbook

## Hotel availability

“Check HotelDruid demo availability from 2027-06-03 to 2027-06-05 for 2 adults” checks one two-person demo room. Oron verifies the public form options and the response's arrival, departure, adult count and tariff. It reports the provider's total in EUR, any stated final charge or deposit, and the check time. The demonstration does not represent a real property's inventory. Opening the official form starts a separate provider session. [HotelDruid availability demo](https://www.hoteldruid.com/demo/dati/availability_tpl.php) · [HotelDruid booking engine](https://www.hoteldruid.com/en/booking_engine.html)

For a real stay, “Check hotel availability at Premier Inn London King's Cross from 2027-06-03 to 2027-06-05 for 2 adults” carries the requested details into the reply and opens that property's official page. Manchester City (Piccadilly) also has a verified property link. The property must confirm availability, total price and terms. Booking.com's Demand sandbox requires a test API key and affiliate ID. Hotelbeds likewise requires developer credentials. [Booking.com sandbox](https://developers.booking.com/demand/docs/getting-started/sandbox) · [Hotelbeds access](https://developer.hotelbeds.com/documentation/getting-started/)

## UK basketball shopping

“Find Nike basketball shoes in UK 9 under £80” checks the UK men's basketball-performance collection at SwiSh. Each result must have a UK shoe-size option, a GBP price and an available, non-backordered variant. Oron checks up to 64 products and excludes running shoes. It reads Shopify's public Storefront GraphQL API with GB market context. Shopify documents the Ajax API for Shopify-hosted themes. [Shopify Storefront API](https://shopify.dev/docs/api/storefront/2026-10) · [Ajax API scope](https://shopify.dev/docs/api/ajax)

“Find basketball shorts size XL under £35 in the UK” checks the exact size variation at Hoopsfix. T-shirts and hoodies are also supported. Oron checks up to eight catalogued products and reads each matching variation's own price, currency, stock and purchasability. Product links select the verified variant. Prices exclude delivery. A delivered-total limit or arrival deadline remains unverified until the merchant quotes it. Both paths open the merchant for the student's next step. [WooCommerce Store API](https://developer.woocommerce.com/docs/apis/store-api/resources-endpoints/products)

## Public market information

Ask “What is the EUR/USD reference rate?” or “Watch EUR/GBP below 0.84 GBP daily.” Each observation reports the currency per euro, source and as-of date. Confirmation records a silent baseline. A later observed crossing sends one alert and a return across the threshold rearms it. Multiple intraday movements can occur between these daily reference observations. Oron preserves the baseline on stale or unavailable data. ECB normally publishes around 16:00 Frankfurt time on TARGET working days. Oron allows 30 minutes for publication. The reference rates are informational and can differ from transaction prices. [ECB methodology](https://data.ecb.europa.eu/methodology/exchange-rates) · [ECB reuse terms](https://www.ecb.europa.eu/stats/ecb_statistics/governance_and_quality_framework/html/usage_policy.en.html)

“Show the latest ECB market news” reads the bank's dated press releases, speeches and interviews. “Watch ECB market news daily” alerts on new entries. [ECB press feed](https://www.ecb.europa.eu/rss/press.html)

“Show the latest AAPL SEC filings” and “Watch Microsoft SEC filings daily” cover annual, quarterly and current reports, including amendments. Deployment must supply a real operator contact email through `SEC_CONTACT_EMAIL` for the declared EDGAR request header. Recent filings use the SEC acceptance timestamp and link to the original accession in EDGAR. Prices, trading and portfolio access are outside this filing integration. [EDGAR APIs](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) · [SEC fair access](https://www.sec.gov/about/webmaster-frequently-asked-questions)

## Public football watches

Ask “Watch Arsenal fixtures and final scores in the Premier League hourly” or “Watch FC Bayern München in the Bundesliga for fixtures daily.” Oron resolves the exact team and league season, then asks for confirmation. An initial check records the current state. A later check alerts on a new fixture, changed kickoff, verified final score, or score correction. Watches use the existing scheduled checks and paired Telegram delivery.

The free public API covers the selected Premier League or Bundesliga season. The watch checks each team's next and previous league match. Games between checks and results that contributors enter late can be missed. A new season needs a new watch. Match links and data attribution accompany alerts. [OpenLigaDB API](https://api.openligadb.de/index.html) · [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/)

## Public YouTube upload watches

An exact channel URL or ID works without a YouTube Data API key when the canonical HTTPS `SITE_ORIGIN` and the existing private `TOKEN_ENCRYPTION_KEY` are configured. Ask “Watch https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw for new uploads hourly” and confirm the channel. Oron saves the watch, verifies a short-lived subscription with Google's hub, and tracks future public videos received from it. The first successful check stays quiet when nothing new has arrived. Existing schedule, quiet hours and paired alerts apply. Keep the exact callback path reachable by the provider while ordinary private Site routes still require sign-in. [YouTube push notifications](https://developers.google.com/youtube/data/guides/push_notifications)

Set the private Site environment variable `YOUTUBE_DATA_API_KEY` to a server-side Google API key restricted to YouTube Data API v3 to enable video-link channel identification and API-backed watches. An API-backed source reads the last 50 items in the verified channel uploads playlist and can resume when its key is restored. [YouTube channels](https://developers.google.com/youtube/v3/docs/channels/list) · [Playlist items](https://developers.google.com/youtube/data/reference/rest/v3/playlistItems/list)

To start from a video, choose YouTube channel uploads in the student workspace or ask “Watch https://www.youtube.com/watch?v=WN5O4vWCa54 for new uploads hourly” in owner chat. Student Telegram accepts “Watch https://www.youtube.com/watch?v=WN5O4vWCa54 for new uploads every 6 hours and alert me here”. Oron uses `videos.list` to verify the exact public video and show the channel. Approve the channel to begin monitoring future uploads. Video-derived watches use the configured API for every check. [Video API](https://developers.google.com/youtube/data/reference/rest/v3/videos/list)

Channel push watches report first-seen videos published after verification and watch activation. Google can delay or omit an event, and a video can be removed before its alert is read. YouTube’s robots policy disallows polling its common channel feed path. Instagram’s supported APIs require a professional-account integration. Oron’s existing Bluesky and Mastodon watch adapters use their respective public APIs for supported accounts. [YouTube robots policy](https://www.youtube.com/robots.txt) · [Google WebSub](https://developers.google.com/youtube/data/guides/push_notifications) · [Instagram Platform](https://developers.facebook.com/documentation/instagram-platform/overview) · [Bluesky author feed](https://docs.bsky.app/docs/api/app-bsky-feed-get-author-feed) · [Mastodon account statuses](https://docs.joinmastodon.org/methods/accounts/#statuses)

## Immediate Telegram delivery — 15 October 2026, build 38

**Instant Telegram delivery is active and passed a closed-app native Telegram test.** The main Oron Site remains owner-private, environment 6. A separate explicitly approved public relay is live at [oron-telegram-relay](https://oron-telegram-relay-261015.bedelau59.chatgpt.site/). The main build 38 version `appgprj_6abb1e9652448191a536aaedd345ff00~appgver_75ede06aa9d4819197ce942c65160205`, source `5527c9bad6fe49dd125169a1b44d965d6e8ff267`, tree `4c0006ac8c8c90339c937cb561645650a69e9dc2`, was redeployed successfully as `appgdep_6ad1284ba3208191918b036c309da826` at 20:24:12.674 Europe/London. Relay project `appgprj_6ad12811be948191a3afef7946da384d`, version `appgprj_6ad12811be948191a3afef7946da384d~appgver_ccab02b78c1481919a01f05fe827ea63`, source `05e04daa33d20ae6a6e7a7902d5200df1ba00f74`, tree `e0f3a816b41ba6bef8d44b3572a23d702bdb51cf`; deployment `appgdep_6ad129d37b408191a2f549833cf8138f` succeeded at 20:30:45.879 Europe/London.

Live checks: relay root returned 404; unauthenticated webhook POST returned 401; authorized ignored-update POST returned 200 without reflecting private data. Private Telegram setup returned 200 with configured, active and registered all true and zero pending updates. Native `oron_status` reported webhook mode and `confirmed:true`. At 20:26 London time, with the Oron app closed and its in-app browser on about:blank, the paired account received the unique reply “Oron instant check 2041 passed.” visible about 18 seconds after sending. That is the observation time for this one test, not a precise delivery latency or sustained reliability result. No polling, `run_updates` or manual drain was used for the test; no local daemon or Mac process is required.

The 11 main-webhook and 4 relay focused tests, TypeScript and production builds pass. Provider/import results below remain the latest verified coverage; source imports and provider connections were not retested during activation. The existing hourly task remains disabled, and brief delivery remains disabled/on-demand. This one-message acceptance does not establish ongoing reliability or complete PRD acceptance. See [TELEGRAM_DELIVERY.md](TELEGRAM_DELIVERY.md) for the live topology and checks.

Provider and import status updated 15 October 2026 with build 37 evidence; Telegram activation status above is newer. Canonical site: [Oron](https://oron-assistant-260929.bedelau59.chatgpt.site/). Historical snapshot below is retained for its dated evidence.

## Current status — 15 October 2026

- **Release:** Native build 37 completed deployment to owner-private environment 5 at 13:10:10.617 London time. Source `0d8b8388ecd30e202bfb2ab8834788cbd9f7a2a1`, native tree `27dd4f57926de3f24be7abd11b693f5ec536cdb7`, deployment `appgdep_6ad0c28cbe2c8191a61a5f7a63b109d8`, version `appgprj_6abb1e9652448191a536aaedd345ff00~appgver_f782836f73d081918bd137385663afe9`. Build 37 fixes Google quota/403 classification: transient quota errors are sanitized as transient, while unknown permission errors remain revocation. Focused provider/lifecycle tests, TypeScript and production build passed. Native tree is clean. No full-suite pass is claimed. The source snapshot recorded here matches native build 37; the outer source snapshot is verified against the same native tree before the release commit.
- **Connection health and imports:** Check all reports all four integrations Connected. The 13:08 bulk sync shows all 23 remote sources and 35 vault sources ready (58 source cards; no `notReady` cards). Imports remain bounded and can be partial: Drive returned 71 files, with 29 listed oversized/unsupported files skipped and marked partial; Gmail returned 100 messages ready/partial; Calendar returned 16 events ready; GitHub returned one README document ready; all 19 identified Notion roots are ready, including all three database roots. The System People root ID could not be resolved, so no import is claimed for that root.
- **Credentials and scope:** Google read-only consent covers Gmail, Drive and Calendar. Notion permissions cover Read, Update and Insert on all 20 current top-level pages, including private pages (System 1, Workspace 6, Shared 1, Private 12); provider permissions do not establish that Oron write tools exist. The GitHub PAT is saved and scoped to bede-lau/Oron; broader private-repository access is not granted. Google OAuth remains in Testing; token longevity is not established.
- **Chat smoke test:** Build 37 answered a next-event time question using only the selected saved Calendar source and returned one Calendar citation. The citation links to the Calendar provider, not an individual event. Normal chat context was restored afterward: all available sources selected, strict source mode off, web search unchanged/off. This is one live retrieval check, not a general grounding benchmark.
- **Telegram and scheduled delivery:** One clean cloud-only MCP writer/delivery run is verified: the MCP run reported one item processed/received/accepted, and Telegram separately delivered one unique reply while the Oron tab was closed. The run started `11:54:17Z`, completed `11:55:25Z`, and recorded `lastTick=11:55:15.747Z`. This proves one run; ongoing hourly reliability is not stress-tested. The hourly schedule is preserved and the task prompt says to run once per invocation. No due brief or reminders were found; brief delivery remains disabled and on-demand.

## Verification checklist

- [x] Check all reports Gmail, Drive, Calendar, Notion, GitHub and Telegram connected/read access working.
- [x] Gmail returned 100 messages ready/partial after explicit retry; Calendar returned 16 events ready.
- [x] Drive returned 71 files; 29 listed oversized/unsupported files were skipped with partial status.
- [x] All 19 identified Notion roots, including all three databases, are ready.
- [ ] Resolve the System People root ID; no import is claimed.
- [x] All 35 vault source cards are ready.
- [x] GitHub PAT is saved; the Oron README import is ready.
- [x] One clean cloud-only MCP writer run correlated with one actual Telegram delivery while the tab was closed.
- [ ] Stress-test continued hourly-run reliability.

Keep credentials out of chat, source control, screenshots and this runbook. Google client secret, Notion token and GitHub PAT are saved in live private Settings; do not copy them into documentation.

---

## Historical snapshot — 11 October 2026 (superseded above)

Status recorded 11 October 2026. Canonical site: [Oron](https://oron-assistant-260929.bedelau59.chatgpt.site/).

## Google

- The existing **Oron Integrations / Oron Site** OAuth client is prepared. Its authorized origin and callback match the canonical Site deployment.
- Gmail and Drive APIs are enabled; Calendar API was enabled today.
- The owner Gmail account is added as a test user. Gmail, Drive, and Calendar read-only scope declarations are saved.
- Still pending: the client secret and the owner's OAuth authorization. The Google app is observed in **Testing** status; no longevity assumption is made.
- After credentials are entered in Oron Settings, complete Google authorization and verify all three services.

### Enable Google Tasks

With your Google account already connected, open **Settings → Google → Enable Google Tasks**. Oron asks Google for the Tasks permission in addition to your existing grants. Select the same Google account and review the consent. After Google returns to Settings, open Action review and select **Google Task** to check provider availability. Each task you create still needs an exact approval. For an end-to-end Telegram check, link a named private commitment to that reviewed task, then complete the exact task in Google Tasks and check for one verified Telegram notice. [Google incremental authorization](https://developers.google.com/identity/protocols/oauth2/web-server#incrementalAuth)

## Notion

- The workspace-specific internal **Oron** connection has been created and verified. Read content is enabled; Update content, Insert content, comment access and agent capabilities are disabled, with No user information selected. The Notion UI confirmed the update.
- Still pending: the owner must save its internal connection token in live Oron Settings and choose the intended page(s) to share. Page access and a successful import are not yet verified.
- Verify the token identity, then import one deliberately shared page and confirm the source is ready with `documentCount > 0`.
- Official guides: [Create integrations with the Notion API](https://www.notion.com/help/create-integrations-with-the-notion-api) and [Add and manage connections](https://www.notion.com/help/add-and-manage-connections-with-the-api).

## Telegram

- The existing `@Oron_bot` token is valid. Do not record the token here.
- The owner account was paired successfully on 11 October at 16:39 London time. The live Site checked the pending code automatically and displayed Linked; the bot acknowledged the link.
- Live health displayed Connected at 16:40. A real chat smoke test received “Oron connected.” from the bot. Scheduled brief delivery and recovery remain separate, unverified acceptance gates.
- Initial pairing now checks immediately and every five seconds while the Site is visible; expired links offer Get new link. Paired messages are checked while open. Closed-app replies depend on the existing hourly cloud schedule or a companion service, so continuous instant delivery is not established.
- Pairing codes expire after 10 minutes and remain one-use. Do not record codes here.

## Verification checklist

- [ ] Google health checks pass for Gmail, Drive, and Calendar; import an actual source successfully.
- [ ] Notion token identity is correct; import one deliberately shared page and confirm `ready` with `documentCount > 0`.
- [x] Telegram pairing state is linked and health is connected; completed an actual chat smoke test.
- [ ] Run verification against the canonical Site deployment. Local preview uses a separate development database; matching source code does not share settings or connection state.

Credential creation must be handed to the user under the browser's credential rules. Have the user enter secrets directly into the live Site's private Settings fields; keep them out of chat, source control, screenshots and this runbook. Retest after each completed manual step and update this status only from verified results.

## UK test bank

The private Settings page shows **Test bank** when the server has `PLAID_SANDBOX_CLIENT_ID` and `PLAID_SANDBOX_SECRET`. Set both through the Site’s server secret settings. Existing encrypted storage uses `TOKEN_ENCRYPTION_KEY`. This integration calls only Plaid Sandbox and requests Transactions. Use a simulated UK institution and complete the account choice on the Plaid-hosted page. Return to Settings and select **Check connection**, then **Read test accounts**. Each read shows up to 100 transactions from the last 30 days, source, currency and balance freshness. The account data is displayed on demand. Disconnect revokes the sandbox Item and removes Oron’s local credential. If an exchange ended ambiguously, inspect the sandbox Item in the Plaid dashboard before establishing a new connection.

Reading the account overview requests 30 days. “Review 90 days for repeating charges” requests up to five pages of 100 transactions and separately checks the last successful institution update. Missing pages, a changing total, duplicate rows, a missing update time, or an update older than 72 hours withhold recurring suggestions. A complete response describes the transactions the institution supplied for the window. The estimate needs three or more posted, similarly sized weekly or monthly outflows to the same merchant in one account and currency. It excludes transfers, card repayments, pending entries and identified refunds.

Candidates display the dates and amounts used. A separately confirmed reminder uses the selected local time and saves the generic text “Review a possible recurring expense” in Agents. The account history stays in the transient review. Disconnecting the bank removes access to it. An owner can dismiss the generic reminder in Agents. [Plaid transaction states](https://plaid.com/docs/transactions/transactions-data/) · [Transactions API](https://plaid.com/docs/api/products/transactions/) · [Item update timestamps](https://plaid.com/docs/api/items/) · [Plaid's sample transaction integration](https://github.com/plaid/tutorial-resources/tree/main/transactions)

The sandbox is free. UK production eligibility and pricing require separate verification with Plaid. [Sandbox](https://plaid.com/docs/sandbox/) · [Hosted Link](https://plaid.com/docs/link/hosted-link/) · [UK pricing](https://plaid.com/en-gb/pricing/)

## Student journal pilot

Pin the private Site owner first. To enroll consenting students, configure the server binding `STUDENT_JOURNAL_PARTICIPANTS` with a JSON array of exact authenticated ChatGPT user IDs, for example `["student-a","student-b"]`. An absent or malformed value enrolls nobody. Ensure each participant can reach the authenticated Site under its actual publication settings.

When an enrolled student opens Oron, their private journal opens with journal and overview consent initially off. Each student controls those preferences. Entries are encrypted in a namespace derived from the pinned owner and signed-in student. The pilot provides no personal email, bank, Telegram, health-account connections or owner settings. Group participation uses its own invitations and preferences.

In owner Settings, use **Student workspace access** to revoke or restore a student. Revoke here before removing the deployment binding entry so old running instances also see the withdrawal. A revoked student cannot read or write through the journal service. Restoration returns their saved entries. Revocation retains the records and cannot erase information a participant already viewed or copied.


### Optional private study goals

Keep the journal roster as configured. For each student who also wants private study goals, include their exact account ID in a separate server binding, `STUDENT_STUDY_GOAL_PARTICIPANTS`, using the same JSON array format. Study goals require membership in both lists. Leaving the second binding absent preserves the journal-only experience. Owner Settings lists the features configured for each participant. To withdraw access across running instances, revoke the student's workspace in Settings before changing a binding.

The student reviews their title, first step, check-in days, time, time zone and tone before saving. A due check-in appears when they open or refresh their workspace. Recording a late check-in advances to the next scheduled occurrence. Stopping a goal ends its check-ins. Removing a stopped goal clears its private content. These goals have no linked messaging destination or background delivery job.

### Optional private student Telegram

First configure and verify the Site bot's Telegram webhook in owner Settings. Add each consenting student's exact account ID to `STUDENT_TELEGRAM_PARTICIPANTS`, a separate JSON array. Private Telegram requires membership in the journal, study-goal and Telegram lists. An omitted or malformed Telegram list leaves delivery off. The application checks the bot identity and its registered webhook when the student starts linking.

The student opens **Your private Telegram**, selects **Connect my private Telegram**, opens the five-minute invitation in their own one-to-one Telegram chat and presses **Start**. They return to Oron, select **Check Telegram connection**, inspect the reported Telegram username and chat suffix, then choose **Confirm my Telegram account**. A student can cancel and restart if the displayed account is wrong. An owner chat, bot account, group chat or a chat already linked to a different student cannot be claimed. The signed webhook handles private goal conversations after confirmation. The student must separately enable delivery on each goal that should send automatic check-ins.

Under **Notification quiet hours**, a student can set the start, end and delivery timezone for enabled study check-ins, reminders and watch alerts. The default window runs from 22:00 to 07:00. A blank timezone uses each goal or reminder’s scheduled timezone and Europe/London for watches. Matching start and end times turn quiet hours off. These preferences apply only to automatic messages the student has already enabled. A reminder’s scheduled time and timezone stay unchanged.

For a recurring study or workout goal, use Telegram’s Reply action on its latest check-in. “I did 2 of 5 practice questions”, “I missed my workout”, or “Could you give me one gentle next step?” gets one short response in the goal’s chosen tone. Your reported progress stays in the private Telegram chat. Oron keeps the inbound message ID for duplicate protection and leaves the completion, next step and schedule as they were. Coaching is silent during your quiet hours and doesn’t queue a later message. “Check in”, “skip”, “pause” and “stop” remain explicit controls. Loop Habit Tracker likewise models an explicit completion, a skip, and an unknown day separately. [Loop’s entry model](https://github.com/iSoron/uhabits/blob/dev/uhabits-core/src/commonMain/kotlin/org/isoron/uhabits/core/models/Entry.kt)

**Unlink Telegram** stops future deliveries to that destination. A Site owner revoking workspace access also clears the pairing and pending conversation. Regranting workspace access requires the student to connect again. Use the owner revoke control before rolling out narrower server bindings. A change to the configured bot or its webhook requires the student to verify the connection again. Messages already accepted by Telegram remain with that service. [Telegram private bot deep links](https://core.telegram.org/bots/features#deep-linking) · [Telegram webhook authentication](https://core.telegram.org/bots/api#setwebhook)

### Private student commitments

In **Your day**, enter a single promise such as “I promised Maya Chen I’d send the slides by tomorrow at 4pm” or start with “Capture a commitment:”. Check the original text and edit the task, literal person name, deadline date, time and time zone. Phrases such as “them” and “Friday afternoon” leave fields open for correction. Choose **No person** when appropriate. **Review commitment** shows the exact fields, and **Save private commitment** adds the encrypted one-time item to your workspace. The review expires after ten minutes. Saving or cancelling clears the original note from the draft.

Active reminders show the saved name and deadline, including overdue commitments until you dismiss them. Rescheduling keeps the reviewed name. This capture uses the student's existing study/reminder enrollment and performs no contact search, calendar write or Telegram delivery. The existing voice flow continues to produce ordinary one-time reminders. Vikunja's open-source quick add also extracts a due date from typed task text. Oron adds an explicit review and treats the name as a private label. [Vikunja Quick Add Magic](https://vikunja.io/help/quick-add-magic/)

### Student spending ledger

Set `STUDENT_LEDGER_PARTICIPANTS` to a JSON list of exact signed-in identities already enrolled in the student workspace. A student opens their private ledger to review additions, corrections or removal. They can enter amounts in supported currencies and keep recorded figures separate from estimates. Entries stay encrypted in the student's namespace and do not use bank credentials. Review tokens expire and become unusable if access is revoked or restored. The owner sees enrollment status only.

### Student Apple Health imports

Set `STUDENT_HEALTH_IMPORT_PARTICIPANTS` to a JSON array of the exact signed-in identities already enrolled in the student workspace. Enrollment exposes the Apple Health card. Each student must enable imports, choose a reviewed iPhone export, and confirm its contents. The student route stores one encrypted snapshot in that student's namespace. Workspace revocation blocks reading and writing immediately. Restoring access retains previous totals and invalidates older review screens. The student's Disconnect control removes their stored snapshot. No Apple, Google or Telegram token is required for the file import. The physical iPhone app still requires HealthKit permission. See the [iPhone checklist](ios-health/README.md).

### Optional student public page watches

Students can choose **Watch through** and enter a named time zone while reviewing a watch, or append `through 2027-03-28 Europe/London` to a private Telegram watch request. The selected day is included. Review shows the exact UTC instant when the following local day starts. The cutoff applies to source checks, retries, snoozes, and alerts waiting for quiet hours to end. An alert already submitted before the cutoff can receive a later receipt. Refreshing the watch panel shows its expired status and retained source evidence, including when the scheduler has been offline. To monitor the source again, review a new watch. Older watches continue with their original settings. This uses the time-zone-aware end boundary found in [APScheduler’s interval trigger](https://github.com/agronholm/apscheduler/blob/3.x/src/apscheduler/triggers/interval.py).

Each watch shows its next scheduled source check, last verified read, and most recent failed attempt when known. The retry time is the earliest eligible scheduler pass. Notification delivery has its own schedule. A 24-hour or seven-day snooze cancels queued alerts and skips observations until the deadline. The first successful check after waking establishes a fresh baseline. Students can resume early, pause indefinitely, or stop the watch. Snooze durations are elapsed hours across daylight-saving changes. The open-source changedetection.io watch model also distinguishes source checks and errors from notification errors. [changedetection.io Watch model](https://github.com/dgtlmoon/changedetection.io/blob/master/changedetectionio/model/Watch.py)

Set `STUDENT_PUBLIC_WATCH_PARTICIPANTS` to a JSON array of exact authenticated IDs already enrolled in the private student workspace. Absence, invalid JSON and wildcards enable no watches. Adding the watch roster grants access to this feature only. Telegram alerts additionally require a separately enrolled, verified private chat and a separate choice on the individual watch.

In **Public page watches**, enter a known public HTTPS page on **www.gov.uk**, **www.gov.scot**, **www.gov.wales** or **raw.githubusercontent.com**. Choose an interval of one, six or 24 hours. The student reviews the canonical URL, interval, precise destination and visible-text coverage before confirming. In verified private Telegram, “watch https://www.gov.uk/student-finance every 6 hours and alert me here” starts the same review. Confirmation requires the matching code. Monitoring begins with the next available scheduler pass. The first successful read saves a quiet baseline. Pause stops checks, resume takes a fresh baseline, and stop ends the watch.

The reader shares the owner watch's robots checks, bounded reads, redirect refusal, provider lease and rate limits. The student's URL and configuration are encrypted. Monitoring stores a digest of visible text; page text never becomes a chat instruction. A failed read retains the prior baseline. An uncertain alert shows its status, with automatic replay suppressed. Checks compare observations, so intermediate revisions can be missed. The pilot allows eight open watches, 50 saved records per workspace and at most two due reads per scheduler pass. These page watches use whole visible-text changes. Rich search, phrase matching and source discovery are separate features.

During quiet hours the watch shows the number of changes waiting and the next delivery check in the student’s notification timezone. After quiet hours, the scheduler rechecks current permission and can send one summary to the originally verified chat. The receipt identifies the timezone of the attempt. An edit to the quiet window can release a pending alert on the next scheduler pass. Pausing or stopping cancels a queued alert. A different Telegram connection cannot receive it.

The implementation uses the baseline-and-change pattern also found in changedetection.io. Oron's reader uses its existing four-host public source controls. [changedetection.io](https://github.com/dgtlmoon/changedetection.io) · [Live GOV.UK student finance page](https://www.gov.uk/student-finance)

### Exact UK shoe-price watches

In the enrolled public watch panel, choose the SwiSh UK men’s basketball source, then paste the selected variant URL, enter the exact UK size and choose a GBP item-price target. Review the scope and channel before confirming. A valid in-stock price must cross the threshold from above. Delivery costs stay with the retailer. Restock establishes a fresh baseline. A delayed alert checks the exact item again before sending. Unreadable release checks retry after 15 minutes and expire the alert after three failures. Other watches remain schedulable.

### Reviewed public social links in private Telegram

Add the consenting student's Site ID to `STUDENT_SOCIAL_READ_PARTICIPANTS` in addition to the values needed for private student Telegram. In that chat, paste one original public Instagram, Facebook, X or YouTube post. The review shows the exact link, reader scope and possible model processing. A matching confirmation in the same binding is valid for ten minutes. The feature reads the one approved link. External posting, continuous account following and fetched-media storage are outside this flow.

### Student Telegram voice reminders

In a linked private Telegram chat, type **voice reminder**. Oron explains that OpenAI will transcribe the next voice note. Send an original Ogg/Opus or M4A/AAC note within ten minutes, for example “Remind me to ask Maya about the group project tomorrow”. A note can be up to 60 seconds and 2 MiB. If the day or time is missing, type it in the same chat. If a name or task was misheard, type **change task to** followed by the full corrected task. Check the task, date, time and time zone, then type **confirm reminder**, send a corrected time, or type **cancel reminder**. **Cancel voice reminder** withdraws unused transcription permission.

The signed webhook checks the private student, current bot and current chat link before fetching and transcribing. Oron keeps the audio and full transcript in memory during that request. It stores the private encrypted reminder review for ten minutes and retains content-free duplicate and usage markers for one day. The limit is four voice attempts per fifteen minutes and twelve per day for each student. The Site needs its existing OpenAI transcription configuration. Telegram and OpenAI operate their own services and retention policies.

### Student Google Calendar

An enrolled student can connect one Google account in **Student Google Calendar**. The student chooses an account on Google, returns to the same signed-in Site identity, and confirms the account shown in the workspace. **Read today** and **Read tomorrow** fetch up to 50 primary-calendar events in the selected time zone. Oron indicates when Google has another result page. These reads run only when the student asks on the web. An enrolled student can also select **Include calendar events** in **Your day**. The web brief shows the selected local date, time zone and successful Google check time beside its workspace agenda. Switching days or leaving the tab clears that read. If Google is unavailable, the workspace agenda remains visible. Telegram briefs use private workspace records.

For a reviewed pilot, use a dedicated Google Cloud project solely for student calendars. Enable the Google Calendar API, configure the OAuth consent screen and eligible test users, and create a **Web application** OAuth client. Register the exact HTTPS redirect URI `<SITE_ORIGIN>/api/student-workspace/google-calendar/callback` and keep client secrets in private Site configuration. The runtime requires the following settings.

| Setting | Value |
| --- | --- |
| `SITE_ORIGIN` | Canonical HTTPS Site origin, without a trailing slash |
| `STUDENT_GOOGLE_PROJECT_NUMBER` | Numeric project number for student calendars |
| `OWNER_GOOGLE_PROJECT_NUMBER` | Distinct numeric project number of the existing owner Google integration |
| `STUDENT_GOOGLE_CLIENT_ID`, `STUDENT_GOOGLE_CLIENT_SECRET` | Dedicated student web client credentials |
| `STUDENT_GOOGLE_CALENDAR_PARTICIPANTS` | JSON array of explicitly enrolled Site user IDs, also present in `STUDENT_JOURNAL_PARTICIPANTS` |
| `TOKEN_ENCRYPTION_KEY` | Existing workspace encryption key |

Grant only `openid` and `https://www.googleapis.com/auth/calendar.events.owned.readonly`. The connector verifies Google’s signed identity token and the bearer token’s subject. It rejects shared projects and unexpected grants. Refresh credentials are encrypted under the private student workspace. Event titles and times are returned on demand without being stored. A Google account can have one current student binding.

**Disconnect from this workspace** asks for confirmation, removes the stored local access, and invalidates in-flight reads. To remove the permission at Google, use **Manage permissions in Google Account**. A workspace access revocation also removes its local credentials. Pending account reviews expire after ten minutes.

Before enabling a real tester, review the project numbers, exact callback URI, OAuth consent settings and test-user enrollment. The automated tests use synthetic accounts, signed local ID tokens and provider responses. A real student authorization and a consented Google event read are separate pilot checks. [Google Calendar scopes](https://developers.google.com/workspace/calendar/api/auth) · [Events list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list) · [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) · [Google revocation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke)

### Reviewed student Google Calendar event creation

Students with an active read-only calendar connection can separately enroll for **Create one event**. Add their Site user IDs to `STUDENT_GOOGLE_EVENT_PARTICIPANTS`. Configure `STUDENT_GOOGLE_WRITE_PROJECT_NUMBER`, `STUDENT_GOOGLE_WRITE_CLIENT_ID` and `STUDENT_GOOGLE_WRITE_CLIENT_SECRET` in the private Site environment. Use a dedicated Google project with a number distinct from both the owner and student read-only projects. Enable its Calendar API, register the web redirect `<SITE_ORIGIN>/api/student-workspace/google-event/callback`, and register eligible OAuth test users. Keep the read-only settings and consent active.

The student reviews the title, local start and end, time zone, optional location and primary calendar. Google’s minimum owned-event write scope is `https://www.googleapis.com/auth/calendar.events.owned`. Google grants it for events on owned calendars; Oron uses it once for this reviewed primary-calendar event. The other requested scope is `openid`. The student chooses the same Google account as their read connection and returns to the workspace for **Confirm and create event**. Editing the draft requires new consent. An unused review expires in ten minutes. The app requests online access and stores no write refresh token.

Oron creates one private, timed event without attendees or alerts. Google calendar sharing rules still apply. Before sending, Oron records a stable event ID and removes the local write credential. It verifies the result using the independent read-only connection, exact submitted fields and a private event marker. A retry or **Check original event** reads the original ID. If a response was lost, check Google before closing an unverified review or starting a replacement. Local receipts expire after seven days. Disconnecting the read connection or revoking workspace access clears the local event review. Neither operation alters an event already sent to Google.

The fixture suite covers two independent accounts, signed OAuth callbacks, explicit confirmation, a lost response and provider readback. Before any live pilot, verify the separate projects, consent screen and enrolled account, then obtain approval for one specific real event. [Google event insertion](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) · [Google event IDs](https://developers.google.com/workspace/calendar/api/guides/create-events) · [Event retrieval](https://developers.google.com/workspace/calendar/api/v3/reference/events/get)

### Student calendar files

A student with an enabled study workspace can choose a local `.ics` file under **Your day**, review the event dates and file name, then select which changes to save. Floating times use the zone shown in the review. The day brief attributes each imported event to its file. A later file can update an event with a higher iCalendar sequence or cancel the same UID at the current or a higher sequence. The signed-in student must review these changes too. To clear the imported calendar, choose **Forget imported calendar** under **Your day**, review the source files and counts, then choose **Confirm forget**. This clears saved events, cancellation history and the pending import from the private workspace. The original calendar files stay on the student’s device.

Imports support individual dated events and all-day spans, up to 64 KB and 80 entries per file. Recurring series, exception rules, unsupported zones and conflicting entries are skipped. The local agenda uses the most recently reviewed files and the student’s own study records. Students with a separate primary-calendar connection can request its events for the selected day on the web.

### Student attachment calendar files

Set `STUDENT_CALENDAR_CAPTURE_PARTICIPANTS` to a JSON array of exact authenticated user IDs already enrolled in the student workspace. In **Make a calendar file**, a student selects one PDF, PNG, JPEG, text file or CSV and chooses **Extract event for review**. Oron sends the selected contents with a generic filename to the configured OpenAI interpretation model. Oron enforces a 4 MB file limit, a 24,000-character text/CSV limit and eight extraction requests per student per 15-minute bucket.

The student reviews the source filename, fingerprint, event title, location and exact date bounds. Ambiguous details require clarification. An unreadable attachment requires a replacement. Corrections are validated locally by Oron. The current browser holds a review token for 15 minutes. Oron stores a random current-review identifier and rate-limit counter. The file bytes and event details stay out of Oron's database and object storage. A newer selection, correction, discard or owner withdrawal invalidates earlier review permissions.

**Approve and download .ics** produces one event for manual import. Timed events export UTC timestamps. All-day events use dates with an exclusive end. A repeated download of the same review has the same event UID. The student chooses the calendar and completes import in their calendar app. [iCalendar standard](https://www.rfc-editor.org/rfc/rfc5545) · [Independent test parser](https://github.com/mozilla-comm/ical.js)

### Responding to a proposed group time

A joined member can accept, choose **Can’t make this time**, or clear their own response. The board shows the number accepted, unavailable and still to respond, alongside the viewer’s own answer. Small groups can sometimes infer individual answers from counts. Choosing unavailable leaves shared availability and membership intact. A newly proposed time needs fresh responses from everyone. Each member can download a personal calendar file only while all current members accept the current proposal. These choices follow the distinction between unanswered, accepted and declined participation in [iCalendar](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.2.12) and the yes/no scheduling option in [Rallly](https://github.com/lukevella/rallly/releases/tag/v4.16.0).

Only members who enabled board notices see response-change notices. Private Telegram delivery requires its separate existing consent. A queued response alert can be sent while it is the latest response for a current future plan. The board retains earlier notices as history.

Set `GROUP_COORDINATION_PREVIEW=pilot` to open the signed account ID page at `/group-coordination/access`. A person can share their own ID privately to opt in. Set `GROUP_COORDINATION_PILOT_PARTICIPANTS` to the exact JSON list of consenting IDs. The board stays closed with an empty roster. An enrolled person still needs to accept their group invitation. Keep the preview flag unset to disable the pilot.

### Shared group tasks

Under **Shared tasks**, choose **I’ll own this task** or invite another joined member as the proposed owner. That member can accept or decline on the board. Once accepted, only the member who took the task can mark it done. The proposer can withdraw an unanswered invitation. A declined or released task can be offered again. Leaving or losing membership clears open ownership and outstanding invitations involving that member. New membership requires fresh acceptance. Each board supports up to 40 tasks. Task changes stay on the shared board and do not generate plan notices or Telegram messages.

### Private Telegram alerts for group plans

Set `STUDENT_GROUP_TELEGRAM_PARTICIPANTS` to a JSON array of exact student account IDs already enrolled in the student workspace, study goals and private Telegram. The group preview and signed scheduler must be enabled. Opening or joining a group leaves Telegram alerts off. A joined member can turn on **Show plan updates on this board**, review the displayed suffix of their linked private chat and select **Alert my linked private Telegram**. Each board and each member has a separate choice.

A future proposal, time change, vote or withdrawal by another member queues a generic prompt to open the board. The message contains no group name, people, times or plan details. The board shows Telegram status beside the member's own notices. A confirmed receipt means Telegram accepted the message in the exact private chat. A missing provider receipt stays unconfirmed. The worker does not replay an uncertain attempt.

Delivery follows the student's configured quiet hours. Clearing the notice, opting out of board or Telegram notices, leaving the group, having membership or workspace access revoked, or relinking the chat prevents a pending notice from being sent under the former consent. After relinking, review the new chat suffix to enable alerts again. Only the latest twelve board notices remain eligible. A signed tick checks up to eight alerts and expires pending alerts over seven days old. During active scheduling, it prunes delivery receipts older than fourteen days in batches of up to thirty-two.

### Uber ride handoff from owner chat

Ask “Get me an Uber from London Euston station to London Paddington station.” Review both places, correct either one with “Pickup:” or “Destination:”, then reply “Prepare Uber link”. Opening the link transfers the displayed pins and labels to Uber. Uber handles availability, fare, payment, pickup-point selection and final booking. Oron stores this exchange in the current owner's conversation and excludes it from automatic memory formation. An unfinished review expires after 15 minutes.

For any other location, supply its label and a map pin in parentheses, such as `Example Gallery (51.506, -0.131)`. Oron does not geocode private addresses. If either pin is missing, the link opens Uber for manual entry of both locations. For timed trips, select the date and time in Uber. No client secret, rider token or paid API is used. [Uber ride deep-link specification](https://developer.uber.com/docs/riders/ride-requests/tutorials/deep-links/introduction)

The local London station markers cover Euston, Waterloo, Victoria, Paddington, Liverpool Street and King's Cross. Use “London” in the station name to select these markers. They represent the station, and the rider chooses the precise legal pickup point in Uber. Powered by TfL Open Data. [TfL StopPoint API example](https://api.tfl.gov.uk/StopPoint/940GZZLUEUS)

### Reviewed UK grocery basket

In owner chat, ask “Build a grocery basket with 2 x 500g organic jumbo oats and 1kg split yellow peas, under £10.” Oron supports four Hodmedod’s staples in 500g and 1kg packs, including organic jumbo oats, split yellow peas, speckled green lentils and whole Carlin peas. Select one to six of each pack. A missing size prompts a question. The review shows the exact SKU, number of packs, unit price in GBP and item subtotal. Quantities in stock, delivery fees and arrival dates are unverified.

“Prepare basket link” rechecks the item identities, availability and prices and checks that the merchant advertises its own cart-link endpoint. A changed offer needs another review. Reviews expire after ten minutes. “Cancel basket” closes the review. Oron uses anonymous, bounded catalogue reads and the merchant’s public capability list. It sends no customer address, account details, merchant cookies, cart mutation or payment request. The link contains only variant IDs, quantities and the cart destination. Opening it uses the customer’s own browser session. The shop can change the basket each time it is opened. The customer reviews its final contents and price there.

[Hodmedod’s merchant capability list](https://hodmedods.co.uk/.well-known/ucp) · [Shopify’s UCP cart permalink contract](https://shopify.dev/changelog/posts/cart-and-checkout-permalinks-now-support-ucp-at-buy) · [Open UCP permalink specification](https://ucp.dev/2026-08-25/specification/permalink/)

### Optional student grocery handoff

Set `STUDENT_GROCERY_PARTICIPANTS` to a JSON array of exact authenticated identities already enrolled in the student workspace. Their **Grocery basket** panel lets them choose up to four different Hodmedod’s products, each in a 500g or 1kg pack, with one to six packs per item. They enter a GBP item-subtotal cap and consent to an anonymous public catalogue check. The retailer receives product IDs. Oron retains the selections, budget and checked offers in a sealed review scoped to the participant. Discarding, opening or revoking the workspace clears the offer data. The review becomes unusable after ten minutes.

The student compares the item names, SKUs, quantities, unit prices and subtotal before choosing **Open reviewed basket**. On that click Oron rechecks the exact offers and the shop’s published basket endpoint. Changed prices require a fresh click. An unavailable pack, an exceeded budget or an expired review prevents handoff. After successful revalidation the browser opens the shop with only variant IDs and quantities. Delivery cost, delivery date, available quantity and checkout total are for the retailer to confirm. No order or payment runs in Oron. [Merchant capabilities](https://hodmedods.co.uk/.well-known/ucp) · [Shopify cart permalink documentation](https://shopify.dev/docs/apps/build/checkout/create-cart-permalinks)

### Reviewed phone calls in owner web chat

Enter “Call +44 7700 900123” to review a number locally, or use “Call Ava Example” with the exact name saved in Google Contacts. The latter asks for “Look up contact for call” before Oron searches the connected owner's address book. It uses the existing Contacts read permission and reads phone numbers only for a single exact contact. If the name is ambiguous, the record has multiple numbers, or Google returns a local-format number, enter the intended number yourself. These examples use fictional details.

The review shows the name and full number. “Prepare call link” checks a saved contact again and displays an “Open calling app” link for the reviewed number. The link expires ten minutes after the request began. Clicking it hands the number to the configured device app. The device determines the next screen and any call charges. Oron keeps the review in owner chat history and excludes it from automatic memory. The supported format covers UK geographic and mobile numbers with ten national digits and an explicit +44 prefix. Enter ordinary numbers without extensions or notes.

The implementation uses a global telephone URI with no post-dial parameters. iOS telephone detection is disabled for ordinary page text, so the reviewed link is the explicit handoff. Android documents dial-screen and immediate-call actions separately. Oron provides the URI and records no call-completion receipt. [RFC 3966](https://www.rfc-editor.org/rfc/rfc3966) · [Apple Phone Links](https://developer.apple.com/library/archive/featuredarticles/iPhoneURLScheme_Reference/PhoneLinks/PhoneLinks.html) · [Android phone intents](https://developer.android.com/guide/components/intents-common#Phone) · [Ofcom numbering data](https://www.ofcom.org.uk/phones-and-broadband/phone-numbers/numbering-data/) · [Google People get](https://developers.google.com/people/api/rest/v1/people/get)

### Student Gmail Inbox headers

Add the student’s Site user ID to both `STUDENT_JOURNAL_PARTICIPANTS` and `STUDENT_GMAIL_PARTICIPANTS`. Create a dedicated Google Cloud project, enable the Gmail API, and register a web client with the exact redirect `<SITE_ORIGIN>/api/student-workspace/gmail/callback`. Set `STUDENT_GMAIL_PROJECT_NUMBER`, `STUDENT_GMAIL_CLIENT_ID` and `STUDENT_GMAIL_CLIENT_SECRET` privately alongside `OWNER_GOOGLE_PROJECT_NUMBER` and the existing workspace encryption key. The Gmail project must be distinct from the owner and any student Calendar projects. Gmail enrollment works independently of Calendar enrollment.

The client requests `openid` and `https://www.googleapis.com/auth/gmail.metadata`. Google classifies the metadata scope as restricted. Review Google’s requirements for the chosen audience and publishing status before enrolling real accounts. The student chooses an account at Google and separately confirms the read connection in their signed-in workspace. Disconnecting removes the encrypted local credential. The student can also withdraw the app’s grant in Google Account. Restoring revoked workspace access requires a fresh link. [Gmail OAuth scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)

**Read Inbox headers** reads one page of up to 12 IDs with the INBOX label. Google’s metadata scope prohibits the list query parameter `q`. **Find exact subject** compares the complete decoded subject locally, ignoring case and surrounding whitespace. Results sort by the Gmail received time within that page. The view shows how many headers were checked, any messages that moved or disappeared, and whether Google returned a further page. Oron requests Subject and From in metadata format, projects the received time, and stores no search or message content. The same Google API format and explicit header selection are available in the open-source gogcli client. [Google message listing](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list) · [Google metadata retrieval](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get) · [gogcli metadata retrieval](https://github.com/steipete/gogcli/blob/main/internal/cmd/gmail_get.go)

Automated verification uses separate synthetic signed-in Site users and Google identities. Genuine pilot evidence requires independently consenting student accounts, an approved project configuration, and an explicitly requested read in each session.

## Student direct Tube timetable

Set `STUDENT_TUBE_TIMETABLE_PARTICIPANTS` to a JSON array of exact authenticated IDs already enrolled in the private student workspace. The panel and route require that separate enrollment. Students can explicitly check scheduled Bakerloo and Jubilee journeys between selected central stations from 05:00 to 23:00 London time, today or over the next seven days. Checking fetches a public timetable for the exact line and ordered station IDs. The GOV.UK England and Wales holiday calendar supports ordinary-day selection. Each result shows when Oron checked its source and links to the official Journey Planner. [TfL Unified API](https://api.tfl.gov.uk/) · [GOV.UK bank holidays](https://www.gov.uk/bank-holidays)
