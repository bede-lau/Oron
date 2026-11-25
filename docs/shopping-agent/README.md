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
| Temu | On-site search needs sign-in; public web search when a key is configured; pasted links | Server read gives title, no price; browser read needs you signed in | You add it yourself |
| Dunelm | Server search read | Server read | You add it yourself |
| IKEA UK | Same path as Dunelm, not exercised in the live smoke | | You add it yourself |
| Any other public store | Public web search when a key is configured, or a pasted link | Server read of pages that publish standard Product data | You add it yourself |
| Oron Test Shop (simulated, owner only) | Own search | Server and paired browser | Approved add, basket readback, test order and receipt, no charge |

Only Amazon UK (and the simulated shop) take an automatic add after approval (`canAddToCart`). For every other store Oron rechecks the price and hands you the product page. The Amazon add path is tested against a local Amazon-shaped fixture only; it was never run on the real site, since that would change a real basket.

Generic stores: any real public host name over https is accepted, whatever its suffix, and is read at exactly the address given. Oron never adds or guesses `www`; it only follows a redirect the store itself makes between its bare and `www` name. A product is recognised by its Product data, so a slug-only address works. Addresses with a port, credentials, an IP, or a private or reserved name are refused.

Oron never signs in, enters payment details, answers a verification page or places an order. When a store shows one of those, the search records it and keeps the shortlist to what was actually read.

## Live read-only outcomes (25 November 2026, this VM, anonymous Chromium, packaged companion)

Request: "cheap 100% cotton bath towels on Amazon, Temu and Dunelm". Full record: [evidence/live-2026-11-25.json](evidence/live-2026-11-25.json). No basket or checkout request was sent to any store.

- **Amazon UK: partly working here.** Search read by the server (40 links). 4 product pages read in the browser, but Amazon showed this anonymous session USD prices (probably because of where the VM is) ($7.12 to $17.50) with no delivery cost. They are shown as unverified ("priced in USD, which is not compared with GBP") and not ranked.
- **Temu: blocked.** Search and the example product page both redirected to Temu's sign-in. The server read of the example page gave a title but no payable price. Outcome recorded: "Temu asked for a sign-in. Oron never signs in for you". The public web search fallback did not run: no search key is configured in this VM, so Oron reported "Public web search is not configured, so no items could be found that way". That path is covered only by tests with a stubbed search.
- **Dunelm: working.** Server reads only. Ultra Soft 100% Cotton 2 Piece Towel Bale, £16.00 + £3.95 delivery = £19.95, in stock, suitable.
- **Answer given:** "Cheapest with a known delivered total so far", not a verified cheapest, because 5 listings could not be confirmed either way.

## Tests

- `tests/shopping.test.ts`, `tests/shopping-flow.test.ts`: parsing, equivalents, ranking, currency, delivery, privacy sentinel, store and companion protocol with in-memory D1, owner isolation, retries, stale revisions, generic stores.
- `tests/shopping.e2e.mjs`: real Chromium, the real extension, the local app and local D1 against the simulated shop: chat message to shopping search, Shopping page, recheck, approval, one add, basket readback, payment-page privacy, test order and receipt, basket mismatch, challenge stop. `ORON_E2E_PACKAGED=1` loads the served ZIP instead of the source folder.
- `tests/shopping-live.e2e.mjs`: the read-only live smoke (`ORON_LIVE_SHOPPING=1`).

Run the browser tests with `ORON_PLAYWRIGHT_MODULE=<path to playwright>` against `npm run dev` with `SITE_OWNER_PRIVATE=true` in `.dev.vars` and `drizzle/*.sql` applied to the local D1.

## Live Amazon UK guest basket smoke (2026-11-25)

Run with `ORON_LIVE_AMAZON_BASKET=1 node --test tests/shopping-live-basket.e2e.mjs`: a brand new signed-out Chromium profile, the packaged companion ZIP, the Oron app. One approved add, no checkout, no sign-in, no payment. The profile is deleted afterwards. Evidence: `evidence/live-amazon-basket-2026-11-25.json`.

Final run on the final code:

- Guest basket before: 0 lines. Amazon displayed USD (an earlier fresh guest displayed GBP: the currency varies by session).
- Chosen: Catherine Lansfield Zero Twist Cotton 70x120cm Bath Towel White, ASIN B01GV855NG, US$7.12 on the product page, in stock.
- Recheck reached `awaiting_approval`; the review button read "Add to basket at US$7.12". No add request before approval.
- After approval: exactly one `POST /cart/add-to-cart`. Basket read back: same ASIN and title, option "Colour Name: White", quantity 1, price US$8.54.
- Result: `cart_mismatch`, not verified. Item, option and quantity match; the price does not. Amazon showed this guest (delivering outside the UK) a product-page price without VAT and a basket price with it (7.12 x 1.2 = 8.54; in the GBP guest 5.42 against 6.50). Oron reported the difference and told the owner to check before paying, which is the intended fail-closed behaviour. A verified Amazon basket was therefore not observed.
- No checkout, sign-in or verification page was opened. Amazon did not challenge.

Fixed while running it (each retested in a fresh guest):

- Amazon's basket keeps the line price in `.apex-price-to-pay-value` and prints the title twice; the basket read now handles both (before, it reported "the basket does not show a price").
- A paired browser asking for work rewrote every open search, so the newest search stopped being first in the Shopping page. An unchanged search is no longer saved.
