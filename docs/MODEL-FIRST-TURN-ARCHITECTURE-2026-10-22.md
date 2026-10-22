# Model-first turn routing — 22 October 2026

## Workflow before the shift

```mermaid
flowchart TD
  A[Telegram or web message] --> B[Validate and load conversation]
  B --> C{Deterministic intent shortcuts}
  C -->|Calendar availability, agenda, booking, update| D[Date, time, title and intent parsers]
  D --> E[Calendar read or approval-gated draft]
  E --> F[Template reply]
  C -->|Other turns| G[Heuristic source and web routing]
  G --> H[Optional model action classifier or action proposal]
  H --> I[Connector reads and retrieval]
  I --> J[Model synthesis and structured reply]
  J --> K[Evidence checks and guarded save]
```

Calendar shortcuts could answer from deterministic parsing before a model saw the message. Other turns used a mix of keyword routing, model action classification, retrieval and synthesis.

## Workflow after the shift

```mermaid
flowchart TD
  A[Telegram or web message] --> B[Validate and load this conversation]
  B --> C[Model receives current message plus bounded turn context]
  C --> D[Responses API requires one typed function call]
  D --> E{Model-selected capability}
  E -->|reply_directly| F[Short social reply]
  E -->|personal sources| G[Only the selected providers are read]
  E -->|public web| H[Bounded public research]
  E -->|calendar availability or agenda| I[Live Calendar read]
  E -->|calendar booking| J[Typed booking details, validated and checked]
  E -->|external action| K[Prepare exact reviewable draft]
  E -->|status or cancel| L[Read or cancel a pending draft]
  G --> M[Model synthesizes verified evidence]
  H --> M
  I --> N[Concise reply with exact outcome]
  J --> O[Fresh availability check, then draft only]
  K --> P[Destination and payload checks]
  O --> Q[Explicit owner approval gate]
  P --> Q
  M --> R[Known-source citation and guarded save]
  Q --> S[Execute once only after approval; verify provider receipt]
```

Natural-language turns now call `routeUserTurn` before any request parser or connector. It uses Responses API function calling with `tool_choice: required` and `parallel_tool_calls: false`; each turn selects one capability. Personal-source requests carry a provider list, which the dispatcher enforces. If public search is unavailable or a source scope is selected, the public-search function is not offered to the model.

The selected function is a plan, not an authorization. Calendar parsers and connector validators remain inside the selected tool implementation to validate dates, time zones, payloads, source scopes and provider state. Writes still stop at the review card until the owner explicitly approves them. Telegram pairing, `/start`, review buttons and approval callbacks are protocol/control paths; they retain their deterministic authentication and approval behavior.

Calendar clarification turns resolve continuation against the raw current message while the model receives the saved pending action as context. A time-only reply is applied only when the model returns a valid typed `endTime`; if it omits one, Oron keeps the original title/start and asks again rather than parsing the user's text as a fallback.

The production model configuration is `OPENAI_MODEL_FAST=gpt-6-luna` and `OPENAI_MODEL_DEFAULT=gpt-6-sol`. `MODEL_FIRST_ROUTER` defaults to enabled unless explicitly set to `false`. The router uses the configured fast model, and turns that need a synthesized evidence answer can make a second Responses API call using the existing fast/default route. Simple greetings, typed follow-ups and approval-gated draft preparation can finish on the selected tool path without a synthesis call. This change does not request the OpenAI Fast service tier or alter existing pricing settings.

This is a model-first capability router with guarded executors: the model makes the first tool choice on each human chat turn, then Oron executes that capability. The current contract selects one capability per turn; it is not an iterative multi-tool agent loop that makes additional model decisions after each connector result. Calendar parsing, source scoping, validation and write approval remain deterministic safeguards inside selected capabilities.

Tests set `MODEL_FIRST_ROUTER=false` only in legacy pipeline fixtures so they can continue testing the old branches in isolation. Production behavior defaults to model-first unless that explicit rollback variable is set.
