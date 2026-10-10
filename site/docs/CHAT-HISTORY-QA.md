# Conversations and layout review · 30 September 2026

## Implemented

- Per-owner saved conversations, searchable History, New chat, reopen, and selected-chat deletion with a Coss confirmation dialog.
- Existing single-stream messages migrate into Earlier conversation without the previous list cap. Chats and transcripts have cursor pagination. Each model request reads only the chosen conversation.
- Atomic append/delete storage prevents a late model answer from recreating a deleted chat. Sources and profile memory remain independent.
- Typing/deleting hint is restricted to a chat with no messages. Existing chats use a static hint. Empty chats begin at the top; populated chats open at the newest message. Earlier-message loading preserves the scroll position.
- Settings save action appears only for unsaved changes in a normal footer, avoiding the previous overlay.
- Supporting text uses readable 11–12px sizes. Chat header actions stack on mobile; the composer aligns with the transcript width.
- Mobile source attachments fit within their message column, source links truncate within their row, Settings cards retain symmetric gutters, and redundant shell padding no longer produces extra scrolling.
- Morning brief descriptions align with their row labels. Draft/source column widths adapt at intermediate desktop sizes.

## Evidence

- Deployed the requested UI/UX QA agent on Terra and a bounded conversation review on Luna. QA initially inspected all six pages at 1280×720 and 320×680, identifying the Settings overlay and small text. Its final browser scope was unavailable, so root performed the final browser review.
- Root inspected Chat, Morning brief, Drafts, Memory/Profile and Knowledge wiki, Sources, and Settings at 1280×720 and 320×680. Also inspected the populated Drafts workbench at 1024×768.
- Browser exercised new chat, a real short model reply, automatic title, persistence after reload, History search and reopening Earlier conversation, and deletion-dialog cancellation. Verified `data-animated=true` only in the unfocused empty-chat hint and `false` in populated chat.
- Local authenticated API checks exercised create/open/delete, missing conversation rejection, invalid cursor rejection, and retention of sources and memory. The exact local two-message model probe was removed afterward. Production messages were untouched by QA.
- Seven SQLite-backed conversation tests cover legacy migration of 105 messages, ownership/context isolation, chronological appends, message and conversation pagination, selected deletion, late-answer rejection, and the stable Telegram/brief default stream. All 26 project tests pass.

## Limits

No claim of physical-device keyboard testing, screen-reader output, 200% text zoom, or a final reduced-motion browser emulation. Existing source motion preferences remain in place. Connector authorization and delivery were outside this change.
