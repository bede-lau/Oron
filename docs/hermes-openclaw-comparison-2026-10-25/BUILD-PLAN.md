# Oron build plan from Hermes and OpenClaw

> **Execution status, 25 October 2026 (owner authorization).** The planning-only status, the B0 pause and the Codex review gates described below are superseded. Devin Ultra Cloud is the exclusive coordinator, implementer, reviewer and release executor for every batch; it proceeds automatically when its own evidence-based batch review passes. Independent Codex reviewers are not part of this run, so each batch review is an explicit evidence-based pass in the Devin session, recorded in BATCH-LEDGER.md. Comparison evidence and source pins are preserved unchanged.


Status: proposed build sequence, ready for Devin handoff. No product implementation or deployment was started in this research/planning pass.

## Outcome and executor

Improve Oron's ability to continue long tasks, run useful work while the owner is away, reuse reviewed skills and coordinate scoped specialists. Preserve the current readable output, casual voice, no-em-dash authoring rule, grounded evidence and exact action review.

**Devin is the exclusive build executor.** Codex owns research, planning and read-only review. Implementation, fixes, migrations, test commands, builds and packaging belong to Devin. No Cursor, Codex implementation fallback or local API builder. The last owner-selected runtime is Devin Ultra Cloud; verify the live selection, repository, branch, sign-in and quota before dispatch. This planning pass does not establish current Devin availability.

The comparison uses pinned upstream sources and Oron app commit `d7fc32bbcd635eb7cbbe6b31e7f83ace76f7e98c`, live as Site v129. See [feature evidence](FEATURE-MATRIX.md) and [execution packets](DEVIN-PACKETS.md). The existing recorded verification baseline is 1,443 backend tests, 35 evaluations and two rendering checks, with clean TypeScript and zero lint errors. Those checks were not rerun for this plan.

## What to build first

| Batch | Deliverable | Gaps | Dependency | Relative scope |
| --- | --- | --- | --- | --- |
| B0 | Verified baseline, capability ledger and execution/release preflight | G15 | None | Small |
| B1 | Long-session continuation summaries with privacy-safe retrieval | G01; measured G02 follow-up | B0 | Medium |
| B2 | General durable jobs, trigger health and delivery history | G03, G04, G15 | B0 | Large, split into B2a/B2b |
| B3 | Portable reviewed skills and controlled skill-improvement proposals | G05, G06 | B0; B2 only for background curation | Large, split into B3a/B3b |
| B4 | Scoped specialist delegation beyond public research | G07 | B1; existing registry and a bounded profile contract | Large |
| B5 | Approved remote MCP client tools | G08 | B0 and existing registry tests; align package schema with B3a | Medium/large |
| B6 | Telegram voice input, with optional TTS later | G10 | B0, existing Telegram queues | Medium; optional expansion |
| B7 | Opt-in generation-provider failover | G09 | B0, measured failure/cost baseline | Medium; optional expansion |
| B8 | Broader browser reads; channels/device/runtime extensions as separate decisions | G11-G14, G16 | B4/B5 where applicable | Large; deferred expansion |

Scope labels express implementation breadth, not calendar promises. B1, B2a and B3a form the first useful release. Release them separately when their gates pass. Avoid combining all nine batches into one change.

```mermaid
flowchart LR
  B0["B0: verified baseline"] --> B1["B1: context continuity"]
  B0 --> B2["B2a: durable jobs"]
  B0 --> B3["B3a: portable skills"]
  B2 --> B2b["B2b: events and health"]
  B3 --> B3b["B3b: skill proposals"]
  B2 --> B3b
  B1 --> B4["B4: scoped specialists"]
  B0 --> B5["B5: remote MCP tools"]
  B3 -. "shared schema, not authority" .-> B5
```

## B0: establish a trusted starting point

Devin must inspect the actual target checkout and preserve local work. Start a Devin-owned `codex/oron-capability-expansion-*` branch (the repository requires the `codex/` prefix regardless of executor) from the current approved baseline, recording any baseline drift instead of resetting the owner's source. Refresh the capability ledger from source before implementing the packets.

Reproduce the recorded Oron checks and verify the existing calendar, integration, combination, browser and inbox fixtures still run. Record commands, revisions, exit statuses and logs. Existing historical passes are references, not a substitute for a fresh baseline in Devin's environment.

Resolve the release route before code work: Devin must be able to produce and transfer the exact-source archive, push the Site source, and complete the supported private publication/snapshot workflow. If a host-only credential or native publication capability is unavailable, identify the missing release step and prepare its concrete SHA/archive handoff; do not silently switch build execution to Codex or claim end-to-end completion.

**Exit:** baseline and release capabilities are recorded; implementation remains scoped; no credentials were copied into prompts, Git or logs; no unapproved external write was used as a smoke test.

## B1: context continuity

Extend the current conversation and task context path, retaining authoritative raw messages. Store versioned continuation summaries with covered message IDs, unresolved task state, explicit constraints and source references. Invalidate or rebuild affected summaries after edits, deletion, source revocation or privacy changes. Summaries inform retrieval and continuation; they do not become factual evidence or action authority.

First demonstrate actual failures caused by bounded recent history or context pressure. Existing cross-session search already solves some recall requests. Add full-text or semantic indexing only when a held-out recall corpus shows a meaningful improvement over current lexical retrieval, with index deletion and scope filters tested.

**Acceptance:** long mixed-topic sessions preserve the active task and exact identifiers; old approvals are never revived; summary injection cannot change policy; forgotten or revoked data is unavailable immediately; model input remains bounded; summarizer failure falls back to safe current retrieval rather than blocking short replies. A small fixture corpus must measure recall, token use and latency before/after.

## B2a: durable jobs

Generalize the existing brief/follow-up/watch and outbox logic into a typed job store. Support explicit one-shot and recurring schedules, timezone, quiet hours, meaningful-change notification policy, pause/resume/cancel, next run, run history and delivery status. Bind every run to current owner/source/connection authority and an immutable workflow/skill revision.

Keep one job model. Use a supported external wakeup for the existing Worker control plane; expose late/missed tick health rather than claiming the app wakes itself. If the deployment lacks a supported scheduler, specify a minimal authenticated scheduler service as a separate deployable with a proven ingress contract.

**Acceptance:** closing the app and restarting the tick driver does not lose jobs; duplicate ticks do not duplicate a run or delivery; DST and quiet hours work; downtime catch-up follows an explicit policy; disabling a job or revoking a source fences queued and active work. An uncertain delivery is reconciled, not blindly resent. Scheduling a workflow never pre-approves a future external mutation.

## B2b: events and operational health

Add a small typed event registry using selected existing inputs, such as a source revision change or a known inbox event. Include event IDs, deduplication, loop prevention, bounded queues and dead-letter inspection. Add a health view for scheduler freshness, blocked/failed runs, bridge pairing, delivery uncertainty and connection failures. Reuse existing metrics and task detail rather than create a second event log.

**Acceptance:** a replayed event triggers once, an invalid/unselected source triggers nothing, recursion is bounded, and health displays the cause plus a useful recovery step. Any repair that changes credentials, permissions or external state remains a distinct reviewed action. Trace records contain IDs and redacted metadata by default.

## B3a: portable reviewed skills

Add a versioned instruction-package format with `SKILL.md`, metadata, resource hashes and an explicit capability manifest. Provide inspect/import/export, reviewable updates, disable and rollback. Tie executable behavior to Oron's existing registered modules. The operation registry remains authoritative; the package manifest only requests a validated subset and does not create another permission system. A package is not executable authority and cannot install arbitrary code into the Worker.

Start with local owner-provided packages or explicitly selected repository content. A search/catalog UI can follow; broad marketplace compatibility is not a prerequisite. Export existing verified workflows with their graph/evaluation references so the new format complements current learning.

**Acceptance:** an exported/imported skill has equivalent supported behavior; traversal, oversized resources, hidden secrets, unknown operations and instruction-based approval bypasses are rejected; updates show a diff and retain a rollback revision; disabled/deleted skill versions cannot start new runs. Existing approved workflows keep their meaning.

## B3b: skill-improvement proposals

Use successful task traces and the existing workflow evaluation/promotion lifecycle to suggest skill creation or revision. Keep the evidence, proposed change, tests and expected behavior in one reviewable proposal. Background curation is opt-in and runs through B2 jobs. It may propose consolidation or archival; it must not grant itself capabilities or auto-promote unevaluated instructions.

**Acceptance:** successful and failed examples are represented; revisions need an evaluation result bound to their hash; a proposal can be rejected without reappearing unchanged; rollback is recoverable; original source and user preferences are not silently rewritten.

## B4: scoped specialist delegation

Generalize the current research-child contract, keeping its parent fence, privacy revision, deadline, cancellation and evidence receipt design. Begin with a few read-only profiles, such as public researcher, selected-document analyst and calendar analyst. Pass only the allowed context slice and operations to each child. The parent owns reconciliation, final synthesis and every action review.

Use explicit fan-out/depth/time/cost budgets; do not create recursive unrestricted teams. Child failure blocks only dependent outputs and is reported accurately. Existing eight-child composition proof does not by itself prove general agent-session isolation.

**Acceptance:** one joined task can run independent specialists and merge cited output; cancellation and source revocation abort active calls; one child cannot read another's private slice; partial failures remain labelled; child instructions cannot execute or inherit a parent's write approval; total cost stays within the parent budget.

## B5: remote MCP tools

Add owner-reviewed remote HTTP MCP connections with explicit server identity, tool/schema revisions and allowed operations. Use the shared registry to classify each admitted tool and enforce scopes. Include inspect/discover/refresh/revoke, timeout handling and output-size bounds. Keep host-provided connectors and Oron's MCP server as separate supported paths. Reuse the existing operation registry directly; B3 package interoperability is a shared-schema concern, not a prerequisite for admitting a narrowly scoped remote tool.

**Acceptance:** a tool cannot gain write permission by claiming it is read-only; schema or connection drift invalidates pending execution; revoked connections fence in-flight work; tools cannot inject instructions or use private data in unrelated requests. Exercise an owned MCP fixture with discovery, pagination, malformed schema, auth expiry and cancellation. Stdio/subprocess servers are deferred to an explicitly selected companion runtime.

## Optional expansion packets

- **B6, voice:** ingest a bounded Telegram voice message, transcribe it, retain source/caption linkage and use the ordinary task pipeline. Test duplicate updates, unsupported media, transcript uncertainty and expiry. A transcript never supplies action approval. Add spoken output only as a separate opt-in, with cost and retention choices.
- **B7, provider resilience:** introduce a narrow generation-provider interface and owner-allowed fallback chain. Classify transient errors, enforce cost/deadline/cooldown and record the selected provider. No default vendor or pricing change. Test total failure and mixed provider responses; never repeat an external write while falling back. Private data can only go to an owner-approved provider.
- **B8, browser and channels:** first validate the already-built companion's owner rollout. If broader browsing is needed, add read-only navigation/observation before any new action types. Add one requested channel at a time with verified identity, replay and approval binding. Preserve the external fill-only boundary; third-party submission is a separate scope decision. Native devices, shell/VM execution, Canvas and ACP remain separately scoped products.

## Shared release gates

For each packet, Devin produces a concrete source diff and evidence bundle: exact revisions, focused positive and failure tests, required existing regressions, type/build results, UI/transport proof where relevant, data migration and rollback instructions. Codex reviews these read-only against the source, rather than accepting agent summaries as proof.

Keep existing owner-scoped source boundaries, exact payload approvals, unknown-outcome handling, replay protection, forget guards and operation budgets. Preserve readable complete output and the no-em-dash authoring preference. Do not run new live Telegram messages or external writes under the previously consumed single-test approval. Use owned fixtures for writes.

A release is complete only when the tested app source, pushed Site source, built archive, successfully published private version and outer GitHub source snapshot agree. If the runtime/publication step cannot be completed through the authorized Devin execution path, report that step explicitly and retain the handoff; do not call a local preview a deployment.

At 8% or less remaining Codex usage, checkpoint this coordination work and stop task-owned processes before wrapping up. Preserve unrelated user applications. Devin's own billing/quota must be checked separately, without treating the old quota error or the old Codex fallback authorization as current permission to substitute an executor.
