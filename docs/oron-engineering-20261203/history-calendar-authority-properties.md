# Historical Calendar authority and receipt regressions

Each fixture runs against the fixing revision and its exact first parent. Every first parent fails at the intended assertion, and every fixing revision passes. The current checkout runs via the same Node backend entry points.

| Fix | Test | Observable property |
| --- | --- | --- |
| `5c40d37c` | [Calendar draft correction](../../site/tests/calendar-booking-agent.test.ts#L1363) | For two draft titles, an incorrect model target produces a retry and leaves the shown version and payload intact. A correct retry renames the same draft once, keeps its time and approval requirement, and produces no provider write. |
| `84417387` | [Failed read detour](../../site/tests/integration-lanes-activation.test.ts#L408) | A model error or malformed response during Drive and vault reads gives a visible read retry, links the reply to the existing parked Calendar turn, and leaves the pending event unchanged. No provider read, new draft, or synthesis is attempted. |
| `71cdd391` | [Calendar redirect receipt](../../site/tests/student-google-event.test.ts#L305) | Fixture redirects 302, 307, and 308 keep the result unverified. Both the create call and exact lookup use manual redirects, a stale create retry cannot send a duplicate, and only a later authoritative read verifies the single insert. |

Providers use in-memory fixtures. The full-file suite leaves its existing opt-in synthetic PDF and PNG upload tests skipped.
