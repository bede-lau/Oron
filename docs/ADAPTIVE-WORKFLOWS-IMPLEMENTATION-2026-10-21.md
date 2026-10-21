# Adaptive workflows: implementation report (findings 32–37)

21 October 2026. Checkout `/Users/bedelau/Documents/ChatGPT/Oron/site`, branch `codex/manja-turn-memory`. Implementer: Devin (Local, Claude Opus 5.5 Medium). Design: `docs/ADAPTIVE-WORKFLOWS-2026-10-21.md`; the authoritative findings log is `docs/ADAPTIVE-WORKFLOWS-REVIEW-2026-10-21.md`. Nothing was committed, pushed or deployed. Pre-existing dirty edits were left as they were.

This report covers only the fixes for findings 32–37, plus one stale test fixture. Findings 1–31 were fixed and reviewed earlier, and their evidence is reused here.

## Changes

### 33 (P1): learning generation fence across an off→on toggle
- `workflow-store.ts`: `reserveWorkflowRequest` records the learning state once, when the request is first admitted and before any planner call: `learning: {enabled, generation}`, read from `settings.memoryLearning`. Replaying the request never upgrades it. Reservations written before this field existed are treated as not eligible for learning.
- `createRun` copies that recorded state onto the run as `run.learning`. If it is missing, learning is treated as off. Starting a run from a learned template, whether a verified direct reuse or a candidate-assisted plan, now also requires, in the same insert statement, that learning is enabled at exactly that recorded generation (`learningCurrentGuard`). Requests without a template are unaffected, so a requested one-off run still works while learning is off.
- `eligibleRunGuard` requires `run.learning.enabled = 1` and that the current settings generation equals the run's stored generation. This happens in the same statement as every artifact, candidate, lifecycle-counter and failure-bookkeeping write. `recordRunOutcome` exits early when the run's learning state no longer matches the current one. `finalizeTerminalLearning` then marks the claim as finalized without learning anything, so later retries do nothing.
- Routing in `maybeRunWorkflowTurn` only offers learned templates when the request's recorded learning state still matches the current one.
- Templates that already exist and are valid stay in place; only learning claims that were still unfinished are cancelled.

### 34 (P1): memory/wiki forget now reaches nested workflow-run lineage
- `forget.ts`: the forget closure (`recordReferences`) now includes the IDs in `lineage.memoryRevisions` and `lineage.wikiRevisions`. A run built from the forgotten record becomes part of the forget operation: it gets its own deletion marker and is deleted along with its plan and step output.
- After the messages that depended on the forgotten record are erased, `purgeWorkflowRunsUsingMessages` deletes every workflow run, for the same owner only, that used one of those messages as context. It also deletes the assistant answers those runs committed (`workflowRunId`) and recomputes message counts. A repeated forget clears up the same set again and finds nothing new to remove.
- As a result, `publicRun` returns null for those runs: the derived content is deleted, not just blocked from reuse.

### 32 (P2): a client-supplied request ID is tied to its original conversation head
- When a request with a client ID is retried and the conversation head has changed since the original admission (`originalHead`), the retry is accepted only if that request's own committed answer exists. In that case the stored reply is returned unchanged with `replayed: true`: no re-planning, no reinterpretation, no second append. Otherwise the call fails with 409 "conversation changed".
- New runs record `headBinding = originalHead`. Until the run's own answer message exists, claiming the run (`claimRun`), saving progress (`saveRun`) and inserting action drafts (`runLiveGuard`) all require, in the same statement, that the conversation head is still that message. `createRun` checks the head at insert as well. This also covers background ticks. If the head changes during the initial call, the call fails with 409 and the run is marked stale.
- A replay only advances a linked run that has not finished when the current head is exactly the stored answer. The same expected-head check is then applied to the claim, every save and the draft insert. After an unrelated newer turn, the replay returns the saved reply and current status without advancing the run, reading anything or drafting. Approving a linked action through `/api/actions` still resumes the run as before. Turn-fenced transports (browser, MCP, Telegram, scheduled) never set `headBinding`, so they are unchanged.
- The final answer commit is atomic as well; see 37.

### 37 (follows 32): atomic final answer commit for client-ID requests
- `conversations.ts`: `append` takes a new optional internal argument, `commit: {requestId, expectedHead}`. Only the workflow code passes it, and it never contains client-supplied SQL. When it is set, the first statement of the append batch inserts a `workflow-commit` claim with a fresh nonce. The claim is inserted only if all of the following hold:
  - the conversation's newest message, before this pair is written, is still `expectedHead`;
  - there is no assistant answer yet with this `workflowRequestId`;
  - every existing guard still holds: privacy, sources, memory, wiki, context messages, forget markers, Google connection and turn fence.
- The conversation update and both message inserts each require that exact winning claim and nonce. They cannot rely on the original head, because inserting the user message moves the head. The last statement of the batch deletes the claim, so a claim never outlives its batch.
- If a caller loses or its head is stale, it writes nothing: no partial pair, no message-count or preview change, and no leftover claim. `append` returns null to it.
- `workflow-chat.ts`: client-ID requests pass `{requestId, expectedHead: originalHead}`. When `append` returns null, the workflow code reloads the request's saved answer and replays it with the same message IDs. If an unrelated message took the head instead, it returns 409 and marks any unfinished run stale. Turn-fenced appends and their receipts, and appends without this argument, behave as before.

### 36 (P2, follows 18/19): recovering a planning lease after a crash
- A second caller with the same request ID now keeps waiting while the first caller's planning lease is live, however many attempts have been used. Once that lease is released or has expired with no run:
  - if the request's own answer exists, it is replayed;
  - otherwise the caller reclaims a new lease and plans within the remaining recorded call budget;
  - only a fully used budget produces a final "planning limit" answer.
- If the wait limit is reached while another caller still holds the lease, the call fails with 409 and appends nothing, so recovery stays possible.
- When planning ends without a plan (needs-input, unsupported or failed), the planning lease is now kept until that answer has been appended. A concurrent caller with the same ID then replays the answer instead of calling the planner a second time.
- `replayOwnResponse` reads the request again, because its run may have been attached after the caller's first read.

### 35 (P2): Agents learned-workflows list could overwrite a disable with stale data
- `app/oron-learned-workflows.tsx`: every list request and every successful disable increments a version counter held in a ref. A list response, error or loading-state change is applied only if no newer request or mutation has happened since that request started. After a successful disable, any older in-flight list request is ignored and the list is fetched again from the server.

### Stale fixture (task-evaluation-workflows)
- In `deterministic calendar follow-ups also feed the reviewed behavior learner`, the correction wording changed from `'Always keep calendar status replies concise when you check status.'` to `'Always keep replies about prepared calendar events concise.'`.
- The old wording is conditional ("when you check status"), and the existing task-local guard in `behavior-learning.ts` rejects conditional corrections by design. The guards were left as they were.
- The new wording is an unconditional, lasting correction that still matches the deterministic status continuation (prepared → calendar). All original assertions are kept, in the same order: deterministic `model` on both calls, two separate conversations, and the pending proposal.

## Tests added (`tests/workflow-chat.test.ts`)
- 33:
  - learning toggled off→on while the planner call is delayed: the run completes, but no artifact, candidate or counter is created; a later finalization retry is also blocked; a new request after re-enabling does learn (control);
  - restart after a crash before run creation, then off→on, then retry: the recorded generation stays the same and nothing is learned;
  - request admitted while learning was off, then learning enabled: nothing learned; a new request does learn (control);
  - off→on toggle between the finalization pre-check and the insert: no candidate;
  - stale direct-template run creation is refused for an older generation, for a request admitted with learning off, for a missing learning state and while learning is disabled; the current generation is admitted.
- 34, for both memory and wiki pages: a run with nested lineage and a run that recalled a dependent message are both deleted; the committed answer and the derived text are gone; `publicRun` returns null. Controls stay intact: an unrelated run, an unrelated message, and another owner's run that names the same ID. A repeated forget changes nothing.
- 32:
  - head changed before initial planning: 409, with no planning, no run and no append;
  - head changed while planning: run creation is refused atomically;
  - retry after the request's own answer: immutable replay with no duplicate append;
  - replay of an approval-linked request at the same head: the run resumes to the next draft, with no duplicate draft or append;
  - replay after an unrelated newer turn: no advance, read or draft;
  - an unrelated turn inserted at the claim, at the progress save and at the draft insert, on both the initial path and the replay path: no stale progress, read, draft or append; the run is marked stale and a background tick cannot resume it.
- 36: a dead first caller with 1 of 3 calls used: the second caller reclaims a new lease (fence 2), makes one planner call and finishes. With the budget fully used: zero extra calls and a final answer. The existing test with a live first caller (one planner call, same run ID for both callers) passes unchanged.
- 37:
  - two callers with the same ID both pass the old head check, then the second commits before the first's claim: exactly one user+assistant pair, both return the same message IDs and reply (the loser marked `replayed`), the message count stays correct, and one planner call is made;
  - an unrelated message inserted after the head check and before the claim: 409, no stale or partial pair, no preview change, no leftover claim;
  - direct `append` tests: a revoked source, a forget marker, a stale head and an already-existing answer each block the commit with no claim left behind; a commit at the current head succeeds; appends without `commit` are unchanged.
- Existing test 12 (`createRun`) now passes `learning: {enabled: true, generation: 0}` for its "admitted" case. Its assertions are unchanged.

## Validation (all offline; every model and provider call was intercepted)
All suites were run one at a time, with `--test-concurrency=1` for the Node tests. Results after the 37 fix (earlier numbers in brackets):
- `tests/workflow-chat.test.ts`: **50/50** (`/tmp/oron-wf-37.log`) [47/47 after 32–36].
- `conversation-turns` + `conversations`: 80/80 (`/tmp/oron-conv-37.log`).
- `tests/task-evaluation-workflows.test.ts` after the fixture change: 4/4.
- TypeScript `tsc --noEmit -p .`: exit 0.
- Full backend `tests/*.test.ts`: **979/979** (`/tmp/oron-backend-full.log`) [976/976 before 37].
- Evaluations (`task-evaluations` + `task-evaluation-workflows`): **35/35** (`/tmp/oron-evaluations.log`).
- ESLint on the changed files (conversations, workflow-*, forget, learned-workflows, both test files): 0 problems. Whole repo, from the earlier run, which did not include the `conversations.ts` change: 13 errors and 28 warnings, none in any file changed here. `app/oron-agents-page.tsx` has the same 4 errors and 1 warning as the recorded dirty baseline (`/var/folders/.../oron-adaptive-baseline-20261021-bm2a1ch3/app/oron-agents-page.tsx`, linted through stdin); only the line numbers shift by one. Of the remaining errors:
  - `app/oron-app.tsx`, `app/oron-chat-actions.tsx` and `lib/oron/research-input.ts` are byte-identical to the captured baseline.
  - `components/oron/copilot-composer.tsx` and `outputs/personal-inbox-fixture` are outside the adaptive-workflow scope and are not in the captured baseline, so where their errors came from before that baseline has not been established.
- `npm run build`: success (`/tmp/oron-build.log`).
- UI fix (35): Codex rechecked it in its own mocked-browser fixture and reported that both response orders pass, as do the empty and error states. I did not run that browser check myself.

## Limitations
- The mocked tests show only that the declared contracts and guards hold. They say nothing about how well the live model plans or synthesizes, and no live provider behaviour was exercised.
- Runs and requests created before this change have no recorded learning state or head binding. They are treated as not eligible for learning, and as not head-bound, respectively.
- Independent review: after the 37 fix, Codex rechecked the complete source and found no new actionable issue. All 42 reviewed file hashes were unchanged. The root agent separately confirmed workflow 50/50, conversation/turn 80/80, backend 979/979, evaluations 35/35, TypeScript exit 0, scoped lint 0, a successful build, and a clean `git diff --check`. This is review and offline-test evidence only. It does not show live model or provider quality.
