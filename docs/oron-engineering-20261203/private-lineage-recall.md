# Private lineage recall

The previous recall guard scanned the owner’s tombstones and could repeat the scan for each of 64 message IDs. The new sparse SQLite index seeks on owner, tombstone kind, exact target kind and exact target ID. A positive combined check uses batches of up to 16 tagged roots. The one-query path for unaffected recall and the conservative handling of unchecked candidates continue to apply.

## Equivalence and bound

The original recursive relation starts from the given roots and adds each reachable kind and ID. Both recursive steps still follow the same array and scalar references, under the same owner and kind restrictions. The indexed lookup changes how the tombstones are found. Both matches require non-NULL extracted values, so the index can exclude missing fields. JSON equality continues to distinguish numeric IDs from string IDs.

Each tagged row carries its original message ID through either inductive step. For a given origin, the relation is exactly the corresponding single-root relation. Union deduplicates cycles independently for each origin. The batch returns exactly the roots whose ancestry reaches a matching tombstone at the queried snapshot. The application uses the original input order and conservative cap. At most one statement runs before the tagged checks, and at most one tagged statement per sixteen checked roots.

A forget recorded after the recall snapshot can still block the existing atomic persistence guard. Local D1 verified all three cases directly. It allowed an independent message, blocked an already fenced message, and blocked writing after a new tombstone following successful recall. The argument assumes valid stored JSON and the existing owner, kind and provenance rules.

## Measurements

Three alternating SQLite runs used 13 timed samples per scenario and revision against frozen `7081d99eac20d324dc20fed0a68d0d6c2df1bc7b`. All seven results matched the frozen SHA-256 digest for the scenario.

| Synthetic fixture | Frozen median | Candidate median |
| --- | ---: | ---: |
| Ordinary guard with zero tombstones | 0.060 ms | 0.088 ms |
| Guard over 4,000 unrelated tombstones | 1.502 ms | 0.162 ms |
| Guard over 30,000 unrelated tombstones | 9.993 ms | 0.594 ms |
| Unaffected 64-message recall over 30,000 tombstones | 11.217 ms | 1.255 ms |
| Mixed 64-message recall over 4,000 tombstones | 94.072 ms | 2.821 ms |
| Mixed 64-message recall over 30,000 tombstones | 597.862 ms | 3.166 ms |
| Recall with 80 candidates and default 64 cap | 12.402 ms | 2.796 ms |

The 30,000-tombstone mixed case used 65 to 5 statements, with a 188.84× median and 190.67× p95 improvement. Its in-memory database grew from 1,528 to 2,094 pages across the two complete schemas. The zero-tombstone guard added 0.028 ms at the median. These measurements are for the named local operations.

The local Miniflare D1 run with 4,000 tombstones matched the ordered digest and used 65 to 5 statements. The median moved from 859.588 ms to 45.391 ms in the refinement run. Its plan confirmed seeks on both target expressions. The separate graph regression passed on the candidate and failed on the preceding implementation with the new schema alone. It covers owner boundaries, JSON types, cycles, indirect and missing ancestors, duplicates and caps.

[Graph regression](../../site/tests/private-lineage-recall.test.ts) · [Lineage SQL](../../site/lib/oron/private-context-guard.ts) · [Index migration](../../site/drizzle/0008_forget_lineage_target_index.sql)
