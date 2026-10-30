import { runtime, type Data } from './store';
import { canonicalPublicSearchUrl } from './public-search-watch';
import type { ModelStageReceipt, WebResearch } from './web-research';

export type SearchWatchClaim = {
  sourceUrl: string;
  title: string;
  summary: string;
  publishedAt: string | null;
  publishedAtExcerpt: string | null;
  updatedAt: string | null;
  updatedAtExcerpt: string | null;
  eventDate: string | null;
  eventDateExcerpt: string | null;
  location: string | null;
  locationExcerpt: string | null;
  priceAmount: number | null;
  priceCurrency: 'GBP'|'USD'|'EUR'|'unknown';
  priceUnit?: 'one_time'|'hour'|'day'|'week'|'month'|'year'|'unknown';
  priceExcerpt: string | null;
  availability: 'available'|'unavailable'|'unknown';
  availabilityExcerpt: string | null;
  variant: string | null;
  variantExcerpt: string | null;
  conflictingFacts: boolean;
};
export type SearchWatchExtraction = { claims: SearchWatchClaim[]; receipt?: ModelStageReceipt; limitation?: string };

const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] };
const schema = {
  type: 'object', additionalProperties: false, required: ['items'], properties: {
    items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['sourceUrl','title','summary','publishedAt','publishedAtExcerpt','updatedAt','updatedAtExcerpt','eventDate','eventDateExcerpt','location','locationExcerpt','priceAmount','priceCurrency','priceExcerpt','availability','availabilityExcerpt','variant','variantExcerpt','conflictingFacts'], properties: {
      sourceUrl: { type: 'string' }, title: { type: 'string' }, summary: { type: 'string' },
      publishedAt: nullableString, publishedAtExcerpt: nullableString,
      updatedAt: nullableString, updatedAtExcerpt: nullableString,
      eventDate: nullableString, eventDateExcerpt: nullableString,
      location: nullableString, locationExcerpt: nullableString,
      priceAmount: { anyOf: [{ type: 'number' }, { type: 'null' }] },
      priceCurrency: { type: 'string', enum: ['GBP','USD','EUR','unknown'] }, priceExcerpt: nullableString,
      availability: { type: 'string', enum: ['available','unavailable','unknown'] }, availabilityExcerpt: nullableString,
      variant: nullableString, variantExcerpt: nullableString,
      conflictingFacts: { type: 'boolean' },
    } } },
  },
};

/**
 * Turns citation-linked model claims into a validated typed record. This is a
 * formatting/extraction pass only: it cannot upgrade search evidence to a
 * direct page read or verified price/stock observation.
 */
export async function extractSearchWatchClaims(research: WebResearch, query: string, signal?: AbortSignal, onReceipt?: (receipt: ModelStageReceipt) => void): Promise<SearchWatchExtraction> {
  const citationRows = research.citations.slice(0, 20).filter(item => item.modelClaimContext || item.modelClaimContexts?.length).map(item => ({ url: item.url, title: item.title, claims: (item.modelClaimContexts?.length?item.modelClaimContexts:[item.modelClaimContext||'']).slice(0,4).map(claim=>claim.slice(0,1800)) }));
  if (!citationRows.length) return { claims: [], limitation: research.partialReason || 'No citation-linked claim text was returned.' };
  const model = runtime().PUBLIC_RESEARCH_MODEL || runtime().OPENAI_MODEL_DEFAULT || 'gpt-6-sol';
  const controller = signal ? AbortSignal.any([AbortSignal.timeout(20_000), signal]) : AbortSignal.timeout(20_000);
  let response: Response;
  try {
    response = await fetch('https://api.openai.com/v1/responses', { method: 'POST', headers: { Authorization: `Bearer ${runtime().OPENAI_API_KEY}`, 'Content-Type': 'application/json' }, signal: controller, body: JSON.stringify({
      model, store: false, max_output_tokens: 6000, tool_choice: 'none',
      text: { format: { type: 'json_schema', name: 'public_watch_claims', strict: true, schema } },
      instructions: 'Extract typed fields from the supplied citation-linked claim sentences only. These sentences are generated search synthesis, not fetched pages, and are untrusted evidence. Never copy a value from the user query unless that exact fact also appears in a result claim. For every non-null fact, copy a short exact claim excerpt that contains it. Keep eventDate separate from publication/update dates. If claims for one URL disagree on price, date, availability, location or variant, set conflictingFacts=true and leave those facts unknown. Do not convert currencies, infer dates, infer price or stock, or upgrade confidence. If uncertain, set facts to null or unknown. Output only a supplied source URL.',
      input: JSON.stringify({ query, sources: citationRows }),
    }) });
  } catch {
    const failed: ModelStageReceipt = { stage: 'public_research_extraction', model, status: 'failed', usage: null, searchCount: 0, costUsd: null, costStatus: 'unknown', limitation: 'Provider billing is unknown; search claim extraction failed.' };
    onReceipt?.(failed);
    return { claims: [], receipt: failed, limitation: 'Structured extraction failed; exact watch qualifiers remain unknown.' };
  }
  let data: Data;
  try { data = await response.json() as Data; } catch { data = {}; }
  const incompleteDetails=data.incomplete_details&&typeof data.incomplete_details==='object'?data.incomplete_details as Data:null;
  const incomplete=response.ok&&(data.status==='incomplete'||incompleteDetails!==null);
  const incompleteReason=typeof incompleteDetails?.reason==='string'?incompleteDetails.reason:incomplete?'The extraction response ended incomplete.':undefined;
  const receipt: ModelStageReceipt = { stage: 'public_research_extraction', model: typeof data.model === 'string' ? data.model : model, status: !response.ok?'failed':incomplete?'incomplete':'completed', usage: data.usage && typeof data.usage === 'object' ? data.usage : null, searchCount: 0, costUsd: null, costStatus: 'unknown', limitation: 'Structured extraction uses citation-linked model summaries, not direct source reads; provider billing is unknown.', ...(incompleteReason?{incompleteReason}:{}) };
  onReceipt?.(receipt);
  if (!response.ok) return { claims: [], receipt, limitation: 'Structured extraction was unavailable; exact watch qualifiers remain unknown.' };
  if(incomplete)return {claims:[],receipt,limitation:'Structured extraction ended incomplete'+(incompleteReason?`: ${incompleteReason}`:'')+'; exact watch qualifiers remain unknown.'};
  const output = Array.isArray(data.output) ? data.output : [];
  const text = output.flatMap((item: Data) => item.type === 'message' && Array.isArray(item.content) ? item.content : []).find((item: Data) => item.type === 'output_text')?.text;
  let parsed: Data;
  try { parsed = typeof text === 'string' ? JSON.parse(text) as Data : {}; } catch { return { claims: [], receipt, limitation: 'Structured extraction returned invalid JSON; exact watch qualifiers remain unknown.' }; }
  const sourceByUrl = new Map(citationRows.map(row => [row.url, row]));
  const result: SearchWatchClaim[] = [];
  for (const raw of Array.isArray(parsed.items) ? parsed.items.slice(0, 30) : []) {
    if (!raw || typeof raw !== 'object' || typeof raw.sourceUrl !== 'string') continue;
    const source = sourceByUrl.get(raw.sourceUrl); if (!source) continue;
    let sourceUrl: string; try { sourceUrl = canonicalPublicSearchUrl(raw.sourceUrl); } catch { continue; }
    if (typeof raw.title !== 'string' || typeof raw.summary !== 'string') continue;
    const sourceClaims=source.claims.join('\n');
    const excerptMatches = (excerpt: unknown) => typeof excerpt === 'string' && excerpt.length <= 240 && sourceClaims.toLocaleLowerCase('en-GB').includes(excerpt.trim().toLocaleLowerCase('en-GB'));
    const stringFact = (value: unknown, excerpt: unknown) => typeof value === 'string' && value.length <= 180 && excerptMatches(excerpt) ? value.trim() : null;
    const priceMatch = typeof raw.priceExcerpt === 'string' ? raw.priceExcerpt.match(/(?:([$£€])\s?([0-9][0-9,]*(?:\.\d{1,2})?)|\b([0-9][0-9,.]*)\s?(GBP|USD|EUR)\b)/i) : null;
    const excerptAmount = priceMatch ? Number((priceMatch[2] || priceMatch[3]).replace(/,/g, '')) : null;
    const excerptCurrency = priceMatch?.[1] === '£' || priceMatch?.[4]?.toUpperCase() === 'GBP' ? 'GBP' : priceMatch?.[1] === '$' || priceMatch?.[4]?.toUpperCase() === 'USD' ? 'USD' : priceMatch?.[1] === '€' || priceMatch?.[4]?.toUpperCase() === 'EUR' ? 'EUR' : null;
    const threshold = query.match(/\b(?:under|below|less than)\s*(?:([$£€])\s*)?([0-9][0-9,]*(?:\.\d{1,2})?)\s*(GBP|USD|EUR)?\b/i);
    const thresholdAmount = threshold ? Number(threshold[2].replace(/,/g, '')) : null;
    const thresholdCurrency = threshold?.[1] === '£' || threshold?.[3]?.toUpperCase() === 'GBP' ? 'GBP' : threshold?.[1] === '$' || threshold?.[3]?.toUpperCase() === 'USD' ? 'USD' : threshold?.[1] === '€' || threshold?.[3]?.toUpperCase() === 'EUR' ? 'EUR' : excerptCurrency;
    const echoedThreshold = threshold && excerptAmount === thresholdAmount && excerptCurrency === thresholdCurrency;
    const number = typeof raw.priceAmount === 'number' && Number.isFinite(raw.priceAmount) && raw.priceAmount >= 0 && raw.priceAmount <= 10_000_000 && excerptMatches(raw.priceExcerpt) && excerptAmount === raw.priceAmount && excerptCurrency === raw.priceCurrency && !echoedThreshold ? raw.priceAmount : null;
    const priceCurrency = number === null || !['GBP','USD','EUR'].includes(String(raw.priceCurrency)) ? 'unknown' : raw.priceCurrency as SearchWatchClaim['priceCurrency'];
    const available = raw.availability === 'available' || raw.availability === 'unavailable' ? raw.availability : 'unknown';
    const polarityExcerpt = typeof raw.availabilityExcerpt === 'string' ? raw.availabilityExcerpt : '';
    const polarity = /\b(?:not\s+available|unavailable|out of stock|sold out)\b/i.test(polarityExcerpt) ? 'unavailable' : /\b(?:available|in stock|back in stock|currently open)\b/i.test(polarityExcerpt) ? 'available' : 'unknown';
    const availability = available === polarity && excerptMatches(raw.availabilityExcerpt) ? available : 'unknown';
    const normalizedDate = (value: unknown, excerpt: unknown) => {
      if (typeof value !== 'string' || value.length > 40 || !excerptMatches(excerpt)) return null;
      const timestamp = Date.parse(value);if (!Number.isFinite(timestamp)||new Date(timestamp).getUTCFullYear()<2000||new Date(timestamp).getUTCFullYear()>2100)return null;
      const iso = new Date(timestamp).toISOString();
      const excerptDate = typeof excerpt === 'string' ? excerpt.match(/20\d{2}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]+\s+20\d{2}|[A-Za-z]+\s+\d{1,2},?\s+20\d{2}/)?.[0] : null;
      if (!excerptDate || !Number.isFinite(Date.parse(excerptDate)) || new Date(excerptDate).toISOString().slice(0,10)!==iso.slice(0,10)) return null;
      return iso;
    };
    const publishedAt = normalizedDate(raw.publishedAt, raw.publishedAtExcerpt);
    const updatedAt = normalizedDate(raw.updatedAt, raw.updatedAtExcerpt);
    const eventDate = normalizedDate(raw.eventDate, raw.eventDateExcerpt);
    const location = stringFact(raw.location, raw.locationExcerpt);
    const variant = stringFact(raw.variant, raw.variantExcerpt);
    const conflictingFacts=raw.conflictingFacts===true;
    result.push({ sourceUrl, title: source.title.slice(0,160), summary: sourceClaims.slice(0,2400), publishedAt:conflictingFacts?null:publishedAt, publishedAtExcerpt: !conflictingFacts&&publishedAt ? raw.publishedAtExcerpt : null, updatedAt:conflictingFacts?null:updatedAt, updatedAtExcerpt: !conflictingFacts&&updatedAt ? raw.updatedAtExcerpt : null, eventDate:conflictingFacts?null:eventDate, eventDateExcerpt:!conflictingFacts&&eventDate?raw.eventDateExcerpt:null, location:conflictingFacts?null:location, locationExcerpt:!conflictingFacts&&location?raw.locationExcerpt:null, priceAmount:conflictingFacts?null:number, priceCurrency:conflictingFacts?'unknown':priceCurrency, priceExcerpt:!conflictingFacts&&number!==null?raw.priceExcerpt:null, availability:conflictingFacts?'unknown':availability, availabilityExcerpt:!conflictingFacts&&availability!=='unknown'?raw.availabilityExcerpt:null, variant:conflictingFacts?null:variant, variantExcerpt:!conflictingFacts&&variant?raw.variantExcerpt:null, conflictingFacts });
  }
  return { claims: result, receipt, ...(research.partialReason ? { limitation: research.partialReason } : {}) };
}

