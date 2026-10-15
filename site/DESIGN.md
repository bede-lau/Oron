# Oron interface

Oron is a private, single-owner workspace for grounded chat, personal sources, reviewed drafts, a morning brief, and maintained memory. It is an operating interface: compact, calm, readable, and task-led. It is not a marketing surface.

## Design system

The app uses vendored Coss/Base UI primitives with an Oron token layer. The Chat shell lives in `oron-app.tsx`; secondary pages load as separate modules and share typed utilities through `oron-shared.tsx`. The active registry configuration is in [components.json](components.json:20); the workspace's surface, layout, and responsive rules live in [oron-workspace.css](app/oron-workspace.css:1), while [oron-coss.css](app/oron-coss.css:1) and [oron-editorial.css](app/oron-editorial.css:1) provide shared primitives and motion tokens. `globals.css` loads these layers after Tailwind. [globals.css](app/globals.css:1)

Geist is locally served, preloaded before paint, and assigned to `--font-sans` and `--font-heading`. The workspace sets 15px body text and 16px inputs and chat reading text for legibility. A room photograph remains behind the interface, but the shell is the only frosted layer: panels, cards, fields, chat bubbles, and the inbox use nearly opaque theme-aware surfaces. [layout.tsx](app/layout.tsx:30) [oron-workspace.css](app/oron-workspace.css:1)

All six sections share the same room-backed workspace frame, navigation, typography, spacing, and light/dark surfaces. Aurora, Tide, Citrus, and Slate remain persisted appearance preferences; they affect marks and focus accents, while animation timing remains tokenized separately. [oron-app.tsx](app/oron-app.tsx) [oron-workspace.css](app/oron-workspace.css)

## Component map

| Area | Current component composition | Source |
| --- | --- | --- |
| Shell and navigation | Coss `SidebarProvider`, permanent `Sidebar`, menu primitives, Avatar, Alert, and Button; all six sections remain directly available | [oron-app.tsx](app/oron-app.tsx) |
| Chat transcript | Coss Message/Bubble/Attachment primitives composed with Oron's thinking, source-shelf, and answer-action wrappers. Replies and citation links remain typed application data and source-scoped by the backend. | [oron-app.tsx](app/oron-app.tsx) [beautiful-chat](components/oron/beautiful-chat/README.md) |
| Composer | CopilotKit v2 `CopilotChatInput`, hydrated in the browser, composes with Oron's Coss Form, InputGroup, Textarea, Popover, Checkbox, and Button controls. The semantic native composer remains the SSR and SDK-load fallback. | [copilot-composer.tsx](components/oron/copilot-composer.tsx) [COPILOTKIT_UI.md](docs/COPILOTKIT_UI.md) |
| Prompt discovery | CopilotKit v2 `CopilotChatSuggestionPill`, hydrated in the browser with native button fallback, plus Coss Popover, Command, CommandInput, CommandList, Empty, and items. | [AgentPromptCards.tsx](components/oron/beautiful-chat/AgentPromptCards.tsx) [oron-app.tsx](app/oron-app.tsx) |
| Forms and cards | Coss Field, Input, Textarea, Form, Card, Select/Radio primitives, and Button | [oron-app.tsx](app/oron-app.tsx:1) |
| Confirmation | A Coss AlertDialog-backed promise provider replaces browser confirmation dialogs | [oron-ui.tsx](app/oron-ui.tsx:26) |
| Empty states | Coss Empty plus shaded, animated Lucide SVG icons | [oron-ui.tsx](app/oron-ui.tsx:10) |
| Source browser | REUI Cascader grouped by provider; selection scrolls to and focuses the corresponding source row | [oron-source-browser.tsx](app/oron-source-browser.tsx:9) |
| Memory view switch | Lazy-loaded React Bits RubberSegment, controlled by the Memory page | [oron-app.tsx](app/oron-app.tsx) |

## Pages

- **Chat** shares the workspace frame with the other sections, with a saved-conversation inbox, independently scrolling transcript, and pinned multiline composer. Selecting a row reopens that thread; New chat creates an independent thread; deletion removes only the selected chat after confirmation. At narrow widths, the inbox is a modal drawer: focus moves to its close control and stays inside while open. Escape or the scrim dismisses it and restores the inbox trigger; selecting a chat moves focus to the composer. Closing or selecting a chat clears its search. The empty state opens with a compact Oron orb and four useful starters; selecting one inserts text into the composer and focuses it without sending. Assistant citations collect in a compact source shelf that links only returned evidence. Refine and Shorten seed a follow-up in the composer, using selected answer text when present, and Copy reports its result. The pending state is a factual three-dot status only. [oron-app.tsx](app/oron-app.tsx) [oron-chat.css](app/oron-chat.css)
- **Morning brief** uses a dated, on-demand overview with source/memory context and a generated reading state. It does not claim automated delivery. [oron-brief-page.tsx](app/oron-brief-page.tsx)
- **Drafts** is a creation and review desk: a queue selects a field editor, and approval remains an explicit manual-handoff state. [oron-drafts-page.tsx](app/oron-drafts-page.tsx)
- **Memory** separates editable profile memory from compiled knowledge wiki through the RubberSegment switch. [oron-memory-page.tsx](app/oron-memory-page.tsx) [oron-wiki.tsx](app/oron-wiki.tsx:1)
- **Sources** provides source creation, connection/import controls, a provider-grouped REUI browser, and operational source rows. A bounded import column and wrapping status text keep the library heading and empty state clear at every width. [oron-sources-page.tsx](app/oron-sources-page.tsx)
- **Settings** is a compact workbench with Appearance, Delivery, Connections, and Models groups. Its sticky save action appears only while settings have unsaved changes and clears the bottom dock on smaller screens. [oron-settings-page.tsx](app/oron-settings-page.tsx) [oron-workspace.css](app/oron-workspace.css)

## Composer behavior

The composer uses CopilotKit v2 `CopilotChatInput` for its hydrated client input behaviour and one native fallback: “Message Oron…” or “Ask about these files…” when attachments are present. Its accessible label remains `Message Oron`; visually hidden help explains Enter to send. The SDK is imported by [copilot-sdk.ts](components/oron/copilot-sdk.ts) only after hydration because the public entry brings browser CSS that the local Vinext Node SSR loader cannot evaluate. The fallback is semantically native and retains the same controlled value, callbacks and focus when the SDK becomes available or fails to load. This integration does not add a CopilotKit provider, runtime, cloud account, key, or conversation store. [copilot-composer.tsx](components/oron/copilot-composer.tsx) [COPILOTKIT_UI.md](docs/COPILOTKIT_UI.md)

The composer is a multiline input between two 44px SVG icon controls: Add (+) and Send. Shift+Enter adds a line; Enter sends text and/or attachments. The Add menu offers image and file pickers and connected-source selection. Pasting browser-provided image/file clipboard items attaches them; ordinary text paste stays unchanged. Pending previews appear in a horizontally scrolling strip above the input, with a remove action on each. Blank sends are unavailable. Both icon controls retain accessible names and hover titles. Pending files stay local until Send, survive thread changes, and are restored after a send failure. Local preview URLs are released when files are removed, sent, or the component unmounts. [oron-app.tsx](app/oron-app.tsx) [oron-chat.css](app/oron-chat.css)

## Conversation storage

Each conversation and its messages are owner-scoped records. Existing messages migrate atomically into “Earlier conversation” without truncation. Cursor pagination keeps older chats and messages accessible; the model reads only the current thread's latest messages. Telegram and brief requests retain a separate stable default stream. Sent attachment metadata belongs to the user message, while bytes are stored in owner/conversation-scoped R2 objects and served through authenticated preview/download routes. Uploads support common image, PDF, text and Office formats, with limits of five files, 4 MB each, and 6 MB combined. Oron receives file/image contents for the current send and bounded recent attachments for follow-up context; uploaded content is untrusted evidence. Deleting a conversation removes its messages and attachment objects while preserving sources and memory, and an answer that finishes after deletion cannot recreate it. [conversations.ts](lib/oron/conversations.ts:1)

## Motion and accessibility

Interaction timing is tokenized at 100ms press, 140ms hover, 160ms pop, and 220ms page entry. The sole page transition is a 4px/opacity GSAP settle using the entry token. Overlays use 200ms enter and 160ms exit timing. The small-screen chat inbox is exposed as a modal dialog, makes the transcript inert while open, traps keyboard focus, and restores it to the inbox trigger on dismissal; reduced motion removes its transition. [oron-editorial.css](app/oron-editorial.css) [oron-motion.tsx](app/oron-motion.tsx) [oron-app.tsx](app/oron-app.tsx) [oron-workspace.css](app/oron-workspace.css)

Reduced motion is respected in every new motion path: page transitions, the pending-answer three-dot pulse, and the busy-send rotation become static; Coss slot transitions are removed, RubberSegment jumps directly to its target, and StatusMark uses a static/reduced representation elsewhere. [oron-chat.css](app/oron-chat.css) [oron-motion.tsx](app/oron-motion.tsx) [oron-coss.css](app/oron-coss.css) [RubberSegment.tsx](components/react-bits/RubberSegment.tsx:114) [StatusMark.tsx](components/react-bits/StatusMark.tsx:66)

The shell retains a skip link, navigation announces the active route with `aria-current`, page changes move programmatic focus to the active heading, errors use a semantic Alert, and the loading answer has a polite status label. [oron-app.tsx](app/oron-app.tsx)

## Responsive rules

The six-section workspace has a permanent 220px rail above 1100px and a floating bottom dock at or below 1100px. Each view fills the available frame dynamically, preserving the safe area and touch-sized controls. At 760px and below, Chat changes only its inbox into a slide-in drawer while navigation remains in the dock. Sources collapses to one column at 980px; the other page workbenches collapse at 800px. Outer gutters reduce again at 480px, and short viewports at or below 600px reduce composer padding. [oron-app.tsx](app/oron-app.tsx) [oron-workspace.css](app/oron-workspace.css)

## Data visualisation

`ChartBar` is available as a reusable Coss Card/Recharts composition, but is not mounted in a page. It accepts caller-provided `data`, `seriesLabel`, and optional `change`; it must only be introduced when a page has real, intelligible time-series or categorical data. Do not use it as decorative dashboard fill. [chart-bar.tsx](components/oron/chart-bar.tsx:10)

## References

- [Coss UI documentation](https://coss.com/ui/docs) — registry primitives and Base UI composition.
- [Coss styling guide](https://coss.com/ui/docs/styling) — semantic tokens, font variables, and portal isolation.
- [REUI Cascader](https://reui.io/docs/components/radix/cascader) — grouped, keyboard-navigable source browsing.
- [GSAP React](https://github.com/greensock/react) — scoped page and hint animation lifecycle.
- [Motion for React](https://motion.dev/docs/react) — RubberSegment and StatusMark motion values with reduced-motion support.
- [CopilotKit UI notes](docs/COPILOTKIT_UI.md) — pinned v1.79.0 component boundary and fallback behaviour.

Panel-width alignment, source-status badges, Google branding, and shared Oron avatars: [UI polish review](docs/UI-POLISH-2026-10-01.md).
