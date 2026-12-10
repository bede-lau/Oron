# Telegram image selection and link-scoped cleanup

## Observed counterexamples

The previous explicit reply lookup loaded the twenty newest matching rows and searched that slice for the ID. A retained image behind twenty-four newer replies returned the expired-image notice. The implicit reader also took twenty rows before filtering eligibility. With two eligible images and twenty-four recent forwarded images between them, the same signed ingress chose the later photo without asking. Finally, an old upload paused before its cleanup write. The owner re-linked and a fresh photo was saved. The original cleanup resumed with the old pair and removed the new photo.

## Storage argument

For the SQL statement's owner and read snapshot, let a row be active when its exact Telegram pair matches the saved settings, its privacy revision matches the current revision and its numeric expiry is later than the query time. Explicit lookup adds the canonical reference ID and requested pair predicates. The primary key is unique. Therefore this lookup returns exactly the identified retained row whenever it is active, even after unrelated uploads.

For implicit lookup, let (E) be active rows from the requested pair with the saved true implicit flag, an open numeric short window, an earlier message ID and an absent or same-update claim. The selector bounds the ordered relation to two only after applying all these predicates. Its result size is (min(2, |E|)). The existing caller can resolve unique eligibility or ask which without being affected by any ineligible row. The claim statement repeats the link, revision and expiry check and repeats the short window for implicit use. Other existing update-claim and pre-download fences still apply.

Cleanup removes owner rows outside the active set at the serialization point of the delete. If a new link precedes that statement, each active row for that link remains. If a new image is saved afterward, the insertion independently checks its own processing claim, current link and privacy revision. The scheduler uses the same cleanup. Disconnect prunes after removing its locally saved link. The storage argument assumes ordinary atomic SQLite statements, well-formed stored reference records and the existing Telegram pairing authority. It does not prove delivery availability, synchronization at the remote provider or uniqueness against a hypothetical later change to the Telegram message identity contract.

## Evidence

Three exact signed webhook fixtures fail on the previous candidate. They pass after the change. Additional fixtures cover malformed timestamps, non-Boolean flags, missing claims, expiry, Forget, revoked or changed pairs, and replay of a previously saved response through the same normal webhook. The target stays read-only until ordinary provider review. Local D1 independently checks the primary-key plan, ambiguity bound, old-pair rejection, privacy revision, expiry, new-pair retention and another owner's row.

[Webhook regressions](../../site/tests/telegram-image-scheduling.test.ts) · [Storage rules](../../site/lib/oron/telegram-images.ts)
