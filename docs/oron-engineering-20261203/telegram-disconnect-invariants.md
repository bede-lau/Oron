# Telegram disconnect across a newer pairing

An older disconnect read one settings copy, waited for Telegram and then saved its copy after removing connection fields. A newer pairing could commit during either remote step. The old write deleted the new pair and its cleanup deleted the new chat’s media. An unrelated preference edit could also disappear.

## Local transition and proof boundary

The captured identity is only the six authoritative fields removed by disconnect, including the link revision. The provider lookup uses the credential resolved from that snapshot. A local recheck after the lookup rejects already superseded requests before dispatching the deletion. Successful SQLite settlement checks the current identity and removes the fields from the current stored object inside the same statement. Consequently it preserves every unrelated value from that statement’s snapshot.

A signed pairing writes a fresh revision in the same statement that assigns the actor and requires the current one-use code. A stale request cannot interpret an intervening re-pair of the same actor as its original pairing. A successful local settlement keeps the existing authoritative image-prune behavior. A remote refusal or lost response prevents local settlement.

If a newer link commits after remote deletion was dispatched the SQLite comparison still preserves the newer local identity. The upstream Telegram operation only targets a bot credential. It does not condition deletion on our saved generation, so a concurrent registration on the same bot can still change the eventual upstream webhook. A conflict does not attest to provider state. Any automated reconciliation of that state requires its own authority and verification.

## Executable evidence

Four deterministic regressions fail on pinned `57e7ed7c` and pass with the changed runtime. They cover a new pair during the provider lookup, a new pair while deletion is in flight, unrelated settings edited concurrently, and a fresh signed pairing with the same actor. The unknown acknowledgement control records one simulated provider call and unchanged local state. The broader 114-test Telegram and scheduler fixture run passed. Local D1 reproduced all five schedules on migrated storage with synthetic provider endpoints.

[Storage and provider transition](../../site/lib/oron/telegram.ts) · [Normal Telegram fixtures](../../site/tests/telegram-image-scheduling.test.ts)
