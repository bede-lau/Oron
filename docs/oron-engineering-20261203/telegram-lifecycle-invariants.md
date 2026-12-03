# Telegram lifecycle state invariants

The Telegram token, current pair, relay fields and link revision identify the connection in one owner settings row. A replacement captures these fields before provider verification. The conditional SQLite update accepts only the captured state. Its write transforms the latest settings object and cannot overwrite a separate preference. A successful replacement or disconnect writes a fresh revision and retires the owner's pending code in the same D1 batch. A refused comparison changes neither the settings nor the code, assuming a fresh revision cannot collide with an existing revision.

The integration check can cache only a current provider username. It cannot restore a prior credential. Issuing a pairing code requires the same captured connection in the database statement that writes it. A new code carries its bot identity and link revision, and the pairing command checks both the still-current code and revision. The same transaction removes the code when assignment succeeds. Already-issued legacy codes keep their expiry and are invalidated by the same generation-advancing operations. Current codes are owner-scoped and single use.

These claims concern local data and authority. Telegram can still process a valid provider operation already dispatched by the captured credential after a local conflict. The application does not claim a result for the successor from such a response.

Five signed HTTP and migrated D1 cases reproduce stale replacement, lost unrelated preference, an old token restored by status work, pairing code issuance after disconnection, and use of an obsolete code. The candidate passes all five and all 11 prior registration checks. A finite external model enumerates 1,120 interleavings for each variant, observes four kinds of violation in the legacy orderings, and observes zero guarded violations under its stated premises.

[Lifecycle statements](../../site/lib/oron/telegram.ts) · [HTTP fixtures](../../site/tests/telegram-register-webhook-race.test.ts)
