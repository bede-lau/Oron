# Terra workflows: decisions

Scope: Oron's Calendar/Tasks, Forms and Dining workflows, with user-input interpretation on GPT-6.1 Terra (`gpt-6.1-terra`, OpenAI Responses API) as authorized by the owner in the task brief. This is Oron's runtime text-interpretation model and is independent of the agent that builds the change.

## Standing constraints
- Base: `origin/main` f460e46fe2bac002c1c16e4e6ac5f4c13038d4cc. One branch, `codex/terra-calendar-forms-dining`. Draft PR only.
- No production credentials or data, no live customer writes, no real bookings or form submissions, no production settings change, no deploy or publish, no live messages.
- AGENTS.md says to preserve production model routing unless the owner authorizes a change. The brief authorizes Terra for interpretation roles only; other routing stays as it is.
- Deterministic safety gates stay in code and are not delegated to the model.

## Architecture
To be recorded per phase as it is decided, before the code that implements it.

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
