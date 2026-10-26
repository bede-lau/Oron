# v140 baseline manifest (frozen)

Written by Devin (Ultra Cloud) on 2026-10-26 for the memory pilots experiment. Read-only facts; nothing here was changed.

## Identity
| Item | Value |
|---|---|
| Repository | github.com/bede-lau/Oron (outer `origin`) |
| Base commit | `07a4870dfd69697f8066e74ed49920bebf606d12` (2026-10-26 22:50:06 +0000, "Align reliability snapshot with live v140 asset repair", on `origin/codex/scheduler-failover-20261026`) |
| Experiment branch | `codex/memory-pilots-v140`, created from the exact base; `main` (67088af) not merged |
| `site/` tree at base | `4cd977223aeea41601c1367508127baa8200f81e` = live v140 (Sites source commit `a9d84ab480453e091335f4634088c42c27ed6147`, verified by tree equality only; that commit object is not in the outer repo and no nested `site/.git` exists in this Cloud checkout) |
| Research input | `da10df49ddff78b2b7c490ed7e714945a0187eb3:docs/research/2026-10-26-memory-extensions/REPORT.md`, copied verbatim to `research/REPORT.md` in this directory |
| AGENTS.md | blob `0cdea9371fb4a0a870db42ae216e2b9f88fef007` (39 lines) |

## Runtime
Ubuntu 22.04.5 (Linux 6.8 x86_64), Node v22.23.4 via nvm (`site/package.json` engines >=22.13), npm 10.9.9, Python 3.10.12. `npm run install:ci` completed (1506 packages). Node 22 `node:sqlite` is SQLite 3.53.4 with FTS5 (unicode61, remove_diacritics 2) available, used only for test-only databases.

Credentials: no `OPENAI_API_KEY` (or any provider variable) present in the VM environment, Devin secret store, or `.dev.vars*`/`.env*` files. No model call has been made. Live phase is blocked until the key is securely configured.

## Baseline file blobs (git blob SHA-1 at base)
| Path | Blob | Role |
|---|---|---|
| site/db/schema.ts | 483c2247 | `records(id,owner,kind,data,created_at,updated_at)`, `keys`, `telegram_updates` |
| site/drizzle/0000..0002_*.sql, meta/ | 09c64232, 10ff06af, 67d42983, f94d7252 | migrations; 0002 adds the partial message/conversation index |
| site/lib/oron/store.ts (59 lines) | ed7f2005 | `list()` clamps LIMIT to 200; `get(owner,kind,id)`; R2 captures |
| site/lib/oron/agent.ts | 5d0abe19 | `ask()`; workspace read at ~line 956 (`list(owner,'memory',200)`, wiki 50, chat search 8+4) |
| site/lib/oron/knowledge.ts (451) | 6059f9ac | `CHAT_CONTEXT_LIMITS` (memories 8x1500), `rankKnowledgeRecords`, `scopeKnowledgeContext`, `isSourceEligible` |
| site/lib/oron/memory-select.ts (27) | c7f956ea | semantic selector: 40 candidates x 160 chars, max 4 picks, fail closed |
| site/lib/oron/auto-memory.ts (284) | f43eacc4 | `filterEligibleAutoMemories` (anchor quote/url/hash recheck) |
| site/lib/oron/retrieval.ts (99) | 179841a6 | source metadata (200), eligibility, generation/revision rehydration |
| site/lib/oron/evidence-anchor-sql.ts | e05967e5 | provenance SQL for message/source-document anchors |
| site/lib/oron/forget.ts (126) | 9d0023a3 | tombstones, closure, fences before delete, dependent purge |
| site/lib/oron/conversations.ts (430) | 0bac55c1 | `search()`: instr/LIKE over messages, LIMIT 200 then in-memory score |
| site/lib/oron/router.ts (28) | 2627c7d8 | `planRoute` fast/standard/reasoning, output budgets 1600/2500/4000 |
| site/lib/oron/turn-router.ts (131) | a0f4c4f2 | model-first tool choice (fast model, 10 typed tools) |
| site/lib/oron/synthetic-qa.ts | dd081db2 | `isSyntheticQaRecord` exclusion |
| site/lib/oron/task-evaluations.ts | 9331fb63 | exact-check evaluator (`TaskEvaluationCase.expected`) |
| site/tests/memory-bench/harness.ts (221) | 6d9e20d5 | in-memory D1 world, ablation classifier, stub/live model, budget, bootstrap |
| site/tests/memory-bench/scenarios.ts (105) | 9e0c08b6 | prior paired scenarios (the 64-case suite, generated from templates) |
| site/tests/memory-benchmark-suite.test.ts | b9051b61 | `npm run bench:memory` runner (ORON_LIVE_BENCH, splits, checkpoint/resume) |
| site/tests/forget-races.test.ts | e350be07 | 6 race tests with snapshot/fence interleave hooks |
| site/package.json / package-lock.json | 8c555838 / 97430acd | scripts: test:backend, test:evaluations, bench:memory/formation/injection, lint |

## v140 behaviour that the pilots measure against
1. Memory candidates = 200 most recently updated `memory` rows per owner, filtered (synthetic, scope, eligibility), then in-memory tf-idf rank (limit 16, threshold 0.25). Memories older than the 200th update are unreachable regardless of relevance.
2. Semantic fallback only on lexical miss, over the first 40 of those candidates with 160-char excerpts, max 4 picks.
3. Prior-chat recall: OR of `instr(lower(content), term)` over messages, 200 newest matching rows, in-memory score, limit 8 (+4 same-chat).
4. Routing: model-first turn router picks the tool; `planRoute` picks fast vs standard by text cues (multi-step, calculation), reasoning only by explicit opt-in.
5. Forgetting: fences and tombstones before deletion; guarded append rejects writes referencing fenced or re-revised memories.

Production models/pricing (gpt-6-luna fast, gpt-6-sol standard, reasoning opt-in; `OPENAI_CHAT_SERVICE_TIER`, `OPENAI_MAX_OUTPUT_COST_USD`) are not changed by any pilot.

## Baseline suites (to be re-run unchanged on this branch before and after the pilots)
`npm run test:backend` (full node:test suite), `npm run test:evaluations`, `npm run bench:memory` (stub mode; 64-case suite), `npx tsc --noEmit`, `npm run lint`, `npm run build`. Results will be recorded in `VERIFICATION.md` with exit codes and counts; none have been run yet on this branch.


## Credential update (2026-10-26, name/boolean only)
- `OPENAI_API_KEY`: present in the Devin secret store as `secret:personal:OPENAI_API_KEY` (not auto-injected into shells; bound by reference only when the live phase is approved). Value never read, printed or used; no model call made.
