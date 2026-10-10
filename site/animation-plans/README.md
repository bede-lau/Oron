# Oron motion audit and execution queue

- **Audited commit**: `052cd53`
- **Scope**: `site/app/oron-app.css`, `site/app/oron-app.tsx`, `site/app/oron-wiki.tsx`, and `site/app/oron-connections.tsx`, including CSS keyframes, interactive transitions, reduced-motion handling, and JavaScript scrolling.
- **Stack**: React 19 with plain CSS; no motion runtime is used by the app surface. The shared motion tokens and all custom keyframes live in `site/app/oron-app.css`.
- **Product fit**: Oron is a crisp personal-assistant dashboard. Chat, navigation, hover, and composer controls are frequent; forms, alerts, and editors are occasional.
- **Working-tree note**: `site/app/oron-app.tsx` and `site/app/oron-wiki.tsx` contained concurrent, out-of-scope edits. Every cited implementation anchor below was re-read after those edits; follow each plan’s excerpt if the worktree changes again.

## Vetted and resolved findings

| # | Severity | Category | Location | Finding | Fix summary |
| --- | --- | --- | --- | --- | --- |
| 2 | MEDIUM | Accessibility and purpose | `site/app/oron-app.css:1252-1261`, `site/app/oron-app.tsx:584`, `site/app/oron-app.tsx:595-599` | Automatic chat following formerly inherited smooth scrolling after every new message. | `.conversation` now uses `scroll-behavior: auto`; the explicit user jump remains preference-aware. |
| 5 | LOW | Interruptibility | `site/app/oron-app.css:1726-1738`, `site/app/oron-app.tsx:845` | The native source-picker disclosure formerly ran a one-way entry keyframe. | The content entry keyframe is removed; the chevron remains the only short, reversible disclosure motion. |

## Resolved during concurrent implementation

- The navigation rail’s transform transition was removed while this audit was in progress. The remaining opacity, color, weight, and background cues fit the dashboard’s frequent page changes. The now-unused `--ease-spring` token is harmless cleanup, rather than an active motion defect.
- The scroll-to-bottom and send controls now both use the exact `scale(0.96)` small-control press value.
- Chat views now remain mounted while hidden during page changes, so historical messages no longer remount and replay their entry animation when returning to Chat.
- Empty-chat and suggestion-card entrances are disabled, leaving routine startup and prompt selection still.
- The reduced-motion contract now removes both pressed transforms and the spinner animation.

## Deliberate motion retained

- Inset forms, draft editors, and the scroll affordance retain short (180–300ms) transform/opacity entrances. They are occasional and the reduced-motion contract removes their movement.
- The thinking indicator communicates ongoing work; reduced motion removes its dot travel. The loading spinner is static when reduced motion is requested.

## Execution order

| Plan | Severity | Status | Dependency |
| --- | --- | --- | --- |
| [002 — Respect motion preference while scrolling chat](002-respect-motion-preference-while-scrolling-chat.md) | MEDIUM | DONE | None |
| [005 — Keep source disclosure interruption-safe](005-keep-source-disclosure-interruption-safe.md) | LOW | DONE | None |

All planned motion work is implemented. Static source inspection verified the listed CSS and JavaScript paths, and `git diff --check` passed. Browser feel checks, DevTools 10% playback, and physical-device verification remain unperformed.
