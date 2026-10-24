> Current authorization: the owner approved Codex execution after Devin Cloud returned out_of_quota. No Cursor. The historical Devin packet below is retained for context; current status and release gates are in FINAL-EVIDENCE.md and RESUME-HANDOFF.md.

# Devin Ultra Cloud — Oron integration reliability handoff

> **Historical handoff.** This document records the original Cloud assignment.
> It is superseded for current resumption by `STATUS.md`, `BATCH-STATUS.md` and
> `FINAL-EVIDENCE.md`: C-21 fixture acceptance is complete locally and the
> remaining work is final root-owned verification/release, not a new Devin
> implementation batch.

## Assignment and ownership

The owner explicitly requests Devin Ultra Cloud to implement and execute all tests in batches. Codex subagents supply planning, calendar coverage, integration coverage, frontier architecture research, and review. Do not use Cursor. You own implementation, test execution, browser fixture setup/execution, and fixes on the isolated task branch. Do not delegate implementation back to Codex.

Repository: bede-lau/Oron. Checkout branch codex/integration-reliability-20261024. This handoff snapshot includes the complete current app under site/, all eleven pre-existing modified tracked files, calendar-colors.ts and calendar-event-state.ts, and these planning documents. Preserve this baseline. The owner's original local checkout is separate and must not be reset. Treat Desktop absolute paths in AGENTS.md as context; your Cloud clone is the execution workspace.

Read AGENTS.md and PLAN.md, CALENDAR-MATRIX.md, INTEGRATION-MATRIX.md, COMBINED-MATRIX.md, ARCHITECTURE-RESEARCH.md in this directory. The owner's latest steering here governs any older plan wording.

## Exact scope

1. Fix the actual Telegram incident: 'Can you return my schedule for monday' currently receives 'I don’t have your Monday calendar entries in the info available here' despite a successful Oron Calendar connection check. Both retrieval recognizers omit return, and a model router label can suppress the typed Calendar reader. Implement shared typed semantic read intent with safe high-confidence fallback; a wrong/malformed/unavailable model route must not prevent a clear owner agenda lookup. Preserve explicit selected-source scopes, writes, negations, hypothetical/quoted instructions, availability distinctions and pending-context isolation. Cover single days, bounded week/weekend/range requests, DST, multi-calendar, errors, pagination and follow-ups.
2. Make every currently implemented integration operation reliably activate and retrieve/execute through its actual application entrypoints: Gmail, Drive, Calendar, Tasks actions, Notion, GitHub sources and bounded GitHub vault export, Telegram owner bot/Business inbox, WhatsApp companion, local vault bridge, public web and saved evidence. Inventory corrections in the matrices are intentional. Do not claim the vault or approved inbox sends are absent.
3. Make cross-integration execution explicit and durable using the existing typed workflow/DAG/action infrastructure. Adopt a code-owned operation registry where it is actually enforced by real executors, bounded retries, exact approval/idempotency/reconciliation, traceable completion and field-level provenance. Avoid a framework replacement or test-only disconnected registry.
4. Add an actual bounded, read-only internal research.subtask with a narrow evidence schema/budget/context; integrate verified cited results into combined plans. Arbitrary external cloud-agent provisioning/login is outside scope.
5. Add actual external website field filling through a credible constrained browser adapter/companion. Existing forms.ts is only an internal receipt pilot and is insufficient proof. Inspect visible supported controls, bind origin/navigation/tab/schema and exact reviewed fields, fill approved values, read the DOM back and retain provenance. Missing/conflicting facts ask; hidden/file/payment/authentication controls are excluded. The owner specifically permits creating a temporary owned HTML form and testing BOTH filling and submission there, with a receipt and replay/uncertainty checks. External real pages are fill-only in this batch: no third-party form submission. Test execution is yours, including the owned browser fixture.
6. Implement and test the full supported-integration scenario C-21 as typed child runs with isolated channels and explicit joins. Do not pass the requirement merely by declining all combinations; supported flows must actually run. Unknown/unsupported actions must still fail honestly.

## Batch order and review

Batch 0: inspect snapshot, install locked dependencies with repository wrapper, reproduce baseline and build the declarative scenario/trace harness.
Batch 1: repair all seven recorded baseline failures and all calendar P0/remaining applicable matrix classes. Report checkpoint evidence and commit it on this branch.
Batch 2: implement/test remaining integration lanes, including boundaries, provider failures, paging, owner/account/source scope, retries and approvals.
Batch 3: research child tasks, real browser fixture field fill/owned submit, combined chains, multi-context/failure/cancellation/replay, C-21 full graph.
Batch 4: run required backend/workflow suites, TypeScript, scoped lint and production build; review source/diff, matrix coverage and remaining live blockers.

Emit a concise checkpoint after each batch and continue within this authorization; the coordinator reviews evidence and may steer. Do not add a human approval gate between technical batches. You may commit/push this isolated task branch so results are reviewable. Do not merge main, publish the Site, change credentials/production model settings, or mutate live provider accounts. Production release and live account checks need concrete review later. Do not transmit real .env values, saved tokens, personal source bodies or unrelated account data. Use synthetic fixtures and your Cloud environment.

## Baseline and required assertions

The coordinator ran baseline tests once before the owner assigned execution solely to you: 1151 total, 1144 pass, 7 fail. Families: expired /review card; /review none/multiple/exact/non-owner; exact Telegram calendar read zero-model path; compound duration/exact starts; Telegram draft→approve→readback→replay; pending create paused by read/resume; PA-36 time clarification. Reproduce and fix causes; never delete/weaken assertions, silently discard scope, or overwrite baseline edits to pass.

Use npm run install:ci, npm run test:backend, npm run test:evaluations, npx tsc --noEmit, appropriate scoped lint and npm run build as relevant. Add meaningful tests that assert actual provider request/operation invocation, exact date/scope/query, persisted state, approval and forbidden side effects. A matched regex or plausible answer is not enough. Exercise real ask/turn/Telegram webhook paths with provider fixtures, and the real browser adapter against the owned HTML page. Avoid outbound live messages or account mutations. Distinguish deterministic fixture end-to-end, browser fixture proof, live-model checks and production connector checks; inaccessible credentials are a reported live blocker, not a reason to skip hermetic coverage.

## Evidence to return

Maintain BATCH-STATUS.md, MATRIX-RESULTS.json and a concise final handoff in this directory. For every stable CAL-*, I-*, C-* ID include implemented capability, test path/name/command, result and evidence path; unsupported cases must assert safe behavior and identify whether support is current or newly requested. Include exact changed files/commits, baseline reconciliation, commands/pass counts, browser screenshots/DOM readback/owned receipt, safety/context review and remaining blockers. Retain full logs as artifacts without secrets. No claim that every future use case is guaranteed.

## Usage stop

Owner requires stopping at 8% remaining usage or lower. Check available budget at batch boundaries. On threshold, stop launching new work, safely stop/drain your owned active processes/subtasks, persist commits/logs/checkpoint, and return the precise next action. If usage cannot be observed, report that limitation; never invent a percentage.
