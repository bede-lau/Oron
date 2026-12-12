# Historical consistency properties and frozen audit

[The generated tests](../../site/tests/historical-consistency-properties.test.ts) cover four additional historical fixes and a separate Calendar omission behavior in `01c4b4f7`. The existing exact interval test for that revision is in [Historical properties from the frozen audit](history-audit-properties.md). Each property passes through a production route, parser, or reply renderer. The HTTP fixture uses in-memory SQLite, synthetic accounts, fixed dates and no external network. The input matrices are deterministic and use no random seed.

## Original parent and fix replays

Each new property failed at the original first parent and passed at the exact fixing commit. The replay used a disposable Git archive of each commit, its own test loader, the new test file and Node v24.21.0. The failure in each original parent was an assertion about runtime behavior.

| Fix / first parent | Cases and required behavior | Observed first-parent failure |
| --- | --- | --- |
| `5ea01c45` / `aa1b322e` | Three monthly or yearly renewal cases, including two leap dates. Suspension rejects the old approval, re-enrollment reuses the original reminder identity and time for the same renewal, and the next renewal has its own identity. | After re-enrollment the February 29 renewal got a new ID and 10:00 time. The earlier 09:00 reminder should have been returned. |
| `01c4b4f7` / `e3b63b14` | Six explicit owner omission phrasings in two candidate contexts. Cleared place, notes and lookup values stay cleared, retained fields survive, and the exact title, date and times remain intact. | “No guests, location or notes.” wrote “or notes” to the location and retained the old notes and venue query. |
| `a8f837dc` / `f050a263` | Three tasks crossed with three reminder-time phrases. A bare time in a detached context cannot change the draft. The same reply works when attached, and an explicit resume still reaches the original draft. | A detached “6 pm” prepared a reminder change anyway. |
| `6f96f1df` / `fd068305` | Nine factual prompts use three public search prefixes, three factual questions and synthetic source domains. Six explicit retail controls still route to the exact merchant. | A public search question about tides routed to shopping with the cited source domain marked as a merchant. |
| `175faa1c` / `dae3ca88` | Seven labels crossed with two separators. Assert the presence and photo of the verified venue card, then check its list flag for an unknown rival name or an ordinary detail label. | “Sides: Dinner from £12” removed the verified venue’s shortlist flag. |

The combined normal-entry test group passed **239 of 241** on a disposable archive of baseline `017ee2a7`. Two live Calendar evidence-upload checks were skipped because the fixture run left `ORON_QUALIFY_SYNTHETIC_MEDIA` disabled. Full scratch TypeScript (`tsc --noEmit --incremental false --pretty false`) and ESLint for the new property file both passed.

Run from `site/`.

```sh
node --experimental-loader ./tests/node-loader.mjs --test \
  tests/historical-consistency-properties.test.ts \
  tests/student-subscription-reminders.test.ts tests/calendar-booking.test.ts \
  tests/calendar-booking-agent.test.ts tests/calendar-evidence-preflight.test.ts \
  tests/shopping.test.ts tests/telegram-rich-replies.test.ts
```

For an exact replay, unpack `git archive <revision>` into an empty directory, copy the current test into its `site/tests/`, and link installed `site/node_modules`. From the archive’s `site/`, add `--test-name-pattern` before the single test file. The name prefixes in table order are `Subscription reminder identity`, `Coordinated Calendar omissions`, `A detached commitment`, `Factual web question prefixes`, and `Short rival venue names`.

On the audit host, the replay output and the baseline suite report are under `/tmp/oron-consistency-history.G0EPTT`. Each replay directory uses the full original revision. The baseline report is `base-017ee2a7/current.tap`.

## Additional frozen history reviewed

These 18 records were verified reachable from frozen `7081d99eac20d324dc20fed0a68d0d6c2df1bc7b` and extend the prior 31-record audit. Coverage below describes the assertions inspected. “Adjacent” denotes a related test without an established assertion for the changed behavior. A parameterized property applies the same assertion across a stated input matrix. A compiled or browser scenario can still be a single example.

| Revision | Classification and source | Existing or new evidence |
| --- | --- | --- |
| `84417387` | Functional fix in `site/lib/oron/agent.ts`. Failed model-first reads emit a retry tied to the original Calendar draft and preserve the pending booking. | Existing parameterized provider/router assertions in `site/tests/integration-lanes-activation.test.ts`. No new replay in this batch. |
| `64d3e0a6` | Functional fix in `site/lib/oron/agent.ts`. A request for clarification keeps the correct workspace review pending. | One original example in `site/tests/calendar-evidence-preflight.test.ts`. It clarifies at one point in a commitment flow and subsequently saves that commitment. |
| `8864d55a` | Functional message correction in `site/lib/oron/action-outcome-watch.ts`. Uncertain or expired review recovery says the review could not be confirmed. | No test changed. Related workflow examples in `site/tests/workflow-chat.test.ts`. The two exact reply branches remain unverified in this audit. |
| `6f96f1df` | Functional fix in `site/lib/oron/shopping.ts` and planner guidance in `site/lib/oron/workflow-planner.ts`. Public factual research with source domains stays out of retail parsing. | Original factual and retail examples in `site/tests/shopping.test.ts`. New parameterized replay covers the parser. The planner prompt change has no new historical replay. |
| `3b1470d4` | Functional UI fix in `site/app/student-google-event.tsx`. Keep agreed group details read-only in a private Calendar review. | No test changed here. Follow-up `5ccfbb4a` extends examples in `site/tests/group-plan-calendar.browser.mjs` and `site/tests/student-google-event.test.ts`. |
| `545851ca` | Refactor in `site/lib/oron/calendar-outcome-watch.ts`. Narrows cleanup by kind and captures approved title before reconciliation. | No test changed. Adjacent Calendar preflight scenarios in `site/tests/calendar-evidence-preflight.test.ts`. A distinct observable old failure remains unverified. |
| `5ea01c45` | Functional fix in `site/lib/oron/student-subscriptions.ts`. Keep identity stable across re-enrollment while invalidating old review tokens. | One original example in `site/tests/student-subscription-reminders.test.ts`. New parameterized exact replay above. |
| `1c55f3e8` | Functional UI fix in `site/app/oron-spending-ledger.tsx`. Separate React child keys for subscriptions and spending forecast on month change. | No test changed. Month selection appears in `site/tests/student-subscription-expense.browser.mjs`. The old state mix-up has no verified assertion. |
| `f4b6e373` | Test and documentation only. Shared task release in `site/lib/oron/group-tasks.ts` remains reassignable and preserves the agreed plan. | One compiled example in `site/tests/student-google-workerd.e2e.mjs`. Two actors participate in the same scenario. |
| `1ab0742a` | Harness change in `site/tests/public-watch-workerd.e2e.mjs`. Pin the official release fixture for `site/lib/oron/student-public-watch.ts`. | One provider-dependent compiled case. Static audit only. |
| `fd5326b6` | Test and documentation only. One exact reviewed reminder per renewal in `site/lib/oron/student-subscriptions.ts`. | One compiled example in `site/tests/student-google-workerd.e2e.mjs`. |
| `a8f837dc` | Feature and functional fixes in `site/lib/oron/agent.ts`, `commitment-conversation.ts`, `followups.ts`, `turn-router.ts` and `workflow-request-event.ts`. Adds natural review routing and handles detached replies, closed reviews and reviewed Calendar detail preservation. | Original examples in `site/tests/calendar-evidence-preflight.test.ts` and `site/tests/workflow-chat.test.ts`. The new exact replay isolates detached time replies. |
| `cb01cfce` | Functional fix in `site/lib/oron/student-study-goals.ts`. Updating a workspace-only goal preserves the absence of Telegram state. | No test changed. Adjacent goal and delivery examples in `site/tests/student-growth-reminder.test.ts` and `site/tests/student-study-delivery.test.ts`. The preservation assertion remains unverified. |
| `9fd0f409` | Functional fix in `site/lib/oron/student-study-delivery.ts` and `site/lib/oron/student-study-goals.ts`. Keep the original grace window after an outage and reset delivery attempts on an edit. | An original single outage-and-catchup example in `site/tests/student-study-delivery.test.ts`. Additional quiet-hour boundaries and the edit path remain to be parameterized. |
| `44dc838a` | Feature in `site/lib/oron/student-growth-reminder.ts`, `student-study-goals.ts`, `student-reminder-brief.ts`, `student-daily-agenda.ts`, `wellbeing-journal.ts` and `site/app/api/[...path]/route.ts`. Adds reviewed journal next-step reminders. | Existing examples in `site/tests/student-growth-reminder.test.ts` cover successful workspace-only review and stale/changed records. |
| `2108ddef` | Feature in `site/app/student-subscriptions.tsx`, `site/lib/oron/spending-ledger.ts` and `site/lib/oron/student-subscriptions.ts`. Shows a saved occurrence’s current ledger receipt. | A two-month property in `site/tests/student-subscriptions.test.ts` and single browser and compiled scenarios in `site/tests/student-subscription-expense.browser.mjs` and `site/tests/student-google-workerd.e2e.mjs`. |
| `0d7b7b60` | Test-only update in `site/tests/calendar-agenda-activation.test.ts`. Confirms revised routing behavior in `site/lib/oron/agent.ts`. | Existing parameterized route matrix checks retry, a parked event, zero side effects, and the preserved original draft. |
| `c1788285` | Test-only cleanup in `site/tests/calendar-evidence-preflight.test.ts`. Removes an unused rebooking fixture binding. | No changed assertion or production code. |

The audit classifies 49 distinct reachable records across both tranches. It is a partial review of the frozen tree’s 1,293 commits, including 837 non-merges. Examples and adjacent checks were recorded separately from properties. In particular, `9fd0f409` and `cb01cfce` are concrete candidates with limited observed coverage.

The monthly-budget revision `6d6afe1a` remains without a reproducible original-parent failure. In `site/app/student-monthly-budget.tsx` at its first parent, starting a replacement load increments the request serial before aborting the old controller. Effect cleanup marks the component unmounted and increments the serial before aborting. The original state update rejects a response from either canceled request even if transport ignores the signal. The fix additionally checks cancellation and drops the cleanup serial increment. This comparison covers the two component-owned abort paths. It does not establish safety for every interaction or substitute for a browser fixture.
