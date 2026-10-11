# Chat interface redesign

The Chat view uses Oron's neutral, theme-aware workspace surfaces, a readable 72-character transcript measure, and a pinned multiline composer. The conversation list scrolls independently; on narrow screens it opens as a keyboard-accessible drawer. The composer keeps real attachment, source-selection, and send controls inside a restrained frame.

## Component provenance

The transcript and form use vendored Coss/Base UI primitives. Six visual patterns are adapted in `components/oron/beautiful-chat/`: `AgentThinking`, `AgentSourceCards`, `AgentAnswerActions`, `AgentContextCards`, `AgentPromptCards`, and `AgentComposerFrame`. Their upstream source is [Beautiful UI](https://github.com/slev12397/beautiful-ui), commit `44a274e598395ab61e7c96c26fda2758780253b7`, under MIT; the vendored license is in that directory. Oron's implementation and tokens are documented in the component [README](../components/oron/beautiful-chat/README.md), with visual treatment in [oron-chat.css](../app/oron-chat.css).

The adaptations retain selected layout patterns and helper structures. The app supplies current data and owns behavior: prompt cards fill the composer, source cards link to returned citations, answer actions copy text or seed a refinement request, and context cards toggle available sources. The composer frame wraps the existing textarea, file pickers, upload handling, keyboard behavior, and submit action.

## Capability boundaries

- The thinking indicator appears only while a send is pending. It reports no elapsed time, stage, or simulated tool activity.
- Citation cards display only source URLs and metadata returned with the answer. They do not imply that a source was used when none was returned.
- Refine and Shorten put the answer, or the selected passage, into the composer for the user to send. They do not generate a second answer automatically. Copy uses the clipboard and reports success or failure.
- Prompt suggestions populate the composer without sending. File previews remain local until the user sends; strict-source mode scopes private context to selected sources and newly attached files and disables web search.
- No approval state, tool trace, or fabricated progress is presented in Chat.

## Verification status

Browser checks covered multiline drafts and files across conversation changes, an actual attachment answer, strict-source mode with web search disabled, copied citation URLs, paragraph-spanning selection, drawer focus and Escape handling, and scroll reachability at 320/390/1440px. A controlled server rejection restored all 12,001 draft characters and its attachment, with an explicit resend instruction. Long titles open by keyboard or tap and Escape returns focus to the trigger. Light and dark captures are saved in `.impeccable/review/` using synthetic local data.

The independent UI review returned **Ship** after four fixes: timestamp contrast (5.68:1 light; approximately 5.38:1 dark), 44px source-selection rows at every breakpoint, complete-title disclosure, and send-error recovery copy. The merged 207-test suite and TypeScript checks passed; focused lint reported no errors and two existing image warnings. Production packaging and deployment evidence are recorded in the [release QA record](https://github.com/bede-lau/Oron/blob/main/CHAT_UI_QA_2026-10-11.md).

No 200% zoom, forced-colors, or screen-reader session was run. Existing full-history search can open a conversation without loading or jumping to a matching message older than its current page; this redesign does not change that behavior. This review does not certify the entire PRD.
