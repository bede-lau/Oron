# Indexed commitment confirmation

An open Commitment view and an exact named lookup require a saved confirmation message for the current owner and the commitment’s chat. The sparse index covers assistant messages with a non-null commitment ID. The lookup starts from the matching followup, then reads only its possible confirmation records. It continues to enforce exact chat identity and pinned confirmation IDs. The inventory still checks a linked review’s chat and role. Position selection still accepts the exact saved confirmation from the view and rechecks its current evidence.

For an old unpinned commitment with more than one valid confirmation, the production indexes previously supplied order. The list and shared exact helper traversed the existing conversation index in creation and ID order. The inventory’s named path used update and row order in the frozen fixtures. Declaring those separate orders preserves the existing observed receipts across indexed and non-indexed runs. The sparse index pilot alone changed legacy receipts, which is why the final lookup orders each bounded confirmation set explicitly. A saved ordinal keeps its specific message ID even when another legacy message is earlier.

The prior message-to-followup join applied TEXT affinity to the stored commitment ID. Casting the indexed value to text preserves that association, including a legacy numeric value matching its exact textual ID. The helper’s comparison of the conversation values deliberately stays in its original form. The owner, confirmation, review and forgotten-evidence guards remain separate. The fixture covers conflicting evidence from a foreign owner and another chat, a non-assistant message, and an unrelated review. Real local D1 returned identical digests and rejected the lookup after removal of the committed receipt.

Both SQLite sides ran three sequential paired rounds of 15 samples. All seven full-result digests matched on the frozen and candidate source.

| Workload | Frozen p50 | Candidate p50 | p50 speedup | p95 speedup |
| --- | ---: | ---: | ---: | ---: |
| Ordinary list | 0.282 ms | 0.187 ms | 1.51× | 0.97× |
| One 30,000-message chat | 3.919 ms | 0.194 ms | 20.20× | 14.65× |
| Cross-chat list and next page | 10.892 ms | 0.228 ms | 47.77× | 35.52× |
| Owner-wide named status | 9.986 ms | 0.134 ms | 74.52× | 48.50× |
| Same-chat named status | 4.133 ms | 0.109 ms | 37.92× | 27.46× |
| Exact confirmed-commitment helper | 11.847 ms | 0.053 ms | 223.53× | 167.47× |
| Large history without pending commitments | 10.451 ms | 0.099 ms | 105.57× | 119.55× |

In paired local Miniflare D1, the 30,000-message list improved 11.69× p50, the named status 3.99×, and the exact helper 12.89×. The small SQLite list p95 was 0.028 ms slower. The large fixture used at most seven additional pages across the tested workloads. These are synthetic local data and storage measurements.

The migration test applies 0007 to existing rows and checks both the actual output and the prepared query plan. It fails on the old code even with the added index available. The checked-in migration uses valid explicit expression quoting. The schema snapshot retains the generated definition.
