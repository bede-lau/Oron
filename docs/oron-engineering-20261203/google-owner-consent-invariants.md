# Owner Google consent settlement

The pending owner OAuth record contains a state and expiry. Claiming updates only that exact row. Only one callback can move a pending state to claimed. A newer authorization start may replace it. Logout from the Google integration writes a fresh disconnect revision and retires the owner's pending or claimed row in the same database batch. Unrelated settings do not participate in the comparison.

A normal success requires the captured Google fields and exact claim at the statement applying the verified credentials. Tasks success requires the same claim and existing exact connection and provider account witness. Cleanup matches only the caller's claim, so an older callback cannot clear a newer start. Active claims created by an earlier version can still complete if the state remains current. These arguments assume unique state/claim identifiers, one serial authoritative store, and atomic D1 batches. A provider request already dispatched may complete independently.

The signed fixture holds the token exchange across owner disconnect and a newer consent. Both original callbacks falsely redirected as connected. The corrected callbacks return 409 while the newer consent can still complete. The old Notion disconnect additionally lost an unrelated preference. The scoped implementation preserves it. A bounded model enumerates 1,120 interleavings per design. It reproduces stale success and restored disconnects for the original design and finds zero guarded violations under the stated assumptions.

[Consent implementation](../../site/lib/oron/google.ts) · [Signed owner fixture](../../site/tests/google-owner-consent.test.ts)
