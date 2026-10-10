# 005 — Keep source disclosure interruption-safe

- **Status**: DONE
- **Commit**: `052cd53`
- **Severity**: LOW
- **Category**: Interruptibility
- **Estimated scope**: 1 file, 1 changed line

## Completion

Implemented and re-read against the current worktree:

```css
/* site/app/oron-app.css:1726-1738 — implemented */
.source-picker summary svg {
  transition: transform var(--d-pop) var(--ease-inout);
}
.source-picker[open] summary svg {
  transform: rotate(90deg);
}
.source-picker > div {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-3);
  padding-top: var(--s-4);
}
```

The source list has no animation declaration; the chevron is the only disclosure motion.

## Historical problem

The source picker is a native `<details>` disclosure that can be quickly opened and closed while composing. Its child content runs a one-way keyframe whenever it becomes visible:

```tsx
/* site/app/oron-app.tsx:826-851 — current trigger */
<details className="source-picker">
  <summary>…</summary>
  <div>{state.sources.map(/* source checkboxes */)}</div>
</details>
```

```css
/* site/app/oron-app.css:1727-1738 — current */
.source-picker summary svg {
  transition: transform var(--d-pop) var(--ease-inout);
}
.source-picker[open] summary svg {
  transform: rotate(90deg);
}
.source-picker > div {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-3);
  padding-top: var(--s-4);
  animation: fade-rise var(--d-pop) var(--ease-out) both;
}
```

Keyframes restart from the initial state and cannot reverse when the native disclosure is toggled rapidly. The chevron transition already gives a compact, reversible state cue.

## Target

Remove the content keyframe. The source list may appear immediately with the native disclosure while the chevron’s existing 180ms transform remains the only motion.

```css
/* target */
.source-picker > div {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-3);
  padding-top: var(--s-4);
}
```

## Repo conventions to follow

- The app uses CSS transitions for interactive state changes because they can retarget mid-interaction; see the tokenized icon transition at `site/app/oron-app.css:1728-1732`.
- `fade-rise` remains in use for occasional one-time alerts and panels at `site/app/oron-app.css:1133`, `1482`, and `1521`; do not delete the shared keyframe.

## Applied changes

1. Removed `animation: fade-rise var(--d-pop) var(--ease-out) both;` from `.source-picker > div`.
2. Preserved the native `<details>` markup, checkbox list, summary hover state, and chevron transition.

## Boundaries

- Do not substitute a height, width, margin, or padding animation.
- Do not add JavaScript state or a motion dependency to native `<details>`.
- Do not change source selection behavior or aria/native disclosure semantics.
- If the disclosure is no longer native `<details>` at the stamped commit, stop and report the drift.

## Verification

- **Mechanical**: Static source inspection confirmed the implementation above; `git diff --check` passed. `npm run lint` was not run during this read-only audit.
- **Feel check**: Open and close the source picker repeatedly with a populated source list.
  - The source choices should remain usable immediately on open.
  - The chevron should rotate smoothly and reverse cleanly during fast toggles.
  - At 10% playback, confirm no `fade-rise` keyframe runs for the source list.
  - With reduced motion enabled, confirm the list and chevron change without transform movement.
- **Done when**: Verified complete in source. Browser feel checks remain outstanding.
