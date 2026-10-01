# Oron interface

Oron is a private, single-owner workspace for grounded chat, personal sources, reviewed drafts, a morning brief, and maintained memory. It is an operating interface: compact, calm, readable, and task-led. It is not a marketing surface.

## Design system

The app uses vendored Coss/Base UI primitives with an Oron token layer. The active registry configuration is in [components.json](components.json:20); app-specific geometry is in [oron-coss.css](app/oron-coss.css:1), with the editorial palette and layout in [oron-editorial.css](app/oron-editorial.css:1). `globals.css` loads those layers after Tailwind and maps Coss semantic tokens and font variables. [globals.css](app/globals.css:1)

Geist is locally served, preloaded before paint, and assigned to `--font-sans` and `--font-heading`. Body text is 14px by default; chat bubbles, controls, and prompt starters remain compact while mobile form controls move to 16px to prevent iOS zoom. [layout.tsx](app/layout.tsx:30) [globals.css](app/globals.css:9) [oron-coss.css](app/oron-coss.css:60)

The neutral canvas and theme-aware navigation rail hold the UI together. Aurora, Tide, Citrus, and Slate are persisted browser preferences and are limited to the Oron mark, selected navigation, focus, and small interface accents. Reading surfaces, conversation, source rows, and form fields stay neutral. [oron-editorial.css](app/oron-editorial.css:1)

## Component map

| Area | Current component composition | Source |
| --- | --- | --- |
| Shell and navigation | Coss `SidebarProvider`, `Sidebar`, menu primitives, Avatar, Alert, and Button | [oron-app.tsx](app/oron-app.tsx:521) |
| Chat transcript | The supplied Message/Bubble/Attachment pattern, Coss Avatar, and a React Bits status mark | [oron-app.tsx](app/oron-app.tsx:874) |
| Composer | Coss Form, InputGroup, Textarea, Popover, Checkbox, and Button | [oron-app.tsx](app/oron-app.tsx:902) |
| Prompt discovery | Coss Popover plus Command, CommandInput, CommandList, Empty, and items | [oron-app.tsx](app/oron-app.tsx:855) |
| Forms and cards | Coss Field, Input, Textarea, Form, Card, Select/Radio primitives, and Button | [oron-app.tsx](app/oron-app.tsx:1) |
| Confirmation | A Coss AlertDialog-backed promise provider replaces browser confirmation dialogs | [oron-ui.tsx](app/oron-ui.tsx:26) |
| Empty states | Coss Empty plus shaded, animated Lucide SVG icons | [oron-ui.tsx](app/oron-ui.tsx:10) |
| Source browser | REUI Cascader grouped by provider; selection scrolls to and focuses the corresponding source row | [oron-source-browser.tsx](app/oron-source-browser.tsx:9) |
| Memory view switch | Lazy-loaded React Bits RubberSegment, controlled by the Memory page | [oron-app.tsx](app/oron-app.tsx:1101) |

## Pages

- **Chat** is a fixed-height conversation surface with an independently scrolling transcript and pinned composer. History reopens saved conversations, New chat creates an independent thread, and deletion removes only the selected chat after confirmation. The empty state offers eight compact starters and searchable prompt discovery. Selecting a starter inserts text into the composer and focuses it; it does not send automatically. [oron-app.tsx](app/oron-app.tsx:140) [oron-app.tsx](app/oron-app.tsx:736)
- **Morning brief** uses a dated, on-demand overview with source/memory context and a generated reading state. It does not claim automated delivery. [oron-app.tsx](app/oron-app.tsx:952)
- **Drafts** is a creation and review desk: a queue selects a field editor, and approval remains an explicit manual-handoff state. [oron-app.tsx](app/oron-app.tsx:1480)
- **Memory** separates editable profile memory from compiled knowledge wiki through the RubberSegment switch. [oron-app.tsx](app/oron-app.tsx:1026) [oron-wiki.tsx](app/oron-wiki.tsx:1)
- **Sources** provides source creation, connection/import controls, a provider-grouped REUI browser, and operational source rows. [oron-app.tsx](app/oron-app.tsx:1198) [oron-app.tsx](app/oron-app.tsx:1385)
- **Settings** is a compact workbench with Appearance, Delivery, Connections, and Models groups. An ordinary footer shows the save action only while settings have unsaved changes. [oron-app.tsx](app/oron-app.tsx:2200)

## Composer behavior

The typing/deleting prompt hint runs only in a conversation with no messages. Populated chats show the static hint “Ask Oron anything…”. Animation pauses while the composer is focused, when the page is inactive, during loading or send, in a hidden tab, and whenever reduced motion is requested. The actual textarea remains empty and is labelled `Message Oron`; the visible caption explains Enter and Shift+Enter behavior. [oron-app.tsx](app/oron-app.tsx:990) [oron-motion.tsx](app/oron-motion.tsx:52)

The field expands from 38px to 168px only as typed content wraps. Enter sends, Shift+Enter adds a line, and the send action is unavailable for blank content or while sending. [oron-app.tsx](app/oron-app.tsx:693) [oron-app.tsx](app/oron-app.tsx:774) [oron-app.tsx](app/oron-app.tsx:939)

## Conversation storage

Each conversation and its messages are owner-scoped records. Existing messages migrate atomically into “Earlier conversation” without truncation. Cursor pagination keeps older chats and messages accessible; the model reads only the current thread's latest messages. Telegram and brief requests retain a separate stable default stream. Deleting a conversation removes its messages while preserving sources and memory, and an answer that finishes after deletion cannot recreate it. [conversations.ts](lib/oron/conversations.ts:1)

## Motion and accessibility

Interaction timing is tokenized at 100ms press, 140ms hover, 160ms pop, and 220ms page entry. The sole page transition is a 4px/opacity GSAP settle using the entry token. Overlays use 200ms enter and 160ms exit timing. [oron-editorial.css](app/oron-editorial.css:15) [oron-motion.tsx](app/oron-motion.tsx:25) [oron-coss.css](app/oron-coss.css:95)

Reduced motion is respected in every new motion path: page transition and prompt typing do not run, Coss slot transitions are removed, RubberSegment jumps directly to its target, and StatusMark uses a static/reduced representation. [oron-motion.tsx](app/oron-motion.tsx:30) [oron-coss.css](app/oron-coss.css:124) [RubberSegment.tsx](components/react-bits/RubberSegment.tsx:114) [StatusMark.tsx](components/react-bits/StatusMark.tsx:66)

The shell retains a skip link, navigation announces the active route with `aria-current`, page changes move programmatic focus to the active heading, errors use a semantic Alert, and the loading answer has a polite status label. [oron-app.tsx](app/oron-app.tsx:522) [oron-app.tsx](app/oron-app.tsx:454) [oron-app.tsx](app/oron-app.tsx:575) [oron-app.tsx](app/oron-app.tsx:885)

## Responsive rules

Desktop uses a 192px fixed rail. At 900px the rail becomes a floating bottom dock, the main panel releases its left margin, source selection stacks into one column, and composer text moves to 16px. The dock preserves the safe area, and content reserves enough bottom space to clear it. [oron-coss.css](app/oron-coss.css:97)

## Data visualisation

`ChartBar` is available as a reusable Coss Card/Recharts composition, but is not mounted in a page. It accepts caller-provided `data`, `seriesLabel`, and optional `change`; it must only be introduced when a page has real, intelligible time-series or categorical data. Do not use it as decorative dashboard fill. [chart-bar.tsx](components/oron/chart-bar.tsx:10)

## References

- [Coss UI documentation](https://coss.com/ui/docs) — registry primitives and Base UI composition.
- [Coss styling guide](https://coss.com/ui/docs/styling) — semantic tokens, font variables, and portal isolation.
- [REUI Cascader](https://reui.io/docs/components/radix/cascader) — grouped, keyboard-navigable source browsing.
- [GSAP React](https://github.com/greensock/react) — scoped page and hint animation lifecycle.
- [Motion for React](https://motion.dev/docs/react) — RubberSegment and StatusMark motion values with reduced-motion support.

Panel-width alignment, source-status badges, Google branding, and shared Oron avatars: [UI polish review](docs/UI-POLISH-2026-10-01.md).
