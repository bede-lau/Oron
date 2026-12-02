# Computer executor: Vercel candidate

Branch `codex/oron-vercel-computer-executor`, cut from `6d26b58`. Default disabled. Everything here is implemented and verified locally with synthetic owners, the Site's fixture VM provider and a scripted model. No real VM, browser target, model, credential, tenant change, provider action or deployment. Other migration branches are untouched.

## Baseline (verified at 6d26b58)

| Item | Value |
| --- | --- |
| `computer-executor/` tree | `f6dd922932c2a661a2dac8a0236b19e7af54f89f` |
| `site/lib/oron/computer/` tree (service, orchestrator, policy, model loop, wire) | `ac895cfe9b32fee20795f6ab16d4a7afabde4248` |
| Existing tests (`computer-service`, `computer-executor`) | 31/31 here |
| Live Railway image | **provenance unverified**: the repository holds the Dockerfile (`node:24-bookworm-slim`, no digest) and a status note that an executor was deployed. No commit, image digest or build log of the running image is recorded |

Contract read from source: signed requests carry `x-oron-timestamp` and `x-oron-signature` (HMAC-SHA256 over `timestamp.METHOD.path.body`, 5 minute window, 8,000 byte body); routes `GET /health`, `POST /jobs`, `GET /jobs`, `GET /job`, `POST /cancel`, `POST /reconcile`; the owner is an opaque `own_<40 hex>` reference and another owner's job is 404. Limits: one active job per owner, two in total, 5 minute run, 20 second teardown, 60 second model call. Jobs, leases, the running set and VM handles are process memory; a 60 second timer reconciles; a restart loses every job. There is no nonce: a signed request can be sent again within the window.

## Candidate

`computer-executor-vercel/` is a Next app (`next` 16.4.6, npm's `latest` when checked) with five route handlers. It imports the existing service, orchestrator, policy, model loop, registry and the E2B and Playwright adapters unmodified; both trees above are unchanged on this branch.

| Preserved, by reuse of the same code | Where |
| --- | --- |
| Signed API, statuses, bodies, owner view | `createService` and `wire.ts`, unmodified |
| Recipient isolation | owner reference checked on every read and cancel |
| Approvals and the read-only action policy, link and location checks, start-host allow list, deadlines, turn and byte limits | `orchestrator.ts`, `policy.ts`, unmodified; approvals stay on the Site |
| Job states and one VM per job | `orchestrator.ts`; the lease id is `lease_<job>` |
| Teardown on its own clock, cleanup failure visible | `orchestrator.ts` inside a run; the same rules in reconciliation |

| Replaced | With |
| --- | --- |
| In-memory jobs and leases | `lib/durable-store.ts`: tables `computer_jobs`, `computer_leases`, `computer_replay` in the executor's own libSQL database, on the database clock |
| "Running in this process" | a claim per run: random token, generation number, 30 second lifetime renewed every 5 seconds |
| Caps checked then written | one admission statement: the insert succeeds only under the owner cap, the total cap and the 200 job bound; owner and key are unique |
| No replay protection | each signed POST's signature is claimed once before the service sees it (`lib/replay.ts`); the wire format is unchanged and the Site's retries, which sign a new timestamp, still work |
| 60 second timer | the existing signed `POST /reconcile`, to be called on a schedule |
| Background promise | the submit request starts the run after responding (`after`), within `maxDuration` 360 seconds |

Rules the tests hold it to:

- **One runner.** Any number of instances may start a job; one claims it. A second VM is never requested: the lease insert is unique per job and needs the live claim.
- **Stale generations.** Every job write names its generation and token. A runner that was paused or superseded cannot change the job, request a VM or call the model again; it can still destroy its own VM.
- **Cross-job handles.** A run's store reads and writes only its own job and lease; its provider handle destroys only the VM recorded on its lease; the model's tool calls are scoped to its job and lease as before.
- **Cancellation** is a durable flag. A queued job nobody holds is cancelled at once; a running one is told through its runner's heartbeat (up to 5 seconds), then torn down.
- **Restart.** A queued job whose trigger was lost is started by reconciliation. A job interrupted mid-run is failed with the baseline's message and its recorded VM destroyed. It is not run again: that would mean a second VM and a second model conversation.
- **Default closed.** Every path is 404 unless `ORON_COMPUTER_EXECUTOR=vercel` and the secret, model, allowed hosts, provider settings and store are all set. The store must not be Oron's persistence database. An unreachable store is 503. Every path other than the five is 404, including the framework's own.

## Settings

Existing names, unchanged: `COMPUTER_EXECUTOR_SECRET`, `OPENAI_API_KEY`, `OPENAI_COMPUTER_MODEL`, `COMPUTER_ALLOWED_HOSTS`, `COMPUTER_ASSET_HOSTS`, `COMPUTER_PROVIDER`, `E2B_API_KEY`, `COMPUTER_PLAYWRIGHT_*`; on the Site `COMPUTER_EXECUTOR`, `COMPUTER_EXECUTOR_URL`, `COMPUTER_EXECUTOR_SECRET`. New: `ORON_COMPUTER_EXECUTOR` (`vercel`), `ORON_COMPUTER_STORE_URL`, `ORON_COMPUTER_STORE_TOKEN`. Fixture only, refused in production: `COMPUTER_PROVIDER=fixture`, `ORON_COMPUTER_FIXTURE`, `ORON_COMPUTER_FIXTURE_VM`. None was created.

## Verification

Commands, from `computer-executor-vercel/`: `npm install --ignore-scripts`, `npm run typecheck`, `node --test --test-timeout=15000 tests/unit.test.ts`, `npm run build`, `npm run test:compiled`.

| Behaviour | State | Evidence |
| --- | --- | --- |
| A job runs to `done` under one claim on the existing orchestrator; nothing left claimed or alive | verified (fixture VM, scripted model) | `tests/unit.test.ts` |
| Admission across instances: 8 owners give 2 jobs; the same key six times gives 1 job; key conflict, busy, owner isolation | verified | same |
| Overlap: five instances run one job, one VM requested, one model conversation | verified | same |
| Stale generation: a paused runner is superseded after its claim expires; reconciliation destroys exactly the recorded VM; the old runner writes nothing and creates nothing; a dead generation writes nothing while a newer one holds the job | verified | same |
| Cross-job handles refused by the store, the lease and the tool scope | verified | same |
| Cancel from another instance; cancel of a queued job | verified | same |
| Restart: a dead claim blocks until expiry; two reconcilers start the job once | verified | same |
| Reconciliation: orphan destroyed, live VM kept, failed cleanup visible then retried | verified | same |
| Signed POST once; retry with a new timestamp is the same job; GET repeatable; nothing unauthenticated stored; 413 | verified | same |
| Six mutation checks (claim exclusivity, generation fence, cross-job check, admission caps, replay claim, cancel polling) | each fails a test | |
| Compiled, two `next start` processes over a synthetic libSQL server: default off; replay refused on both; submit on one, read `done` on the other, one VM; cancel on the other instance; an instance killed mid-run is reconciled only after its claim expires, its exact VM destroyed, never rerun; keys reach only their own service | verified (local compiled build) | `tests/compiled.e2e.mjs` (5/5) |
| The E2B and Playwright adapters inside this app | **composed, never executed here**: only the fixture provider ran | |
| Anything on Vercel, E2B or a model | **not run** | |

## Limits and open points

- **Duration.** A 5 minute run plus 20 second teardown needs a function duration of about 330 seconds; the routes ask for 360. Vercel's documented maximum is 300 on Hobby and 800 on Pro. On a 300 second plan the deadline would have to be shortened, which changes the contract.
- **A VM whose id was never recorded** (a crash between the provider's create and the lease write) is found only through the provider's tagged list, as on Railway.
- **Mid-run resume is not built.** It would need the model conversation and the browser session to be re-attachable; today both die with the process.
- **Scheduler.** Something must call `POST /reconcile` (signed) about once a minute. A Vercel Cron cannot sign; the existing Oron scheduler can. Not wired here.
- **Dependencies.** `next` 16.4.6 has no advisory in `npm audit`. The audit reports 3 high findings, all through the baseline's own pins: `@e2b/desktop` 2.5.0 and `e2b` 2.66.0 depend on `tar` below 8.0.2 (17 node-tar advisories on archive extraction). The Railway executor carries the same pins. npm's suggested fix is a major downgrade of the SDK, which I did not apply; whether the SDK extracts an untrusted archive on this path was not analysed.
- **Build warning.** `e2b` is bundled rather than loaded as an external package, because it is imported from `computer-executor/` outside the app.

## E2B or Vercel Sandbox

E2B stays the VM provider; the candidate calls it over HTTPS and WSS exactly as the Railway service does. Vercel Sandbox was not evaluated beyond its documentation, and nothing was created. To replace E2B it would have to supply, with evidence: a desktop or Chromium with screenshots and pointer input; egress limited by the provider to the job's origin and asset hosts; no public ingress except a token-protected control channel; kill at a deadline set at creation; a list of live sandboxes filterable by Oron's lease tag; and a delete that can be confirmed for one exact id. Each of those is used by the current adapter and its cleanup checks. A new adapter would be a new file registered at the composition root.

## Remaining hosted tests (none run)

1. The executor's own database: schema creation, `unixepoch('subsec')`, and two real instances sharing claims.
2. A signed health check, then one real fixture job through E2B: VM created, read, destroyed, and absent by id.
3. A run that continues after the response for the full duration on the chosen plan.
4. Cancel during VM allocation and during a model call; exact VM absent afterwards.
5. An instance ended by the platform mid-run: reconciliation fails the job and removes the VM.
6. Scheduled reconciliation, and replay of a captured request refused.

## Rollback

The Site chooses the executor with `COMPUTER_EXECUTOR_URL`; both executors accept the same signed API and secret, and the Railway service stays deployed.

1. Cutover: wait until the Railway executor has no active job (`GET /jobs` per owner, or its logs), point `COMPUTER_EXECUTOR_URL` at the candidate, run one fixture job.
2. Rollback: set the Site's `COMPUTER_EXECUTOR` to `off` so no new job starts; wait for the candidate's active jobs to finish or cancel them; call its `POST /reconcile` until it reports nothing destroyed and nothing failed, and confirm with the provider that no tagged VM remains; point `COMPUTER_EXECUTOR_URL` back at Railway; set `COMPUTER_EXECUTOR` to `on`; unset `ORON_COMPUTER_EXECUTOR` on the candidate so it answers 404.
3. Jobs are not moved between executors. A job id from one is 404 on the other, so finished results on the abandoned side are no longer readable through the Site. Shopping receipts already saved by the Site are unaffected.
4. Use a distinct lease tag per executor if both share an E2B project, so neither sweeps the other's VMs.
