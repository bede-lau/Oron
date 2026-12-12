# Indexed recall and legacy attachment scope

The same SQL predicate defines an older message's attachment boundary in workspace projection, strict history recall, and adjacent context. Its partial index keys are owner, record kind, conversation, and creation time. Strict recall checks that range without enumerating all earlier messages in the conversation. The workspace computes one earliest cutoff per request.

For valid JSON data, the former nested lookup applied the array length function to the extracted value. A true JSON array has the same length in both forms. A JSON-encoded string is still parsed when its contents are valid JSON, preserving support for encoded arrays. Missing, null, object, numeric and Boolean values supply no attachment boundary. A malformed string could make the former nested lookup fail. It now fences legacy messages without explicit scope in that conversation. Explicit false and true flags are preserved, and strict matching still excludes the malformed message itself. Existing source selection and current-message attachment restrictions stay in force.

An earlier attachment is equivalent to the existence of a matching indexed row with creation time at or before the current message. For conversation paging the minimum such time gives the same Boolean result. An equal time therefore fences rows on either side of the upload's ID. For adjacency, SQLite compares `(created_at,id)` lexicographically. A strict tuple comparison equals the previous strict timestamp comparison or an equal timestamp and strict ID comparison. The query still selects the immediate chronological neighbor before testing role and scope.

The fixture comparison used the ordinary conversation store, a local SQLite database seeded with synthetic history, and the frozen revision `7081d99e`. Three paired rounds each used 11 samples per scenario. All eight digests matched across all rounds. Timings are the median of the three reported round percentiles.

| Fixture | Frozen p50 | Candidate p50 | p50 speedup | p95 speedup |
| --- | ---: | ---: | ---: | ---: |
| 30,000-message chat, scoped recall | 1,366.869 ms | 2.492 ms | 548.50× | 515.77× |
| Mature workspace, matching older term | 150.276 ms | 23.842 ms | 6.30× | 7.10× |
| Long chat with adjacent context | 199.809 ms | 19.594 ms | 10.20× | 11.58× |
| Ordinary short scoped recall | 0.945 ms | 0.616 ms | 1.53× | 1.74× |

An experimental second index sped up dense all-owner search. On representative 30,000-row fixtures it used about 18% more SQLite pages, raised insert-batch time by about 9–29%, and slightly slowed sparse and absent matches. The candidate uses the existing attachment-only index and keeps the primary search index inventory as it was.

The local D1 migration preserved results already present before migration. The fixture checked legacy encoded and malformed attachment text, equal-time pagination, exact source scope, the nearest neighbor and owner isolation. The regression fails at `017ee2a7` where the workspace misses the encoded boundary and passes with the shared predicate. The focused suite passed 127 checks. The measurements cover storage and recall execution in local fixtures and exclude network, model and provider latency.
