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

## Forms (Phase 3)

- The public role receives only origin+path of the page, the field schema and public notes. Query strings and fragments are dropped because they can carry private invite tokens. It never receives owner evidence or private answers.
- The exchange between roles is one round, at most 6 questions, and carries only inspected field ids plus an enum. No free text crosses from the public role to the private role.
- A private value is accepted only when its quote exists verbatim in the named evidence and contains the value. A public draft can never fill an identity-style field.
- Sensitive controls and consent boxes are classified in code and never sent to a model. Oron fills a consent box only when the owner set it in review.
- A reply that is not a plain yes or no goes to `form_revision`, which may only return edits. A model "approve" is not trusted, so "yes, and change X" becomes an edit and the owner approves the revision they actually saw.
- In Telegram the owner answers by replying to the draft message. That message is bound to review, revision, chat and user, so an answer to an older draft is refused as stale before any model reads it. Private values drawn from saved info are masked in Telegram and shown in full on web.
- Automatic submission stays limited to the owned fixture, enforced twice (review policy and the existing grant check). All other forms, including Luma, end with the owner's own final click.
- Luma: no forced sign-in. The form is used as inspected in the owner's browser; a login handoff is raised only when the page shows a login wall and no form.

### Forms review corrections (after c3451cc)

- Supersedes the earlier consent rule: Oron never fills a terms or consent box, even when the owner asks in review. The owner ticks it on the page.
- Supersedes the earlier Telegram approval rule: a masked Telegram view cannot authorize hidden values. Approval of a draft with masked values happens only in the signed-in web review, which shows exact values and evidence. Telegram can still edit, decline, and approve drafts whose every value it showed in full.
- Authorization is fenced at use, not only at creation: a grant is valid only while its review is approved at the same revision and names it. This makes an orphaned or outdated grant unusable without relying on cleanup.
- The pasted address is compared exactly (fragment ignored) with the newest fresh inspection. An older matching inspection behind a newer one for another page is refused.
- Structured edits and yes/no are accepted only on the owner-authenticated web route; other callers go through the `form_revision` role or plain yes/no.

### External form handoff and public search consent (after ab1de6b)

- Supersedes "external forms require the owner's final click": the filled tab cannot send anything, by design, and the guard is not released for external pages. The owner finishes by manual entry in a fresh tab with copy-ready reviewed values. A release path for external pages was not added because it would let a page script send the filled values the moment the block lifts.
- Supersedes "public role receives origin/path": without owner approval of the exact address, no public search runs and the public role sees only the origin. A path can be a private invite code.
- Dining venue and area come from a model, so they reach public search only after positive validation (plain name, written by the owner) or explicit owner approval of the exact text.

## Dining: one current revision per workflow (replaces per-message state)

Telegram dining state was stored per message, which left an older proposal approvable after an edit. The authority is now one record per owner and workflow with a current revision. Messages are pointers. Supersede happens by compare-and-swap before any external work or new message, and the claim happens on that record before the venue is contacted. An outcome that cannot be confirmed is reported as unconfirmed and reconciled by read-back only.

## Dining: read-only availability, no booking driver

The paired browser may read table times from the venue's own page. A reading counts only for the validated official origin, when fresh, and when day, party size and (if shown) branch match exactly. Booking through the browser stays unavailable until a driver is verified against a specific venue site; until then every real request ends in an owner handoff. OpenTable and Google reservation APIs remain unused (partner-only).

## Forms: evidence is guarded before the private role

Connected document text is passed through the shared credential guard and cut to form-relevant passages inside `draftFormWithTwoRoles`, so every caller gets it. The public role and public search still receive no evidence.

## Forms: a page Oron cannot finish is blocked, not drafted for approval

A login, captcha, payment, one-time code or required control Oron cannot fill is recorded by the companion as a blocker on the inspection. The server, not the companion, is the authority: approval is refused with 409 before any grant exists, and the review stays pending and editable. Alternative rejected: filling the fields Oron can and leaving the rest, because an approved partial fill on a payment or login page reads as consent to proceed. `required` is kept on every field so a required phone field cannot be presented as optional.

## Dining: brand and branch are separate facts

The official site is identified by the venue's brand alone; the area only selects which page of that site is offered. A host must be the brand at its registrable name, so a brand in a subdomain, a path, or with extra words on another domain is not accepted. When no page names the requested branch, only site-wide booking pages are offered and another branch's page never is. Availability still needs a fresh reading from that origin that names the exact branch, day and party. No booking driver exists and none was added, because no owner-authorized sandbox on a venue site is available.
