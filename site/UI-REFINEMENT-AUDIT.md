# UI refinement audit

Scope: the current Oron UI implementation in `app/`, `components/ui/`, `components/reui/`, `components/react-bits/`, and `components/oron/`. This records completed refinement work from source, not a visual-runtime approval.

## Resolved items

| Status | Location | Before | After | Evidence |
| --- | --- | --- | --- | --- |
| Resolved | [app/oron-app.tsx:521](app/oron-app.tsx:521) | A bespoke desktop rail and mobile dock used local navigation markup. | Coss Sidebar primitives now own the shell, active state, labels, draft count, and responsive dock geometry. | `SidebarProvider`/`SidebarMenuButton` are rendered in the shell; Coss layout adapts the rail at 900px. [app/oron-coss.css:97](app/oron-coss.css:97) |
| Resolved | [app/oron-app.tsx:874](app/oron-app.tsx:874) | Chat turns used custom message/avatar/card markup. | The supplied Message/Bubble/Attachment composition and Coss Avatar show turns and source links with distinct user/assistant alignment. | Transcript layout follows the supplied chat pattern; its controls and avatars use Coss primitives. |
| Resolved | [app/oron-app.tsx:846](app/oron-app.tsx:846) | The empty chat exposed three large starters. | Eight compact starters cover focus, planning, research, writing, notes, ideas, learning, and decisions; Command search finds the same set. | The canonical prompt list has eight entries. [app/oron-app.tsx:140](app/oron-app.tsx:140) [app/oron-app.tsx:855](app/oron-app.tsx:855) |
| Resolved | [app/oron-app.tsx:902](app/oron-app.tsx:902) | The composer showed a static `Ask Oron…` placeholder. | An empty, unfocused composer renders a visible type/delete prompt hint; users can still type directly or choose a starter. | PromptHint overlays only while the message is empty. [app/oron-app.tsx:923](app/oron-app.tsx:923) [app/oron-motion.tsx](app/oron-motion.tsx:52) |
| Resolved | [app/oron-app.tsx:904](app/oron-app.tsx:904) | Source selection was a native disclosure with unstyled checkboxes. | A Coss Popover contains labelled Coss Checkboxes, source state, and an explicit conversation-context heading. | The trigger reports selected/available count and disabled sources remain visibly labelled. |
| Resolved | [app/oron-source-browser.tsx:9](app/oron-source-browser.tsx:9) | There was no hierarchical way to locate a source in a larger library. | REUI Cascader groups sources by provider and focuses the matching operational row on selection. | The inline Cascader receives live source data and uses source id as its value. |
| Resolved | [app/oron-app.tsx:1101](app/oron-app.tsx:1101) | Memory/Profile and Wiki used conventional view buttons. | A controlled, lazy-loaded RubberSegment presents the two distinct data models. | The control has an accessible name and honors reduced motion. [RubberSegment.tsx](components/react-bits/RubberSegment.tsx:114) |
| Resolved | [app/oron-ui.tsx:10](app/oron-ui.tsx:10) | Empty states used only a generic icon panel. | Coss Empty states now pair page-specific local illustrations with a title, explanation, and optional next action. | Wiki consumes the shared EmptyState for no compiled notes. [app/oron-wiki.tsx:336](app/oron-wiki.tsx:336) |
| Resolved | [app/oron-ui.tsx:26](app/oron-ui.tsx:26) | Destructive/abandon actions relied on browser confirmation UI. | A Coss AlertDialog-backed provider gives confirm/cancel actions a consistent focus-managed surface. | Chat accesses it through `useConfirm` before clearing history. [app/oron-app.tsx:752](app/oron-app.tsx:752) |
| Resolved | [app/oron-editorial.css:1](app/oron-editorial.css:1) | System/Inter-first typography did not express the requested compact Geist direction. | Local Geist is preloaded and assigned to the Coss sans and heading tokens; compact text scale is applied throughout. | Font preload and token assignment are current source. [app/layout.tsx:30](app/layout.tsx:30) [app/globals.css:9](app/globals.css:9) |
| Resolved | [app/oron-motion.tsx:25](app/oron-motion.tsx:25) | Motion behavior was dispersed among local transitions. | Page settle, prompt typing, status feedback, and the segmented control share explicit durations and each checks reduced motion. | Global Coss transition suppression runs under the user preference. [app/oron-coss.css:124](app/oron-coss.css:124) |
| Guardrail | [components/oron/chart-bar.tsx:10](components/oron/chart-bar.tsx:10) | A future chart could become decorative dashboard filler. | The reusable ChartBar has no page mount and takes explicit caller data; only connect it to real page data with a comprehensible label and value format. | No `ChartBar` import exists in `app/`; the component requires `data` at its public API. |

## Verification evidence

- `npx tsc --noEmit`: passed after the final component integration.
- `node --test tests/*.test.ts`: 19 passed, 0 failed.
- `npm run build`: all five Vinext build stages passed. Source-browser and RubberSegment code are loaded separately.
- `git diff --check`: passed.
- Browser review covered all six pages, empty and populated chat, light/dark appearance, 1280px desktop, and 320–375px phone layouts. Reviewed phone pages did not produce horizontal overflow.
- The empty composer measured 38px; a multiline phone draft grew to 156px. Clearing it restored the single-line state. The animated hint left the actual input value empty and stopped on focus.
- Prompt Command search filtered `week` and Enter inserted its prompt into the composer without sending it.
- RubberSegment switched between profile/wiki on click and ArrowLeft. Source Cascader branch navigation and selecting a leaf focused the corresponding source row.
- Source-selection Popover and AlertDialog rendered above the shell; cancelling the draft removal preserved the draft. No new warning/error console entries appeared during the final review.
- Local chat fixtures were temporarily isolated for the empty-state review and fully restored afterward. Production data was untouched.
- Reduced-motion behavior was verified in source. A physical iOS Safari, screen-reader session, 200% zoom, and OS reduced-motion browser session were not exercised.

## React Bits Micro extraction

StatusMark is used for answer preparation. RubberSegment controls Memory's two views, with 36px height, stretch 35, squash 2, speed 2, glide 25 and dragging enabled. Both are vendored under `components/react-bits/` with their official license. WarmTooltip was researched but omitted because a tooltip is not needed for the current labelled controls.

- [StatusMark reference](https://reactbits.dev/c/micro/status-mark)
- [RubberSegment reference](https://reactbits.dev/c/micro/rubber-segment)

## Official references

- [Coss UI](https://coss.com/ui/docs)
- [Coss styling](https://coss.com/ui/docs/styling)
- [REUI Cascader](https://reui.io/docs/components/radix/cascader)
- [GSAP React](https://github.com/greensock/react)
- [Motion for React](https://motion.dev/docs/react)
