# Telegram image scheduling: progress checkpoint

Branch `codex/oron-telegram-image-scheduling`, based on `origin/main` 87c8dfe6. Fixture evidence only.

## Design (intended)

- New adapter `site/lib/oron/telegram-images.ts`: image descriptor from a private message (`photo` sizes, or an image `document`), a pending reference record (`telegram-image-ref`, id `tgimg:<chat>:<message>`), eligibility, verified bounded download.
- Reference fields: chat, user, message, update, file id, unique id, MIME, declared size, forwarded flag, privacy revision, `implicitUntil` (5 min, deictic follow-up), `expiresAt` (24 h, explicit reply), `claimedBy` update id.
- Authority: only the owner's own caption, typed text or reply text is a command. Forwarded captions and image text are evidence only. A forwarded photo is stored as a reference, never run.
- Flows in `telegram.ts` `handleUpdate`: (1) own photo + caption runs an image turn; (2) captionless photo stores a reference silently; (3) deictic scheduling or booking text with exactly one implicit reference runs an image turn, several ask which, none keeps the old no-image path; (4) reply to a photo uses its reference, or asks for a re-send when it is gone.
- Image turn: skips Telegram task routing, re-checks pairing and privacy revision after download, stores bytes through `saveChatAttachments` inside `executeTurn`, calls `ask(..., attachments)`, deletes the upload on a definite failure, and sends a truthful notice for media, storage and provider errors.
- `attachment-calendar.ts`: `requestsAttachmentEvent` also accepts the exact deictic schedule command ("Can you schedule this"); new `attachmentBookingIntent` separates a calendar copy from an external booking or registration.
- `agent.ts`: an external booking or registration request with only an image states the limitation and asks intent. It never drafts a calendar copy in its place.
- Tests: `site/tests/telegram-image-scheduling.test.ts` (webhook into the real `ask`) plus additions to the calendar attachment tests.

## Checkpoints

1. Design recorded. No source edit yet.
2. Saved `site/lib/oron/telegram-images.ts` (new adapter: descriptor, reference store, claim, purge, verified download, notices). Depends on `attachmentBookingIntent`, not yet written. Not compiled yet.
3. Saved `site/lib/oron/attachment-calendar.ts`: `requestsAttachmentEvent` accepts the deictic schedule command; added `attachmentBookingIntent`. Next: `agent.ts` external booking limitation.
4. Saved `site/lib/oron/agent.ts`: external booking or registration beside an upload returns a deterministic limitation and asks intent (`attachment_booking_unsupported`), before any workspace routing. Next: wire `telegram.ts`.
5. Saved `site/lib/oron/telegram.ts`: `handleUpdate` and `enqueueUpdate` admit a linked owner's image; image block (own caption, explicit reply via bound reference, single recent image for deictic text, album and problem notices); fence after download; upload stored inside `executeTurn`, removed on a definite failure; truthful failure notice; reply bound to the pair; `disconnectBot` purges references. Next: typecheck, then tests.
6. Saved `site/tests/telegram-image-scheduling.test.ts` with the fixture (webhook into real `ask`, fake Telegram, model, Google, in-memory bucket) and the first test (caption, review, draft, approval). Not run yet.
7. First fixture test passes (1/1). Saved `telegram-images.ts` again: a zero-byte provider file is reported as empty. Next: remaining webhook and normal-ask tests.
8. Saved more tests in `telegram-image-scheduling.test.ts` (follow-up, no-image, expiry, several images, opaque and ambiguous, bad media, external booking, normal ask, missing permission probe). Running next.
9. Saved test fix: the privacy check skips the zero-byte fixture file; permission probe prints to stderr. 9/10 passed before this fix.
10. Saved remaining tests (permission trace assertions, retry and provider failure, re-link, privacy change, disconnect, mid-download re-link, forwarded and stranger, lost acknowledgement). Running next.
11. Saved test fix (stranger reply needs a router fixture decision; lost acknowledgement asserts the existing "I’ll check and let you know"). 14/15 passed before this fix.
12. All 15 fixture tests passed. Owner review note: a screenshot of an unbooked or optional provider slot with "Can you schedule this" must ask copy or booking first. Gap confirmed in source (the extraction had no such signal). Saved `attachment-calendar.ts` (`offersBooking` in the extraction schema and instruction; question before any payload for a deictic request) and one new test. Running next.
13. 16/16 fixture tests pass. Committed, then merged `origin/main` 700be460 (#203) with no conflict. Deviation: checkpoint 12 covered two saved files (source and test) in one command.
14. Saved docs: architecture.md (contract), design.md (lifecycle and verification matrix), decisions.md (decision). Next: full checks.
15. Saved test typing fix (Uint8Array<ArrayBuffer>) after tsc reported two test-only errors.
16. Saved lint fix in the test (prefer-const). tsc exit 0; relay tests 8/8; scheduler tests 17/17.

## Verification (fixtures only, Node 24, after merging `origin/main` 700be460)

| Command (in `site/` unless noted) | Result |
| --- | --- |
| `node --experimental-loader ./tests/node-loader.mjs --test tests/telegram-image-scheduling.test.ts` | exit 0, 16 tests, 16 pass |
| Same file on a detached worktree of 700be460 | exit 1, module missing; with the adapter constants stubbed: 16 tests, 1 pass (no-image behaviour), 15 fail |
| `npm run test:backend` | exit 0, 3595 tests, 3577 pass, 0 fail, 18 skipped |
| `npx tsc --noEmit -p .` | exit 0 |
| `npx eslint` on the five changed source and test files | exit 0 |
| `npm run build` | exit 0 |
| `node --test tests/*.test.mjs` in `telegram-relay/` | exit 0, 8 pass |
| `node --test tests/*.test.mjs` in `scheduler-service/` | exit 0, 17 pass |

Relay and worker config: no change needed. The relay forwards the raw update and `allowed_updates` already includes `message`, which carries photos and documents.

## Blocking review on b53ccaef

17. Saved `attachment-calendar.ts`: a leading provider verb (book, reserve, enrol, register, RSVP, sign up, tickets) is a calendar request only with an explicit calendar destination; `bookingIntent` is persisted on the review and only the explicit "calendar copy" selection resolves it. Next: `agent.ts` passes the prior intent and words the unresolved reply.
18. Saved `agent.ts`: passes the stored `bookingIntent` to the extraction, refuses a draft while it is unresolved, and words the unresolved reply. Then a second blocking review (media) arrived: implicit eligibility, text/photo race, payload and reference lifetime, privacy revision pinned to `executeTurn`. Next: tests for the intent fixes, then the media work.
19. Merged origin/main ca293d9 (#204). Three docs conflicts (both sides appended a section): kept both, main's section first.
20. More review notes received: committed turn must replay before photo resolution; implicit adoption only for deictic media references; exact continuation commands must not depend on the router. Saved `attachment-calendar.ts`: `deicticMediaRequest`. Next: `telegram-images.ts`.
21. Saved `telegram-images.ts`: explicit `implicit` eligibility, deictic-only adoption, `claimedTelegramImage`, purge by stale privacy revision, `scrubTelegramMediaPayloads` (tombstone, one-hour bound), `sweepTelegramImages`, `imageUpdateInFlight`. Next: `agent.ts` owned continuation.
22. Saved `agent.ts` (two saves, one checkpoint): `ownedEventContinuation` sends the exact displayed commands of an active review to its handler with no router call (workflow-stop routing and workspace routing skipped for them; voice and generated prompts excluded). Next: `telegram.ts` restructure.
23. Saved `telegram.ts`: binding resolved before any download; committed turn replayed without resolving the image; explicit use consumes; in-flight image update asks; `imageFence` (pair, reference, update claim) after download and inside the turn before storing; privacy revision passed to `executeTurn`; request hash keyed by image message; payload scrub on entry, in `finally` and in `drainTelegram`. Next: conversations.ts forget cleanup and service tick, then typecheck.
24. Saved `conversations.ts`: each privacy-revision bump batch also deletes `telegram-image-ref` records (literal cleanup on forget and chat deletion). Next: service tick.
25. Saved `service.ts`: scheduler tick segment `telegram-image-purge` runs `sweepTelegramImages`. Next: typecheck and tests.
26. Saved `telegram.ts`: a fence failure in the same chat (privacy change, reference gone) sends the re-send notice; a re-link stays silent (the bound send refuses a changed pair).
27. Saved test updates: provider phrases through `ask`, unresolved slot intent, router-clarify regression, implicit eligibility, text/photo race, rejected reply with missing media, payload and reference lifetime, privacy change during download. Running next.
28. Saved test fix: an expired review is no longer the active turn, so the words go to the router; the assertion is that no draft is made. 21/22 passed before.
29. Saved test fix: the no-review case is its own test (one fixture per test).
30. 23/23 fixture tests pass; tsc exit 0; eslint on changed files 0 errors. Saved docs for the review round (architecture, design, decisions). Full backend suite and build running.
31. Backend suite: 3606 tests, 2 fail, both from the new telegram-image-purge scheduler segment (stub list and deferred count 6 to 7). Saved both test updates. Build exit 0.
32. Saved P1 fixes: forget batches retire unfinished media updates to payload-free tombstones; in-flight check runs before adopting a recent image; fence checked before download and after attachment storage. Tests next.
33. Saved: compound provider+calendar instruction stays a booking request; 'Schedule this event/one' adopts; verified attachment-sourced calendar copy says 'Added to your calendar' (action-replies).
34. Saved fixtures: pre-commit failure then forget then retry/drain, forget during attachment storage, older A plus in-flight B, sourced-copy wording, compound provider phrase, adoption phrases.
35. Merged origin/main 01f2496 (#205): docs conflicts keep both sections; agent.ts workspaceChoice keeps the owned-continuation bypass ahead of main's document capture.
36. Backend suite: 109 failures, all 'no such table: telegram_updates' in stores built without the Telegram table. Forget batches now include the retire statement only when that table exists.
37. Review round on 29a5c42 plus owner race: reference INSERT conditional on processing claim, admitted privacy revision and pairing; captionless finish advances only its own claim; upload cleanup before unpaired retire; retire statement honours the source fence; calendar destination after a joined name stays a calendar copy.
38. research-paper test store applied only migration 0000 (no payload column); it now also applies 0001, the shipped schema the forget batch relies on.
39. Merged origin/main 622d85a (#207): docs conflicts keep both entries, no source conflicts.
40. Review on 69f2a3a: second-instruction verb list after a conjunction widened (create, make, draft, prepare, set, record, write, keep, include, drop, slot, have, get) with fixture phrases.
41. Merged origin/main 51d2d9f (#208): docs keep both entries; agent.ts workspaceChoice keeps the owned-continuation bypass ahead of main's inventory route.
