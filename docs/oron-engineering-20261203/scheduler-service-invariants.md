# Scheduler service progression invariants

The scheduler service has two lanes. The primary lane wakes the Site scheduler and the optional topic lane wakes student topic watches. The Site decides which application jobs and notifications are due. This model covers the local wake loop and its reporting within one service instance. It assumes a valid positive cadence, one successful `start()`, normal timer progression, a transport that honors abort, and successful local persistence for the primary lane. Statements about automatic deadlines also assume no out-of-band `tickOnce()` calls while a timer is armed. [Scheduler service source](../../scheduler-service/index.mjs) · [Deployment contract](../../scheduler-service/README.md)

| Invariant | Reasoning and observed scope |
| --- | --- |
| An automatic lane advances after the previous wake settles | It starts with one timer at the configured cadence. The timer invokes a wake and waits for its promise before scheduling a successor. Repeated calls in that lane share the active promise, so one instance has at most one outstanding request per lane. When the wake settles, the next timeout starts with the resulting policy delay. Processing and local persistence time therefore add to the elapsed time between dispatches. |
| The two lanes can progress independently | Each owns its wake promise, timer, backoff and completion counters. Each callback re-arms only its own timer. Holding the primary fixture response at 15 seconds allowed the topic lane to dispatch at 30 seconds. The next primary and topic wakes then occurred at independently calculated 78 and 90 seconds. Equal due times have no cross-lane ordering guarantee. |
| A cooperative request aborts at the lane deadline | The abort timer is created before the fetch and cleared on settlement. A fetch that honors the signal is interrupted at the configured deadline, which is 120 seconds for ordinary wakes and 30 seconds for student-topic wakes. The exact request-phase deadlines and the reported deadline category were verified with two independently waiting fake responses. A fetch implementation that ignores the signal can hold the promise beyond the deadline. |
| Retry hints are bounded and ordinary failures never accelerate the base cadence | Let `I` be the configured interval, `C` the ten-minute retry cap and `B` the previous failure delay or `I` on the first failure. With no hint, a failure uses `max(I, min(C, 2B))`. For `I ≤ C`, repeated unhinted failures grow nondecreasingly to `C`. For `I > C`, the next delay is `I`. A supported `Retry-After` delay `h` is capped before it reaches the scheduler. The scheduler uses `max(I, h)` when a hint applies. The primary lane can also receive an explicit bounded hint from its JSON response. Healthy unhinted responses reset the lane to `I`. |
| Health reflects processed results and configured policy | Pending responses leave previous counters and statuses in place. A completed ordinary wake increments its count once and stores its dispatch timestamp. Successful, duplicate, degraded, and failed states retain distinct outcome labels for their normal inputs. A degraded accepted wake clears consecutive transport failures, while retaining a retry hint when present. The topic counters are per-process and independent of the primary state file. The health delay fields report the policy used when arming the next timer. |
| Shutdown stops timer-driven progression | `stop()` clears both armed timers and waits for any active wakes. The recursive timer helpers check the stopped flag before arming another timer. The fake-clock trace advanced past both would-be successor times after shutdown and saw no further dispatch. |

The capped HTTP-date parser accepts the canonical HTTP date form on HTTP 429 and 503, clamps a future delta to the cap, and ignores a past date. That delta is measured from dispatch. Countdown starts after the response and local processing, so an absolute-date hint can produce a later wake than its target. This is a delay policy, with no guarantee of an exact absolute dispatch time. The cap applies to the retry component and the configured cadence still determines the lower bound. [Runnable bounded checks](../../scheduler-service/tests/scheduler-invariants.test.mjs)

## Verified long-interval correction

Before this change, a valid one-hour schedule receiving an unhinted HTTP 503 re-armed both lanes after ten minutes. The same fake-clock test failed at that premature dispatch on the pinned source, then passed after both lanes applied the configured interval as the floor. At the corrected two-hour mark, each lane woke exactly once. Numeric and HTTP-date hint caps and the usual short-interval progression pass in the same suite.

## Limits of the existing public health contract

The deployable exposes `GET /healthz`, and its production wake path uses the automatic timers. The README does not promise that programmatic manual wakes re-arm an existing timer, or that `nextDelayMs` is a live countdown. In a fixture, a manual primary wake at elapsed second 1 received a 120-second retry hint. Health then reported 120 seconds, but the automatic timer already armed at startup still fired at elapsed second 15. A distinct `nextWakeAt` could describe actual timer state while preserving the policy fields. If manual wakes were to alter autonomous schedules, re-arming would need to be a defined part of their contract.

The health server uses HTTP 200 and `ok: true` for process liveness. For a locally induced state-write failure after a successful Site response, the process advanced its in-memory tick count and retained `lastStatus: ok`, then recorded one failure and logged `tick_error`. The saved tick count remained at its earlier value. Primary health therefore does not supply a uniform durability guarantee after a storage error. If storage outcomes are exposed publicly, a separate accounting state can distinguish accepted responses from persisted reports without overloading transport status. Neither this behavior nor manual timer handling was changed in this slice.

## Reproduction

Run the fixture suite without contacting a provider or opening a listener.

```sh
node --test scheduler-service/tests/scheduler-invariants.test.mjs
```

The recorded red run had four passes and one failure. The corrected run had five passes. A further run paired these tests with ten established in-process service tests for 15 passes, with no failures or skips among selected tests. The two scope witnesses use fixture-provided responses and an isolated temporary state directory.
