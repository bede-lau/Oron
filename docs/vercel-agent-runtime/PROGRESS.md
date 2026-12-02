# Vercel agent runtime candidate: progress

Branch `codex/oron-vercel-agent-runtime`, started at GitHub `6d26b5860293` (main, "Merge pull request #217"). Separate from the scheduler candidate (`codex/oron-vercel-scheduler`, reviewed at `5f41f2f`, queued for integration). Do not touch `computer-executor/` or `cloud-computer/`.

## Source record

`agent-runtime-service/` tree at the start commit: `31e2aa9efc4b668e0598a75b364fd8528f07afa8`. The deployed Railway image and source commit are unverified, so nothing here claims equivalence to live.

| Blob | File |
| --- | --- |
| eda4e414f688460786c77d17910591109a4e33bd | AGENTS.md |
| ea1318f8990184f80da1931d921f3a880565d50a | Dockerfile |
| c8cd742f61e12d92753f54caa5147a7b0c182587 | README.md |
| c10456458130df47bdd278277b90d4504f3e9c94 | auth.mjs |
| 73e4c555286e29f62134762b920ba5c43fb77fa3 | chromium-lease.mjs |
| 569be4f77adf6a1eba5ed6341dbf624dd3e6ade6 | index.mjs |
| f7cfc47b353ac2475a0238b3b44a7fa1012e72f6 | openai-relay.mjs |
| 7f4b87e222901dc3fac6733f930f1a3568f55fea | package-lock.json |
| 9ee4e03745585e2ba977023491b0fdd3e4898843 | package.json |
| 1e780723b0a40c8fe6a5e79a9591a5a1aec81b56 | public-apis.mjs |
| 62a9c3a207528f65eabe6f5f76d34b204ebb909b | runtime.test.mjs |
| e6496a242657b76aca44ec4a7a1360fb71bd0ac9 | website.mjs |

## Contract read from source (to preserve)

- Auth (`auth.mjs`): headers `x-oron-timestamp` (13 digit ms), `x-oron-nonce` (36 char uuid), `x-oron-signature` (hex HMAC-SHA256 of `ts.nonce.POST.path.` + raw body), skew 60 s, secret 32+ chars; nonce cache is an in-process Map capped at 8,192, so the README says run one instance. This is what must become an atomic durable claim.
- Routes (`index.mjs`): `GET /healthz`; signed `POST /v1/interpretation` (body cap 512 KiB, role allow list of 15 roles, model must match `gpt-6.1-terra` with optional date suffix, no stream/background/previous_response_id, at most 32 function tools, `store:false` forced, response cap 2 MiB, fixed endpoint `https://api.openai.com/v1/responses`, redirect error, 22 s deadline); signed `POST /v1/openai` (body cap 16 MiB, 120 s deadline, `openAIRoute` allow list: POST `/v1/responses`, `/v1/decisions`, `/v1/audio/transcriptions`, `/v1/agents/sessions`; sessions GET/DELETE; events GET/POST; items GET with after/limit/order; accept only `text/event-stream`; idempotency key pattern; audio is base64 multipart; `OpenAI-Beta: agents=v1` on agents; redirect manual; response streamed through with a 16 MiB cap, passing content-type, retry-after, x-request-id); signed `POST /v1/website` (`{url}`, 422 on failure).
- Website (`website.mjs`, `public-apis.mjs`, `chromium-lease.mjs`): exact https origin, no port, credentials, query, hash or IP literal; API reader first (GitHub public repo metadata via api.github.com, 256 KiB cap); otherwise origin must be in `ORON_PLAYWRIGHT_ORIGINS`; DNS must resolve only to public IPv4 (deny list of private ranges); Chromium launched with sandbox, host resolver mapped to NOTFOUND, every request fulfilled by the service through a pinned-IP https fetch (same origin, GET/HEAD, no query, at most 24 requests, 1 MiB per resource, redirects refused), websockets closed, evidence title 512 and text 16,000 chars; Chromium process owned by a lease that closes or kills and verifies exit.
- Site callers (`site/lib/oron/agent-runtime-client.ts`, `openai-runtime-fetch.ts`, `interpretation-model.ts`): sign with WebCrypto, `redirect:manual`, envelope cap 16 MiB for `/v1/openai` (audio transcription is sent as base64 multipart inside JSON).

## Known platform constraint

Vercel Functions accept request bodies up to 4.5 MB (docs read 2026-12-02), so the 16 MiB relay envelope cannot arrive in one request. 512 KiB interpretation and website requests fit. A bounded private alternative is needed only for relay envelopes above the ingress limit; first find the largest size a supported live caller can produce (audio and image limits in `site/`).

## Plan (not started)

1. Extract the service into host-neutral modules reused by both the Railway server and a Vercel route, without changing the primary app composition.
2. Durable nonce claim port (atomic insert, retention sweep) replacing the Map; closed-by-default production settings.
3. Streaming and cancellation through a web `Response` stream.
4. Large relay request alternative, bounded and private, only as far as caller sizes require.
5. Chromium: evaluate Vercel Sandbox with provider-enforced egress, no credentials in the guest, pinned packages, exact cleanup; keep an explicit gate if it cannot be proven offline.
6. Tests: compiled Node/Next route, two instances sharing the durable store, stubbed OpenAI and public sites only.
7. Docs: source, build and test coverage, outstanding hosted requirements.

## Checkpoints

1. Branch created; source tree recorded; contract and callers read. No source edit yet.
2. Caller sizes read from `site/` (source limits, not measured traffic): voice notes up to 4 MiB of audio (`VOICE_LIMITS.maxBytes`), sent as base64 multipart inside the JSON envelope, about 5.6 MB; chat attachments up to 5 files, 4 MiB each, 6 MiB combined (`attachment-types.ts`), plus up to 2 history attachments of 4 MiB, sent as base64 inside Responses requests, so about 8 MB and above; inbox and Telegram images up to 4 MiB; `social-link.ts` relay audio up to 3,000,000 bytes. Interpretation (512 KiB) and website requests fit a single Vercel request. Conclusion: `/v1/openai` needs a bounded private multi-request path for envelopes above the 4.5 MB ingress limit, up to the existing 16 MiB cap; everything else stays one request. 19 Site modules call `fetchOpenAI`; the only client seam is `site/lib/oron/openai-runtime-fetch.ts` and `agent-runtime-client.ts`.
3. Design intent for the large path (to implement): signed part uploads (each part well under 4.5 MB, bound to one transfer id, index, size and digest, stored in the durable private store with a short TTL), then a signed commit that names the transfer, total size and digest; the runtime reassembles, verifies, deletes the parts, and runs the unchanged `/v1/openai` validation and streaming. Caller selects it only when the envelope exceeds the single-request bound. Parts are never forwarded anywhere except the fixed OpenAI destination.
4. Decisions taken: the candidate stays inside `agent-runtime-service/` as its own Vercel project (Next app in `agent-runtime-service/vercel/`, own package.json and lock, so the Railway image inputs `package.json`/lock/Dockerfile are unchanged). Sibling branches use libSQL over HTTP for the hosted store (`@libsql/client` 0.18.0), so the durable port is SQL. `@vercel/sandbox` 5.1.0 was published 2026-12-01; pin 5.0.0 (2026-11-25) if its network policy types include per-domain rules. Docs read 2026-12-02: function body 4.5 MB (20 MiB beta needs Pro), Hobby max duration 300 s, Sandbox Hobby 5 CPU-h, 420 GB-h, 5,000 creations, 10 concurrent, 45 min session.
5. Saved edits (Railway `npm test` 10 pass after them): `auth.mjs` exports pure `signedClaim`; new `policy.mjs` (limits, roles, Terra rule, `interpretationBody`) used by `index.mjs`; `openai-relay.mjs` exports response limit and header list; new `public-address.mjs` (address policy, `websiteReader`, pinned fetch, `publicIPv4`) with `website.mjs` re-exporting and keeping `readWithPlaywright`; new `durable-store.mjs` (nonce claim, retention sweep, transfer parts and single commit); new `web-runtime.mjs` (web `Request` to `Response` handler, streaming relay, parts and commit routes). Not yet tested: durable-store, web-runtime. Next: sandbox browser adapter and guest script, compositions, Next app, Site caller part transfer, tests, docs.
6. Saved: `sandbox-guest.mjs`, `sandbox-browser.mjs`, `vercel-composition.mjs`, `vercel/` (package.json pinning next 16.3.4, react 19.2.6, @libsql/client 0.18.0, @vercel/sandbox 5.0.0; `app/[...path]/route.js`; `lib/libsql.mjs`, `lib/fixture-sql.mjs`, `lib/sandbox.mjs`; next.config.mjs; vercel.json) and `vercel-runtime.test.mjs` (21 tests). `node --test` in `agent-runtime-service`: 31 pass (10 existing + 21 new). Not yet done: `npm install` lock in `vercel/`, Next build, compiled two-instance e2e, Site caller part transfer, docs.
7. Committed `11`-file extraction as the second commit. `vercel/` now pins next 16.4.6 instead of the Site's 16.3.4, because `npm audit` lists a critical next/og advisory and others for 16.0.0 to 16.4.4; the remaining audit finding is zod inside `@vercel/oidc` (dependency of `@vercel/sandbox`). `next build` (Turbopack) compiles the route with `turbopack.root` and `outputFileTracingRoot` set to `agent-runtime-service/`. Next: `vercel/tests/compiled.e2e.mjs` (two `next start` processes, one SQLite file, fetch preload forwarding api.openai.com and api.github.com to a local stub), Site caller part transfer, docs.
8. Saved `vercel/tests/stub-upstream.mjs` and `vercel/tests/compiled.e2e.mjs`. After `npm run build` in `agent-runtime-service/vercel`, `node --test tests/compiled.e2e.mjs`: 2 pass (closed by default; two `next start` processes sharing one SQLite file: replay, 10 nonce races, streaming, cancellation, 9 MiB part transfer, website gate). Remaining: Site caller part transfer behind an off-by-default setting, Site tests, docs (README, architecture, design, decisions, status), final full runs, push.
9. Saved Site caller change: `site/lib/oron/agent-runtime-client.ts` (`sendAgentRuntime` accepts bytes; `sendAgentRuntimeInParts`; `ORON_AGENT_RUNTIME_TRANSFER=parts`, off by default), `openai-runtime-fetch.ts` (parts only when on and envelope above 3 MiB), `store.ts` env type, new `site/tests/agent-runtime-parts.test.ts` (1 pass, Site caller against the real web handler). Still to run: site tsc, eslint on changed files, `tests/interpretation-model.test.ts`, full `npm run test:backend`, site build; then docs (agent-runtime-service/README.md, docs/agent-runtime/{architecture,design,decisions,status}.md, docs/vercel-agent-runtime/README.md), commit, push branch `codex/oron-vercel-agent-runtime`.
10. Saved docs: `docs/vercel-agent-runtime/README.md`, appended sections in `docs/agent-runtime/{architecture,design,decisions,status}.md`, `docs/{architecture,design,decisions}.md`, `agent-runtime-service/README.md`. Site `tsc` and eslint on changed files clean; `tests/agent-runtime-parts.test.ts` + `tests/interpretation-model.test.ts` 18 pass. Full `npm run test:backend` and `npm run build` running (logs `/tmp/site-backend.log`, `/tmp/site-build.log`). Then: final clean runs, record counts, commit, push.
11. Final runs (Node 24, fixtures only): `agent-runtime-service` `npm ci && npm test` 31 pass, 0 fail; `vercel/` `npm ci --ignore-scripts`, `npm run build` compiled, `npm run test:compiled` 2 pass; `site` `npm run test:backend` 3649 tests, 3631 pass, 0 fail, 18 skipped; `tsc --noEmit`, eslint on changed files and `npm run build` exit 0. No path under `computer-executor/`, `cloud-computer/` or `scheduler-service/` changed. Not deployed; nothing hosted verified.
