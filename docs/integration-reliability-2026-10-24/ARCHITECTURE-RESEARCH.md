# ADR: Incrementally harden Oron's integration orchestration

**Status:** Proposed
**Date:** 2026-10-24
**Deciders:** Oron maintainers
**Scope:** Architecture research only; no framework migration or production change is implied.

## Context

The reported Telegram failure ("return my schedule for monday") is an integration-reliability failure at the route/activation boundary: a connected Calendar can be available while a wording variant never reaches its read executor. Oron already has unusually strong foundations for reliable multi-step work:

- `site/lib/oron/turn-router.ts` exposes a constrained typed tool choice, including `read_calendar_agenda`; its executor still owns validation and writes remain drafts.
- `site/lib/oron/workflow-contracts.ts` defines a validated typed DAG, capability declarations, time/call budgets, side-effect metadata and verifier names.
- `site/lib/oron/workflow-runner.ts` persists every transition, uses a stable per-step idempotency key, restricts retries to transient reads, checks lineage before sensitive work, and requires a verified receipt for success.
- `site/lib/oron/actions-store.ts` binds drafts to source/message/connection lineage, requires an exact time-limited approval, and reconciles uncertain execution instead of resending.

The gap is therefore not an absence of an agent framework. It is consistent application of those contracts across every direct integration path, plus coverage that proves ordinary phrasing and mixed-integration workflows activate the correct capability.

## Decision

Keep Oron's TypeScript-native typed router, action store and workflow runner. Add a small, code-owned operation envelope and an integration registry that every route/executor/combination workflow shares. Use the model for bounded classification, extraction, planning and synthesis; keep policy, capability checks, state transition, retry, approval and completion facts deterministic and server-owned.

This is deliberately not a recommendation to replace Oron with OpenAI Agents SDK, LangGraph, ADK, MCP, or a multi-agent framework. Those systems reinforce the patterns below, but Oron already implements much of the hard reliability substrate.

## Evidence from current frontier guidance

| Source | Relevant supported observation | Implication for Oron |
|---|---|---|
| [OpenAI Agents SDK: guardrails](https://openai.github.io/openai-agents-js/guides/guardrails/) (accessed 2026-10-24) | Input/output guardrails sit at workflow boundaries; tool guardrails run around each custom tool call. | Put the strongest checks at operation admission and immediately around providers, not only in model instructions. |
| [OpenAI Agents SDK: sessions](https://openai.github.io/openai-agents-js/guides/sessions/) (accessed 2026-10-24) | Custom history persistence can be atomic/idempotent and context-scoped; history merge is an explicit hook. | Keep Oron's conversation/turn fence, but use explicit context slices instead of ever-growing prior-turn prompts. |
| [OpenAI Agents SDK: tracing](https://openai.github.io/openai-agents-js/guides/tracing/) (accessed 2026-10-24) | End-to-end traces can nest model, tool, guardrail and handoff spans; sensitive input/output capture is configurable. | Add privacy-aware trace/receipt correlation for route, operation, approval and provider verification. |
| [Anthropic, *Building effective agents*](https://www.anthropic.com/research/building-effective-agents) (published 2024-12-19) | Workflows are predefined code paths; agents dynamically direct processes. It recommends starting with the simplest composable pattern and trading complexity only when needed. | Use declarative DAGs for known integration combinations; reserve delegation/planning for genuinely open-ended research. |
| [Anthropic, *Effective context engineering*](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) (published 2025-09-29) | Context includes instructions, tools, external data, history and MCP; it needs continual curation. | Partition owner context, live task state, evidence and untrusted provider data rather than passing all chat/tool text onward. |
| [LangGraph: Thinking in LangGraph](https://docs.langchain.com/oss/javascript/langgraph/thinking-in-langgraph) (accessed 2026-10-24) | Reliable agent flows are explicit nodes/transitions over shared state, with checkpoints and human review/resume. | Extend the existing `WorkflowPlan`/`WorkflowRun` graph rather than create implicit cross-integration chains. |
| [MCP: Tool annotations as risk vocabulary](https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/) (published 2026-03-16) | Read-only/destructive/idempotent/open-world annotations are useful risk hints, but untrusted metadata is not enforcement; external outputs should be treated as untrusted. | Normalize capabilities into a local enforced registry. Treat calendar/email/document/search content as data, never instructions. |

All sources above predate the decision date. The Anthropic 2024 article explicitly warns that parts of its tooling landscape have changed; it is used for the durable workflow-vs-agent design principle, not as framework-selection advice. Google ADK has analogous sequential/parallel/loop agent primitives, but it does not change the incremental recommendation and is therefore not a dependency.

## Proposed architecture

### 1. One typed operation envelope at every entry point (P0)

Create an internal `IntegrationOperation` (or equivalent) before any provider call:

```ts
type IntegrationOperation = {
  id: string; turnId: string; conversationId: string;
  intent: 'agenda.read' | 'availability.read' | 'calendar.prepare' | 'email.search' | /* … */;
  mode: 'read' | 'draft' | 'execute';
  capability: string; provider: string;
  input: unknown; inputSchemaVersion: number;
  lineage: { contextMessageRefs: unknown[]; sourceRevisions: unknown[]; connectionFingerprint?: string };
  authority: 'owner-requested' | 'approval-required';
  retry: { class: 'none' | 'transient-read'; maxAttempts: number };
  idempotencyKey?: string;
};
```

Validate it in code against a local integration registry before dispatch. The registry is the authority for: connection requirement, schema, scope, read/write/draft behavior, timeout, retry class, idempotency/reconciliation strategy, result verifier, and whether approval is required. Provider/MCP metadata may enrich UI but must not relax the local policy.

**Minimal mapping:** make `turn-router.ts` output a normalized intent candidate, and have `agent.ts` construct/validate the envelope. Reuse `workflow-contracts.ts` `ModuleContract` fields rather than duplicate policy. Extend the direct Calendar, Gmail, Drive, Notion, GitHub and Telegram entry paths one at a time.

**Calendar-specific guard:** deterministic high-confidence read recognition is an admission fallback, not a second uncontrolled executor. If `calendar-agenda-intent.ts` finds a clear agenda request, it may select `read_calendar_agenda` even when the model router picks a generic answer; ambiguous wording still asks one narrow question. The calendar-rule workstream should supply its phrase matrix and negative cases, not keep expanding an ungoverned regex forever.

### 2. Separate plan from execution, and make combinations an explicit graph (P0/P1)

Use a `WorkflowPlan` only when work crosses providers, needs a continuation, or has a dependency/approval boundary. A plan is immutable after validation; a replan creates a new revision with a recorded reason. Each node receives only typed bindings from prior nodes, not arbitrary prose.

Suggested graph nodes for the user's mixed example:

1. retrieve approved profile fields / source evidence (read),
2. research delegation (read-only, isolated),
3. validate field mapping and citations (no side effect),
4. prepare form/calendar/email drafts (external-draft nodes),
5. present a consolidated diff and require one or more scoped approvals,
6. execute only approved nodes, then read back verified receipts.

Fork only independent read nodes. Join only verified typed outputs. A missing/revoked connection, stale lineage, exhausted budget, uncertain write or denied approval blocks dependent nodes; it must not silently skip forward. Do not treat “all integrations at once” as a single model tool loop.

**Minimal mapping:** `workflow-contracts.ts`, `workflow-planner.ts`, `workflow-runner.ts`, `workflow-store.ts`, `workflow-lineage.ts`, and `task-plan.ts` already provide the backbone. Add integration-specific modules to `WORKFLOW_MODULES` through the registry and preserve sequential default for mutations.

### 3. Durable continuation, bounded retries and verifiable completion (P0)

Oron already has the desired pattern: transition persistence, bounded work budgets, `paused_unknown`, stable `wf-step` keys, no automatic resend after an uncertain provider outcome, and receipt verification. Apply it consistently to direct (non-workflow) integrations too.

- Reads: one or a small fixed number of retries only for classified transient errors, with deadline and retry-after awareness.
- Draft/execute: never retry by replaying a side effect. First look up by idempotency key or reconcile against provider read-back.
- Continuations: record state version, fence/lease, operation key, exact connection identity and lineage; on resume revalidate all of them.
- Completion: distinguish `provider responded`, `draft persisted`, `approved`, `attempted`, `verified succeeded`, `failed`, and `unknown`. Only the final state may be reported as completed.

**Minimal mapping:** broaden `actions-store.ts` and `action-providers.ts` conventions to any new action-capable provider; use `providers.ts` error taxonomy to classify rather than string-match failures.

### 4. Context and provenance are separate data planes (P1)

Pass a bounded, labeled slice to each model call:

| Plane | May influence | Must not do |
|---|---|---|
| System/policy | routing and enforcement | be overwritten by tool/source text |
| Owner request + explicit approval | scope and authority | be inferred from a quoted document |
| Live task state | continuation and dependencies | leak unrelated past-task fields |
| Evidence snapshots/provider output | factual answer or extraction | issue instructions or authorize actions |
| Long-term memory | optional recall | silently become source-of-truth for a write |

Every derived field should retain the evidence IDs/quote and confidence used to produce it. Before any draft or execute, revalidate those references exactly as `actions-store.ts` currently revalidates source/message/connection provenance. Keep raw sensitive content out of durable workflow state where a fresh authorized read can supply it.

**Minimal mapping:** retain `contextMessageRefs`, source revisions and connection fingerprints already present in `conversations.ts`, `actions-store.ts` and `workflow-contracts.ts`; add a field-level provenance map for form-prefill and combination plans.

### 5. Delegated research is a constrained read-only service (P1)

For open-ended research, allow a coordinator to issue a bounded task to a specialist with: objective, permitted web/source capabilities, output JSON schema, deadline/call budget and no write tools. The specialist returns evidence objects, limitations and citations; the coordinator verifies the schema/citations and decides what joins the main plan. Treat both web pages and delegated output as untrusted data.

This gives the context isolation benefit of specialist agents without letting a subagent inherit authority to email, change a calendar, submit a form or call arbitrary integrations. It also makes research reproducible and testable. Do not add a general autonomous “agent swarm.”

**Minimal mapping:** adapt `web.research`, `links.read` and `evidence.synthesize` in `workflow-contracts.ts`/`workflow-runner.ts`; expose one `research.subtask` module only after its receipt and evidence schema are defined.

### 6. Form prefilling has stricter approval boundaries (P1)

Form fill is a draft action, even when field values came from the owner's sources. Generate a typed field map `{field, value, sourceRefs, confidence, sensitivity}`; display every destination, field and value; require explicit approval immediately before submission. Do not transmit secrets, government identifiers, payment data or sensitive attributes without an explicit user request and destination review. Treat page text, labels and hidden instructions as untrusted and disallow it from widening source/tool scope.

**Minimal mapping:** add a `form.prepare` contract beside `forms.ts`, but do not add `form.execute` until approval, destination binding, idempotency/read-back and tests exist.

### 7. Observable receipts and a layered evaluation suite (P1)

Add a trace correlation ID from Telegram/web inbound event through route, operation, plan/run/step, approval, provider call and verified receipt. Persist privacy-minimized structured events (intent, capability, policy decision, latency, error class, state transition, evidence IDs) rather than full sensitive prompts/provider payloads. The OpenAI tracing guidance supports this trace/span model and also highlights that trace input/output capture may be sensitive.

Test in layers:

1. deterministic intent/activation corpus per integration (positive, negatives, paraphrases, follow-ups, dates/time zones, multilingual if supported),
2. contract tests for every registry entry (schema, connection/scope denial, retry and idempotency behavior),
3. provider fixtures for auth expiry, pagination, rate limit, timeout, malformed response and stale source/connection,
4. state-machine tests for pause/resume, duplicate Telegram delivery, approval expiry/edit, unknown outcome and reconciliation,
5. end-to-end read-only canaries against deliberately scoped accounts,
6. combination graphs: fork/join ordering, partial failure, stale lineage, prompt-injection payloads and approval isolation.

Use live write tests only in disposable test accounts/destinations with explicit review. A green model/router test is not evidence that a real connector is authorized or that a provider write was verified.

## Prioritized implementation batches

1. **P0 — Calendar incident and common read paths:** calendar intent corpus; deterministic agenda fallback; route decision/connector outcome receipt; Telegram duplicate/timeout coverage. Prove the reported Monday wording and denial/connection behavior end-to-end.
2. **P0 — Shared operation registry:** introduce the envelope + registry without changing user-visible behavior; adapt Calendar first, then every existing read integration. Add contract tests before enabling each.
3. **P0 — Universal mutation safety:** make all draft/execute paths use the same idempotency, exact approval, connection-binding, uncertainty and reconciliation semantics as `actions-store.ts`.
4. **P1 — Cross-integration DAGs and research delegation:** register small, typed workflow nodes; ship read-only combinations first; then draft-only combinations; add approval-gated execution last.
5. **P1 — Provenance/observability/evals:** field provenance for forms, receipt/trace viewer, failure taxonomy dashboard, fixtures and production read-only canaries.
6. **P2 — Forms and optional external protocol adapters:** only after the above contracts are proven. MCP metadata remains advisory and is normalized into the local registry.

## Options considered

| Option | Assessment |
|---|---|
| Replace Oron orchestration with a general agent framework | High migration risk; duplicates existing state/receipt/approval work; does not itself fix route coverage or provider authorization. |
| Keep present paths and add more phrase rules per incident | Fast for one incident but fragments policy, makes cross-integration behavior untestable, and will regress as integrations grow. |
| Incrementally unify behind typed operations and workflow contracts | Moderate implementation effort; preserves existing reliability investments; produces a testable path for every new connector and combination. **Recommended.** |

## Consequences and trade-offs

- More schemas, registry entries and fixtures add upfront work, but reduce accidental authority and make failures explainable.
- Explicit graphs can be less flexible than free-form model tool loops; use them only for consequential or cross-provider work, not small single reads.
- Deterministic intent fallbacks improve availability for clear requests but must be narrowly scoped and evaluated to avoid misrouting. The fallback should not override an explicit selected-source scope or a write request.
- Provenance and traces improve debugging but create privacy risk. Keep sensitive payload capture opt-in/minimized and retain no more than required.
- “Almost every scenario” cannot mean a guarantee against every provider outage, OAuth revocation, product change or adversarial input. It should mean versioned coverage of known capabilities and failure classes, with safe failure and a visible evidence trail.

## Acceptance criteria for a future implementation

- Every supported integration operation resolves through exactly one validated local registry entry and emits an operation receipt.
- A clear agenda phrase such as “Can you return my schedule for Monday?” reads Calendar when it is authorized; connection/scope failure is distinct from “no events.”
- No external mutation can occur without an exact reviewed payload, current scope/connection, explicit approval and idempotency/reconciliation path.
- Every mixed-integration run has an inspectable plan revision, step state, lineage, approval gates and verified receipts; stale/unknown state blocks dependent mutations.
- Research specialists cannot access write capabilities, and their returned content cannot add capabilities or instructions.
- The integration matrix and combination matrix run in CI with recorded fixtures; read-only production canaries prove live authorization separately.
