# Offline core candidate: runtime, persistence, freeze, attachments and OIDC/link in one tree

Status: **assembled and verified offline, fixtures only.** Branch `codex/oron-vercel-integration`. No provider, credential, real data, hosted store or deployment was used. Not merged to main. It cannot be enabled for production as it stands (see Gaps).

## What is combined

| Source | Commit | Carries |
|---|---|---|
| main | ad50ae0 (`site` tree 2ca205d, checked equal before branching) | the live application |
| `codex/oron-vercel-write-freeze` | b966ac3, then 118e1d0 | host seam, persistence adapters, restore pair, durable freeze, provider admission, host-private storage transport |
| `codex/oron-vercel-oidc` | 5c74b10 | account link, provider sign-in, the OIDC composition root |
| `codex/oron-vercel-attachments` | 1594f84 | staged chat uploads, single-executor transient purge |
| `codex/oron-vercel-attachments` | b70d870 (code checkpoint 62a5f30) | streamed exports, multipart inbox image event, signed inbox ingress on the Vercel host |

Conflicts were only where two sides appended to the same place; both sides were kept every time: `docs/architecture.md`, `docs/decisions.md`, `docs/design.md`, `docs/vercel-runtime/PROGRESS.md`, and one code conflict in `site/lib/host/persistence/rehearsal.ts` (host-local filter on `keys` from this branch, transient filter on `records` from attachments). b966ac3, 118e1d0 and 1594f84 each carry a stray `||||||| 79b8346` line in three docs; it is removed here. No conflict or base marker is left in the tree; `git diff --check ad50ae0 HEAD` is clean. After the merges `cutover/fence.ts`, `vercel/composition.ts` and `oron/store.ts` are byte-equal to b966ac3, and `app/api/chat-uploads` is still exported through `fencedApi`.

## What this branch adds on top (5 source files)

| Change | File | Why |
|---|---|---|
| Sign-in and link rows go through the application's binding | `site/lib/host/vercel/oidc-composition.ts` | `hostDatabase(base.env.DB)`: the configured store (fixture, or hosted behind its restore gate), behind the write fence when it is on. |
| Sign-in steps run in a fence scope | `site/app/host-auth/[action]/route.ts` | `fencedApi`: the provider redirect is admitted before it runs, so a frozen host spends neither the attempt nor the provider code; any refused write answers 503. |
| Link steps run in a fence scope | `site/app/account-link/[step]/route.ts` | Same wrapper, on Sites and on the new host. |
| Host-local rows are not payload | `site/lib/host/host-local.ts`, one line in `persistence/rehearsal.ts` | `migration:`, `host-oidc:`, `host-session:` and `identity-link:` keys are outside the export, the empty-target check, the comparison and the freeze digest. |
| Paused link message | `site/lib/host/identity-link/http.ts` | The link pages showed "(undefined)" for a 503. |

The edit to `rehearsal.ts` is in the persistence session's module. It is one filter constant; the persistence session should confirm it.

## Checks run on the final tree

Node v24.23.0, in `site/`. Loader means `node --experimental-loader ./tests/node-loader.mjs --test`.

Run on 4d9ca2d (the full pass), all exit 0 unless noted:

| Command | Result |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npm run test:backend` | 3740 tests, 3722 pass, 0 fail, 18 skipped |
| `npm run test:evaluations` | 39 of 39 pass |
| `npm run build` (Sites Worker) | exit 0 |
| `node --test` on the five CI workerd files (incl. `cutover-fence-workerd`) | 70 tests, 59 pass, 0 fail, 11 skipped |
| `npm run build:vercel` | exit 0 |
| `node --test tests/vercel-next-start.e2e.mjs tests/vercel-chat-uploads.e2e.mjs tests/identity-link-built-hosts.e2e.mjs` | 8 tests, 7 pass, 0 fail, 1 skipped; same on the OIDC build |
| `ORON_HOST_AUTH=oidc npm run build:vercel` | exit 0 |
| Loader, `tests/integration-compiled.e2e.ts` | 2 of 2 pass |
| Loader, `tests/oidc-browser.e2e.ts tests/identity-link-browser.e2e.ts` | 8 of 8 pass |
| `npm run lint` | **exit 1**: one `prefer-const` error in my new test file |

After that pass, three edits: the lint fix in `tests/integration-compiled.e2e.ts`, a fifth case in `tests/oidc-browser.e2e.ts` (freeze on the real composition root), and docs. Rerun on the edited tree:

| Command | Result |
|---|---|
| `npm run lint` | exit 0 (0 errors, 48 warnings, none in files this branch adds) |
| `npx tsc --noEmit` | exit 0 |
| `npm run build:vercel`, then `ORON_HOST_AUTH=oidc npm run build:vercel` | exit 0, exit 0 |
| Loader, `tests/integration-compiled.e2e.ts` | 2 of 2 pass |
| Loader, `tests/oidc-browser.e2e.ts` | 5 of 5 pass |
| Loader, `tests/integration-durable.test.ts` | 2 of 2 pass |

The backend suite, the Sites build and the workerd files were not rerun after those three edits; none of them touches application source.

What each new test shows:

- **`tests/integration-durable.test.ts`, case 1** (real `app/host-auth` route and wrapper, cutover, OIDC, link, `student-workspace`, `createLibsqlD1`, export; one libSQL file; two instances; two restarts): sign-in begun on one instance finishes on the other; the session is accepted on both and after a restart; replays refused with one exchange; the same redirect sent to both instances at once gives one session; a wrong browser does not spend the attempt; an attempt open across a restart finishes; an attempt past its life is refused while its row is still stored; owner and student link (begin on one instance, redeem on the other), replay `replayed`, second link `already_linked`; mappings resolve after a restart; student revoked on one instance has no workspace on the other while the mapping stays; under a freeze the redirect, a new sign-in, sign-out, a link and a grant change are all refused on both instances with no outbound request, no row change and no admission left, while the session and mapping still read; after the thaw the same redirect completes once; the attempt cap holds across instances and expired attempts are removed; the export carries no host-local key.
- **Case 2** (store reached by POST through `hostPrivateTransport()`): while frozen, session and mapping reads and the owner read succeed over POST; the redirect, sign-in and sign-out are refused with no provider request; the same store on the global `fetch` cannot be read; after the thaw the redirect completes.
- **`tests/integration-compiled.e2e.ts`, case 1** (compiled Sites Worker in workerd with the fence on, compiled Next under `next start`, Chrome, synthetic issuer over HTTPS): unlinked sign-in is nobody to `/api/student-workspace-access` (401), also with a forged platform header; the owner links (the Worker signs with Ed25519, Next verifies) and gets 200; mapped return goes to the asked path, and to `/` for a foreign address; with Sites frozen the approval step answers 503 and writes nothing; after the thaw the student links, gets the student journal (200) and is refused the owner route (403); the owner revokes the student through `POST /api/student-workspace-access` and the journal answers 404; a redirect opened first in another browser is refused, then works once, replays refused, one exchange; a foreign site cannot sign the owner out; sign-out ends the session and the old cookie is worthless; signing in again needs no new link; the Worker made no outbound request.
- **Case 2** (compiled Next only): production with every setting present, production with the hosted mode named, a preview without the mode, and a preview without the provider setting all answer 404 on sign-in and link routes and no account; an attempt with a two-second life is refused after it with no exchange; an ID token expiring in 90 seconds gives a session cookie of at most 90 seconds; replay refused.
- **`tests/oidc-browser.e2e.ts`, case 5** (real `oidc-composition.ts` and route modules, fence on, fixture store): frozen, the provider redirect shows the paused page (503) with no exchange and no row saved; new sign-in and sign-out refused; after the thaw the same redirect signs in.

Mutations, each failing a test: storing around the fence in the composition; the `host-auth` route without `fencedApi`; the export filter back to `migration:` only; the storage client on the global `fetch`.

## After merging b70d870 (attachment follow-up)

Conflicts: `docs/decisions.md`, `docs/vercel-runtime/PROGRESS.md` (both kept), `docs/design.md` (this branch's corrected read-audit line kept, the new section taken). No marker left.

One combined failure, found by the full pass and fixed in the test harness: `tests/inbox-image-event.test.ts` "a frozen source refuses before the nonce or the event is consumed" failed in the backend suite (1 of 3758) and the focused run (1 of 131). Its client requests used the process's global `fetch`, which b966ac3's outbound fence wraps once the fence is on, so the test's own bridge POST was refused as if it were a provider call by the host. The attachment branch does not have that fence, so it passes there. The file now takes its client dispatch before any fence (one declaration). No application source changed.

| Command | Result |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npm run lint` | exit 0 |
| `npm run test:backend` (after the harness fix) | 3758 tests, 3740 pass, 0 fail, 18 skipped |
| Focused: inbox image event, export stream, chat uploads, cutover, persistence, integration-durable, oidc, identity-link, host contract | 131 of 131 (130 before the fix; the two changed files rerun 18 of 18) |
| `npm run test:evaluations` | 39 of 39 |
| `npm run build` | exit 0 |
| Five CI workerd files | 70 tests, 59 pass, 0 fail, 11 skipped |
| `npm run build:vercel` | exit 0 |
| Next start, chat uploads (incl. export stream), built-hosts e2e | 9 tests, 8 pass, 0 fail, 1 skipped |
| `ORON_HOST_AUTH=oidc npm run build:vercel` | exit 0 |
| `tests/integration-compiled.e2e.ts` | 2 of 2 |
| `tests/oidc-browser.e2e.ts` + `identity-link-browser.e2e.ts` | 9 of 9 |

The builds and compiled tests ran before the one-line test fix; it is not application source.

Open point for the attachment and persistence sessions: `inbox-ingress:nonce:` rows are documented in `ATTACHMENTS.md` as travelling with an export, like the scheduler's nonces. They are replay state of one host. They are not in `host-local.ts`; I left that as documented.

## After merging main acbb17b (v351 Notion commitments, v352 student dining and Telegram hand-off)

Baseline named by the owner; exact Sites tree equality for v352 is pending on the owner's side. Conflict: `docs/decisions.md` only (both kept, main's entries first). `lib/oron/providers.ts`, `student-workspace.ts`, `student-dining.ts`, `student-cheeky-table.ts` and `agent.ts` are byte-equal to acbb17b; `lib/oron/store.ts` differs from it only by the fence binding. Full pass on bf2e71a, all exit 0:

| Command | Result |
|---|---|
| `npx tsc --noEmit`, `npm run lint` | exit 0, exit 0 |
| Provider and student isolation: `tests/*student*.test.ts tests/*provider*.test.ts tests/calendar-evidence-preflight.test.ts` | 575 tests, 564 pass, 0 fail, 11 skipped |
| Focused migration set (as above) | 131 tests, 131 pass, 0 fail, 0 skipped |
| `npm run test:backend` | 3769 tests, 3751 pass, 0 fail, 18 skipped |
| `npm run test:evaluations` | 39 tests, 39 pass, 0 fail, 0 skipped |
| `npm run build`; five CI workerd files (incl. the changed `private-providers-workerd`) | exit 0; 72 tests, 60 pass, 0 fail, 12 skipped |
| `npm run build:vercel`; Next start, chat uploads, built-hosts e2e | exit 0; 9 tests, 8 pass, 0 fail, 1 skipped |
| `ORON_HOST_AUTH=oidc npm run build:vercel`; `tests/integration-compiled.e2e.ts` | exit 0; 2 tests, 2 pass, 0 fail, 0 skipped |
| `tests/oidc-browser.e2e.ts` + `identity-link-browser.e2e.ts` | 9 tests, 9 pass, 0 fail, 0 skipped |
| `agent-runtime-service`: `npm test` | 10 tests, 10 pass, 0 fail, 0 skipped |

Not run: `tests/student-dining.browser.mjs` (not in any script; not checked whether it needs Playwright).

Separate cutover inventory, unchanged and not assumed replaced: Sites metadata lists five attached cloud schedules (three enabled) besides the Railway scheduler. Their behaviour has not been checked against the Vercel wake queue.

## Full pass on c3d9cf1 (main 6d26b58 + webhook 5a5fcb4 + scheduler 5f41f2f)

Node v24.23.0, in `site/`, fixtures only, no network beyond loopback. One sequential run on the committed tree.

| Check | Result |
|---|---|
| `npx tsc --noEmit -p .` | exit 0 on a rerun. The first run in this pass exited 2 with errors only under the generated `.next/types/` left by an earlier build; after the builds regenerated that directory the same command exited 0. No source change between the two. |
| `npm run lint` | exit 0 |
| Provider and student isolation set | 709 tests, 698 pass, 0 fail, 11 skipped |
| Focused persistence, freeze, attachment, OIDC, link, webhook, scheduler set | 168 of 168 pass |
| `npm run test:backend` | 3819 tests, 3801 pass, 0 fail, 18 skipped (opt-in) |
| `npm run test:evaluations` | 39 of 39 pass |
| Scheduler service tests | 2 of 2 pass |
| `npm run build` (Sites Worker) | exit 0 |
| CI workerd files on the compiled Worker | 73 tests, 61 pass, 0 fail, 12 skipped |
| `npm run build:vercel` | exit 0 |
| Compiled Next e2e set | 11 of 11 pass |
| `ORON_HOST_AUTH=oidc npm run build:vercel` | exit 0 |
| Compiled Next e2e on the OIDC build | 8 tests, 7 pass, 0 fail, 1 skipped |
| `tests/integration-compiled.e2e.ts` (includes the legacy-flag negatives) | 3 of 3 pass |
| `tests/oidc-browser.e2e.ts` + `tests/identity-link-browser.e2e.ts` | 9 of 9 pass |
| `tests/student-dining.browser.mjs` (Playwright, separate from compiled Next coverage) | 1 of 1 pass |
| `tests/student-monthly-budget.browser.mjs` (Playwright, separate from compiled Next coverage) | 1 of 1 pass |

Playwright and Chromium for the two student browser tests were installed outside the repository as a test-only dependency; no application dependency changed.

Not covered by this pass: the scheduler receiver still accepts the shared `SCHEDULER_SECRET` (path signed, origin not), and the signed lanes still resolve their owner through `serviceOwner()`. Both are closed on the Vercel host only because the preview and production compositions expose no service settings; the explicit resolver and the distinct receiver key belong to `codex/oron-vercel-production`.

## Gaps

- **Compiled Next on a durable store: not run.** The compiled Next host ran on the in-process fixture store only. Durability across instances and restart, and the freeze on the new host, are shown with the real route modules and adapters on a libSQL file and on a POST-transport store, in one process with separately loaded module copies. Hosted mode needs a provisioned synthetic database and Blob store.
- **Compiled Next cannot be frozen in a test.** There is no route that starts a freeze, by design, and the fixture store is inside the process. The freeze on the real composition root is shown in `tests/oidc-browser.e2e.ts` (route modules loaded in the test process).
- **Production is closed.** `composition.ts` opens storage only for `VERCEL_ENV=preview` with a named synthetic mode. With every OIDC and link setting present, a production deployment answers 404 on sign-in and link routes (checked on the compiled host). A production composition is separate work.
- **Sign-in during a freeze is refused for everyone**, including sign-out. Reads with an existing session continue.
- **One sign-in cap for the host**, not per client; a platform rate limit is still needed.
- **Sites runtime:** Ed25519 signing ran in local workerd, not on the Sites platform.
- **Concurrency on libSQL:** two connections to one file in one process; not two processes, and not hosted Turso.
- **Playwright chat-upload browser case skipped** (1 skip): Playwright is not installed here.
- **18 backend and 11 workerd skips** are the existing opt-in live cases.
- **Not mutation-tested:** the `fencedApi` wrapper on `app/account-link` (its 503 is asserted on the compiled Worker, but I did not rebuild with it removed).
- **Not merged:** inbox image event, bulk export, export/rollback prototype.

## Checkpoints

- 1: branch created at ad50ae0. Merged b966ac3 (conflicts in `docs/architecture.md`, `decisions.md`, `design.md`: both sides appended; kept both; removed the stray `||||||| 79b8346` line b966ac3 carries in each). Merged 5c74b10 cleanly. e1bc6e3 (attachments) not merged. No conflict marker left; `git diff --check ad50ae0 HEAD` clean.
- 2: source edits, unverified: `lib/host/host-local.ts` (host-local key prefixes) used by `persistence/rehearsal.ts` export filter; `app/host-auth` and `app/account-link` routes wrapped in `fencedApi`; `oidc-composition.ts` stores through `hostDatabase(base.env.DB)`. Next: `npm ci`, tsc, then tests.
- 3: `npm ci` done; tsc exit 0 on the merged tree with the checkpoint 2 edits. Plan for tests: (a) `site/tests/integration-durable.test.ts`: real route modules `app/host-auth` and `app/account-link` on a test composition whose `DB` is `createLibsqlD1` over a libSQL `file:` database, fence on; two separately loaded host instances with separate clients on one file, then reopen (restart); freeze row inserted through a private handle; callback during freeze must make no token request and leave the attempt; export must leave out host-local rows. (b) `site/tests/integration-compiled.e2e.ts`: compiled Sites Worker in Miniflare (as `cutover-fence-workerd.e2e.mjs` does) plus compiled Next (`ORON_HOST_AUTH=oidc` build, `next start`, fixture store) behind one TLS front door with the synthetic issuer on `*.localhost` names with ports (Node resolves them; `NODE_EXTRA_CA_CERTS` for the Next process); Chrome via `tests/e2e-chrome.ts`; owner and student link, mapped return, student revocation through `POST /api/student-workspace-access`, replay, default-closed. Known limit to report: compiled Next cannot be frozen or made durable offline (fixture store is in-process; hosted mode needs a provisioned store), and libSQL-over-HTTP reads are POSTs that the outbound fence would refuse during a freeze (persistence agent's area; not patched here).
- 4: `site/tests/integration-durable.test.ts` written and passing (1 of 1): real `app/host-auth` route with its `fencedApi` wrapper, OIDC, link, `student-workspace` and the export on `createLibsqlD1` over one libSQL file, two instances, two restarts, freeze and thaw. First run failed after the restart because the stopped instances' `fetch` wrappers still asked their closed connections for admission (a harness artifact of several module copies in one process); the harness now clears a stopped instance's fence setting. Next: merge 1594f84 (attachments) as asked, then the compiled two-host test, then the full checks.
- 5: merged 1594f84 (attachments; history includes afa943d and e1bc6e3). Conflicts: `docs/decisions.md`, `docs/vercel-runtime/PROGRESS.md` (both kept), `persistence/rehearsal.ts` (host-local filter on `keys` kept, transient filter on `records` taken). `cutover/fence.ts`, `cutover/runtime.ts`, `vercel/composition.ts`, `oron/store.ts` are byte-equal to b966ac3; `app/api/chat-uploads` is still wrapped in `fencedApi`. No marker anywhere. tsc exit 0; 109 of 109 focused tests pass (chat-upload staging and transport, cutover freeze and entrypoints, persistence, integration-durable, oidc, identity-link, host contract). Next: compiled two-host test.
- 6: merged 118e1d0 (host-private storage transport; descends from b966ac3; delta is `cutover/transport.ts`, two lines in `cutover/runtime.ts`, `hosted-connect.ts`, tests, docs). Conflicts: `docs/decisions.md`, `PROGRESS.md` (both kept). No marker. Added a second case to `tests/integration-durable.test.ts`: OIDC on a store reached by POST through `hostPrivateTransport()`; frozen reads pass, the token POST and sign-in writes are refused, the same store on the global `fetch` cannot be read while frozen. 2 of 2 pass; tsc exit 0. Next: compiled two-host browser test.
- 7: `site/tests/integration-compiled.e2e.ts` written; 2 of 2 pass after five harness corrections (return path refused by `safeReturnPath`, an element ID, the paused message, a `no-cors` expectation, the page after sign-out). One source change from it: the three link pages showed "(undefined)" for a paused (503) answer; they now say "(unavailable, try again shortly)" (`identity-link/http.ts`). `tests/e2e-chrome.ts` accepts names with a port. Next: full checks.
- 8: full pass on 4d9ca2d recorded above (lint failed on one error in my test; fixed and rerun). Added the freeze case to `tests/oidc-browser.e2e.ts` (5 of 5), four mutations, `docs/decisions.md` entry. Next: merge attachment follow-up b70d870, then the production composition on a separate branch.
- 9: merged b70d870; one combined test-harness failure found and fixed (above); full pass recorded. Removed the extra blank line after this branch's `decisions.md` entry. Next: main acbb17b.
- 10: merged main acbb17b; full pass on bf2e71a recorded. Next: main 6d26b58, then webhook 5a5fcb4 and scheduler 5f41f2f; 1e3a33c is not to be taken.
- 11: merged main 6d26b58 (conflicts: `decisions.md`; `app/api/[...path]/route.ts`, where the fenced hand-off for `resumeLinked` was kept and main's `'web'` stage argument taken), webhook 5a5fcb4 (clean) and scheduler 5f41f2f (docs; `package.json` both dependencies; lock regenerated, adds the scheduler's five packages at its versions). Two combined repairs: `vercel/telegram-ingress.ts` called `handOff(promise)`, which b966ac3 changed to take a factory (tsc error); it now uses `retainStarted(promise)` as the catch-all does for the same Telegram context. `vercel-scheduler:` added to `host-local.ts`. Playwright provided outside the repo at the path the two student browser tests fall back to; both pass (1 of 1 each). New compiled case: legacy Sites flags, a valid Sites-key tick signature and a Telegram secret open nothing on the Vercel host in four modes. Full pass pending.
