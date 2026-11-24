# Terra interpretation policy

## What it is
`site/lib/oron/interpretation-model.ts` is the only file that names the model reading owner input. It sends `model: "gpt-6.1-terra"` to the OpenAI Responses API (`POST https://api.openai.com/v1/responses`, `store:false`).

| Role | Caller | Entry point |
|---|---|---|
| `turn_router` | `turn-router.ts` `routeUserTurn` | every web and Telegram turn that reaches the model-first router |
| `action_classifier` | `action-preparation.ts` `classifyActionTurn` | turns with the router disabled (`MODEL_FIRST_ROUTER=false`) |
| `action_preparation` | `action-preparation.ts` `prepareActionProposal` | email, Calendar, Tasks, Notion draft fields; composition children |
| `form_field_draft` | `agent.ts` `draftForm` | Browser Companion field suggestions |
| `workflow_planner` | `workflow-planner.ts` `openAiPlanner` (via `workflow-chat.ts`) | workflow construction from the owner's request |
| `behavior_classifier` | `behavior-semantic.ts` (via `behavior-learning-store.ts`) | background classification of owner corrections |
| `form_private_evidence`, `form_public_drafter`, `form_revision`, `dining_request` | new roles added by this branch | Forms and Dining |

## Failure behaviour
There is no second model. Each call ends in one named state: `completed`, `unconfigured` (no API key), `unsupported` (invalid override, or the account answers model not found / no access), `timeout` (the deadline passed), `network_failed` (the request never got an answer), `cancelled` (the caller aborted; never retried), `rate_limited`, `failed`.
- An invalid override is reported only as the literal `invalid`, in errors and telemetry. The raw setting is never logged, because it could be a mistakenly pasted key. Telemetry model names are an allowlisted Terra name or `invalid`.
- The turn router keeps its one bounded retry (15 s per attempt, 30 s total) for timeout, network error, 408 and 5xx. The retry sends the same model.
- `classifyActionTurn` still falls back to the deterministic intent parser on any model error. That is code, not another model, and the failed call is traced.
- An invalid `OPENAI_MODEL_INTERPRETATION` throws `InterpretationModelError` (`503`, code `interpretation_unsupported`) before any request is sent. Background behaviour learning disables its classifier instead, because no owner is present to see an error.

## Telemetry
`InterpretationTrace` and the `oron.interpretation` log line hold only: role, model, state, HTTP status, attempts, duration, start time and an optional numeric revision. No prompt, owner text, form value or model output. `tests/interpretation-model.test.ts` asserts this.

## Not covered, on normal entry points
These read or act on owner text and are not routed through the policy. They are listed so nobody reads the table above as "all interpretation is Terra".
- Deterministic parsers that run before or beside the router in `agent.ts` `executeTurn` (no model): CodeGraph question detection, pasted social links, class-question and brief shortcuts, saved-source counts, tool and specialist slash commands, calendar agenda / availability parsers, `calendar-event-state.ts` continuation and cancel detection, `requestsSupportedAction`, `telegram-natural-language.ts` candidate tests, `accountability.classifyCheckinReply`. A router label can be overridden by these (`oron.integration.router_override`).
- (Resolved in review, 2026-11-24) `whatsapp-meeting-booking.ts` and `sheffield-event-workflow.ts` run an OpenAI Agents API session (`/v1/agents/sessions`). They now take `agent.model` from the same policy (`gpt-6.1-terra`, no Luna exception), with roles `whatsapp_meeting_extraction` and `email_invitation_booking`. Their tools, `environment: none`, idempotency keys, timeouts and server-side booking gates are unchanged. An invalid override returns a visible failed result and starts no session. The outbound `agent.model` is asserted statically in tests; live entitlement of Terra on the Agents API for the production account is NOT tested (no inference was run). The owner's metadata check covered `GET /v1/models/gpt-6.1-terra` only.
- `MODEL_FIRST_ROUTER=false` removes the router; the classifier and preparation calls above are still Terra.
- Turns marked `generatedPrompt` (prompts Oron writes for itself, for example scheduled runs) skip several deterministic shortcuts but use the same router.

## Separate workloads, unchanged
Synthesis and extraction keep their existing routing and caps: answer synthesis (`planRoute`: `OPENAI_MODEL_FAST` / `OPENAI_MODEL_DEFAULT` / `OPENAI_MODEL_REASONING`), the opt-in `GENERATION_FALLBACK_*` provider (answer synthesis only, in `generation-failover.ts`), workflow synthesis/extraction modules (`workflow-chat.ts` `defaultModelCall`), venue selection from public research, public research, memory extraction and selection, inbox generation and advisory, Gmail history, social link summaries, watch extraction, the Decisions API (`gpt-6-luna`, email classification), transcription.

## Production setup and verification (not changed by this branch)
1. Nothing needs to be set for the default: with `OPENAI_MODEL_INTERPRETATION` unset the model is `gpt-6.1-terra`. If it is set, it must be `gpt-6.1-terra` or a dated snapshot `gpt-6.1-terra-YYYY-MM-DD`.
2. If `OPENAI_MAX_OUTPUT_COST_USD` is set, add `"gpt-6.1-terra"` to `OPENAI_OUTPUT_RATES_JSON` (output USD per 1M tokens). Without that entry the workflow planner and behaviour classifier stay off (they fail closed on an unknown rate), and no other model is used in their place.
3. Check the account has the model: `GET https://api.openai.com/v1/models/gpt-6.1-terra` returns 200. The owner reported a 200 for the local configured account on 2026-11-24 (metadata only, no inference).
4. After deploy, send one web and one Telegram turn and confirm the `oron.interpretation` log lines show `"model":"gpt-6.1-terra","state":"completed"`, and the turn's saved `model` receipt for `intent_dispatch` names the same model.

## Published rates
From https://platform.openai.com/docs/pricing, read 2026-11-24, USD per 1M tokens:

| Model | Tier | Input | Cached input | Output |
|---|---|---|---|---|
| gpt-6.1-terra | Standard | 1.00 | 0.05 | 5.00 |
| gpt-6.1-terra | Batch / Flex | 0.50 | 0.025 | 2.50 |
| gpt-6.1-terra | Fast | 2.00 | 0.10 | 10.00 |
| gpt-6-luna (previous router model) | Standard | 0.10 | 0.01 | 0.50 |

Terra is 10 times the Luna rate for the calls moved here.

## Existing caps (unchanged)
- Router: `max_output_tokens` 700, so at most $0.0035 output per attempt at the standard rate, two attempts at most.
- Action classifier and preparation: 6000 output tokens per call (at most $0.03), preparation at most 4 model steps.
- Form field draft: 3000 output tokens.
- Workflow planner: `WORKFLOW_LIMITS.plannerMaxOutputTokens`, checked against `OPENAI_MAX_OUTPUT_COST_USD` with the configured rate before the planner is built.
- Behaviour classifier: `SEMANTIC_LIMITS.maxOutputTokens`, same check.
- `OPENAI_MAX_OUTPUT_COST_USD` + `OPENAI_OUTPUT_RATES_JSON` continue to bound answer synthesis in `selectRoute`.
