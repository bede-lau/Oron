# Hermes and OpenClaw compared with Oron

> **Execution status, 25 October 2026 (owner authorization).** The planning-only status, the B0 pause and the Codex review gates described below are superseded. Devin Ultra Cloud is the exclusive coordinator, implementer, reviewer and release executor for every batch; it proceeds automatically when its own evidence-based batch review passes. Independent Codex reviewers are not part of this run, so each batch review is an explicit evidence-based pass in the Devin session, recorded in BATCH-LEDGER.md. Comparison evidence and source pins are preserved unchanged.


Inspected 25 October 2026. This is a source-level comparison, not an upstream runtime certification. Tests mentioned below were found in the repositories; no upstream or Oron builds/tests were executed in this planning pass.

## Snapshots and classification

| Project | Inspected revision |
| --- | --- |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent/tree/e07a672e8275d62a49e59689d9d7ef73913efc76) | `e07a672e8275d62a49e59689d9d7ef73913efc76` |
| [OpenClaw](https://github.com/openclaw/openclaw/tree/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96) | `cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96` |
| Oron outer repository | `926bdb1657f9975c91d06ab1bb2319ed03b66abf` |
| Oron app / live Site v129 | `d7fc32bbcd635eb7cbbe6b31e7f83ace76f7e98c` |

**Present:** implemented in Oron's inspected source. **Partial:** a narrower implementation exists. **Missing:** no corresponding product implementation found in the inspected source. **Optional:** a difference worth recording, rather than a current product requirement. Absence statements cover `site/lib/oron`, `site/app`, relevant `site/components`, `site/scripts`, package declarations and existing test files. A private runtime setting or an uninspected upstream plugin is not evidence of absence.

## Keep the foundations Oron already has

| Capability | Evidence in the comparison projects | Oron evidence | Finding |
| --- | --- | --- | --- |
| Persistent conversations and cross-session recall | Hermes FTS session search [H1]; OpenClaw durable sessions [O1] | `conversations.ts:131-153,294+`; `agent.ts:851-939`; `conversations.test.ts`, `agent-context.test.ts` | **Present.** Owner-scoped history, cross-session message search and adjacent-turn retrieval already exist. Oron's search is bounded lexical SQL matching, rather than Hermes' richer FTS query surface |
| Grounded personal memory | Hermes provider lifecycle [H2]; OpenClaw hybrid recall [O2] | `auto-memory.ts:26-49,252-280`, `auto-memory-extract.ts:107-125`, `memory-knowledge.ts`; memory/forget race suites | **Present.** Opt-in extraction, provenance, conflict review, privacy revision and forget guards are existing capabilities |
| Reusable learned workflows | Hermes skill-manager/curator [H3][H14]; OpenClaw instruction skills [O3] | `workflow-learning.ts:69-190`, `workflow-store.ts:250-313`, `workflow-chat.ts:297-379`; `runtime-workflows.test.ts`, `task-evaluations.test.ts` | **Present with a different format.** Oron already has candidate/verified/disabled immutable workflow versions, evaluation manifests, success-based promotion and failure downgrade. Do not label learning itself missing |
| Durable multi-step orchestration | Hermes child lifecycle [H4]; OpenClaw child sessions [O4] | `workflow-store.ts:59-243`, `workflow-runner.ts`, `composition-runner.ts`, `composition-c21.test.ts` | **Present.** Typed graphs, leases/fences, pause/resume, cancellation and composed integration tasks already exist |
| Reviewed external changes | Hermes tool permissions [H4]; OpenClaw exec policy [O5] | `actions-store.ts`, `action-providers.ts`, `integration-operations.ts:36-58`; action/approval/replay suites | **Present.** Exact payload/destination review, receipts and uncertain-result reconciliation are core Oron behavior |
| Web, Telegram and personal-message bridges | Hermes gateway voice/channels [H5]; OpenClaw channel implementations [O6] | `telegram.ts:310-350,376-440`, `inbox-api.ts`, `inbox-telegram.ts`, `scripts/personal-inbox-bridge`; inbox transport suites | **Present for those lanes.** WhatsApp and Telegram Business review flows already exist. Broad channel parity does not |
| MCP server and host connectors | Hermes server and outbound client [H6][H16]; OpenClaw extensions [O3] | `app/mcp/route.ts:11-44`, `mcp-operations.ts:6-76`, `lib/connectors.ts`, `connector-contract.mts` | **Present.** An MCP server and host-provided connected-app tools are different from an arbitrary outbound MCP-server manager |
| Safe form filling | Hermes browser provider registry [H7]; OpenClaw browser plugin [O7] | `browser-forms.ts`, `browser-suggestions.ts`, `browser-api.ts`, `browser-companion.e2e.mjs` | **Present within its scope.** The paired companion fills inspected, reviewed fields. Third-party submission is deliberately excluded; only the owned fixture may submit. Companion installation/pairing is an owner setup step, not absent implementation |

## Confirmed gaps and narrower implementations

| ID | Feature in the upstream repositories | Oron status and source boundary | Recommendation |
| --- | --- | --- | --- |
| G01 | Automatic context compaction with continuity and identifier preservation [H8][O1] | **Missing.** Current selection and caps in `agent.ts:130-132,851-965` do not create a rolling summary. Raw history and search do exist | P1, batch B1. Add provenance-bound continuation summaries, not a second memory system |
| G02 | Richer full-text or hybrid semantic recall [H1][O2][O13] | **Partial.** `conversations.ts:294+` searches bounded lexical matches; `knowledge.ts` ranks selected evidence. No embedding/vector retrieval path found | P2, B1 follow-up. Benchmark existing recall first; add an index only for demonstrated misses |
| G03 | General persisted one-shot/recurring agent jobs with delivery and run history [H9][O15] | **Partial.** `scheduling.ts:46-111,139-209`, `followups.ts`, `service.ts:15-38` support briefs, quiet hours, follow-ups and watches. They need an external service tick. There is no general job-management product surface | P1, B2. Generalize existing delivery and lease behavior; verify the actual wakeup deployment separately |
| G04 | Configurable lifecycle/event hooks [O9] | **Partial.** Telegram inbound events and source/service ticks are implemented. No general owner-configured event-to-workflow registry was found | B2 extension. Typed event adapters and deduplication, without arbitrary hook code in the Worker |
| G05 | Portable `SKILL.md` packages, discovery, import/update/disable and rollback [H3][H10][O3] | **Missing as a package lifecycle.** Existing learned workflow artifacts are typed graphs, not interoperable instruction bundles | P1, B3. Versioned imports with a permission manifest and a reviewed diff; retain workflow evaluation gates |
| G06 | Agent-authored skill edits and scheduled skill curation [H3][H14] | **Partial.** Oron can learn and promote verified graph templates but does not curate arbitrary instruction packages. Hermes' LLM curator is opt-in, not always enabled | B3 extension. Propose changes for review; do not auto-enable new capabilities |
| G07 | General specialist-agent profiles, child sessions and delegated toolsets [H4][O4] | **Partial.** `research-subtask.ts:1-149` is a bounded public-research child; `integration-operations.ts:46` excludes private sources, writes and forms for that child | P1, B4. Extend the existing child/graph contracts to scoped read-only specialists, with parent-owned write review |
| G08 | Arbitrary outbound MCP server configuration/discovery [H6] | **Missing as a product manager.** Host connector binding and Oron's own MCP server do not provide user-managed arbitrary remote servers | P2, B5. Start with approved remote HTTP tools; map operations through the registry. Stdio belongs in a separate companion |
| G09 | Multiple generation providers and controlled failover [H11][O10] | **Missing across vendors.** `router.ts:4-19` selects configured models/tiers and costs; synthesis still calls OpenAI Responses. Integration-provider error handling is already present | P2, B7. Opt-in fallback candidates, budget checks, cooldowns and explicit private-data routing policy |
| G10 | Voice messages, transcription and optional spoken replies [H5][O11] | **Missing.** Owner-bot handling accepts text; no product STT/TTS path found. `voice-dictionary.ts` controls writing style, not audio | P2, B6. Start with Telegram voice-to-text and transcript review; add TTS separately |
| G11 | More inbound/outbound chat channels [H5][O6] | **Missing beyond current lanes.** Web, Telegram, WhatsApp and Telegram Business are not Slack, Discord, Signal or iMessage adapters | Optional. Add one channel only after a concrete user need and identity/approval design |
| G12 | General browser navigation, observation and action sequences [H7][O7] | **Partial.** Public fetching/research and reviewed form fills exist; the companion operation explicitly never navigates or submits third-party forms | Optional, B8. Begin with read-only navigation. Keep any broader action authority a separate reviewed scope |
| G13 | Terminal, filesystem and sandbox execution backends [H12][O5] | **Missing as a product tool.** `child_process` use in build/bridge tooling is not an end-user shell API | Deferred. A separate restricted worker is required; do not add arbitrary shell access to the Sites Worker |
| G14 | Paired mobile/desktop nodes, screen/camera/location capabilities and Canvas [O11] | **Missing.** Oron has a scoped browser companion and local inbox bridge, not a general device gateway or native agent client | Deferred. A separate product and deployment decision, not a dependency for the core batches |
| G15 | Operational doctor, configuration audit and privacy-controlled trace export [O12][O14] | **Partial.** `metrics.ts:1-108`, `latency.ts:1-80`, task detail, connection checks and pairing exist. No general repair/trace export system found | B0/B2 health view first. Add a correlated, redacted run timeline; external telemetry is optional |
| G16 | ACP/editor-agent interoperability [H13] | **Missing.** Oron's host connector and AG-UI transport are not an ACP server | Deferred. Useful for developer-tool embedding, with little immediate value for Oron's current owner workflow |

## Architecture and scope decisions

- Keep Oron's TypeScript/Workers control plane, typed operation registry, provenance guards and review flow. Hermes uses Python/local state and process/thread backends; OpenClaw assumes a long-lived Node Gateway and optional device processes. Neither is a drop-in dependency for the current Site.
- OpenClaw's inspected heartbeat documentation migrates legacy monitors into ordinary persisted automation jobs [O8]. Do not introduce a separate heartbeat scheduler for parity.
- Treat package instructions, model output and remote MCP tool metadata as untrusted inputs. They cannot expand Oron's authority or supply approval.
- Source inspection found MIT license files in both upstream repositories [L1][L2]. Track provenance and retain applicable notices if implementation work copies code. Package/transitive terms require their own review when an actual dependency is selected.
- The generic background worker, arbitrary device control, cross-vendor data routing and third-party form submission are separate scope decisions. This comparison does not enable them.

## Pinned primary sources

[H1]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/hermes_state_search.py#L1070-L1125
[H2]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/agent/memory_provider.py#L84-L103
[H3]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/tools/skill_manager_tool.py#L468-L506
[H4]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/agent/subagent_lifecycle.py#L48-L62
[H5]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/gateway/run_voice.py#L29-L79
[H6]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/tools/mcp_tool_discovery.py#L604-L655
[H7]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/agent/browser_registry.py#L28-L60
[H8]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/hermes_state_compression.py
[H9]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/cron/scheduler.py
[H10]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/hermes_cli/skills_hub.py#L791-L858
[H11]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/agent/agent_init_fallback.py#L11-L40
[H12]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/agent/terminal_env_registry.py#L24-L44
[H13]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/acp_adapter/server.py
[O1]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/src/agents/compaction.ts#L24-L83
[O2]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/src/gateway/server-methods/memory-search.ts#L34-L43
[O3]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/docs/tools/skills.md#L11-L15
[O4]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/src/agents/tools/sessions-spawn-tool.ts#L230-L231
[O5]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/src/node-host/exec-policy.ts#L13-L25
[O6]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/docs/channels/index.md#L9-L16
[O7]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/extensions/browser/index.ts#L9-L16
[O8]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/docs/gateway/heartbeat.md#L41-L58
[O9]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/docs/automation/hooks.md#L13-L35
[O10]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/src/agents/model-fallback-runner.ts#L137-L169
[O11]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/docs/concepts/architecture.md#L15-L21
[O12]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/src/commands/doctor.ts#L48-L85
[L1]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/LICENSE
[L2]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/LICENSE

[H14]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/agent/curator.py#L140-L148
[H16]: https://github.com/NousResearch/hermes-agent/blob/e07a672e8275d62a49e59689d9d7ef73913efc76/agent/transports/hermes_tools_mcp_server.py#L70-L145
[O13]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/docs/concepts/memory-search.md#L10-L22
[O14]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/extensions/diagnostics-otel/index.ts#L4-L10
[O15]: https://github.com/openclaw/openclaw/blob/cdeaef4fa3714f7f37026b3fb4b04ed10da4aa96/docs/automation/cron-jobs.md#L12-L39
