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
| Actions per job / per batch | 120 / 8 |
| Model request / response size | capped in the client |
| Stored jobs / retention of finished jobs | 200 / 24 hours (in memory, single instance) |
| Leads sent to Shopping per job | 4 |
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
| Disallowed action (typing, key, drag, non-link click, off-origin or sensitive link, count) | Batch refused, observation says why |
| Page guard missing or failing | Job fails closed with no action and no screenshot |
| Same key, different task | Refused (409) |
| Job store full of unfinished jobs | New job refused (429) |
| Sign-in, verification or payment page; pending safety check | Job ends `blocked` with the observation |
| Model or provider error, timeout | Job ends `failed` or `timed_out`; teardown runs |
| Provider create fails after an ID exists | Destroy attempted; lease `failed` |
| Teardown fails or times out | Lease `cleanup_failed`, visible on the job; reconciliation retries |
| Executor process dies | Provider TTL plus reconciliation |

### Verification matrix

| Behaviour | Intended | Implemented | Verified |
|---|---|---|---|
| Contracts, registry, fixture adapter | yes | yes | offline tests |
| Task policy (read-only actions, exact origin, link and redirect checks) | yes | yes | offline tests, including hostile link, redirect, add and payment controls |
| Responses loop (three strict function tools, built-in computer tool) | yes | yes | offline against a scripted OpenAI-shaped endpoint; not against the real API |
| Orchestrator (lease, caps, cancel, teardown, reconciliation) | yes | yes | offline tests |
| Second fixture adapter added with no stable edits | yes | yes | offline test |
| Owner API (`/api/computer`: status, start, jobs, job, cancel, verify) and chat routing behind the gate | yes | yes | offline tests; ordinary chat and Shopping unchanged when off |
| Shopping panel: status, results, cancel, opened leads sent to Shopping link verification | yes | yes | real Chromium against the local app, local D1 and simulated shop, with a fixture executor service (`tests/computer-panel.e2e.mjs`): chat start, unverified leads, Shopping reads the opened page itself, cancel. Fixture evidence only |
| Acceptance path: application to outer tool calls to computer calls to mock merchant to cleanup | yes | yes | offline test |
| Node executor service (signed requests, bounded single-instance store) | yes | yes | offline tests; starts and refuses without configuration |
| E2B Desktop adapter (no public ingress, outbound limited to the job's hosts) | yes | yes | against an SDK stand-in only; the locked SDK exports the calls used |
| VM browser gate and page inspector | yes | yes | real local Chromium with a local HTTPS shop: readiness with no request sent, writes and other sites blocked, asset host honoured, hit test |
| Human sign-in hand-off with capture and control paused | yes, future | reserved state only | no |
| Live cloud VM run (real E2B sandbox, real computer-use model, real store) | yes, only with an already provisioned credential | adapter present | **no**: no E2B credential or computer model setting exists in the development environment |

A fixture run is fixture evidence. It is never counted as a real cloud VM run or a signed-in result; a missing provider, model or account credential is reported with its prerequisites.

This table is updated in the same branch as the code. A row is **verified** only with the name of the test or run that observed it.

## Cloud computer: owner sign-in hand-off (intended; branch `codex/oron-cloud-temu-handoff`)

Status: design checkpoint. Nothing in this section is implemented or verified until the matrix below says so.

Off by default (`COMPUTER_HANDOFF=on` in the executor service and a provider that offers the capability). Unsupported providers and jobs without the flag keep today's behaviour: a sign-in or verification page ends the job `blocked` and the sandbox is destroyed.

### Contract (extension only; existing contracts unchanged)

- `SandboxDriver.handoff?: HumanHandoff` (optional capability, provider-owned):
  - `open(scope, signal)`: stops nothing itself; the orchestrator has already stopped model, screenshots and control. Widens the sandbox network to `scope.hosts` (store, its public assets, the sign-in hosts needed only during the window), starts the provider's private stream and returns an `exposure` for the owner.
  - `close(signal)`: stops the stream, restores the tested read-only network rules and re-verifies the browser gate. A failure here fails the hand-off.
  - `project(signal)`: a strict structured projection read inside the sandbox from the current product page: address, title, selected variant, payable price and currency, stock, delivery, and (only when visible without personal information) basket total and minimum. Never a screenshot, cookie, storage value, account name or address.
- `SandboxProvider.verifyDestroyed?(externalId, signal)`: provider evidence that the sandbox no longer exists, recorded on the lease as `destroyVerified`.
- `HandoffPolicy` (per provider id, in configuration): store hosts, asset hosts, sign-in hosts, window lengths.

### Lifecycle

```
model run -> blocker login|challenge, job flagged for hand-off, driver has the capability
  -> job `awaiting_owner`, lease.control = 'human', no model call / screenshot / action from here on, ever
  -> owner: handoff/open   (single use)  -> exposure returned to that authenticated owner only; window timer starts
  -> owner: handoff/resume               -> close(): stream off, read-only rules restored and verified -> project()
  -> job holds the projection; Shopping reads it through its ordinary evidence rules (unverified until then)
  -> owner: handoff/checkout (optional, single use) -> a second window in the same sandbox for the owner alone
  -> owner: handoff/release, or window / job deadline -> teardown in finally -> verifyDestroyed
```

- The job deadline stays hard: runtime + hand-off allowance; the provider TTL covers it plus the grace. Expiry, cancel, a failed `open`/`close`/`project`, or a second `open` all end in teardown.
- Owner fencing: every hand-off call is checked against the job's owner; another owner sees "not found".
- Repeated marks are idempotent where safe (`resume` twice returns the same projection) and refused otherwise (a second `open`).
- After the owner has had the sandbox, control never returns to the model in that job, so no authenticated page can be captured or sent to OpenAI.
- The exposure (stream address and its secrets) is returned once in the response to the owner; it is not stored on the job, not logged and never sent to a model.
- No second VM: the hand-off uses the job's single lease.

### E2B specifics (from the locked SDK 2.5.0; not run live)

- The desktop stream is noVNC on the sandbox's web address with a password. With `allowPublicTraffic: false` that address needs E2B's traffic access token as a request header, which a browser tab cannot send. The executor service therefore relays that one stream to the owner under a short-lived single-use ticket and adds the token server-side. Public ingress stays off.
- `Sandbox.updateNetwork` replaces egress rules on a running sandbox, used to widen for sign-in and to restore read-only rules.

### Checkpoint (work in progress, review of e183b92)

Done and committed: contracts, `handoff.ts`, orchestrator hold, fixture capability, service marks, E2B capability, `stream-relay.ts`, Site API marks, Shopping read, panel controls. Tests: `computer-handoff.test.ts` (7), `computer-e2b-handoff.test.ts` (3).

Open, in order:
1. `vm-files.ts` PROJECT: replace the first non-struck `[class*=price]` pick with the merchant's own slots (`browser-companion/shopping.mjs` MERCHANTS temu profile) or the selected offer's price; exclude instalment, related, delivery and upsell sections; return no price when more than one payable amount remains. Real Chromium fixture in `computer-vm-gate.e2e.mjs` (lower finance price earlier in DOM, selected variant), plus `gatemode` switching.
2. `stream-relay.ts`: no stream password in the 303 `location`, any address or history (serve a fixed entry page that hands the password to noVNC without a URL); allow only the fixed noVNC paths; require the relay's own `Origin` on the WebSocket; refuse upstream redirects; tests.
3. `e2b-provider.ts`: keep public ingress off across `updateNetwork` (check what the locked SDK update accepts; assert in the stand-in).
4. Run tsc and eslint (last run not read), site-api test for the hand-off marks and `handoff-read`.
5. Operator launch: `computer-executor/` script reading a private env file, loopback only, no-charge boundary, independent E2B teardown check. Suggested model `gpt-6.1-terra` (unverified; setting only).
6. Docs: architecture contract, design matrix (intended / implemented / verified), decisions entry, README, AGENTS hand-off rule. Then full checks, push, PR.
7. Panel (review of 55f08da): no `window.open` after an awaited call. The authorised response puts a short-lived "Open private window" link in component state only (no storage, cleared on use or expiry, `rel="noopener noreferrer"`). Real Chromium test: spinner, failure, fixture no-charge checkout reached in the window, release, confirmed fixture VM deletion.
8. Finding: SDK 2.5.0 `updateNetwork` replaces egress rules only and has no ingress field, so `allowPublicTraffic: false` from creation cannot be restated there; state this in docs and assert the update body carries egress only.
