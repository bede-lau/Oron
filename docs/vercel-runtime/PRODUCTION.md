# Vercel production composition (review branch)

Status: **implemented and fixture-verified only.** Branch `codex/oron-vercel-production`, from the integration candidate. Nothing here has run against a hosted store, a real provider, a real credential or a deployment, and no production setting exists. The evidence section says exactly what ran.

## What it is

A third composition root for the Vercel host, `site/lib/host/vercel/production-composition.ts`, selected at build time by `ORON_HOST_MODE=production` (`next.config.ts`). It is separate from the two preview roots (`composition.ts`, `oidc-composition.ts`): no fixture store, no preview session, no synthetic mode, and neither kind of root can stand in for the other. The root is a thin binding; the behaviour is in `site/lib/host/production/` (`config.ts`, `control.ts`, `host.ts`) and takes its settings and its store connector as arguments so it can be exercised with synthetic stores.

It reuses, unchanged: the libSQL and private Blob factory (`vercel/hosted-connect.ts`) with the host-private transport, the restore-pair certification (`persistence/rehearsal.ts`, `persistence/gate.ts`), provider sign-in and the account link (`oidc/`, `identity-link/`), and the durable freeze (`cutover/`).

## Closed by default

The host is closed (no storage, no identity, sign-in and link routes not found, no setting readable) unless all of these hold:

| Condition | Setting names (no values are recorded anywhere) |
|---|---|
| The deployment is the platform's production environment | `VERCEL_ENV` |
| The build and the run both name this mode | `ORON_HOST_MODE` |
| A stage is named: `staged` or `active` | `ORON_PRODUCTION_STAGE` |
| The configured host name equals the project's production host | `ORON_PRODUCTION_HOST`, `VERCEL_PROJECT_PRODUCTION_URL` |
| The request is addressed to that host name (identity and sign-in only) | request `Host` |
| The owner the store must belong to is named | `ORON_PRODUCTION_OWNER` |
| The store settings are valid | `ORON_PERSISTENCE_DATABASE_URL`, `ORON_PERSISTENCE_DATABASE_TOKEN`, `ORON_PERSISTENCE_BLOB_TOKEN`, `ORON_PERSISTENCE_MANIFEST_DIGEST` |
| Sign-in settings are valid and for this origin | `ORON_OIDC_CONFIG`, optional `ORON_OIDC_CLIENT_SECRET` |
| Link settings are valid and name this provider, client and origin | `ORON_IDENTITY_LINK_CONFIG`, `ORON_IDENTITY_LINK_KEYS`, `ORON_IDENTITY_LINK_TARGET` |
| The scheduler receiver key, if set, is at least 32 characters and is not the key this deployment uses to sign for another host | `ORON_VERCEL_SCHEDULER_RECEIVER_SECRET`, `SCHEDULER_SECRET`, `ORON_VERCEL_SCHEDULER_TARGET` |

With valid settings, every statement and object call still first passes one gate: the database and object store are the verified pair of exactly the approved export, the store's `owner` row equals the named owner, and the store carries an activation record for that export. A problem report names settings and never repeats a value.

## Durable activation

One host-local row, `migration:activation` (under `migration:`, so outside the export, comparison and freeze digest): the approved manifest digest, the restore pair, `staged` or `active`, and an epoch. Only operator functions write it (`stage`, `activate`, `deactivate` in `production/control.ts`); there is no HTTP route.

- `stage`: requires the verified restore of that digest; refuses if a record exists.
- `activate`: one conditional statement on the record as read, the verified restore of the same digest and pair, and no freeze row. Of concurrent runs one wins.
- `deactivate`: one conditional statement that also requires a drained freeze with no admission left.
- Each application write and each application provider mutation reads the record under the cutover fence, inside its admission, so a writer held by a freeze sees `staged` if the store was deactivated meanwhile.

### Rollback to Sites

1. Freeze the Vercel store and wait for the drain.
2. `deactivate`.
3. **Leave the Vercel store frozen and deactivated.** It is not thawed as part of returning traffic to Sites.
4. Reconcile the Vercel store's changes back into Sites (reverse reconciliation) and verify the result. The reverse-restore prototype 1e3a33c is not accepted for this (unresolved stale object-call race); this step has no accepted implementation yet.
5. Repoint the single Telegram webhook to Sites and confirm Telegram reports that address. Exactly one host is the webhook target at any time.
6. Return traffic to Sites.

A later thaw of the Vercel store is a separate operator decision (for example before restoring a new generation into it). If it is thawed while deactivated, the host stays closed for application writes and for provider mutations (below); that is a second barrier, not the procedure.

Application writes require both the deployment stage `active` and the store record `active` for the configured digest. Either one alone leaves writes closed.

## Staged mode, and any store that is not active

For operator and account-link checks before normal writes open, and the state a deactivated store returns to.

- The application reads the restored data.
- Sign-in, session and account-link rows are written (they are host-local). The sign-in flow's code exchange, a POST to exactly the configured token endpoint made by the host's own flow, is the one provider request allowed.
- Every other database write and every object write is refused.
- **Every other mutating outbound request (any method but GET and HEAD) is refused before it is dispatched**, by the same admission that guards writes (`outboundCondition`, checked in `cutover/fence.ts` `outbound` after the admission is held). This holds on a deployment still configured `active` whose store was deactivated, and covers credentials stored in the restored data as well as settings. A request that tried one answers 503.
- No provider setting and no scheduler key is readable: settings are exposed only when the deployment is `active` and the store was `active` when the request began (`prepareRequest`) or at its last write.
- Storage clients use the host-private transport and are not affected.
- Not covered: a provider call that changes something through a GET. The fence has always let GET and HEAD through.

## Service access

- `SITE_OWNER_PRIVATE`, `SERVICE_TICKS_ENABLED` and `AUTOMATION_SECRET` are not readable on this host whatever the environment holds, so `serviceOwner()` answers 403 and `/api/service/*` and the `/mcp` service fallback stay closed.
- The two signed scheduler lanes (`/api/scheduler/tick`, `/api/scheduler/student-topic-watches`) call `signedLaneOwner()` (`site/lib/host/service-owner.ts`) after their exact-path signature check. On Sites that is `serviceOwner()`, unchanged. On this host it is the store's canonical owner, only when the deployment and the store are both active and a receiver key is set.
- The lanes verify with this host's own key, `ORON_VERCEL_SCHEDULER_RECEIVER_SECRET`, presented to the application as its scheduler key. The signature covers the path and not the origin, so the key must differ from the Sites key; the Sites key stays where it is for rollback. A deployment whose sender signs for this same origin may use one key for both.
- Signed inbox ingress and Telegram ingress keep their own proofs and settings; this root does not pass their settings through yet (see gaps).
- An active host passes through only the names in `PRODUCTION_ENV_CONTRACTS` and `PRODUCTION_ENROLLMENT_CONTRACTS` (`production/config.ts`). That list was written from the settings the application declares and has not been checked against the live Sites environment.

## Shared modules touched

- `site/lib/host/cutover/runtime.ts`: new `applicationDatabase(binding)`; a composition root may export `applicationDatabase` to place its write condition under the fence, `outboundCondition` to add a condition on mutating outbound requests, and `prepareRequest` to run before an API or MCP handler. Hosts that export none behave as before.
- `site/lib/host/cutover/fence.ts`: `outbound(dispatch, condition?)`; the optional condition runs after the admission is held and a refusal marks the request refused.
- `site/lib/oron/store.ts`: `db()` calls `applicationDatabase` instead of `hostDatabase` (one line).
- `site/app/api/[...path]/route.ts`: the two signed lanes call `signedLaneOwner()` instead of `serviceOwner()`.
- `site/next.config.ts`: the alias line. It also knows a test-only value, `ORON_HOST_MODE=production-fixture`, which off the platform builds `site/tests/fixtures/production-fixture-root.ts` (the production host over a local libSQL file and directory) and on the platform builds the real production root.

## Evidence

All on Node v24.23.0 in `site/`, synthetic values only, no network beyond loopback.

| Command | Result |
|---|---|
| `node --experimental-loader ./tests/node-loader.mjs --test tests/production-composition.test.ts` | 5 of 5 pass |
| `npx tsc --noEmit -p .` | exit 0 |
| `npm run lint` | exit 0 |
| `npm run test:backend` | 3824 tests, 3805 pass, 1 fail, 18 skipped |
| `tests/cutover-freeze.test.ts` after the fix below | 12 of 12 pass |
| `npm run build` (Sites Worker) | exit 0 |
| `npm run build:vercel`, `ORON_HOST_AUTH=oidc npm run build:vercel` | exit 0, exit 0 |
| `ORON_HOST_MODE=production npm run build:vercel` | exit 0 |
| `bash tests/production-closed-probe.sh` on that build (`next start`, curl) | closed in all four cases, see below |

- The one backend failure was the structural test in `tests/cutover-freeze.test.ts` that pins `db()` to `return hostDatabase(`. It now pins `db()` to `applicationDatabase(` and `applicationDatabase` to ending in `hostDatabase(`. The full backend suite was **not** rerun after that edit; only that file was.
- The three Vercel builds first failed in this worktree because `node_modules` was a symlink, which Turbopack refuses; they pass with a real directory. Not a source problem.
- Compiled closed-state probe, each with `SITE_OWNER_PRIVATE`, `SERVICE_TICKS_ENABLED`, `AUTOMATION_SECRET`, the Sites `SCHEDULER_SECRET`, a Telegram secret and the preview mode settings all set: (1) no production settings, (2) mode and environment only, (3) every production setting but a preview deployment, (4) production deployment with an invalid store setting. In all four: sign-in, callback and link routes 404; `/api/state` and `/api/service/status` 401; `POST /api/service/tick` 403; both scheduler lanes 403; Telegram webhook 503; `/mcp` `tools/call` 403. No synthetic value appears in the server log.
- `/mcp` `tools/list` answers with the static tool list without a caller check. That is the existing route behaviour, not something this root adds; it is for the MCP branch to close.
- Not run on this branch: the existing compiled e2e and browser suites, the workerd files, and anything with the production root open (it needs a hosted store).

### After the review of 3cae74e (provider mutations, rollback order)

One sequential run on the tree with the structural change (Node v24.23.0, in `site/`, synthetic only).

| Command | Result |
|---|---|
| `npm run test:backend` | 3824 tests, 3806 pass, 0 fail, 18 skipped |
| `npx tsc --noEmit -p .`, `npm run lint` | exit 0, exit 0 |
| `tests/production-composition.test.ts` | 5 of 5 pass |
| `npm run build` (Sites Worker) and the five CI workerd files | exit 0; 73 tests, 61 pass, 0 fail, 12 skipped |
| `npm run build:vercel`, then `vercel-next-start`, `vercel-webhooks`, `identity-link-built-hosts` e2e | exit 0; 8 tests, 7 pass, 1 fail (see below) |
| `ORON_HOST_AUTH=oidc npm run build:vercel`, then `tests/integration-compiled.e2e.ts` | exit 0; 3 of 3 pass |
| `ORON_HOST_MODE=production npm run build:vercel`, then `bash tests/production-closed-probe.sh` | exit 0; same closed answers as above in all four cases |
| `ORON_HOST_MODE=production-fixture npm run build:vercel`, then `tests/production-compiled.e2e.ts` | exit 0; 1 of 1 pass |

- **The one failure:** in `identity-link-built-hosts.e2e.mjs`, the compiled Sites Worker under local wrangler answered 503 instead of 404 to one `POST /account-link/approve` while three test files ran at once. Rerun alone twice: 2 of 2 pass both times. The cause of the 503 was not established.
- **Compiled fixture (`tests/production-compiled.e2e.ts`).** `next start` on the test-only fixture root: the real production host, fence and application routes; stores are a libSQL file and a directory restored by the real workflow; the owner's session and link rows are written directly; a preload records every non-loopback request and answers it locally. Active: the owner's `POST /api/integrations/disconnect` reaches the recorded provider (`getWebhookInfo`, `deleteWebhook`), twice. Frozen: 503. After drain, `deactivate` and thaw, on the same running process still configured `active`: three more attempts are refused, a tick signed with the receiver key, one signed with the Sites key and a service tick are refused, and the recorder holds no new line of any kind. The owner can still read and the sign-in redirect is still offered.
- **Sensitivity, run once by hand and not kept:** with provider settings left readable and the outbound condition on, the disconnects still reach no provider; with both removed the test fails on a recorded provider request; with only the condition removed it passes (hidden settings alone stop this particular path, because this fixture's token comes from a setting).
- **Not shown on the compiled host:** a credential held in the restored data (not a setting) being stopped by the outbound condition, and the staged sign-in code exchange. Both are covered only by `tests/production-composition.test.ts`, with the real fence and host and a synthetic provider.
- Not run on this tree: browser suites, the OIDC-build e2e files other than `integration-compiled`, anything on a hosted store.

## Gaps and limits

- Not run on a compiled host with real stores: the hosted connector, `after()` and `headers()` bindings in `vercel/production-composition.ts` are type-checked and built but exercised only in their closed state.
- An application write on a staged store surfaces as a generic HTTP 500, not a 503 with a clear message (a refused provider mutation does answer 503).
- Reverse reconciliation from Vercel back to Sites has no accepted implementation; rollback after real writes on Vercel is therefore not yet executable end to end.
- The gate caches a pass for the life of the process (as the existing restore gate does). A store whose restore row is changed afterwards is noticed by `activate`, not by a running instance. The activation record itself is read on every write.
- Signed inbox ingress, Telegram ingress and the Vercel wake-up scheduler read their own settings; this root does not expose them, so those lanes are closed on it. Opening each is a separate, reviewed change.
- `/mcp` has no OAuth resource server yet (separate branch).
- The scheduler sender on this host is not wired to the receiver key.
- No per-client rate limit on sign-in; no provider logout, revocation route or unlink (as on the OIDC branch).
- The Next version gate (advisories GHSA-2464-fhr4-w9xw and GHSA-vcvr-r3jv-pc5j) is open and belongs to its own review branch before any hosted promotion.

## Needs the owner's authorization later (nothing here was done)

1. Provision the production database and private Blob store, and enter the four persistence settings.
2. Choose and register the identity provider and client with the production redirect address; enter the sign-in and link settings; enter the link signing key on Sites.
3. Enter `ORON_PRODUCTION_HOST`, `ORON_PRODUCTION_OWNER`, `ORON_PRODUCTION_STAGE=staged`, and build with `ORON_HOST_MODE=production`.
4. Freeze Sites, export, restore into the production pair, verify, and run `stage` for that digest.
5. Link the owner and each student while staged and check their IDs.
6. Generate the receiver key, run `activate`, set the stage to `active`, redeploy, and point the domain.
7. Rollback at any point after 6: the "Rollback to Sites" order above. Vercel stays frozen and deactivated until reverse reconciliation is verified and the single webhook is repointed.

## Checkpoints

- 0: plan written. No source edit yet.
- 1: wrote `site/lib/host/production/control.ts` (activation row, `stage`, `activate`, `deactivate`, `activationGuard`, `readOnlyBucket`). Untested, not type-checked. Next: `config.ts`, `host.ts`.
- 2: wrote `production/config.ts` and `production/host.ts` (`createProductionHost(ports)`). Not type-checked, untested. Known open point in `host.ts`: `env` is read synchronously by the application but the stores open asynchronously; `prime()` must have run for the request first (identity lookup does it). A request that reads `env.DB` before any identity call sees it closed; decide whether to prime in the route wrappers or make the gate carry the opening. Next: tsc in the worktree, `service-owner.ts`, `production-composition.ts`, `next.config.ts`, tests.
- 3: type check passes (`npx tsc --noEmit -p .` exit 0). Design change from the plan: `env.DB` is the gated store (unguarded, so fence rows and sign-in/link rows can be written while staged); application writes get the activation guard through a new optional composition export `applicationDatabase(binding)`, called by `lib/host/cutover/runtime.ts` `applicationDatabase` and used by `lib/oron/store.ts` `db()` (one-line edits to two shared modules; hosts without the export behave as before). Object writes are guarded by `guardedBucket`. Config parsing is synchronous; link settings are checked asynchronously inside the gate. Added `lib/host/service-owner.ts` (`signedLaneOwner`), two call sites in `app/api/[...path]/route.ts`, `lib/host/vercel/production-composition.ts`, alias in `next.config.ts`. Untested. Next: `tests/production-composition.test.ts`, compiled negatives, docs (architecture, design, decisions).
- 4: `site/tests/production-composition.test.ts` written: 5 of 5 pass (`node --experimental-loader ./tests/node-loader.mjs --test tests/production-composition.test.ts`); scoped eslint clean. Covers configuration refusals, split store and owner mismatch, concurrent activation, owner and student link while staged then active, freeze/deactivate/thaw, and the real API route's signed lane and `/api/service/*` with the Sites flags set. Known limits found: an application write on a staged store surfaces as HTTP 500 (generic), not 503; the binding file `vercel/production-composition.ts` itself is not loaded by the unit test. Not yet done: tsc after the test, compiled production-root build with negative cases, regression of the existing suites with the `store.ts`/`runtime.ts`/route edits, docs (architecture, design, decisions, owner steps), push.
- 5: PRODUCTION.md rewritten as the contract; architecture.md, design.md and decisions.md appended. Full check run started in the worktree (status in /tmp/p.status, logs /tmp/p-*.log): tsc, lint, backend, Sites build, Vercel build, OIDC build, production-root build. Remaining: read results, compiled closed-state probe of the production build with legacy flags, fill the Evidence section (placeholder still present), push.
- 6: evidence recorded; compiled closed-state probe added as `site/tests/production-closed-probe.sh`; cutover-freeze structural test updated for `applicationDatabase`. Pushed. Remaining for this branch: full backend rerun, existing compiled/browser suites, staged 500→503 answer.
- 7 (review of 3cae74e): provider mutations now need the active store. `cutover/fence.ts` `outbound(dispatch, condition)` runs a host condition under the admission; `cutover/runtime.ts` reads optional root exports `outboundCondition` and `prepareRequest`; `production/host.ts` implements both (only the sign-in flow's POST to the configured token endpoint passes while not active; provider settings readable only when the store was observed active). Unit test extended (5 of 5). Remaining: compiled fixture (test-only root over a libSQL file, recorder preload) proving zero provider effects after deactivate+thaw, rollback section rewrite, docs for the two new hooks, full backend, push.
- 8: review fixes verified and recorded (section "After the review of 3cae74e"); pushed. Open: reverse reconciliation has no accepted implementation; staged write answers 500; unexplained single 503 from local wrangler; this branch still on Next 16.3.4 (patch is on `codex/oron-next-patch`).
