# Action outcome recovery discovery indexes

The signed scheduler first selects a bounded set of attempted actions and linked commitments. It then checks the saved workflow, human approval and current delivery authority before starting recovery. The two sparse indexes speed up the first reads. The scheduler continues to apply the existing order, four-item caps, lease, privacy, pairing and receipt checks.

## Selection equivalence

Let the original workflow start key be `COALESCE(executionStartedAt, created_at)`. Every workflow row that passes the old query has valid JSON, a linked workflow, a text execution ID, and either unresolved execution status or a verified web receipt. The new timestamp expression returns the original start key exactly for those static categories. Its null result rejects other categories. The indexed query applies the same lower time boundary, the same upper boundary for unresolved executions, and the same run pairing condition for verified web receipts. The start expression keeps the original SQLite value and creation fallback. The owner, workflow, watch and privacy predicates stay intact. Both versions sort by update time then action ID before applying the cap.

The linked commitment index stores the safe truth value of the old trackable status and completion-plan predicate, with a non-null action reference as an explicit requirement. Every result of the old inner action join already requires that reference. The indexed read accepts the truth value `1`, which preserves the old rejection of false and null. The same action and commitment privacy predicates still decide eligibility. The order remains action update time, action ID and commitment ID.

Both index expressions place JSON extraction behind a lazy valid-JSON branch. The fixture installs the migration on a database already containing invalid JSON. The migration only adds indexes, so older readers can still query the existing rows during rollout. Query result order stays explicit even if SQLite uses a temporary sort for the filtered candidates.

## Evidence

The new normal scheduler recovery test covers malformed historical rows, both exact execution-age boundaries, creation time fallback, web and Telegram receipt distinctions, stale workflow and commitment privacy, cross-owner links, ties and the four-item cap. The fixture's incomplete proofs produce zero watches and zero dispatches. The original query returns the same candidates and fails the required index assertion. The candidate passes, and the full focused workflow, reservation and scheduler suite passes 201 tests. Strict TypeScript, scoped ESLint and Drizzle's no-drift check pass.

An external benchmark reruns the production selectors and the full signed scheduler tick with fixture providers across frozen, pinned and candidate revisions. It verifies identical digests for signed response, exact candidate order and persisted watch rows. Local Miniflare D1 confirms both range/equality plans and exact candidate row order. Selection tests are synthetic and do not establish provider connectivity or production latency.

[Regression fixture](../../site/tests/action-recovery-index.test.ts) · [Shared SQL](../../site/db/action-recovery-sql.ts) · [Migration](../../site/drizzle/0010_action_recovery_candidates.sql)
