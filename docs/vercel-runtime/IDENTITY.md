# Vercel migration: account continuity (identity link)

Branch `codex/oron-vercel-identity`, base `78fe62ce3555912ed9d0d3aa45db4ddbc96be814`. This is gate 5 of [MIGRATION.md](MIGRATION.md).

Status: the link flow is **implemented** as library modules and **verified** with synthetic fixtures only. It is **not wired**: no route, page, cookie, composition entry, environment setting or key exists for it, on Sites or on Vercel. Nothing was deployed, no provider was contacted and no live account, credential or record was read.

## What it does

A new host identity, verified independently as (issuer, audience or client, subject), is mapped once to one exact existing Oron account ID. After that the new host uses the canonical legacy ID as the account ID, so owner and student records, the student workspace scope and sealed values bound to the ID keep working unchanged.

| Step | Where | Function | What happens |
|---|---|---|---|
| 1 | New host, signed in with the new identity | `beginLink` | Stores a pending challenge. Returns a confirmation code to show in this tab, a browser verifier for an HttpOnly cookie, a form token, and the Sites approval address. |
| 2 | Sites, signed in with the existing account | `prepareApproval` | Derives the account from the platform identity and current enrollment. Stores a one-time form token tied to that account and challenge. |
| 3 | Sites, same account | `approveLink` | The person types the code from the new host tab. One proof is issued per challenge, to the first approver. The proof goes back in the URL fragment of an allow-listed target. |
| 4 | New host, same session and browser as step 1 | `redeemLink` | Verifies the proof offline, then one atomic batch spends the challenge and the proof and writes the mapping. |
| later | New host, every request | `resolveLinkedAccount` | Returns the canonical account ID for the verified identity, or nothing. |

Modules, all under `site/lib/host/identity-link/`: `contract.ts` (types, configuration checks, digests, request checks), `proof.ts` (sign and verify), `legacy-host.ts` (Sites side), `new-host.ts` (new host side), `sites.ts` (binds the Sites side to `getChatGPTUser`, the `owner` key, `studentWorkspace` and `studentMutationGuard`, and the new host's account directory to the same owner and student workspace modules).

## Rules the code enforces

- **Legacy account source.** Only `getChatGPTUser()` on Sites plus the `owner` key and current student enrollment and grant. A host that supplies its own identity seam (`trustedIdentityHeaders` in the composition) is refused as an issuer. No function takes an account ID, role or email from a caller, and nothing stores or compares an email address.
- **Same-account proof in both sessions.** The Sites step needs the code shown only in the new host tab. The new host step needs the provider session, the HttpOnly browser verifier and the form token of the tab that opened the challenge. The proof carries a digest of those three, so it finishes nowhere else.
- **Disposable proof.** Ed25519 signature, fixed type `oron-identity-link-proof+jwt`, exactly one audience (the target's link audience, distinct from the provider client), Sites issuer, challenge, session binding, code digest, canonical account ID and role, at most five minutes of life. One proof per challenge on Sites; one redemption per proof and per challenge on the new host.
- **Requests.** Every state change is a POST whose `Origin` is exactly the configured origin; a missing `Origin`, `same-site` and `cross-site` are refused. Redirect targets are chosen by ID from an allow list of exact https origins and plain paths. The code, verifier and form token never appear in an address.
- **Stable mapping.** Two rows per link, identity to account and account to identity (per provider issuer and client), written together. There is no update or delete function. A second identity for a linked account, or a second account for a linked identity, is a `conflict`.
- **Atomic fences.** Compare-and-swap on the exact pending row, `INSERT OR IGNORE` single winner, and conditions on the `owner` key and, for a student, enrollment and grant generation on both hosts, all inside one `batch` of the normal D1 contract (`keys` table, prefix `identity-link:`). A challenge that reaches the batch is spent whatever the outcome.
- **Authorization boundaries.** The proof cannot grant a role. The new host accepts it only if its own `owner` key equals the proof's owner. For a student it also reads its own workspace grant (`studentWorkspace`) and requires the same actor, owner, scope and generation that Sites signed, then repeats owner, enrollment and generation as conditions of the mapping write (`studentMutationGuard`). A null generation is the legacy grant that was never revoked and matches only null. A student revoked on the new host gets `not_linkable`; a generation that differs between the hosts, or changes between the check and the write, gets `account_changed`, and no mapping or reverse row is written. After linking, the existing owner and student checks run on the canonical ID on every request; revoking a student on the new host still cuts access.
- **Key revocation.** A verification key marked `revoked`, or removed from the list, refuses every proof under it, whatever issue time the proof claims.

## Verification

Node v24.23.0, in `site/`, 2 December 2026. All fixtures are synthetic: an invented provider (`https://issuer.synthetic.invalid`), invented sessions and account IDs, in-memory fixture databases, and Ed25519 keys generated inside the test process.

| Command | Result |
|---|---|
| `node --experimental-loader ./tests/node-loader.mjs --test tests/identity-link.test.ts` | exit 0, 12 tests, 12 pass |
| the same with `tests/vercel-host-contract.test.ts tests/host-identity-sites.test.ts` added | exit 0, 24 tests, 24 pass |
| `npx tsc --noEmit -p .` | exit 0 |
| `npx eslint lib/host/identity-link tests/identity-link.test.ts` | exit 0, no warnings |

History: the first run of the new test file failed 1 of 10 because a wildcard origin (`https://*.example.test`) passed the configuration check; the check was tightened. An independent review of `7b7513a` then found two faults, both fixed here with regressions: `redeemLink` checked student enrollment only and fenced the owner only, and a signing key could not be revoked independently of the signed issue time.

Covered: owner and student linking to exact IDs with two identities; permanence; replay of proof, challenge and approval form; concurrent approvals, concurrent redemptions and two identities racing for one account; expired proof, challenge, form and provider session; wrong audience, issuer, type, role and key window (same key ID with other key material; a tampered signature is not tested separately); swapped tabs, sessions, verifiers, form tokens, proofs and codes; a proof from another owner's deployment, an unenrolled student, a student revoked on Sites, an owner change between check and write; a student revoked on the new host, re-enrolled on one host only, and a revoke, a re-issue and an unenrollment landing between the check and the write, each leaving no mapping or reverse row; a migrated non-null generation and the legacy null generation both linking; a revoked key refusing an unexpired in-window proof; rotation overlap; request and target checks; configuration checks. The new host side of these tests runs through the real `studentWorkspace`, `studentMutationGuard` and `updateStudentAccess` against the fixture store.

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

**Minimal HTTP wiring (owned by the composition and host sessions; nothing below exists)**

Paths are suggestions; the Sites approval path and each target's return path are configuration and must match.

| Host | Route | Handler does |
|---|---|---|
| Vercel | `POST /account-link/begin` | Verify the provider session. Call `beginLink`. Set the verifier in a `__Host-` cookie (HttpOnly, Secure, SameSite=Lax, Path=/, life of the challenge). Render a page showing the code, holding the form token, with a link to `approveUrl` opening in a new tab. |
| Sites | `GET /account-link/approve?challenge&target&binding` | Sites sign-in required. Call `prepareApproval` with `sitesLegacyPorts`. Render a form with the returned token in a hidden field and an input for the code. Show the signed-in Oron account and the fixed target name from configuration; show nothing from the address. `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, no third-party scripts. |
| Sites | `POST /account-link/approve` | Call `approveLink` with the signer. On success answer 303 to `returnUrl`. On failure render the reason; never redirect to a caller-supplied address. |
| Vercel | `GET /account-link/return` | Static page, no data. Its script reads `location.hash`, clears it with `history.replaceState`, and posts the proof same-origin to the confirm route with the form token the begin page kept (for example in `sessionStorage`). `no-store`, `no-referrer`, a script policy of `'self'` only. |
| Vercel | `POST /account-link/confirm` | Verify the provider session. Read the verifier cookie. Call `redeemLink` with the public key list and `storeAccountDirectory`. Clear the cookie on every outcome. |
| Vercel | every authenticated request | Verify the provider session, call `resolveLinkedAccount`, and build `trustedIdentityHeaders` from the returned canonical `userId` only. No mapping means no Oron identity: offer the begin step and nothing else. |

- All five routes parse the body themselves and pass `requestFacts(request)`; none may be reachable through the universal API router's caller-header paths, and none takes an account ID.
- Sites needs two settings (the private key and its key ID) plus the static configuration (`proofIssuer`, origins, targets). Vercel needs the public key list with windows and `revoked` flags, the provider list and the same targets.
- Both handlers call `identityLinkConfig` once at module load so a bad setting fails closed.
- Storage: the modules take a `LinkStore` (`prepare`, `batch`). Passing the host's existing D1-contract handle is the only storage wiring; the composition is not changed here.
- Order: Sites routes ship first behind the absence of the signing key (no key, the route answers 404), then the Vercel Preview routes against the fixture store, then gate 2's real store.
- The display email for a linked account comes from the new provider and is display only. `getChatGPTUser` currently requires a non-empty email header.
- Both stores need the `keys` table semantics already listed in gate 2. Mapping rows live on the new host and must be included in its backups; Sites keeps only short-lived form tokens and issuance markers. Schedule `purgeExpired` on each host.
- `docs/architecture.md`, `docs/design.md` and `docs/decisions.md` are not updated on this branch because they are outside its ownership. The decision entry (two-sided link, no email matching, no unlink) should be appended when the flow is wired.

## Known limits

- Someone who persuades a person to type a code into Sites and who also controls that person's new host session can still obtain a link. The code, the session binding and login CSRF protection on the new host each narrow this; none removes social engineering.
- A mistyped code is only detected on the new host, where it spends the challenge. The person starts again.
- One linked identity per provider (issuer and client) per account. A second provider is a separate link.

## Where another agent or account authorization is needed

- **Composition and host session:** all wiring above, plus running these tests against the real store adapter. The new host must run the same enrollment settings (`STUDENT_JOURNAL_PARTICIPANTS`) and carry the migrated `student-workspace-access:` rows, or every student link is refused.
- **Sites owner:** creating the signing key in the Sites environment, and publishing a Sites version that contains the approval route.
- **Vercel project member:** public keys, provider list and target allow list for the Preview environment.
- **Identity provider account owner:** choosing and registering the new host provider and client.
- **Owner decision:** unlink or recovery policy, and whether students link themselves or only after the owner has linked.

## Progress checkpoint

- Written in order: contract.ts, proof.ts, legacy-host.ts, new-host.ts, sites.ts, tests/identity-link.test.ts, this document. A checkpoint line was added here after each file.
- Deviation: this file serves as the checkpoint because `PROGRESS.md` belongs to the other session.
- Done: checks above. Remaining: none on this branch.
- Review round 2 (student grant fence, key revocation): done, checks above. Remaining: none on this branch.
