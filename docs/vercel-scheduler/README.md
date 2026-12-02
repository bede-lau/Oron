# Vercel-native wake-up candidate (replaces Railway `oron-wakeup`)

Status on `codex/oron-vercel-scheduler` (from `ad50ae0c01bd4098ef7690f8882bd7cf43bfd9b6`):

- **Implemented:** a delayed Vercel Queue push consumer with a durable generation, one active sender, a persistent outbox and a repair operation, in `site/lib/host/scheduler/`.
- **Verified:** locally only, with fake time, a disposable SQLite `keys` table and an intercepted queue and HTTP target (`site/tests/vercel-scheduler.test.ts`). This is fixture evidence. No Vercel Queue, deployment, Site or provider was contacted.
- **Intended, not done:** everything under [Remaining gates](#remaining-gates). Railway `oron-wakeup` is untouched and remains the production sender; `scheduler-service/` has no change on this branch.

Live Railway baseline source is `196100ce75d5e87f70f21c400700599f4bd84520`. `scheduler-service/index.mjs` is identical there and at the starting commit; only `scheduler-service/tests/student-telegram.integration.mjs` differs.

## Why a delayed queue chain

Vercel Hobby rules out the other shapes: a function that never returns exceeds the provisioned-memory allowance, Cron cannot run more often than its plan minimum, and Workflow events run out at 15 seconds. A Vercel Queue message can be published with a delay, and a push consumer is invoked when it becomes visible, so each wake publishes its successor.

## Design

```
signed start ──▶ control row (generation, token, owning deployment)
                 chain row   (last claimed wake, outbox = next wake, published?)
                      │ publish wake N+1 with delay            ▲ claim wake N (one conditional write)
                      ▼                                        │
              Vercel Queue topic `oron-wakeup` ──push──▶ consumer route
                                                              │ after the successor is published
                                                              ▼
                              lane rows (tick, student-topic-watch): lease, last result, backoff
                                                              │ signed POST, exact configured origin
                                                              ▼
                                   existing receivers: /api/scheduler/tick, /api/scheduler/student-topic-watches
```

- **One pacemaker, two lanes.** One chain of wakes drives both lanes. Each lane has its own row, lease, timeout (120 s tick, 30 s student), last result and backoff, and the successor is published before any lane request is sent, so a slow or frozen tick never delays the student lane or the next wake. Two separate chains would double queue operations and exceed the Hobby allowance at 15 seconds.
- **Durable generation, one active sender.** `start` bumps the generation and issues a random token in one compare-and-swap. A wake is honoured only if its generation, token and the receiving deployment match the control row. Anything else is acknowledged as stale and publishes nothing.
- **Persistent outbox.** Claiming wake N and recording wake N+1 as unpublished is a single conditional write. Publishing then marks it. A crash or a lost publish response leaves the record, and the redelivered wake N publishes it again. Duplicate successors are harmless: only one delivery can claim a sequence number.
- **Lane fences.** A lane runs at most once per wake (`lastSeq`), and never while another invocation holds its lease. A lease that expires belongs to an invocation that died mid-request: it is recorded as `failed:interrupted` and never resent. The next wake after the lease and failure delay sends a fresh tick.
- **Repair.** `repair` republishes the recorded wake when the successor was never published, or was published and not claimed within `max(interval, 60 s)` of its due time. `health.stalled` reports the same condition.
- **All state is in `keys`** (`vercel-scheduler:control`, `:chain`, `:lane:tick`, `:lane:student-topic-watch`), written with single statements judged by `meta.changes`. Nothing is held in function memory between deliveries.

Files: `contract.ts` (ports, limits, settings), `sender.ts` (signed requests), `engine.ts` (state machine), `vercel-queue.ts` (the only `@vercel/queue` import, loaded lazily), `http.ts` (composition and entries), `vercel-functions.json` (trigger fragment), routes `app/api/queues/oron-wakeup/route.ts` and `app/api/scheduler/vercel-wakeup/[action]/route.ts`.

## Signing and target

- The signature is the Site's own `signSchedulerRequest` (`site/lib/oron/scheduler-ingress.ts`): legacy `Oron-HMAC` over `ts.nonce.path`, and `Oron-HMAC-v2` over `v2.ts.nonce.path.caller` when a caller is declared. Receivers are unchanged.
- Caller attribution: `ORON_AUTOMATION_ID` is declared as on Railway. The receiver accepts instance IDs only in Railway's UUID format, so a Vercel deployment ID is **not** declared. Adding it is a receiver contract change and needs a recorded decision first.
- The target is `ORON_VERCEL_SCHEDULER_TARGET`: an exact `https` origin with no path, query, fragment or credentials (loopback `http` only with `ORON_ALLOW_HTTP_FIXTURE=true`). Every request URL is rebuilt from that origin and checked, and redirects are errors, so the signature and the optional Sites access token never reach another host.

## Settings (all off or absent by default)

| Setting | Meaning |
| --- | --- |
| `ORON_VERCEL_SCHEDULER=queue` | Enables the queue consumer. Anything else: the consumer answers 404 (on Vercel, a real queue delivery is acknowledged without work so the chain ends). |
| `ORON_VERCEL_SCHEDULER_ADMIN=true` | Also enables the signed admin entry. Has no effect alone. |
| `ORON_VERCEL_SCHEDULER_TARGET` | Exact origin that receives the signed requests. |
| `SCHEDULER_SECRET` | Existing shared secret, 32+ characters. |
| `ORON_TICK_INTERVAL_MS` | 15 s to 1 h, default 60 s (same name and bounds as Railway). |
| `ORON_STUDENT_TOPIC_WATCH_WORKER=true` | Enables the student lane (same as Railway). |
| `ORON_AUTOMATION_ID`, `ORON_SCHEDULER_PROTOCOL` | Same as Railway (`auto` or `legacy`). |
| `ORON_SITE_ACCESS_TOKEN` | Optional, only for a private Sites target. |

Admin entry, signed with the scheduler HMAC for the exact path and single-use nonce: `POST /api/scheduler/vercel-wakeup/start`, `/stop`, `/repair`, `GET /api/scheduler/vercel-wakeup/health`.

## Differences from the Railway sender

| Topic | Railway | Candidate |
| --- | --- | --- |
| Cadence | Next tick one interval after the previous one **finishes** | Fixed grid, one interval between **starts**; a late wake skips ahead, no burst |
| Timer precision | Milliseconds | Queue delays are whole seconds: a wake is visible up to 1 s after its grid point, not cumulative |
| Backoff and `Retry-After` | Delay replaces the interval | Same rules and caps; the lane resumes at the first wake after the delay, so up to one interval later |
| Process crash mid-request | Fresh tick after restart | Slot recorded as `failed:interrupted`, counted as a failure, fresh tick after the lease |
| Health | Public `GET /healthz`, state file | Signed `GET .../health`, durable in `keys`; `startedRuns` becomes `generation` |
| Caller | automation, service, deployment, replica IDs | automation ID only |

## Allowance on Hobby (figures from the Vercel docs read on 2026-12-02)

Per 30 days. Queue operations assume 3 per wake (Send, Notify, Delete) with a small message; the SDK source shows small payloads arrive in the callback, so no Receive is expected. **Not measured on a hosted queue.**

| Cadence | Wakes | Queue operations (of 1,000,000) | Consumer invocations (of 1,000,000) |
| --- | --- | --- | --- |
| 15 s | 172,800 | 518,400 (52%) | 172,800 |
| 60 s (default) | 43,200 | 129,600 (13%) | 43,200 |
| 1 h | 720 | 2,160 | 720 |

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

## Fallback to Railway

Railway stays the sender until hosted parity is shown. The candidate changes no receiver and no Railway file.

- Both senders can run at once: the receiver's nonce fence and tick lock keep that safe, at up to twice the tick rate.
- Roll back with a signed `stop`, or by unsetting `ORON_VERCEL_SCHEDULER`; either ends the chain within one interval and Railway carries on.

## Remaining gates

1. Merge `site/lib/host/scheduler/vercel-functions.json` into `site/vercel.json` on the integration branch and add the setting names to the Vercel composition's allow list.
2. Hosted qualification on a private preview with synthetic data: real delay accuracy, billed operations per wake, duplicate rate, OIDC publish, consumer privacy, and deployment pinning.
3. Measure tick duration and CPU on the Vercel receiver against the allowance above.
4. Nothing calls `repair` or a post-promotion `start` automatically. Choose and wire a trigger (a daily Hobby Cron, a deploy hook, or an external signed health probe).
5. Decide whether a Vercel deployment ID joins the caller declaration (receiver contract change).
6. Cutover order and rollback rehearsal with the owner; then stop Railway.
7. The Sites build bundles the SDK as a lazy chunk that is never loaded there. The built Worker answers 404 on both entries; the SDK itself is untested on workerd.
8. This branch is not published to Sites and not merged, as instructed, so the live Site and `main` do not contain it.

## Exact tests

From `site/`, Node 24.23.0:

- `node --experimental-loader ./tests/node-loader.mjs --test tests/vercel-scheduler.test.ts`: 17 pass, 0 fail.
- With `tests/scheduler-ingress.test.ts tests/scheduler-tick-resilience.test.ts`: 52 pass, 0 fail.
- `npx tsc --noEmit -p .`: exit 0. `npx eslint lib/host/scheduler tests/vercel-scheduler.test.ts app/api/queues app/api/scheduler`: exit 0. `npm run build`: exit 0.
- `npm run test:backend` (whole suite, once): 3644 tests, 3626 pass, 0 fail, 18 skipped, exit 0.
- From `scheduler-service/`: `node --test tests/*.test.mjs`: 17 pass, 0 fail (unchanged baseline).
- Mutation check: removing the per-wake fence, the lease fence, the generation and token check, the fixed grid, `Retry-After` handling or outbox resume each fails 2 or 3 tests.

| Required case | Test name starts with |
| --- | --- |
| 15 s scheduling, drift | `15 second cadence holds`, `the one hour bound` |
| Duplicate delivery | `duplicate and concurrent deliveries` |
| Publication lost response | `a publish whose response is lost` |
| Restart recovery | `a crash mid-request`, `restart recovery` |
| Concurrent generations | `concurrent generations` |
| Stale messages | `stale messages` |
| 503 freeze, backoff | `a 503 freeze`, `failures without a retry window` |
| Timeout | `a request that exceeds its timeout` |
| Student lane | `the student topic watch lane` |
| Health | `health is durable` |
| Independent signed receipt | `independent signed receipt` |
| Entries off by default | `the consumer and admin entries`, `configuration is off by default` |
