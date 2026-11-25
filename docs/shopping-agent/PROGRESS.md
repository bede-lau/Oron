# Shopping agent: progress

Branch `codex/oron-shopping-agent`, base origin/main 12f27600859bbb4ed6754110e1745446553df74e (remote and branch verified before the first edit).
Checkpoints are written in the same command as the edit they describe.

## Log

- Probe (read-only, this VM, 2026-11-25): Amazon UK answers a direct server read with an empty 202 but loads search results in real Chromium; Temu redirects anonymous search and item pages to its sign-in page in Chromium, while a direct read of an item page returns title/OG data with no price; Dunelm serves search and JSON-LD product data to both.
- Edit: `site/browser-companion/shopping.mjs` (+ `.d.mts`): merchant profiles (Amazon UK, Temu) and the one read-only page capture shared by companion and server.
- Edit: `site/lib/oron/shopping.ts`: request parsing, capture interpretation (payable price kept apart from instalments, crossed-out prices and delivery thresholds), suitability, ranking, HTML-to-capture reader.
- Edit: `site/lib/oron/shop-fixture.ts`: simulated merchant (standard, Amazon-style, Temu-style skins) with search, variants, basket, checkout, test order receipt and failure scenarios.
- Edit: `site/lib/oron/shopping-store.ts`: sessions (compare-and-swap), discovery (store search, then domain-scoped public search, then paired-browser queue), product reads, recheck, approved add-to-basket, basket readback, simulated receipt check.
- Edit: shopping-store/shopping type fix and exported `isProductUrl` for public-search link filtering.
- Edit: `site/tests/shopping-harness.mjs`: in-memory D1 plus three in-process simulated shops (Test Shop, Amazonia, Temuu) and an intercepted public search.
- Edit: shopping.ts / shopping-store.ts / shop-fixture.ts: per-option offers read from published option addresses; a server refusal (202/403/429) is reported as "refused", separate from a challenge.
- Smoke (node, in-process): `start` over the three simulated shops returns grounded offers, unpriced Temu-style items and queued paired-browser reads.

## Design notes for whoever continues

- Layers: `browser-companion/shopping.mjs` (capture + profiles) -> `lib/oron/shopping.ts` (pure) -> `lib/oron/shopping-store.ts` (sessions, tasks, checkout) -> `lib/oron/shop-fixture.ts` (simulated shops).
- Still to write: `lib/oron/shopping-api.ts` (owner routes `/api/shopping/*`, device actions `shop-next`, `shop-report`, `shop-read` hooked into `browserApi.deviceRequest`, in-app `/shop-fixture` route, default publicSearch via `researchWeb` with `site:host`), chat hook in `agent.ts ask()`, companion loop in `background.js` + popup buttons + optional per-store host permission, Shopping page in `oron-app.tsx`, backend tests, Chromium e2e, live smoke script, README/docs, checks, PR.
- Owner approved nothing paid yet: the live public-search call needs his yes for OPENAI_API_KEY (asked, unanswered).
- Edit: `site/lib/oron/shopping-api.ts` (owner + device routes, in-app test shop, domain-scoped public search via researchWeb, chat reply text); `networkRead` exported from shopping-store; per-option availability fix in shopping.ts. NOT yet wired into route.ts / browser-api.ts / agent.ts.
- Edit: wired `/api/shopping/*` in route.ts, `shop-*` device actions in browser-api.ts (larger body limit for page readings), and the owner-only `/shop-fixture` routes. ShoppingError still needs mapping in route.ts error handler; ownerUser signature in the fixture route still to verify.
- Edit: route.ts maps ShoppingError to its HTTP status.
- Edit: shop-fixture route uses the owner's userId (verify it matches the owner key used by /api routes).
- State check: `npx tsc --noEmit -p .` clean after the route wiring (owner key = `user.userId`, confirmed against route.ts line 177).
- Next, in order: (1) chat hook in `agent.ts ask()` beside the `appStoreComparisonLinks` block, using `shoppingApi(db(),origin).store.start` + `shoppingReply`; (2) companion `background.js` messages `shop-run` (loop: shop-next -> open tab -> captureShopPage -> shop-report -> optional add_to_cart click -> basket capture with phase 'post') and `shop-read` (active tab), popup buttons, `optional_host_permissions`; (3) Shopping page in `oron-app.tsx`; (4) tests `tests/shopping*.test.ts` using `tests/shopping-harness.mjs`, Chromium e2e modelled on `tests/browser-companion.e2e.mjs`; (5) live smoke script for Amazon UK, Temu (user's example URL), Dunelm; (6) checks, commit, push, PR.
- Edit: chat hook in `agent.ts ask()` (reason `shopping_search`) placed before the App Store comparison block. Needs tsc check: `db`/`runtime` imports and whether `reply` accepts a plain string.
- Edit: `shoppingReply` now returns a structured AssistantReply (summary, sections, real product links as sources).
- Edit: companion shopping loop (`shop-run`, `shop-read`) in background.js, popup buttons, optional per-store host access, manifest 0.1.3, shopping.mjs packaged and ZIP rebuilt. README section still to write.
- Edit (review of e853b42): shopping.ts: storeless requests default to Amazon UK + Temu behind a stricter gate; explicit currency honoured (`currencySource`), never converted; budget enforced on delivered total; `landedCost` (delivery + tax unknowns); ranking by delivered total / delivered per-unit; `winner` verified|provisional|unknown_total with caveats; Offer.tax and Offer.itemId. Fixture: prefer-const fix, `cartHide` scenario. Amazon basket variant selector. Store/API/reply not yet updated to the new Ranking shape.
- Edit (review): shopping-store.ts fail-closed `verifyCart` (item id or unambiguous title+option match; missing price/quantity/option => `cart_unverified`), coverage gaps feed the ranking, receipt only after a confirmed basket; shopping-api.ts reply uses `winner`; agent.ts completion uses `winner`.
- Edit (privacy review): `captureShopPage` returns only origin+path+blocker on sign-in/payment/verification pages and a lines-only projection on baskets; `normalizeCapture` enforces the same server-side. Sentinel regression still to add (unit on normalizeCapture + Chromium on captureShopPage).
- Edit: lint cleanup in shopping-store.ts.
- Edit: removed unused `priceLike`; ZIP rebuilt. Checkpoint commit follows (companion loop, review fixes, privacy projection). Still missing: Shopping page UI, all tests, live smoke, README.
- Edit: `tests/shopping.test.ts` (parsing, equivalents, storeless default, non-towel example, currency, budget on delivered total, ranking/winner, per-unit landed, price separation, privacy sentinel) and harness companion stand-in.
- Review items received after f8e31ad, NOT yet done: (a) structured-intent path via existing model routing for descriptive/negated requests ("a towel for the gym that dries quickly, no cotton"), offline fallback kept, matching against title AND details with evidence, unknown when insufficient, excluded materials; non-towel descriptive integration case. (b) `landedCost`: remove "threshold met => free" inference; "from £x" delivery is a lower bound (unknown total); delivery currency different from price currency => unknown.
- Test run state: `tests/shopping.test.ts` has 2 failing assertions to fix (generic limitation wording regex; a ranking test reading `ranked[1]` where only one row ranks).
- CI run 45646036510 on f8e31ad: 3 backend failures. C-09 and conversation-turns history admission are caused by the storeless default hijacking non-shopping chat (fix: stricter storeless gate, in progress). calendar-title-phrase-regression: to verify on final head. Main moved to c03a379 (#33): merge needed before final checks.
- Edit: shopping.ts structured intent (features/exclude/ignored, `INTENT_SCHEMA`, `applyIntent`, `mention` evidence quotes), strict storeless gate (`LEAD`, `OTHER_WORK`), delivery `from` state, no threshold=>free inference, delivery-currency mismatch => unknown, `Offer.details`. NOT yet: model call wiring in store/api, tests updated.
- Edit: model wiring (`shopping_intent` role, `deps.intent`, `describedIntent` in shopping-api, `assume` for the Shopping page), reply notes ignored words; tests for delivery/from/currency, described+negated, applyIntent bounds.
- Edit: findMaterial ignores negated mentions; accessory list extended; shopping.test.ts passing; typecheck clean. Next: merge origin/main c03a379, rerun the 3 CI failures, then store/E2E tests, UI, live.
- Merged origin/main c03a379. The 3 CI failures (calendar title, C-09, history admission) pass locally on the merged head (76/76 in those files); regression added for those messages in shopping.test.ts.
