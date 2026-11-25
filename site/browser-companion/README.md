# Oron Browser Companion

This unpacked Manifest V3 extension requests `activeTab` for an explicitly inspected page and one host permission: the paired Oron site. It does not request `<all_urls>`, and never captures passwords, card/payment fields, OTPs, file controls, hidden controls, frames, shadow DOM, or custom widgets.

The worker relays device API requests through an existing (or inactive newly opened) Oron-site tab. That page supplies its same-origin authenticated session; the extension does not store API keys or form values.

For development, enable Developer mode at `chrome://extensions`, choose **Load unpacked**, and select this directory. No package is installed automatically. `manifest.json` permits only the production Oron origin; the disposable Chromium E2E creates a temporary copy with exact permissions for its loopback owner fixture and routed `https://example.test` external-form fixture. That copy must never be loaded into a personal profile.

The companion only fills a claimed grant matching the active URL, navigation identity, inspection schema, exact fields, canonical value hash, and expiry. It uses native DOM setters followed by `input` and `change`, and reads each value back.

Only the inspected snapshot (control descriptors, binding, and schema hash) is kept in session storage so a normal MV3 worker restart can recover a pending review. Claimed values and fixture receipt nonces are never persisted. If a claimed action was paused when the worker restarted, the form remains blocked; the owner must explicitly reinspect and obtain a fresh approval. It never resumes or submits automatically.

Before changing fields, it installs a per-document main-world submit guard: capture-phase submit events plus native `form.submit()` and `form.requestSubmit()` are blocked. It also creates a session DNR block rule scoped to only that tab for every supported network resource type, including images and WebSockets, without an HTTP-only URL filter. The [Chrome DNR reference](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest) defines the matching semantics. The rule stays in place while values are reviewed. The sole automatic release path is a separately approved `browser.form.submit_owned` grant for exactly the paired site’s `/browser-fixture`; it removes that tab-only rule, adds the grant nonce, and triggers one native submit. External forms remain paused and are never submitted by Oron. That pause is permanent for the filled tab: the owner cannot press the page’s button there either. A fill on an external form is a locked preview. To send the form the owner uses **Open form in a fresh tab to finish yourself** (an unguarded tab where the companion fills nothing) and enters the reviewed values by hand; the Oron web review lists them copy-ready. This supported-control boundary is not a guarantee against every behavior of a hostile page or a pre-existing worker.

Run the disposable test with `node --experimental-transform-types --experimental-loader ./tests/node-loader.mjs --test tests/browser-companion.e2e.mjs`. It uses an installed `playwright` package, the bundled Codex runtime when present, or the absolute module path supplied by `ORON_PLAYWRIGHT_MODULE`.

## Read table times (read-only)

"Read table times (read-only)" reads what a venue's own booking page is already showing: the selected branch, day and party size, and the times it lists as available. It clicks nothing, fills nothing and changes nothing on the page. Oron uses the reading only when the page address, day, party size and branch match your request exactly and the reading is under ten minutes old. If you asked for a branch, the page must name that branch itself (its selected branch or its address); otherwise the branch stays unverified. A page with no times Oron can read is not treated as full unless the page says so in words.

Oron cannot book a table for you: no venue site has a verified booking driver. After the reading, finish the booking yourself on the venue's page.

## Shopping (read, and one approved basket step)

"Run Oron's shopping steps" works through the steps a shopping search in Oron is waiting on: open a store's search or product page in a background tab, read it, and report back. Access is asked for on your click and only for the stores Oron shops on (Amazon UK, Temu, Dunelm, IKEA). "Read this product page for Oron" reads the tab you opened yourself, which is the way to add a page from any other store or one behind a sign-in you completed.

The only thing it ever changes on a store is one "add to basket" click, on Amazon UK only (other stores are left for you to add), and only after you approved that exact item, option and price in Oron and the page was re-read and still matches. It then reads the basket back instead of clicking again. On a sign-in, verification or payment page it sends Oron only the page's origin, path and which kind of page it is: no text, fields, link parameters or options. From a basket it sends only the lines and total. It never signs in, pays, answers a verification page or places an order.
