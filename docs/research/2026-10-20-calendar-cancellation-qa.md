# Calendar and cancellation QA — 2026-10-20

Canonical Desktop Oron QA. Baseline: Sites version 87, native source `8759d95`. Screenshots and structured observations are retained privately under `outputs/failure-qa-2026-10-20/`. Devin Cloud Ultra implemented the fixes on an isolated GitHub branch; cheaper Codex subagents reviewed the calendar path and failure cases, and root verified the actual loaded UI.

## Cancellation and recovery

- **Blocked browser storage:** On baseline, IndexedDB-unavailable submission cleared the composer draft despite zero chat POSTs and generations. Cloud `6b04` preserves the exact typed canary when acceptance storage blocks.
- **Failed conversation binding:** Before `6b04`, binding failure prevented POST and left an unbound journal row (`conversationId: null`). Reload booted into the latest chat; opening the old entry created an empty chat. The `6b04` Open New Chat flow does not create a conversation until owner confirmation.
- **Cases 12–15:** DELETE HTTP/network failure persists a content-free cancellation intent that is not resumable after reload; clearing failure flags reconciles it without another send. In the held-privacy Retry/Discard race with cancellation-store failure and HTTP 500, the item stayed blocked, at one POST and zero generations; Retry discard persisted intent and reload reconciled safely. With unbound discard and both storage operations failing, the canary remained visible with a truthful blocked warning and Retry discard; successful retry plus reload removed it (zero POSTs/generations). With privacy offline and a synthetic canary plus 54-byte file, neither text nor filename appeared in the DOM through double failure; retry plus reload removed it (zero POSTs/generations, one synthetic conversation).
- **Resurrection blocker fixed and retested on `c819`:** Binding failure plus cancellation-store and remove failures previously let a bound in-memory item hide while the journal remained unbound; remote DELETE success then allowed the canary to return with Resume after reload. Root's `c819` browser retest passed: draft stays visible and blocked with a truthful warning, Retry discard succeeds, reload offers no Resume, and counts show zero POSTs/generations plus one defensive cancelled server key.

## Calendar review

The old dinner answer came from ordinary synthesis, which had no live calendar availability workflow even though Google Calendar was connected. The new deterministic path reads live events before recommending an actual duration-sized free slot. It respects blocking events, all-day events, recurring events, timezone/DST changes, pagination and incomplete-read failures. It uses the existing event-read scope and does not create events.

`c819` fixes the calendar-count cap (the number of calendars, not events), invalid-date fallback, ignored explicit event times, and source-revision fencing gaps. Commit `1b6` fixes compound duration, overnight end-time handling, and fixed-start follow-ups. Commit `90a5` retains pending clarification parameters so short answers such as “Friday” or “pm” complete the original question without a model call. Independent final review found these flows correct. All production callers carry a durable turn fence, including the owner privacy revision check on chat deletion/forget; calendar source revisions and Google connection identity are also fenced.

## Verification limits

Root's final backend suite passed **823/823**, with external network calls blocked, followed by successful TypeScript and production build checks. Logs: `final-backend.log`, `final-typecheck.log` and `final-build.log` in the private evidence directory. The earlier focused suite passed 35/35. Heavy checks ran serially through the resource gate; implementation ran on Devin Cloud Ultra to reduce local load. No real OpenAI calls were used for implementation validation.

**Version 88 is live**, native source `d410e486903b788da37b4065fce7ef5c30974db1`, built and pushed before publication. Owner-private access, runtime credentials, existing schedules and Telegram source-display preferences were preserved. Exact calendar evidence remains in the saved answer/web source data.

## Live verification

After deployment, root sent the original dinner availability question and a separate check of the previously suggested conflicting time through the signed-in native Telegram client. Both received concise answers based on fresh Google Calendar reads. The suggested free window and the rejected conflicting time matched an independent primary-calendar availability read. No event was created. Root also opened the latest answer in the deployed web app and verified its saved Google Calendar source link.

Production telemetry recorded server processing of **2,163 ms** and **2,210 ms**, with Telegram message-age-at-delivery values of **5,000 ms** and **4,000 ms** respectively. Telegram timestamps are coarse; these two samples do not guarantee a latency bound. The availability answer path uses deterministic calendar logic rather than model synthesis. Existing deferred memory processing is separate from the delivered answer.

Private evidence: `telegram-calendar-live-v88.png` and `web-calendar-source-live-v88.png`. The GitHub snapshot accompanies this report; release alignment requires native source HEAD `d410e486…`, a matching outer `HEAD:site` tree, matching GitHub main, and clean native/outer working trees. The unrelated older Documents checkout and its in-progress CSS were left untouched.
