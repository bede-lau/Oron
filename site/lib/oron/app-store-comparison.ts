import { appleProductId, readApplePrice } from './apple-price';
import type { AssistantReply } from './format';

const PRICE_REQUEST = /^(?:please\s+)?compare\s+(?:the\s+)?(?:uk\s+|gb\s+)?app store(?:\s+app)?\s+prices?\b/i;
const LINK_HELP = 'Send two to four direct UK App Store links to compare their GBP listing prices.';

export function appStoreComparisonLinks(message: string): string[] | null {
  if (!PRICE_REQUEST.test(message.trim())) return null;
  const links = message.match(/https?:\/\/[^\s<>"']+/gi)?.map(link => link.replace(/[),.;]+$/, '')) ?? [];
  if (links.length > 8) return [];
  try {
    const identifiers = [...new Set(links.map(appleProductId))];
    return identifiers.length < 2 || identifiers.length > 4 ? [] : identifiers.map(id => `https://apps.apple.com/gb/app/id${id}`);
  } catch {
    return [];
  }
}

export async function compareAppStorePrices(links: string[]): Promise<{ reply: AssistantReply; status: 'evidence_ready'|'needs_input'|'incomplete'; checked: number }> {
  if (!links.length) return { reply: {summary:LINK_HELP,sections:[],sources:[],followUp:null},status:'needs_input',checked:0 };
  const results = await Promise.allSettled(links.map(link => readApplePrice(link)));
  const prices = results.flatMap(item => item.status === 'fulfilled' ? [item.value] : []);
  prices.sort((a,b)=>a.pricePence-b.pricePence || a.title.localeCompare(b.title));
  const unavailable = links.length-prices.length;
  const currency = new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'});
  const sections: AssistantReply['sections'] = prices.length ? [{
    title:'UK App Store listing prices',
    items:prices.map(item=>`${item.title} · ${currency.format(item.pricePence/100)}`),
  }] : [];
  const notes = ['These are upfront listings. Check Apple for subscriptions, in-app purchases and current terms.'];
  if (unavailable) notes.unshift(`${unavailable} listing${unavailable === 1 ? '' : 's'} unavailable`);
  sections.push({title:'Coverage',items:notes});
  const timestamp = prices.length ? new Date(Math.min(...prices.map(item=>item.checkedAt))).toISOString() : null;
  return {
    reply:{
      summary: timestamp ? `Apple’s UK listing prices checked at ${timestamp}.` : 'Apple’s UK listing prices are temporarily unavailable.',
      sections,
      sources:prices.map(item=>({title:item.title,url:item.sourceUrl})),
      followUp:null,
    },
    status:unavailable?'incomplete':'evidence_ready',
    checked:prices.length,
  };
}
