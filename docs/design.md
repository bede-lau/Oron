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
| Human sign-in hand-off with capture and control paused | yes | yes, off by default | fixtures and stand-ins only; see the hand-off matrix below |
| Live cloud VM run (real E2B sandbox, real computer-use model, real store) | yes, only with an already provisioned credential | adapter present | **no**: no E2B credential or computer model setting exists in the development environment |

A fixture run is fixture evidence. It is never counted as a real cloud VM run or a signed-in result; a missing provider, model or account credential is reported with its prerequisites.

This table is updated in the same branch as the code. A row is **verified** only with the name of the test or run that observed it.

## Cloud computer: owner sign-in hand-off (branch `codex/oron-cloud-temu-handoff`)

Status: implemented and verified with fixtures and stand-ins only. **No real E2B sandbox, stream, computer-use model, Temu page or signed-in account has been used**: no E2B credential exists in the development environment.

Off by default. It needs all of: `COMPUTER_HANDOFF=on` in the Site (adds the request to shopping searches), `COMPUTER_HANDOFF=on` with a relay address and sign-in hosts in the executor service, and a provider whose driver offers the capability for that start host. Otherwise (including a Site that asks a service that offers none) a sign-in or verification page ends the job `blocked` and the sandbox is destroyed, exactly as before.

### Contract (extension only)

- `SandboxDriver.handoff?: HumanHandoff` (optional, provider-owned):
  - `open(window, ttlMs)`: switches the sandbox to the window's rules, starts the provider's private stream and returns an `exposure` for the owner. The orchestrator has already withdrawn the driver from the model.
  - `close()`: ends the stream, restores the read-only rules and proves them again. A failure fails the hand-off and the sandbox is destroyed.
  - `project()`: a structured reading of the current product page, taken inside the sandbox: address, title, selected options, payable price, crossed-out price, stock, delivery, and basket total and minimum when shown. Never a screenshot, cookie, storage value or page text.
- `SandboxProvider.verifyDestroyed?(externalId)`: provider evidence that the sandbox no longer exists, recorded on the lease as `destroyVerified` and shown as `cleanup.verified`.
- `JobStatus` gains `awaiting_owner`; `JobInput.handoff`, `ComputerJob.handoff` and `JobResult.projection` are optional additions.
- `site/lib/oron/computer/handoff.ts` owns the owner's marks, their order, expiry and the reading's acceptance rules.

### Lifecycle

```
model run -> stop at sign-in or verification, job asked for a hand-off, driver offers it
  -> job `awaiting_owner`, lease.control = 'human'; no model call, screenshot or action from here on in this job
  -> owner: handoff-open (once)      -> exposure returned in that one response only; sign-in window timer starts
  -> owner: handoff-resume           -> close(): stream off, read-only rules restored and proven -> project()
  -> reading on the job as an unverified reading
  -> owner: handoff-read             -> Shopping's own reader judges it (the same path as "Read this shop page")
  -> owner: handoff-checkout (once)  -> a second window in the same sandbox, for the owner alone
  -> owner: handoff-release, or any window or the total deadline -> teardown in finally -> verifyDestroyed
```

Limits (defaults): 5 minutes to open the window, 10 minutes signed-in window, 10 minutes checkout window, 25 minutes in total; the provider TTL is extended by that total only for a job that asked. Cancel, a failed open, a failed restore, a failed reading and every expiry destroy the sandbox. Marks from another owner answer "not found"; marks out of order are refused and change nothing; a repeated resume returns the same reading.

### Reading rules

- Accepted only on the job's own origin, on a page that is not a sign-in, basket, checkout or payment address.
- The price must be one amount in a strict money format. The provider reads it from the store profile's own price slot (the same profiles the Browser Companion uses), outside instalment, delivery, related-item and offer sections, ignoring hidden and crossed-out amounts. More than one remaining amount, or a disagreement with single-offer structured data, yields no price and the reading is rejected. A host with no profile is read from single-offer structured data only.
- Text containing an email address, a long digit run, a greeting, a recipient or a postcode is dropped. Unknown fields never pass through.
- The reading is labelled unverified in the panel until Shopping has read it.

### E2B specifics (locked SDK 2.5.0; stand-in tests only)

- Public ingress stays off (`allowPublicTraffic: false` at creation). `updateNetwork` on a running sandbox replaces outbound rules only and has no ingress field, so it cannot change that.
- The desktop stream is noVNC on the sandbox's web port. With ingress private it answers only requests carrying the sandbox's traffic access token as a header, which a browser tab cannot send. `computer-executor/stream-relay.ts` relays it: a single-use ticket becomes an `HttpOnly`, `SameSite=Strict` cookie; the relay serves its own page, which receives the stream password in the page body (never in an address, redirect or history); only noVNC's script files and its one socket are relayed; the socket needs the relay's own `Origin`; upstream redirects are refused; the token is added server-side. Nothing is logged.
- **Unverified assumptions about real E2B**: that the sandbox object exposes `trafficAccessToken` when ingress is private, that the header name is `e2b-traffic-access-token`, that the template serves noVNC's `/core/rfb.js` and `/websockify`, and that `updateNetwork` takes effect for an already running browser. If any is false the capability is not offered or `open` fails, and the sandbox is destroyed.
- Window rules: the browser gate switches between three rule sets (read-only, sign-in, checkout) and the VM network is widened to the same hosts, in that order, and narrowed in the reverse order.

### Verification matrix (hand-off)

| Behaviour | Implemented | Verified |
|---|---|---|
| Owner marks, fencing, order, repeats, expiry, cancel, failures, one sandbox per job | yes | offline, fixture provider (`site/tests/computer-handoff.test.ts`) |
| No screenshot, action or model request after the stop; signed-in price never in a model request | yes | offline, fixture event log and recorded model requests |
| Reading acceptance rules | yes | offline |
| Deletion evidence, visible when the provider still lists the sandbox | yes | offline, fixture; E2B against an SDK stand-in |
| E2B capability: order of gate, network, stream and relay calls; fail closed without configuration or token | yes | SDK stand-in only (`site/tests/computer-e2b-handoff.test.ts`) |
| Stream relay access rules | yes | local stand-in upstream; not against a real E2B stream or a real noVNC |
| Gate rule sets and switching; projection with the Temu profile | yes | real local Chromium with a local HTTPS stand-in shop (`site/tests/computer-handoff-gate.e2e.mjs`); not Temu |
| Panel: failure, spinner, click-through link, single use, reading, Shopping check, checkout window, release, confirmed removal | yes | real Chromium, local app and D1, fixture executor and a loopback stand-in window (`site/tests/computer-handoff-panel.e2e.mjs`) |
| Real E2B sandbox, real stream, real model, real Temu sign-in, price and checkout window | adapter and relay present | **no**: needs the owner's E2B key and a run on the owner's machine |

### Local acceptance (owner's machine)

1. `cd computer-executor && npm ci`. Copy `local.env.example` to `~/.oron/executor.env`, `chmod 600` it and fill it in. The file stays on that machine.
2. `npm run check:local` (shows which settings are present, never their values), then `npm run start:local`. The service and the relay listen on 127.0.0.1 only.
3. In `site/.dev.vars`: `COMPUTER_EXECUTOR=on`, `COMPUTER_HANDOFF=on`, `COMPUTER_EXECUTOR_URL=http://127.0.0.1:8787`, the same `COMPUTER_EXECUTOR_SECRET`, `SITE_ORIGIN=http://127.0.0.1:5173`; then `npm run dev`.
4. Ask in chat for a cloud computer search on Temu, then use the Shopping panel: get the window, sign in yourself, open the item, resume, check in Shopping, optionally the checkout window, release.
5. `npm run verify:teardown` asks E2B directly which tagged sandboxes remain (exit 0 when none; `-- --kill` removes leftovers).

Boundary: Oron never signs in, solves a verification, pays or orders. E2B bills sandbox time and OpenAI bills model calls on the owner's accounts. An order is placed only if the owner places it in the checkout window.
