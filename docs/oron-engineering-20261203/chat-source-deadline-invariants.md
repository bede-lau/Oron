# Source deadlines in chat commits and receipts

Chat now uses the existing source-document and learned-evidence deadline parser for direct and inherited source references. The checked formats are epoch-millisecond numbers, epoch strings and ISO timestamps. A deadline must be strictly later than its cutoff, and an absent deadline leaves eligibility to the existing provenance checks. Both the current source deadline and an independently captured deadline can end eligibility. [Shared parser](../../site/lib/oron/source-expiry.ts)

| Boundary | Condition and evidence |
| --- | --- |
| Direct append | The current source and captured proof are each checked inside the guarded write. The native matrix checks before, at and after the cutoff under all three formats. Existing source status, revision, access and evidence checks are still required. |
| Inherited append | The source graph follows covered dependency kinds and validates source rows and their saved proof deadlines. The native matrix exercises an ordinary memory that carries a source revision. The learned-memory fixture exercises a source-document anchor and its parent. |
| Atomic chat commit | The preview, message pair and receipt keep one append cutoff. Under serial ordered D1 batches and unchanged in-batch proof rows, advancing the clock alone cannot split those writes. The fixture advances from before the deadline to exact equality after the preview update but before the first message insert. Both messages and their durable receipt commit, while final receipt eligibility prevents the now-expired evidence from being disclosed. |
| Receipt reads | The initial direct source and captured proof checks use the existing JavaScript parser. The final one-statement check evaluates current source rows and saved proof deadlines at its D1 statement clock. The clock can cross between the preliminary and final reads. The native test closes that gap for all three formats. The compiled test runs actual chat append and authenticated receipt routes. |
| Inherited receipt reads | The final statement resolves current source dependencies reachable through stored ordinary memory and wiki references. It checks each source and its recorded deadline while retaining exact memory revision and learned evidence requirements. Native tests cross the cutoff in memory and wiki ancestry. The compiled test separates withheld receipt replay from readable saved chat history. |

The append cutoff is sampled when the batch is built, so the write may execute after that wall-clock instant. The final receipt check covers expiry up to its own statement snapshot. Network delivery can occur later. Coverage of inherited sources depends on the stored references and currently reachable graph. Earlier graph edges omitted from the stored response or replaced without a recorded provenance snapshot cannot be recovered by the final check.

The exact original revision failed nine native checks and passed five. Its compiled browser-facing chat route rejected a synthetic future ISO source with HTTP 409. An intermediate shared-parser candidate triggered Workerd's expression depth limit in the existing cross-chat commitment proof. The final graph predicate uses independent SQL `CASE` arms, which preserve each rejection predicate and its binding order. A second baseline returned a successful receipt after expiry reached a source through a saved memory or wiki reference. Its native fixtures exposed both live-source and independently captured deadline crossings, including cyclic ancestry. The combined Workerd cases exercise direct and inherited receipt reads, cross-chat Telegram commitment approval, named workflow closure and Calendar receipt recovery. [Native fixtures](../../site/tests/conversation-turns.test.ts) · [Compiled route fixtures](../../site/tests/vault-sync-workerd.e2e.mjs)

From `site`, run the native and compiled fixtures:

```sh
node --experimental-loader ./tests/node-loader.mjs --test tests/conversation-turns.test.ts tests/turn-concurrency-model.test.ts tests/conversations.test.ts tests/source-documents.test.ts tests/intelligence.test.ts tests/auto-memory-engine.test.ts tests/actions-store.test.ts tests/workflow-chat.test.ts
npm run build
node --test --test-name-pattern 'compiled vault bridge|compiled receipt read|compiled Telegram action can finish|compiled Telegram closes|compiled scheduler recovers a reviewed Calendar receipt' tests/vault-sync-workerd.e2e.mjs tests/private-providers-workerd.e2e.mjs
```
