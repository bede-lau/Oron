# 002 — Respect motion preference while scrolling chat

- **Status**: DONE
- **Commit**: `052cd53`
- **Severity**: MEDIUM
- **Category**: Accessibility and purpose
- **Estimated scope**: 1 file, 1 changed line

## Completion

Implemented and re-read against the current worktree:

```css
/* site/app/oron-app.css:1252-1261 — implemented */
.conversation {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: var(--s-7) var(--s-7) var(--s-5);
  scroll-behavior: auto;
  display: flex;
  flex-direction: column;
}
```

`site/app/oron-app.tsx:584` keeps automatic following immediate. `site/app/oron-app.tsx:595-599` retains the explicit user jump and selects `"instant"` when `prefers-reduced-motion: reduce` matches.

## Historical problem

The conversation container globally requests smooth scrolling. The automatic follow effect therefore animates after every new message:

```css
/* site/app/oron-app.css:1254-1264 — current */
.conversation {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: var(--s-7) var(--s-7) var(--s-5);
  scroll-behavior: smooth;
  display: flex;
  flex-direction: column;
}
```

```tsx
/* site/app/oron-app.tsx:563-566 — current */
useEffect(() => {
  if (followBottom.current) bottomRef.current?.scrollIntoView({ block: "end" });
}, [localMessages]);
```

The manual jump handler at `site/app/oron-app.tsx:576-580` already checks `prefers-reduced-motion` and uses an immediate behavior when it is requested. Automatic movement remains high-frequency feedback after sending because the effect at `site/app/oron-app.tsx:563-566` inherits the container’s global rule.

## Target

Automatic following is immediate. The user-requested jump retains its existing preference-aware smooth behavior.

```css
/* site/app/oron-app.css — target */
.conversation {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: var(--s-7) var(--s-7) var(--s-5);
  scroll-behavior: auto;
  display: flex;
  flex-direction: column;
}
```

The `.conversation` rule must not use `scroll-behavior: smooth`; its explicit `auto` value keeps automatic following immediate. Keep the existing `@media (prefers-reduced-motion: reduce)` reset as a defensive global safeguard and leave `jumpToBottom` unchanged.

## Repo conventions to follow

- `site/app/oron-app.css:2724-2741` is the app’s reduced-motion contract: remove movement while retaining useful static and opacity feedback.
- `site/app/oron-app.tsx:576-580` already branches the manual jump behavior from `window.matchMedia("(prefers-reduced-motion: reduce)")`; preserve that implementation.

## Applied changes

1. Changed `.conversation` from `scroll-behavior: smooth` to `scroll-behavior: auto` without changing its container sizing or padding.
2. Retained the existing automatic `scrollIntoView({ block: "end" })` and preference-aware manual jump.

## Boundaries

- Do not change the 100px bottom threshold, chat layout, follow-bottom state management, or the existing manual jump handler.
- Do not animate message height, use requestAnimationFrame for scrolling, or add a scroll library.
- Do not remove the explicit smooth scroll for users who have not requested reduced motion.
- If the current manual jump no longer branches on `prefers-reduced-motion`, stop and report the drift.

## Verification

- **Mechanical**: Static source inspection confirmed the implementation above; `git diff --check` passed. `npm run lint` and `npm run build` were not run during this read-only audit.
- **Feel check**: In a long conversation, send a message while at the bottom. The automatic follow should be immediate and should not animate the viewport after every send.
  - Scroll upward until the jump button appears, activate it with default motion, and confirm it smoothly reaches the newest message.
  - Enable `prefers-reduced-motion: reduce` in DevTools Rendering, activate the same button, and confirm it reaches the newest message immediately.
  - At 10% playback, verify no automatic scroll animation accompanies the optimistic message or response.
- **Done when**: Verified complete in source. Browser feel checks remain outstanding.
