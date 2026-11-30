import { parseMoney, type Offer, type OfferVariant } from '../shopping.ts';
import type { Lead } from './contracts.ts';
import { cleanUrl } from './policy.ts';

export type ComputerReadCheck =
  | { state: 'verified'; url: string; title: string; price: NonNullable<Offer['price']>; selected: OfferVariant[]; checkedAt: number }
  | { state: 'unverified'; reason: 'unavailable' | 'different_product' | 'different_price' | 'ambiguous_variant' };
export type ComputerReadReceipt = { jobId: string; verifiedAt: number; checks: ComputerReadCheck[] };
type ReadOffer = Pick<Offer, 'url' | 'itemId' | 'title' | 'price' | 'priceSource' | 'options' | 'selected' | 'checkedAt'>;
export type ProductRead = (url: string) => Promise<{ observedUrl: string; offer: ReadOffer } | null>;

const titleKey = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
// Accept only one explicit currency amount. A floor, range, instalment or unlabelled number cannot verify a price.
const exactAmount = /^(?:(?:US\$|[£$€]|GBP|USD|EUR)\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?|\d+(?:\.\d{2})?\s*(?:GBP|USD|EUR|€)|\d+p)$/i;

export async function verifyComputerRead(lead: Lead, read: ProductRead): Promise<ComputerReadCheck> {
  if (!lead.allowed || !lead.observed) return { state: 'unverified', reason: 'unavailable' };
  const observedAmount = exactAmount.test(lead.price.trim()) ? parseMoney(lead.price) : null;
  let result: Awaited<ReturnType<ProductRead>>;
  try { result = await read(lead.url); } catch { return { state: 'unverified', reason: 'unavailable' }; }
  if (!result) return { state: 'unverified', reason: 'unavailable' };
  const { observedUrl, offer } = result;
  if (cleanUrl(observedUrl) !== lead.url || cleanUrl(offer.url) !== lead.url || !offer.itemId ||
      !titleKey(offer.title) || titleKey(offer.title) !== titleKey(lead.title)) {
    return { state: 'unverified', reason: 'different_product' };
  }
  // The available choices are distinct from the selection shown on the exact item page.
  if (offer.options.some(option => !offer.selected.some(value => titleKey(value.name) === titleKey(option.name)))) {
    return { state: 'unverified', reason: 'ambiguous_variant' };
  }
  if (!observedAmount || !offer.price || offer.priceSource === 'catalog_card' || offer.priceSource === 'none' ||
      observedAmount.currency !== offer.price.currency || observedAmount.amount !== offer.price.amount) {
    return { state: 'unverified', reason: 'different_price' };
  }
  return { state: 'verified', url: lead.url, title: offer.title, price: offer.price, selected: offer.selected, checkedAt: offer.checkedAt };
}
