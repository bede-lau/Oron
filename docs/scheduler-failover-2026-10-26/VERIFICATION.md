# Scheduler and fallback setup, 26 October 2026

## PR 2 review and merge

Reviewed the full application diff at 24902ba4c5c691f81e5cd7ac1d47196f5050b401, including reconnect conditional writes, source/revision fencing, exact Notion identities, bounded MCP streaming/session lifecycle, literal D1 matching, owned navigation receipt nonce/CAS and UI health states. No blocking finding remained. Prior 1,531 backend tests, types, lint and build were verified against saved logs and matching published source. GitHub showed one successful check, no conflicts and no requested changes. The connector returned 404, so the authorized merge used the signed-in GitHub UI. Merge commit: 67088af72610b8ee293d797efdd24e58f9189b31.

## Setup decisions

The owner explicitly chose an OpenAI backup model with the existing key. Primary models remain unchanged. Backup: gpt-5.4-mini at OpenAI's exact /v1 endpoint. Key reuse is refused on any other host/path, and no duplicate API secret is stored. Official model capabilities: https://developers.openai.com/api/docs/models/gpt-5.4-mini

The Railway scheduler runs one private worker every 60 seconds after the previous completed tick. It signs nonce/timestamp/path HMACs and includes the exact private Site service-access header. No public service domain is required. A 512 MB volume preserves only scheduler counters; execution decisions and receipts remain in the Site D1 database. Existing paused hourly AI automations remain paused to avoid duplicate triggers.

## Repairs

- Scheduler passes private Site access without changing its audience. Origin validation refuses credential/query/path destinations; redirects are refused; response buffering is bounded. Its request deadline allows the existing bounded service work to complete.
- Failover reserves a backup window within the shared turn deadline, bounds response buffering, preserves readable HTTP errors and rechecks fallback permission before dispatch and before accepting its result.
- Each provider has a stable distinct idempotency key. Actual backup model identity is recorded in chat metadata. Uploaded and historical attachments are treated as private.
- Owner-only synthetic checks are rate limited, fixed-prompt and tool-free. They can simulate a primary 503, timeout or auth error for that diagnostic call only, then use the real backup. No global outage is introduced. These are controlled failures with live API recovery, not evidence that OpenAI itself was down.
- Each new reminder can explicitly opt out of quiet hours; the default remains on. This enables a labelled owned check without changing global quiet hours.

## Verification in progress

- Backend: 1,570 passed, zero failed.
- Scheduler service: 5 passed, zero failed.
- TypeScript: passed after adding the environment flag type.
- Targeted lint: passed.
- Production build: passed.
- The concurrent memory release was merged without conflicts from Sites source 4cba1d9d88370a587a428ce303dec68dda9de55e. A stale supplementary test checkpoint was resolved by supplying a fresh ORON_INJECTION_OUT path; no saved evidence was deleted. The combined 1,570-test run then passed.
- Railway rejected the initial Docker VOLUME directive. Removed it in df664f4; the real managed volume remains mounted and deployment succeeded.

## Live evidence

| Check | Production evidence | Result |
| --- | --- | --- |
| Healthy primary | Owner UI check returned ORON_FAILOVER_CHECK using gpt-6-luna, 1,168 ms, no fallback | Pass |
| Primary unavailable | Only the diagnostic call simulated 503; real OpenAI gpt-5.4-mini returned the exact synthetic sentinel, 772 ms | Pass |
| Primary timeout | Diagnostic primary timed out after 5,985 ms; real backup replied in 1,154 ms within the shared 12-second deadline | Pass |
| Auth failure | Diagnostic 401 stopped without dispatching fallback | Pass |
| Private route | The owner enabled both public/private fallback routes for the same existing OpenAI destination. A normal private primary attempt succeeded. Attachment, private-route and consent-change fences also pass automated tests | Enabled; controlled live fallback checks used synthetic public input |
| Cloud scheduler | Railway deployment e53abfd3-7706-42de-95e8-2eac6a3e119b is online with one worker and managed state volume. Authenticated tick 1 completed 22:38:05 UTC; tick 2 completed 22:39:36 UTC | Pass |
| Scheduled delivery | Owner UI created ORON LIVE E2E scheduler s9k4 for 22:38 Europe/London, with quiet hours bypassed for this job only. It became completed, one run, last sent. Paired Oron Telegram bot visibly received the exact reminder at 22:39 | Pass |
| Private scheduler binding | POST /api/service/scheduler persisted the exact Railway project/service identity, HTTP 200 | Pass |
| Restart recovery | Owner explicitly approved the live worker restart. It restarted at 22:42:37 UTC, restored its prior counter, safely skipped an overlapping lease at 22:43:37 (tick 4), then completed tick 5 at 22:45:08. Railway reports one online replica, zero active warnings or criticals. The completed reminder remained at one sent run | Pass |
| Forged ingress | Real POST /api/scheduler/tick with wrong HMAC returned HTTP 401 | Pass |

The per-reminder quiet-hours control was restored to on after the test. No active test job remains.

No third-party recipient or external form was used. The one-time reminder has completed and has no next run. Full synthetic receipts are retained for audit; test faults did not modify normal provider cooldowns or emit production failover events. Existing paused hourly AI automations remain paused.

## Release provenance

- PR 2: https://github.com/bede-lau/Oron/pull/2, merged.
- Follow-up setup PR: https://github.com/bede-lau/Oron/pull/4, open for review; GitHub reports its check passed and no conflicts.
- Private production v139 succeeded at https://oron-assistant-260929.bedelau59.chatgpt.site
- Sites source: 1476e5c8402b1291687f9550a0d9a650968de71a
- App tree shared by Sites and GitHub: 331dcea0406008441b235063cb6d78c04217082b
- Deployment: appgdep_6adfd53c2770819195f8a202a5d21bb7, environment revision 7.
- Archive: sha256:206db765e80a3e9ea638e87631356b1a78b87ae9b09c23bbcd7922ad3d638a06
- Railway project: 5e6a8f72-a407-4747-89a9-1665aae14b96; service: 157557b7-eefa-4f62-95b7-ec9c503c8213; environment: e7dcd150-87c7-4b3d-929d-47e4b759bbc2.
- Scheduler pinned source: df664f4f94ba49e1155f5b257e070e0be084212d, with a 512 MB volume at /app/state. No public domain.

## Scope and rollback

The primary models and their price configuration remain unchanged. The chosen OpenAI backup protects against model-specific/transient failures, not an OpenAI-wide or shared-account outage. Scheduling follows a 60-second pause after the previous tick finishes; long source refreshes can delay a reminder, as the observed 22:38 reminder arriving at 22:39 shows. Existing jobs retain quiet-hour and uncertain-delivery rules.

To disable fallback, turn off Provider failover in Settings. To stop scheduled wakeups, stop or disable the dedicated Railway worker; keep Site receipts and existing paused AI automations intact. Secrets remain in private deployment configuration, never this report or Git.

Background health retains one older uncertain Telegram update. It was not regenerated or resent. The current reminder has an authoritative sent receipt and one run; scheduler health is tracked separately from that old uncertainty.


## Final current release alignment

A concurrent narrow static-assets repair was published as private v140 while the final evidence was being saved. Its source a9d84ab480453e091335f4634088c42c27ed6147 is a fast-forward from this batch's 1476e5c source. The scheduler, failover, chat wiring, owner routes and UI files are byte-for-byte unchanged. The six-file delta adds an explicit static asset binding and four focused tests, preserving all current fixes. This checkout was fast-forwarded to that published commit, without republishing. The final shared tree is recorded below.

The combined final-source validation log from the concurrent release contains 1,574 backend tests passed and zero failed; its types, lint and production build also passed. The static-asset tests are rechecked in this task. Native v140 deployment appgdep_6adfd82df6708191846f444437867d9a succeeded with environment revision 7. Final archive: sha256:0001797cda503e08c4fc1a909a4d8c93e7560f5d23cc4ea86b8ea5d7a52d5873. No duplicate deployment was created.

Final shared app tree: 4cd977223aeea41601c1367508127baa8200f81e. Fresh v140 UI readback confirmed both failover routes enabled, the expected backup model configured and the reminder still completed with exactly one sent run. The four static-asset tests also passed in this task.
