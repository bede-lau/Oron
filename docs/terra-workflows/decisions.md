# Terra workflows: decisions

Scope: Oron's Calendar/Tasks, Forms and Dining workflows, with user-input interpretation on GPT-6.1 Terra (`gpt-6.1-terra`, OpenAI Responses API) as authorized by the owner in the task brief. This is Oron's runtime text-interpretation model and is independent of the agent that builds the change.

## Standing constraints
- Base: `origin/main` f460e46fe2bac002c1c16e4e6ac5f4c13038d4cc. One branch, `codex/terra-calendar-forms-dining`. Draft PR only.
- No production credentials or data, no live customer writes, no real bookings or form submissions, no production settings change, no deploy or publish, no live messages.
- AGENTS.md says to preserve production model routing unless the owner authorizes a change. The brief authorizes Terra for interpretation roles only; other routing stays as it is.
- Deterministic safety gates stay in code and are not delegated to the model.

## Trace of main f460e46 (read before any source edit)

Model call sites that interpret owner input (all direct `fetch('https://api.openai.com/v1/responses')`):
- `site/lib/oron/turn-router.ts` `routeUserTurn`: `env.OPENAI_MODEL_FAST||'gpt-6-luna'`. First step of every web and Telegram turn (Telegram reaches it through `executeTurn` -> `ask()` in `agent.ts`). One bounded retry, 15 s per attempt, 30 s total.
- `site/lib/oron/action-preparation.ts` `classifyActionTurn` and `prepareActionProposal` via `callModel(model, body)`: caller passes `actionModel=runtime().OPENAI_MODEL_FAST||'gpt-6-luna'` (`agent.ts` ~1063); `classifyActionTurn` swallows every model error and returns the deterministic intent.
- `site/lib/oron/agent.ts` `draftForm` (~1928): `OPENAI_MODEL_DEFAULT||'gpt-6-sol'`, used by `browser-api.ts` `suggest` through `browser-suggestions.ts`.
- `agent.ts` ~657: failed-dispatch receipt hard-codes `OPENAI_MODEL_FAST||'gpt-6-luna'`.
Each site has its own `||'gpt-6-...'` literal, so a missing or mistyped setting silently selects another model. There is no shared configuration.

Added after the owner's audit note (2026-11-24): `workflow-chat.ts` -> `workflow-planner.ts` `openAiPlanner` (was `OPENAI_MODEL_DEFAULT||'gpt-6-sol'`) and `behavior-semantic.ts` `openAiSemanticClassifier` (was `OPENAI_MODEL_FAST||'gpt-6-luna'`) also interpret owner text and are moved to the policy. Remaining exceptions on normal entry points are listed in terra-policy.md, not hidden.

Not interpretation of owner input, left on their current routing: answer synthesis (`planRoute`), venue selection from public research (`calendar-venue.ts`), memory extraction/selection, inbox generation, Gmail history, workflow planner, public research, transcription, WhatsApp and Sheffield agent sessions.

Existing pieces to reuse:
- Reviewed actions: `action-types.ts` (`CalendarAction` with `colorId`, `TaskAction` title/notes/due), `actions.ts`, `actions-store.ts`, `action-providers.ts`. No conferenceData / Meet support exists.
- Calendar parsing and state: `calendar-event-state.ts`, `calendar-booking.ts`, `calendar-task.ts`, `calendar-colors.ts` (11 Google event colours and aliases), `calendar-venue.ts`.
- Browser Companion: `site/browser-companion/` (MV3), `browser-forms.ts` (pairing, inspect, approve, claim, receipt, fixtureSubmit, propose), `browser-api.ts`, `browser-suggestions.ts`, fixture page `/browser-fixture` with `browser.form.submit_owned` limited to it. Grants bind device generation, tab, navigation, schema hash, field hash, privacy revision and a 5 minute expiry. e2e: `tests/browser-companion.e2e.mjs`.
- HTTP form pilot: `forms.ts` (`/api/forms/pilot`), `policy.ts` (`normalizeDraft`, sensitive label rejection, `classifyAction` rejects "fill ... form ... submit").
- Cost caps: `OPENAI_OUTPUT_RATES_JSON` and `OPENAI_MAX_OUTPUT_COST_USD` read in `agent.ts` `selectRoute`, `workflow-chat.ts`, `inbox-generation.ts`, `behavior-learning-store.ts`.

## Architecture
To be recorded per phase as it is decided, before the code that implements it.

### Phase 1 plan
- New `site/lib/oron/interpretation-model.ts` is the only place that names the interpretation model. Default `gpt-6.1-terra`; optional override `OPENAI_MODEL_INTERPRETATION`. It never falls back to `OPENAI_MODEL_FAST` / `OPENAI_MODEL_DEFAULT`.
- Every interpretation role (router, action classifier, action preparation, form drafter roles, dining interpreter) asks this module for the model and sends through one helper that records role, model, status (completed / unsupported / timeout / failed) in a trace.
- Decision (revised after review of 9cd84fe): the two Agents API sessions (`whatsapp-meeting-booking.ts`, `sheffield-event-workflow.ts`) use the same policy model. OpenAI's Agents sessions guide uses `agent.model: gpt-6.1-terra`. Scopes and controls unchanged. Live entitlement on `/v1/agents/sessions` is untested.
- Decision: an invalid override is logged as the literal `invalid` only; `safeModelName` allowlists every traced model name.
- Decision: `timeout`, `network_failed` and `cancelled` are separate states. The caller's abort signal wins over a deadline; a cancelled call is never retried.
- Decision (Dining): OpenTable's APIs need approved partner access and Google's end-to-end dining is a merchant partner integration, so neither is called. Dining uses the venue's own website through the owner's authorized Browser Companion, or an owner handoff. No unofficial APIs.
- Decision (Calendar): Meet is requested with `conferenceDataVersion=1` and a `createRequest.requestId` derived from the execution id, so a retry or reconcile cannot create a second conference. A pending conference is only re-read (bounded, 4 reads); still pending is reported as unknown, not created. Only a `hangoutsMeet` conference with a `https://meet.google.com/xxx-xxxx-xxx` URL counts.
- Decision (Calendar): an explicit "no title" is stored as `noTitle` and sent with no `summary`; a title that was never mentioned is still asked for. Blank location/description are omitted from the request and verified blank on read-back.
- Decision (Tasks): a Task request that explicitly asks for a location, colour, Meet link, start/end time or guests gets one question offering a Calendar event or the detail in notes. Nothing is dropped silently.
- Decision: telemetry is role, model, state, HTTP status, attempts, timing, optional numeric revision. Nothing else.
- A provider "model not found / unsupported" answer or a timeout surfaces as a named state. Deterministic gates (approval, credential guards, sensitive labels, cancel detection) keep running in code regardless of the model.

## Alternatives considered
None yet.

## API and source links
None yet. Each provider behaviour relied on (Google Calendar conferenceData, Google Tasks fields, OpenAI Responses API, model rates) gets its documentation link here when it is read.

## Consent and limitations
None yet.

## Known defects
None yet.

## Verification gaps
- Nothing has been run yet.
- Whether a securely scoped test credential exists for live Terra runs is not yet established.
