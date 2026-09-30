# Oron interface

Oron is a private, single-owner working space. The interface gives grounded answers, personal sources, reviewed drafts, a morning brief, and memory/wiki equal clarity. Desktop uses a black editorial navigation rail and a near-white reading canvas; phones use a frosted bottom dock.

## Visual direction

The Apple slide reference supplies black-and-white contrast, confident system-sans typography, generous margins, and a strict reading grid. The glass dashboard reference supplies rounded component geometry and a restrained blue/lilac/peach tint. Color and blur are limited to task starters, the composer, the brief context panel, and the mobile dock. Transcript text and working lists remain solid and readable. The Oron mark is a simple horizon crossing an open O, with no robot or sparkle artwork. Appearance settings offer Aurora, Tide, Citrus, and Slate gradients; each is remembered in this browser and colors the mark and a few key actions while leaving reading surfaces neutral.

Beautiful UI's Chat, Prompt Bar, and Sidebar Nav patterns are adapted into local React and CSS. There is no component package dependency. Source selection, web mode, textarea, and send button sit in one composer row. The empty field occupies one line; typed wrapping grows it up to 168px before it scrolls. Enter sends and Shift Enter inserts a line break. Source choices open in a popover above the composer.

## Files and tokens

`app/oron-app.css` contains structural layout, component states, and the original semantic token definitions. `app/oron-editorial.css`, imported afterward by `app/globals.css`, owns the current palette and visual treatment. Future visual changes belong in the editorial layer; functional layout changes belong next to the component in the structural file, then the visual override should be checked for conflicts.

Light canvas is `#f6f6f4`, primary ink `#111113`, and the desktop rail `#0c0c0e`. Dark mode uses `#101011` and `#f5f5f4`. Semantic tokens supply control and text colors. The color wash appears only in the empty chat and selected glass components. Accent gradients use deep enough tones for white button text; reading surfaces remain neutral and high contrast. Focus uses a visible 2px outline, or an equally visible composer border and 3px ring. Borders define controls and separators; offset, diffuse shadows carry depth.

System sans is the display and reading face, using SF Pro where available. Page titles are 34–48px, the chat welcome 40–60px, section titles about 20px, body 15–16px, and metadata 12–13px. Display tracking is tight; reading prose is capped by the existing 68ch measure. Times, counts, and model labels use tabular numerals.

## Surface behavior

- Chat is a fixed-height column with a header, independently scrolling transcript, and pinned composer. It follows new messages only when the reader is already near the bottom. Assistant answers are mostly unboxed; user turns have a quiet neutral background. Three task starters are the only glass cards in the empty chat.
- Morning brief opens with a black editorial spread and a light context panel. Its action remains explicit about being on demand; no automatic delivery is claimed.
- Drafts, Sources, Memory, and Wiki use flat list rows with separators. Forms and empty states use contained white panels. Settings uses grouped panels and a sticky translucent save bar.
- The mobile dock keeps all six routes visible, with icon and label. It floats above the safe area. Content has bottom padding so the last interactive row can scroll above it.

## Motion and accessibility

Repeated controls respond within 150ms with color or a 0.96 press scale. There are no animated page entrances. Popovers appear without a competing entrance effect. Every animated change also has a static label, icon, or color cue. Reduced-motion removes transforms and keyframes while retaining fast state feedback. Theme changes suppress transitions for one frame.

Each page has one h1. Buttons and switches have accessible names and state; active navigation uses `aria-current`, source selection uses native checkboxes, and status messages are announced. iOS form fields remain at least 16px to avoid zoom. The composer focus indicator belongs to the whole form because the textarea intentionally has no individual outline. Responsive lists wrap long URLs without horizontal page scroll.

## References

- https://www.beautifului.dev/ — Chat, Prompt Bar, Sidebar Nav visual patterns.
- https://www.ui-skills.com/skills/jakubkrehel/better-ui — geometry, depth, interaction polish.
- https://www.ui-skills.com/skills/emilkowalski/improve-animations — motion audit and restraint.
- https://www.ui-skills.com/skills/raphaelsalaja/12-principles-of-animation — timing and staging.
