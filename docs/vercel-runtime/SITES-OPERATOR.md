# Sites operator snapshot and controls (synthetic qualification)

Status: implemented and verified in a compiled Sites fixture with synthetic data only. Never run against the live Site. Separate from rollback.

## Why an endpoint and not a platform hook

Sites native read controls give paginated D1 rows only: no R2 archive, no freeze command, no private operator binding. No supported private operator hook was found, so the path is an application endpoint under the fallback rules: off by default, two independent authorizations, epoch bound, replay refused, removable. If Sites later offers a private hook, the handler in `site/lib/host/cutover/operator.ts` takes a request and stores and can sit behind it unchanged.

## Surface

`POST /api/operator-cutover`, one sealed question per request. It exists only when all of these hold in the Site's private settings; otherwise the path answers exactly like an unknown route:

| Setting | Value |
| --- | --- |
| `ORON_CUTOVER_FENCE` | `synthetic` |
| `ORON_OPERATOR_EXPORT` | `synthetic` |
| `ORON_OPERATOR_GRANT` | `v1.<notBefore>.<expires>.<sha256 of the operator secret>`, window at most 24 hours |
| D1 `DB` and R2 `BUCKET` | both bound |

Authorization, each checked on its own:
1. The existing signed session, and its account must be the current owner (same-origin rule unchanged).
2. `Authorization: Oron-Operator <secret>`; the host holds only the hash and the validity window. An expired grant closes the surface without a deploy.

Every question carries a fresh UUID nonce and a timestamp within five minutes. The nonce is stored in the source database (`migration:operator-nonce:`), so a replay is refused on any instance. Reads need the current freeze epoch in the drained state; they stop at the thaw and an old epoch reads nothing.

Operations: `freeze`, `status`, `drain` (one bounded step), `release-admission` (operator attests the process stopped), `seal`, `schema`, `pulse`, `transient` (counts of staged upload state; an export refuses a source that holds any), `identity-mappings` (bounded pages of the durable identity mappings only, for the owner's separate backup), `rows`, `cell`, `objects`, `object`, `thaw`, `teardown` (prunes replay markers that can no longer match a request).

## Bounds and privacy

- Limits are bytes on the wire. Rows: at most 100 per request and 768 KiB of UTF-8 as sent. The database reports stored sizes first, so only rows that fit are read, and the encoded size is counted before a row is added. A row that cannot fit (larger as stored, or after escaping) is returned as a shape and read through `cell` byte ranges of at most 256 KiB, then reassembled exactly. Objects: ranges of at most 1 MiB. Listings: 500 keys. Any sealed answer above 1 MiB plus 64 KiB is refused. Request bodies: 4096 bytes, read as a bounded stream and abandoned at the limit.
- Every epoch-bound read, and `seal`, checks the freeze again after the read completes. A thaw, a new freeze or an admission that overlaps the read turns the answer into a 409. Nothing builds a full export in workerd; the manifest is assembled by the operator client outside the host.
- Every answer is AES-256-GCM sealed with a key derived from the operator secret and bound to the question. The host never returns plaintext rows, keys or objects and writes nothing to the console. Only the secret holder can open an answer.
- The sealing nonce is derived from the question and the plaintext, so the same frozen source gives byte-identical answers. A lost answer is asked again with a new request nonce and returns the same bytes.
- The in-host `seal` value is a change indicator (per table count, newest change, change-time checksum, content length; object listing), not a content digest. The content proof is the manifest: export twice and compare digests.

## Operator procedure (fixture commands)

From `site/`, Node 24:

```
node --experimental-loader ./tests/node-loader.mjs --test tests/cutover-operator.test.ts
npm run build
node --experimental-loader ./tests/node-loader.mjs --test tests/cutover-operator-workerd.e2e.mjs
```

Order of a run: freeze, drain until `drained`, seal, export through `createOperatorClient(...).source(epoch)` into an archive the owner controls, seal again and compare, export again and compare manifest digests, restore and verify on the target, teardown, then thaw or keep frozen for cutover.

## Removal after migration

1. Unset `ORON_OPERATOR_GRANT` and `ORON_OPERATOR_EXPORT` (the surface is gone at once), then `ORON_CUTOVER_FENCE` once thawed.
2. Delete `lib/host/cutover/operator*.ts`, the operator branch in `app/api/[...path]/route.ts` and the two operator tests.
3. `teardown` removes only replay markers older than twice the timestamp skew plus a second (about ten minutes), so it never reopens a replay under a live grant. Markers younger than that stay as inert `migration:` rows, outside every export; run `teardown` again after the window, before the grant expires, or leave them.

## Verified (fixture) and not verified

| Claim | Evidence |
| --- | --- |
| Absent by default and with any setting missing | `tests/cutover-operator-workerd.e2e.mjs` |
| Owner session and grant each required; other account, wrong, expired grant, cross-site, replay, read before drain refused | both test files |
| Complete manifest equal to a local export; 2 MiB object intact through ranges; restore and verify | both test files |
| Identical ciphertext on recreation; lost answer retried; interrupted export changes nothing | both test files |
| No synthetic identity, key or content visible on the wire; no console output | both test files |
| Multi-byte, escaped and oversized rows exported exactly with every answer inside the byte limits; endless or oversized request body refused unbuffered | `tests/cutover-operator.test.ts` |
| Teardown then replay, grant rotation, and the edge of the skew all refused | `tests/cutover-operator.test.ts` |
| Seal or read overlapping a thaw, a refreeze or an admission refused | `tests/cutover-operator.test.ts` |
| Change behind the fence fails the seal; writers 503 during, resume after thaw | compiled Worker test |

Not verified: any run on the live Site; workerd CPU and subrequest limits at production data size; R2 listing beyond one page of real size; behaviour across real multi-instance Sites isolates.

## Still requires the owner

- Confirm with the platform whether a private operator hook, an R2 export or a freeze control exists or is planned; none was found.
- Set and later unset the three private settings on the Site, and generate the operator secret on an owner machine. Devin must not hold it.
- Run the client on an owner-controlled machine with the owner's signed session; decide where the archive lives and how it is encrypted at rest.
- The mode value is `synthetic`. Using this path on real data is a separate recorded decision, with a production value, a size rehearsal and a published Site version that includes these files.
