# Integration with canonical automatic memory (pending)

A dedicated read-only architect compared both changing checkouts. This is a merge checklist, not proof that the combined features pass. Recheck the finalized source revisions before publication. Canonical Desktop starts from native live v82 / `21a084645694aa582200bca279704ecbe72efc0c`; its automatic-memory contract is in `Desktop/Oron/outputs/auto-memory-2026-10-19/backend-contract.md`.

## Preserve both sets of invariants

- **conversations.ts append:** Desktop adds memory updated-at checks and exact raw evidence-anchor guards, stripping raw guard snapshots before persistence. Manja changes add lease/fence, recalled-message lineage, and atomic message pair plus receipt. Combine all predicates/bindings in the same D1 transaction; do not select one branch's guard set. Persist only the non-sensitive revisions/identifiers/hashes needed to validate the original receipt later.
- **conversations.ts remove/forget:** Preserve Desktop cleanup of chat-derived learned memories, conflicts and versions together with content-free turn cancellation tombstones and the durable privacy revision. Check cleanup of dependent message lineage. Keep the original chat message and its conversation as requirements for protected chat-source links.
- **agent.ts:** Preserve eligibility filtering of learned memories, exact evidence quotes and deterministic citation URLs, source allowlisting, memory snapshot guards, generatedPrompt and deferMemoryJob. Add adjacent context from both sides only inside the permitted scope and include every contributing message in guarded lineage. Pass all guards through each fast/direct/synthesis append and action path.
- **turns.ts replay:** Existence of the current memory row is insufficient. A learned fact can change in place, or its evidence can disappear/change while the row remains. Validate the original answer's saved memory revision and evidence lineage (original chat and conversation, or original source document with parent revision, expiry and access). Do not infer validity from a new current fact or persist raw snapshots in the answer.
- **actions-store.ts:** Combine turn/message-lineage guards with exact learned-memory anchor guards when creating a draft; review execution-time checks too. Losing/changing evidence during model preparation must block a draft, even if the memory row itself still exists.
- **telegram.ts:** Desktop defers automatic learning until confirmed outbound delivery. Both completed and replayed turn outcomes must expose the saved original user-message ID. Release its learning job only after confirmed successful delivery; never after an ambiguous send, and do not enqueue duplicate learning after a definite-send retry. Preserve bot/pairing/token safety and the newer canonical calendar/task action flow.
- **API/workspace:** Retain authenticated memory learning/conflict/service routes alongside turn admission/status/cancel endpoints, opaque owner outbox scope, privacy revision and state fields. Mark every generated brief explicitly with generatedPrompt, including the new longer API brief and scheduled/Telegram briefs; exact matching of one canned prompt does not cover them.

## Required combined regression evidence

Delete, forget, revoke or edit supporting evidence during generation, draft creation and receipt replay; changed learned-memory facts with the same ID; strict-source adjacent context and exact owner-protected original links; repeated browser/native/gateway request IDs; Telegram known rejection then successful delivery with one learning event, ambiguous delivery with none, and all brief paths with no fabricated owner-memory input. Preserve canonical action/calendar tests and automatic-memory tests. Then run complete backend checks, TypeScript, native build and provider-free browser QA on the merged source.

Publication belongs to the canonical chat until an explicit coordinated handoff. Do not overwrite its work or publish the older Documents tree directly.

## Latest canonical handoff (version85)

Other authorized Oron chat confirmed clean canonical `cee3a8b`, outer `853238f`; no source integration starts until our stopped-source commit. Preserve automatic-memory eligibility, exact source anchors/evidence quote+original URL, dispatched citation allowlist and full-affirmative citation binding. Combine final append's autoMemoryGuards with turn/context/privacy revision guards; remove raw evidence snapshots before receipt persistence. Audit deterministic calendar continuation against inherited automatic-memory evidence too.

Preserve Telegram deferMemoryJob and original userId on replay: release memoryPendingDelivery/enqueue only once after confirmed sendReply; failed/uncertain delivery must not make memory eligible. Keep generatedPrompt true for generated briefs. Forget must preserve suppression hashes, dependency fences and tombstones before scrubbing copies/jobs.

Version85 Google refresh must retain initial client+refresh snapshot, guarded Google field tuple and atomic json_set of only access/expiry/optional JSON scope. Tagged409 connection_settings_changed is transient. Failed invalid_grant checks current tuple before401 so a stale failure cannot revoke reauthorization. Preserve unrelated preferences and avoid whole-row serialized CAS.

Canonical chat reports subsequent real human Telegram memory QA succeeded with original chat-source citation and BotAPI send/saved-reply corroboration (about9seconds). This is their evidence; our feature-specific Telegram/replay changes still require combined regression verification.

## Concrete merge audit at 2ee5321 + cee3a8b (in progress)

- conversations append SQL has placeholders for BOTH memoryRevisions and autoMemoryGuards after automatic merging. Neither conflict side alone supplies all values: combine original memory/evidence bindings AND fence/message bindings in SQL order. Use safeDetails to strip raw anchor snapshots; retain generated/deferred flags and atomic receipt update. The deletion batch already composes learned-memory/conflict/version cleanup with turn tombstones, dependent drafts and privacy bump.
- turns.ts receipt validation must check ORIGINAL answer memory revision plus exact learned evidence/access in its consistent-snapshot guard. Current memory eligibility alone is insufficient when the same ID changes to a different fact. No raw evidence snapshots in stored receipts.
- Unmarked auto-merge regression: canonical agent.saveControlReply calls chats.append without options.turn. Capability/status/cancel replies could save a pair without succeeding the durable receipt, returning unknown. Pass the fence and audit cancellation side effects against lost turn ownership. Add regression.
- Agent synthesis context must combine liveActionCapabilities + learned quote/original URL and adjacentTurn; retain citation binding and allowlist.
- Action creation needs deliberate key precedence between turn-derived stable retries and canonical cancellation/failure generation semantics. New turn after cancelled/failed external action can prepare a fresh draft; retry of the same turn must deduplicate. Persisted message-lineage guards survived automatic merge, but learned evidence-anchor validity is not yet enforced for action create/transitions; add combined guards/regression.
- Telegram preserves action review/callback behavior and replyDelivered || actionCallbackStarted uncertainty, alongside turn status and original user-message ID. Release learning only once after confirmed send, including replay.
- Preserve canonical Google field CAS, service/source refresh learning hooks; workspace must contain filtered memory learning state and owner-scoped outbox/private revision. Manual API brief must cancel inaccessible queued key and set generatedPrompt true.

This audit was read-only while code was being resolved. Check observations against final merged source; no clean merged pass is claimed.
