# Historical authority, evidence and retry properties

These ten runtime fixes are distinct from the 53 exact historical fixes already covered. All are reachable from the frozen performance baseline. Each new property ran against an archive of the exact first parent and the exact fixing commit. The archive reports identify the failing assertions, passing controls and fixing results. Every provider call is a local fixture with synthetic records.

| Fix | Tested property | Cases that failed before the fix |
| --- | --- | --- |
| `f1df4f7a` | An exact-time WhatsApp reply prepares one draft bound to retained source evidence. Additional copies of that same Telegram update never send Calendar writes. | Both duplicate-delivery counts sent a Calendar write before signed approval. |
| `959bc162` | Event ingestion, invalidation and outbox polling carry the bridge’s 45-second deadline and propagate the same timeout reason. | All three requests lacked the abort signal. |
| `8eb0cc44` | One or three unchanged inspections preserve the exact approval up to its expiry. After expiry the approval cannot execute, and an unchanged live approval produces one verified write. | Both unchanged live approval cases received a new revision. Both expiry controls still passed. |
| `658edc10` | A workflow can retain one unchanged cited Gmail document through unrelated mailbox revision changes. Changed or absent cited evidence and a rotated grant remain invalid. | The unrelated mailbox refresh incorrectly invalidated the exact durable evidence. The original and three invalidation controls passed. |
| `295be9fb` | Direct and scheduled source refreshes preserve a last verified snapshot when GitHub appears to succeed after the shared request signal aborts. The unrelated source stays unchanged. | Both paths accepted the cancelled read as a successful refresh. |
| `ff3dab04` | Three concurrent Gmail detail reads preserve previously received decisive authorization evidence while subsequent reads settle. | All three response sequences discarded decisive 401 or 404 evidence. |
| `d0c89962` | Observation and notice scans tolerate malformed adjacent SQLite rows. An unrelated healthy claim still reaches its ordinary outcome, with neither a leaked notice nor a provider call. | Malformed follow-up, linked action and notice rows each aborted the corresponding scan. |
| `6a9deba6` | A Google settings conflict during token refresh preserves the source, linked document, memory and capture. A subsequent confirmed revocation removes them. | Gmail, Drive and Calendar each lost saved source evidence on the conflict. |
| `c9552db5` | A durable answer returns before its deliberately blocked telemetry after a Telegram-style turn. A deleted task capture remains forgotten after the asynchronous telemetry resumes. | Both accepted answers waited on blocked telemetry. |
| `e061e287` | Drive import, name search and document export call a supplied fetcher without the provider object as receiver. Request counts and hosts remain exact. | All three operations bound the fetcher to the provider object. |

The 20 archived runs gave 24 first-parent assertion failures, six passing first-parent controls, and 30 passing cases on the fixing commits. The pinned current focused pass covered 452 cases with no skips. The private approval and provider-call fixtures intentionally use local assertions and conditional SQLite writes. They supply evidence about the named contracts and those completion schedules.

## Reproduction and scope

Run the focused fixture group from `site`.

```sh
env -u OPENAI_API_KEY node --experimental-loader ./tests/node-loader.mjs \
  --test --test-concurrency=4 \
  tests/{inbox-advisory-telegram,actions-store,workflow-chat,source-overload-propagation,gmail-source-failure-priority,source-lifecycle,personal-agent-acceptance,live-drive}.test.ts \
  tests/personal-inbox-bridge.test.mjs
```

The archival runner in `output/oron-engineering-20261203/wave14-history-replays` accepts the absolute checkout and output directories. It strips real provider keys and opt-in feature flags, archives each exact revision, and appends the same witnesses from this checkout. For the historical Gmail test file introduced on the fix, it obtains the fixture base from that fixing revision. The runtime remains the exact archived revision under test. The companion classification manifest verifies reachability and disjointness for 30 additional frozen commits, including these ten replayed fixes. Non-fix exclusions and runtime changes awaiting properties remain explicitly classified.

The pinned check covered the append-only test changes on engineering commit `52ef117c`. Later runtime integration and global production acceptance belong to the program’s integrated verification. The historical evidence does not declare unseen bugs fixed or provider behavior deterministic.
