# Real-shaped forward and reverse transport: proposal

Status: **proposed, not built.** Nothing here exists in code. It is written for review before any implementation. Every step below would be default-disabled, run on fixture stores and invented data only, and use no real credential, provider or deployment.

## What exists today

| Piece | State |
| --- | --- |
| Forward read from a frozen source over the operator surface | built, fixture and compiled Sites Worker |
| Sealed owner archive, one writer, verified reopen | built, fixture |
| Restore into an empty target, verify, restore gate | built, in-process library only |
| Reverse delta, holds, per-change guards, object call admission, settlement | built, in-process library only |
| Durable identity mapping backup | built, fixture |
| Any network write into a store (forward restore or reverse apply) | not built |

## Proposed shape

One new surface, `POST /api/operator-apply`, separate from the read surface so each can be enabled and removed alone.

- **Gates:** absent unless `ORON_CUTOVER_FENCE=synthetic`, `ORON_OPERATOR_APPLY=synthetic`, a current `ORON_OPERATOR_GRANT` and both bindings. Otherwise it answers as an unknown route. The read and apply settings are independent.
- **Authorization:** the signed current owner plus the operator grant, a nonce per request, sealed requests and answers, the same byte bounds as the read surface.
- **Synthetic only:** unlike the read surface, the host itself refuses when the receiving store or the plan holds any non-synthetic owner. This closes the gap reported for the read surface.
- **No new logic on the host.** Each operation calls the existing library function with the host's own bindings. The client sends bounded sealed pieces of an archive; the host never receives a key.

| Operation | Calls | Hold it needs |
| --- | --- | --- |
| `restore-begin`, `restore-chunk`, `restore-object`, `restore-verify` | `restoreSnapshot`, `verifyRestore` | empty target, restore lease, restore gate stays closed until verified |
| `reverse-hold-source` | `holdSource` | source frozen and drained in the named epoch |
| `reverse-apply-step` | `applyDelta`, one bounded step | target frozen in the cutover epoch, recovery lease, base guard per row, object call admission |
| `reverse-verify`, `reverse-release` | `verifyReverse`, `releaseTarget` | no open object call, source still held and unchanged |
| `object-call-status` | `openObjectOperations` | none, read only |

## Holds that stay as they are

- A freeze is required before any read or apply, and `thaw` refuses while a recovery hold or an object call row exists.
- The source hold is never lifted by this surface.
- A divergence quarantines with nothing written.
- An ambiguous object call stays open. The surface offers no settlement operation: `settleObjectOperation` stays an offline operator action with provider evidence.
- A lease that expired stops the run; takeover needs the attestation.
- Host-local rows are not carried in either direction. Identity mappings are not restored by this surface.

## Open decisions for the owner

1. Whether the host may assemble an archive piece by piece (needs a staging area in the receiving store, with its own owner, TTL and teardown) or must apply each piece as it arrives.
2. Whether the apply surface may exist on Sites at all, or only on the Vercel candidate until a platform binding swap is confirmed.
3. What counts as provider settlement evidence for R2 and Blob. Without it an ambiguous object call on a hosted store has no valid close.

## Tests it would need before any hosted use

Fixture and compiled Sites Worker only: every refusal of the read surface repeated for apply; an apply step replayed, lost and interrupted; a thaw, a second writer and a lease expiry injected mid-step; the paused put and delete cases through the surface; zero outbound requests; removal leaves no route.
