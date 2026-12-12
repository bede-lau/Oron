# Historical regressions in reviewed actions and public providers

Ten properties run against each fixing commit and its exact first parent. The replay adds the same test data to both archived source trees. Each first parent must fail at the stated assertion, and each fixing revision must pass. The current checkouts exercise the same tests via the normal Node suites and browser entry points.

| Fix | Test | Observable property |
| --- | --- | --- |
| `c9c984a0` | [Dining provider name](../../site/tests/dining.test.ts#L236) | Reordering a venue and branch preserves a valid match, including when the branch is already in the request. Removing one occurrence of a repeated venue word denies the match. The witness varies the names and branch phrases. |
| `20dba26a` | [Group notice delivery](../../site/tests/group-notice-delivery.test.ts#L304) | With a missing or null current response proof, the generic proposal alert sends once and the withdrawn response alert remains silent across two ticks. |
| `211f7850` | [Student study cleanup](../../site/tests/student-study-delivery.test.ts#L720) | Nested reviews expire before and at the cutoff for a student currently enrolled by the given owner. A future review, an unlisted student, and the same student under another owner retain their state. |
| `f8ff5ebc` | [Workflow planner](../../site/tests/workflow-chat.test.ts#L3224) | Each planner request carries the original task and a placeholder for the supplied password. The synthetic password never appears in the model request. |
| `f6e96d59` | [SEC filed dates](../../site/tests/student-sec-filings.test.ts#L164) | For two public issuers and two orders of provider rows, the five returned filings use official filed dates. Equal dates sort reproducibly by descending accession. |
| `b6b9ab4a` | [Signed runtime transport](../../site/tests/interpretation-model.test.ts#L249) | Redirect statuses 302, 307, and 308 reject the signed runtime call, discard the response body, and cause exactly one request with manual redirect handling. |
| `891e65ae` | [Group owner write](../../site/tests/group-plan.test.ts#L478) | Invitations, joins, adding a task, and offering a handoff leave the persisted owner column alone. Accepting the exact handoff changes ownership once and retains the prior owner as a member. |
| `a1869b6c` | [TfL timetable transport](../../site/tests/student-tube-timetable.test.ts#L108) | Both public requests use manual redirect handling and omit credentials. The fixture enforces Workers-compatible options and the normal timetable endpoint returns schedule rows. |
| `9e9c8865` | [WordPress watch labels](../../site/tests/student-wordpress-watch.browser.mjs#L61) | Chromium sees the canonical URL as the accessible article name for the legacy Tao watch and the expected blog link text. A provider-verified blog keeps its own title. |
| `8f8c0088` | [Paper batch paste](../../site/tests/research-paper-batch-ui.test.mjs#L99) | Real Chromium clipboard pastes exceed the 20,000-character cap by 1 and 17 without losing the trailing arXiv digit. Preview remains disabled until the text is within the limit, then sends the exact text once. |

The tests use SQLite fixtures, mocked provider responses, and local Chromium. The replay supplies only the paper test harness files when they did not exist at the archived revision. Provider requests, alert delivery, and model calls are simulated. No live accounts or private conversations are involved.
