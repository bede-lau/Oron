# Vercel migration: request and response size parity

Branch `codex/oron-vercel-attachments`, from `10899824b5d4e69b62981f53ab1ffb8f9f328b1c` (`codex/oron-vercel-persistence`).

Status: chat attachment staging is **implemented** and **verified locally** with synthetic files, the fixture stores and a stubbed model. Nothing is deployed. No Vercel deployment, hosted store, provider or production credential was used. Sites behaviour is unchanged.

## Host facts

Read from <https://vercel.com/docs/functions/limitations> on 2026-12-02; not measured on a deployment.

- Request body: 4.5 MB by default. Over it the platform answers `413 FUNCTION_PAYLOAD_TOO_LARGE` before the function runs.
- A 20 MiB request body is a Public Beta opt-in: Fluid compute, function memory "Performance (4 GB)" (Pro and Enterprise plans), and `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1`, project wide per environment. It is a plan and project setting, so it was not used. If the owner enables it, every item below fits without staging; the staging path still works.
- Response body: 4.5 MB, "except for streamed responses".
- This document treats the cap as 4,500,000 bytes (`VERCEL_FUNCTION_BODY_LIMIT_BYTES`), the smaller reading of "4.5 MB".

## Audit of entry points

Every request reader and file response under `site/app` and `site/lib/oron` was listed with `grep` (commands in [PROGRESS.md](PROGRESS.md)) and its bound read from the code.

| Entry point | Code | Largest accepted body | Under 4.5 MB | Outcome |
|---|---|---|---|---|
| `POST /api/chat` multipart (owner web chat) | `multipartBody` in `app/api/[...path]/route.ts`; `lib/oron/attachment-types.ts` | 5 files, 4 MiB each, 6 MiB combined, plus 256 KiB framing (6,553,600 bytes) | No | **Adapted here** (staging) |
| `POST /api/service/inbox/events` (bridge, service secret) | `eventBody` in `lib/oron/inbox-api.ts`; `INBOX_IMAGE_LIMIT` in `lib/oron/inbox.ts` | JSON with one base64 image of 4 MiB: 5,592,408 + 20,000 = 5,612,408 bytes | No | **Adapted**: the bridge sends an event with an image as `POST /api/service/inbox/image-event` (multipart, raw bytes, at most 4,222,496 bytes). The JSON route is unchanged and still used for events without an image and by Sites |
| `POST /api/student-workspace/calendar-capture` multipart (student extraction, workbook and deadline inspection) | `multipartBody`; `lib/oron/student-calendar-capture.ts` | One file: 4 MiB (PDF, PNG, JPEG, text, CSV) or 1 MiB (.xlsx), so about 4,194,304 bytes plus under 1 KB of framing | Yes, by about 300 KB | No change. A body between 4.5 MB and the application's 6.25 MiB reader bound now gets the platform's 413 instead of the application's 400 or 413 wording; no valid request is affected |
| All JSON routes through `jsonBody` (`lib/oron/auth.ts`): vault import, skill package inspect and import, HealthKit import, calendar `.ics` import, spending ledger CSV (64 KB), settings, journal, forms | `jsonBody` | 150,000 characters | Yes | No change |
| Shopping and Browser Companion reports | `lib/oron/shopping-api.ts`, `lib/oron/browser-api.ts` | 400,000 characters | Yes | No change |
| `/mcp`, computer executor callbacks, scheduler, Telegram and WhatsApp webhooks | `app/mcp/route.ts`, `lib/oron/computer/*`, `jsonBody` | 16,000 characters, 8,000 bytes, empty, 150,000 characters | Yes | No change |
| Telegram photos and voice notes, Gmail and web fetches | `lib/oron/telegram.ts`, `voice-input.ts`, `student-voice-reminder.ts` | Downloaded by the server (outbound), up to 4 MiB | Not a request body | No change |

| Response | Code | Largest body | Outcome |
|---|---|---|---|
| `GET /api/attachments/{id}` | `fetchChatAttachment` | 4 MiB, the object stream | Fits (4,194,304 < 4,500,000) and is a stream. No change |
| `GET /api/inbox/.../image` | `inboxOwnerRequest` | 4 MiB, the object stream | Same. No change |
| `GET /api/export` (`Oron.md`) | catch-all route, `list(owner,'source')` | 100 memories plus 100 sources of up to 60,000 characters each: over 6,000,000 characters in one string | **Adapted**: sent as a stream of 64 KiB chunks on the Vercel host. Whether the platform accepts it over 4.5 MB is not verified |
| `GET /api/wiki/export` (Obsidian files as JSON) | catch-all route, `exportObsidian` | Same inputs plus wiki pages, as one JSON document | **Adapted**, same way |
| `GET /api/wiki/vault`, `/api/state`, skill export, calendar `.ics` download | catch-all route | Pages are 25,000 characters each; state carries source metadata without content; one event | Not shown to exceed the cap; unbounded only in the number of wiki pages. Measure with assignment 2 |

## What was built for chat

On a host whose composition root exports `HOST_KIND = "vercel"`, the browser sends each file in its own request and then the message. On Sites nothing changes: one multipart request to `/api/chat`.

```
GET    /api/chat-uploads                      { transport: "staged" | "multipart", maxFiles, maxFileBytes, maxTotalBytes }
POST   /api/chat-uploads                      JSON { requestId, conversationId, files: [{ name, type, size }] } -> 201 { reference, expiresAt, uploaded: boolean[] }
POST   /api/chat-uploads/{reference}/{index}  multipart, one `file` field (at most 4 MiB + 64 KiB per request) -> { reference, expiresAt, uploaded }
POST   /api/chat-uploads/{reference}/send     JSON { message, conversationId, requestId, web?, sourceIds?, privacyRevision?, retry? } -> the /api/chat response
DELETE /api/chat-uploads/{reference}          -> { ok }
DELETE /api/chat-uploads/request/{requestId}  -> { ok, closed }   (after a discard)
```

Modules: `site/lib/host/request-limits.ts` (host seam), `site/lib/oron/chat-upload-staging.ts` (records and objects), `site/app/api/chat-uploads/[[...path]]/route.ts` (HTTP), and the staged branch in `site/app/oron-turn-client.ts`. No edit to `app/api/[...path]/route.ts`, `lib/oron/auth.ts`, `lib/oron/attachments.ts`, `next.config.ts` or `lib/host/vercel/composition.ts`.

Why not direct-to-Blob: `@vercel/blob` client uploads need a token endpoint and an upload-completed callback from Vercel to a public URL, and private-store client tokens were not proven against a hosted store (none is provisioned; see PERSISTENCE.md). Staging through the existing ports needs nothing new from the host.

Contract:

- **Owner.** Every request passes the existing `ownerUser` check (session, pinned owner, same-origin write rule). Chat is owner only, so there is no student grant to revoke; a session that stops being the owner is refused on its next request. Record lookups are also scoped by owner.
- **Reference.** 128 random bits, issued by the server, looked up as data in the owner's own rows. It is never used to build a path from client text: object keys are `chat-upload-staging/{owner}/{reference}/{index}-{sha256}` and are derived from the stored row. The client never sends or receives a key, URL, digest or token.
- **Request binding.** One row per (owner, request ID) (`INSERT OR IGNORE` on a derived ID). The row fixes the conversation, the turn key, the ordered file list (name, canonical type, size) and expiry. The same request ID with the same list resumes; a different list or conversation is `409`. `send` must repeat the same request ID and conversation.
- **Generation.** A row is one generation. The admission insert reads the owner's privacy revision from its authoritative record and stores it in the row. A generation is live only while it is unexpired, that revision is still current, its conversation exists and its turn key is not cancelled. That predicate (`liveSql`) is part of every lookup and of the statement that records a part, so a forget, a conversation deletion or a discard ends the generation at once: later parts and sends answer `410`, and the same request ID opens a new generation with a new reference and no stored files. At `send` the route refuses a client revision that differs from the generation's (`409`, `privacy_changed`) and always passes the generation's revision to the chat handler, whose own admission fence refuses the turn if a forget lands in between. Old staged bytes are therefore never sent under a newer revision, whatever revision the client names.
- **Bytes.** A part must be exactly the declared size and pass the existing format signature check for its declared type. Its SHA-256 is recorded with one conditional `UPDATE` (only while the slot is empty and the session unexpired). The same bytes again are accepted; different bytes are `409` and their object is deleted. At `send` every object is read again and checked against the recorded size and digest.
- **Original limits.** `validateChatAttachments` runs when the session opens and again at `send`; the existing chat handler then runs its own count, per-file, combined, type and content checks on the rebuilt request, and its own request fingerprint (which includes each file digest).
- **Send.** The route rebuilds the multipart request the browser sends on Sites and calls the existing chat handler in process. Turn admission, queueing (`202`), replay, `retry`, selected sources, the web flag, privacy revision, attachment storage and failed-turn cleanup are that handler's code. A saved answer (`200`, `succeeded`, including a replay) ends the session; any other outcome keeps it so the same request ID can be sent again without uploading.
- **Expiry and bounds.** 30 minutes from opening, not extended. At most 6 sessions per owner: the admission insert counts the owner's rows in its own `WHERE`, so no interleaving admits a seventh and an admitted session is never evicted (`429` beyond). At most 36 MiB of staged bytes per owner. Rows whose cleanup failed still count, because their bytes may still exist.
- **Cleanup.** Ending a session sets its expiry to 0 in one statement, then deletes its objects, then its row. If the object delete fails the ended row stays as the record and the next sweep retries it. Each open and send first sweeps up to 8 ended sessions for the owner (expired, superseded revision, deleted conversation, cancelled turn) and deletes staged objects whose session row no longer exists (a crash between an object write and its record). A sweep failure is logged as `Chat upload staging cleanup failed` and reported in the sweep result.
- **Discard, forget, deletion.** The authority is the existing records: `DELETE /api/turns/{id}` and conversation deletion write a `cancelled` turn, and forget and deletion bump the privacy revision, each without knowing staging exists. The browser's discard also calls `DELETE /api/chat-uploads/request/{requestId}` so the bytes go at once; if that call is lost the generation is already unusable and the next sweep removes it. `closeChatUploadsFor(owner, { requestId | conversationId })` is exported for a server-side hook.
- **Client.** `submitNativeTurn` asks `GET /api/chat-uploads` the first time files are sent and remembers a definite answer for the page. `404`, an error or an unknown answer means the multipart request, not remembered. If the session ends mid-send (`410`, `staging_expired`) it stages again once.

Known limits, stated plainly:

- Sweeping runs on staging requests only. An owner who abandons an upload and never attaches a file again leaves up to 36 MiB until some later staging request. A scheduler hook is assignment 3.
- After a forget or a conversation deletion the staged bytes are unusable at once but are deleted by the next sweep, not by the forget itself (the shared handlers were not edited). The hook is assignment 3.
- A successful send writes each file twice (staged, then the chat handler's own attachment object) and reads it once.
- Replaying an already saved request ID uploads the files again before the handler answers with the replay.

## Inbox image event

Implemented and verified with fixture stores only.

- **Route.** `POST /api/service/inbox/image-event` in `site/app/api/service/inbox/image-event/route.ts`. One multipart request with two parts: `event`, the same JSON as the `events` body with `image` holding `mimeType` and `name` and no `data` (at most 20,000 bytes), and `image`, the raw bytes (at most 4 MiB). The whole request is read through a bound of 4,222,496 bytes, under the 4,500,000 byte cap. Any other field, a second image, inline `data`, or an event that does not describe an image is refused with `400`.
- **One implementation.** The route rebuilds the original JSON event and runs the existing `events` handler. Bridge generation, event identity and deduplication, JPEG, PNG or WebP by content, the 4 MiB limit, storage, and the owner's approve, read and download paths are that code, unchanged. Caller authentication is the host's (next section).
- **Bridge and fallback.** `eventRequest` in `site/scripts/personal-inbox-bridge/core.mjs` sends an event with an image to the new route and every other event to `events` as before. Every answer of the new route carries `X-Oron-Inbox-Image-Event: 1`. A server without the route answers without that header (`400`, `404`, `405` or `415`), and the bridge then sends the original JSON request once, authenticated the same way. A marked refusal is final. The spool, retry and acknowledgement logic in `bridge.mjs` is unchanged.
- **Sites.** The route also exists on Sites; the JSON request keeps working on both hosts, so a bridge that has not been updated is unaffected on Sites. On the Vercel host an old bridge cannot authenticate at all.

## Signed inbox ingress (Vercel host)

Implemented and verified with fixture stores only. Default off. No production setting was created.

- **Why.** On Sites the platform edge checks the bridge's `OAI-Sites-Authorization` bearer before the Worker runs, and `serviceOwner()` then only reads the two private-Site flags and the stored first-visitor `owner` key. Vercel has no such edge. Passing those flags through there would open the inbox to any caller.
- **Routes.** `site/app/api/service/inbox/[...operation]/route.ts` takes every path under `/api/service/inbox/` ahead of the catch-all, and `image-event` is its own route. On Sites both hand the request to the existing code: bearer at the edge, `serviceOwner()`, same answers. On the Vercel host both run only `signedInboxIngress` in `site/lib/host/vercel/inbox-ingress.ts`; the catch-all inbox branch, its flags and the stored `owner` key are never reached there. Other `/api/service/*` paths (codegraph) are not changed by this work and still depend on those flags: an assignment for the core workstream.
- **Settings (proposed names, for the core workstream to confirm).** All four are required; any one missing or malformed answers `403` and nothing else runs.

  | Name | Where | Value |
  | --- | --- | --- |
  | `ORON_INBOX_INGRESS` | Vercel runtime | must be `signed` |
  | `ORON_INBOX_INGRESS_SECRET` | Vercel runtime and the bridge machine | shared secret, 32 characters or more, used for nothing else |
  | `ORON_INBOX_INGRESS_OWNER` | Vercel runtime | the canonical owner id the bridge acts for |
  | `SITE_ORIGIN` (existing) | Vercel runtime | the one HTTPS origin the ingress is served on; the bridge's `ORON_SITE_ORIGIN` must equal it. An `http:` value leaves the ingress off |

  They are read from `process.env` in that module only, on the Vercel host only, and are not exposed through the composition's `env`. The module does not look at `VERCEL_ENV`: which deployments may carry the settings is the core workstream's gate.
- **Origin.** Before the body is read, the request's effective origin must equal the configured one, else `421` with no receipt. The effective origin is `https://` plus the `Host` header the platform routed the request by. `X-Forwarded-Host`, `X-Forwarded-Proto`, `Forwarded`, `Origin` and `request.url` are not consulted. So a proof for the configured origin is refused on an alias, a generated deployment URL or a second domain that reaches the same settings.
- **Proof.** `Authorization: Oron-Inbox-HMAC-v1 <hex>`, `X-Oron-Timestamp` (Unix seconds), `X-Oron-Nonce` (32 hex). The HMAC-SHA256 covers, one per line: `oron-inbox-ingress-v1`, `POST`, the audience origin, the path, the operation, the timestamp, the nonce, the content type and the SHA-256 of the body bytes. The operation comes from the route, the body is read through a bound before it is hashed, and the compare is constant time. Clock skew allowed: 300 seconds.
- **Scope.** `connect`, `events`, `image-event`, `outbox`, `ack`, `invalidate`, `class-window`: what the bridge calls. `status`, `setup`, longer paths and other methods answer `404`.
- **Replay.** After the signature and clock pass, one `INSERT OR IGNORE` claims `inbox-ingress:nonce:{nonce}` in `keys`; a second use answers `401`. Rows older than 900 seconds are pruned, at most 200 per request. These rows are ordinary `keys` rows and travel with an export, like the scheduler's nonces.
- **Freeze.** Signature and clock need no store. The nonce claim is the first write and runs inside `fencedApi`, so a frozen source answers `503` before the nonce or the event is consumed; the same proof is accepted after the thaw.
- **Receipts.** Every answer after a valid signature, including the replay `401` and the freeze `503`, carries `X-Oron-Inbox-Receipt`: HMAC-SHA256 over `oron-inbox-receipt-v1`, operation, nonce, status and the SHA-256 of the response body. Answers before that point (`401`, `403`, `404`, `413`) carry none.
- **Owner.** The handler runs for `ORON_INBOX_INGRESS_OWNER`, and only when the attached store's `owner` key equals it. That read is inside the write admission, before the nonce claim and dispatch; a mismatch or a store with no owner answers a receipted `409`, claims no nonce and links nothing. The stored value is a check, never the owner used, so a mistaken enrollment or a restored database of another account cannot route events to another scope.
- **Bridge.** With `ORON_INBOX_INGRESS_SECRET` in its environment the bridge signs every request over the exact bytes it sends, accepts any credential-free HTTPS origin, never asks for or sends the Sites service token, and uses an answer only when its receipt verifies. Without it the bridge is exactly as before (Sites origin, bearer). The macOS keychain runner does not carry the new secret yet.
- **Write entry points for the freeze agent.** Both routes write through `db()` inside `fencedApi`; on Sites they reach the already fenced catch-all.

## Export downloads

Implemented; verified with fixture stores and under local `next start`. Not verified on the platform.

- **Routes.** `site/app/api/export/route.ts` and `site/app/api/wiki/export/route.ts` take `GET /api/export` and `GET /api/wiki/export` ahead of the catch-all and call the catch-all handler in process: the same owner check, content and headers. No write, no change to the catch-all.
- **Seam.** `site/lib/host/response-stream.ts`. On the Vercel host (`HOST_KIND`, never a request value) a successful response is sent again as a stream of 64 KiB chunks with no `Content-Length`, one chunk per pull. The handler's body is read as it is pulled and cut with `subarray`, so this seam holds no second copy of the body. On Sites the handler's response is returned unchanged. An error response is never rewritten.
- **Limit of this evidence.** Vercel documents the 4.5 MB cap for buffered Function responses and none for streamed ones. That this route's stream is accepted over 4.5 MB on the platform is intended, not verified. Memory is unchanged: the body is still built whole (about 6 MB at most) before it is sent.


## Write entry points for the freeze agent

These are new state-changing routes outside the shared catch-all wrapper. Each calls `ownerUser` itself. Any write-admission gate on the transport or the shared wrapper must also cover them:

| Route | Writes |
|---|---|
| `POST /api/chat-uploads` | `records` row (`kind = 'chat-upload-staging'`); sweep deletes rows and objects under `chat-upload-staging/{owner}/` |
| `POST /api/chat-uploads/{reference}/{index}` | one object under `chat-upload-staging/{owner}/{reference}/`; `UPDATE` of the session row |
| `POST /api/chat-uploads/{reference}/send` | everything `POST /api/chat` writes (it calls that handler in process, so a gate inside the catch-all `handle` already applies to the turn); then deletes the session row and objects |
| `DELETE /api/chat-uploads/{reference}` | deletes the session row and objects |
| `DELETE /api/chat-uploads/request/{requestId}` | deletes the session rows and objects for that request; runs the sweep |

`GET /api/chat-uploads` writes nothing. On Sites all five write routes answer `404` before any write.

### Freeze and persistence alignment

Status: **implemented and verified with fixtures** against the durable freeze of `codex/oron-vercel-write-freeze` (afa943d, merged here as 2ce02f4; that branch was not changed). The earlier boolean shim (`lib/host/write-freeze.ts`, f95391e) is removed; its results were fixture evidence only.

- **Admission.** Staging writes only through `db()` and `runtime().BUCKET`, which are the fence's bindings when `ORON_CUTOVER_FENCE` is on. The route is exported through `fencedApi(handle)`: one durable admission row per request, taken before its first write reaches a store and released when the response is complete. A frozen source refuses that write and the request answers the fence's `503` with `Retry-After`. Housekeeping outside a request takes its own admission per write. A refusal is rethrown, never counted as a cleanup failure. A request that writes nothing (for example different bytes for a stored slot, `409`) is answered as usual.
- **Not durable.** Staging rows (`kind = 'chat-upload-staging'`) and objects (`chat-upload-staging/`) are listed in `site/lib/host/persistence/transient.ts`. They are outside the snapshot namespace, like `migration:` keys: never read, digested or archived. `exportSnapshot` also refuses a source that still holds any (`transient_state`), including a row with no object, and an empty restore target must hold none. Only the freeze's digest passes `transient: "exclude"`, so a source can be recorded as `drained` before the purge and the purge does not change that digest. That is one line in `sourceDigest` (`lib/host/cutover/admission.ts`), the only edit to a freeze file on this branch; the freeze branch needs the same line.
- **Purge.** `purgeTransientState({ db, bucket, enabled, epoch, token, now })` is an operator action: no route calls it and it refuses unless `enabled` is exactly `true`. It needs the freeze to be recorded as `drained` (a `draining` or `failed` freeze is refused, `not_drained`) with zero admissions.
- **Claim.** The purge starts with one batch that writes `migration:transient-purge-claim` (`epoch`, a claim id, a SHA-256 of the operator token, counts) and replaces the freeze row's token with one known only to the claim, only where the freeze row has that epoch and token and is drained with no admission. From then until the finish `thaw` with the operator's token is refused by its own `WHERE` (`stale_freeze`), `beginFreeze` answers `already_frozen`, and no writer is admitted. Object deletes run inside that interval, so a thaw cannot interleave with them. The finish is one batch: the proof `migration:transient-purge` (only where the claim still holds the freeze and no transient row exists), the operator's token restored, the claim removed.
- **One executor.** A claim records the id of the call that created it. Any other call that finds a claim is refused (`claimed`), with the same operator token or not, because the stores cannot tell a paused executor from a crashed one.
- **Crash recovery.** A crash before the finish leaves the claim: the source stays frozen and cannot be thawed. Recovery is an operator action with the attestation `processConfirmedStopped: true`, as `removeAdmission` requires for a crashed admission: a takeover (`purgeTransientState` with `takeover`) continues the claim and its counts, and `releaseTransientPurge` returns the token to the operator without a proof (`not_attested` without the attestation). Both replace, in one batch, the token the old executor holds. The executor re-reads the freeze row after each object list and immediately before every object delete, and every database write it makes is conditional on its token, so an executor that was only paused does no I/O when it resumes. Residual: a delete request already sent to the object store cannot be recalled; the attestation covers that. `transientPurgeProof` returns a proof only while its epoch is the current freeze and no claim is open.
- **For the freeze workstream.** Excluding thaw is done through the freeze row's token, with no change to `thaw`. If that workstream prefers a native hold in `admission.ts`, the claim row is the place to read. Order: `beginFreeze`, `awaitDrain`, `purgeTransientState`, `confirmQuiescent`, export. The CLI has no purge command yet.
- **No transfer.** A staged request in flight at the freeze finishes under its admission (the drain waits for it) and is then purged. The browser still holds the files and stages again after the thaw. This is tested end to end.
- **Scheduler hook.** Not wired: `serviceTick` is shared code. The hook is one call, `await sweepChatUploads(owner)`; it is bounded (8 sessions, 100 objects per call), safe to repeat, and each of its writes is admitted by the fence.

## Verification

All local, Node v24.23.0, from `site/`. Commands and results are in [PROGRESS.md](PROGRESS.md).

| Behaviour | Status | Evidence |
|---|---|---|
| 6 MiB in five files refused whole by a 4.5 MB cap, then sent, saved and acknowledged through staging; every request under the cap; saved attachments byte-identical; replay without a second model call | verified (fixture stores, stubbed model, real HTTP server, real client code) | `tests/chat-upload-staging.test.ts` |
| Failed turn keeps the session; Retry uploads nothing again; client restages once after `410` | verified (fixture) | same |
| Sources, web flag, privacy revision and validation errors pass through the existing handler | verified (fixture) | same |
| Unauthenticated, spoofed headers, another identity, cross-origin, wrong content type | verified (fixture) | same |
| Six files, over 4 MiB, over 6 MiB combined, unsupported or mismatched type, empty, forged reference or index, wrong size, wrong format, oversized part, two files in one part | verified (fixture) | same |
| Concurrent opens, rival uploads to one slot, concurrent sends: one session, one stored file, one model call, one message | verified (fixture) | same |
| Expiry, 6 session bound, discard, orphan object reconciliation, failed object delete retried | verified (fixture) | same |
| Cap under controlled interleavings (rivals between one request's insert and read-back, and before its insert), 20 concurrent opens, concurrent retries of one request at the cap | verified (fixture; each case fails with the count taken out of the insert) | same |
| Generation bound to the privacy revision: parts and sends refused after a forget whatever revision the client names; a forget between the staged read and turn admission saves nothing; discard and conversation deletion end the generation; cleanup retried after an object store failure | verified (fixture; mutation checked) | same |
| Compiled Vercel build under `next start` behind a 4.5 MB proxy: staged requests fit and all five files reach the chat handler's model step; negative cases | verified (local, real HTTP) | `tests/vercel-chat-uploads.e2e.mjs` |
| Chat composer in Chrome: five files, 6 MiB, staged; Retry reuses them | verified (local, real browser; ends at `503` because the preview has no model credential) | same |
| Durable freeze combined: an in-flight upload holds its admission and the drain waits for it; frozen staging writes answer the fence's `503` with no row or object change; a drained source with staged state refuses export; purge is disabled by default; refused while `draining`, while `failed`, with a wrong epoch or token; a crash during object deletes leaves the claim, the source frozen and `thaw` refused; release and resume refused without the stopped-process attestation, also with the same token and while the first executor is active; attested release without proof; attested takeover of the same claim; a paused executor that was taken over, or released and followed by a thaw and a new live upload, issues no object delete and changes no row when it resumes; `thaw` and `beginFreeze` refused while an object delete is paused; proof bound to the epoch and void after thaw; `confirmQuiescent` and export pass after the purge; the interrupted message is staged again and saved after the thaw | verified (fixture stores, fence on; six mutation checks) | same |
| Inbox image event through the signed ingress: a 4 MiB image is refused as JSON by the 4.5 MB cap and accepted once as `image-event` (4.2 MB request); owner download byte-identical; inline and multipart shapes give one draft and one stored image; fallback to JSON on a server without the route; 15 refusals store nothing; a marked refusal is not retried as JSON | verified (fixture stores, real HTTP, the bridge's own request functions, stubbed draft model) | `tests/inbox-image-event.test.ts` (9), with `personal-inbox-bridge`, `inbox-whatsapp-e2e` and `inbox-api` tests |
| Signed ingress proofs, private-Site flags passed through on purpose: absent proof, Sites bearer only, secret as bearer, wrong secret, other body, other operation, other deployment, other content type, expired, future and malformed are `401` without a receipt and consume nothing; an intercepted bridge request replayed is `401`; one proof sent five times at once is used once; operations outside the set are `404` | verified (fixture, real HTTP, intercepted synthetic requests; two mutation checks) | same file |
| Freeze before consumption: frozen source `503` with a receipt, no nonce row, no event; the same proof accepted after the thaw, then refused as a replay | verified (fixture, fence on) | same file |
| Receipts: the bridge refuses an altered body, a missing receipt, a refusal presented as success and an answer from another server; a receipt does not verify for another request | verified (fixture) | same file |
| Default off: each missing or malformed setting, and an `http:` origin, is `403` | verified (fixture) | same file |
| Origin: on seven other hosts (alias, generated URL, other port, suffix and prefix look-alikes, malformed, absent) a valid proof, a proof signed for that host and an unsigned request are all `421` before the body or nonce is used, with every caller-controlled forwarding header naming the configured origin; on the configured host forwarding headers naming another origin change nothing | verified (fixture, the test server sets `Host` as the edge would; two mutation checks) | same file |
| Owner: store owned by another account, enrollment naming another account, a near-miss id and a store without an owner are a receipted `409` for JSON, image-event and the bridge; no nonce, no draft in either scope, no owner linked | verified (fixture; mutation check) | same file |
| Sites: the same routes hand the request to the existing handler, no proof required, no receipt | verified (fixture, host kind switched in the test) | same file |
| Exports over 4.5 MB (100 synthetic sources): refused when buffered, byte-identical when streamed in chunks of at most 64 KiB; headers kept; `401` without identity; unchanged on Sites; the source body is read only as it is pulled and cancelled when the reader leaves | verified (fixture stores, real HTTP, simulated cap) | `tests/export-stream.test.ts` (7) |
| Compiled Vercel build under `next start`: with 100 synthetic note sources saved through `POST /api/sources`, both exports are over 4,500,000 bytes and arrive without a declared length in many chunks; the image-event route answers with its marker and `403` (ingress off) | see PROGRESS.md for the run and sizes | `tests/vercel-chat-uploads.e2e.mjs` |
| Export over 4.5 MB and a 4 MiB inbox image on the real platform; a real bridge against a hosted preview; the signed ingress with real settings | **not run** |
| Vercel host behaviour the origin check assumes: the function's `Host` is the domain the request was addressed to and cannot be set by a caller to another attached name; functions are never reached over plain HTTP; which generated and alias URLs reach a deployment carrying the settings (they answer `421`); whether deployment protection or a platform redirect changes the path, method or body before the function (the proof would then fail closed) | **needs hosted confirmation** | needs a hosted preview with synthetic stores and private service access |
| Sites client and host keep the multipart request | verified | `tests/chat-upload-transport-sites.test.ts`; compiled Worker under local wrangler (manual, in PROGRESS.md) |
| A saved, acknowledged turn in the compiled Vercel build | **not verified**: the preview composition exposes no model credential | needs gate 4 of MIGRATION.md |
| The real platform cap, `FUNCTION_PAYLOAD_TOO_LARGE`, function duration and memory with 6 MiB in flight, hosted libSQL and Blob behind the ports | **not run** | needs a preview deployment and the PERSISTENCE.md bootstrap |

## Next assignments

1. **Inbox bridge on Vercel: built, hosted check pending.** See "Inbox image event" and "Signed inbox ingress". Remaining: the core workstream confirms the setting names and which deployments may carry them; the keychain runner learns the new secret; the other `/api/service/*` paths get their own ingress or stay closed; run a bridge against a preview; decide whether to raise the 45 second bridge timeout for a 4 MiB upload on a slow link.
2. **Large exports: built, hosted check pending.** See "Export downloads" below. Remaining: on a preview, export a synthetic owner with over 4.5 MB of sources and confirm the platform returns it. If it does not, the export must be split into several requests.
3. **Scheduler sweep, purge command and thaw hold (freeze workstream).** Add `await sweepChatUploads(owner)` to `serviceTick`. Add a `persistence` CLI command that calls `purgeTransientState` (and `releaseTransientPurge`) with the held epoch and token behind an explicit flag. Carry the `transient: "exclude"` line in `sourceDigest` on the freeze branch.
4. **Prompt deletion on forget.** Forget and conversation deletion already end staged generations; their bytes are deleted by the next sweep. To delete them in the same request, the shared forget and delete handlers call `closeChatUploadsFor(owner, { conversationId })` or `sweepChatUploads(owner)`.
5. **Student calendar capture margin.** 4 MiB plus framing fits by about 300 KB. If the per-file limit is ever raised, this route needs the same staging.
