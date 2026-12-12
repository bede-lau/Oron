# Workflow history lookup invariants

The normal workflow path reads the latest chat message, replays a previously committed answer for the same client request and checks whether a run may still write. These operations can become expensive as a user's message history grows. Migration 0011 adds sparse indexes for assistant request markers and any-message run markers. The existing conversation index serves the head and predecessor queries.

## Selection equivalence

- **Latest head.** For a valid SQLite JSON value and a single path, `json_extract(D, '$.conversationId')` and `D ->> '$.conversationId'` return the corresponding SQL value. Missing paths and JSON null produce SQL null. JSON numbers remain numeric, and JSON strings remain text. The owner and message kind select the same records. Sorting by descending creation time and then descending ID gives the same result for tied timestamps and an empty conversation yields null.
- **Immutable replay.** A qualifying message must belong to the owner and conversation, carry the exact request marker and have role `assistant`. A SQL null marker already fails equality, so the sparse predicate excludes only rows unable to qualify. Request affinity remains unchanged. The chosen answer still maximizes creation time then ID. The predecessor is still the greatest timestamp and ID for a user message strictly before that answer in the same conversation. A normal committed pair stores the two messages atomically with user and assistant offsets of one and zero, respectively.
- **Fenced run.** A run with a head binding may be written only if its bound head still matches or if a same-owner message already carries the run marker. The original comparison applied TEXT affinity to the marker because it compared it with `records.id`. The explicit TEXT cast used in the index applies the same conversion to the JSON-extracted value. An integer marker 42 still matches row ID `"42"`. SQL null markers cannot satisfy either equality. Role and conversation deliberately remain outside this receipt check. The parent statement still enforces the lease fence, lease expiry, privacy revision and status. The change is an indexed predicate within the same atomic statement.
- **Migration.** The existing conversation index evaluates JSON for every message and prevents invalid JSON message rows in the pre-0011 schema. The two new indexes only evaluate message payloads, and preserve unrelated historical rows, including invalid JSON in other kinds. Adding indexes leaves record payloads intact. The new query text remains correct on a database without them, although it may still scan.

The proof covers the selection predicates, and the focused regression checks the production storage functions and planner with migrated legacy data. It covers a newer foreign message, foreign and non-message receipts, a wrong-case run marker, a same-owner receipt in another conversation, equal timestamps, strict predecessor scope, a numeric request marker, a numeric run marker and a stale fence.

## Verification

The focused regression passes after migration. The pinned code produces the same functional assertions and fails the required indexed-head plan, showing an owner-scope scan and a temporary sort. The 185-test workflow storage, runtime and chat suite passes.

[Regression fixture](../../site/tests/workflow-history-index.test.ts) · [Shared SQL](../../site/db/workflow-history-sql.ts) · [Migration](../../site/drizzle/0011_workflow_history.sql)
