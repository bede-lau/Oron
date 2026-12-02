# Reverse recovery (fixture only)

Status: implemented and verified on fixture stores with invented data. Never run against a hosted or live store. No route or CLI calls it yet; it is a library (`site/lib/host/persistence/reverse.ts`).

## Problem

`restoreSnapshot` accepts an empty target or the same interrupted epoch. After a cutover the original Sites bindings are populated, so the writes Vercel accepted (adds, updates, deletions) cannot be returned to them by a restore.

## Design

A delta, not a second restore.

1. **Inputs.** The immutable cutover baseline (the export Vercel was restored from) and an export of Vercel taken frozen and drained. Both are read from their archives and proven against their manifests.
2. **Delta** (`buildDelta`). Per table and for objects: every key whose value differs, with its before image (baseline) and after image (Vercel). It carries both manifest digests, the schema digest, and the frozen generation of each side. It is approved by its own digest.
3. **Hold** (`holdSource`, and the claim inside `applyDelta`). One `migration:hold` row per store. `thaw` refuses while it exists. The Vercel store's hold is never lifted by this module.
4. **Divergence scan.** Before the first write the whole receiving store is compared: a key the delta changes must hold its before or after image, every other key must equal the baseline, and nothing extra may exist. Any other state is a conflict: the hold becomes `quarantined` and nothing is written. Conflicts are stored as table, a 16 hex character hash of the key, and `changed | added | removed`; no key, account or value.
5. **Apply.** Object writes first, then rows in batches of 20, then object deletions. Every batch carries a generation guard (this lease is current, the store is frozen and drained in the delta's epoch, no writer admitted) and one base guard per change (the row still equals its before or after image). A failed guard rolls back the whole batch.
   **Object calls.** The object store has no transaction with the database and no lease, so a call in flight when its executor is paused can land at any later time. Each put or delete first writes a `migration:object-op:` row, in the one statement that proves the lease current, the store frozen and no other call open. The row is removed by its own run in two cases only: the call returned normally and the stored object is read back as the before or the after image, or the call failed with `NotDispatchedError`, which only code that knows no request left the process may throw. Every other failure (a timeout, a disconnect, an unknown error) is ambiguous: the remote operation may still be running or may still arrive, whatever is stored at that moment, including the after image. The row then stays open and is marked `ambiguous` with what was observed. While a row exists, a takeover, `verifyReverse`, `releaseTarget`, an inverse and `thaw` are all refused (`object_unsettled`), whatever the lease. An added object is written create-only, so a late call cannot replace later bytes. The row names its object by hash only.
   **Operator close** (`settleObjectOperation`). For an executor that died or hung: needs all of: the attestation that it has stopped, an expired lease, a stored object that is exactly the before or after image, and positive settlement evidence from the provider. The evidence is either `provider-confirmed` (the provider's own record that the request completed or never arrived) or `provider-operation-bound` (a documented limit the provider enforces on one operation, which must have passed since the time the executor stopped). A stopped executor plus a snapshot of the object is refused. The close writes a `migration:object-settled:` record with the basis, the outcome and a hash of the reference. Anything else stays closed for a manual repair.
6. **Verify** (`verifyReverse`). The store holds exactly the baseline with every change applied and passes the owner link check; the hold becomes `verified` under the lease.
7. **Release** (`releaseTarget`). Requires the receiving store verified and unchanged, and the Vercel store still held for the same delta, frozen and unchanged. Only then is the receiving store's hold removed. Thawing it stays a separate operator step.

`invertDelta` gives the delta in the other direction from the same images, so an applied recovery can be taken back to the baseline.

## What is preserved

- **SQLite values.** Rows travel in the export encoding (type plus text, blobs as hex), so integer keys, nulls and text are written back with their types. Encrypted values are opaque text and are never decoded.
- **Accounts.** A row whose owner changed after the cutover stops the build (`cross_owner_link`). An object outside the known owner layout stops it (`unclassified_object`). The verification runs the owner link check of the export.
- **Telegram.** `telegram_updates` rows are carried with status, reply and attempts, so an update Vercel answered is deduplicated on Sites.
- **External actions.** The recovery makes no outbound request. Action records arrive with their final status and receipt, so nothing is dispatched again.
- **Object bytes.** Every object is proven against its manifest digest before the first write and when written.

## What is deliberately not carried

Recorded in `delta.notCarried` as counts and a digest.

- **Host-local sign-in rows** (`keys` under `identity-link:`, the prefix owned by the identity link contract on `codex/oron-vercel-identity`). They map the Vercel sign-in to an account and mean nothing to Sites, which signs in natively. They are never written to the receiving store. `hostLocalBackup(current)` returns the last known rows, bound to the export digest and to the delta; the operator stores it apart from the delta so a later cutover can restore the mapping. The receiving store's own rows under the prefix must still equal the baseline.
- **`contentDisposition`.** Vercel Blob does not keep it. With `notKept: ["contentDisposition"]`, an object that had the field on Sites keeps it (also under replaced bytes) and is counted `kept`; an object created after the cutover has none and is counted `absent`. Without the declaration the missing field is an ordinary change and would be stripped. Downloads are unaffected either way: `fetchChatAttachment` builds the `Content-Disposition` header from the attachment record, not from the object (`tests/persistence-contract.test.ts`, on the Blob adapter).

## Failure handling

| Event | Result |
| --- | --- |
| Process dies mid-run | The hold stays `applying`; nothing proceeds until the lease (5 minutes) expires; a rerun rescans, skips what is applied and completes |
| Object call refused before dispatch (`NotDispatchedError`) | Run stops; its call row is closed; rerun completes |
| Object call times out, disconnects or fails otherwise | The call row stays open and ambiguous; everything else is refused until an operator closes it with provider evidence |
| Database batch fails | That batch is rolled back whole; earlier batches stay; rerun completes |
| Dies after rows, before object deletions | Rerun finds rows applied and deletes the objects |
| Row changes between scan and write | Its batch fails; the divergent value is kept; the rerun quarantines |
| Freeze lost or writer admitted mid-run | Next batch fails (`not_frozen`) |
| Stale lease holder | Cannot write or verify |
| Object call outlives its lease | Everything else is refused until it returns, or an operator attests the executor stopped and the outcome is reconciled |
| Object call returns to an object that is neither image | The call stays open; manual repair, then the operator close |
| Quarantine | Stays closed until an operator resolves each divergence by hand, then the same delta applies |

## Other strategies

- **Reversible binding swap.** If Sites could point the original deployment at a restored copy of the Vercel data, a full restore into empty bindings would replace the delta. I found no such supported operation in the repository or the documented native controls, and did not ask the platform. Not assumed.
- **Full overwrite of the populated bindings.** Rejected: it cannot tell a divergent Sites write from stale data, so it overwrites silently.
- **Replaying Vercel requests on Sites.** Rejected: it would repeat external actions.

## Fixture commands

In `site/`, Node v24:

```
node --experimental-loader ./tests/node-loader.mjs --test tests/persistence-reverse.test.ts
```

## Operator prerequisites before any real use

- The baseline archive and manifest digest from the cutover, kept unmodified.
- Both stores frozen and drained with `ORON_CUTOVER_FENCE` on, and the Sites freeze epoch from the cutover still held. A Sites store that was thawed after the cutover cannot be recovered into by this path.
- A way to run this against the Sites bindings. The operator endpoint is read-only for data; a write path for Sites does not exist yet.
- A private place for the host-local backup.
- The upload branch must keep new objects inside the known owner layout, or the delta build stops.

## Not verified

- Any hosted or live store, real sizes, and platform limits. The divergence scan reads every row and object of the receiving store.
- An executor that an operator attests stopped, and is not, can still land a replace or a delete later. Only create is conditional: the adapters support create-if-absent and no other condition, and R2 has no conditional delete. A late delete of a key a later run wrote again is the remaining exposure.
- No adapter throws `NotDispatchedError` today, so on a hosted store every failed object call needs the operator close. Which provider record or operation bound is acceptable evidence for R2 or Blob is not established; the module only checks that evidence was supplied and, for a bound, that it has elapsed.
- Download parity after a recovery is argued from the existing Blob adapter test, not exercised through the route after a reverse run.
