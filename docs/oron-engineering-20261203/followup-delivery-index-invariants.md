# Indexed follow-up delivery

The signed scheduler runs the existing reminder delivery routine after quiet hours and checks for a configured Telegram destination. The reminder read chooses at most twenty eligible follow-ups for the current owner, in ascending effective due time and exact ID order. The sparse index lets SQLite seek directly to that time range. Completed or dismissed follow-ups, already sent reminders, uncertain deliveries, and unreadable records have no eligible index key. The same scheduler state machine still owns claims, delivery and receipts.

## Equivalence

Let the effective due value of a readable row be its saved snooze time when its status is snoozed, and its saved due time otherwise. The indexed expression returns that exact JSON extraction value only for readable active or snoozed rows whose sent time is SQL null and whose delivery state is eligible. A numeric type and a positive time are required by the shared partial predicate. Therefore the owner, kind, eligibility and positive timestamp tests in the new read select exactly the old relation before the cutoff and reminder authority tests. The inclusive cutoff and the correlated confirmation and pair checks stay in the query. The correlation is independently guarded by lazy JSON validation, so an invalid body cannot reach its field extraction even if SQLite reorders predicates. Every accepted row has the same sorting key as before. The binary ID tie-break and limit select the same first twenty.

The sparse index uses no owner data beyond rows eligible for this lookup, and SQLite updates it in the same statement as each record change. It adds no parallel source of truth. The application continues to re-read admitted records, apply its original JavaScript due validation, obtain the existing delivery claim, and check current revision and authority before sending. The fixture includes a Boolean timestamp because SQLite exposes it as an integer for selection and the application rejects it before delivery. This preserves how that malformed-but-readable legacy value counts toward the cap.

## Evidence

The permanent signed-route fixture migrates a database that already contains malformed JSON and checks closed history, future dates, a stale pair, a missing confirmation, an exact confirmation, owner separation, fractional time, snooze precedence, string and Boolean timestamps, return of a saved receipt, deterministic ties, the twenty-row cap, fresh-tick progress and signed nonce replay. The only outbound operation is a simulated Telegram response. The query plan uses the sparse owner and due range without a temporary sort.

At the preceding revision, installing the new index alone left the same signed runtime using the original owner/kind scan and temporary B-tree. The pinned test failed at that plan assertion after matching the ordered read and fixture sends. The candidate passed. Its focused scheduler, job, workflow, Calendar and runtime group gave 381 passes and one existing opt-in skip. Strict TypeScript and scoped lint passed.

[Signed regression](../../site/tests/followup-delivery-index.test.ts) · [Due selector SQL](../../site/db/followup-delivery-sql.ts) · [Index migration](../../site/drizzle/0009_followup_delivery_due_index.sql)
