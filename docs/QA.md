# Verification

- TypeScript check and production build pass.
- 26 automated tests cover conversation migration, pagination, owner/thread isolation, deletion and late-response races, plus strict reply formatting, UTF-16 entities, hostile URLs, size bounds, GitHub read-only requests/auth/rate limits, Notion and Google fixed-host adapters, draft policy/hash/expiry utilities, and deterministic safe wiki exports.
- Real OpenAI key/model availability checked. Real response generation and saved-preference retrieval passed using gpt-6-luna; live public research and citations passed with gpt-6-sol.
- Live local API checks passed for anonymous rejection, cross-origin rejection, D1 memory/source persistence and removal, unsafe draft URL rejection, editing/review marking, actual GitHub import, generated unknown form answers left blank, wiki compilation/review and Obsidian export.
- Browser mobile viewport checked for chat, memory creation/editing, navigation, settings and visible focus. A subsequent desktop tab at 1280×720 exposed chat overflow: fixed the constrained scroll panel and pinned composer, then verified the screenshot. Fixed a scroll effect returning a Promise in newer browsers. Browser click automation was inconsistent; keyboard activation verified flows. Screen-reader testing is not claimed.
- Independent review identified private source exposure to web search, old capture retention, inline webhook execution and blank field validation. Web research now uses a source-free call; source removal deletes every R2 capture revision; webhook accepts a persisted job and processes via waitUntil with recovery drain; blank unknown answers remain editable.
- Not live-tested: Telegram delivery (BotFather setup blocked by browser policy and token absent), Google OAuth and private Gmail/Drive, Notion and private GitHub credentials, cloud scheduling, production platform header stripping or another-account denial, physical Obsidian folder permission/write flow. These require real credentials, owner action or platform access.

The expiring one-use approval utility is tested but no external form executor uses it yet. The visible form review action records a hash of exact reviewed content and provides a manual handoff. It does not submit a form.

Private publication succeeded on 2026-09-29. The deployed database exposes the expected `keys`, `records` and `telegram_updates` tables. Owner sign-in reached an OpenAI authentication error, then a security-verification page on retry; production signed-in chat remains unverified and requires the owner to finish sign-in.
