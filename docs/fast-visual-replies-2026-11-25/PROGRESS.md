# Fast replies and visual Telegram: progress

Branch `codex/fast-visual-replies-20261125`, based on main 12f27600859bbb4ed6754110e1745446553df74e (verified equal to origin/main before branching).
Checkpoints are written with the edit they describe.

## Findings on main (read before editing)

- `agent.ts ask()` reads `settings(owner)` up to three times per turn: the F02 setup block, `routingSettings`, and `agendaOwnerSettings` in the deterministic calendar read.
- A high-confidence personal source read (`isHighConfidenceSourceRead`) still awaits `routeUserTurn` (15 s per attempt, 2 attempts, 30 s total) and then always replaces the label with `search_personal_sources {query: message, providers:[provider]}`; only `needsCalculation` and the router's model/usage survive when the router already chose that tool.
- Calendar agenda reads already bypass the router (`router_bypass`).
- Simple chat (`reply_directly`) costs one router call; the reply text is the router's.
- Telegram `handleUpdate` reads settings in `enqueueUpdate`, `handleUpdate`, `ask` and `sendReply`; replies are text only (`sendMessage` with entities, previews disabled); no typing indicator.

## Log

## Plan (working notes, trimmed before PR)

Speed (agent.ts, around lines 200-735):
- Memoize `settings(owner)` once per `ask()` (three call sites: F02 block ~206, `routingSettings` ~321, `agendaOwnerSettings` ~633).
- Typed source read fast path: when `sourceRead` (source-read-intent.ts) is set and guards pass, do not call `routeUserTurn`; set `dispatch={tool:'search_personal_sources',arguments:{query:message,providers:[sourceRead.provider]},model:'deterministic',usage:null}` which is exactly what the override at ~668 produces. Keep the router (unchanged behaviour) when: calculation wording (router's `needsCalculation` feeds `selectRoute`), multi-intent ("and then", "also", two verbs), pending event chain / venue anchor / pending action or continuation, forget or correction wording, selected sources, attachments, generated prompt. Log `oron.integration.router_bypass`.
- Simple chat: whole-message greeting/thanks (see `pureAcknowledgement` ~1066) with no pending state answered without the router; must keep voice rules (no emoji, no trailing full stop). Reply saved through the same path as `reply_directly` (~900).
- Telegram: pass the settings already read; `sendChatAction typing` only after auth + claim, only when the answer is slow (timer), never awaited, never counted as delivery.
- Benchmark script: base worktree vs branch, same stubbed fetch with fixed simulated model latency, p50/p95 + model call counts; label simulated.

Visual Telegram:
- Reply path: `handleUpdate` (telegram.ts ~522) -> `ask` -> `sendReply` -> `renderTelegramReply`/`splitTelegram` (format.ts) -> `call(token,'sendMessage')`. `call` throws `TelegramDeliveryError(uncertain)`: uncertain for network/redirect/unreadable, definite (false) for an explicit `ok:false`; only sendMessage is treated that way today.
- Reservation path is separate (telegram-dining.ts, `diningIntentOf==='reservation'`); recommendations go through `ask` -> `search_public_web` -> `researchWeb` (web-research.ts, citations with urls) -> synthesis reply with `sources`.
- `venue-public-page.ts verifyVenuePublicPages` is the only bounded public page fetch (limits, manual redirects); used by calendar-venue.ts. Any photo must come from that vetted evidence (og:image on the venue's own verified page), passed to Telegram as a URL for `sendPhoto` (Telegram fetches it, Oron does not), https only, same registrable host as the verified page.
- Renderer: compact card = short caption (<=1024 UTF-16) + inline URL buttons (Website / Map / Book) from verified links; text fallback once on explicit first rejection; uncertain sends never retried.
- Edit: `agent.ts`: `ask()` reads settings once per turn (`ownerSettings()` shared by the setup block, routing zone and the agenda read).
- Edit: `agent.ts`: memo renamed `turnSettings()` (an `ownerSettings` const already exists later in `ask`); the four later reads in the same turn (task, availability, agenda, booking) use it too.
- Edit: `source-read-intent.ts`: `routerFreeSourceRead` guard (single read, no calculation, multi-intent, correction or follow-up reference).
- Edit: `agent.ts`: typed source-read router bypass (`routerFreeRead`), same dispatch as the override; needs `awaitingOwnerInput` helper + import (next edit).
- Edit: `agent.ts`: `awaitingOwnerInput` (needs_input, drafted/pending action, or a trailing question keeps the router).
- Edit: `agent.ts`: `simpleSocialReply` fast path (whole-message greeting/thanks, nothing pending) saved as `deterministic_social_reply`; no router call.
- Edit: `tests/calendar-booking-agent.test.ts`: model-routed social turn now uses non-greeting chat (bare thanks is deterministic).
- Edit: `tests/integration-lanes-activation.test.ts`: bare thanks is deterministic with zero model calls; other chat still routed.
- Edit: `venue-public-page.ts`: `safeVenuePhoto`, `venuePagePlaces` (JSON-LD place + own-host photo), opt-in `places` on `verifyVenuePublicPages`; default callers unchanged.
- Edit: `format.ts`: optional strict `venueCards` on the reply, `renderTelegramVisual` (single venue: buttons + photo; several: names linked in place), caption limit constant.
- Edit: new `venue-cards.ts`: `buildVenueCards` (official-site positive match, branch place for map/photo), `cleanVenueLink`, `isVenueDiscoveryRequest`, `wantsPlainReply`.
- Edit: `source-read-intent.ts`: `routerFreeSourceRead` is now a positive admission grammar (three literal retrieval shapes, ASCII only, literal slot with excluded words); everything else keeps the router.
- Edit: `agent.ts`: `awaitingOwnerInput` decodes persisted structured replies (summary/followUp), greeting replies are a plain short greeting, quiet path also requires no `activeCalendarEvent`, deterministic dispatch records `attempts:0`.
- Edit: `source-read-intent.ts`: admission shape 1 allows up to three literal words before "email" ("my latest Acme invoice email"), `return` as a fetch verb; all captured literals are checked.
- Edit: `tests/integration-lanes-activation.test.ts`: fast-path tests (admission grammar incl. arithmetic/multilingual/ambiguous, zero router calls + attempts 0, router kept when waiting on owner, greetings, persisted-question guard).
- Edit: test list fix: "show my emails" is an admitted literal read.
- Edit: `tests/calendar-booking-agent.test.ts`: regression, bare greeting during a pending booking is routed and the booking continues to a draft.
- Edit: `agent.ts`: venue cards for places-to-eat web answers: page read runs beside synthesis, waits at most 400 ms after it, attaches `venueCards` or leaves text.
- Edit: `telegram.ts`: `sendReply` sends one `sendPhoto` (caption+entities+URL buttons) for a single vetted card, one text fallback only on a 4xx rejection, never after an uncertain result; URL buttons on the last text part; delayed best-effort `sendChatAction` typing while a turn runs.
- Edit: `agent.ts`: venue visuals now built after synthesis; only a single recommended venue gets one bounded read (max 1.5 s) of its own name-matched official page for photo/map; several venues get name links only.
- Edit: new `tests/telegram-visual-replies.test.ts`: webhook->ask->sendReply->renderer with stubbed transport (photo card, duplicate, no/malformed/oversize photo, ambiguous branches, page failure, rejection fallback, uncertain no-retry, multi-venue entities, text-only, non-restaurant, greeting, caption bound).
- Edit: `venue-cards.ts`: candidate names also include the capitalised lead of the summary (single-pick replies have no list).
- Fix: map link uses `+` for spaces (safeVenueUrl rejects decoded spaces). `tests/telegram-visual-replies.test.ts` 28/28 pass.
