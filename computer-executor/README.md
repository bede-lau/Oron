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

Owner sign-in hand-off (off unless `COMPUTER_HANDOFF=on`; see `docs/design.md`):

| Variable | Purpose |
|---|---|
| `COMPUTER_HANDOFF` | `on` to offer it. The Site needs `COMPUTER_HANDOFF=on` too. |
| `COMPUTER_HANDOFF_URL` | Where the owner's browser reaches the private window relay: loopback, or a private https address. |
| `HANDOFF_HOST`, `HANDOFF_PORT` | Where the relay listens (default 127.0.0.1:8788). |
| `COMPUTER_HANDOFF_SIGNIN_HOSTS` | JSON map of start host to extra hosts reachable only in the owner's windows. A host without an entry gets no hand-off. |
| `COMPUTER_HANDOFF_CHECKOUT_HOSTS` | Optional JSON map of extra hosts reachable only in the checkout window. |

Local acceptance on your own machine: copy `local.env.example` outside the repository, then `npm run check:local`, `npm run start:local` and afterwards `npm run verify:teardown`. Provider keys may stay out of that file: `OPENAI_API_KEY` is read from the shell environment and `E2B_API_KEY` from the environment or the macOS login Keychain. `npm run verify:teardown -- --lease <lease id>` asks E2B about one job's lease.

For Railway, build using this Dockerfile from a root containing this package and `site/lib/oron/computer/`. Set `HOST=0.0.0.0` for Railway routing, use `/health` for the health check, and configure secrets through the provider. Set the Site's `COMPUTER_EXECUTOR`, `COMPUTER_EXECUTOR_URL` and `COMPUTER_EXECUTOR_SECRET` only after signed health and a real fixture job pass.

The adapter has been exercised against a real E2B VM and the Terra Responses computer tool. Chrome starts locally in the VM with a blank page, then installs and verifies the request gate before navigating. Tear down as soon as browser work ends and verify the exact VM is absent. The timeout kills the VM at the job deadline as a backstop. The owner hand-off, the stream relay and `verify-teardown.mjs` have only been exercised against stand-ins: they have not been run against a real E2B sandbox.

Single instance: jobs and leases are kept in memory (at most 200 jobs, finished ones dropped after 24 hours). Run exactly one process. After a restart the service reconciles leftover sandboxes with the provider; the provider TTL is the backstop.
