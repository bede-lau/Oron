# Oron interface

Oron is a private, single-owner workspace for grounded chat, personal sources, reviewed drafts, a morning brief, and maintained memory. It is an operating interface: compact, calm, readable, and task-led. It is not a marketing surface.

## Design system

The app uses vendored Coss/Base UI primitives with an Oron token layer. The Chat shell lives in `oron-app.tsx`; secondary pages load as separate modules and share typed utilities through `oron-shared.tsx`. The current root opts into the exact UI layer, whose white and sage surfaces, left rail, compact chat panel, PromptBar, agent cards, and responsive dock are scoped under `.exact-ui`. The active registry configuration is in [components.json](components.json:20); shared workspace rules remain in [oron-workspace.css](app/oron-workspace.css:1), while the active shell and cards are in [oron-exact-chat.css](app/oron-exact-chat.css:1) and [oron-exact-cards.css](app/oron-exact-cards.css:1). `globals.css` loads these layers after Tailwind. [globals.css](app/globals.css:1)

Geist is locally served, preloaded before paint, and assigned to `--font-sans` and `--font-heading`. The workspace sets 15px body text and 16px inputs and chat reading text for legibility. The exact layer replaces the former room-and-glass treatment in the active workspace with a flat white/sage desktop rail, white content canvas, lightly shaded fields, and theme-aware dark equivalents. [layout.tsx](app/layout.tsx:30) [oron-exact-chat.css](app/oron-exact-chat.css:1)

Reply reading typography uses one set of role tokens on `.reply-card`: body `1rem` with `1.7` leading, section headings `.875rem` with `1.45` leading and weight `650`, paragraph/block gaps `.75em`, and list item gaps `.5em`. Reply summaries, lists and follow-ups share the body role, including the exact and narrow-screen layers. Headings use workspace ink. The existing `72ch` reading measure, visible bullet markers, separate calendar title/time/location rows and compact source metadata stay in place. Relative sizes follow browser text scaling and the existing local Geist font delivery. [oron-app.css](app/oron-app.css) [oron-chat.css](app/oron-chat.css) [oron-exact-chat.css](app/oron-exact-chat.css)

All seven sections share the exact workspace frame, live navigation, typography, spacing, and light/dark surfaces. Aurora, Tide, Citrus, and Slate remain persisted appearance preferences; they affect marks and focus accents, while animation timing remains tokenized separately. [oron-app.tsx](app/oron-app.tsx) [oron-exact-chat.css](app/oron-exact-chat.css)

### Active exact-layer tokens

| Token | Light | Dark |
| --- | --- | --- |
| `--exact-ink` | `#273532` | `#edf3ef` |
| `--exact-muted` | `#61716a` | `#b1c0b9` |
| `--exact-field` | `#f4f7f5` | `#202b27` |
| `--exact-line` | `#dce3df` | `#40504a` |
| `--exact-surface` | `#ffffff` | `#1d2824` |
| `--exact-sidebar` | `#f8faf8` | `#18211e` |

The desktop rail is 224px; the responsive dock begins at 760px. Agents uses a 32px column gap and collapses its main columns at 1100px. Expandable cards use 360ms grid movement with `cubic-bezier(.23,1,.32,1)` and 200ms opacity. The history scrim uses 160ms. Reduced motion removes those transitions and status animation. [oron-exact-chat.css](app/oron-exact-chat.css) [oron-exact-cards.css](app/oron-exact-cards.css) [oron-agents.css](app/oron-agents.css)

## Component map

| Area | Current component composition | Source |
| --- | --- | --- |
| Shell and navigation | An exact desktop sidebar presents live conversation titles and navigation; its responsive form becomes the bottom dock. Coss controls remain in the content views. | [exact-chat-shell.tsx](components/oron/exact-chat-shell.tsx) [oron-app.tsx](app/oron-app.tsx) |
| Chat transcript | Coss Message/Bubble/Attachment primitives compose with Oron's exact thinking and source cards, answer actions, and typed replies. Citation links remain source-scoped by the backend. | [oron-app.tsx](app/oron-app.tsx) [exact-agent-cards](components/oron/exact-agent-cards) |
| Agent cards | Exact thinking, sources, question, task, recommendation, insight, and decision-flow patterns are bound to runtime milestones and saved application records. | [exact-agent-cards](components/oron/exact-agent-cards) [oron-exact-cards.css](app/oron-exact-cards.css) [oron-agents-page.tsx](app/oron-agents-page.tsx) |
| Composer and agent transport | CopilotKit v2 `CopilotChatInput` and a browser-only `CopilotKitProvider` compose with Oron's Coss form controls. Text-only requests may use the authenticated AG-UI runtime; native multipart attachment requests remain on `/api/chat`. | [copilot-composer.tsx](components/oron/copilot-composer.tsx) [agent-runtime-loader.tsx](components/oron/agent-runtime-loader.tsx) [COPILOTKIT_UI.md](docs/COPILOTKIT_UI.md) |
| Prompt discovery | The exact PromptBar retains native controlled input behavior and adds live model-routing and skill controls. Skills populate the composer or open the corresponding working view; they do not submit automatically. | [copilot-composer.tsx](components/oron/copilot-composer.tsx) [agent-skills.ts](components/oron/agent-skills.ts) [oron-app.tsx](app/oron-app.tsx) |
| Forms and cards | Coss Field, Input, Textarea, Form, Card, Select/Radio primitives, and Button | [oron-app.tsx](app/oron-app.tsx:1) |
| Confirmation | A Coss AlertDialog-backed promise provider replaces browser confirmation dialogs | [oron-ui.tsx](app/oron-ui.tsx:26) |
| Empty states | Coss Empty plus shaded, animated Lucide SVG icons | [oron-ui.tsx](app/oron-ui.tsx:10) |
| Source browser | REUI Cascader grouped by provider; selection scrolls to and focuses the corresponding source row | [oron-source-browser.tsx](app/oron-source-browser.tsx:9) |
| Memory view switch | Lazy-loaded React Bits RubberSegment, controlled by the Memory page | [oron-app.tsx](app/oron-app.tsx) |

## Pages

- **Chat** shares the exact workspace frame with the other sections, with a saved-conversation drawer, independently scrolling transcript, and pinned PromptBar. Selecting a row reopens that thread; New chat creates an independent thread; deletion removes only the selected chat after confirmation. At narrow widths, the inbox is a modal drawer: focus moves to its close control and stays inside while open. Escape or the scrim dismisses it and restores the inbox trigger; selecting a chat moves focus to the composer. Closing or selecting a chat clears its search. Empty-state starters insert text into the composer and focus it without sending. Returned citations appear in the compact exact source disclosure. Refine and Shorten seed a follow-up in the composer, using selected answer text when present, and Copy reports its result. While the agent runtime is active, factual execution milestones appear in the exact thinking card; native fallback requests retain a factual preparation status. [oron-app.tsx](app/oron-app.tsx) [oron-exact-chat.css](app/oron-exact-chat.css) [exact-agent-cards](components/oron/exact-agent-cards) |
- **Agents** is a user-operated view of available skills, recorded outcomes, current source/model readiness, measured usage, and saved decisions. It reads the existing learning, metrics, follow-up, and workspace state. Its recommendations only route to an app view or prefill a request; approved reply templates stay visibly identified. The view contains no demo timers, invented insights, or model chain-of-thought. [oron-agents-page.tsx](app/oron-agents-page.tsx) [agent-skills.ts](components/oron/agent-skills.ts)
- **Morning brief** uses a dated, on-demand overview with source/memory context and a generated reading state. It does not claim automated delivery. [oron-brief-page.tsx](app/oron-brief-page.tsx)
- **Drafts** is a creation and review desk: a queue selects a field editor, and approval remains an explicit manual-handoff state. [oron-drafts-page.tsx](app/oron-drafts-page.tsx)
- **Memory** separates editable profile memory from compiled knowledge wiki through the RubberSegment switch. [oron-memory-page.tsx](app/oron-memory-page.tsx) [oron-wiki.tsx](app/oron-wiki.tsx:1)
- **Sources** provides source creation, connection/import controls, a provider-grouped REUI browser, and operational source rows. A bounded import column and wrapping status text keep the library heading and empty state clear at every width. [oron-sources-page.tsx](app/oron-sources-page.tsx)
- **Settings** is a compact workbench with Appearance, Delivery, Connections, and Models groups. Its sticky save action appears only while settings have unsaved changes and clears the bottom dock on smaller screens. [oron-settings-page.tsx](app/oron-settings-page.tsx) [oron-workspace.css](app/oron-workspace.css)

## Composer behavior

The composer uses CopilotKit v2 `CopilotChatInput` for hydrated input behavior and has a semantic native fallback: “Message Oron…” or “Ask about these files…” when attachments are present. Its accessible label remains `Message Oron`; visually hidden help explains Enter to send. The public SDK is imported after hydration because its entry includes browser CSS that the local Vinext Node SSR loader cannot evaluate. The fallback retains the controlled value, callbacks, and focus if the SDK chunk does not load. Beside the workspace, a browser-only `CopilotKitProvider` and public `useAgent`/`runAgent` client connect text-only requests to Oron's same-origin AG-UI gateway. The provider uses neither a Copilot Cloud key nor Copilot Cloud dependencies or storage. [copilot-composer.tsx](components/oron/copilot-composer.tsx) [agent-runtime-loader.tsx](components/oron/agent-runtime-loader.tsx) [COPILOTKIT_UI.md](docs/COPILOTKIT_UI.md)

The exact PromptBar is a multiline input between Add (+) and Send controls, with live Skills and automatic-routing controls in its command row. Shift+Enter adds a line; Enter sends text and/or attachments. The Add menu offers image and file pickers and connected-source selection. Pasting browser-provided image/file clipboard items attaches them; ordinary text paste stays unchanged. Pending previews appear in a horizontally scrolling strip above the input, with a remove action on each. Blank sends are unavailable. Both icon controls retain accessible names and hover titles. Pending files stay local until Send, survive thread changes, and are restored after a send failure. File-bearing sends use the existing native multipart `/api/chat` transport, rather than the agent runtime. Local preview URLs are released when files are removed, sent, or the component unmounts. [oron-app.tsx](app/oron-app.tsx) [copilot-composer.tsx](components/oron/copilot-composer.tsx)

## Conversation storage

Each conversation and its messages are owner-scoped records. Existing messages migrate atomically into “Earlier conversation” without truncation. Cursor pagination keeps older chats and messages accessible; the model reads only the current thread's latest messages. Telegram and brief requests retain a separate stable default stream. Sent attachment metadata belongs to the user message, while bytes are stored in owner/conversation-scoped R2 objects and served through authenticated preview/download routes. Uploads support common image, PDF, text and Office formats, with limits of five files, 4 MB each, and 6 MB combined. Oron receives file/image contents for the current send and bounded recent attachments for follow-up context; uploaded content is untrusted evidence. Deleting a conversation removes its messages and attachment objects while preserving sources and memory, and an answer that finishes after deletion cannot recreate it. [conversations.ts](lib/oron/conversations.ts:1)

## Motion and accessibility

Interaction timing is tokenized at 100ms press, 140ms hover, 160ms pop, and 220ms page entry. The sole page transition is a 4px/opacity GSAP settle using the entry token. Overlays use 200ms enter and 160ms exit timing. The small-screen chat inbox is exposed as a modal dialog, makes the transcript inert while open, traps keyboard focus, and restores it to the inbox trigger on dismissal; reduced motion removes its transition. [oron-editorial.css](app/oron-editorial.css) [oron-motion.tsx](app/oron-motion.tsx) [oron-app.tsx](app/oron-app.tsx) [oron-workspace.css](app/oron-workspace.css)

Reduced motion is respected in every new motion path: exact thinking/card transitions and the busy-send rotation become static; Coss slot transitions are removed, RubberSegment jumps directly to its target, and StatusMark uses a static/reduced representation elsewhere. [oron-exact-cards.css](app/oron-exact-cards.css) [oron-motion.tsx](app/oron-motion.tsx) [oron-coss.css](app/oron-coss.css) [RubberSegment.tsx](components/react-bits/RubberSegment.tsx:114) [StatusMark.tsx](components/react-bits/StatusMark.tsx:66)

The shell retains a skip link, navigation announces the active route with `aria-current`, page changes move programmatic focus to the active heading, errors use a semantic Alert, and the loading answer has a polite status label. Agents handoffs focus the composer after navigation. Thinking disclosures have named controls and make closed traces inert. Question dismissal restores useful focus without overriding parent navigation. [oron-app.tsx](app/oron-app.tsx)

Agents keeps the current run and selected historical task in separate sections. A selected task owns its recorded stages, answer, sources and follow-up; row and selector selection stay aligned. Flow cards expose complete details below the graph, with separate drag handles, keyboard movement and reset. Insights have an accessible value list and preserve vertical touch scrolling. Source disclosures and insight controls have 44px targets, and reduced motion disables all new card transitions. [oron-agents-page.tsx](app/oron-agents-page.tsx) [oron-exact-cards.css](app/oron-exact-cards.css)

## Responsive rules

The seven-section workspace has an exact permanent white/sage sidebar on larger screens and a bottom dock at or below 760px. Each view fills the available frame dynamically, preserving the safe area and touch-sized controls. At 760px and below, Chat changes only its inbox into a slide-in drawer while navigation remains in the dock. Sources collapses to one column at 980px; the other page workbenches collapse at 800px. Outer gutters reduce again at 480px, and short viewports at or below 600px reduce PromptBar padding. [oron-app.tsx](app/oron-app.tsx) [oron-exact-chat.css](app/oron-exact-chat.css) [oron-agents.css](app/oron-agents.css)

## Data visualisation

`ChartBar` is available as a reusable Coss Card/Recharts composition, but is not mounted in a page. It accepts caller-provided `data`, `seriesLabel`, and optional `change`; it must only be introduced when a page has real, intelligible time-series or categorical data. Do not use it as decorative dashboard fill. [chart-bar.tsx](components/oron/chart-bar.tsx:10)

## References

- [Coss UI documentation](https://coss.com/ui/docs) — registry primitives and Base UI composition.
- [Coss styling guide](https://coss.com/ui/docs/styling) — semantic tokens, font variables, and portal isolation.
- [REUI Cascader](https://reui.io/docs/components/radix/cascader) — grouped, keyboard-navigable source browsing.
- [GSAP React](https://github.com/greensock/react) — scoped page and hint animation lifecycle.
- [Motion for React](https://motion.dev/docs/react) — RubberSegment and StatusMark motion values with reduced-motion support.
- [CopilotKit UI notes](docs/COPILOTKIT_UI.md) — browser runtime, same-origin AG-UI gateway, and fallback boundary.

Panel-width alignment, source-status badges, Google branding, and shared Oron avatars: [UI polish review](docs/UI-POLISH-2026-10-01.md).
