# Dinner scheduling handoff — 2026-10-20

Baseline: live Sites version 88, native source `d410e486903b788da37b4065fce7ef5c30974db1`, GitHub snapshot `0ccdc57407e8115cfe04e7987a6018e797e4aaf5`.

## Observed failure

Telegram correctly checked a free dinner interval, then lost it when the owner asked to book that slot under a quoted title with no location. The next explicit refusal of optional details received the same generic clarification. Availability metadata was saved, but action preparation supplied only prior human turns to its planner. The selected interval did not cross the boundary into the action draft. A persona change alone cannot repair that state handoff.

## Required behavior

- Preserve the selected exact interval, timezone, calendar, source/connection identity and contributing message lineage as structured state.
- Use the owner's title; leave explicitly omitted location and notes empty. Never infer guest addresses from names in a title.
- Ask one specific question only for a genuinely missing or ambiguous required detail.
- Recheck the interval before preparing the draft and before committing an availability-backed booking. A conflict or incomplete read must stop creation.
- Present one reviewable draft. No event write before the owner's explicit approval; no duplicate write on replay.
- Verify the created provider record against the approved payload before reporting success.
- Keep the voice friendly and direct in both model instructions and deterministic replies.

## Verification and release

Devin Cloud Ultra implemented the handoff, optional-field state, friendlier prompt/reply text and approval-time availability guard on isolated branch `devin/1792521859-dinner-handoff`, frozen at `ab1fff3a0e5f312aca99e375862db13c2b214e2c`. Root integrated its reviewed increments into canonical Desktop source. Cheaper subagents independently reviewed the behavior and source evidence; a bounded cheaper executor closed two additional negated/informational-intent routing cases after the Cloud freeze.

The first independent parser probe reproduced six failures in the WIP. Rechecks guided corrections for changed/invalid date/time, duration, quoted authority and explicit omission of prior values. The final independent probe passed **8/8**; the complete canonical backend suite passed **841/841**, followed by a clean TypeScript check. All local test runs blocked external network calls, and heavy checks ran serially through the shared memory/CPU gate. Logs are retained in the private evidence directory.

Tests exercise the actual chat handler and Telegram `handleUpdate` path, including draft creation without writes, a human-style approval callback, exact provider insert/readback, replay, cancellation, a new overlap before execution, edited intervals and a guarded draft changed to all-day. The latter fails closed; unguarded all-day actions retain existing behavior. No live approval or Calendar write was simulated as owner consent.

The production build passed. The exact source was committed and pushed as native Sites source `d4611a9f1d8c2b94ee0dbcd7220423055670823e`; saved version **89** contains that source and its matching build archive. Owner-private audience and existing runtime credentials/settings were preserved. Deployment `appgdep_6ad7bf5aac088191ace146894bf72d20` succeeded for version 89. Native source and outer GitHub snapshot source trees match.

The live test uses the owner's confirmed Friday interval and title; exact private details and screenshots stay in the ignored `outputs/dinner-flow-2026-10-20/` evidence directory. The owner will approve the real event personally in Telegram.

### Live verification

At 20:23 London time, a fresh Telegram question confirmed the selected Friday 90-minute interval using a current primary Calendar read. The subsequent “book that slot” request produced the exact requested title and interval, explicitly left location and notes blank, and added no guests. It reached the real Telegram approval card without repeating the earlier optional-detail question. The live web app displayed the same saved draft and local timezone correctly. An independent primary Calendar availability read immediately after drafting still returned no busy interval: no event was created before approval.

The owner subsequently tapped the Telegram approval. Independent Calendar search still found no event, and the action remained a draft: the approval was safely rejected after passive web review invalidated its bound revision. The follow-up repair and final outcome are recorded below. The saved web draft screenshot is the current proof; a separate native Telegram screenshot captured an older viewport and is labelled as stale, not used as proof of the new result.

Related primary-source research, including its independent corrections, is in [Agent conversation patterns](2026-10-20-agent-conversation-patterns.md). Existing approval, receipt verification and durable turn fencing are retained rather than replaced by another framework.


### Passive-review approval regression

Live follow-up exposed a separate UI/backend integration gap missed by the initial mocked flow: `ChatActionCard.load()` automatically inspects pending actions on mount and visible focus. Inspection unconditionally cleared approval and incremented the revision, so merely viewing the same draft in the web app invalidated the already-issued exact-revision Telegram button. The callback reached the service but correctly refused the stale binding; no event was inserted.

Devin Cloud Ultra implemented a narrow repair on branch `devin/1792525118-approval-inspection`, frozen at `8b193ad060829d03d221009a40625a9cfba762c0`, from GitHub main `325f4f8c09ba42495e409fd129a1c108c155f637`. Fresh inspection is idempotent only for the same payload, verified target and connection. It preserves the original inspection timestamp, revision and still-current exact approval while retaining guarded CAS, source, forgotten-context and lineage checks. Expiry, edits and connection/target changes still invalidate approval.

A paired-owner-only `/review [actionId]` command re-presents the same pending record with a new exact one-use challenge. It creates no new draft, makes no model call and performs no provider write. Multiple pending drafts require a specific choice. Callback revision/hash/expiry validation and execution/readback safeguards remain in force.

Root's network-denied canonical backend suite passed **845/845**, including repeated passive inspection followed by the original callback, expiry recovery, paired-account isolation and duplicate prevention. A separately authored adversarial probe passed **7/7**, covering preserved approval/TTL, connection/target drift, forgotten evidence and cancellation racing with inspection. The probe's initial cancellation case used the wrong fixture signature; that fixture was corrected without weakening its assertions. TypeScript passed. The production build passed. Native source `db51ade138eb1d8a6072572aa92bbfa38ae94a3c` and its matching archive were saved as version **90**; owner-private deployment `appgdep_6ad7c4d9aaa48191a983da168e7dedc1` succeeded with runtime environment revision 6.


### Completed live flow

At 20:46 London time, `/review` with the existing action ID reissued the same saved dinner draft. A web reload displayed its unchanged title, exact local interval and blank optional fields. The owner approved the refreshed Telegram card; Oron delivered “Verified calendar event” with the provider ID at **2026-10-20T19:46:50.808Z**. The same saved action is now succeeded, with a verified receipt in both web chat and Drafts. No duplicate draft was created.

An independent bounded primary Calendar search for the chosen Friday returned exactly one matching confirmed event and no next page. A separate read by its exact provider ID confirmed the approved title, **23 October 2026 19:00–20:30 Europe/London**, no attendees, empty location, whitespace-only description and disabled reminders. The provider ID matches Telegram and Oron's saved receipt. Private exact provider evidence and current Telegram/web screenshots are retained in the ignored evidence directory.

Acceptance result: availability → owner-selected slot → exact draft → explicit Telegram approval → provider creation and verified readback **PASS**. Desktop native source, GitHub snapshot source and live version 90 are aligned.
