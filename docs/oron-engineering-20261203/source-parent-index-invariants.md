# Indexed saved-source retrieval and refresh

Chat recall, wiki sampling and named artifact lookup join saved child documents to the current source record. The lookup requires owner equality, the exact selected source, an eligible source state, and the current revision and sync marker. The new partial index covers source documents only. It supports exact parent lookups and current-generation cleanup. User-facing storage and provider contracts stay the same.

The previous join applied TEXT affinity for the parent's text ID. Explicitly casting the extracted child source ID gives that same comparison and permits an indexed lookup. A legacy JSON number can match its text-form parent in the general reader. Named resolution separately requires guardable identity and retains its original behavior for ambiguous stored legacy values. A scope of four or fewer parents lets SQLite sort the matching rows instead of scanning the global time index. A broader read keeps the existing global-order plan available. Equal timestamps are common because a capture gives all children the same time. The explicit descending row order preserves the existing descending time index's order within those ties.

Cleanup retains raw source equality in addition to the indexed TEXT key. For the supported string source IDs, the indexed comparison is redundant after raw equality, so it cannot add rows to the delete. It must still match the exact current parent revision and sync marker at statement execution. The fixture restores an old numeric legacy row, verifies the prior string row is removed, and verifies that the reader cannot load the old generation. Owner and revocation checks remain part of the reads.

Both benchmarks used three paired rounds of 11 samples against the frozen product source and synthetic local SQLite. All seven retrieval results and both normalized refresh snapshots were identical between runs. The timings below are medians of the three round measurements.

| Workload | Frozen p50 | Candidate p50 | p50 speedup | p95 speedup |
| --- | ---: | ---: | ---: | ---: |
| One older selected source in a 30,150-document workspace | 60.475 ms | 0.455 ms | 132.91× | 123.32× |
| Same workspace with a missing term | 49.632 ms | 0.283 ms | 175.38× | 148.33× |
| Three older selected sources | 52.884 ms | 1.201 ms | 44.03× | 40.27× |
| 150 selected sources with a common term | 66.995 ms | 63.720 ms | 1.05× | 1.07× |
| Wiki sampling for three selected sources | 145.733 ms | 1.449 ms | 100.57× | 94.26× |
| Exact named-source retrieval | 19.619 ms | 0.988 ms | 19.86× | 18.00× |
| Normal refresh of 150 documents in a 201-source workspace | 18.525 ms | 6.550 ms | 2.83× | 1.90× |
| Same refresh in a five-source workspace | 5.040 ms | 6.481 ms | 0.78× | 0.84× |

The large fixture grew from 10,710 to 11,221 SQLite pages. Seeding all fixture documents in one transaction took about 1.3–1.5× as long. The ordinary refresh measurements include index maintenance, bounded digest generation, child writes and stale cleanup. The large refresh benefits because its cleanup falls from 13.648 to 0.712 ms p50. The small refresh incurs about 1.44 ms additional median time.

Miniflare tested actual D1 before and after adding migration 0006 to existing records. It verified identical ordinary, wiki and named results, legacy numeric affinity, tied captures, revocation, owner isolation and an indexed refresh. A focused regression fails on the old runtime even when the new index exists because the old prepared lookup does not select it. The migration SQL uses valid explicit expression quoting. Drizzle's metadata preserves the generated expression, while its initial SQL output incorrectly quoted a comma inside that expression.

These checks measure retrieval and refresh execution. User-visible round trips also include transport, model and provider time.
