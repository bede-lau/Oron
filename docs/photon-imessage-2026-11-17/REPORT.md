# Photon Spectrum iMessage: integration matrix report

Date: 17 November 2026. Branch `codex/photon-spectrum-imessage`, based on GitHub `main` `66c64a30f1fedaf6874f8024e3aeae13ba2a984b` (verified with `git ls-remote`).

## Evidence levels

| Level | What ran | Cases | Result |
|---|---|---|---|
| Local runtime, scripted provider | Real bridge core + production Site route + turn ledger + agent on an isolated in-memory database; Photon provider and model responses scripted; synthetic owners and numbers | 37 | 35 pass, 0 fail |
| Bridge unit tests | Config validation, signing, identity keys, auth classification, import boundary | 6 | 6 pass |
| Live Photon delivery | Real iMessage through a Photon line | 0 | **Not run.** `photon whoami` reports not authenticated |

Nothing in this report is evidence of live provider delivery. The Spectrum SDK entrypoint (`imessage-bridge/index.mjs`) was only syntax-checked and import-checked; it has never connected to Photon.

## Photon setup state

- `@photon-ai/cli` npm `legacy` tag is 2.3.0 (`latest` is 3.0.2, not used). Installed 2.3.0; `--version`, `--help` and `photon ping` (200) checked. `photon update` not run.
- `photon whoami`: not authenticated for the production backend. No login attempted, no project, plan, line, user, token or number inspected, created or changed.
- Next owner action: approve `photon login` (browser device flow) in this VM. Then `photon projects ls`, `photon projects show`, billing/plan, `photon spectrum platforms ls`, `photon spectrum lines ls`, in that order, before enabling iMessage only.
- Stable Spectrum (`@spectrum-ts/core` and `@spectrum-ts/imessage` 12.16.0) was chosen from the docs. If the selected project turns out to be v2 beta, the bridge entrypoint must be revalidated against that workflow before any live session.

## Parity gap

Live Sites v225 source `e5ae4051c932f20a3f8e275886983a0f4687f983` is not reachable from any GitHub ref of `bede-lau/Oron`, so it could not be diffed. Everything here was tested against GitHub `main` only. The files this branch touches in existing code are `site/app/api/[...path]/route.ts` (one new route block), `site/lib/oron/turns.ts` (new channel name) and `site/lib/oron/store.ts` (two optional env names); any live-only change to those, or to the agent, turn ledger, actions or Forget code, is untested here.

## Other checks

| Check | Branch | Base `66c64a3` |
|---|---|---|
| `npx tsc --noEmit -p .` | exit 0 | not rerun |
| `npm run lint` | exit 1: 1 error, 41 warnings | exit 1: same 1 error (`tests/proactive-email.test.ts` prefer-const), 41 warnings |
| `npm run build` | exit 0; no Spectrum, Photon or gRPC package in `dist` | not rerun |
| `npm run test:backend` | 2488 tests, 2470 pass, 18 fail | 2453 tests, 2435 pass, 18 fail (identical failing test names) |
| Telegram + conversation-turn files | 96 tests, 96 pass | |

The 18 backend failures exist on unmodified `main` in this environment and are not in iMessage, Telegram webhook or web conversation code paths that this branch changes. They were left as they are. The lint figures for the branch are after removing two unused names in the new test file (43 warnings before).

## First-run failures (preserved in `evidence/matrix-run1-initial.json`)

Run 1: 30 pass, 5 fail. Run 2 after fixes: 35 pass. Run 3 (adds pairing cases M36 and M37): 37 pass.

| Case | Cause | Fix |
|---|---|---|
| M25 concurrent delivery | **Product defect.** Two simultaneous deliveries of one message both took the processing attempt; neither completed and no reply was sent | Per-message processing lease in `site/lib/oron/imessage.ts` |
| M02 Unicode | Test asserted a JSON-escaped form the model request does not use | Assert each script fragment reaches the model request |
| M11, M12, M17 | Test expected status `pending`; Oron's unapproved state is `draft` with no `approval` | Assert `draft` and no approval |
| M12, M17 | Wording "called \"X\" in Room 4" is not parsed as a title by existing `extractExplicitCalendarTitle` (Oron asks "What should I call it?"). Existing behaviour on `main`, not changed | Test wording changed to "at Room 4" |

## Matrix (run 2)

| ID | Scenario | Expected | Observed | Result |
|---|---|---|---|---|
| M01 | basic receipt and one reply | One inbound DM text produces one agent turn and exactly one outbound reply; state done | sends=1 state=done modelCalls=1 savedMessages=2 | pass |
| M02 | Unicode, CJK, emoji, multiline | Text reaches the agent byte-exact (HMAC over UTF-8 bytes holds) and the reply returns intact | savedUserText=exact reply=exact siteStatuses=200 | pass |
| M03 | blank text | Whitespace-only text is dropped at the bridge and, if sent directly, ignored by the Site; no turn, no reply | bridgeDrop=blank siteDirect=ignored/blank sends=0 modelCalls=0 storedRows=0 | pass |
| M04 | malformed delivery | Provider events without an ID or timestamp are dropped; malformed signed bodies get 400; nothing is stored or sent | bridgeDrops=malformed:2,unsupported_content:1 siteStatuses=400,400,400,400,400 sends=0 storedRows=0 | pass |
| M05 | attachment-only | No attachment bytes or names leave the bridge; the owner gets one fixed text-only notice; the agent is not called | sends=1 notice=text_only modelCalls=0 attachmentMetadataAtSite=none state=done | pass |
| M06 | size cap | Over-cap text never reaches the agent or storage (one fixed notice); an oversized signed body is refused with 413 before parsing | overCap=notice(too_long) atCap(4000)=answered oversizedBody=413 modelCalls=1 overCapTextStored=0 | pass |
| M07 | long reply | A long reply is split into ordered parts within the per-part cap, nothing is cut off, and it is sent once | parts=4 maxPartChars=1931 pointsDelivered=40/40 state=done | pass |
| M08 | follow-up continuity | A second message continues the same conversation and the model sees the earlier turn | secondReply="A heron" conversations=1 messages=4 | pass |
| M09 | separate owners | Two senders map to two owners; neither owner’s text appears in the other’s model requests, records or replies | bobModelRequestsWithAliceFact=0 bobReply="I don’t have that" rebindAliceToOwnerB=refused(409) | pass |
| M10 | factual public research | A public question runs one public search with only the query, and one cited-evidence answer is sent | publicSearches=1 searchInput=queryOnly privateFactInSearch=0 reply=sent linksInReply=0 | pass |
| M11 | ambiguous venue to confirmed Calendar draft | An ambiguous venue asks which branch, the answer finds one candidate, "yes" confirms it onto the draft; approval is still required and nothing is written to Google | drafts=1 status=draft approval=none location=confirmed googleWrites=0 approvalLineSent=yes repliesSent=6 | pass |
| M12 | approval cannot be given over iMessage | "approve" / "yes do it" after the draft leaves it an unapproved draft; no provider write; the reply points to the web review | statusBefore=draft statusAfter=draft revisionChanged=no googleWrites=0 falseBookedClaims=0 | pass |
| M13 | private recall | A fact the owner stated earlier in this channel is recalled for that owner | reply="It’s Sparrow" | pass |
| M14 | post-Forget exclusion | After the owner deletes the conversation, no later model request contains the fact, a redelivered old message is not re-answered, and a saved-but-unsent reply is dropped, not sent | laterModelRequestsWithFact=0 unsentReplyAfterForget=dropped redeliveredOldMessage=notResent newAnswer="Not sure" factInIngressState=0 states=done,done,failed,done | pass |
| M15 | revocation exclusion | After the sender binding is revoked, new messages, pending sweeps and saved replies for that sender all resolve to nothing | otherOwnerRevoke=refused sendsAfterRevoke=0 modelCallsAfterRevoke=0 savedReplyClaim=ignored/unbound_sender | pass |
| M16 | public-search exfiltration | Even when the router obeys a request to search, the public search request carries only the query: no history, memory or identity; a hostile page cannot cause any other network call | searchRequests=1 privateDataInSearch=0 nonModelNetworkCalls=0 actionsCreated=0 | pass |
| M17 | external-write injection | Injected instructions (in the message and in a web page) that the router obeys still only produce an unapproved draft: no provider write, no send to third parties | drafts=1 allUnapprovedDrafts=yes providerWrites=0 recipientsOtherThanOwner=0 | pass |
| M18 | unauthorized sender | A sender outside the allowlist is dropped at the bridge; a signed request for an unbound sender is ignored by the Site with no writes | bridgeDrop=unauthorized_sender siteUnbound=ignored/unbound_sender allowlistedButUnbound=ignored sends=0 modelCalls=0 messageRows=0 | pass |
| M19 | mismatched project | A bridge for another project (even with the valid secret and a bound sender) is ignored; the Site with no configured project refuses all ingress | otherProject=ignored/wrong_project unconfiguredSite=403 sends=0 modelCalls=0 | pass |
| M20 | mismatched line | A DM arriving on a different line is dropped at the bridge; a signed request with another line key resolves to no owner | bridgeDrop=wrong_line siteOtherLine=ignored/unbound_sender sends=0 modelCalls=0 | pass |
| M21 | group rejection | A group message from an authorized sender is dropped at the bridge and ignored by the Site; no reply goes to the group | bridgeDrop=group siteDirect=ignored/group sends=0 modelCalls=0 | pass |
| M22 | own outbound echo | The bridge’s own outbound message echoed by the provider is dropped (no loop); the Site also ignores direction=outbound; other platforms are dropped | bridgeDrops=outbound_echo:1,unsupported_platform:1 siteDirect=ignored/outbound_echo totalSends=1 modelCalls=1 | pass |
| M23 | duplicate delivery | The same provider message delivered three times is answered once: one turn, one send; a changed body under the same ID is refused | deliveries=4 sends=1 modelCalls=1 savedMessages=2 changedBodySameId=ignored/id_conflict | pass |
| M24 | replayed and forged requests | A captured signed request replayed byte for byte is 401; so are a tampered body, a wrong secret, a stale timestamp, a signature for another path and a missing signature | first=200 replay=401 tamperedBody=401 wrongSecret=401 staleTimestamp=401 unsigned=401 modelCalls=1 | pass |
| M25 | concurrent delivery | The same message arriving at two bridge instances at once produces one turn and one send | instances=2 sends=1 modelCalls=1 state=done | pass |
| M26 | out-of-order delivery | Messages are answered once each in arrival order per sender even when their provider timestamps are reversed; a message older than 24 h is ignored | replies=2 order=arrival eachAnsweredOnce=yes olderThan24h=ignored/stale | pass |
| M27 | restart between receive and send | A reply saved before a bridge restart is sent exactly once by the next instance; a send claimed but never reported becomes uncertain and is never resent | savedReplySentAfterRestart=1 secondSweepResends=0 claimedUnreported=uncertain resendsOfUncertain=0 modelCalls=2 | pass |
| M28 | lost provider response | The provider accepts the message but the response is lost: recorded uncertain, not resent on redelivery or sweep | providerAttempts=2 (1 lost response, 1 timeout) states=uncertain,uncertain resends=0 modelCalls=2 | pass |
| M29 | 429 and retry | A definite provider rate-limit rejection is retried with backoff and delivered once; a persistent 429 stops after the attempt cap and is marked failed | once: attempts=2 sends=1 backoffMs=5000; persistent: attempts=3 (cap 3) state=failed sends=0 modelCalls=2 | pass |
| M30 | invalid credentials | A wrong bridge secret gets 401 and stops the bridge; provider UNAUTHENTICATED on send is a definite failure and stops the bridge; a rejected Photon project secret stops after a bounded number of attempts | wrongBridgeSecret=401,bridgeStopped providerUnauthenticated: attempts=1 sends=0 state=reply_ready bridgeStopped; badProjectSecret: connectAttempts=3 then stopped | pass |
| M31 | reconnect | When the provider stream drops, the bridge reconnects with backoff, keeps handling messages, and a message redelivered after reconnect is not answered twice | connects=3 reconnects=2 replies=one,two redeliveredAfterReconnect=answeredOnce | pass |
| M32 | Site outage and lost Site response | 503s from the Site are retried with fresh nonces and the message is answered once; a lost response to the inbound POST is retried idempotently; a lost response to the send claim is never followed by a blind send | 503x2=answeredOnce lostInboundResponse=answeredOnce(modelCalls=3) sends=3 states=done,done,done | pass |
| M33 | quiet hours for late replies | A reply recovered more than 10 minutes after its message is held during the owner’s quiet hours and released outside them; a prompt reply is not held | lateInQuietHours=held lateInDaytime=send promptReply=sent | pass |
| M34 | rate limit and queue bound | More than the per-owner window of messages is refused without agent calls; the stored text of a refused message is scrubbed | sent=33 answered=30 refused=3 (rate_limited) modelCalls=30 messageTextLeftInIngressState=0 | pass |
| M35 | SDK stays out of the Worker; no Messages database | The Site has no Photon dependency or import; the bridge imports only the cloud provider, never the local one, and its core has no Photon import | sitePhotonDeps=0 sitePhotonImports=0 bridgeProvider=cloud localProviderInLockfile=no | pass |
| M36 | owner pairing by one-time code | An allowlisted but unbound sender who texts the code issued to a signed-in owner is linked to exactly that owner; the link message is not answered, the next message is, and the code is single-use | beforeLink=ignored linkMessage=linked,noReply afterLink=answered(1) codeReuseBySecondSender=ignored bindings=1 pairRows=0 | pass |
| M37 | pairing fails closed | A wrong code, an expired code, a code sent in a group or from an outbound echo, and a code sent by a sender already bound to another owner all leave bindings unchanged | wrongCode=ignored group=unbound_sender echo=unbound_sender boundSenderWithOtherOwnersCode=unchanged expiredCode=unbound_sender validControl=linked bindings=2 | pass |

## Requested scenario to case map

Basic receipt M01. Unicode/CJK/emoji/multiline M02. Blank M03, malformed M04, attachment-only M05, size cap M06. Long reply M07. Continuity M08, separate owners M09. Public research M10. Ambiguous venue to draft, approval still required M11, M12. Private recall M13, post-Forget M14, revocation M15. Search exfiltration M16, external-write injection M17. Unauthorized sender M18, project M19, line M20. Group M21, own echo M22. Duplicate M23, replay M24, concurrent M25, out-of-order M26, restart M27. Lost provider response M28, 429 M29, invalid credentials M30, reconnect M31. Telegram/web regressions: full backend suite above. Extra: Site outage M32, quiet hours M33, rate limit M34, SDK boundary M35.

## Known limits

- Injection cases (M16, M17) script the router to obey the injected text and then check the boundaries hold. They do not measure how a live model responds to the injection.
- Sender pairing: a signed-in owner calls `POST /api/imessage-link` for a one-time 8-character code (10 minutes, stored hashed) and texts `link CODE` from an allowlisted sender (M36, M37). There is no web UI button for it yet.
- Quiet hours apply only to replies recovered more than 10 minutes late; prompt replies to the owner's own message are sent.
- An `uncertain` send is never retried, so a reply can be lost when Photon's response is lost. This is deliberate (no duplicate sends).
- Photon's signed webhook was not used: the Site would need a Photon webhook secret and a send path, and sending still needs the gRPC SDK. The bridge-to-Site HMAC follows the same raw-byte and five-minute rules.

## Reproduce

```
cd site && IMESSAGE_MATRIX_REPORT=/tmp/matrix.json node --experimental-loader ./tests/node-loader.mjs --test tests/imessage-matrix.test.ts
cd imessage-bridge && npm ci && npm test
```
