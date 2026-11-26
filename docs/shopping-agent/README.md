# Oron shopping agent

Describe a product in chat ("find cheap cotton bath towels on Temu or Amazon") or in the Shopping page. Oron searches the stores, opens candidate product pages, compares the ones that fit, and can put the one you choose in the store's basket. You pay in the store's own checkout.

## How it works

1. **Request.** `parseShoppingRequest` turns the message into a product, requirements, exclusions, pack, size, colour, budget, currency and stores. Descriptive or negated wording goes through one bounded structured call on Oron's existing model routing (`shopping_intent`); output that is off-schema is dropped whole and the offline parser is used. No store named means Amazon UK and Temu.
2. **Discovery.** Per store: the store's own search, read by the server where the store allows it, otherwise queued for the paired browser. Where a store's search is closed (Temu), domain-scoped public web search returns item links when it is configured. You can paste any product link.
3. **Product evidence.** Every candidate is opened as a product page. Price, currency, availability, pack, size, material, options, delivery and item ID are read from structured data first, then the page. Each requirement is matched to a quote from the title or details: `suitable`, `unsuitable` or `unverified`. The model never decides suitability.
4. **Ranking.** Like for like only: same currency, known delivery, known tax. "Cheapest verified" is claimed only when every inspected candidate was resolved; otherwise the answer says "cheapest with a known delivered total so far" and lists what is unconfirmed.
5. **Buying.** Select an offer and Oron re-reads the page and shows the rechecked price and option. On Amazon UK and the simulated shop it waits for "Add to basket", makes one click in your browser, then reads the basket back and compares item, option, quantity and price; any difference, or anything unreadable, stops with an explicit state. On every other store it hands you the product page to add it yourself. Payment is always yours.

Inspired by WebShop's instruction, search, item, options, buy sequence and browser-use's observe, act loop; implemented on Oron's existing browser companion.

## What is kept apart from the payable price

Instalment amounts, crossed-out or reference prices, and minimum-order shipping thresholds are never the price. "Delivery from" is a lower bound. Delivery in another currency, or unstated, is unknown. A budget applies to the delivered total.

## Stores and limits

| Store | Discovery | Product pages | Basket |
|---|---|---|---|
| Amazon UK | Server search read | Paired browser only (server read is refused) | One approved add in the paired browser, then basket readback |
| Temu | Paired browser reads catalogue leads (listing prices, not confirmed matches) from up to two built-in public catalogue pages (towels only); on-site search needs sign-in; public web search when a key is configured; pasted links | Server read gives title, no price; item pages ask a signed-out browser to sign in, so a price is confirmed only from an item page you open yourself | You add it yourself |
| Dunelm | Server search read | Server read | You add it yourself |
| IKEA UK | Same path as Dunelm, not exercised in the live smoke | | You add it yourself |
| Any other public store | Public web search when a key is configured, or a pasted link | Server read of pages that publish standard Product data | You add it yourself |
| Oron Test Shop (simulated, owner only) | Own search | Server and paired browser | Approved add, basket readback, test order and receipt, no charge |

Only Amazon UK (and the simulated shop) take an automatic add after approval (`canAddToCart`). For every other store Oron rechecks the price and hands you the product page. The Amazon add path is tested against a local Amazon-shaped fixture and was run on the real site once per fresh disposable guest basket (see the live guest basket smoke below).

Generic stores: any real public host name over https is accepted, whatever its suffix, and is read at exactly the address given. Oron never adds or guesses `www`; it only follows a redirect the store itself makes between its bare and `www` name. A product is recognised by its Product data, so a slug-only address works. Addresses with a port, credentials, an IP, or a private or reserved name are refused.

Oron never signs in, enters payment details, answers a verification page or places an order. When a store shows one of those, the search records it and keeps the shortlist to what was actually read.

## Live read-only outcomes (25 November 2026, this VM, anonymous Chromium, packaged companion)

Request: "cheap 100% cotton bath towels on Amazon, Temu and Dunelm". Full record: [evidence/live-2026-11-25.json](evidence/live-2026-11-25.json). No basket or checkout request was sent to any store.

- **Amazon UK: partly working here.** Search read by the server (40 links). 4 product pages read in the browser, but Amazon showed this anonymous session USD prices (probably because of where the VM is) ($7.12 to $17.50) with no delivery cost. They are shown as unverified ("priced in USD, which is not compared with GBP") and not ranked.
- **Temu: blocked.** Search and the example product page both redirected to Temu's sign-in. The server read of the example page gave a title but no payable price. Outcome recorded: "Temu asked for a sign-in. Oron never signs in for you". The public web search fallback did not run: no search key is configured in this VM, so Oron reported "Public web search is not configured, so no items could be found that way". That path is covered only by tests with a stubbed search.
- **Dunelm: working.** Server reads only. Ultra Soft 100% Cotton 2 Piece Towel Bale, £16.00 + £3.95 delivery = £19.95, in stock, suitable.
- **Answer given:** "Cheapest with a known delivered total so far", not a verified cheapest, because 5 listings could not be confirmed either way.

## Temu: leads, listing prices and confirmed offers (26 November 2026, signed-out Chromium, packaged companion)

Request: "cheap cotton bath towels on Temu" plus the indexed example link. Full record: [evidence/live-temu-catalog-2026-11-26.json](evidence/live-temu-catalog-2026-11-26.json). No basket, checkout or sign-in request was made.

What ordinary signed-out navigation did in three fresh profiles:

- **Category pages** (`/uk/bath-towels-5020278843730-s.html`, `/uk/towels-cotton-5020004748212-s.html`): a plain fetch returns 200 with no item links. In Chromium the very first visit of a new profile went to `login.html` every time; the next visit loaded Temu's own listing page (`bmw.html?...search_key=bath towels`) with 95 to 130 item cards, each with a title and a GBP price.
- **Item pages** (indexed items 603763599330734 and 603675015660628, and a card opened from the listing): always redirected to `login.html`. A plain fetch gives the title and no price.

Oron therefore keeps three separate things:

| Kind | Where it comes from | What Oron claims |
|---|---|---|
| Indexed lead | A pasted or publicly indexed item link, read by the server | Title only, "no payable price was readable", unverified |
| Catalogue lead | The store's own result card on a public catalogue page, read in your paired browser (`priceSource: catalog_card`) | Title and listing price in GBP, shown and sortable by price. Always "Catalogue lead, suitability not confirmed" with stock and delivery unknown. Never a match, never in the confirmed shortlist, never a cheapest |
| Confirmed offer | The item page, opened by you (signed in by you if Temu asks) and read with "Read this shop page" | Price, options and delivery as that page shows them |

Live result through the app and companion (rerun after the lead semantics below): 12 leads read from the bath towels catalogue page after one retry past the first sign-in redirect, £6.11 to £15.43. Every one is "Catalogue lead, suitability not confirmed", none is a match. The page and the answer said: "No confirmed match yet. Lowest catalogue listing price of 12 Temu lead(s): £6.11 for 2x Large Bath Sheets Towel 100% Egyptian Cotton Bathroom Jumbo Towels Super Soft -500GSM F. Options, stock, delivery and purchase price are pending an item-page recheck". The indexed example link was not confirmed either: its server read gave no usable product this time (an earlier run the same day gave a title with no price, and its browser read stopped at "Temu asked for a sign-in. Oron never signs in for you"). The listings Temu shows differ from visit to visit. No confirmed Temu offer was produced, because that needs an item page, which needs a sign-in only you can do.

A separate browser (not this VM) was shown Temu's security verification on the bath towels address. Oron treats that as a halt: the page is not reopened and nothing is read from it (regression in `tests/shopping-flow.test.ts`).

Material wording: "cotton feel", "cotton-like", "feels like cotton" or "faux cotton" alone is not evidence of the material on any store. Such a listing is "not confirmed" unless the page also states a composition (for example "100% cotton").

Limits:

- Only two catalogue pages are built in, both for towels (requests containing "bath towel" or "cotton towel"). Other products fall back to the on-site search (sign-in) or public web search (not configured here).
- A catalogue page is opened at most twice (one retry after a sign-in redirect). A second sign-in, or any verification page, ends it.
- At most 12 listings per store; the second catalogue page added nothing in the live run because the first filled that limit.
- Only the price element inside the store's own result card is read; a price near a loose link is never used, "Was" prices are ignored, and a card priced as instalments or with no price becomes an unread listing.
- A card title is not evidence of delivery or stock ("free shipping" in a title stays unknown delivery).
- Choosing a catalogue listing rechecks its item page, which stops at the sign-in and hands the page to you.

## Tests

- `tests/shopping.test.ts`, `tests/shopping-flow.test.ts`: parsing, equivalents, ranking, currency, delivery, privacy sentinel, store and companion protocol with in-memory D1, owner isolation, retries, stale revisions, generic stores.
- `tests/shopping.e2e.mjs`: real Chromium, the real extension, the local app and local D1 against the simulated shop: chat message to shopping search, Shopping page, recheck, approval, one add, basket readback, payment-page privacy, test order and receipt, basket mismatch, challenge stop. `ORON_E2E_PACKAGED=1` loads the served ZIP instead of the source folder.
- `tests/shopping-live.e2e.mjs`: the read-only live smoke (`ORON_LIVE_SHOPPING=1`).

Run the browser tests with `ORON_PLAYWRIGHT_MODULE=<path to playwright>` against `npm run dev` with `SITE_OWNER_PRIVATE=true` in `.dev.vars` and `drizzle/*.sql` applied to the local D1.

## Basket price differs from the approved price

When the basket holds exactly the approved item, chosen option and quantity in the same currency and only the price differs, Oron stops (`cart_mismatch`), states the item and both amounts, and offers one explicit approval of the price the basket showed (`priceReview`, `POST /api/shopping/approve-basket-price`). Approving queues a basket read only, never another add. The basket is verified (`in_cart`) only if that re-read shows the same item, option, quantity, currency and the newly approved price. It stays blocked, with no offer, for any other mismatch, an unreadable or ambiguous basket, a basket price over the request's limit, a basket reading or approval older than 15 minutes, or a basket that changed again after the approval. Oron does not know why a store's basket price differs; tax added only in the basket is one possible reason and is described only as that.

## Live Amazon UK guest basket smoke, rerun on the final code (2026-11-26)

Same test, fresh signed-out profile, packaged ZIP, run on fdc8f52. The later code commits (e480def and the one after it) change only material wording and catalogue pack-size checks, not the basket path, and the live Amazon run was not repeated on them; the packaged simulated checkout was. Identical runs on 6eb8e65 and 1edea04 gave the same result, each in its own fresh profile with one add. Evidence: `evidence/live-amazon-basket-2026-11-26.json`.

- Basket before: 0 lines. Amazon showed USD.
- Chosen: Catherine Lansfield Zero Twist Cotton 70x120cm Bath Towel White (B01GV855NG), US$7.12 on the product page. No basket write before approval.
- One add request after approval (`POST /cart/add-to-cart/...`). Basket read back: same item, "Colour Name: White", quantity 1, US$8.54, so `cart_mismatch` with a price review.
- After approving US$8.54: no further add, basket re-read, `in_cart`.
- No checkout, sign-in, payment or verification page. Profile deleted.

The cause of the price difference is still not evidenced. The packaged simulated checkout (`ORON_E2E_PACKAGED=1 tests/shopping.e2e.mjs`) also passed on this code.

## Live Amazon UK guest basket smoke (2026-11-25)

Run with `ORON_LIVE_AMAZON_BASKET=1 node --test tests/shopping-live-basket.e2e.mjs`: a brand new signed-out Chromium profile, the packaged companion ZIP, the Oron app and its ordinary Shopping page. No checkout, sign-in or payment. The profile is deleted afterwards. Evidence: `evidence/live-amazon-basket-2026-11-25.json`.

Final run on the final code (verified real basket, single add):

- Guest basket before: 0 lines. Amazon displayed USD (an earlier fresh guest displayed GBP: the currency varies by session).
- Chosen: Catherine Lansfield Zero Twist Cotton 70x120cm Bath Towel White, ASIN B01GV855NG, US$7.12 on the product page, in stock. No option was chosen in Oron (the listing address is the white towel).
- Recheck reached `awaiting_approval`; the review button read "Add to basket at US$7.12". No add request before approval.
- After approval: exactly one `POST /cart/add-to-cart`. Basket read back: same ASIN and title, "Colour Name: White", quantity 1, price US$8.54. Oron stopped with `cart_mismatch` and offered "Approve the basket price of US$8.54 (was US$7.12)".
- After that approval: no further add request; the basket was read again and verified: `in_cart`, "In your Amazon UK basket at $8.54 (Colour Name: White), quantity 1". An independent read of the Amazon basket showed one line, ASIN B01GV855NG, quantity 1.
- Why the prices differ is not evidenced. 7.12 x 1.2 = 8.54 (and 5.42 against 6.50 in the GBP guest), which is consistent with 20% VAT being shown only in the basket for a guest delivering outside the UK, but Amazon's pages were not read for a statement of that.
- No checkout, sign-in or verification page was opened. Amazon did not challenge.

Earlier fresh-guest runs the same day, before the fixes below: two stopped before approval (test harness could not find the search in the Shopping page, nothing added); one added once and ended `cart_unverified` (basket price not read); two added once and ended `cart_mismatch` (GBP 5.42 against 6.50, USD 7.12 against 8.54) before price recovery existed.

Fixed while running it (each retested in a fresh guest):

- Amazon's basket keeps the line price in `.apex-price-to-pay-value` and prints the title twice; the basket read now handles both (before, it reported "the basket does not show a price").
- A paired browser asking for work rewrote every open search, so the newest search stopped being first in the Shopping page. An unchanged search is no longer saved.
- A price-only basket difference could not be resolved in Oron without risking a second add; the recovery above was added.
