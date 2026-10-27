# Oron scheduler service

A minimal, separately deployable wakeup for the Oron Site (BUILD-PLAN B2a). It signs and sends an empty tick to the Site's authenticated ingress `POST /api/scheduler/tick` on an interval. The Site keeps every decision: due jobs, opt-ins, quiet hours, pause/cancel, source revocation and uncertain-delivery rules all run inside the Site. This service stores no owner data and sends no messages to anyone.

Opt-in. Nothing runs until all three are set:

- `ENABLED=true`
- `ORON_SITE_URL=https://<your site>` (https only; loopback http is accepted only with `ORON_ALLOW_HTTP_FIXTURE=true` for owned test fixtures)
- `ORON_SCHEDULER_SECRET=<32+ random characters>` shared with the Site's `SCHEDULER_SECRET`

Private Sites additionally require `ORON_SITE_ACCESS_TOKEN`, obtained through the owning Site connector and sent only to that exact Site as its service-access header. Keep both credentials in private deployment variables, never Git or scheduler logs.

Optional: `ORON_TICK_INTERVAL_MS` (15 s to 1 h, default 60 s), `ORON_STATE_FILE` (restart counter and last status, default `./state/scheduler-state.json`), `PORT` for `GET /healthz` (default 8787).

Authentication: each tick carries `x-oron-timestamp`, `x-oron-nonce` and `Authorization: Oron-HMAC <hex sha256(secret, "ts.nonce./api/scheduler/tick")>`. The Site verifies with a constant-time compare, rejects skew over five minutes and replays of a nonce, and claims the tick lock with one conditional write, so concurrent or duplicate ticks run the service once.

Run: `npm start`. Deploy anywhere Node 20+ runs (one process, no dependencies); a `Dockerfile` is included. The service only calls out to the Site; it exposes no ingress other than the health endpoint.

Rollback: stop the service. The Site behaves exactly as before (no scheduled wakeups).
