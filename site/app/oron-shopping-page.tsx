"use client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Check, ExternalLink, RefreshCw, Search, ShoppingBag, X } from "lucide-react";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { ShopSessionView } from "@/lib/oron/shopping-store";
import { PageIllustration } from "./oron-ui";
import { request, formatTime, Spinner } from "./oron-shared";
import ComputerPanel from "./oron-computer-panel";

type Offer = ShopSessionView["offers"][number];
type Listing = { id: string; query: string; status: string; merchants: string[]; summary: string; checkout: string | null; updatedAt: number };
const money = (value: { amount: number; currency: string } | null) => {
  if (!value) return "Price not shown";
  // A page can show an amount with no currency; Intl rejects anything that is not a currency code.
  try { return new Intl.NumberFormat("en-GB", { style: "currency", currency: value.currency }).format(value.amount); } catch { return `${value.amount.toFixed(2)} (currency not shown)`; }
};
const post = <T,>(action: string, body: unknown) => request<T>(`/api/shopping/${action}`, { method: "POST", body: JSON.stringify(body) });
const WAITING = ["rechecking", "approved", "adding", "cart_rechecking"];
const verdictLabel = { suitable: "Matches", unsuitable: "Ruled out", unverified: "Not confirmed" } as const;
const checkoutTitle: Record<string, string> = {
  rechecking: "Rechecking the price in your browser", awaiting_approval: "Ready for your approval", changed: "Something changed", approved: "Approved, waiting for your browser",
  adding: "Adding to the basket", in_cart: "In your basket", cart_mismatch: "The basket does not match", cart_rechecking: "Reading the basket again", cart_unverified: "Basket not confirmed", manual_cart: "Add it yourself",
  blocked: "The store needs you", failed: "Stopped", ordered_test: "Test order confirmed",
};
function deliveryText(offer: Offer) {
  const { delivery } = offer, amount = delivery.amount === null ? "" : money({ amount: delivery.amount, currency: offer.price?.currency ?? "GBP" });
  if (delivery.state === "free") return "Free delivery";
  if (delivery.state === "known") return `${amount} delivery`;
  if (delivery.state === "from") return `Delivery from ${amount} (final cost unknown)`;
  if (delivery.state === "conditional") return "Delivery depends on your basket (cost unknown)";
  return "Delivery cost unknown";
}

export default function Shopping({ onError, onNotice }: { onError: (e: string) => void; onNotice: (s: string) => void }) {
  const [message, setMessage] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState("");
  const [sessions, setSessions] = useState<Listing[]>([]);
  const [view, setView] = useState<ShopSessionView | null>(null);
  const [showAll, setShowAll] = useState(false);
  const current = useRef<string | null>(null);
  const fail = useCallback((error: unknown) => onError(error instanceof Error ? error.message : "Shopping request failed"), [onError]);
  const show = useCallback((next: ShopSessionView | null) => { current.current = next?.id ?? null; setView(next); }, []);
  const refreshList = useCallback(() => request<{ sessions: Listing[] }>("/api/shopping/sessions").then((data) => setSessions(data.sessions)).catch(() => undefined), []);
  const reload = useCallback((id: string) => request<ShopSessionView>(`/api/shopping/session?id=${encodeURIComponent(id)}`).then((next) => { if (current.current === id) setView(next); }), []);
  useEffect(() => { void refreshList(); }, [refreshList]);
  const waiting = !!view && (view.pendingBrowser.length > 0 || (!!view.checkout && WAITING.includes(view.checkout.state)));
  const viewId = view?.id;
  // The paired browser reports in the background, so poll while it has work to do.
  useEffect(() => {
    if (!waiting || !viewId) return;
    const timer = window.setInterval(() => { void reload(viewId).catch(() => undefined); }, 3000);
    return () => window.clearInterval(timer);
  }, [waiting, viewId, reload]);

  async function run<T>(label: string, work: () => Promise<T>) {
    if (busy) return;
    setBusy(label); onError("");
    try { return await work(); } catch (error) { fail(error); if (current.current) void reload(current.current).catch(() => undefined); } finally { setBusy(""); void refreshList(); }
  }
  const start = (event: FormEvent) => { event.preventDefault(); if (!message.trim()) return; void run("start", async () => { show(await post<ShopSessionView>("start", { message, assume: true })); setShowAll(false); }); };
  const open = (id: string) => void run(`open:${id}`, async () => show(await request<ShopSessionView>(`/api/shopping/session?id=${encodeURIComponent(id)}`)));
  const choose = (offer: Offer) => view && void run(`select:${offer.id}`, async () => show(await post<ShopSessionView>("select", { id: view.id, revision: view.revision, offerId: offer.id })));
  const approve = () => view?.checkout?.review && void run("approve", async () => { show(await post<ShopSessionView>("approve", { id: view.id, revision: view.revision, price: view.checkout!.review!.price.amount })); onNotice(view.offers.find((offer) => offer.id === view.checkout!.offerId)?.addsToBasket ? "Approved. Your paired browser will add it and read the basket back" : "Approved. Add it to the basket on the store yourself"); });
  const cancel = () => view && void run("cancel", async () => show(await post<ShopSessionView>("cancel", { id: view.id })));
  const addLink = (event: FormEvent) => { event.preventDefault(); if (!view || !link.trim()) return; void run("link", async () => { show(await post<ShopSessionView>("link", { id: view.id, url: link.trim() })); setLink(""); }); };

  const isLead = (offer: { priceSource: string }) => offer.priceSource === "catalog_card";
  const offers = view ? [...view.offers].sort((a, b) => (a.rank?.rank ?? 999) - (b.rank?.rank ?? 999) || Number(isLead(a)) - Number(isLead(b)) || (isLead(a) && isLead(b) ? (a.price?.amount ?? Infinity) - (b.price?.amount ?? Infinity) : 0) || (a.verdict.status === "unverified" ? 0 : 1) - (b.verdict.status === "unverified" ? 0 : 1)) : [];
  const shown = showAll ? offers : offers.filter((offer) => offer.verdict.status !== "unsuitable");
  const hidden = offers.length - shown.length;
  const best = view?.ranking.cheapestKnownTotalId ?? view?.ranking.lowestItemPriceId ?? null;
  const approveBasketPrice = () => view?.checkout?.priceReview && void run("approve-basket-price", async () => { show(await post<ShopSessionView>("approve-basket-price", { id: view.id, revision: view.revision, price: view.checkout!.priceReview!.basket.amount })); onNotice("Approved. Your paired browser will read the basket again, nothing is added"); });
  const checkout = view?.checkout ?? null;
  const chosen = checkout ? view!.offers.find((offer) => offer.id === checkout.offerId) : null;

  return (
    <section className="page shopping-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Compare and buy</p>
          <h1>Shopping</h1>
          <p>Describe what you want. Oron reads the product pages, compares what it can verify, and adds to a basket only when you approve. You always pay in the store yourself.</p>
        </div>
        <PageIllustration page="shopping" />
      </header>

      <form className="shopping-ask" onSubmit={start}>
        <Textarea aria-label="What are you looking for?" placeholder="e.g. cheap cotton bath towels on Temu or Amazon, or a towel for the gym that dries quickly, no cotton" value={message} rows={2} maxLength={600} onChange={(event) => setMessage(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
        <Button type="submit" variant="default" className="primary-button" disabled={!!busy || !message.trim()}>{busy === "start" ? <Spinner /> : <Search size={16} aria-hidden="true" />} Search stores</Button>
        <p className="shopping-hint">Name any stores you like. With none named, Oron checks Amazon UK and Temu. Try “on Oron Test Shop” for a full practice run with no real money.</p>
      </form>

      {sessions.length > 0 && <nav className="shopping-recent" aria-label="Recent searches">
        {sessions.slice(0, 8).map((item) => <Button key={item.id} variant="outline" size="sm" className={item.id === view?.id ? "shopping-recent__item is-current" : "shopping-recent__item"} aria-current={item.id === view?.id} disabled={!!busy} onClick={() => open(item.id)}>{item.query}<span>{item.merchants.join(", ")}</span></Button>)}
      </nav>}

      {view && <div className="shopping-session" data-status={view.status} data-testid="shopping-session">
        <div className="shopping-summary" role="status">
          <h2>{view.query}</h2>
          <p data-testid="shopping-summary">{view.ranking.summary || (waiting ? "Waiting for your paired browser to read the store pages" : "Nothing could be verified yet")}</p>
          {view.ranking.winner !== "verified" && view.ranking.caveats.length > 0 && <ul className="shopping-caveats">{view.ranking.caveats.map((item) => <li key={item}>{item}</li>)}</ul>}
          {view.want.ignored && <p className="shopping-muted">Not used from your description: {view.want.ignored}</p>}
          {view.want.exclude.length > 0 && <p className="shopping-muted">Ruled out: {view.want.exclude.join(", ")}</p>}
          <div className="shopping-stores">
            {view.merchants.map((merchant) => <Badge key={merchant.id} variant="outline" title={merchant.limitation || undefined} data-state={merchant.state}>{merchant.name}: {merchant.state === "read" ? "read" : merchant.state === "needs_browser" ? "needs your browser" : merchant.state === "blocked" ? "sign-in or check needed" : "nothing verified"}</Badge>)}
            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => open(view.id)}><RefreshCw size={14} aria-hidden="true" /> Refresh</Button>
          </div>
        </div>

        {view.pendingBrowser.length > 0 && <div className="shopping-banner" data-testid="shopping-browser">
          <strong>{view.pendingBrowser.length} step{view.pendingBrowser.length === 1 ? "" : "s"} waiting for your paired browser</strong>
          <p>Open the Oron companion in Chrome and press Run shopping steps. It asks for access to each store first, reads only what the page shows, and stops at any sign-in, verification or payment page.</p>
        </div>}
        {view.blockedBrowser.length > 0 && <div className="shopping-banner is-blocked">
          <strong>A store asked for something only you can do</strong>
          <ul>{view.blockedBrowser.map((item, index) => <li key={index}>{item.note} <a href={item.url} target="_blank" rel="noreferrer">Open the page</a></li>)}</ul>
        </div>}

        {checkout && <div className="shopping-checkout" data-state={checkout.state} data-testid="shopping-checkout">
          <h3>{checkoutTitle[checkout.state] ?? checkout.state}</h3>
          <p className="shopping-checkout__item">{chosen?.merchantName}: {checkout.review?.title ?? checkout.expected.title}{(checkout.review?.variant ?? checkout.expected.variant).length > 0 && ` (${(checkout.review?.variant ?? checkout.expected.variant).map((item) => item.value).join(", ")})`}</p>
          {(checkout.state === "awaiting_approval" || checkout.state === "changed") && checkout.review && <>
            <p>Rechecked {formatTime(checkout.review.checkedAt)}: <strong>{money(checkout.review.price)}</strong>, {checkout.review.availability === "in_stock" ? "in stock" : "stock not confirmed"}.</p>
            {checkout.changes.length > 0 && <ul className="shopping-caveats">{checkout.changes.map((item) => <li key={item}>{item}</li>)}</ul>}
            <div className="shopping-actions">
              <Button variant="default" className="primary-button" data-testid="shopping-approve" disabled={!!busy} onClick={approve}>{busy === "approve" ? <Spinner /> : <Check size={16} aria-hidden="true" />} {chosen?.addsToBasket ? "Add to basket" : "Approve"} at {money(checkout.review.price)}</Button>
              <Button variant="outline" className="secondary-button" disabled={!!busy} onClick={cancel}><X size={16} aria-hidden="true" /> Cancel</Button>
            </div>
            <p className="shopping-muted">{chosen?.addsToBasket ? "Oron adds one to the basket and reads the basket back." : `Oron does not add to the basket on ${chosen?.merchantName ?? "this store"}. After you approve, open the product page and add it yourself.`} It never signs in, pays or places an order.</p>
          </>}
          {WAITING.includes(checkout.state) && <p><Spinner /> Waiting for your paired browser</p>}
          {checkout.note && <p data-testid="shopping-note">{checkout.note}</p>}
          {checkout.state === "cart_mismatch" && checkout.priceReview && <div className="shopping-actions" data-testid="shopping-price-review">
            <Button variant="default" className="primary-button" data-testid="shopping-approve-basket-price" disabled={!!busy} onClick={approveBasketPrice}>{busy === "approve-basket-price" ? <Spinner /> : <Check size={16} aria-hidden="true" />} Approve the basket price of {money(checkout.priceReview.basket)} (was {money(checkout.priceReview.approved)})</Button>
            <p className="shopping-muted">Oron reads the basket again and adds nothing. It never signs in, pays or places an order.</p>
          </div>}
          {checkout.unknowns.length > 0 && <ul className="shopping-caveats">{checkout.unknowns.map((item) => <li key={item}>{item}</li>)}</ul>}
          {checkout.handoffUrl && checkout.state !== "ordered_test" && <a className="shopping-handoff" href={checkout.handoffUrl} target="_blank" rel="noreferrer">{checkout.state === "manual_cart" || !chosen?.addsToBasket ? "Open the product page to add it to your basket and pay yourself" : "Open the basket to check out and pay yourself"} <ExternalLink size={14} aria-hidden="true" /></a>}
          {checkout.order && <p data-testid="shopping-order">Receipt {checkout.order.id}: {checkout.order.total}, {checkout.order.status}. No payment was taken.</p>}
          {!["awaiting_approval", "in_cart", "ordered_test"].includes(checkout.state) && !WAITING.includes(checkout.state) && <div className="shopping-actions"><Button variant="outline" className="secondary-button" disabled={!!busy} onClick={cancel}>Dismiss</Button></div>}
        </div>}

        <ol className="shopping-offers">
          {shown.map((offer) => <li key={offer.id} className="shopping-offer" data-verdict={offer.verdict.status} data-item={offer.itemId} data-testid="shopping-offer">
            <div className="shopping-offer__head">
              <div>
                <a href={offer.url} target="_blank" rel="noreferrer">{offer.title} <ExternalLink size={13} aria-hidden="true" /></a>
                <p className="shopping-muted">{offer.merchantName}{offer.selected.length > 0 && ` · ${offer.selected.map((item) => item.value).join(", ")}`}{offer.pack ? ` · pack of ${offer.pack}` : ""}{offer.material ? ` · ${offer.material}` : ""}</p>
              </div>
              <div className="shopping-offer__price">
                <strong>{money(offer.price)}</strong>
                <span>{deliveryText(offer)}</span>
                {offer.rank && <span>{offer.rank.note}</span>}
              </div>
            </div>
            <div className="shopping-offer__tags">
              {offer.id === best && <Badge variant="default">{view.ranking.winner === "verified" ? "Cheapest verified" : view.ranking.winner === "provisional" ? "Cheapest known total so far" : "Lowest item price"}</Badge>}
              {offer.id === view.ranking.lowestListingId && !best && <Badge variant="default">Lowest catalogue listing price</Badge>}
              <Badge variant="outline" data-verdict={offer.verdict.status} data-lead={isLead(offer) || undefined}>{isLead(offer) && offer.verdict.status === "unverified" ? "Catalogue lead, suitability not confirmed" : verdictLabel[offer.verdict.status]}</Badge>
              {offer.availability !== "in_stock" && <Badge variant="outline">{offer.availability === "out_of_stock" ? "Out of stock" : "Stock not confirmed"}</Badge>}
              {offer.stale && <Badge variant="outline">Price may be out of date</Badge>}
              {offer.via !== "direct" && <Badge variant="outline">Read in your browser</Badge>}
              {offer.priceSource === "catalog_card" && <Badge variant="outline">Listing price, item page not read</Badge>}
            </div>
            {offer.verdict.reasons.length > 0 && <p className="shopping-reasons">{offer.verdict.reasons.join("; ")}</p>}
            <details>
              <summary>Evidence from the page</summary>
              <ul>
                {offer.verdict.matched.map((item) => <li key={item}>{item}</li>)}
                {offer.priceEvidence && <li>Price: {offer.priceEvidence}{offer.priceNote ? ` (${offer.priceNote})` : ""}</li>}
                {offer.listPrice && <li>Crossed-out price {money(offer.listPrice)} is not what you pay</li>}
                {offer.instalment && <li>Instalment offer, not the price: {offer.instalment}</li>}
                {offer.delivery.evidence && <li>Delivery: {offer.delivery.evidence}</li>}
                {offer.unknowns.map((item) => <li key={item}>Unknown: {item}</li>)}
                <li>Read {formatTime(offer.checkedAt)}</li>
              </ul>
            </details>
            {offer.verdict.status !== "unsuitable" && offer.price && <Button variant="outline" size="sm" className="secondary-button" data-testid="shopping-choose" disabled={!!busy || (!!checkout && WAITING.includes(checkout.state))} onClick={() => choose(offer)}>{busy === `select:${offer.id}` ? <Spinner /> : <ShoppingBag size={14} aria-hidden="true" />} Choose and recheck</Button>}
          </li>)}
        </ol>
        {hidden > 0 && <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>Show {hidden} ruled-out listing{hidden === 1 ? "" : "s"}</Button>}
        {view.unread.length > 0 && <details className="shopping-unread"><summary>{view.unread.length} listing{view.unread.length === 1 ? "" : "s"} could not be read</summary><ul>{view.unread.map((item) => <li key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.title || item.url}</a>{item.note ? `: ${item.note}` : ""}</li>)}</ul></details>}

        <form className="shopping-link" onSubmit={addLink}>
          <Input aria-label="Product page link" placeholder="Paste a product page link from one of these stores" value={link} onChange={(event) => setLink(event.target.value)} />
          <Button type="submit" variant="outline" className="secondary-button" disabled={!!busy || !link.trim()}>Check this page</Button>
        </form>
        <details className="shopping-steps"><summary>What Oron did</summary><ol>{view.steps.map((step, index) => <li key={index}>{formatTime(step.at)}: {step.text}</li>)}</ol></details>
      </div>}
      <ComputerPanel onError={onError} onNotice={onNotice} onSession={open} />
    </section>
  );
}
