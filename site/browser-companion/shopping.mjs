// Shared by the companion worker and the Oron server: merchant profiles and the one read-only page capture.
// A capture is raw page evidence (text the page shows, its structured product data, its options). The server
// interprets it; the companion never decides prices, suitability or what to buy.

export const SHOP_LIMITS = { text: 9000, slot: 1600, links: 220, results: 40, jsonLd: 6, jsonLdChars: 40000, options: 10, optionValues: 40, cartLines: 20 };

/** Selector lists are tried in order; the first visible match wins. */
export const MERCHANTS = [
  {
    id: "amazon-uk", name: "Amazon UK", hosts: ["www.amazon.co.uk"], currency: "GBP",
    search: "https://www.amazon.co.uk/s?k={query}",
    product: "^/(?:[^/]+/)?(?:dp|gp/product)/([A-Z0-9]{10})(?:[/?]|$)", canonical: "https://www.amazon.co.uk/dp/{1}",
    cartUrl: "https://www.amazon.co.uk/gp/cart/view.html",
    slots: {
      title: ["#productTitle"],
      price: ["#corePriceDisplay_desktop_feature_div .priceToPay", "#corePrice_feature_div .a-price", "#corePrice_desktop .apexPriceToPay", "#price_inside_buybox", "#newBuyBoxPrice"],
      listPrice: ["#corePriceDisplay_desktop_feature_div .basisPrice .a-text-price", "#corePrice_desktop .a-text-price"],
      availability: ["#availability", "#outOfStock"],
      delivery: ["#mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE_LARGE", "#deliveryBlockMessage", "#delivery-message"],
      details: ["#productOverview_feature_div", "#productFactsDesktopExpander", "#feature-bullets", "#productDetails_techSpec_section_1", "#detailBullets_feature_div"],
      instalment: ["#installmentCalculator_feature_div", "#inemi_feature_div"],
      addToCart: ["#add-to-cart-button"],
    },
    results: { card: 'div[data-component-type="s-search-result"][data-asin]', link: 'a[href*="/dp/"]', title: "h2", price: ".a-price" },
    variants: { group: "#twister .a-row[id^='variation_'], #twister-plus-inline-twister .inline-twister-row", name: "label, .a-form-label, .inline-twister-dim-title", value: "li", selected: ".swatchSelect, .a-button-selected", unavailable: ".swatchUnavailable, .a-button-unavailable", urlAttr: "data-dp-url" },
    cart: { line: "div.sc-list-item[data-asin]", title: ".sc-product-title", price: ".sc-product-price, .apex-price-to-pay-value", quantity: "[data-a-selector='value'], .sc-quantity-textfield, select[name='quantity']", variant: ".sc-product-variation", total: "#sc-subtotal-amount-activecart" },
  },
  {
    id: "temu", name: "Temu", hosts: ["www.temu.com"], currency: "GBP",
    search: "https://www.temu.com/uk/search_result.html?search_key={query}",
    product: "^/(?:uk/)?[^/]*-g-(\\d{6,})\\.html$", canonical: "",
    cartUrl: "https://www.temu.com/uk/cart.html",
    slots: { title: ["h1", "[class*='goodsName']"], price: ["[aria-label*='price' i][class*='Price']", "[class*='goodsPrice']", "[class*='curPrice']"], listPrice: ["[class*='linePrice']", "[class*='marketPrice']"], availability: ["[class*='soldOut']", "[class*='stock']"], delivery: ["[class*='shipping' i]", "[class*='delivery' i]"], details: ["[class*='goodsDetail']", "[class*='productDetail']"], instalment: ["[class*='installment' i]", "[class*='klarna' i]"], addToCart: ["[aria-label='Add to cart']", "[class*='addCart']"] },
    results: { card: "a[href*='-g-'][href$='.html']", link: "", title: "h3", price: "[data-type='price']" },
    // Official category pages a public index lists. A signed-out browser is shown their cards; item pages still ask for a sign-in.
    catalog: [
      { terms: ["bath", "towel"], url: "https://www.temu.com/uk/bath-towels-5020278843730-s.html" },
      { terms: ["cotton", "towel"], url: "https://www.temu.com/uk/towels-cotton-5020004748212-s.html" },
    ],
  },
];

export const merchantForHost = host => MERCHANTS.find(merchant => merchant.hosts.includes(host)) || null;

/**
 * Self-contained page function (runs through chrome.scripting.executeScript, or in a Playwright page).
 * Read-only: no events, no clicks, no writes. Returns { error } instead of throwing.
 */
export const captureShopPage = (profile, limits) => {
  try {
    const clean = value => (value || "").replace(/[\u200b-\u200f\ufeff]/g, "").replace(/\s+/g, " ").trim();
    const visible = node => { if (!(node instanceof Element)) return false; const style = getComputedStyle(node), rect = node.getBoundingClientRect(); return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0; };
    const first = selectors => { for (const selector of selectors || []) { try { const node = [...document.querySelectorAll(selector)].find(visible); if (node) return node; } catch { /* a bad selector never breaks the read */ } } return null; };
    const slotText = selectors => { const node = first(selectors); return node ? clean(node.innerText).slice(0, limits.slot) : ""; };
    const slots = {}; for (const [name, selectors] of Object.entries(profile?.slots || {})) if (name !== "addToCart") slots[name] = slotText(selectors);
    const meta = {};
    for (const node of document.querySelectorAll("meta[property], meta[name], meta[itemprop]")) {
      const key = (node.getAttribute("property") || node.getAttribute("name") || node.getAttribute("itemprop") || "").toLowerCase();
      if (/^(og:|product:|twitter:title|description$|price|pricecurrency|availability)/.test(key) && !(key in meta)) meta[key] = clean(node.getAttribute("content")).slice(0, 600);
    }
    // Structured price parts the page itself marks up. Crossed-out prices are reported separately, never as the price.
    const struck = node => !!node.closest("del, s, strike") || /line-through/.test(getComputedStyle(node).textDecorationLine || "");
    const microdata = [...document.querySelectorAll("[itemprop='price'], [itemprop='priceCurrency'], [itemprop='availability'], [itemprop='name']")].slice(0, 40)
      .map(node => ({ prop: node.getAttribute("itemprop"), value: clean(node.getAttribute("content") || node.getAttribute("href") || node.innerText).slice(0, 200), struck: struck(node) }));
    const struckPrices = [...document.querySelectorAll("del, s, strike, [class*='was-price' i], [class*='strike' i], [class*='rrp' i]")].filter(visible).map(node => clean(node.innerText)).filter(text => text && text.length < 60).slice(0, 8);
    const jsonLd = []; let ldChars = 0;
    for (const node of document.querySelectorAll('script[type="application/ld+json"]')) { const text = node.textContent || ""; if (jsonLd.length >= limits.jsonLd || ldChars + text.length > limits.jsonLdChars) continue; if (/"@type"\s*:\s*\[?\s*"(?:Product|ProductGroup|ItemList|WebSite|Offer|Order)"/.test(text)) { jsonLd.push(text); ldChars += text.length; } }
    const absolute = href => { try { const url = new URL(href, location.href); url.hash = ""; return /^https?:$/.test(url.protocol) ? url.href : ""; } catch { return ""; } };
    const results = [];
    if (profile?.results?.card) {
      for (const card of document.querySelectorAll(profile.results.card)) {
        if (results.length >= limits.results || !visible(card)) continue;
        const link = profile.results.link ? card.querySelector(profile.results.link) : card;
        const url = absolute(link?.getAttribute("href") || ""); if (!url) continue;
        const title = clean((profile.results.title ? card.querySelector(profile.results.title) : card)?.innerText).slice(0, 300);
        const priceNode = profile.results.price ? card.querySelector(profile.results.price) : null;
        results.push({ url, title, priceText: clean(priceNode?.innerText).slice(0, 40), sponsored: /\bsponsored\b/i.test(clean(card.innerText).slice(0, 400)) });
      }
    }
    const seen = new Set(), links = [];
    for (const anchor of document.querySelectorAll("main a[href], [role='main'] a[href], a[href]")) {
      if (links.length >= limits.links) break;
      const url = absolute(anchor.getAttribute("href") || ""), text = clean(anchor.innerText || anchor.getAttribute("aria-label") || anchor.getAttribute("title")).slice(0, 220);
      if (!url || !text || text.length < 8 || seen.has(url) || new URL(url).host !== location.host || !visible(anchor)) continue;
      seen.add(url);
      const card = anchor.closest("li, article, [class*='product' i], [class*='card' i]");
      const near = card ? clean(card.innerText).slice(0, 400) : "";
      links.push({ url, text, priceText: (near.match(/(?:[£$€]|GBP|USD|EUR)\s?\d[\d,]*(?:\.\d{1,2})?/) || [""])[0] });
    }
    // Options the page offers: native selects and radio groups, plus the merchant's own variant rows.
    const options = [];
    const labelFor = node => clean(node.labels?.[0]?.innerText || node.getAttribute("aria-label") || node.name || node.id).slice(0, 80);
    for (const select of document.querySelectorAll("select")) {
      if (options.length >= limits.options || !visible(select) || select.disabled || /quantity|qty|country|currency|language|sort|search|department/i.test(`${select.name} ${select.id} ${labelFor(select)}`) || select.closest("header, nav, footer, [role='search'], [role='banner'], [role='navigation']")) continue;
      options.push({ name: labelFor(select) || "Option", kind: "select", control: select.name || select.id || "", values: [...select.options].filter(option => option.value !== "").slice(0, limits.optionValues).map(option => ({ label: clean(option.text).slice(0, 120), value: option.value, selected: option.selected, available: !option.disabled })) });
    }
    const radios = {};
    for (const radio of document.querySelectorAll("input[type='radio'][name]")) { if (!visible(radio) && !visible(radio.labels?.[0])) continue; if (/payment|delivery|shipping|card/i.test(radio.name)) continue; (radios[radio.name] ||= []).push(radio); }
    for (const [name, group] of Object.entries(radios)) {
      if (options.length >= limits.options) break;
      const legend = clean(group[0].closest("fieldset")?.querySelector("legend")?.innerText) || name;
      options.push({ name: legend.slice(0, 80), kind: "radio", control: name, values: group.slice(0, limits.optionValues).map(radio => ({ label: clean(radio.labels?.[0]?.innerText || radio.value).slice(0, 120), value: radio.value, selected: radio.checked, available: !radio.disabled })) });
    }
    if (profile?.variants) {
      for (const row of document.querySelectorAll(profile.variants.group)) {
        if (options.length >= limits.options || !visible(row)) continue;
        const name = clean(row.querySelector(profile.variants.name)?.innerText).replace(/:.*$/, "").slice(0, 80);
        const values = [...row.querySelectorAll(profile.variants.value)].filter(visible).slice(0, limits.optionValues).map(item => ({ label: clean(item.getAttribute("title") || item.querySelector("img")?.getAttribute("alt") || item.innerText).replace(/^Click to select /i, "").slice(0, 120), value: "", url: absolute(item.getAttribute(profile.variants.urlAttr) || ""), selected: item.matches(profile.variants.selected) || !!item.querySelector(profile.variants.selected), available: !(item.matches(profile.variants.unavailable) || item.querySelector(profile.variants.unavailable)) })).filter(value => value.label);
        if (name && values.length) options.push({ name, kind: "link", control: "", values });
      }
    }
    const cart = [];
    if (profile?.cart) for (const line of document.querySelectorAll(profile.cart.line)) {
      if (cart.length >= limits.cartLines || !visible(line)) continue;
      const quantity = line.querySelector(profile.cart.quantity);
      // A store can print a line's title twice (a full and a shortened copy) and keep its price only in an attribute.
      let title = clean(line.querySelector(profile.cart.title)?.innerText); const half = title.slice(0, (title.length - 1) / 2);
      if (half && (title === `${half} ${half}` || title === half + half)) title = half;
      const priceNode = line.querySelector(profile.cart.price), dataPrice = line.getAttribute("data-price") || "";
      const priceText = clean(priceNode?.innerText || priceNode?.textContent) || (/^\d+(?:\.\d+)?$/.test(dataPrice) ? `${(clean(line.innerText).match(/[£$€]|\b(?:GBP|USD|EUR)\b/) || [""])[0]}${dataPrice}` : "");
      cart.push({ title: title.slice(0, 300), priceText: priceText.slice(0, 40), quantity: clean(quantity?.value || quantity?.innerText).slice(0, 6), variant: clean(line.querySelector(profile.cart.variant || ".__none")?.innerText).slice(0, 160), ref: line.getAttribute("data-asin") || line.getAttribute("data-sku") || "" });
    }
    const controls = [...document.querySelectorAll("input, select, textarea")].filter(node => node.type !== "hidden" && visible(node));
    const body = clean(document.body?.innerText || "");
    const blockers = [];
    if (document.querySelector('form[action*="validateCaptcha" i], #captchacharacters, #px-captcha, iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[src*="challenges.cloudflare.com"], iframe[src*="captcha-delivery"], .g-recaptcha, .h-captcha, .cf-turnstile, [data-oron-challenge="captcha"]') || /^(?:robot check|just a moment|attention required|access denied|are you a robot|security verification)/i.test(document.title) || /enter the characters you see below|verify (?:that )?you are (?:a )?human|unusual traffic|press and hold|slide to (?:verify|complete)|click the button below to continue shopping/i.test(body.slice(0, 1500))) blockers.push("challenge");
    if (controls.some(node => node.type === "password") || /^\/(?:login|signin|sign-in|ap\/signin|account\/login)\b/i.test(location.pathname) || /^\/login\.html$/i.test(location.pathname)) blockers.push("login");
    if (controls.some(node => /^cc-/.test(node.getAttribute("autocomplete") || "") || /card.?number|\bcvc\b|\bcvv\b|security.?code/i.test(`${node.name} ${node.id} ${node.getAttribute("aria-label") || ""}`)) || document.querySelector('iframe[src*="js.stripe.com"], iframe[src*="adyen"], iframe[src*="braintree"], iframe[src*="paypal.com"]')) blockers.push("payment");
    // Privacy: a sign-in, payment or verification page sends nothing but where it is and why Oron stopped.
    // A basket sends its lines and total only. Neither sends page text, metadata, links, query strings or controls.
    const bare = { url: location.origin + location.pathname, title: "", h1: "", canonical: "", slots: {}, hasAddToCart: false, meta: {}, microdata: [], struckPrices: [], jsonLd: [], text: "", results: [], links: [], options: [], cart: [], cartTotal: "", order: null, blockers, capturedAt: Date.now() };
    if (blockers.length) return bare;
    const cartTotal = profile?.cart?.total ? clean(document.querySelector(profile.cart.total)?.innerText).slice(0, 60) : "";
    if (cart.length || /\/(?:cart|basket|bag)(?:[/.]|$)/i.test(location.pathname)) return { ...bare, cart, cartTotal };
    const main = document.querySelector("main, [role='main'], #dp, #ppd") || document.body;
    return {
      url: location.href, title: clean(document.title).slice(0, 300), h1: clean(document.querySelector("h1")?.innerText).slice(0, 300),
      canonical: absolute(document.querySelector('link[rel="canonical"]')?.getAttribute("href") || ""),
      slots, hasAddToCart: !!first(profile?.slots?.addToCart), meta, microdata, struckPrices, jsonLd,
      text: clean(main?.innerText || "").slice(0, limits.text), results, links, options, cart,
      cartTotal,
      order: (() => { const node = document.querySelector("[data-oron-order-id]"); return node ? { id: node.getAttribute("data-oron-order-id") || "", status: node.getAttribute("data-oron-order-status") || "", total: clean(node.getAttribute("data-oron-order-total")) } : null; })(),
      blockers, capturedAt: Date.now(),
    };
  } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
};
