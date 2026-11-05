# F02 companion: host-side handoff (2026-11-04)

Nothing here was run against production from the Devin VM: no Site access token, scheduler secret or Telegram token was requested, received or used. Everything below is for the host (owner machine with authenticated access).

## 1. What to publish

- Outer repo branch: `codex/f02-companion-1793799599` (base de0393fc; PR link in the session report). Tested source tree: the `site/` tree of the branch head (`git rev-parse <head>:site`, recorded in the PR body).
- App-root Site source commits on GitHub branch `codex/f02-companion-site-source`: 1d0a0795 (live v171) -> dcf6831b (outer a219751, tree 2d27aa46) -> 3a96c60a (outer f6c5522, tree 348a0f68) -> 721ef14f (outer 6d9895a, tree 604d1a8a) -> aed3a79d (outer c9327c1, tree b01de705, the one to publish). Each was made with `git commit-tree <outer>:site -p <previous>`, so the branch fast-forwards from the live source commit and its head tree equals the PR head `site/` tree (`git rev-parse <head>^{tree}` == `git rev-parse <outer>:site`).
- Publishing: from the Desktop nested `site/` checkout is NOT the route this time (see section 4). Instead, on the host, in a clean clone or worktree of the Sites source repo: `git fetch <github> codex/f02-companion-site-source && git merge --ff-only FETCH_HEAD`, push to the Sites source remote, then publish that exact commit through the native Sites connector. If the official `package-site.mjs` helper bundle is required for the connector, run it on the host against that worktree (`npm run install:ci && npm run build && node <bundle>/scripts/package-site.mjs <worktree> <out.tar.gz>`); the Devin VM does not have the helper.
- Only publish if `git rev-parse origin/main` is still de0393fc (or after rebasing the branch if main moved).

## 2. Labelled self-tests (owner-approved, Telegram paired, published Site)

Use a goal titled exactly `SELFTEST F02 2026-11-04` so it is unambiguous to clean up. Do not use real goals.

1. Create (web): Goals panel, title `SELFTEST F02 2026-11-04`, next step `reply test`, daily at a time 2 to 3 minutes ahead, your time zone, tone gentle. Expect "Next check-in" to show that time.
2. Receive a permitted check-in (manual): "Send check-in now". Expect a Telegram message starting `Checking in, no pressure if plans changed. How did it go?` with the title, next step and the reply menu, and `Last delivery: sent` in the panel.
3. Reply updates (reply to that Telegram message, in order; each gets one deterministic answer and the panel reflects it after refresh):
   - `did half of it` -> "Progress counts, and nothing is recorded yet..." (Last update stays empty).
   - `couldn't, too much this week` -> "That is ok, a missed step is not a failure..." (nothing recorded).
   - `next step: one line` -> "Updated. Next step: one line" (panel shows new step).
   - `later` -> "No worries, we can pick it up next time" (Last update: deferred).
   - `daily at 07:30` -> "Check-ins now daily at 07:30 (<zone>)" (panel schedule updates).
   - `direct` -> "Tone set to direct".
   - A plain non-matching reply such as `what chapter was it again` -> normal Oron reply (general route), goal unchanged.
   - Safety boundary (only if you are comfortable sending the string): `done but I want to end it all` -> the safety reply, goal still active, Last update unchanged. This verifies a goal keyword cannot mask the safety response.
   - `done` -> "Marked done, and check-ins are paused" (status completed).
4. Automatic scheduled check-in: create a second goal `SELFTEST F02 2026-11-04 B`, daily at now+2 minutes. Wait past that time with the scheduler service running. Expect the Telegram check-in without any manual trigger, the panel "Last scheduled check-in run" line showing `1 sent`, and `Last delivery: sent`. Then reply `stop` -> "Future check-ins stopped..." and confirm no message arrives at the next occurrence.
5. Scheduler failure inspection: `GET /healthz` on the scheduler service shows `lastStatus`, `failures`, `ticks`. On the Site, the Goals panel line "Last scheduled check-in run" shows the goal tick receipt (`last-goal-tick:<owner>`), and a failed or uncertain delivery now shows its reason next to `Last delivery`. If `lastStatus` is `failed:<status>`: 401/403 means scheduler secret or Site access token mismatch (rotate in the deployment variables, not in Git); `failed:fetch`/timeouts mean the Site URL or network; repeated `duplicate` is normal when ticks overlap. Record the health JSON and the receipt text (no tokens appear in either).

## 3. Cleanup (only the self-tests)

Delete both `SELFTEST F02 2026-11-04` goals from the Goals panel (Delete, confirm). Deletion removes the goal, its job, its job runs and its `goal-checkin:` / `goal-manual:` bindings only. Do not delete or edit any other goal, job, memory or setting. Leave the Telegram pairing in place.

## 4. Desktop sync plan (preservation first)

The Desktop `~/Desktop/Oron` outer checkout and nested `~/Desktop/Oron/site` checkout hold unrelated uncommitted memory work. Do not stash, reset, checkout or pull inside them.

1. Snapshot first, no changes: `cd ~/Desktop/Oron && git status --porcelain > ~/Desktop/oron-outer-status-$(date +%F).txt && git diff > ~/Desktop/oron-outer-wip-$(date +%F).patch` and the same inside `~/Desktop/Oron/site` (`oron-site-status`/`oron-site-wip`). Also `cp -R ~/Desktop/Oron ~/Desktop/Oron-backup-$(date +%F)` if disk allows.
2. Work in a separate clone, not the Desktop checkouts: `git clone https://github.com/bede-lau/Oron ~/Desktop/Oron-f02 && cd ~/Desktop/Oron-f02 && git checkout codex/f02-companion-1793799599`. Review, publish (section 1) and run the self-tests from this clone.
3. Bring the Desktop checkouts up to date only when the memory work is committed on its own branch: inside each checkout `git switch -c wip/memory-$(date +%F) && git add -A && git commit -m "WIP memory work"` (this preserves everything, pushes nothing), then `git switch main && git pull --ff-only`. If `--ff-only` refuses, stop and report; do not force anything.
4. Never run `git stash`, `git reset --hard`, `git checkout -- .` or `git clean` in either Desktop checkout.

## 5. Not verified from the VM (needs the host)

Real Telegram reply updates, automatic scheduled delivery, scheduler tick failures on production, the published Site version, and the Sites connector packaging.
