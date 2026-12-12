# Oron scheduler service

A minimal, separately deployable wakeup for the Oron Site (BUILD-PLAN B2a). It signs and sends an empty tick to the Site's authenticated ingress `POST /api/scheduler/tick` on an interval. The Site keeps every decision: due jobs, opt-ins, quiet hours, pause/cancel, source revocation and uncertain-delivery rules all run inside the Site. This service stores no owner data and sends no messages to anyone.

Opt-in. Nothing runs until all three are set:

- `ENABLED=true`
- `ORON_SITE_URL=https://<your site>` (https only; loopback http is accepted only with `ORON_ALLOW_HTTP_FIXTURE=true` for owned test fixtures)
- `ORON_SCHEDULER_SECRET=<32+ random characters>` shared with the Site's `SCHEDULER_SECRET`

Private Sites additionally require `ORON_SITE_ACCESS_TOKEN`, obtained through the owning Site connector and sent only to that exact Site as its service-access header. Keep both credentials in private deployment variables, never Git or scheduler logs.

Optional: `ORON_TICK_INTERVAL_MS` (15 s to 1 h, default 60 s), `ORON_STATE_FILE` (restart counter and last status, default `./state/scheduler-state.json`), `PORT` for `GET /healthz` (default 8787).

Optional separate lane: set `ORON_STUDENT_TOPIC_WATCH_WORKER=true` to enable a second repeating Site wake for student topic watches. It uses the same configured interval, scheduler secret, caller identity and private-Site access token, but signs the exact `POST /api/scheduler/student-topic-watches` path with an empty body and has its own 30-second timeout, overlap guard and health counters. This lane never delays or shares backoff with the ordinary `/api/scheduler/tick`; it honors bounded `Retry-After` on 429/503 and otherwise applies its own capped exponential retry delay after a failure. The Site owns the distributed claim so multiple Railway replicas do not run the same job concurrently. It is off by default. The Site responds with aggregate counts only; the sender logs those counts and status, never response text or credentials. The worker stops and drains independently with the ordinary scheduler.

Authentication: each tick carries `x-oron-timestamp`, `x-oron-nonce` and `Authorization: Oron-HMAC <hex sha256(secret, "ts.nonce./api/scheduler/tick")>`. The Site verifies with a constant-time compare, rejects skew over five minutes and replays of a nonce, and claims the tick lock with one conditional write, so concurrent or duplicate ticks run the service once.

### Check-in attribution and rollout

Give each scheduled automation a stable public slug such as `ORON_AUTOMATION_ID=evening-study`. Use a different slug for another automation that shares the credential. Lowercase letters, digits and hyphens are accepted up to 50 characters, beginning with a letter. Railway supplies `RAILWAY_SERVICE_ID`, `RAILWAY_DEPLOYMENT_ID` and `RAILWAY_REPLICA_ID` for the running deployment. The sender includes the configured identifiers it actually has. The owner’s Goals history shows the declaration for that particular check-in. A credential holder can choose its declarations, so independent process attribution requires matching the IDs with Railway’s deployment records. [Railway variables reference](https://docs.railway.com/variables/reference)

With any caller ID present, the sender sets `x-oron-scheduler-caller` to the serialized JSON object and uses `Oron-HMAC-v2`. Its signature covers the exact string `v2.<timestamp>.<nonce>.<path>.<caller JSON>`. The Site requires the metadata and v2 signature together and applies its existing nonce and duplicate tick checks. Ticks without caller fields use the legacy signature. Historical receipts retain the identity information observed at the time.

1. Release the Site receiver first. It accepts both the existing production sender and the new signed declaration. The existing Railway deployment can continue sending its usual legacy ticks throughout this step.
2. After the receiver upgrade, release the scheduler with `ORON_SCHEDULER_PROTOCOL=auto` (the default) and the desired public automation ID. Railway instance IDs alone produce an instance declaration with the automation unspecified.
3. If the sender must move first, set `ORON_SCHEDULER_PROTOCOL=legacy` before starting it and leave it there until the new receiver is deployed. Before rolling an upgraded receiver back, first return the sender to `legacy`. An older receiver rejects v2. The sender does not retry the same tick using another signature scheme.

Tick logs include elapsed milliseconds and the HTTP status when received. Transport failures add a short phase and category. Raw errors, body text and credentials stay out of the logs. An HTTP 429 or 503 can set a bounded retry delay with the standard Retry-After header, including when the platform sends a non-JSON response.

Run: `npm start`. Deploy anywhere Node 20+ runs (one process, no dependencies); a `Dockerfile` is included. The service only calls out to the Site; it exposes no ingress other than the health endpoint.

Rollback: stop the service. The Site behaves exactly as before (no scheduled wakeups).

### Acknowledgements and restart state

An ordinary wake requires a successful HTTP status and a JSON boolean `ok` set to true. If present, `duplicate` must be boolean. Duplicate and degraded outcomes cannot both apply. Unknown degradation categories appear as `unknown` in logs and restart state. A successful wake alone cannot confirm any downstream delivery. A failed local status write does not shorten a retry delay received from the Site.
