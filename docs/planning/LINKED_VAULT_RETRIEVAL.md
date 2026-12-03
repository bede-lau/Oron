# Linked vault retrieval

1. Adapt imported Obsidian notes into a per-request index of wikilinks. Resolve body links and the vault's `related` and `raw_sources` properties against current, eligible notes.
2. Use keyword ranking to find starting notes, then follow up to three links. Prioritize original evidence and retain the existing context budget, citations, and revision guards.
3. Compare the two retrieval paths on the same synthetic vaults. Verify evidence accuracy, stale and deleted notes, ambiguous paths, cycles, account isolation, explicit source selection, and the added retrieval cost.

Run the focused suite and a real chat-path test against an isolated database, then verify regressions and build. Record fixture and live Site checks separately.
