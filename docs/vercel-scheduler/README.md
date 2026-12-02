# Vercel-native wake-up candidate (replaces Railway `oron-wakeup`)

Status on `codex/oron-vercel-scheduler` (from `ad50ae0c01bd4098ef7690f8882bd7cf43bfd9b6`):

- **Implemented:** a delayed Vercel Queue push consumer with a durable generation, one active sender, a persistent outbox, fenced dispatch, a watchdog chain and a cron recovery sweep, in `site/lib/host/scheduler/`.
- **Verified:** locally only, with fake time, a disposable SQLite `keys` table and an intercepted queue and HTTP target (`site/tests/vercel-scheduler.test.ts`). This is fixture evidence. No Vercel Queue, deployment, Site or provider was contacted.
- **Intended, not done:** everything under [Remaining gates](#remaining-gates). Railway `oron-wakeup` is untouched and remains the production sender; `scheduler-service/` has no change on this branch.

Live Railway baseline source is `196100ce75d5e87f70f21c400700599f4bd84520`. `scheduler-service/index.mjs` is identical there and at the starting commit; only `scheduler-service/tests/student-telegram.integration.mjs` differs.

## Why a delayed queue chain

Vercel Hobby rules out the other shapes: a function that never returns exceeds the provisioned-memory allowance, Cron cannot run more often than its plan minimum, and Workflow events run out at 15 seconds. A Vercel Queue message can be published with a delay, and a push consumer is invoked when it becomes visible, so each wake publishes its successor.

## Design

```
signed start / cron sweep ─▶ control row: generation, token, owning deployment, intervals   (the only commit point)
                                  │ rebuilt on demand, written only under a fence on the control value
                                  ▼
                 chain rows  vercel-scheduler:chain:<generation>:wake | :watchdog   (last claimed, outbox = next message)
                      │ publish next message with delay                ▲ claim (one fenced conditional write)
                      ▼                                                │
              Vercel Queue topic `oron-wakeup` ───────push──────▶ consumer route
                                                                       │ after the successor is published
                                                                       ▼
                     lane rows (tick, student-topic-watch): admission fenced on control, lease, last result, backoff
                                                                       │ signed POST, exact configured origin
                                                                       ▼
                                   existing receivers: /api/scheduler/tick, /api/scheduler/student-topic-watches
```

- **One commit point.** `start`, `stop` and a takeover are each one compare-and-swap on the control row. Chain rows are keyed by generation and are a pure function of the control row until the first claim, so a start that dies after its commit, or loses every later write, is rebuilt by whoever touches the chain next (`repair`, `recover`, a delivered message, the other chain).
- **Fenced writes.** Every chain write and every lane admission is a single statement that also requires `EXISTS (control row = the exact value this caller read)`. A wake that was publishing, waiting or paused while a stop or takeover landed cannot claim a sequence number, record a successor or admit a lane request afterwards; it reports `superseded` and is acknowledged. The successor it may already have published carries the old token and is inert.
- **One pacemaker, two lanes.** One chain of wakes drives both lanes. Each lane has its own row, lease, timeout (120 s tick, 30 s student), last result and backoff, and the successor is published before any lane request is sent, so a slow or frozen tick never delays the student lane or the next wake. Two pacemakers would double queue operations and exceed the Hobby allowance at 15 seconds.
- **Persistent outbox.** Claiming message N and recording N+1 as unpublished is one write. A crash or a lost publish response leaves the record, and the redelivered message publishes it again. Duplicate successors are harmless: only one delivery can claim a sequence number.
- **Lane fences and drain.** A lane runs at most once per wake, and never while any invocation of any generation holds its lease. `stop` and `start` return the requests already admitted (`draining`), `health` lists them (`inFlight`, `draining`), the new owner waits for the lease, and the drained request's result is still recorded by its lease holder. A lease that expires belongs to an invocation that died mid-request: it is recorded as `failed:interrupted` and never resent.
- **All state is in `keys`** (`vercel-scheduler:control`, `:chain:<generation>:<kind>`, `:lane:<name>`), written with single statements judged by `meta.changes`. Nothing is held in function memory between deliveries. A healthy wake with one lane is about 8 statements (control read, chain read, two chain writes, two lane reads, two lane writes), so a 15 s cadence is roughly 1.4 million statements a month before the receiver's own work.

Files, under `site/lib/host/scheduler/` unless a path is given: `contract.ts` (ports, limits, settings), `sender.ts` (signed requests), `engine.ts` (state machine), `vercel-queue.ts` (the only `@vercel/queue` import, loaded lazily), `http.ts` (composition and entries), `vercel-functions.json` (queue trigger and 24 cron entries), routes `site/app/api/queues/oron-wakeup/route.ts`, `site/app/api/scheduler/vercel-wakeup/[action]/route.ts` and `site/app/api/scheduler/vercel-wakeup/sweep/[slot]/route.ts`.

## Recovery without an operator

| Failure | Mechanism | Bound |
| --- | --- | --- |
| Consumer crash, publish rejected or its response lost | The queue redelivers the unacknowledged message; the outbox is republished | 5 s retry delay |
| A pacemaker wake is lost | The watchdog chain (a second, slower chain on the same topic, default every 5 min) republishes the recorded wake | grace `max(interval, 60 s)` plus one watchdog period |
| The watchdog message is lost | The pacemaker checks the watchdog once per watchdog period and republishes it | watchdog grace plus one period |
| Both chains are lost, or their deployment's deliveries stop | Cron sweep: 24 daily Vercel Cron jobs, one per hour slot, call `recover` on the deployment serving production | next sweep, under 2 h (see platform constraints) |
| A new deployment is promoted or production is rolled back | The previous owner keeps sending. The next sweep reaches the deployment now serving production, which takes over with a new generation | next sweep, under 2 h, with no gap in ticks while the previous deployment still exists |
| Start died after its commit | Any of the above rebuilds the chain rows from the control row | as above |

`recover` never starts a scheduler that was never started or was stopped. A signed `POST .../start` gives an immediate handover when an operator or deploy step wants one.

## Ownership, receiver fencing and exactly one active scheduler

**Which deployment may own the chain**

1. Only a deployment whose `VERCEL_ENV` equals the scheduler environment (`production` unless `ORON_VERCEL_SCHEDULER_ENV` names another for a qualification run), with a platform `VERCEL_DEPLOYMENT_ID` and valid settings. A preview deployment that shares the store cannot send, start or sweep.
2. Ownership is the `deploymentId` in the control row and changes only by a control compare-and-swap that also issues a new generation and token.
3. Two entries may move ownership: a signed `start` (the operator vouches for the deployment) and the cron sweep (the platform vouches: Vercel invokes cron jobs only on the deployment serving the production domain and presents that deployment's own `CRON_SECRET`).
4. Nothing else moves it: not a queue delivery (messages are pinned to the deployment that published them, which may no longer serve production), not a signed `recover`, `repair` or `health`, not ordinary traffic.
5. `stop` is sticky. Only a signed `start` makes a stopped scheduler active again.
6. During a promotion, Vercel repoints cron schedules shortly after the domains move, so one sweep can still reach the previous deployment and take ownership back. The next sweep on production restores it. At every moment exactly one generation is live; the tested handover and flap neither double nor drop a slot.

**What protects "exactly one active scheduler"**

- Sender, across generations and deployments: the control fence in every chain write and lane admission, the per-wake `lastSeq` fence, and the lane lease that any generation honours.
- Receiver (unchanged): HMAC over the exact path, 300 s skew, single-use nonce, and the tick lock that collapses overlapping ticks; the student route keeps its own distributed claim. A request already admitted when a stop or takeover lands is drained, not cancelled, and the receiver treats it like any other tick.
- Railway and the candidate can run together during cutover; the receiver's fences make that safe at up to twice the tick rate.
- Assumptions that hosted qualification must confirm: the store executes each statement atomically with read-your-writes, and every deployment that can own the chain uses the same store.

## Signing and target

- The signature is the Site's own `signSchedulerRequest` (`site/lib/oron/scheduler-ingress.ts`): legacy `Oron-HMAC` over `ts.nonce.path`, and `Oron-HMAC-v2` over `v2.ts.nonce.path.caller` when a caller is declared. Receivers are unchanged.
- Caller attribution: `ORON_AUTOMATION_ID` is declared as on Railway. The receiver accepts instance IDs only in Railway's UUID format, so a Vercel deployment ID is **not** declared. Adding it is a receiver contract change and needs a recorded decision first.
- The target is `ORON_VERCEL_SCHEDULER_TARGET`: an exact `https` origin with no path, query, fragment or credentials (loopback `http` only with `ORON_ALLOW_HTTP_FIXTURE=true`). Every request URL is rebuilt from that origin and checked, and redirects are errors, so the signature and the optional Sites access token never reach another host.

## Settings (all off or absent by default)

| Setting | Meaning |
| --- | --- |
| `ORON_VERCEL_SCHEDULER=queue` | Enables the queue consumer. Anything else: the consumer answers 404 (on Vercel, a real queue delivery is acknowledged without work so the chain ends). |
| `ORON_VERCEL_SCHEDULER_ADMIN=true` | Also enables the signed admin entry. Has no effect alone. |
| `CRON_SECRET` (16+ characters) | Also enables the cron sweep entry. Vercel sends it as the bearer on cron invocations. |
| `ORON_VERCEL_SCHEDULER_WATCHDOG_MS` | Watchdog period, 60 s to 1 h, default 5 min. |
| `ORON_VERCEL_SCHEDULER_ENV` | Environment allowed to own the chain, default `production`. |
| `ORON_VERCEL_SCHEDULER_TARGET` | Exact origin that receives the signed requests. |
| `SCHEDULER_SECRET` | Existing shared secret, 32+ characters. |
| `ORON_TICK_INTERVAL_MS` | 15 s to 1 h, default 60 s (same name and bounds as Railway). |
| `ORON_STUDENT_TOPIC_WATCH_WORKER=true` | Enables the student lane (same as Railway). |
| `ORON_AUTOMATION_ID`, `ORON_SCHEDULER_PROTOCOL` | Same as Railway (`auto` or `legacy`). |
| `ORON_SITE_ACCESS_TOKEN` | Optional, only for a private Sites target. |

Admin entry, signed with the scheduler HMAC for the exact path and single-use nonce: `POST /api/scheduler/vercel-wakeup/start`, `/stop`, `/repair`, `/recover` (repairs, never takes over), `GET /api/scheduler/vercel-wakeup/health`.

Cron sweep entry, authenticated by the platform's `Authorization: Bearer <CRON_SECRET>`: `GET /api/scheduler/vercel-wakeup/sweep/<00-23>`.

## Differences from the Railway sender

| Topic | Railway | Candidate |
| --- | --- | --- |
| Cadence | Next tick one interval after the previous one **finishes** | Fixed grid, one interval between **starts**; a late wake skips ahead, no burst |
| Timer precision | Milliseconds | Queue delays are whole seconds: a wake is visible up to 1 s after its grid point, not cumulative |
| Backoff and `Retry-After` | Delay replaces the interval | Same rules and caps; the lane resumes at the first wake after the delay, so up to one interval later |
| Process crash mid-request | Fresh tick after restart | Slot recorded as `failed:interrupted`, counted as a failure, fresh tick after the lease |
| Health | Public `GET /healthz`, state file | Signed `GET .../health`, durable in `keys`; `startedRuns` becomes `generation` |
| Restart | Platform restarts the process | Queue redelivery, watchdog chain, cron sweep; ownership follows the production deployment |
| Caller | automation, service, deployment, replica IDs | automation ID only |

## Allowance on Hobby (figures from the Vercel docs read on 2026-12-02)

Per 30 days. Queue operations assume 3 per wake (Send, Notify, Delete) with a small message; the SDK source shows small payloads arrive in the callback, so no Receive is expected. **Not measured on a hosted queue.**

| Cadence | Wakes | Queue operations (of 1,000,000) | Consumer invocations (of 1,000,000) |
| --- | --- | --- | --- |
| 15 s | 172,800 | 518,400 (52%) | 172,800 |
| 60 s (default) | 43,200 | 129,600 (13%) | 43,200 |
| 1 h | 720 | 2,160 | 720 |

- The watchdog adds 8,640 messages (about 25,920 operations) a month at its 5 minute default, and the 24 cron jobs add 720 invocations.
- No idempotency key is sent: it bills the Send twice (691,200 at 15 s) and the sequence claim already makes a duplicate inert. `maxConcurrency` is not set for the same reason.
- Each redelivery adds about 2 operations and 1 invocation. A handler that runs longer than 60 s adds one visibility-change operation per further 60 s.
- If the receivers run on the same Vercel project, each tick and each student wake is one more invocation: up to 518,400 a month at 15 s with both lanes.
- **Active CPU (4 CPU-hours):** at 15 s that is 83 ms per wake for the consumer, the receivers and the rest of the app combined. The consumer itself is a few store statements and one HMAC; the receiver's tick cost is the unknown.
- **Provisioned memory (docs say 360 GB-hours; the brief quotes 420):** the consumer instance stays alive while it waits for the tick response. At 2 GB, 360 GB-hours is 648,000 instance-seconds: 3.75 s per wake at 15 s if the consumer and receiver share an instance, about 1.9 s if they do not, and 15 s per wake at the 60 s default. The average tick duration from Railway's `durationMs` logs must be read against this before a hosted trial.
- Exceeding a Hobby allowance pauses the whole team for 30 days, not only the scheduler.

## Runtime limits

- Function maximum duration on Hobby is 300 s; the consumer sets `maxDuration` 300 and its longest request is 120 s.
- Queue delay: 0 s to 7 days in whole seconds. Retention is set to 24 h. Delivery is at least once with no FIFO guarantee; the engine assumes neither.
- Push consumers are private only when `vercel.json` declares the trigger. A forged request to an exposed route would still need the current generation's random token.
- Messages are pinned to the deployment that published them. A newly promoted deployment does not take over: the chain stays on its owner until a signed `start` on the new deployment. Deleting the owning deployment ends the chain (`stalled` becomes true).
- Vercel Queues is in Beta. `@vercel/queue` is pinned to 0.11.0.
- Cron on Hobby: up to 100 jobs, each at most once per day, invoked at any point within its hour, on the production deployment only, with no retry of a failed run; a run can be missed or delivered twice. Twenty-four jobs therefore give a sweep in every clock hour with a worst gap just under 2 hours, not a fixed 60 minutes.
- `CRON_SECRET` is captured by each deployment when it builds; a rotation takes effect on the next deployment.
- A daily cron alone would leave up to a day without ticks after a lost chain. The watchdog covers a lost message in minutes; the hourly sweeps cover the cases the queue cannot (both chains lost, owner deployment deleted, promotion).

## Fallback to Railway

Railway stays the sender until hosted parity is shown. The candidate changes no receiver and no Railway file.

- Both senders can run at once: the receiver's nonce fence and tick lock keep that safe, at up to twice the tick rate.
- Roll back with a signed `stop`, or by unsetting `ORON_VERCEL_SCHEDULER`; either ends the chain within one interval and Railway carries on. Neither the watchdog nor a sweep restarts a stopped scheduler.

## Remaining gates

1. Merge `site/lib/host/scheduler/vercel-functions.json` (queue trigger and `crons`) into `site/vercel.json` on the integration branch and add the setting names to the Vercel composition's allow list.
2. Hosted qualification on a private preview with synthetic data (`ORON_VERCEL_SCHEDULER_ENV=preview`, a store no production deployment uses):
   - real delay accuracy and duplicate rate at 15 s, and billed operations per wake;
   - OIDC publish and consumer privacy (the route is unreachable from the internet);
   - deployment pinning: a wake published by deployment A is delivered to A after B is promoted, and stops when A is deleted;
   - the store's single-statement atomicity for the `EXISTS` fence and `INSERT OR IGNORE ... SELECT`, under real concurrency;
   - whether Vercel accepts 24 daily cron entries on one dynamic route and where in each hour Hobby fires them (cron runs only in production, so this part needs a production deployment of a qualification project, not the Oron production project).
3. Measure tick duration and CPU on the Vercel receiver against the allowance above.
4. Decide whether a Vercel deployment ID joins the caller declaration (receiver contract change).
5. Cutover order and rollback rehearsal with the owner; then stop Railway.
6. The Sites build bundles the SDK as a lazy chunk that is never loaded there. The built Worker answers 404 on all three entries; the SDK itself is untested on workerd.
7. This branch is not published to Sites and not merged, as instructed, so the live Site and `main` do not contain it.

## Exact tests

From `site/`, Node 24.23.0:

- `node --experimental-loader ./tests/node-loader.mjs --test tests/vercel-scheduler.test.ts`: 26 pass, 0 fail.
- `npm run test:backend` (whole suite, once per round): 3653 tests, 3635 pass, 0 fail, 18 skipped, exit 0.
- `npx tsc --noEmit -p .`: exit 0. `npx eslint lib/host/scheduler tests/vercel-scheduler.test.ts app/api/queues app/api/scheduler`: exit 0. `npm run build`: exit 0.
- Built Sites Worker (`npm run start`): consumer, admin and sweep entries answer 404; `/api/scheduler/tick` is unchanged.
- From `scheduler-service/`: `node --test tests/*.test.mjs`: 17 pass, 0 fail (unchanged baseline).
- Mutation checks: 13 single-line mutations of the engine and one of the admin entry (removing a fence, the grid, `Retry-After` handling, outbox resume, chain rebuild, either supervision direction, the stopped guard in `recover`, or letting a signed `recover` take over) each fail at least one test.

| Required case | Test name starts with |
| --- | --- |
| 15 s scheduling, drift | `15 second cadence holds`, `the one hour bound` |
| Duplicate delivery | `duplicate and concurrent deliveries` |
| Publication lost response | `a publish whose response is lost` |
| Restart recovery | `a crash mid-request`, `manual repair`, `unattended recovery` |
| Start killed between writes (review finding 1) | `a start killed after its control commit` |
| Concurrent start and repair (review finding 1) | `concurrent starts, repairs and recoveries` |
| Concurrent generations | `concurrent generations` |
| Stop or takeover during a delayed publish (review finding 2) | `a wake that is still publishing when a stop lands`, `... when a takeover lands` |
| Stop or takeover before a chain claim or a first lane claim (review finding 2) | `a stop that lands between a wake's decision and its write`, `a takeover that lands ...` |
| In-flight work exposed for drain | `stop and takeover report the request already admitted` |
| Stale messages | `stale messages` |
| 503 freeze, backoff | `a 503 freeze`, `failures without a retry window` |
| Timeout | `a request that exceeds its timeout` |
| Student lane | `the student topic watch lane` |
| Health | `health is durable` |
| Independent signed receipt | `independent signed receipt` |
| Periodic recovery and promotion | `unattended recovery`, `the cron sweep repairs` |
| Entries off by default | `the consumer and admin entries`, `configuration is off by default`, `the cron sweep repairs` |
