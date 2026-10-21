# Routing and memory feedback release — 22 October 2026

The owner authorized commit, deployment to the existing private Oron Site, and live verification. Preserve Site project appgprj_6abb1e9652448191a536aaedd345ff00 and its owner-only audience. Source is codex/calendar-routing-feedback, based on canonical Site120 commit c6bd8cafb05f6c23e2f0bae7c23a590d29ead771. The original dirty ../site checkout is preserved.

The reviewed release fixes calendar routing and typed task state, exact update/status identity, durable deterministic correction anchors, guarded outcome retry and replay recovery, memory queue fairness and useful short facts, synthetic metadata exclusions, and action/source/memory/wiki privacy guards. A held-out payload test also fixed notes rendering incorrectly repeating the location value.

Accepted evidence: focused191/191, full offline backend1141/1141, evaluations35/35, TypeScript0, scoped lint0 across20changed/new TS files, local production build success and clean diff check. Independent full source review plus final replay/retry/privacy delta reviews found no new actionable bug. The20-file source manifest still matches at release preparation. Whole-repository lint has11baseline unrelated errors and32warnings. No live model/provider quality or deployed-D1 incident-root-cause claim is made.

The supported Sites source workflow owns the commit, authenticated push and packaging. Native private publication will preserve the current audience. The exact returned source commit, saved version, deployment and production URL are recorded in the owning chat after confirmed publication.

Live verification is limited to authenticated loading/navigation and read-only state/learning/conversation checks. Do not send a chat prompt, retry a task, refresh learning, run a workflow, or approve/execute any provider action: those could invoke a live model or mutate integrated apps. Browser recovery/outbox behavior must be checked before live navigation so old queued requests are not automatically submitted. No live OpenAI calls or real provider writes are authorized for verification.
