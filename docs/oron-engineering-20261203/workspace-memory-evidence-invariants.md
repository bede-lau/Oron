# Workspace learned-memory evidence

A workspace evidence row qualifies only when the requested record is under the owner and typed as the original message or source document. For text IDs the statement finds the owner-scoped conversation or source record with the same identifier and reads both in the same statement. Non-text legacy parent references go through the same binding path as an online single-anchor check. The batch does not broaden which record kinds are requested.

The existing eligibility logic checks provider, source status, revision and sync token, expiry, and the exact quote, URL and SHA-256 of the authoritative evidence. Only unused payload fields are trimmed from strictly valid JSON. The decoder still sees original malformed or JSON5 data if eligibility reaches it. Ineligible source documents can return before attempting to decode the parent, preserving the legacy behavior. Checks deduplicate typed IDs and keep result order determined by the input memory list.

A batch includes up to 100 distinct IDs. An oversized multi-key result retries its two smaller halves. An oversized one-key result and all other storage errors propagate. In the normal signed workspace fixture, duplicate evidence, stale or foreign parents and malformed-source cases produced the same whole workspace output as the baseline, including results before and after evidence revocation.

[Implementation](../../site/lib/oron/auto-memory.ts) · [Signed workspace fixture](../../site/tests/workspace-memory-evidence.test.ts)
