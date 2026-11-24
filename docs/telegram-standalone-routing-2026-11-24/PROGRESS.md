# Progress: Telegram standalone request vs Calendar continuation (2026-11-24)

Branch devin/1795479080-telegram-standalone-routing from codex/oron-v228-routing-base e1a37237b8c717cbf8b12339b150610669a70cbc (site tree 509a4fc4a2e72955da5fe3bdf979bda6e9b01a3a, verified before edits). Synthetic data only; no deploy.

- Traced (no edits): agent.ts ask() resolves eventChain (activePendingEvent) before routing; any router label other than prepare_calendar_booking/cancel/status/other action kind is force re-routed to prepare_calendar_booking unless a read tool was chosen AND isQuestionDetour(message); reply_directly is always forced; a continue_event dispatch with no fields re-asks the saved question (calendar_event_state_clarification).
- site/tests/telegram-standalone-routing.test.ts (new, first draft): harness driving executeTurn(channel telegram) -> ask() on the venue fixture with a provider that separates router calls from synthesis; opening request still needs tuning (the dated request took the older booking slot clarification "What time on Wed 25 Nov?").
- tests/telegram-standalone-routing.test.ts: opening assertion matches the real base clarification; REPRODUCED ON BASE e1a3723: RT24 after the open clarification returns "Got it, on Wed 25 Nov. What’s it called, and what time does it start and end?" instead of 49 (router label answer_with_context discarded, forced booking re-route).
- calendar-event-state.ts: added exported isStandaloneRequest(message,state,now): true only for a question/answer-instruction (or arithmetic) that carries no deterministic event field, no ambiguity and no event/field/anaphora wording; not yet wired.
- calendar-event-state.ts: isStandaloneRequest keeps yes/no questions about it/that/this/there or a bare number ("is 8 ok?", "can it be at the office?") as continuations.
- calendar-event-state.ts: isStandaloneRequest ignores a bare quoted "title" (naming phrases are already excluded by EVENT_REFERENCE), so 'Translate "bonjour" to English' is standalone while a bare quoted title answer stays a continuation (not request-shaped).
- agent.ts: wired standaloneRequest (eventChain + isStandaloneRequest): router gets no activeCalendarEvent, field-less continue_event booking label becomes answer_with_context, no forced booking re-route, eventChain not active, turn saved as paused detour (incl. reply_directly / no router), older continuation fallbacks skipped. Next: run regression, extend tests.
- tests/telegram-standalone-routing.test.ts: RT24 passes after fix; added mislabel/direct-reply, resume+approval, fresh booking and classifier cases. Next: run and adjust.
- tests: resume assertion matches the actual title question after the paused detour.
- tests: approval-gate assertion uses the real unapproved action status (draft). Next: focused suites, typecheck, lint, build.
- tests: classifier import moved inside its own test so the RT24 ask-path tests load and fail behaviourally on base.
- tests: fixture declared const (prefer-const lint).
- Validation (Node v24.22.3): focused Calendar/continuation/Telegram/router suites 672/672 exit 0; tsc --noEmit exit 0; build exit 0; lint exit 1 from 3 errors in untouched files (app/oron-watches.tsx x2, tests/proactive-email.test.ts), none in changed files. New test on base libs: 4 fail / 1 pass. Not deployed.
