# Oron project instructions

## Keep local source and the live Site aligned

- The user's working copy is `~/Desktop/Oron`. Prefer it over other Oron folders unless the user directs otherwise.
- The full app source is `site/`. In the Desktop working copy, this folder is also a Git checkout connected to the ChatGPT Sites source repository; this outer repository tracks a full source snapshot so the GitHub repository is self-contained.
- Treat the Desktop app source and the ChatGPT Site as one project. After app code changes, test the app, commit and push the `site/` checkout to its Sites source remote, then publish that exact source commit. Update and push the outer repository's `site/` snapshot as well.
- Before finishing, verify the outer repository and `site/` checkout are clean, the outer repository contains the current `site/` source, and the latest published Site version uses the same `site/` source commit. Confirm the deployment succeeded. If any part cannot be aligned, say what remains out of sync.
- Do not make duplicate Site deployments when the desired source commit is already live. Honor an explicit local-only request and report the resulting difference.

## Git remotes and credentials

- The outer repository's `origin` is GitHub (`bede-lau/Oron`). Push the outer repository there.
- The nested `site/` checkout's `origin` is the ChatGPT Sites source repository. Push app-source commits from inside `site/`; never push the outer repository to that remote.
- Keep `.env*`, `.dev.vars*`, API keys, Telegram bot tokens, and other credentials out of Git. Use private local environment files or private Site environment settings.
