# Personal inbox verification — 20 October 2026

The feature is implemented in the Documents workspace and remains disabled by default. No production deployment, real-account pairing, real model call, or live contact message was part of verification. The newer Desktop/canonical checkout was not modified.

| Check | Result |
| --- | --- |
| Full backend suite | 859 / 859 passed |
| Focused inbox suite | 78 / 78 passed, including 19 bridge tests; overlaps the backend suite |
| TypeScript | `npx tsc --noEmit` passed |
| Scoped ESLint | Passed across changed backend/UI/routes, bridge and inbox tests |
| Production build | Passed; reports the bundle-size advisory for large chunks |
| Diff whitespace | `git diff --check` passed |

The cross-channel tests use the real bridge runtime and local spool, private inbox API, D1-backed draft store, Telegram review handler and callback approval path, with synthetic model/provider responses. They cover image intake, zero sends before approval, exact approved text, duplicate upserts/callbacks/pumps, send timeout, restarted inflight receipts, rejection and edit invalidation. No second provider send occurs after an uncertain result.

The remaining tests cover owner/session/generation admission; group/self/bot/history exclusion; source, memory and privacy changes; unchanged-timestamp evidence mutation; concurrent rejection during outbox claim; generation leases; old pending work behind 101 terminal records; image byte validation, streamed-body limits and cleanup retries; orphan/forgotten image cleanup; 24-hour image expiry and seven-day content redaction. Calendar tests include multi-calendar conflicts, fresh revalidation, partial reads, provider errors and a 23-case ambiguous/invalid input matrix.

Browser QA exercised the actual `OronInboxPanel` with synthetic API responses at a local Vite fixture. Checks passed for enabling, edit/save-before-approve, approval becoming queued, stale approval errors without a success notice, failed edit preserving replacement text, post-action refresh failure reporting unknown current state, missing-input approval gating, expired-review refresh, uncertain outcomes exposing no retry button, and a loaded image preview. The final fixture reported no browser console errors. Fixture source and screenshots are development evidence, not production UI or live provider proof.

Iteration caught and corrected a cross-request database instance regression, WhatsApp history admission, oversized-message FIFO blockage, acknowledgement downgrading after a successful send, concurrent bridge pumps, session revocation gaps, pending-work starvation, image retention/orphan races, and unsafe calendar parsing. Independent Codex review and a Devin Cloud Ultra architecture review informed these checks. Cursor was not used.

The existing five-line `app/oron-agents.css` edit was preserved and is excluded from the feature handoff patch. Source changes are uncommitted; no push or release was performed. [Activation and implementation contract](PERSONAL-INBOX.md) describes the remaining publication, Business Bot connection and WhatsApp QR/service setup. Live identity, permissions, service-token lifetime, webhook/poller latency and personal-account provider behavior must be checked after that setup. Offline results do not establish general live-model accuracy.
