# Vercel-hosted agent runtime candidate

Status: **candidate, fixture-verified only**. Nothing is deployed, no hosted resource or account setting exists for it, and no live API was called. Railway remains the runtime in use. The computer executor (`computer-executor/`, `cloud-computer/`) is not touched.

## Source record

Built from GitHub commit `6d26b586029332ba65309b760525e2a100871d48`, `agent-runtime-service` tree `31e2aa9efc4b668e0598a75b364fd8528f07afa8`. The image and source commit actually deployed on Railway are unverified, so this candidate is **not** claimed to be equivalent to the live service; it is equivalent, by the tests below, to this tree.

| File at the source commit | Blob |
| --- | --- |
| `agent-runtime-service/AGENTS.md` | `eda4e414f688460786c77d17910591109a4e33bd` |
| `agent-runtime-service/Dockerfile` | `ea1318f8990184f80da1931d921f3a880565d50a` |
| `agent-runtime-service/README.md` | `c8cd742f61e12d92753f54caa5147a7b0c182587` |
| `agent-runtime-service/auth.mjs` | `c10456458130df47bdd278277b90d4504f3e9c94` |
| `agent-runtime-service/chromium-lease.mjs` | `73e4c555286e29f62134762b920ba5c43fb77fa3` |
| `agent-runtime-service/index.mjs` | `569be4f77adf6a1eba5ed6341dbf624dd3e6ade6` |
| `agent-runtime-service/openai-relay.mjs` | `f7cfc47b353ac2475a0238b3b44a7fa1012e72f6` |
| `agent-runtime-service/package-lock.json` | `7f4b87e222901dc3fac6733f930f1a3568f55fea` |
| `agent-runtime-service/package.json` | `9ee4e03745585e2ba977023491b0fdd3e4898843` |
| `agent-runtime-service/public-apis.mjs` | `1e780723b0a40c8fe6a5e79a9591a5a1aec81b56` |
| `agent-runtime-service/runtime.test.mjs` | `62a9c3a207528f65eabe6f5f76d34b204ebb909b` |
| `agent-runtime-service/website.mjs` | `e6496a242657b76aca44ec4a7a1360fb71bd0ac9` |

## Shape

The service was extracted, not rewritten, and the Site's composition is unchanged.

| Module | Role | Used by |
| --- | --- | --- |
| `auth.mjs` | `signedClaim`: header format, skew and HMAC check (pure). `verifier`: the same check plus the original in-process nonce map | both; map is Railway only |
| `policy.mjs` | interpretation roles, Terra model rule, tool rules, limits, `store:false` | both |
| `openai-relay.mjs` | relay path and method allowlist, header rules, multipart audio, limits | both |
| `public-address.mjs`, `public-apis.mjs` | public-only address rules, pinned fetch, API readers, website reader | both |
| `index.mjs`, `website.mjs`, `chromium-lease.mjs`, `Dockerfile` | Node HTTP server and local Chromium | Railway |
| `durable-store.mjs` | atomic nonce claims and bounded part transfers over an injected SQL port | Vercel |
| `web-runtime.mjs` | `Request` to `Response` handler | Vercel |
| `sandbox-browser.mjs`, `sandbox-guest.mjs` | Chromium in a provider sandbox | Vercel, gated |
| `vercel-composition.mjs` | closed-by-default composition root | Vercel |
| `vercel/` | separate Next project: one catch-all Node route, libSQL, fixture SQLite and Sandbox adapters, own lockfile | Vercel |

## Preserved contract

- Signed `POST /v1/interpretation`, `/v1/openai`, `/v1/website` with the same three headers, 60 s skew and HMAC input; `GET /healthz`.
- Interpretation: the same 15 roles, `gpt-6.1-terra` with optional date suffix, function tools only (32), no stream, background or previous response, `store:false`, 512 KiB request, 2 MiB response, 22 s.
- Relay: the same paths and methods, 16 MiB request and response, 120 s, the same three response headers, event streams passed chunk by chunk, upstream aborted when the caller goes away.
- Credential destinations are fixed in code: the OpenAI key goes only to `https://api.openai.com` on allowlisted paths, with redirects refused. No setting changes a destination.
- Website: API reader first; HTTPS, default port, no credentials, query, fragment or IP literal; public IPv4 only; redirects refused; Chromium only for origins registered in `ORON_PLAYWRIGHT_ORIGINS`.

## Request size against Vercel ingress

Vercel accepts 4.5 MB per function request. A 20 MB limit exists only as a public beta needing Fluid Compute, 4 GB memory and a paid plan, so it is not relied on.

| Caller | Largest supported request | Fits one request |
| --- | --- | --- |
| `/v1/interpretation` | 512 KiB | yes |
| `/v1/website` | a URL | yes |
| `/v1/openai` social link | 3,000,000 bytes | yes |
| `/v1/openai` voice note (4 MiB audio, base64 in the envelope) | about 5.6 MB | no |
| `/v1/openai` chat attachments (6 MiB combined, base64) and history | about 8 MB and more | no |

Only `/v1/openai` therefore gets an alternative, bounded to the existing 16 MiB:

1. `POST /v1/openai/parts/<transfer>/<index>`: raw bytes, at most 4,000,000 per part, at most 8 parts, each signed with its own nonce.
2. `POST /v1/openai/commit/<transfer>` with `{parts, bytes, sha256}`: the runtime checks count, size and digest, claims the transfer with one insert, deletes the parts, then treats the bytes exactly as a `/v1/openai` body. Its response is the relay response, streamed.

A transfer commits at most once (`409` after) and expires 120 s after its first part; later parts do not extend it.

**Admission is one statement.** A part is written by a single `INSERT ... SELECT ... WHERE` whose conditions are: the transfer is not committed, its unexpired bytes plus this part are at most 16 MiB, and all unexpired bytes plus this part are at most 64 MiB. Nothing is read beforehand to decide admission; the reads after a refused insert only choose the status reported (`409`, `413` or `503`). The bound counts unexpired plaintext bytes; expired rows awaiting cleanup are not counted.

**Parts are encrypted at rest.** Each part is stored as AES-256-GCM ciphertext under a key derived by HKDF-SHA-256 from `ORON_AGENT_RUNTIME_TRANSFER_KEY` and the transfer ID, with a random 96-bit IV and the transfer ID, index and plaintext size as associated data. A row altered, moved to another index or transfer, or opened with another key fails and the commit returns `422`. Retries are recognised by an HMAC under a second derived key, so no plaintext digest is stored. The key is used for nothing else and is distinct from the signing secret and the provider key. Without a valid key the part and commit paths return `404`. The key protects the database at rest; the function that holds it still sees plaintext.

**Cleanup does not depend on traffic.** `GET /internal/cleanup` with `Authorization: Bearer <CRON_SECRET>` removes expired nonces, parts and commit records in at most 8 passes of 512 nonces, 16 parts and 512 commits, reports what it removed and whether more remains, and reconciles stale sandboxes when the browser gate is on. Without `CRON_SECRET` it returns `404`. `vercel/vercel.json` declares 24 daily cron entries, one per hour slot, because Hobby cron jobs run at most daily and anywhere within their hour: an abandoned transfer is unreadable 120 s after its first part and deleted at the next sweep, under 2 hours later. The per-request sweep remains as well. The transfer paths are private in the same sense as the rest of the API: every request needs the shared signature. The Site sends parts of 3 MiB only when `ORON_AGENT_RUNTIME_TRANSFER=parts` and the envelope exceeds 3 MiB; without the setting it behaves as before.

## Replay protection

`runtime_nonces(nonce PRIMARY KEY, expires_at)`; a claim is one `INSERT ... ON CONFLICT DO NOTHING` and succeeds only if a row was written. Retention is 180 s after the signed timestamp (the acceptance window is at most 120 s wide, plus a margin), so a nonce cannot be reused while its signature is still valid. Expired rows are removed at most every 30 s per instance, 512 rows per pass. A store error returns `503` and nothing is forwarded. There is no entry cap, unlike the 8,192 in-process map.

Assumptions behind the retention:

- An instance accepts timestamp `T` only while its own clock is within `T ± 60 s`; a claim is deleted only when the deleting instance's clock is past `T + 180 s`. A deleted nonce is therefore unacceptable everywhere provided instance clocks differ by less than 120 s. Only instance clocks are used; the store's clock is not trusted.
- The store is linearizable for single statements, so one of several concurrent inserts of a nonce reports a row written.
- The signature covers the method, path and body, not the origin. A request signed for one runtime is valid at any runtime holding the same secret, and the runtimes do not share nonces. The Railway and Vercel runtimes must therefore use different secrets. On Vercel the runtime stays closed unless `ORON_AGENT_RUNTIME_RAILWAY_SECRET_SHA256` holds the SHA-256 of the Railway secret and the Vercel secret does not hash to it. This catches reuse of the declared secret; it cannot prove the declared digest is the one Railway really uses.

## Deadlines

Each request has one deadline (22 s for interpretation and website, 120 s for relay and transfer paths) and one abort signal, also fired by a caller disconnect. Reading the request body, the nonce claim, part admission, the commit, the provider call, the website read and every read of the provider's response wait on that signal. When it fires, a stalled body read is cancelled and released, a pending store call is abandoned and its result ignored, and the request ends with `504` (or the stream errors and the upstream body is cancelled). The signal is checked again immediately before the provider call, so nothing is dispatched after the deadline. A store statement already sent may still complete; its only effects are a consumed nonce or a part that expires.

## Chromium on Vercel Sandbox

Evaluated and implemented behind a gate; **not proven**, because a hosted sandbox cannot be exercised offline.

- The host resolves the registered origin to a public IPv4 first, then creates a sandbox from a named snapshot with a 60 s provider timeout and the tag `oron=agent-runtime-browser`.
- Egress is set at creation as provider network policy: only the exact hostname, GET and HEAD, with private and reserved ranges denied. The guest's own same-origin request filter is a second layer.
- The guest gets the guest script and the URL only: no environment, API key, signing secret or store access.
- Packages are pinned: `playwright-core` 1.65.1 (the guest refuses another version), `@vercel/sandbox` 5.0.0, `@libsql/client` 0.18.0, `next` 16.4.6.
- Cleanup stops the exact sandbox in `finally` with its own 10 s limit. If the stop is not confirmed the request fails and evidence is withheld. `reconcileSandboxes` stops stale tagged sandboxes; nothing schedules it yet.

The gate is two settings, both required: `ORON_AGENT_RUNTIME_BROWSER=vercel-sandbox` and `ORON_AGENT_RUNTIME_SANDBOX_SNAPSHOT`. Without them a registered origin returns `422` and API readers still work.

## Installed Sandbox SDK contract

`@vercel/sandbox` 5.0.0 is pinned (5.1.0 is the current release; it changes one unrelated dependency and has the same `@vercel/oidc` pin). `vercel/tests/sandbox-contract.test.mjs` drives the adapter through the real installed SDK with every HTTP request intercepted and synthetic credentials. No sandbox is created. The answers are synthetic but pass the SDK's own response validators.

| Assumption | Status |
| --- | --- |
| `Sandbox.create` accepts a snapshot source, `timeout`, `resources.vcpus`, `persistent: false`, `tags`, `networkPolicy`, `signal` | matches installed types; request observed: `POST /v3/sandboxes` with those fields and no `env` |
| Egress policy shape: `allow: { host: [ {match.method, transform}, {response: 403} ] }`, `subnets.deny` | accepted by the installed client-side validator and sent unchanged; a rule with both `transform` and `response` is refused before any request |
| One tag scopes the candidate's sandboxes; `Sandbox.list({ tags })` filters by it | matches installed types (one tag filter only); request observed: `GET /v2/sandboxes?project=...&tags=oron:agent-runtime-browser` |
| Listed items carry `name`, numeric `createdAt`, `status` | matches the installed response validator |
| `Sandbox.get({ name, resume: false })` does not resume | request observed with `resume=false`; behaviour of the service not verified |
| `stop()` confirms the sandbox stopped | **did not match**: the installed SDK sends one `POST .../sessions/<id>/stop` and returns the session as answered, which may be `stopping`. The adapter now polls `Sandbox.get` until the status leaves `stopping`, bounded by the cleanup signal, and reports failure otherwise. Reconciliation also covers sandboxes listed as `stopping` |
| `runCommand({ cmd, args, signal })` bounds the guest | **incomplete**: a signal only abandons the call. The installed SDK has `timeoutMs`, enforced in the sandbox; the adapter now sends it (`timeout: 18000` observed) |
| `writeFiles` and `stdout()` | match installed types; requests observed |
| Authentication by the function's OIDC identity | installed code path read, not exercised (the test passes a synthetic token) |
| The network policy is enforced by the provider, private ranges are unreachable, GET/HEAD matching works on TLS traffic | documentation only |
| Tags, list filtering and stop behave as the validators imply on the service | documentation only |
| Snapshot contents and start time | documentation only |

## Site destination approval

The signature binds the path, not the origin, so the Site fixes the destination before it signs.

- Without `ORON_AGENT_RUNTIME_HOST` the runtime is the existing Railway service, exactly as before. The destination may not be a `vercel.app` host or the declared Vercel origin, and part transfer is refused.
- With `ORON_AGENT_RUNTIME_HOST=vercel`, `ORON_AGENT_RUNTIME_URL` must equal the one origin in `ORON_AGENT_RUNTIME_VERCEL_ORIGIN`, which must be a bare `https` origin and not a `railway.app` host.
- Any mismatch throws in `agentRuntimeConfig`, before a body is built or signed. Interpretation, relay and website calls all pass through it.

Cutover is four Site values changed together: URL, secret (the new Vercel one), `ORON_AGENT_RUNTIME_HOST=vercel` with the approved origin, and `ORON_AGENT_RUNTIME_TRANSFER=parts`. Rollback restores the Railway URL and secret and removes the host and transfer settings. A half-applied change in either direction sends nothing.

## Settings (all absent by default; absent or invalid means every path returns 404)

| Setting | Meaning |
| --- | --- |
| `ORON_AGENT_RUNTIME_HOST=vercel` | required switch |
| `ORON_AGENT_RUNTIME_SECRET` | at least 32 characters |
| `OPENAI_API_KEY` | runtime-held provider key |
| `ORON_AGENT_RUNTIME_DATABASE_URL`, `ORON_AGENT_RUNTIME_DATABASE_TOKEN` | hosted libSQL store |
| `ORON_AGENT_RUNTIME_RAILWAY_SECRET_SHA256` | required on Vercel; the Vercel secret must not hash to it |
| `ORON_AGENT_RUNTIME_TRANSFER_KEY` | 32 random bytes, base64url; absent closes the part paths only |
| `CRON_SECRET` | at least 32 characters; absent closes `/internal/cleanup` only |
| `ORON_AGENT_RUNTIME_ENV` | must equal `VERCEL_ENV` on Vercel |
| `ORON_AGENT_RUNTIME_FIXTURE_STORE`, `ORON_AGENT_RUNTIME_FIXTURE=local-only` | disposable SQLite; refused on Vercel |
| `ORON_PLAYWRIGHT_ORIGINS` | registered browser origins |
| `ORON_AGENT_RUNTIME_BROWSER`, `ORON_AGENT_RUNTIME_SANDBOX_SNAPSHOT` | browser gate |
| Site: `ORON_AGENT_RUNTIME_TRANSFER=parts` | send large relay envelopes in parts; Vercel mode only |
| Site: `ORON_AGENT_RUNTIME_HOST=vercel`, `ORON_AGENT_RUNTIME_VERCEL_ORIGIN` | Vercel mode and its one approved destination |

## Verification (fixtures only)

Stubbed OpenAI and public sites, synthetic payloads and keys, disposable SQLite files, a fake Sandbox provider and fake Chromium.

| Command | Covers |
| --- | --- |
| `agent-runtime-service`: `npm ci && npm test` | the 10 original Railway tests unchanged, plus 25 for the web handler: concurrent distinct parts at the global and per-transfer bounds, encryption at rest and its bindings, cleanup with no traffic, deadline on a stalled body, slow claim, slow commit, late provider and stalled stream, distinct-origin secrets, replay across two instances and a cold start, concurrent claims, tampered, stale and unsigned requests, store failure, retention and bounded sweep, interpretation and relay policy, fixed destination, streaming, cancellation, part transfers (races, conflicts, expiry, capacity), Node and web responses compared, sandbox egress policy, no credentials in the guest, cleanup and reconciliation, version pin, website rules, closed-by-default composition, browser gate |
| `agent-runtime-service/vercel`: `npm ci --ignore-scripts && npm run build && node --test tests/compiled.e2e.mjs` | the compiled Next route under two `next start` processes sharing one SQLite file: closed by default, replay across processes, ten four-way races on one nonce, true streaming, cancellation reaching the provider stub, a 9 MiB envelope in parts across both processes with a commit race, API reader, browser gate closed, ciphertext in the store file, 40 distinct parts offered across both processes stopping at 64 MiB, the cleanup route's bearer check and removal of expired parts with no signed traffic |
| `agent-runtime-service/vercel`: `npm test` | the adapter through the installed Sandbox SDK with intercepted requests: create, write, run, stop with polling, list by tag, stop of a listed sandbox, a refused malformed rule, a stop that never completes |
| `site`: `tests/agent-runtime-parts.test.ts`, `tests/interpretation-model.test.ts`, `npm run test:backend`, `tsc`, `npm run build` | the Site caller against the real web handler; wrong origins, half-applied cutover and rollback refused with nothing signed or sent; complete cutover and rollback; and no regression |

Counts for the last run are in [PROGRESS.md](PROGRESS.md).

## Not verified, required before hosted use

1. A hosted libSQL database: that the conflict-ignoring insert reports rows written correctly under real concurrency, latency per claim, and 4 MB BLOB writes. If part writes are too slow or large, move parts to a private object store behind the same port.
2. Vercel ingress and streaming on a private preview: 4.5 MB enforcement against 3 MiB and 4,000,000-byte parts, event-stream flush, and that a caller disconnect aborts the function's upstream request.
3. Function duration: the relay allows 120 s; the route asks for 300 s, the Hobby maximum.
4. Vercel Sandbox: that `@vercel/sandbox` 5.0.0 accepts the drafted network policy, tags, `list` and `stop` calls (the adapter in `vercel/lib/sandbox.mjs` is written from the documentation and has never run against the service); that the policy really blocks other hosts and private ranges; a snapshot holding `playwright-core` 1.65.1 and its Chromium; cold-start time inside the 22 s website budget; a scheduled reconciliation. Hobby allows 5 CPU-hours, 5,000 creations and 10 concurrent sandboxes a month.
5. Dependency override: `@vercel/sandbox` 5.0.0 and 5.1.0 pin `@vercel/oidc` 4.0.0, whose `@vercel/cli-config` 0.3.1 carries zod 4.1.11 (GHSA-mrhx-c7xc-m3w5, fixed in zod 4.6.6). No Sandbox release carries the fix, so `package.json` overrides that one dependency to `@vercel/oidc` 4.0.9 (same 4.0 line, already in the tree through `@vercel/drives`); `npm audit` reports 0. The override is not a vendor-supported combination: token retrieval through 4.0.9 has to be confirmed on a deployment, and the override removed once Sandbox pins a fixed version.
6. Vercel project settings: root `agent-runtime-service/vercel` with files outside the root included, private environment values, deployment protection that still lets the Site's signed calls through.
7. Cutover and rollback as described under Site destination approval. The two runtimes do not share nonces, which is safe because a request is signed for one path and sent to one origin, and the Vercel runtime refuses to open with the declared Railway secret. Generate a new secret for Vercel and give the Site that secret with the Vercel URL in one change.
8. Cleanup schedule: that Vercel accepts the 24 cron entries, sends `CRON_SECRET` as the bearer, and when it fires them; cron runs only on production deployments. An existing database created from `b7d6682` needs its `runtime_transfer_parts` table dropped, since the columns changed.
9. Single-statement admission on hosted libSQL under real concurrency (the fixture uses SQLite, in one process and across two).
10. Comparison with what Railway actually runs, once its deployed commit is known.
