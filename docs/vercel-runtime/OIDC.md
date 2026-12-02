# Vercel host sign-in: provider-configured OIDC session

Status: **implemented and verified against a synthetic issuer only.** Branch `codex/oron-vercel-oidc`, from `codex/oron-vercel-identity` at 7e62539. No provider is chosen or registered. No live setting, credential or data was used. Nothing is deployed. Off unless explicitly configured.

This sign-in establishes who is at the browser. It is not Google data connector consent and grants no access to any data source; that consent stays where it is today.

## What exists

| Piece | File | Does |
|---|---|---|
| Settings | `site/lib/host/oidc/config.ts` | Parses the provider setting. No discovery: only the configured token endpoint and key set address are ever called. |
| Flow | `site/lib/host/oidc/flow.ts` | Authorization code with PKCE S256; one-use state and nonce tied to the starting browser; token exchange; ID token checks with jose. |
| Session | `site/lib/host/oidc/session.ts` | Opaque cookie, server-side row, bounded life, sign-out and per-account revocation. |
| Routes | `site/lib/host/oidc/http.ts`, `site/app/host-auth/[action]/route.ts` | `GET /host-auth/signin`, `GET /host-auth/callback`, `GET` and `POST /host-auth/signout`. 404 without a runtime. |
| Link settings | `site/lib/host/oidc/link-settings.ts` | Account-link configuration, target and public keys for the new host. |
| Composition interface | `site/lib/host/oidc/runtime.ts`, `site/lib/host/identity-link/runtime.ts` | A composition root may export `hostAuth(request)` and `identityLink(request)`. Sites exports neither. |
| Composition root | `site/lib/host/vercel/oidc-composition.ts` | Re-exports `composition.ts` and adds `hostAuth`, `identityLink`, and overrides `trustedIdentityHeaders`, `accessRoute`, `env`. |
| The one hook | `site/next.config.ts` | Under `ORON_HOST=vercel`, `ORON_HOST_AUTH=oidc` at build time aliases `cloudflare:workers` to the root above. Otherwise the build is as before. |

Not edited: `lib/host/vercel/composition.ts`, `lib/host/persistence`, `lib/host/cutover`, `lib/oron/store.ts`, `lib/host/identity.ts`, `app/chatgpt-auth.ts`.

## Rules the code enforces

- **Identity is (issuer, client, subject) from a verified ID token.** No email or profile claim is read, stored or used. The application sees the fixed display value `account@linked.invalid`.
- **No Oron identity without a link.** A signed-in provider account with no mapping is nobody to the application. A mapped account is its canonical owner or student ID.
- **Students.** A linked student gets only their own ID. Whether it may act is decided per request by the existing `studentWorkspace` grant check; revoking the grant stops the student while the link and session remain.
- **Attempt.** State, nonce and PKCE verifier are random and stored server side under a digest of the state. The browser holds a separate random value in `__Host-oron-oidc-<attempt>`. The callback checks expiry and that cookie first, then spends the attempt by compare-and-delete, then exchanges the code. A callback from another browser does not spend it.
- **ID token.** Signature by a key from the configured key set; algorithm from the configured list (asymmetric only); exact issuer; this client as audience (and as `azp` when present or when there are several audiences); the attempt's nonce; `exp`; `iat` not in the future; a non-empty subject.
- **Key rotation.** The key set is cached for 10 minutes. An unknown key ID causes one refetch, at most once per 30 seconds.
- **Session.** `__Host-oron-session` holds a random value; the row is keyed by its digest. Life is the earliest of the configured life, 7 days, and the ID token's `exp`. A session made under another issuer or client is not accepted. Sign-out deletes the row; `revokeSubjectSessions` ends all sessions of one account.
- **Tokens.** Never stored, logged, returned or put in an address. The access token is not read at all.
- **Redirects.** The browser is sent only to the configured authorization endpoint and to local paths. `return_to` is reduced to a same-origin path; anything else becomes `/`.
- **Requests in.** Sign-out is a same-origin JSON POST with an exact `Origin`. Opening a page signs nobody out. Caller-supplied `oai-authenticated-*` headers are never copied.
- **Allocation.** Starting sign-in removes up to 200 expired attempts, then inserts only while unexpired attempts are under `maxOutstandingAttempts` (default and ceiling 2000) in one conditional statement; otherwise 429 with `Retry-After` and no row. Creating a session removes up to 200 expired sessions.
- **Disabled by default.** Without `ORON_HOST_AUTH=oidc` at run time the root behaves as `composition.ts`. With it, a missing or invalid provider setting, or no store, gives 404 on every sign-in and link route and an empty identity; there is no fallback to the preview session.

## Settings (names only; the owner supplies values)

| Name | Where | What |
|---|---|---|
| `ORON_HOST_AUTH` | Vercel build and runtime | Must be `oidc` to select and activate the root. |
| `ORON_OIDC_CONFIG` | Vercel runtime | JSON: `issuer`, `authorizationEndpoint`, `tokenEndpoint`, `jwksUri`, `clientId`, `algorithms`, `origin`, `sessionTtlMs`; optional `scopes`, `flowTtlMs`, `clockSkewMs`, `maxOutstandingAttempts`. |
| `ORON_OIDC_CLIENT_SECRET` | Vercel runtime, secret | Optional; only for a provider that requires one with PKCE. |
| `ORON_IDENTITY_LINK_CONFIG` | Vercel runtime | The same link configuration JSON as Sites (`IDENTITY.md`). Its provider entry must equal the OIDC issuer and client; its target origin must equal `origin`. |
| `ORON_IDENTITY_LINK_KEYS` | Vercel runtime | JSON list of `{ keyId, jwk (public Ed25519), notBefore, notAfter, revoked? }`. A private key in the list disables the link. |
| `ORON_IDENTITY_LINK_TARGET` | Vercel runtime | This host's target ID in the link configuration. |
| `STUDENT_JOURNAL_PARTICIPANTS` | Vercel runtime | Enrollment, the same value as Sites. Passed through by this root in sign-in mode only. |
| `IDENTITY_LINK_CONFIG`, `IDENTITY_LINK_SIGNING_KEY` | Sites | Unchanged from `IDENTITY.md`. |

## Owner steps (none done)

1. **Provider account owner:** choose the provider; register a client of type web application with redirect address `<new host origin>/host-auth/callback`, authorization code grant, PKCE S256, scope `openid` only. Record issuer, the three endpoint addresses, client ID and signing algorithms.
2. **Vercel project member:** enter the settings above for the intended environment and set `ORON_HOST_AUTH=oidc` for the build. Do not enter them before the durable store is the host's store (see flags).
3. **Sites owner:** the two Sites settings and the signing key, as in `IDENTITY.md`. The key must not pass through an agent.
4. **Vercel project member:** configure the platform's own rate limit on `/host-auth/signin` and `/host-auth/callback`. The store cap is host-wide, not per client.
5. **Operator:** decide the session life, and a procedure for calling `revokeSubjectSessions` (there is no route for it).
6. **Persistence session:** see the flags below.

## Flags for integration (open)

Update: the first four flags (store, storage dialect, write freeze, parity digest) are addressed on `codex/oron-vercel-integration`; see `INTEGRATION.md`. The list below is as it stood on the OIDC branch.

- **Store.** `auth()` uses the base root's `env.DB`. On this branch that is the synthetic fixture store: per instance, not durable. Sessions, attempts and link rows are lost on a cold start and not shared between instances. Nothing here has run on the persistence branch's durable binding.
- **Storage dialect.** The cap and purges use `json_extract`, `INSERT ... SELECT ... WHERE (SELECT COUNT(*))`, and `DELETE ... WHERE key IN (SELECT ... LIMIT ?)` on `keys`. They pass on the fixture D1. They must be run on the durable adapter.
- **Write freeze.** Sign-in, sign-out, linking and cleanup are writes to `keys`. Under the cutover fence they would be refused. Whether that is wanted is undecided.
- **Parity digest.** `host-oidc:`, `host-session:` and `identity-link:` rows exist only on the new host and must be excluded from the per-row comparison in `MIGRATION.md`.
- **Merge.** `composition.ts` is edited by the persistence and write-freeze branches. This branch does not touch it; `oidc-composition.ts` only imports its public exports (`env`, `trustedIdentityHeaders`, `accessRoute`). The `env` override here adds one name; if the base allow list gains it, remove the override.
- **Preview session.** In sign-in mode the HS256 preview session is ignored, not removed.
- **Flood.** An attacker can hold all attempt slots for one attempt lifetime and keep sign-in closed. Only a per-client platform limit prevents that.
- **Not built:** provider logout or back-channel logout, refresh, unlink, a revocation route, a scheduled purge (cleanup runs on sign-in activity only).
- **Docs.** `docs/architecture.md`, `design.md` and `decisions.md` are not updated; they are outside this branch's scope.

## Checks actually run

Node v24.23.0, in `site/`, synthetic issuer and fixture store only. Loader means `node --experimental-loader ./tests/node-loader.mjs --test`.

| Command | Result |
|---|---|
| `npm run build` (Sites Worker) | exit 0; `/host-auth/:action` and `/account-link/:step` listed |
| `npm run build:vercel` | exit 0; `/host-auth/[action]` listed |
| `ORON_HOST_AUTH=oidc npm run build:vercel` | exit 0; same routes |
| Loader, `tests/oidc.test.ts` + `identity-link.test.ts` + `identity-link-http.test.ts` + `vercel-host-contract.test.ts` + `host-identity-sites.test.ts` | exit 0, 40 of 40 pass (11 are OIDC) |
| Loader, `tests/oidc-browser.e2e.ts` | exit 0, 4 of 4 pass, 0 skipped |
| Loader, `tests/identity-link-browser.e2e.ts` | exit 0, 4 of 4 pass, 0 skipped |
| `npx tsc --noEmit -p .` | exit 0 |
| `npx eslint` on the OIDC and link modules, both routes, `next.config.ts`, the OIDC tests | exit 0, no warnings |

Compiled host (`next start` on the `ORON_HOST_AUTH=oidc` build, plain HTTP on localhost, curl):

| Run-time settings | signin, callback, signout page, link begin, signout POST |
|---|---|
| mode not set | 404, 404, 404, 404, 404 |
| mode set, no provider setting | 404, 404, 404, 404, 404 |
| mode set, synthetic provider setting, no link setting | 303, 400, 200, 404, 403 |

In the third row the 303 went to the configured authorization endpoint with `response_type=code`, `scope=openid`, `state`, `nonce`, `code_challenge`, `code_challenge_method=S256`, and set one `__Host-oron-oidc-…` cookie (`Path=/; HttpOnly; Secure; SameSite=Lax`), with `cache-control: private, no-store`.

What the browser test covers (headless Chrome, temporary self-signed certificate, four local names on one port; the new host is the real `oidc-composition.ts` with the real route modules, `getChatGPTUser` and `studentWorkspace`):
- Sign-in at the issuer; host-only session cookie invisible to script; no code or state left in any address.
- Signed in but unlinked: the application sees nobody. The sign-in address offers the link.
- Owner and student link and are then seen as their legacy IDs; a forged identity header changes nothing.
- A mapped session at the sign-in address goes to its `return_to` (or `/` for a foreign address), not back to the link.
- Student grant revoked on this host: the student workspace is gone while link and session remain.
- Callback opened first in another browser is refused and the rightful browser still finishes; replays refused; one token exchange in total; a planted callback does not replace a session.
- A foreign site cannot sign anyone out or read anything; wrong audience, unsigned, and wrong issuer tokens give no session.
- Eight invalid or absent configurations give 404 on all routes and an empty identity; five link misconfigurations leave sign-in on and the link 404; changed client ID or issuer invalidates sessions.
- The host called only the configured token and key addresses; no stored row holds a token, the client secret or an email.

Mutations: seven against `tests/oidc.test.ts` (checkpoint 13) and four against the browser test (checkpoint 16) each fail a test. Removing only the sign-out `Origin` check fails `oidc.test.ts` but not the browser test.

**Not verified:** the sign-in or link flow on a compiled host (only status codes and the first redirect were observed there; the browser test loads the route modules behind a test server); the durable store, the cutover fence, or any combined branch; multiple real instances (the cap test uses separately loaded module copies on one fixture store); the Sites Worker runtime beyond its build; Safari or Firefox; any real provider, credential, data or hosted environment.

## Checkpoints

- Checkpoint 0 (plan, before any source edit). Scope owned here: new `site/lib/host/oidc/`, new `site/app/host-auth/[action]/route.ts`, new `site/lib/host/vercel/oidc-composition.ts`, one hook in `site/next.config.ts`, tests `site/tests/oidc-*.{test.ts,e2e.ts}`, this file. Not edited: `lib/host/vercel/composition.ts`, `lib/host/persistence`, `lib/host/cutover`, `lib/oron/store.ts`, `lib/host/identity.ts`, `app/chatgpt-auth.ts` (told Bede; waiting to hear if he prefers the hook inside composition.ts).
- Planned modules:
  - `oidc/config.ts`: parses one JSON setting plus an optional client secret setting. Fixed fields: issuer, authorization endpoint, token endpoint, JWKS address, client ID, allowed signature algorithms (asymmetric only), this host's origin, session lifetime cap. No discovery: only the configured token endpoint and JWKS address are ever fetched. Invalid or absent means every route is 404.
  - `oidc/flow.ts`: authorization code with PKCE S256. `begin` stores a one-use row (hash of state; nonce; PKCE verifier; hash of a browser-binding cookie; fixed redirect address; expiry) and returns the authorization address. `callback` requires the binding cookie, consumes the row atomically (one winner), exchanges the code with the verifier, verifies the ID token with jose (issuer, audience, `azp`, nonce, `exp`, `iat`, algorithm allow list, JWKS cached and refetched once on an unknown key ID for rotation), then creates the session. Tokens are never stored, logged or sent to the browser.
  - `oidc/session.ts`: opaque random session ID in a `__Host-` HttpOnly cookie; server row keyed by its hash holding issuer, audience, subject, a stable session ID, created and expiry times (bounded by the cap and by the ID token). Revocable: sign-out deletes the row; a per-subject generation row revokes all sessions of a subject.
  - `oidc/http.ts`: `GET /host-auth/signin`, `GET /host-auth/callback`, `POST /host-auth/signout` (same-origin fetch). Private, no-store, no-referrer. Return address is a same-origin path from an allow list, never from the provider response.
  - `vercel/oidc-composition.ts`: re-exports `composition.ts`, overrides `trustedIdentityHeaders` (session, then `linkedIdentityHeaders`, so the app sees only the canonical mapped ID), `accessRoute`, and adds `identityLink` (the `NewHostRuntime` for `app/account-link`). Selected in `next.config.ts` only when a build-time setting names it.
  - Storage: the existing D1-contract handle, `keys` table, prefixes `host-oidc:` and `host-session:`. No port change.
- Planned proof: a local synthetic OIDC issuer (test-only HTTPS server with its own keys), HTTP tests and a real-browser test (same Chrome driver as `tests/identity-link-browser.e2e.ts`): login, linking to the canonical owner and student IDs, replayed code and state, foreign origin, sign-out, key rotation, wrong issuer, audience, nonce and algorithm, and misconfiguration answering 404.
- Known overlaps reported to Bede: composition.ts is edited by the persistence and write-freeze branches; a write freeze would refuse sign-in writes; the `keys` parity digest in MIGRATION.md must exclude `host-oidc:`, `host-session:` and `identity-link:`.
- Checkpoint 1: wrote `site/lib/host/oidc/config.ts` (settings `ORON_OIDC_CONFIG`, optional `ORON_OIDC_CLIENT_SECRET`; validation; no discovery). Not compiled or tested yet. Next: `oidc/session.ts`.
- Checkpoint 2: wrote `site/lib/host/oidc/session.ts` (cookie `__Host-oron-session`, rows under `host-session:`, create, verify, end, revoke all of a subject, purge). Not compiled or tested yet. Next: `oidc/flow.ts` (begin and callback with PKCE, state, nonce, token exchange, ID token checks, key set cache).
- Checkpoint 3: wrote `site/lib/host/oidc/flow.ts` (`beginSignIn`, `completeSignIn`, key set cache with one refetch for rotation, `safeReturnPath`; rows under `host-oidc:`, cookie `__Host-oron-oidc-<attempt>`). Next: compile, then `oidc/http.ts` (routes), `vercel/oidc-composition.ts`, `app/host-auth/[action]/route.ts`, the `next.config.ts` hook, then tests with a local synthetic issuer.
- Checkpoint 4: wrote `site/lib/host/oidc/http.ts` (`hostAuthRoute`: signin, callback, signout page and POST; `requestIdentity`). Next: compile; `app/host-auth/[action]/route.ts`; `vercel/oidc-composition.ts`; `next.config.ts` hook; tests.
- Checkpoint 5: wrote `site/lib/host/oidc/runtime.ts` (reads an optional `hostAuth(request)` export of the composition root; none on Sites) and `site/app/host-auth/[action]/route.ts`. Compiles. Next: `vercel/oidc-composition.ts` (re-export `composition.ts`; export `hostAuth`, `identityLink`; override `trustedIdentityHeaders` with session then `linkedIdentityHeaders`; override `accessRoute` so `/signin-with-chatgpt` and `/signout-with-chatgpt` go to `/host-auth/*`), the `next.config.ts` alias hook behind a build-time setting, then tests: `tests/oidc.test.ts` (HTTP, local synthetic issuer through an injected fetch) and `tests/oidc-browser.e2e.ts` (Chrome, as in `tests/identity-link-browser.e2e.ts`).
- Checkpoint 6 (review of 0e2d828, two gaps): `completeSignIn` now checks expiry and the browser cookie before the compare-and-delete, so a wrong-browser callback no longer spends the attempt; the verified `exp` is carried as `tokenExpiresAt` and `createSession` caps the session at the earliest of configured life, hard cap and token expiry; `boundedJson` counts bytes while reading. Compiles; untested. Tests owed: wrong-browser callback then valid callback succeeds; concurrent bound callbacks exchange once; short-lived ID token against a longer configured life; oversized token and key set responses. Then continue from checkpoint 5's list (`vercel/oidc-composition.ts`, `next.config.ts` hook, `tests/oidc.test.ts`, `tests/oidc-browser.e2e.ts`).
- Checkpoint 7 (readiness review of 55579fa): `beginSignIn` now purges up to 200 expired attempts and inserts only while the count of unexpired attempts is under `maxOutstandingAttempts` (default and ceiling 2000) in one conditional statement, else the route answers 429 with `Retry-After` and writes nothing; `createSession` purges up to 200 expired sessions. Both purges are bounded `DELETE ... LIMIT`. Compiles; untested. Limit to record honestly: the cap is host-wide, so a flood can hold sign-in closed for one attempt lifetime; per-client throttling needs the platform's own rate limit, an owner step. Tests owed in addition to checkpoint 6: cap and cleanup across separately loaded module instances on one store; an expired attempt refused whether or not it was purged.
- Checkpoint 8: wrote `site/lib/host/oidc/link-settings.ts` (`ORON_IDENTITY_LINK_CONFIG`, `ORON_IDENTITY_LINK_KEYS`, `ORON_IDENTITY_LINK_TARGET`; public keys only), `site/lib/host/vercel/oidc-composition.ts` (re-exports `composition.ts`; `hostAuth`, `identityLink`, `trustedIdentityHeaders`, `accessRoute`; active only when `ORON_HOST_AUTH=oidc`) and the one hook in `site/next.config.ts` (alias chosen by `ORON_HOST_AUTH` at build time). `composition.ts`, persistence, cutover and store untouched. Untested. Next: tsc and eslint, `tests/oidc.test.ts`, `tests/oidc-browser.e2e.ts`, both builds.
- Checkpoint 9: wrote `site/tests/oidc-synthetic-issuer.ts` (test-only issuer: authorize, token with PKCE, key set, rotation, tamper switches). Next: `tests/oidc.test.ts`.
- Checkpoint 10 (composition review of 8245de2): `accessRoute` sign-in now resolves the mapping of the verified session: mapped goes to the safe `return_to` (or `/`), signed-in and unmapped goes to `/account-link/begin` when the link is configured, signed-out goes to provider sign-in. Compiles; untested; a real-route regression is owed.
- **Integration flag (open).** `auth()` takes its store from the base composition's `env.DB`. On this branch that is the synthetic fixture store, which is per instance and not durable, so sessions, attempts and link rows are lost on a cold start and are not shared between instances. Nothing here has run against the persistence branch's durable binding or the cutover fence. Before any hosted use: run the OIDC and link tests on the combined durable binding; decide what a write freeze does to sign-in, sign-out and linking (they are writes to `keys`); exclude `host-oidc:`, `host-session:` and `identity-link:` from the parity digest.
- Checkpoint 11: wrote `site/tests/oidc.test.ts` (11 tests). Not run yet.
- Checkpoint 12: first run of `tests/oidc.test.ts`: 10 of 11 pass; the failure was real (a token issued in the future was accepted, jose does not check that by default). Added an explicit `iat` check in `flow.ts`. Rerun next.
- Checkpoint 13: `tests/oidc.test.ts` 11 of 11 pass after the `iat` fix; seven mutations (binding check, token-expiry cap, store cap, attempt expiry, nonce, sign-out origin, conditional consume) each fail a test. Wrote `tests/e2e-chrome.ts` (the Chrome driver copied from the identity browser test, host names as a parameter). Next: `tests/oidc-browser.e2e.ts` with the real `oidc-composition.ts` as the new host's composition root.
- Checkpoint 14: `oidc-composition.ts` now also overrides `env` to pass `STUDENT_JOURNAL_PARTICIPANTS` through in sign-in mode only (the base root exposes no enrollment setting, so a student could never be authorized on this host). This is a composition decision in my root, flagged for the persistence session. Untested. Next: the browser test.
- Checkpoint 15: wrote `site/tests/oidc-browser.e2e.ts` (4 tests; the real `oidc-composition.ts` is the new host's `cloudflare:workers`; real HTTPS to a local synthetic issuer; Chrome). Not run yet.
- Checkpoint 16: `tests/oidc-browser.e2e.ts` 4 of 4 pass, 0 skipped (first run, then again after the type fix). Mutations against it: sending a mapped session to the link, removing the mode gate, giving an unlinked session its provider subject as ID, and removing the browser-binding check each fail a browser test. Removing only the sign-out Origin check does NOT fail the browser test (a foreign page can only send form or text content types, which the content-type check already refuses); that check is covered by `tests/oidc.test.ts` only. Next: both builds, the build with `ORON_HOST_AUTH=oidc`, eslint, the earlier focused tests, then the final document.
- Checkpoint 17: both builds, the `ORON_HOST_AUTH=oidc` build, compiled-host probes, 40 focused tests, both browser tests, tsc and eslint run; results recorded above. Document rewritten into its final shape.
