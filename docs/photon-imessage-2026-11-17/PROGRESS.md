# Photon Spectrum iMessage trial: progress checkpoint

Branch `codex/photon-spectrum-imessage` from GitHub main `66c64a30f1fedaf6874f8024e3aeae13ba2a984b` (verified with `git ls-remote`).
Docs version used: Photon **Stable** (Spectrum, `spectrum-ts`, `@photon-ai/cli@legacy`). No Beta/v2 commands mixed in.

## Done
- npm `legacy` dist-tag of `@photon-ai/cli` = 2.3.0 (latest = 3.0.2, not used). Installed globally with `npm install -g @photon-ai/cli@legacy`; `photon --version` 2.3.0, `photon ping` 200. `photon update` not run.
- `photon whoami`: NOT authenticated (backend production). Live setup paused; owner must approve `photon login` (device flow). No project, line, phone or token invented.
- Parity: live Sites v225 source `e5ae4051...` is not an object on any GitHub ref, so the gap to main cannot be diffed here.

## Design (in progress)
- `site/lib/oron/imessage.ts` + `/api/imessage/*` routes: HMAC over raw body bytes (timestamp, nonce, path, body hash), skew and nonce replay fence, bounded body, sender binding (hashed keys only) to owner, DM text only, durable per-message state in `keys` (CAS), reply via existing `executeTurn` + `ask`.
- Delivery protocol: reply_ready -> begin (single CAS winner) -> sent | failed (definite) | uncertain (never auto resent). No reply text stored outside the turn receipt (Forget boundary).
- `imessage-bridge/`: separate Node service holding the Spectrum SDK (kept out of the Worker bundle), cloud provider only (never `@spectrum-ts/imessage-local`).

## Next
- Implement site module, bridge, scenario matrix test, report; then tsc, lint, build, Telegram/web regressions with main baseline.
- Saved `site/lib/oron/imessage.ts` (new), `store.ts` (two env names), `turns.ts` (imessage channel). Not yet type-checked or tested.
- Saved route dispatch for /api/imessage/{inbound,delivery,pending} and quiet-hours setting read.
- Saved imessage-bridge/package.json (spectrum-ts 12.16.0 pinned, lockfile generated).
- Saved imessage-bridge/core.mjs and index.mjs (deps narrowed to @spectrum-ts/core + @spectrum-ts/imessage 12.16.0). Syntax checked only.
- Saved site/tests/imessage-harness.ts; an exploratory run through bridge core + production route + real agent passed for a basic reply, public research and recall.
- Saved site/tests/imessage-matrix.test.ts (35 scenarios M01-M35). First run pending.
- Run 1 of the matrix: 30 pass, 5 fail (M02, M11, M12, M17, M25), preserved in evidence/matrix-run1-initial.json. M25 was a real defect (two deliveries of one message could both claim it and neither sent): fixed with a per-message processing lease in imessage.ts.
- Saved imessage-bridge/tests/core.test.mjs; matrix run 2 after fixes: 35/35; tsc clean.
- Saved REPORT.md, evidence/matrix-run2-final.json, imessage-bridge/README.md, CONNECTION_SETUP.md iMessage note. Checks: tsc 0, build 0, lint and backend identical to base failures.
- 2026-11-23: Photon login completed via `photon login --no-browser`; created Free iMessage-only project `oron-imessage-dev` (US), no billing step; lines and users empty pending the authorized test sender.
- Added owner pairing (`POST /api/imessage-link`, `link CODE`), scenarios M36-M37; matrix run 3: 37/37; tsc clean.
