# Historical properties for provider state, privacy and watch evidence

Nine uncovered fixes now have permanent generated regressions. The existing manifest counted 48 red-to-green replay rows across 44 distinct fixes. This batch increases those totals to 57 rows and 53 fixes. Each original first parent failed an assertion and each exact fix passed using synthetic inputs and provider fixtures.

## Exact first-parent and fix evidence

| First parent / fix | Property | Observed failure on first parent |
| --- | --- | --- |
| `2de88031` / `fcc8b903` | Start attachment capture and Calendar import in both orders. The import sweep runs before both independent confirmations. Both approved results must still succeed and the exported attachment event retains its exact title. | The second review replaced the first. One operation returned 409 in each order. |
| `2caf1a19` / `84cae8ab` | Cross presence of a saved baseline with presence of a stored failure counter. Preserve timestamp evidence and represent missing counts and missing baseline accurately. | Three combinations invented a historical failure count or said a baseline was retained when none existed. The explicit saved baseline and count control passed. |
| `5c3962ba` / `61eb6d1c` | Review one synthetic Instagram, Facebook or YouTube link from two students. Before confirmation only the exact marker fields are persisted for each student. Cross-student confirmation fails, and cancel and review issue zero provider reads. | Each platform persisted a sealed copy of the private review along with the marker. |
| `7f22bba2` / `40b5b598` | Exercise three draft bodies across plain, multiline and multilingual text. Two pre-confirmation reviews leave zero draft rows. A stale approval fails. Concurrent confirmations of the same exact review converge to one private draft, with no provider insertion. | Each pre-confirmation edit already wrote a private draft row. |
| `ff3dab04` / `fe9aa3f6` | Exercise an unreadable Google HTTP 403 using either a malformed body or a failed stream at the scheduler deadline. The result remains retryable and stored authorization remains byte-identical. | The two cases reported a reconnect status of 401. |
| `fe9aa3f6` / `314e52fd` | Cross HTTP 401 and 500 with two unreadable response body forms before the active scheduler deadline. Keep known 401 distinct from retryable 500 and preserve the stored connection. | Both 401 cases were downgraded to 502. The two HTTP 500 controls passed. |
| `86066608` / `8af05b2b` | A qualifying cited item returns unchanged after one, three or eight ranking omissions. Its return is quiet. A later material change is emitted once. | All three omission lengths reported the returning unchanged source as new. |
| `29919caa` / `0ad4a671` | Send an exact signed tick after a saved baseline, crossing complete zero matches, incomplete search and a new cited match. Failures retain the previous successful check and expose specific status. A cited match establishes a new success time. | Both error kinds had generic status and the cited change inherited the generic verified-news label. |
| `dea0f9dd` / `4fff4acc` | In Chromium, lose the create acknowledgement through a dropped response or HTTP 503. After one exact create, only status reads remain until a verified fixture receipt is visible. | After both transport faults the create control remained available. |

## Reproduce the evidence

The isolated integration base was `3f58043fb3d5a821112e5c93c6858e8cce0b3bbe`. The selected current suite passed **104** cases including Chromium, with zero failures and six existing opt-in provider skips. The two adjacent Google properties share a response helper and have distinct exit oracles. Generated cases expanded to 27 passing checks at their fixing revisions. Their first parents recorded 24 assertion failures and three passing controls.

From `site/`, use the maintained tests and Node loader.

```sh
env -u OPENAI_API_KEY -u ORON_STUDENT_EXTRACTION_LIVE node --experimental-loader ./tests/node-loader.mjs --test --test-concurrency=3 \
  tests/{student-calendar-capture,student-public-watch,student-web-social-read,student-gmail-reply-drafts,student-topic-watch,google-token-deadline}.test.ts \
  tests/student-gmail-provider-draft.browser.mjs
./node_modules/.bin/tsc --noEmit --incremental false --pretty false
./node_modules/.bin/eslint tests/{student-calendar-capture,student-public-watch,student-web-social-read,student-gmail-reply-drafts,student-topic-watch,google-token-deadline}.test.ts \
  tests/student-gmail-provider-draft.browser.mjs
```

The evidence directory `output/oron-engineering-20261203/wave13-history-replays/` includes the full-SHA manifest, a replay matrix, seven test fragments and the standalone archive runner. Run it as `python3 run-replays.py /absolute/path/to/Oron /absolute/path/to/new-output` with Node v24.21.0, application test dependencies and Playwright Chromium. It verifies frozen reachability, reconstructs each exact tested revision from Git, appends only the new test fragments, and checks first-parent assertion failure and fix success. It removes each temporary archive after execution. The `runner-verification` directory contains 18 individual results and their exit status table.

## Additional history classified

The separate classification audit inspected 27 previously unclassified commits. It now covers 112 frozen records. Six of the newly classified rows gained exact replays in this batch. Three other exact replays correspond to fixes classified earlier. The classification describes observed source changes and includes fixture-only commits and feature additions. Coverage of unresolved historical defects remains open.
