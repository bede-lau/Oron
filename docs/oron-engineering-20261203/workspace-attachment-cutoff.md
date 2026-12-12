# Workspace attachment cutoff

Legacy conversation history annotates an unspecified context flag after the first attachment in the same owner and conversation. Before the change every visible row could scan the earlier message history independently. The new top-one query retrieves the earliest attachment creation time once. SQLite uses an attachment-only partial index on owner, kind, conversation and creation time. The query can still run before the index is present.

For a well-formed message at time `t`, the old condition is that some attachment in the same conversation has creation time at or below `t`. If the attachment set is empty, both the original condition and the new scalar comparison leave the marker unset. Otherwise its minimum time is at or below `t` exactly when an attachment at or below `t` exists. An attachment at an equal timestamp therefore annotates tied messages regardless of their stable pagination order. An explicit true or false flag remains authoritative. The SQL projects the flag without updating stored rows.

| Verification | Outcome |
| --- | --- |
| Pagination through the actual conversation store | 24 combinations of attachment placement and page size preserve expected metadata, including cross-owner rows and timestamp ties. |
| Existing conversation and turn suites | All 69 focused tests passed together with the generated cutoff case. |
| Miniflare D1 migration | Existing messages remained identical before and after migration 0005. Query plan selected the new index. |
| Exact paired SQLite state-loader fixture | Three rounds of 20 samples per scenario against pinned source `7081d99e`. All projected source, conversation and message digests matched. The 30,000-message case without an upload went from 220.514 ms to 0.436 ms at p50. The 30,000-message case with a recent attachment went from 223.649 ms to 0.460 ms. The short case went from 0.545 ms to 0.457 ms. |

Site bootstrap uses the same state loader as `GET /api/state`. These measurements use synthetic local storage and exclude browser rendering, real D1 latency and model work. The migration adds one small index restricted to attachment boundaries. The indexed recall follow-up also handles legacy JSON-encoded arrays and conservatively fences malformed attachment strings. [Indexed recall and legacy attachment scope](indexed-recall-invariants.md) The fixture database used three more pages than the frozen schema with both engineering migration sets applied.
