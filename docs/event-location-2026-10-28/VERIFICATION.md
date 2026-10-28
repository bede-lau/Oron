# Event-location verification

## Behavior

- Sparse venue/area keywords discover a cited public venue and complete address for a new event or the exact unapproved draft being corrected, without reviving an old agenda
- A confirmation-only description turn does not mutate the draft. Explicit append/correction preserves its ID and other fields; an identical refresh does not increment its revision
- Ambiguous branches, conflicting addresses and missing matches require clarification rather than a guessed location. Final approval is still required before any Calendar write
- Public research and selection receive venue keywords, not private participant or event details. Existing source-scope and approval boundaries remain intact

Fetched-page extraction uses `parse5` DOM ownership to pair the page venue with its local address heading and bounded section, including heading/span/telephone layouts. Footer and sibling-campus addresses are excluded. Only validated explicit name/address claims establish address contradictions; an ordinary supporting paragraph without an address is not a contradiction

## Reviewed checks

The unchanged tested source has 268 focused tests, 1,702 backend tests and 39 evaluations passing, plus passing TypeScript, changed-file lint and production build checks. Lint has zero errors and 14 existing warnings. Delivery reverified retained receipts and source hashes; it did not rerun app tests or builds

Live coverage is **nine original same-source passes plus two separately recovered scenarios after an HTTP 503 interruption**. The original suite remains recorded as nine passed and two blocked; its failures and earlier attempts are retained. This is not one clean eleven-case run or a zero-failure reliability claim

- Natural success: real public discovery, anonymous fetched HTML and the real selector resolved a new sparse-keyword booking. The original provider response contained an annotation, but the app accepted no citation and successfully used verified fetched-page facts
- Separate controlled case: removing exactly one URL-citation annotation from a delivered response copy exercised an existing-draft update. Original provider output, text, source URLs and usage were preserved; real fetched-page verification succeeded. This does not claim the provider naturally omitted that annotation
- The participant-prefix recovery and a separate non-campus venue discovery both passed using current cited sources. Their synthetic drafts retained their IDs and other fields, changed revision once and remained unapproved

The original selector HTTP 503 retains its full conservative $0.454 unknown-usage charge. Its exact response body, provider error code and root cause were not captured and remain unknown. Cumulative test accounting remains 205/250 attempts and approximately $8.93838/$10, with zero reservations or in-flight calls and the intentional `finite_provider503_recovery_complete` stop retained. These are test estimates, not provider invoices; implementation compute is separate

## Exact source and release boundary

- App-source SHA-256, 544 files including HTML: `7ce86e523334b510f49ee989e3be907b602eeda8bca5b1aeae26d08b9827c72d`
- App Git tree: `95f8010ff57f719a7bfc32a8fe3394becb08d9bc`
- Calendar reads used isolated synthetic fixtures; no owner draft was changed or approved and no real Calendar write was performed
- Site publication is pending. Production DNS/private-egress guarantees, connection smoke and Desktop/Site source alignment are not verified. Unrelated stopped local memory work remains untouched

This draft PR is for source review, not a production release
