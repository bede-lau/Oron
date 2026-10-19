# Verification record (in progress)

**Current release:** Sites version 86 is published from source `c23305d414f07ae54afc5f1b51405e2e2a163ab3`. The release-owner section at the end supersedes earlier in-progress checkpoints. Browser cases still marked partial or not run remain explicit limits.


This is not a release declaration. The Manja-inspired implementation is still being fixed and has not been deployed.

## Research

Four dedicated audits covered memory, turn taking, dialog/tool loops and Oron integration. A separate read-only evidence audit checked the final reports against Manja commit `97164c7b931725e2d4dae54238c2f2f5c6252040` and found no material mismatch or missed transferable pattern. Manja tests were inspected, not executed. No provider/model API was called.

## Implementation and review

Devin Local / Claude Opus 5.5 Medium owns application coding in Documents/ChatGPT/Oron/site, starting from `fa754c1f9dca6a9acbbd3032f91faa910709bc2b`. Codex owns research, independent review, integration and release. Cursor was excluded. Review findings and acceptance cases are in [review-findings.md](review-findings.md).

- Pre-restart baseline: 663 backend tests passed; the temporary log was lost on restart and must not substitute for final checks.
- First bounded core pass: 31 tests passed, 2 failed; one obsolete gateway assertion and an incomplete Telegram database fixture. The latter blocked a gate, and only the identified owned test child was stopped. This was not a clean pass.
- Provider-mocked context-deletion reproduction: actual retrieval received a canary, the archived conversation was deleted during the mocked model call, and the old code still appended the answer. Owned regression transfer remains pending.
- Second focused pass: conversations 14/14 passed (118 MB maximum RSS); new turn tests 11/14 initially passed (143 MB maximum RSS). All three failures were isolated test-fixture issues; corrected synthetic diagnostics passed 3/3. Source-owned fixture corrections still need transfer and rerun.
- The original context-deletion reproduction now passes against the new atomic message-lineage guard (`pass2-history-delete-race.log`); transfer to owned tests and adjacent/forget variants remain required.
- Gateway, Telegram webhook and runtime workflows: 41/41 passed sequentially with provider network denied (`pass2-gateway-telegram-runtime.log`). This includes the previously blocked webhook fixture, replay after post-commit read failure, and brief generation reuse after a definite send rejection.
- Independent backend and browser-contract review identified deletion resurrection, delayed Telegram FIFO loss, refresh recovery, forget cancellation and retry identity issues. Fixes and final verification pending.
- Synthetic browser fixture uses the real OronApp with local fake API/state and external fetch denied. Final browser execution pending; it cannot establish D1 atomicity by itself.

## Resource and source coordination

After the reported crash, CPU was mostly idle but memory pressure was elevated. This does not establish the cause. Slack, Discord and WhatsApp were normally quit with approval and their processes were verified absent. Cursor was later normally quit after a separate explicit approval; its main process is absent (an auxiliary crash reporter was left alone). Dia and Grok Bot remain open as requested. No force quit was authorized. Pressure subsequently returned to normal.

Heavy checks are sequential, memory-capped and gated on normal pressure. An explicit short-test mode uses a 128 MB Node heap, a two-minute deadline and a capacity/CPU check before allowing warning pressure; it does not authorize builds or previews at warning pressure. The shared runner refuses to start when another check holds its lock and stops only its own process group on critical pressure or sustained CPU saturation. Test runs use a deny-network preload with synthetic fetch responses. Logs, an unverified source checkpoint and protected CSS backups are outside temporary folders.

The separately authorized automatic-memory chat owns canonical Desktop/Oron and a different Devin session. Both chats are coordinating native UI access and release ownership. Canonical source and live deployment have since advanced to version85, source `cee3a8b`, outer GitHub `853238f` (snapshot tree `04fc400`). The canonical branch includes atomic Google field merging with compare-and-swap retries; preserve it during integration. Do not publish the older Documents tree over it. The finished feature commit must be integrated with the latest canonical source and rechecked before Sites/GitHub publication. Preserve the unrelated Documents `app/oron-agents.css` +5/-0 edit.

## Remaining release gates

Resolve all review findings; obtain a stopped-editing Devin handoff; review the final diff; pass focused regressions, a complete backend pass, TypeScript and the native production build; complete provider-free browser recovery/privacy QA; integrate the latest canonical memory/action changes; publish the exact tested source while preserving owner-only access; verify deployment and Desktop/GitHub/Sites alignment. Record actual results here after those gates pass.

## Temporary provider-free UI startup
The actual Documents OronApp and styles loaded successfully through the isolated Vite fixture at localhost5189 with synthetic owner state. The conversation list, composer, Web toggle, source controls, and QA toolbar were visible. External fetches are denied by the fixture. No message was submitted: the initial composer remounted and invalidated its accessibility element before input, so this is startup evidence only. The healthy temporary tab was closed before stopping the owned preview with CtrlC. No final browser acceptance pass is claimed.

## Post-commit forget regression
After the receipt-boundary fix, the independent no-provider actual executeTurn/append/forgetMemories reproduction passes1/1 (about0.26s), log output/manja-20261019/pass4-completion-forget-race.log. This verifies the confirmed deleted-pair case, not all receipt reconstruction/source-revision races or the final integrated release. The earlier failing reproduction is retained in pass3-completion-forget-race.log.

The gateway suite was rerun after the new canonical receipt guards:12/12 passed (about0.58s), output/manja-20261019/pass4-gateway.log. It covers ordinary success, duplicate/aborted transport replay, failure after atomic commit, source revocation, request-field conflict and authentication/size boundaries. Synthetic fetch responses only, with deny-network preload. This is focused evidence; full-suite/browser/integration checks remain pending.

Independent browser-contract fixtures now pass4/4 (about0.11s): output/manja-20261019/outbox-contract-review.test.ts and pass4-outbox-contract.log. Covers cancellation non-2xx/network/malformed responses, no hidden native retry and stable request key, recovery receipt/current-revision gating, stale unsent drop and failed same-key retry, all6 legacy owner entries retained while expired/foreign records are pruned with original File data. This exercises actual helper modules, not IndexedDB transactions or React UI acceptance. Those remain browser acceptance requirements. A cheaper subscription subagent wrote this disposable fixture; root reviewed and ran it with the128MB serial gate and deny-network. No provider API calls.


The rewritten storage-adapter tests pass7/7 after correcting the fake IndexedDB transaction snapshot timing (pass4-outbox.log, about0.24s). An independent cheaper subscription reviewer diagnosed the same fixture issue without edits or execution. The actual adapter retains atomic count+insert; the five-item bound assertion was preserved. Real browser transaction QA is still pending.

## Canonical-source integration checkpoint

The feature branch now contains the canonical/live85 merge commit `69b7d771ff62be5bfa328eeabb579ce9047d6d44`, including the ordinary-success-after-server-forget regression and evidence-lifetime/source-scope guards. It is a two-parent merge of feature checkpoint `2ee5321` and canonical `cee3a8b`; both are ancestors of the merge. All six conflicts were resolved and committed. Only app, component, library and test paths were included; `README.md` and memory docs remain unstaged/untracked. Source paths are clean after the commit. Devin Local has stopped editing with no queued prompt.

After attempting normal app-menu quits for Devin and Cursor, their main processes remained present; no save dialog appeared, and no force quit was used. One gated `conversation-turns` attempt was refused before test startup (`RESOURCE_GATE`, elevated memory pressure; sampled free memory 32%). A later audit after normal-quit attempts sampled 34% free memory, still elevated. This adds no test result. No final post-merge typecheck, complete backend run, build or browser acceptance run has passed. Earlier focused results above remain pre-integration evidence only. The protected CSS stash and backup remain parked and intact pending successful combined checks and release-owner handoff.

## Fifth focused check pass (pre-integration)

TypeScript passed after correcting an optional source-turn ID type. Source-owned conversation-turns tests initially passed30/32; both remaining failures were fixture setup. The key-binding check now inserts the alternative existing chat and separately checks missing-chat status. The calendar deletion is injected at the actual capture-write boundary after context read, retaining the expected refusal. Rerun:32/32 passed (about1.03s), pass5-turns.log. Covers first-completion forget, lease expiry without reconcile, all-caller revision snapshots, automatic retry privacy, cross-transport stable keys, pre-admission cancellation, abandoned manual brief, action-lineage removal and calendar continuation replay.

Eight related suites then passed serially: gateway12, Telegram webhook13, runtime workflows16, actions store23, conversations14, forget races14, agent context21, browser outbox7. Each uses the128MB resource gate and deny-network preload. Logs pass5-<suite>.log. These are focused pre-integration results, not a complete release pass. Direct action GET refinement and Retry/Discard race were queued for Devin after this pass; final source and combined checks remain pending.

Sixth focused pass after direct action-read refinement: TypeScript0errors, conversation-turns33/33 (about0.73s), actions-store23/23 (about0.14s), logs pass6-*.log. Independent read-only backend recheck found no distinct regression in #21/#22: creation/update/key reuse/list/direct GET guards, deletion cleanup and deterministic continuation edges. No final combined-source clean pass claimed; Retry/Discard fix #23 still in progress.

## Cancellation review closure (pre-integration)

Client review found #23 (pending Retry versus Discard, then drain selection) and #24 (unbound Discard hiding before durable persistence), plus unchecked-content exposure when Discard changed recovery status. Devin added synchronous discarded/retry ownership, sendable drain selection, final recovery checks, confirmed deletion/content-free discard fallback and truthful all-storage-failure behavior. Content remains hidden whenever unverified across all statuses. Independent read-only recheck of the changed client paths reported no further concrete finding; browser execution remains required.

Latest outbox check pass12:12/12 passed, about0.33s. Latest TypeScript attempt was NOT RUN: resource gate refused elevated memory pressure/headroom. Do not count that as type-check success. Two new test literal typing errors are being corrected before the stopped-source checkpoint. Earlier type checks passed through pass11. No full/backend/build/browser/integration/deployment declaration is made.

## Final stopped-source verification update

The following results supersede the earlier pending-check statements above. Devin Local stopped with an empty queue before checks. A final independent review found no further issue in the second evidence-read correction. The final source also includes unconditional canonical receipt verification after a held first success, nondestructive handling of uncertain draft evidence, and account-scoped outbox expiry.

- `conversation-turns.test.ts`: 61/61 passed, including history revision checks, held source/memory/unchanged receipts, and failure on the second evidence-anchor read.
- `outbox.test.ts`: 15/15 passed, including A → B → A recovery and preservation of keys/files.
- TypeScript passed (`tsc --noEmit -p .`).
- Complete backend suite: 800/800 passed sequentially with the deny-network preload.
- Native production build passed all five stages. Existing CSS import-order and large-chunk warnings were emitted without build failure.
- These final checks used `resource-run.py` serially after Devin stopped. The command output was observed in-session; no separate raw logs were written for this last run. This verifies the stopped Documents source only. It is not a release declaration and no deployment/live-tree match is claimed.

### Browser acceptance case record

Actual OronApp was exercised through the synthetic API, with external fetch denied. “Partial” means only the explicitly described part was observed; helper/backend checks do not count as browser acceptance.

| Case | Status | Evidence or limit |
|---|---|---|
| 1. Burst A/B/C ordering | Pass | Three submissions produced three ordered user/assistant pairs, three request keys and one conversation. |
| 2. Commit then lost response / retry | Pass | Same key retried; one generation, one conversation, one canonical pair. |
| 3. Reload active and waiting items | Pass | Release-owner smoke on c23305d: held committed A, queued B, reloaded; A restored once and B required explicit Resume. Two POSTs, two generations, one conversation and four messages. |
| 4. Failure after action creation / retry | Not run | Backend retry tests passed in the full suite; no browser action-draft scenario was exercised. |
| 5. Forget/discard while queued | Not run | No browser cancellation/forget-during-poll sequence was exercised. |
| 6. Owner isolation and storage failure | Not run | Actual IndexedDB concurrency is recorded at case 11; owner-isolation and blocked-storage UI paths were not exercised. |
| 7. Attachment persistence and send | Pass | A 54-byte text file was accepted with queued B, retained across page reload, resumed and sent once. Its name, MIME type and size matched the saved message. |
| 8. Accessibility, keyboard and visual screenshot | Partial | Release-owner Enter submission and Shift+Enter multiline input passed; a screenshot and visible request-count JSON were saved. Full accessibility and overflow audit were not repeated. |
| 9. Delayed duplicate Enter, draft continuity and forget | Partial | With `?acceptanceDelay=5000`, A and queued B each completed in one conversation with two request keys and two generations. Same-text double submit, files, chat switching, reload and forget while acceptance is pending were not exercised. |
| 10. Failed conversation binding | Pass | On `?binding=fail`, the message remained held and visible; fixture counts showed no chat request, generation, turn, or persisted message. |
| 11. Two-tab owner limit and recovery | Partial | Real IndexedDB accepted 5/10 concurrent inserts, rejected 5/10 and recovered 5/5. A → B → A across two connections preserved each account’s keys and `File` blobs. Separate browser tabs and composer recovery were not exercised. |
| 12. Cancellation network/HTTP failure | Not run | Fixture supports the flags, but no cancellation failure sequence was exercised. |
| 13. Retry/Discard race and failed storage | Not run | No held-privacy-check and injected storage-failure sequence was exercised. |
| 14. Unbound discard with both storage operations failing | Not run | Fixture does not inject the required remove/cancel-store failures. |
| 15. Hidden recovery discard with privacy unavailable | Not run | Privacy-offline exists in the fixture, but paired storage-failure injection and DOM-leak checks were not performed. |
| 16. Held success across another-session forget | Partial | Actual mounted OronApp rejected held successes after server-only forget, source refresh (privacy revision unchanged) and cited-memory update (privacy revision unchanged); the unaffected control applied exactly once. Each case kept the original key and one POST/generation. Gateway/event transport was not browser-exercised. |

Additional UI observations: the synthetic failed-binding case showed no chat POST/generation; delayed A/B remained ordered; the stale-receipt cases displayed the explicit notice that the reply was left out, while the unaffected case rendered its canonical reply once. A final screenshot was visible inline during the session but was not saved as a file. The fixture’s missing response argument on receipt branches was corrected in the output-only middleware before final held-response checks.

The temporary preview was stopped intentionally with Ctrl-C after closing its QA tab. `resource-run.py` returned 75 because its `KeyboardInterrupt` handler marks an intentional stop as aborted; this was not a failed browser test or a denied startup. The protected CSS remains parked in stash `f8cfa40e448e793efadccf83e530fc8f17d8348a`; the stashed file hash remains `d79a276813ce8061904eb3829de56105efde6589`.


## Release-owner verification of c23305d

Canonical Desktop source was fast-forwarded to `c23305d414f07ae54afc5f1b51405e2e2a163ab3` without a new source commit. Independent focused review cleared all three release blockers. The release owner then ran the full suite again in Desktop: **800/800 passed**, TypeScript exited 0, and production build exited 0 before the native source helper pushed and packaged the same commit.

Retained private evidence under `~/Desktop/Oron/outputs/auto-memory-2026-10-19/`: `c233-canonical-backend.log`, `c233-canonical-typecheck.log` (empty on success; exit observed), `c233-canonical-build.log`, `combined-recovery-qa.json`, and `combined-recovery-qa.png`. These output artifacts are intentionally ignored by Git. The JSON records the source commit and observed synthetic UI counters.

Sites saved version **86**, source `c23305d414f07ae54afc5f1b51405e2e2a163ab3`; deployment `appgdep_6ad67a4b2660819194c769e054e28343` succeeded at 2026-10-19 20:15:30 UTC (21:15 London). Owner-private audience, environment revision 6 and the existing memory-only/paused-delivery schedules are preserved. Remaining browser cases marked partial or not run above are not represented as passed.
