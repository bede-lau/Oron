# Final production verification, 27 October 2026

PR #4 was reviewed and merged as `e46cea4aa493c1f74d09eed96ff08d9568511d55`, from reviewed head `07a4870dfd69697f8066e74ed49920bebf606d12`. GitHub showed its check passing and no conflicts. The clean merged snapshot passed 1,574 backend tests and 5 scheduler-service tests.

## Failures found and repaired

- A Calendar read ending in “Do not create or change any event” fell through to model synthesis, which falsely said the calendar was unavailable. Only a complete trailing no-change clause is now exempted from the write-word exclusion. Negated reads, positive writes, third-party, quoted and hypothetical requests remain excluded. “My calendar agenda” also no longer names an unknown time zone. The exact failed request subsequently returned the live agenda through Telegram.
- A Calendar booking saying “with no guests” fell out of the booking parser and produced a prose-only draft. The explicit absence of guests now stays in the verified booking/clarification flow. Positive guest and invitation requests retain their existing restrictions. The live retry preserved its title, description and interval, produced an actual review card, then created a verified event after approval.
- A combined Notion read rejected a page URL although the ordinary reader accepted it. The combined adapter now accepts one validated Notion URL through the same eligible-source and connection guards. Multiple different URLs, non-Notion URLs and excluded source scopes fail before provider access.

Each observed failure was reproduced by a regression before its repair. The final application suite passes **1,578 tests**, with zero failures, cancellations or skips. Type checking and the Sites production build pass. The separate scheduler service passes all **5 tests**. No dependency, permission, primary model or approval-gate changes were needed.

## Fresh live checks

| Path | Evidence | Outcome |
| --- | --- | --- |
| Scheduler | Labelled one-time reminder `f4p7`, due 02:42 Europe/London, visibly received by the paired Telegram bot at 02:42; Settings subsequently showed completed, 1 run, last sent | Pass; no manual tick used |
| Scheduler authentication | Forged HMAC request returned HTTP 401; genuine Railway worker continued successful ticks | Pass |
| Failover | Owner diagnostic simulated primary 503 and timeout, then called the real `gpt-5.4-mini` backup; healthy primary remained `gpt-6-luna`; auth failure stopped without retry | Pass; faults confined to each diagnostic |
| Google Calendar | Failed Telegram read reproduced, then returned 2 live events after repair. Separate approved synthetic event was independently read from Google with exact title, times, description and no attendees | Pass |
| Gmail | Bounded real inbox read; approved synthetic email to the owner's own account was verified by Oron and independently found in Gmail, message `1a17b428c264cc56` | Pass |
| Drive | Real bounded text-file import; existing main capture remained 73 items with its existing partial-coverage explanation | Pass |
| Google Tasks | Approved synthetic task was verified by Oron, provider ID `Y3RfNnU0NlY3eGc4NkZOcg`, and independently visible in Google Tasks | Pass |
| Notion | Real selected-page read; approved synthetic append was verified by Oron and independently read through the Notion connector | Pass |
| GitHub | Real repository/README read through Oron's configured connection; repository access checked, not just token presence | Pass |
| Telegram | Real incoming text, live Calendar answer, and unsolicited scheduled reminder delivery to the paired bot | Pass |
| WhatsApp | Private service status returned HTTP 200 with the existing account connected and owner Telegram linked | Connection check only; no third-party message sent |
| Combined reads | On v143, exact-URL Notion, live Calendar, repository/README and an explicit public-web research clause completed all 4 durable steps, with 5 source citations; the research citation pointed to the official Cloudflare Request documentation | Pass |

## Cleanup and preserved state

The synthetic Calendar event `ab02c2c04a00e4c51f897a2ec055dd4dcffaebe35` was removed and a bounded Google search returned no matching events. The self-email was moved to Trash. The synthetic Task was removed, with the active list decreasing from 9 to 8. Only the exact new Notion test paragraph and its action marker were removed; historical verification notes were preserved.

The four temporary read captures created for this run were removed by exact ID: Gmail `6f2e5a51-577c-47c2-90d9-1dede8497ca0`, Drive `0ca61d5e-afb7-4bad-ad8f-b177ca03d64e`, GitHub `7d9518a8-5d7b-4aff-a275-08e6d9daaa23`, Calendar `714bbd09-dd28-4581-af6b-49d5ba669ebd`. The original Gmail and Drive selections remain at 100 and 73 saved items respectively. The existing Notion capture was reused and retained.

One early Calendar draft became stale when a newer test turn arrived before execution. Its confirm path rejected the changed context and it was cancelled. The final Calendar test used a fresh reviewed draft. Source cleanup similarly fenced unsent combined-test messages in the older browser tab; explicit Retry confirmed the reviewed text against the current context. These checks did not bypass the guards or resend an unknown outcome. All new write artifacts are cleaned; completed receipts and the one-run reminder are retained for audit.

## Verification boundaries

- The backup is another OpenAI model using the existing key, as requested. This does not protect against an OpenAI-wide outage.
- The previously verified scheduler restart/recovery proof remains in `../scheduler-failover-2026-10-26/VERIFICATION.md`; this run checked fresh unattended delivery and continuing ticks without another restart.
- Browser Companion remains intentionally revoked. Its prior fill and owned-fixture submit receipts remain visible. No device was re-paired and no external form submitted.
- The temporary Cloudflare documentation MCP connection remains revoked, with its prior real call receipt. No connection or credential was reactivated.
- No fresh voice note was supplied. The prior real Telegram voice-to-calendar test remains recorded in the 26 October live integration report.
- Telegram Business is not connected. WhatsApp delivery to third parties was outside the approved self-test scope. Neither is reported as a fresh send test.
- Other memory development in the shared Desktop checkout was left intact. Release work used an isolated GitHub worktree and a separate Sites checkout.

## Release provenance

PR #4's application snapshot matched private production v140. The final repairs are live as owner-private **v143**, from Sites source `54f187bdd70d68876bd9f5de0a05e37c6a519c79`. Deployment `appgdep_6ae0169276408191b1ca66e85ca8daa7` succeeded at 03:12:37 UTC using unchanged environment revision 7. Its archive hash is `sha256:255112e3e83bb3efa93d328cb2b3474c3ad8198d8278eff1db71b1e4891a378a`.

The exact application tree is `0f766d997d7a093f130899aeff72ebb485ad31c7`, shared by Sites source HEAD and GitHub follow-up commit `b6140d0860104a8e06744c2992a62986a196c9bc`. The repairs and this report are reviewed in PR #5. The independently pinned Railway service source remains `df664f4f94ba49e1155f5b257e070e0be084212d`; no worker redeploy was needed for the app-only repairs. The native Site check still shows one allowed owner, zero external visitors and both old hourly AI automations paused. Railway ticks continued through the release, and the final Settings read still shows exactly one sent run for the new reminder.
