# Design: lifecycles, limits and verification

Updated 27 November 2026. Stable contracts are in [architecture.md](architecture.md); reasons in [decisions.md](decisions.md). Status words: **intended**, **implemented**, **verified**.

## Cloud computer executor

### Job lifecycle

```
queued -> leasing -> running -> finishing -> done | blocked | failed | cancelled | timed_out
                         \________________ teardown always runs ________________/
```

1. **Dispatch.** An owner-authenticated request or an eligible chat turn creates a job with a caller-supplied or generated idempotency key. The same owner and key return the same job. The feature gate, model setting, provider and per-owner concurrency are checked before anything is created.
2. **Lease.** The first valid `create_sandbox_vm` writes the lease record (deterministic ID per job, so a duplicate cannot insert), then calls the provider with a provider-side TTL. If creation fails part-way, any external ID already known is destroyed and the lease is marked failed.
3. **Run.** `run_computer_task` runs the inner computer loop within the action, turn, byte and time caps. Each batch of actions is policy-checked before any of it runs.
4. **Finish.** The model's final structured answer is treated as claims. Links are filtered by the allow list and then verified by the existing reader where one applies.
5. **Teardown.** In `finally`: destroy the sandbox with an independent timeout, record `released` or `cleanup_failed`. A cleanup failure keeps the lease visible with its external ID and is retried by reconciliation.
6. **Reconciliation.** On service start and on a timer, list provider sandboxes carrying Oron metadata and destroy any whose lease is unknown, terminal or past its TTL. The provider TTL removes a sandbox even if no Oron process survives.

### Limits (defaults, all enforced in code)

| Limit | Default |
|---|---|
| New leases per job | 1 |
| Concurrent jobs per owner / per executor | 1 / 2 |
| Job runtime | 5 minutes |
| Provider-side sandbox TTL | job runtime + 2 minutes |
| Teardown timeout | 20 seconds, independent of the job clock |
| Outer model turns | 8 |
| Inner computer turns per job | 40 |
| Actions per job / per batch | 120 / 12 |
| Typed text per action | 200 characters |
| Screenshot bytes per image / per job | 2 MB / 40 MB |
| Instruction length | 1,000 characters |

### Cancellation

Cancel marks the job, aborts the in-flight model request and driver call through one abort signal, and falls through to the same teardown. Cancelling a finished job is a no-op that returns the stored result.

### Failure handling

| Case | Outcome |
|---|---|
| Invalid or oversized input, unknown host | Refused before any job exists |
| Duplicate start with the same key | Same job returned, no second lease |
| Second `create_sandbox_vm` | Existing lease returned; never a second VM |
| Wrong `job_id` or `lease_id`, unknown tool, malformed arguments | Tool error to the model, counted; three in a row fail the job |
| Disallowed action (key, text, address, count) | Batch refused, observation says why |
| Sign-in, verification or payment page; pending safety check | Job ends `blocked` with the observation |
| Model or provider error, timeout | Job ends `failed` or `timed_out`; teardown runs |
| Provider create fails after an ID exists | Destroy attempted; lease `failed` |
| Teardown fails or times out | Lease `cleanup_failed`, visible on the job; reconciliation retries |
| Executor process dies | Provider TTL plus reconciliation |

### Verification matrix

| Behaviour | Intended | Implemented | Verified |
|---|---|---|---|
| Policy docs and contracts | yes | this commit | n/a |
| Contracts, registry, fixture adapter | yes | no | no |
| Task policy | yes | no | no |
| Responses loop (three function tools, built-in computer tool) | yes | no | no |
| Orchestrator (lease, caps, cancel, teardown, reconciliation) | yes | no | no |
| Second fixture adapter added with no stable edits | yes | no | no |
| Owner API and chat routing behind the gate | yes | no | no |
| Acceptance path: application to outer tool calls to computer calls to mock merchant to cleanup | yes | no | no |
| Node executor service and E2B Desktop adapter | yes | no | no |
| Human sign-in hand-off with capture and control paused | yes, future | reserved state only | no |
| Live cloud VM run | yes, only with an already provisioned credential | no | no |

A fixture run is fixture evidence. It is never counted as a real cloud VM run or a signed-in result; a missing provider, model or account credential is reported with its prerequisites.

This table is updated in the same branch as the code. A row is **verified** only with the name of the test or run that observed it.
