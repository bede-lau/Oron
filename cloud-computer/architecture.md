# Cloud computer executor

Oron can delegate an approved, complex computer task to a host-owned executor. The host calls the OpenAI API. A sandbox provider supplies a fresh desktop, and the provider's SDK executes computer actions in that desktop. The host owns verification and cleanup.

| Component | Responsibility | Extension seam |
| --- | --- | --- |
| Executor | Create one lease, run one task, collect evidence, release the lease | Inject a sandbox provider and a computer task runner |
| Desktop provider | Provision a bounded desktop, execute input and obtain screenshots | Implement the lease contract and pair it with a compatible task runner |
| OpenAI task runner | Run the OpenAI computer tool and collect bounded evidence | Use a Responses driver for a controlled desktop or subscribe to the hosted Agents API activity stream |
| Smoke fixture | Provide an observable result that can be read inside the guest | Supply a different fixture and verifier at composition |

The microVM adapter uses E2B Desktop. The executor holds the OpenAI and E2B keys. The guest receives the fixture and GUI actions. It has no access to the Mac, browser profile, repository, agent credentials, or production data. The fixture runs with external network access disabled. The same executor also supports an OpenAI-hosted desktop with a public read-only fixture and an exact-origin approval guard. That provider acknowledges session deletion and performs physical cleanup separately.

`smoke.mjs` is the composition root. A new provider registers its credentials, lease adapter, compatible runner and fixture here. The lifecycle in `executor.mjs` remains the same. The production app has no route to this prototype.

One trial provisions one desktop. The E2B trial has a two-minute provider lease, a ninety-second client deadline, eight model calls, and twelve GUI actions. The hosted trial has a ninety-second client deadline and a five-cent per-session provider spending limit. No production concurrency, availability or latency targets have been qualified.

- [OpenAI Responses computer tool](https://developers.openai.com/api/docs/guides/tools-computer-use)
- [OpenAI-hosted desktop](https://developers.openai.com/api/docs/guides/agents-api/tools/computer-use)
- [E2B Desktop SDK](https://github.com/e2b-dev/desktop)
