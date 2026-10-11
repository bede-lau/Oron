# Verification boundaries

The regression suite covers shared reply formatting and Unicode entity offsets; provider selection/pagination and fixed API destinations; owner/thread isolation; source-only synthesis across profile/wiki/history; post-model and atomic forgetting guards; source revocation versus transient failure; full-message history search; daily brief timezone/DST/quiet hours and concurrent claims; definite failure retry versus ambiguous send; internal form exact approval/expiry/replay/receipts; vault import/conflicts/backup containment; and deterministic skill promotion/rollback without privilege growth.

The 100 frozen PRD examples run five times as synthetic contract checks. Actual agent orchestration uses a fake Responses transport and real SQLite to inspect private context and late-write behavior. Neither is a live grounding/merchant/form quality benchmark. Provider transport tests use fixtures rather than the user's Google/Notion accounts.

Run `node --experimental-strip-types --test tests/*.test.ts tests/*.test.mjs`, `npx tsc --noEmit`, `npm run lint` and the native Sites production build/package workflow. Record live checks and deployment/source alignment in the outer PRD_AUDIT.md; do not replace the original acceptance gates with fixture-only results.

External Luma execution is unsupported. The internal form pilot demonstrates the approval/receipt infrastructure only. Private Sites block a public Telegram webhook; discrete cloud tasks cannot establish continuous inbound chat. Google OAuth, real private-source breadth, source-grounding quality and autonomous learning require separate operational evidence.
