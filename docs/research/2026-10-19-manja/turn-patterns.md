# Manja turn-taking audit

Read-only audit of pinned Manja commit `97164c7b931725e2d4dae54238c2f2f5c6252040`. Source and tests inspected; tests not run. Dedicated research agent performed this audit; Codex recorded its findings.

Useful mechanisms: [trailing debounce with count/deadline caps](https://github.com/bede-lau/Manja/blob/97164c7b931725e2d4dae54238c2f2f5c6252040/src/turn/turn-coordinator.ts#L13-L17) (1500 ms, six bubbles, 20 s), [newline-preserving builder](https://github.com/bede-lau/Manja/blob/97164c7b931725e2d4dae54238c2f2f5c6252040/src/turn/turn-builder.ts#L1-L16), canonical first-bubble retry identity, graph serialization, exact compatible pending confirmations, and [bounded history excluding active bubble IDs](https://github.com/bede-lau/Manja/blob/97164c7b931725e2d4dae54238c2f2f5c6252040/src/agent/graph.ts#L494-L518). These defaults need user-behavior measurement; they are not proven optimal.

## Caveats to avoid copying

- [Turn buffering](https://github.com/bede-lau/Manja/blob/97164c7b931725e2d4dae54238c2f2f5c6252040/src/turn/turn.service.ts#L46-L102) is process-local. Inbound jobs can finish before timer flush; [timer callback](https://github.com/bede-lau/Manja/blob/97164c7b931725e2d4dae54238c2f2f5c6252040/src/turn/turn-scheduler.ts#L30-L36) does not await/catch async execution. Restart can lose queued bubbles and failed timer work lacks the original queue retry. The documentation's graceful per-message fallback is not established by this path.
- The lock covers [graph invocation](https://github.com/bede-lau/Manja/blob/97164c7b931725e2d4dae54238c2f2f5c6252040/src/agent/agent.service.ts#L46-L53), not earlier classification/buffering, shared replicas or strict admission FIFO. A pending confirmation racing creation can classify against stale state.
- [History query](https://github.com/bede-lau/Manja/blob/97164c7b931725e2d4dae54238c2f2f5c6252040/src/petgraph/petgraph.service.ts#L607-L636) lacks active-turn upper bound and equal-timestamp tie-breaker; later inbound rows may enter earlier turn context.
- First-bubble [processed reply replay](https://github.com/bede-lau/Manja/blob/97164c7b931725e2d4dae54238c2f2f5c6252040/src/agent/graph.ts#L98-L115) protects identical logical-turn retries, not changed batch membership or exactly-once outbound delivery. Accepted-then-timeout sends can duplicate on replay; skipped Telegram delivery is not a successful send.
- Deterministic interrupts flush earlier buffered agent/send work first. Slow/failing work can delay or prevent the urgent response on that attempt. Do not port pet emergency policy into Oron.

## Transfer and QA

Persist admission, batch membership, ownership and receipts before acknowledging work. Use D1 ordering/fences; keep uncertain sends explicit. Do not rely on process timers in Cloudflare. Test fragmented input ordering, deadline/count behavior, active-turn exclusion, crash after buffer/save/send, simultaneous workers, pending-confirmation races, retries, channel isolation, strict source scope and deletion/forget races. Keep all accepted original text; context derivations remain rebuildable and never grant authority.
