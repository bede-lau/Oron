# Oron computer executor service

Node service that runs cloud computer jobs for the Site. It holds the model key and the provider key; the Site holds neither and talks to it with signed requests. See `docs/architecture.md` and `docs/design.md`.

Run (Node 22.19+): `npm ci` (dependencies are locked in `package-lock.json`), then `node server.ts` with these set in the service's private environment:

| Variable | Purpose |
|---|---|
| `COMPUTER_EXECUTOR_SECRET` | 32+ characters, same value as the Site's. Signs Site requests. |
| `OPENAI_API_KEY`, `OPENAI_COMPUTER_MODEL` | A model with access to the Responses `computer` tool. No default. |
| `E2B_API_KEY` | E2B account key. Stays in this service. |
| `COMPUTER_ALLOWED_HOSTS` | Comma-separated hosts a job may start on. |
| `COMPUTER_ASSET_HOSTS` | Optional JSON map of start host to extra asset hosts the VM may reach. |

Status: the E2B adapter has only been exercised against an SDK stand-in. It has not been run against a real E2B sandbox.

Single instance: jobs and leases are kept in memory (at most 200 jobs, finished ones dropped after 24 hours). Run exactly one process. After a restart the service reconciles leftover sandboxes with the provider; the provider TTL is the backstop.
