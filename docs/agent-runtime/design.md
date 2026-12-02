# Agent runtime design

## Current feature coverage

| Oron capability | API path | When a browser is required |
| --- | --- | --- |
| Gmail, Contacts, Drive, Calendar, Meet and Tasks | Existing Google OAuth adapters. Calendar creates Meet links through conference data. Writes use the reviewed payload and provider receipt. | Google consent and account recovery remain user interactive. |
| Notion and GitHub vault | Existing Notion and GitHub scoped APIs. Preserve sharing and base-SHA checks. | None for supported reads and reviewed writes. |
| Telegram and WhatsApp | Existing bot, Telegram Business API and paired inbox bridges. Preserve account and destination checks. | Pairing and sign-in stay in the existing approved path. |
| Public search, papers, linked sources and watches | Existing OpenAI web search, indexed providers, structured fetch and scheduled adapters. | Registered public website reads may use headless Playwright. |
| Connected MCP tools | Existing reviewed MCP connection, tools and per-operation scopes. | No browser fallback when permissions or an API are unavailable. |
| Forms | Use a provider's supported form APIs where the owner has the required access. Luma's documented API authenticates calendar organizers. | Third-party attendee flows retain the inspected schema, owner review and authenticated browser surface. The Railway public reader does not submit. |
| Dining and shopping | Preserve provider APIs where available. Google Maps Booking API manages partner inventory. A diner-side Google booking adapter still requires provider approval. | Public availability and product reads can use the browser when registered. Booking and checkout retain review, account and confirmation gates. |
| Student, memory and scheduled workflows | Existing Site data, ledger, retention and scheduler paths. | A browser is used only for public-page steps through the approved reader. |
| Tube timetables and holidays | The existing TfL timetable and GOV.UK bank holiday APIs. | None for the typed timetable workflow. |

The signed relay returns OpenAI response items to the existing Site planner. The signed OpenAI relay carries the existing Responses, voice transcription, Agents session and Decisions requests without changing model selection, provider approval or caller deadlines. It does not forward Site API credentials. An explicitly configured secondary synthesis provider retains its owner-scoped route. The website reader requires an exact HTTPS origin provisioned by operators, blocks other origins and non-read requests, starts a fresh browser and returns bounded page evidence. API adapters register independently and take precedence over the browser. The first app integration is registered public-page watches, including student watches. Robots checks and crawl-delay enforcement occur before dispatch. Validate baseline equivalence before changing the reader for an existing watch.

| Component | Extension and verification |
| --- | --- |
| Signed interpretation relay | Register an allowed role at the existing allowlist. The runtime test signs a fixture Gmail interpretation, verifies the unchanged function-call response and disabled storage, and confirms an unknown role never reaches the provider. CI runs the signed runtime suite without private data or credentials. |

- [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)
- [Playwright network controls](https://playwright.dev/docs/network)
- [Railway variables](https://docs.railway.com/variables)
- [Luma API authentication](https://docs.luma.com/reference/getting-started-with-your-api)
- [Google Maps Booking API](https://developers.google.com/maps-booking/reference/maps-booking-api/rest)

## Vercel-hosted candidate lifecycle

A request is verified, its nonce claimed by one insert, then handled; a store error stops it with `503`. One abort signal per request (deadline or caller disconnect) bounds the body read, the claim, the provider call and the response reads. Parts are admitted by one conditional insert, stored encrypted, and removed by a scheduled bounded cleanup as well as on later requests. A part transfer has an owner (its transfer ID), a 120 s expiry, a one-time commit and a sweep. A sandbox browser has a tag, a 60 s provider timeout, a stop in `finally` with a 10 s limit, and a reconciliation function; an unconfirmed stop fails the request. Verification is fixture only: see the matrix in [vercel-agent-runtime](../vercel-agent-runtime/README.md).
