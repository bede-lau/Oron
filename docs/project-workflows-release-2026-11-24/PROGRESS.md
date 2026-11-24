# Projects and reviewed workflows release: progress

- Base: `main` f460e46; branch `codex/project-workflows-main` started at e88bdb7.
- Edit 1: `site/app/oron-watches.tsx`. Kept main's next-check clock helper and dialog minimum. Replaced the single check button with "Preview matches" (`sendDigest:false`, shows returned titles, HTTPS citations and summaries) and "Check and send to Telegram" (`sendDigest:true`, disabled when Telegram delivery is unavailable). Pause, resume, snooze, delete and the list retry are unchanged.
- Checks: pending.
- Edit 2: `site/tests/watch-controls-harness.{html,tsx}` and `site/tests/watch-controls-ui.test.mjs`, a Playwright fixture for the two controls (not part of CI, like `goal-refresh-ui.test.mjs`).
- Edit 3: `site/app/oron-memory-page.tsx`. e88bdb7 failed `npm run lint` (react-hooks/set-state-in-effect at the Wiki open request effect). The request is now handled during render with a handled-request state; behaviour is the same.
