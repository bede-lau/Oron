# Oron interface

Chat-first workspace, no marketing surface. Desktop sidebar, mobile bottom tab
bar. Lucide outline icons, native controls, native scrolling. The transcript
follows new messages only while the reader is already at the bottom.

## Tokens

Everything is a custom property in `app/oron-app.css`. No component hard-codes a
colour, size or duration.

- **Space** `--s-1`…`--s-11` on a 4px base (2, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64).
  Nothing outside this ramp is used.
- **Type** `--fs-11`…`--fs-30`; weights 400/500/600/700; four line heights.
  Prose is capped at `--measure` (68ch) or `--measure-narrow` (52ch).
- **Radius** 4/6/8/12/16/full. Nested surfaces follow outer = inner + padding.
- **Elevation** `--sh-1`…`--sh-4`. Shadows carry depth; borders carry structure
  and state, never depth.
- **Colour** semantic only: `--bg`, `--surface`, `--surface-2/3`, `--border`,
  `--border-strong`, `--border-control`, `--text`…`--text-4`, `--accent` +
  `--accent-fg` / `--accent-text` / `--accent-soft`, and `--success` /
  `--danger` / `--warn` with matching `-soft` fills.

### Contrast rules the tokens encode

- `--text-2`, `--text-3` and `--text-4` all clear **4.5:1** on every surface
  they are used on, down to the smallest hint text. `--text-4` is the floor,
  not a "decorative" grey.
- `--border-control` is a separate token from `--border` because a field or a
  secondary button is identified *by its boundary*, so that boundary clears
  **3:1**. Card outlines and dividers keep the soft `--border`: those
  components are identified by fill, shadow and content instead.
- Accent fills are chosen so `--accent-fg` (white) clears 4.5:1 on them. The
  dark ramp therefore *deepens* — a brighter teal would look right and fail.
- Selected states carry a solid `--accent-text` edge, so selection never rests
  on a tinted fill alone.
- Disabled controls drop their fill rather than dimming, and keep `--text-3`
  so the label stays readable.

## Theme

Light is the default. Dark is a token flip only — no component knows which
theme is active. `prefers-color-scheme` drives it; the Appearance setting can
pin System, Light or Dark, stored per browser in `localStorage` under
`oron-theme`. An inline script in `app/layout.tsx` applies the stored choice
before first paint so a dark reader never sees a light flash. Swapping adds
`.theme-swapping` for one frame to suppress transitions, so the page changes
instantly instead of crossfading every element at once.

## Motion

User-initiated motion finishes inside 300ms. Only `transform`, `opacity` and
`filter` animate; no rule uses `transition: all`.

| Token | Value | Used for |
|---|---|---|
| `--d-press` | 140ms | button and icon press |
| `--d-hover` | 130ms | colour, background, border state |
| `--d-pop` | 180ms | chips, disclosures, small popovers |
| `--d-enter` | 240ms | messages, cards, panels |
| `--d-panel` | 300ms | overlays |

Entrances use `--ease-out`, exits `--ease-in`, morphs `--ease-inout`, hover
plain `ease`. `--ease-spring` has a light overshoot and is reserved for the nav
rail. Press feedback is `scale(0.96–0.97)`. Nothing starts at `scale(0)`. The
suggestion chips stagger 40ms; nothing else staggers. `linear` appears only on
the loading spinner, which is constant motion. Hover animation is scoped to
`@media (hover: hover) and (pointer: fine)`.

Every animated state change also has a static cue — colour, icon or label — so
motion is never the only signal. Under `prefers-reduced-motion: reduce` all
animation is removed and transitions are narrowed to colour and opacity, which
is how state is communicated; scrolling becomes instant.

## Accessibility

One `h1` per page. Visible labels, `aria-pressed` on toggles, `aria-current` on
the active nav item, named icon buttons, textual statuses beside every colour.
Focus is a 2px `--border-focus` outline at 2px offset; the composer suppresses
its own outline because the whole composer is the focus indicator, via
`:focus-within` (accent border plus a 3px ring). An automated audit that only
inspects the `textarea` will report this as a missing indicator — it is on the
wrapper by design.

Activation targets are at least 24×24. Where the native control is smaller (the
source checkbox is 16px) the wrapping `<label>` carries the target. Inputs are 16px on phones so iOS does not zoom. The tab bar
grows with `env(safe-area-inset-bottom)`. Below 420px the tab labels are
visually hidden but remain in the accessible name.

## Layout notes

- Chat is a fixed-height column: sticky header, scrolling transcript, pinned
  composer. The transcript and the composer share `--chat-max` so their edges
  line up.
- Consecutive turns from one speaker drop the repeated name row and tuck
  closer, so a thread reads as a conversation.
- Grid list items carry `min-width: 0`; without it a single long URL widens the
  row past its track and pushes the page into horizontal scroll.
- Row actions live in a `.row-actions` wrapper. Destructive controls are
  separated by a gap and a hairline so they are never a mis-click from a safe
  one.

## Dependencies

Tailwind supplies preflight only; all component styling is hand-written CSS in
`oron-app.css`. HeroUI was removed — it was imported as a whole stylesheet for
a single send button. `components/ui/**` (shadcn) is present but unused by the
app; it is what keeps the built CSS at ~23KB gzipped rather than smaller.

Research references: ui-skills.com (improve-animations, better-ui, 12
principles of animation), Design System Checklist foundations.
