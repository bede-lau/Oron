# Automatic personal memory

The private owner's Memory → Personal controls enable learning, run a bounded
backfill, show progress, and resolve conflicting suggestions. New facts are active
automatically when evidence passes validation; manual edits are protected.

The pipeline is modular:

- `auto-memory-extract.ts`: Devin-authored prompt/schema and pure candidate
  validation, with integration hardening by Codex. Evidence must contain the
  exact quote and clearly identify the owner as its subject. Questions,
  hypotheticals, quoted replies, embedded instructions and sensitive identifiers
  are excluded. File ownership alone is not proof of authorship.
- `auto-memory.ts`: owner-scoped durable jobs, bounded extraction using the
  configured fast OpenAI model at standard pricing, versions, conflicts,
  suppression and evidence validation. Source jobs use document identity and
  body hashes, so unchanged refreshes do not make duplicate memories.
- `memory-citations.ts`: exact source binding for complete saved assertions.
  Citation candidates are restricted to evidence dispatched by the server.
- `personal-memory-updates.ts`: a separate memory-only unattended writer. It
  rotates through four eligible saved Gmail/Notion/Drive selections per hour and
  drains a bounded job batch. It never sends messages or runs external actions.

Chat statements are learned from original user messages, never assistant output
or generated briefs. Telegram statements become eligible after confirmed reply
delivery; extraction runs through the Worker lifetime extension and durable queue.
The exact original chat citation is an owner-protected `/chat-source/{messageId}`
page. Deleting the conversation removes derived chat memories.

Gmail learning uses original plaintext sent-message bodies. Notion and Drive
learning requires an explicit authenticated owner-name assertion; ambiguous
first-person text in shared documents is skipped. Existing source captures need
refreshing to acquire the new learning-body metadata. Learning covers selected,
bounded saved captures, not an exhaustive scan of every connected account.

Every write rechecks its original source or message, current source revision,
access/expiry, enabled setting, competing memory version and forget fences.
Forgotten keys, normalized fact text and evidence quotes receive content-free
hash suppressions to prevent recreation during rescans or model key changes.
Recall and form drafting reject memories whose supporting capture has changed
or disappeared. Exact named-document lookups bypass the memory scan.

Owner APIs are `/api/memory/learning`, `/api/memory/learn`, and
`/api/memory/conflicts/{id}/resolve`. The private service drain is
`POST /api/service/memory-learn`. The no-argument MCP writer
`oron_refresh_memory` performs the bounded selected-source refresh plus learning.
The older source-refresh-and-delivery automation retains its existing paused
state; a memory-only schedule must be verified separately after publication.

Provider-free fixtures cover extraction, source/chat learning, update/conflict
rules, races, suppression, recall in another conversation, citation validation
and unattended refresh orchestration. Live Telegram QA and deployment verification
are release checks and must not be inferred from fixture success.
