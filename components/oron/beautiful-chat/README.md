# Oron chat primitives adapted from Beautiful UI

These components keep identifiable source structures and helpers from selected Beautiful UI primitives while using Oron's semantic class hooks. The demos' sample records, completion timers, automatic walkthroughs, fake traces, and generated answer state were removed. Callers provide current agent state, context, and callbacks.

Upstream: [slev12397/beautiful-ui](https://github.com/slev12397/beautiful-ui), commit `44a274e598395ab61e7c96c26fda2758780253b7` (MIT; see `LICENSE`).

| Oron component | Upstream source | Exact adaptation |
| --- | --- | --- |
| `AgentThinking` | `components/primitives/LoadingState.tsx` | Retains the 3×3 `LoaderGrid`, chevron delay formula, and clockwise `ORBIT_ORDER` perimeter delays. Removes elapsed-time state, shimmering label, and variants; caller renders it only while an operation is pending. |
| `AgentSourceCards` | `components/primitives/ContextCards.tsx`, `StreamingText.tsx` | Keeps the ContextCards title bar and footer source-chip anatomy, using source title/domain only. The links point to caller-provided URLs and open safely in a new tab. |
| `AgentAnswerActions` | `components/primitives/SelectionActions.tsx`, `StreamingText.tsx` | Keeps the compact inline action-group structure. Refine, shorten, and copy are controlled callbacks; no generated output or fake copy completion is included. |
| `AgentContextCards` | `components/primitives/ContextCards.tsx`, `PromptBar.tsx` | Keeps the title bar → body → source-chip footer card anatomy and combines it with controlled source-picker checkboxes. The body and status chip use supplied metadata only. |
| `AgentPromptCards` | `components/primitives/RecommendationCard.tsx`, `ChatComposer.tsx` | Adapts the compact icon-and-copy prompt row from the recommendation and suggestion surfaces, using only caller-provided labels, descriptions, icons, and handlers. |
| `AgentComposerFrame` | `components/primitives/ChatComposer.tsx`, `PromptBar.tsx` | Keeps the composer's attachment/input/control layout as a shell. The caller owns the real input, form submission, uploads, and keyboard behavior. |

The class hooks are plain semantic names. `site/app/oron-chat.css` owns their visual treatment, including a reduced-motion rule for the loader dots, and should use Oron design tokens.
