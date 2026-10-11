# Oron performance investigation — 11 October 2026

The main delays came from application startup and retrieval work growing with stored data. The fixes keep the current React/Worker/D1 architecture and preserve the newer scheduling, follow-up, learning, source-provenance, and vault features.

## Causes and changes

| Cause | Change |
| --- | --- |
| The browser hydrated before fetching the entire workspace, creating a sequential startup round trip. | The authenticated, dynamic server page loads workspace state and passes it to the chat shell. The same loader serves refreshes through `/api/state`. |
| Startup waited for attachment cleanup and independent database reads ran in sequence. | Cleanup runs through Worker `waitUntil`; independent workspace reads run concurrently. |
| Source listings read and parsed full captured bodies before discarding them. | The database projects source metadata without `content` or `captureKey`. Retrieval still reads eligible source bodies when needed. |
| Conversation listing/search repeatedly scanned legacy records; message lookup lacked an index matching its conversation expression. | A persistent migration marker avoids repeated scans. A partial composite index covers owner-scoped message/conversation ordering. |
| Chat loaded secondary pages and animation libraries immediately. Typing repeatedly rebuilt the transcript. | Brief, drafts, memory, sources, settings, and motion load on demand. The transcript and date formatters are reused. |
| Retrieval allocated full document vocabularies and supplied broad prefixes/all memories. | Ranking counts query terms, selects relevant excerpts including later document passages, and caps memory/wiki/source context before the existing model-input limit. |

Source eligibility, expiry/revocation checks, explicit source selection, owner authorization, and the separation between public web research and private synthesis remain enforced. The server page is dynamic and responses use `no-store` to prevent shared caching of workspace data.

## Verification

- Backend suite: 196 tests passed, including conversation migration, query-plan/index use, metadata projection, retrieval ranking/budgets, provenance, intelligence, scheduling, and authorization coverage.
- Vault bridge: 11 tests passed (207 tests total).
- TypeScript check and targeted frontend/backend lint passed.
- Supported Sites production build passed; the generated schema is stable with one new index migration.
- The index migration applied successfully to local D1.
- Local authenticated startup returned HTTP 200 with `no-store`; `/api/state` retained brief, follow-up, and learning fields and excluded source bodies.
- A warm local startup request measured approximately 32 ms to first byte; the local state loader reported 4 ms. These are fixture measurements, not production latency guarantees.

## Remaining latency

An assistant response still waits for the external model and, when requested, public web research. Streaming is a separate future improvement for showing answers earlier; it was not added in this change. For much larger libraries, persisted chunk indexing and page-specific workspace endpoints are the next scaling steps. A service rewrite or a new deep-learning subsystem is not required to remove the observed startup bottlenecks.
