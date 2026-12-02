# Vercel migration: account continuity (identity link)

Branch `codex/oron-vercel-identity`, base `78fe62ce3555912ed9d0d3aa45db4ddbc96be814`. This is gate 5 of [MIGRATION.md](MIGRATION.md).

Status: the link flow and its HTTP steps are **implemented** and **verified** with synthetic fixtures only. The route `site/app/account-link/[step]/route.ts` exists and answers 404 on every host, because no host is configured: Sites has neither setting, and the Vercel composition exports no link runtime. No key, setting or composition entry exists. Nothing was deployed, no provider was contacted and no live account, credential or record was read.

## What it does

A new host identity, verified independently as (issuer, audience or client, subject), is mapped once to one exact existing Oron account ID. After that the new host uses the canonical legacy ID as the account ID, so owner and student records, the student workspace scope and sealed values bound to the ID keep working unchanged.

| Step | Where | Function | What happens |
|---|---|---|---|
| 1 | New host, signed in with the new identity | `beginLink` | Stores a pending challenge. Returns a confirmation code to show in this tab, a browser verifier for an HttpOnly cookie, a form token, and the Sites approval address (reference in its fragment). |
| 2 | Sites, signed in with the existing account | `prepareApproval` | Derives the account from the platform identity and current enrollment. Stores a one-time form token tied to that account and challenge. |
| 3 | Sites, same account | `approveLink` | The person types the code from the new host tab. One proof is issued per challenge, to the first approver. The proof goes back in the URL fragment of an allow-listed target. |
| 4 | New host, same session and browser as step 1 | `redeemLink` | Verifies the proof offline, then one atomic batch spends the challenge and the proof and writes the mapping. |
| later | New host, every request | `resolveLinkedAccount` | Returns the canonical account ID for the verified identity, or nothing. |

Modules, all under `site/lib/host/identity-link/`: `contract.ts` (types, configuration checks, digests, request checks), `proof.ts` (sign and verify), `legacy-host.ts` (Sites side), `new-host.ts` (new host side), `http.ts` (the HTTP steps and pages), `runtime.ts` (asks the host whether the link exists here), `sites.ts` (the Sites runtime from its two settings; binds the Sites side to `getChatGPTUser`, the `owner` key, `studentWorkspace` and `studentMutationGuard`, and the new host's account directory to the same owner and student workspace modules).

## Rules the code enforces

- **Legacy account source.** Only `getChatGPTUser()` on Sites plus the `owner` key and current student enrollment and grant. A host that supplies its own identity seam (`trustedIdentityHeaders` in the composition) is refused as an issuer. No function takes an account ID, role or email from a caller, and nothing stores or compares an email address.
- **Same-account proof in both sessions.** The Sites step needs the code shown only in the new host tab. The new host step needs the provider session, the HttpOnly browser verifier and the form token of the tab that opened the challenge. The proof carries a digest of those three, so it finishes nowhere else.
- **Disposable proof.** Ed25519 signature, fixed type `oron-identity-link-proof+jwt`, exactly one audience (the target's link audience, distinct from the provider client), Sites issuer, challenge, session binding, code digest, canonical account ID and role, at most five minutes of life. One proof per challenge on Sites; one redemption per proof and per challenge on the new host.
- **Requests.** Every state change is a POST whose `Origin` is exactly the configured origin; a missing `Origin`, `same-site` and `cross-site` are refused. Redirect targets are chosen by ID from an allow list of exact https origins and plain paths. The code, verifier and form token never appear in an address, the challenge reference and the proof appear only in a fragment, and nothing is read from a query.
- **Stable mapping.** Two rows per link, identity to account and account to identity (per provider issuer and client), written together. There is no update or delete function. A second identity for a linked account, or a second account for a linked identity, is a `conflict`.
- **Atomic fences.** Compare-and-swap on the exact pending row, `INSERT OR IGNORE` single winner, and conditions on the `owner` key and, for a student, enrollment and grant generation on both hosts, all inside one `batch` of the normal D1 contract (`keys` table, prefix `identity-link:`). A challenge that reaches the batch is spent whatever the outcome.
- **Authorization boundaries.** The proof cannot grant a role. The new host accepts it only if its own `owner` key equals the proof's owner. For a student it also reads its own workspace grant (`studentWorkspace`) and requires the same actor, owner, scope and generation that Sites signed, then repeats owner, enrollment and generation as conditions of the mapping write (`studentMutationGuard`). A null generation is the legacy grant that was never revoked and matches only null. A student revoked on the new host gets `not_linkable`; a generation that differs between the hosts, or changes between the check and the write, gets `account_changed`, and no mapping or reverse row is written. After linking, the existing owner and student checks run on the canonical ID on every request; revoking a student on the new host still cuts access.
- **Key revocation.** A verification key marked `revoked`, or removed from the list, refuses every proof under it, whatever issue time the proof claims.

## Verification

Node v24.23.0, in `site/`, 2 December 2026. All fixtures are synthetic: an invented provider (`https://issuer.synthetic.invalid`), invented sessions and account IDs, in-memory fixture databases, and Ed25519 keys generated inside the test process.

| Command | Result |
|---|---|
| `npm run build` (Sites Worker, vinext) | exit 0, route listed as `/account-link/:step` |
| `npm run build:vercel` (`ORON_HOST=vercel next build`) | exit 0, route listed as `/account-link/[step]` |
| `node --test tests/identity-link-built-hosts.e2e.mjs` | exit 0, 2 tests, 2 pass |
| `node --experimental-loader ./tests/node-loader.mjs --test tests/identity-link-browser.e2e.ts` | exit 0, 4 tests, 4 pass, 0 skipped (Chrome for Testing 156.0.8078.47, headless) |
| `node --experimental-loader ./tests/node-loader.mjs --test tests/identity-link.test.ts tests/identity-link-http.test.ts` | exit 0, 17 tests, 17 pass |
| the same with `tests/vercel-host-contract.test.ts tests/host-identity-sites.test.ts` added | exit 0, 29 tests, 29 pass |
| `npx tsc --noEmit -p .` | exit 0 |
| `npx eslint lib/host/identity-link app/account-link tests/identity-link.test.ts tests/identity-link-http.test.ts tests/identity-link-browser.e2e.ts tests/identity-link-built-hosts.e2e.mjs` | exit 0, no warnings |

Both builds were run after the last source change. The two `e2e` files are run by name and are not matched by `npm run test:backend`.

Compiled hosts (`tests/identity-link-built-hosts.e2e.mjs`). Starts the built Next server (`next start`, preview fixture host) and the built Sites Worker (local wrangler, temporary state), neither with any link configuration, and requests all seven steps signed out and signed in (synthetic preview session; injected-style identity headers on the Worker). All 28 answers are 404 with the private headers and no cookie. Local wrangler left some requests unanswered in the first seconds after start (cause not established; not seen ten seconds after start), so the test resends a request that times out, up to three tries; with that it passed 4 runs of 4. This is the only thing the compiled applications were asked: the link flow itself cannot run on them until the composition supplies a runtime.

Real browser (`tests/identity-link-browser.e2e.ts`, 4 tests). The real route module, loaded twice as two hosts as in the HTTP harness, behind a test-only HTTPS server on one local port with a temporary self-signed certificate. A private headless Chrome (temporary profile, three synthetic host names on three different sites resolved only inside it to 127.0.0.1, every other name unresolvable) is driven over the DevTools protocol with real mouse clicks and typed text; one browser context per person. The test server stands in for the Sites platform (a synthetic session cookie becomes the injected identity headers) and for the new host's composition (it supplies the runtime). Covered:
- Owner and student each link and the new host then resolves their legacy ID. On each page the test checks, as rendered and visible: the provider issuer, client and subject; the Sites origin and the new-host origin; the Sites account and role; the code; the confirmation button. Nothing is linked before the button is pressed.
- The address is exactly `/account-link/approve` and `/account-link/return` (no fragment, no query) by the time either form shows. No request Chrome sent had a query.
- The flow cookie as Chrome stored it: host-only, Secure, HttpOnly, Lax, `Path=/`, unreadable from the page.
- Foreign origin: from a third site, four simple cross-site POSTs reach the hosts and get 403, four JSON POSTs stop at a preflight that gets 404, a top-level cross-site form post is refused in view, and both stores are unchanged.
- Replay: the confirm request sent again (refused, cookie gone), again with the cookie restored by hand (`replayed`), the return address reopened in the same browser and in another signed-in browser (no confirmation offered). Stored rows unchanged.
- Changed account: a different provider account before confirm (the page shows the changed account, confirm answers `wrong_session`), a new session of the same subject (`wrong_session`), a different Sites account between the approval page and its button (`wrong_session`, no return), signed out of Sites (no form). No mapping in any case.
- Unconfigured: the pages are "Not found." in the browser on both hosts.
- Keeping the return fragment, making the cookie `SameSite=Strict`, or removing the begin origin check each makes these tests fail.

Not verified by the browser run: the pages inside the compiled Next or Worker bundle (they answer 404 there); Safari and Firefox; a real certificate; a second tab opened by the "new tab" link; the back button; any real provider session or store.

History: the first run of the new test file failed 1 of 10 because a wildcard origin (`https://*.example.test`) passed the configuration check; the check was tightened. An independent review of `7b7513a` then found two faults, both fixed here with regressions: `redeemLink` checked student enrollment only and fenced the owner only, and a signing key could not be revoked independently of the signed issue time.

Covered: owner and student linking to exact IDs with two identities; permanence; replay of proof, challenge and approval form; concurrent approvals, concurrent redemptions and two identities racing for one account; expired proof, challenge, form and provider session; wrong audience, issuer, type, role and key window (same key ID with other key material; a tampered signature is not tested separately); swapped tabs, sessions, verifiers, form tokens, proofs and codes; a proof from another owner's deployment, an unenrolled student, a student revoked on Sites, an owner change between check and write; a student revoked on the new host, re-enrolled on one host only, and a revoke, a re-issue and an unenrollment landing between the check and the write, each leaving no mapping or reverse row; a migrated non-null generation and the legacy null generation both linking; a revoked key refusing an unexpired in-window proof; rotation overlap; request and target checks; configuration checks. The new host side of these tests runs through the real `studentWorkspace`, `studentMutationGuard` and `updateStudentAccess` against the fixture store.

HTTP harness (`tests/identity-link-http.test.ts`, 5 tests). The real route module is loaded twice in one process, each copy with its own application modules and its own `cloudflare:workers`: one is Sites (platform identity headers, settings from its environment, real `sitesRuntime`), the other a composed host whose `identityLink` export supplies the runtime. A browser is a cookie jar per origin, and the scripts the pages actually served are run against a minimal document. Covered: 404 on both hosts when unconfigured or when a Sites setting is malformed; role separation, 405 and the query refusal; owner and student linking in the same tab end to end, with the shown accounts checked on each page; a forged identity header ignored on Sites; the fragment cleared before any request on both pages; no request address with a query or fragment; two tabs in one browser with separate cookies, finishing out of order; a proof arriving in another browser, another session, with another flow's cookie or a wrong form token; the open-flow limit; seven hostile origin and fetch-site variants, the other host's origin and three form content types on every POST, with the stores unchanged; a student revoked on the new host after the proof, a student revoked on Sites before approval, a key revoked with a proof in flight; three concurrent confirms, two concurrent approvals, and a revocation racing a confirm. Removing the origin check, the fragment clearing, the per-flow cookie lookup or the 404 each makes a test fail.

Not verified: the full backend suite, either build, the workerd runtime (Ed25519 through WebCrypto on Sites is assumed from platform documentation, not run), any real identity provider, any real store, any browser. The concurrency tests interleave promises on one in-memory SQLite connection; they do not prove behaviour under a networked store's isolation.

## Independent issuer boundary

Sign in with ChatGPT for websites is limited to registered eligible clients, so this stage uses no OpenAI sign-in on the new host. The new host identity is whatever provider the owner later registers. This code treats it as opaque and independent: it must arrive already verified, it is matched as an exact (issuer, audience, subject) triple against a configured provider list, and it is never assumed to be the same person as a Sites account by subject, email or name. A ChatGPT account on Sites and an account at the new provider are joined only by this link. The preview's synthetic session (`oron-vercel-preview`) is not a provider here and should not be registered as one outside tests.

## Integration requirements

These are needed before the flow can run for a real account. None is done.

**Session revocation**
- The new host must be able to end a session server side (a session record or a revocation epoch checked on every request). A stateless token that lives until expiry is not enough: `resolveLinkedAccount` only checks the expiry it is given.
- `sessionId` must be stable for one sign-in and different for every other sign-in, and sign-in on the new host must have its own login CSRF protection (state, nonce, PKCE). Without that, a person can be signed in to someone else's new identity and approve it.
- There is deliberately no unlink. A lost or compromised new identity needs a recorded decision first: for example an owner-approved tombstone that blocks the identity without freeing the account for silent reuse.
- Signing out of Sites does not end a new host session, and the reverse.

**Signing key custody and rotation**
- One Ed25519 private key lives only in the Sites environment, imported as a non-extractable key (`signProof` refuses an extractable one). Its owner creates it and enters it; it must not pass through an agent, a log, a PR or the Vercel project. The Sites inventory masks values, so it cannot be read back.
- The new host holds public keys only, each with a key ID and a validity window. Ordinary rotation (no exposure): publish the new public key, switch the Sites signer, then set the old key's `notAfter`. A proof the old key issued before that still finishes within its own life of at most five minutes; one issued after is refused. Remove the old key once that life has passed.
- If the private key is exposed or suspected exposed, closing its window is **not** enough: the window is checked against the issue time inside the proof, and whoever holds the key writes that time. Remove the public key from the new host's list or mark it `revoked`, and deploy that before anything else. Either refuses every proof under the key, including one that is unexpired and claims an in-window issue time. Then replace the Sites signer, and review every mapping whose `keyId` is that key: mappings are permanent, so one created by a forged proof needs the recovery decision below.
- Revocation takes effect when the new host's key list is redeployed. Until a runtime-readable revocation list exists, that deploy time is the exposure window.
- A managed key service would need a small signer adapter, since `signProof` takes a WebCrypto key handle.

**Separate provider consent**
- Linking moves no provider authorization. Google, Notion, Telegram and WhatsApp connections are still covered by gates 3, 4, 6 and 7 of MIGRATION.md, each with its own consent on the new origin.
- The person must see, on the new host and before step 1, which provider account they are signed in with, and on Sites, which Oron account will be linked. The Sites page must not display anything from the request address.
- Registering a client with the chosen identity provider, and its consent screen, belongs to that provider account's owner.

**HTTP steps (implemented in `http.ts`, served by `app/account-link/[step]/route.ts`)**

| Host | Route | What it does |
|---|---|---|
| New host | `GET /account-link/begin` | Shows the verified provider account (issuer, client, subject, display label) and a start button. If already linked, shows the linked Oron account instead. |
| New host | `POST /account-link/begin` | `beginLink`, called by the start page's script. Sets the flow cookie. Returns the code and the Sites address, whose reference (challenge, target, binding) is in the fragment; the page shows them with the Sites origin. |
| Sites | `GET /account-link/approve` | Static page. Its script removes the fragment from the address, then posts the reference to the prepare step. |
| Sites | `POST /account-link/prepare` | `prepareApproval`. Returns the form token and the signed-in Sites account (canonical ID, role, display name) for the page to show beside the fixed target origin. |
| Sites | `POST /account-link/approve` | `approveLink`. Returns the allow-listed return address with the proof in its fragment; the script navigates there. |
| New host | `GET /account-link/return` | Shows the verified provider account. Its script removes the fragment from the address first, shows the Oron account the proof states, and waits for the button. |
| New host | `POST /account-link/confirm` | `redeemLink` for the flow named in the body, using that flow's cookie. Clears the cookie on every outcome. Answers with the linked canonical ID and role. |

The earlier outline listed five steps. Two were added: a start page, so the person sees the provider account before a challenge exists, and a separate prepare step, so the Sites form token is issued by a POST and the reference never travels in a query.

- **Not configured is 404.** No runtime, a step of the other role, or an unknown step is 404; a wrong method is 405. Sites has a runtime only when the platform injects identity and both settings parse (`IDENTITY_LINK_CONFIG`, `IDENTITY_LINK_SIGNING_KEY`). A composed host has one only if its composition returns it.
- **Requests.** Every POST needs `Origin` equal to the host's configured origin and `Sec-Fetch-Site` absent or `same-origin`, and a JSON body; any other content type is refused. Every POST is a script fetch, never a form: under `Referrer-Policy: no-referrer` Chrome sends `Origin: null` with a same-origin form post (found in the browser run; the start button was a form until then). A request with a query string is refused with 400 on every step.
- **Flow cookie.** `__Host-oron-link-<challenge ID>`, value verifier and form token, `HttpOnly; Secure; SameSite=Lax; Path=/`, life of the challenge. The `__Host-` prefix makes it host-only and forces `Path=/`, so the scope to one flow is the name, not the path. Each open tab has its own; a fifth open flow drops the older four. `Lax` is needed because the return page is reached by a cross-site navigation and must embed the form token.
- **Form token.** On the new host the token reaches the page only from the server (begin sets it in the cookie, the return page embeds it), and must come back in the JSON body. On Sites it is returned by prepare and held in the page's memory.
- **Responses.** All carry `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and a policy of `default-src 'none'`; pages allow only their own nonce script and style, and `connect-src 'self'`.
- **Accounts.** The new host account comes from the runtime's `session(request)`. The Sites account comes from `sitesLegacyPorts`. No step reads an account, origin or return address from the request.

**Exact wiring the final composition needs (not done; owned by the composition session)**

1. `lib/host/vercel/composition.ts`: export one function. This is the whole Vercel change to enable the routes.
   ```ts
   import { identityLinkConfig } from '@/lib/host/identity-link/contract';
   import type { NewHostRuntime } from '@/lib/host/identity-link/http';
   import { storeAccountDirectory } from '@/lib/host/identity-link/sites';
   export async function identityLink(request: Request): Promise<NewHostRuntime | null> {
     if (!linkSettings) return null;                       // parsed once from the host's own settings; null means 404
     return { role: 'new-host', config: linkSettings.config, store: env.DB, targetId: linkSettings.targetId,
       keys: linkSettings.keys,                            // public keys with notBefore, notAfter, revoked
       directory: storeAccountDirectory,
       session: providerSession };                         // (request) => verified { identity, label } or null
   }
   ```
2. Same file, `trustedIdentityHeaders()`: once a real provider replaces the preview session, build the headers with `linkedIdentityHeaders({ store: env.DB, config }, await providerSession(request), displayEmail)` from `http.ts`. It sets the account ID from the mapping only, and nothing when there is no mapping.
3. Vercel settings (Preview first): the configuration JSON, the public key list, this host's target ID. `STUDENT_JOURNAL_PARTICIPANTS` and the migrated `student-workspace-access:` rows must match Sites, or student links are refused.
4. Sites settings, entered by the Sites owner: `IDENTITY_LINK_CONFIG` (the same configuration JSON) and `IDENTITY_LINK_SIGNING_KEY` (an Ed25519 private JWK with a `kid`). No code change on Sites; the routes appear when both parse. If the Sites environment is typed, declare the two names there.
5. Configuration values must use `legacyApprovePath: "/account-link/approve"` and `returnPath: "/account-link/return"`; any other value makes the routes 404.
6. `providerSession` must give a `sessionId` that is stable for one sign-in, and the provider sign-in needs its own login CSRF protection.
7. Schedule `purgeExpired` on each host.

No change is needed to `next.config.ts`, `lib/host/identity.ts`, `app/chatgpt-auth.ts`, the universal API router or `lib/host/persistence`.
- The display email for a linked account comes from the new provider and is display only. `getChatGPTUser` currently requires a non-empty email header.
- Both stores need the `keys` table semantics already listed in gate 2. Mapping rows live on the new host and must be included in its backups; Sites keeps only short-lived form tokens and issuance markers. Schedule `purgeExpired` on each host.
- `docs/architecture.md`, `docs/design.md` and `docs/decisions.md` are not updated on this branch because they are outside its ownership. The decision entry (two-sided link, no email matching, no unlink) should be appended when the flow is wired.

## Known limits

- Someone who persuades a person to type a code into Sites and who also controls that person's new host session can still obtain a link. The code, the session binding and login CSRF protection on the new host each narrow this; none removes social engineering.
- A mistyped code is only detected on the new host, where it spends the challenge. The person starts again.
- One linked identity per provider (issuer and client) per account. A second provider is a separate link.

## Where another agent or account authorization is needed

- **Composition and host session:** the numbered wiring above, a browser pass on the compiled hosts once a runtime exists, plus running these tests against the real store adapter. The new host must run the same enrollment settings (`STUDENT_JOURNAL_PARTICIPANTS`) and carry the migrated `student-workspace-access:` rows, or every student link is refused.
- **Sites owner:** creating the signing key in the Sites environment, and publishing a Sites version that contains the approval route.
- **Vercel project member:** public keys, provider list and target allow list for the Preview environment.
- **Identity provider account owner:** choosing and registering the new host provider and client.
- **Owner decision:** unlink or recovery policy, and whether students link themselves or only after the owner has linked.

## Progress checkpoint

- Written in order: contract.ts, proof.ts, legacy-host.ts, new-host.ts, sites.ts, tests/identity-link.test.ts, this document. A checkpoint line was added here after each file.
- Deviation: this file serves as the checkpoint because `PROGRESS.md` belongs to the other session.
- Done: checks above. Remaining: none on this branch.
- Review round 2 (student grant fence, key revocation): done, checks above. Remaining: none on this branch.
- Round 3 (HTTP steps through the real route handler, two-host harness): done, checks above. Remaining: none on this branch.
- Round 4 (both builds, compiled-host 404 check, real-browser two-host test; start button changed from a form to a fetch): done, checks above. Remaining: none on this branch.
