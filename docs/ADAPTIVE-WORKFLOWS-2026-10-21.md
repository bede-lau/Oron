# Adaptive plans, reusable workflows, and selective habit learning

Status: implementation design and acceptance contract, 21 October 2026. This document describes proposed behavior, not a deployed capability.

## Goals and constraints

1. Increase the default eligible conversation window in `resolveTaskPlan` from 8 to 10 messages, preserving the existing maximum of 12 and all owner/source/memory eligibility filters. A message is one user or assistant turn; this does not mean ten user/assistant pairs.
2. Recognize paraphrases of explicit, durable behavior corrections with a selective fast-model call. Preserve exact source quotes, learning opt-in, owner review, forgetting, and rejection suppression.
3. Generate a structured plan for novel, nontrivial requests that combine connected-app reads, public research, synthesis, and supported actions. Compose plans from code-owned modules.
4. After a run is independently verified, retain a parameterized candidate workflow. Similar requests may reuse the candidate with planner validation. Repeated independent successes plus held-out evaluations can qualify a version for direct, conservative reuse.
5. Reuse workflow families and substitute compatible modules, while preserving the current request's constraints and destination.

There is no promise that every unfamiliar request succeeds on its first attempt. Unavailable capabilities, missing inputs, provider failures, uncertain writes, and ambiguous evidence must produce visible partial/blocked states and bounded recovery. A model's declaration of success is never a completion receipt.

Implementation uses the existing Worker/D1/R2 stack, owner authentication, source isolation, turn admission, action approvals, and runtime model tier settings. Do not add credentials, call a live model/provider during development, install new agent frameworks, publish the Site, or overwrite other dirty changes. Current checkout: `/Users/bedelau/Documents/ChatGPT/Oron/site`, branch `codex/manja-turn-memory`. This checkout also has unfinished memory and personal-inbox changes; publication requires a later canonical-source reconciliation.

The workflow entrypoint must obtain up to ten eligible same-conversation messages independently of legacy `retrieveKnowledge` gating. Selected-source mode still filters each message and its full lineage against the selected sources; do not turn this into unscoped history. Apply eligibility before taking the last ten, using a bounded scan of at most 64 recent messages when necessary. Fewer than ten remain valid when access filters or the scan bound exclude older history. Include real `ask()` tests for selected-source and retrieval-disabled entry paths.

## Architecture

```mermaid
flowchart TD
    A[Owner request plus 10 eligible recent messages] --> B[Admission, source scope, cheap workflow eligibility gate]
    B -->|simple request| L[Existing answer or deterministic control flow]
    B -->|nontrivial workflow| C[Router: shortlist compatible owner workflows]
    C -->|verified match and complete fresh slots| D[Instantiate versioned template]
    C -->|novel, provisional, or uncertain match| E[Configured planning model]
    E --> F[Strict plan and dependency validation]
    D --> F
    F --> G[Durable bounded step runner]
    G --> H[Allowed reads, web research, extraction, synthesis]
    H --> I[Step verifiers and evidence lineage]
    G --> J[Prepare exact external action]
    J --> K[Owner approval using existing action controller]
    K --> R[Verified provider receipt]
    R --> I
    I -->|next dependency ready| G
    I -->|all required gates met| M[Verified run result]
    M --> N[Parameterize candidate workflow]
    N --> O[Independent runs and held-out evaluations]
    O --> P[Version eligible for conservative direct reuse]
    P --> C
    Q[Eligible explicit corrections only] --> S[Exact repetition path or selective fast model]
    S --> T[Evidence-backed pending habit proposal]
    T --> V[Owner approves reviewed memory]
```

## 1. Selective semantic habit learning

Retain the exact-repetition detector as a zero-model path. Model inference is an additional proposal mechanism, not a replacement for storage guards.

- Run only after an eligible owner message, saved answer, and outcome are durable, and only while existing `memoryLearning.enabled` is true. Keep it best-effort behind `waitUntil`; learning failure must not change the answer.
- Before any call, apply the existing sensitive/contact/injection/quoted/hypothetical exclusions to every candidate. Use only explicit correction/preference statements authored by the owner; never sources, attachments, assistant prose, generated prompts, or pending-delivery messages. Do not send the whole chat or source captures.
- If exact repeated evidence already creates/blocks a proposal, use that result without another model call. Otherwise send a bounded shortlist of safe correction candidates (at most 12, at most 400 characters each) only when there is evidence from at least two distinct conversations. Ordinary messages and a lone candidate cost zero extra calls. Deduplicate work for each message and privacy revision; permit at most one model call per admitted observation, with bounded retry only after a recorded transient failure.
- Introduce an internal typed observation decision (`skipped(reason)`, `exact_handled`, or `semantic_eligible(validatedAnchors)`) rather than interpreting today's ambiguous `null` return as permission to call a model. Preserve a compatibility wrapper for existing callers if useful. Before a semantic call, atomically reserve a deterministic `(owner, messageId, privacyRevision)` claim in `records`, with lease/fence, bounded attempt count, anchor IDs/revisions, and `claimed/completed/retryable/blocked` status. Competing workers cannot both call. Consume the claim and insert the proposal under the same final privacy/opt-in/lineage/suppression guards. Timeouts may retry once only through an expired/retryable claim; rejected/unsafe/stale results are terminal. Claims must not retain raw message text and are invalidated by evidence deletion/forget/privacy changes.
- Use `OPENAI_MODEL_FAST` through a small injectable adapter with strict JSON schema, timeout, output budget, and the existing cost policy. No tools and no model-written storage operations. The model classifies durable preference vs one-off vs uncertain and selects equivalent evidence IDs. Reject invented IDs, altered quotes, conflicting/negated preferences, unrelated evidence, unsupported schema values, and uncertainty.
- For the first implementation, semantic identity must use a code-owned vocabulary for low-risk preferences: response length, spelling locale, response format, tone, and item ordering. Stable family/scope/value IDs support paraphrases such as British vs UK spelling. Unsupported categories retain the exact-only path; free-text model labels must not become suppression or routing authority.
- Persist a pending proposal with both the exact owner quotes and semantic metadata. Prefer one original quote as proposed memory content; show any synthesized explanatory wording separately. Update all creation, approval, eligibility, and snapshot guards that currently require identical quotes/keys so independently valid paraphrases can be reviewed without weakening evidence checks.
- Approval must re-read exact messages, their original conversations, timestamps/revisions, outcome linkage, opt-in, privacy revision, and suppression. Check guards atomically at the final write. No prompt effect before approval.
- Reject/forget suppression covers the stable semantic family/scope/value plus all constituent exact keys. Tombstones contain no raw quotes. Model completion after opt-out, deletion, rejection, or forgetting must not recreate a proposal or memory. Deleted/changed evidence invalidates all derived proposals and memories.
- Define a code-owned suppression-key set: all constituent exact keys recomputed from independently parsed original quotes, plus `SHA-256("semantic-v1:" + canonicalFamily + ":" + canonicalScope + ":" + canonicalValue)` for an allowed semantic identity. Scope/value must come from versioned code-owned enums; free-text aliases cannot bypass suppression. Creation, approval, claim retry, rejection and forgetting derive and atomically check/write the complete set. Retain compatibility with existing exact-key tombstones and persist no raw quotes in suppression records.

## 2. Versioned workflow and step contracts

Add separate `WorkflowPlan`, `WorkflowRun`, `WorkflowTemplate`, and `WorkflowRouteDecision` types. Existing `TaskPlan` remains the inexpensive conversation/retrieval context resolver.

`WorkflowPlan`: version, objective, scope, typed input slots, required capabilities, steps, completion gates, budgets, and optional template/version reference. Each step has a stable ID, registered module/version, dependencies, validated inputs, declared output contract, and required/optional status. References to outputs use structured `{fromStep, field}` references, never executable strings. Final validation rejects unknown keys, cycles, missing dependencies, invalid output references, over-budget graphs, unsupported modules, fabricated source/destination IDs, and unrequested writes.

`WorkflowRun`: owner, conversation/request identity, plan revision/hash, current privacy revision, source/memory/wiki/message lineage, input bindings, per-step status/result references, linked action IDs, lease/fence, budget usage, and timestamps. States: `planned`, `running`, `needs_input`, `awaiting_approval`, `paused_unknown`, `partial`, `succeeded`, `failed`, `cancelled`, `stale`. Terminal results require server-owned gates. Avoid duplicated raw source text in run records; use existing captures and references with retention/deletion support.

`WorkflowTemplateVersion`: immutable owner/family/version artifact containing parameter schema, modular graph, required capabilities, preconditions, and module/verifier versions, with a canonical artifact hash. A separate `WorkflowTemplateLifecycle` record holds verification evidence IDs, counters, state (`candidate`, `verified`, `disabled`), and lifecycle revision. Promotion/disable mutate only lifecycle metadata and atomically compare the immutable artifact hash plus lifecycle revision. Router decisions bind both, so a stale decision cannot ignore disable/promotion/version changes. Templates store structure and slot definitions, not prior recipients, event dates, private search strings, source excerpts, approvals, or provider receipts. Validate parameterization rather than trusting model redaction. Keep successful instance data inside its guarded run only. Do not let template text become system/developer instructions.

Use existing owner-scoped D1 `records` kinds and conditional writes; add indexes/migration only where measured query needs justify them. Treat persistence as a trust boundary. Expose only validated metadata to the router/client. Credentials never enter plans, model inputs, templates, or public search queries.

## 3. Routing, generation, and modular reuse

- Cheap eligibility gate preserves simple answers and known deterministic controls. Novel nontrivial workflows enter the new path once; do not also run the entire legacy synthesis/action path and duplicate work.
- Routing shortlists at most three owner-owned, enabled, compatible templates by task family, capability set, source scope, current constraints, output contracts, and slots. Reuse cannot be selected from surface wording or model confidence alone. The initial fast routing/classification stage may choose among the shortlist; validate its choice server-side. A deterministic exact contract match may skip that model call.
- On novel requests, uncertain matches, or candidates, use `OPENAI_MODEL_DEFAULT` for one structured planning call. Optional reasoning can follow the already configured explicit escalation contract. Pass current human intent, ten eligible messages, compact module contracts, fresh capability metadata, relevant reviewed preferences, and the candidate graph, not unrestricted old run transcripts. The model may compose or adapt steps only from the supplied registry.
- Planner output expresses missing slots and unsupported capabilities explicitly. Ask one essential question or stop with an honest partial result. Never invent an email address, destination page, calendar time, permission, or success condition. Fresh literal slots may be bound deterministically only when unambiguous and contract-validated; otherwise use bounded planner binding or ask.
- Group related plans under families such as `research-and-capture`: collect via Gmail/Drive/public search; extract event/fact data; synthesize; prepare Calendar/Task/Notion/email operation. Compatible adapters can replace one another only when input/output, scope, effects, and verification contracts match. Every changed graph receives a new validated version; approvals never transfer between versions.

Initial registry adapters wrap existing code: source retrieval, live Gmail search, named Drive lookup, public web research, trusted linked-page exploration, structured evidence extraction/synthesis, one action draft, and await/check verified action receipt. Each adapter declares input/output schema, source/privacy requirements, side effects, required approvals, timeout, retry behavior, and verifier. Do not expose arbitrary HTTP fetches, shell commands, generated code, arbitrary tools, new providers, or automatic external writes.

The plan must actually drive module execution and later reuse in the chat path. Merely adding plan JSON to a synthesis prompt or saving an unused template registry does not satisfy this feature.

## 4. Durable execution and recovery

Execute ready steps sequentially initially. Bound each run to at most 12 steps, 24 module invocations including retries, 3 planning/adaptation calls total, and at most 2 graph replans. Apply per-call/output-cost and wall-time limits. Each service tick advances bounded work; cap initial background advancement at 15 seconds per owner/tick. Persist before yielding. These bounds are configuration contracts and must be enforced, not just included in a prompt.

Reuse the existing provider/action store for every external write. A step creates one exact action draft, pauses for the existing approval UI, and completes only after a fresh saved `succeeded` action with a verified provider read-back. A request with several external writes has several individually approved actions. Downstream steps that require a new event URL wait for the first receipt. Approval/status routes may resume only the linked run's read/draft advancement; they must not approve another action.

Use stable per-step idempotency derived from owner/run/plan/step identity, not the current single `turnActionKey` for every step. Replaying a request or restarting a worker must not duplicate drafts/writes. An `unknown` provider result pauses for reconciliation; never resend or replan around a possibly completed write. Retry only known transient read failures with a small bound. Cancel and source/connection changes stop future steps while retaining honest partial-completion receipts.

Turn admission is not a durable workflow lease. Runs need their own lease/fence and atomic owner/privacy/lineage guards for progress commits, resumption, and action drafting. Re-read evidence and current connection scope before dependent work and before any write. Source deletion, owner forget, opt-out, conversation deletion, expired captures, and revoked connections must propagate through run/template evidence. No background completion may copy forgotten data back into records. A workflow container never substitutes for existing action guards.

Reserve an owner-scoped `workflow-request` atomically **before planning** for every entry path, and bind run/step/action identities to it. Prefer the admitted turn's stable request identity (not its changing lease fence), or a validated caller-supplied request ID. A direct `ask()` without either must establish a durable reservation from the request fingerprint (message, attachment digests, source scope, privacy revision, and preplanning committed conversation head). Concurrent/restarted work against that same reservation resumes the same run; matching unresolved reservations cannot produce another run/draft. Return the stable workflow request ID with the response for subsequent retries/resume. Do not use message text alone as a permanent deduplication key: a later intentional identical request after a different committed head is a new request. Cover worker death after draft creation and replay of a direct `ask()` without a turn fence, as well as later intentional repeats.

Every reservation, including one addressed by a caller-supplied ID, is bound to a one-way canonical request fingerprint, owner, conversation, originating committed head, and privacy revision. Reusing an ID with a different message, attachment digest, scope, owner, or conversation is rejected before planning, resumption, or action lookup, matching existing turn-admission hash checks. ID-based retries compare the reservation's original committed head (new unrelated conversation activity must not mint another action for that ID), and current privacy/access must still pass. The reservation stores hashes/IDs and no raw message or attachment body. Test changed-body/scope reuse and cross-conversation/owner collisions explicitly.

An acknowledged workflow is a separately durable task. After its server-written reply is committed, later unrelated chat does not cancel the accepted plan: bounded service ticks, explicit run-ID resume and linked exact-action approval may continue that same plan under its lease, current lineage/privacy/access and individual action gates. They must not reinterpret a new request or create another run. Replaying an old client request ID is stricter: it may advance the linked run only while its saved response is still the current head; otherwise return the immutable saved response/status. Before the first acknowledgement, direct-client head binding must also guard execution/progress/action insertion atomically, rather than fail only after drafting. This preserves asynchronous continuation while blocking stale request replays; forgetting, cancellation and access revocation still invalidate dependent work.

## 5. Verification and learning lifecycle

Every module has observable completion gates: retrieved evidence and provenance, validated structured extraction, grounded citations/abstention, or exact provider receipt. A generic `answered` outcome, a model's success flag, a draft, or an approval is insufficient for workflow success. Required failures/unknowns block downstream dependent steps and promotion. Independent reads may produce a partial result clearly labeled as such.

After the first fully verified run, create a strictly parameterized `candidate` template only while learning is enabled. It can assist a future planner, but does not bypass planning. Promote a version to `verified` only after at least three distinct request/run identities with fresh bindings and valid lineage, no unresolved failures/corrections, and an independently derived held-out evaluation result for that exact version. Replayed requests and synthetic fixtures never count as real-world success observations. Without that evaluation, remain a useful planner-validated candidate. Confidence and thresholds are explicitly conservative heuristics, not statistical guarantees.

Use `evaluateTaskSuite` with declared facts, evidence, exact identifiers, abstention, and action-claim/receipt checks. Trusted evidence comes from the executor/captured runtime, never from candidate self-report. Runtime cannot manufacture a passing test result from model output. Disabling a template immediately removes it from routing. User correction, incompatible module/schema changes, lost verification evidence, or provider-contract changes invalidate/downgrade the affected version. Learned workflow creation/promotion/reuse uses the existing learning opt-in; ordinary on-request planning remains available when learning is off. Existing built-in deterministic paths remain available.

For v1, define a code-owned, versioned evaluation manifest for each supported workflow family, containing only synthetic/public held-out slot bindings and expected module/gate outcomes. A trusted server evaluator loads that manifest, uses injected no-network/no-write fixture adapters, and persists `workflow-evaluation` bound to the exact plan/template graph hash, parameter schema, module/verifier versions, suite hash, and evaluation protocol version. The result must be created by this evaluator, not accepted from an API score/suite body or planner response. Promotion atomically verifies that binding and the independent real-run threshold. Fixture runs never increase real success counters. A family without an applicable code-owned manifest remains candidate-only. These checks establish declared contracts/fixtures, not general semantic or live-provider quality. An authenticated evaluation trigger may accept only a template ID/version, never arbitrary cases or claimed scores.

## 6. API and user experience

Add authenticated, owner-scoped endpoints under `/api/workflows`: list templates; inspect run; resume a linked run; disable a template. Accept server-derived owner identity, never an owner from the body. Reject foreign run/action IDs. Resumption is idempotent and must use the run fence/privacy checks. Keep provider approval/execution inside the existing `/api/actions` contract.

In chat, show a short plan with progress and clear pending approvals/unknown results. Reuse existing action cards for every linked action. In Agents, show learned workflow names, provisional/verified state, last result, and disable control. Explain that reuse still refreshes evidence and requires exact external-action approval. The Memory proposal view shows matching paraphrases and exact evidence. Avoid internal IDs, hashes, model jargon, and unverifiable claims in normal product copy.

## 7. Implementation sequence and acceptance gates

Implement in this order in the existing checkout, with Devin owning implementation and tests; Codex owns this design/handoff and review:

1. Ten-message default plus eligibility-window regression (boundary, override, source switch).
2. Selective semantic habit adapter, evidence lifecycle/suppression guards, UI, and offline fixtures. Preserve all existing exact-path tests.
3. Workflow contracts/registry/validator, bounded injected planner and router, and durable run/template store.
4. Connect the runner to the real chat entry point and existing module adapters; action pause/resume/reconciliation; source/turn/privacy invalidation; minimal progress/template controls.
5. Verified outcome capture, candidate creation, compatible reuse/adaptation, evaluation-gated promotion, documentation, and repeated focused review/fix passes.

Required offline acceptance coverage:

- Greeting/ordinary turn/exact repeated habit/learning disabled => no new semantic-habit calls; equivalent paraphrases from two conversations => one pending proposal; single/one-off/conflicting/unsupported/sensitive/quoted/injected evidence => no proposal. No model-invented quotes or IDs.
- Toggle learning off, reject/forget, delete evidence, revise a source, or delete a conversation while the model/run is in flight => no stale recreation. Approved semantic habits remain eligible only with intact evidence. Suppression survives proposal cleanup.
- Unseen request -> model-produced validated graph -> actual mocked app/web adapter execution -> verified result -> candidate. A paraphrased repeat uses/adapts the candidate with fresh bindings; a qualified verified version can reuse without the planning call. A misleading similar request, different target, unavailable capability, or scope change refuses the cached route.
- Compose/replace a compatible read substep while preserving dependency gates; reject cyclic/unknown/over-budget plans, invalid references, excessive replans and unrequested external actions. Model timeout/malformed output has bounded honest fallback.
- Multi-action request -> separate drafts/approvals; dependent second action receives only the first verified receipt. No approval => no writes. Provider unknown => reconciliation only. Restart, concurrent resumes, changed plan, superseded turn, and replay do not duplicate drafts or sends.
- Only independently verified all-required success can become a candidate; replay/partial/model-only success cannot promote. Candidate/verified routing honors opt-out, disable, owner isolation, deleted evidence, module version, and retention.
- Real `ask()` integration fixtures exercise the new path. Planner-only unit tests or a registry never called by chat are insufficient. Intercept all outbound model/provider calls and fail closed on unexpected network.

Run focused tests first with `--test-concurrency=1`, then TypeScript, relevant lint, task-evaluation fixtures, and backend tests once resources permit. Keep logs, compare failures to the dirty baseline, and run further focused passes only when a fix or new finding warrants them. Avoid parallel builds/test suites. Report implemented vs deferred adapters and actual validation; never imply mocked tests prove live-model quality. No commit/push/deploy is requested for this work.
