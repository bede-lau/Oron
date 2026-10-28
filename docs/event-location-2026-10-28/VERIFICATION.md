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
- Qualification Calendar reads used isolated synthetic fixtures; no owner draft was changed or approved and no real Calendar write was performed

## Production release, October 28, 2026

Site version **v144** deployed successfully once from source commit `7785c2c3df22661b822d44505fc68951a766b20a` and the exact app tree above. Deployment `appgdep_6ae20cc2449c81919b0f2e2666da21b8` succeeded; owner-only audience revision 1, environment revision 7 and MCP availability were preserved. This closeout changes documentation only, not the published source or package

- A fresh draft-only production query, `strand campus KCL`, resolved the official King's College London address into Location: Strand Campus, Strand, London, WC2R 2LS. That exact synthetic draft was cancelled without approval or an external Calendar write; no real owner draft was changed
- Fresh Google Gmail, Drive and Calendar service reads passed. A fresh sync of the exact existing shared Notion verification page returned Ready with one item at 14:58 UTC on October 28
- Telegram token validation, account pairing and webhook checks passed. A fresh functional message smoke was blocked by browser policy before send; no workaround was attempted, so end-to-end messaging remains unverified
- The production smoke reported three model calls and two web searches, with token usage retained. Billed cost is unknown, not zero, and separate from the closed 205-attempt, approximately $8.93838 qualification campaign

These observed checks are not production DNS/private-egress guarantees or proof that every connection is fully tested. The canonical Desktop checkout still has unrelated dirty, stopped memory WIP and is not clean/aligned; that work was untouched and was not deployed. PR6 remains draft for source review, not merged, despite the completed exact-source Site release

## Production regression repair, v146, October 28, 2026

Site version **v146** is live from source commit `c49902e36683ddff0014009726f288e383492a4d`, exact Site tree `9749b5320f7e6303d354554c09b25aabfb6fef0d`. Owner-only access, environment revision 7 and MCP availability were preserved. The production v145 regression was repaired by binding venue confirmation to the lookup-time draft payload and revalidating the draft and account before applying a location-only update

- v7 stopped after the runner received four search calls against a reservation of three. v8 verified the Starbucks branch-choice and Tate Modern confirmation draft assertions, then stopped before its final router call at an estimated cumulative `$0.8875` including prior test usage. This was not a clean full-run result
- In v145, a fresh Pier 39 candidate was shown, but `Yes please` incorrectly reported that the draft had changed after automatic card inspection advanced its revision. The test draft was cancelled without a Calendar write
- In v146, the same fresh Pier 39 scenario showed the candidate while leaving Location blank. After `Yes please`, the same draft was updated with the selected location. The test draft was then cancelled; no Calendar write occurred
- The v146 production check reported four model calls and two web searches. Billed cost is unknown, not zero, and these calls are separate from the prior QA ledger
- Offline qualification for the final source passed 1,726 backend tests, 39 evaluations and 180 focused tests, including 73 venue-agent regressions, with TypeScript and lint passing. These results are separate from live production observations
- Fresh Google service reads and a sync of the selected shared Notion page passed; the sync returned Ready with one item. Telegram token, linked account and webhook checks were confirmed. A fresh functional message smoke was blocked by browser policy before send, so end-to-end messaging remains unverified

The production observations do not establish DNS pinning or private-egress guarantees; that uncertainty remains. The Desktop checkout still contains unrelated dirty memory WIP and is not aligned with v146; it was left untouched and was not deployed. PR6 remains unmerged for source review
