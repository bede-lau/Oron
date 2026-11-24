# Projects and reviewed workflows release: progress

- Base: `main` f460e46; branch `codex/project-workflows-main` started at e88bdb7.
- Edit 1: `site/app/oron-watches.tsx`. Kept main's next-check clock helper and dialog minimum. Replaced the single check button with "Preview matches" (`sendDigest:false`, shows returned titles, HTTPS citations and summaries) and "Check and send to Telegram" (`sendDigest:true`, disabled when Telegram delivery is unavailable). Pause, resume, snooze, delete and the list retry are unchanged.
- Checks: pending.
- Edit 2: `site/tests/watch-controls-harness.{html,tsx}` and `site/tests/watch-controls-ui.test.mjs`, a Playwright fixture for the two controls (not part of CI, like `goal-refresh-ui.test.mjs`).
- Edit 3: `site/app/oron-memory-page.tsx`. e88bdb7 failed `npm run lint` (react-hooks/set-state-in-effect at the Wiki open request effect). The request is now handled during render with a handled-request state; behaviour is the same.
- Checks at 8a6a4ab on Node 24.22.3 (exit 0 each): `npm run install:ci`, `npx tsc --noEmit`, `npm run lint` (0 errors, 45 warnings), `npm run test:backend` (2517/2517), `npm run test:evaluations` (39/39), `npm run build`, scheduler-service `npm test` (7/7), telegram-relay tests (8/8), `tests/watch-controls-ui.test.mjs` (1/1).
- `tests/browser-companion.e2e.mjs` (Playwright 1.56.1 Chromium, display :0): exit 1 at the default 25 s test timeout ("test timed out after 25000ms"), exit 0 with `ORON_E2E_TIMEOUT_MS=90000` (about 51 s). Same on `main` f460e46 in a detached worktree: exit 1 at 25 s, exit 0 at 90 s (about 48 s).
