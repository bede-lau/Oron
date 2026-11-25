import type { WebResearch, WebCitation } from './web-research';
import type { SearchWatchClaim } from './search-watch-extraction';

export type SearchWatchFact<T> = { value: T; evidence: 'search_cited'; sourceUrl: string; claimExcerpt: string };
export type SearchWatchItem = {
  id: string;
  url: string;
  title: string;
  summary: string;
  publisher: string;
  publishedAt: SearchWatchFact<string> | null;
  updatedAt: SearchWatchFact<string> | null;
  eventDate: SearchWatchFact<string> | null;
  location: SearchWatchFact<string> | null;
  price: SearchWatchFact<{ amount: number; currency: 'GBP'|'USD'|'EUR'|'unknown'; unit:'one_time'|'hour'|'day'|'week'|'month'|'year'|'unknown' }> | null;
  availability: SearchWatchFact<{ value: string; state: 'available'|'unavailable' }> | null;
  variant: SearchWatchFact<string> | null;
  evidenceLevel: 'search_cited';
  conflictingFacts: boolean;
  retrievedAt: string;
  contentHash: string;
};
export type SearchWatchSnapshot = {
  items: SearchWatchItem[];
  checkedAt: number;
  query: string;
  coverage: string;
  evidenceLevel: 'search_cited';
  limitation?: string;
};
export type SearchWatchMatch = { eligible: boolean; reason: string | null };
export type SearchWatchPriceUnit='one_time'|'hour'|'day'|'week'|'month'|'year'|'unknown';

const TRACKING_PARAM = /^(?:utm_[a-z0-9_]+|fbclid|gclid|dclid|mc_cid|mc_eid|ref_src|ref_url)$/i;

export function canonicalPublicSearchUrl(input: unknown): string {
  if (typeof input !== 'string' || input.length > 2048 || /[\u0000-\u0020\u007f]/u.test(input)) throw new TypeError('Search results must have a public HTTPS URL.');
  let url: URL;
  try { url = new URL(input); } catch { throw new TypeError('Search results must have a public HTTPS URL.'); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.port) throw new TypeError('Search results must have a public HTTPS URL.');
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  return url.href;
}

function normalizeDate(raw: string): string | null {
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 2000 || date.getUTCFullYear() > 2100) return null;
  return date.toISOString();
}

function requestedEventWindow(query: string, now: number): { start: number; end: number } | null {
  const iso=query.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/u);
  if(iso){const start=Date.UTC(Number(iso[1]),Number(iso[2])-1,Number(iso[3]));return {start,end:start+24*60*60_000-1};}
  const months=['january','february','march','april','may','june','july','august','september','october','november','december'];
  const named=query.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(20\d{2})\b/iu);
  if(named){const month=months.indexOf(named[1].toLowerCase());const year=Number(named[2]);return {start:Date.UTC(year,month,1),end:Date.UTC(year,month+1,1)-1};}
  const date=new Date(now);const year=date.getUTCFullYear();const month=date.getUTCMonth();
  if(/\bthis month\b/iu.test(query))return {start:Date.UTC(year,month,1),end:Date.UTC(year,month+1,1)-1};
  if(/\bnext month\b/iu.test(query))return {start:Date.UTC(year,month+1,1),end:Date.UTC(year,month+2,1)-1};
  if(/\bthis week\b/iu.test(query)||/\bnext week\b/iu.test(query)){
    const mondayOffset=(date.getUTCDay()+6)%7;const thisMonday=Date.UTC(year,month,date.getUTCDate()-mondayOffset);
    const start=/\bnext week\b/iu.test(query)?thisMonday+7*24*60*60_000:thisMonday;
    return {start,end:start+7*24*60*60_000-1};
  }
  return null;
}

function requestedLocation(query: string): string | null {
  const match = query.match(/\b(?:in(?!\s+stock\b)|near|around|within|at)\s+([\p{L}\p{N}][\p{L}\p{N}'’ .-]{1,35}?)(?=\s+(?:under|below|above|before|after|between|excluding|exclude|without|with|for|every|daily|weekly|announced|scheduled|happening|during|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+20\d{2}|next\s+(?:week|month|year)|this\s+(?:week|month|year|summer|winter))\b|[,;.!?]|$)/iu);
  const leading = query.match(/^\s*(?:monitor|find|discover|watch|track|alert|notify|search)\s+([\p{L}\p{N}][\p{L}\p{N}'’ .-]{1,30}?)\s+(?=(?:pop[- ]?up|markets?|events?|concerts?|gigs?|rentals?|rooms?|flats?|shoes?|shopping)\b)/iu);
  const leadingTerms=leading?.[1].trim().toLocaleLowerCase('en-GB').split(/\s+/u)||[];
  const modifierTerms=new Set(['upcoming','official','latest','recent','new','exact','free','low','cost','cheap','multiple','independent','best','current','student','pop-up','popup','market','markets','event','events','concert','concerts','gig','gigs','rental','rentals','room','rooms','flat','flats','shoe','shoes','shopping']);
  const knownLeadingPlaces=new Set(['london','manchester','birmingham','edinburgh','glasgow','bristol','liverpool','leeds','cardiff','belfast','cambridge','oxford','new york','los angeles','san francisco','chicago','toronto','vancouver','sydney','melbourne','paris','berlin','amsterdam','dublin','uk','united kingdom','us','usa']);
  const leadingValue=leading?.[1].trim().toLocaleLowerCase('en-GB');
  const leadingCity=leading&&leadingValue&&knownLeadingPlaces.has(leadingValue)&&leadingTerms.every(term=>!modifierTerms.has(term))?leading[1]:undefined;
  return (match?.[1]||leadingCity)?.trim().replace(/\s+/gu, ' ') || null;
}

function requestedVariantFacets(query: string): string[] {
  const terms = new Set<string>();
  for (const match of query.matchAll(/[“"]([^”"]{2,80})[”"]/gu)) terms.add(match[1].trim());
  for (const match of query.matchAll(/\b(?:(UK|US|EU)\s+)?size\s*([0-9]{1,2}(?:\.5)?)(?:\s+(UK|US|EU)\b)?/giu)) {
    terms.add([match[1] || match[3], 'size', match[2]].filter(Boolean).join(' '));
  }
  for (const match of query.matchAll(/\b(?:SKU|model|variant|colour|color)\s*[:#-]?\s*([\p{L}\p{N}][\p{L}\p{N}-]*(?:\s+[\p{L}\p{N}][\p{L}\p{N}-]*){0,3})/giu)) terms.add(match[0].trim());
  return [...terms];
}

function locationMatches(candidate:string,requested:string):boolean {
  if(candidate.trim().toLocaleLowerCase('en-GB')===requested.trim().toLocaleLowerCase('en-GB'))return true;
  const escaped=requested.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
  return new RegExp(`(?:^|[\\s,;()/-])${escaped}(?:$|[\\s,;()./-])`,'iu').test(candidate);
}

export function needsDeliveredPrice(query: string) {
  return /\b(?:delivered|including (?:shipping|delivery)|(?:shipping|delivery) included|all[- ]in price)\b/iu.test(query);
}

export function deliveredAmount(price: NonNullable<SearchWatchItem['price']>): number | null {
  const quote = price.claimExcerpt.trim();
  const amounts = [...quote.matchAll(/(GBP|USD|EUR|[$£€])\s*([0-9][0-9,]*(?:\.\d{1,2})?)/giu)];
  if (!amounts.length || amounts.length > 2 || /\b(?:excluding|before fees|minimum|orders? (?:over|above)|selected|members? only|conditions? apply|from|starting|extra|surcharge|except|not|no longer)\b/iu.test(quote)) return null;
  const readAmount = (value: string) => Number(value.replace(/,/g,''));
  const currencies: Record<string,string> = {'£':'GBP','$':'USD','€':'EUR'};
  if (amounts.some(m => (currencies[m[1]] || m[1].toUpperCase()) !== price.value.currency) || readAmount(amounts[0][2]) !== price.value.amount) return null;
  const afterAmount = (m: RegExpMatchArray) => m.index! + m[0].length;
  if (amounts.length === 2) {
    const between = quote.slice(afterAmount(amounts[0]), amounts[1].index).trim();
    if (!/^(?:plus|\+)$/iu.test(between) || !/^\s*(?:standard\s+)?(?:shipping|delivery)[.!]?\s*$/iu.test(quote.slice(afterAmount(amounts[1])))) return null;
    return (Math.round(price.value.amount * 100) + Math.round(readAmount(amounts[1][2]) * 100)) / 100;
  }
  const tail = quote.slice(afterAmount(amounts[0])).trim();
  const included = /^(?:[,;:(-]\s*)?(?:delivered|(?:with |including )?free (?:standard )?(?:shipping|delivery)|(?:including (?:shipping|delivery)|(?:shipping|delivery) included))(?:[.)!]|\s)*$/iu.test(tail);
  return included ? price.value.amount : null;
}

function contentHash(item: Omit<SearchWatchItem, 'contentHash'>, query: string): string {
  const text = [item.id, item.eventDate?.value || '', item.location?.value || '', item.price ? `${item.price.value.currency}:${item.price.value.amount}:${item.price.value.unit}` : '', item.availability ? `${item.availability.value.state}:${item.availability.value.value}` : '', item.variant?.value || '', item.conflictingFacts ? 'conflict' : ''].join('\n').normalize('NFKC').toLocaleLowerCase('en-GB').replace(/\s+/gu, ' ').trim();
  // Stable non-cryptographic fingerprint is used only for within-watch change detection.
  let hash = 2166136261;
  for (const code of new TextEncoder().encode(text)) { hash ^= code; hash = Math.imul(hash, 16777619); }
  const signature = (hash >>> 0).toString(16).padStart(8, '0');
  return needsDeliveredPrice(query) && item.price ? signature + ':' + (deliveredAmount(item.price) ?? 'unknown') : signature;
}

function itemFromCitation(citation: WebCitation, query: string, retrievedAt: string, claim?: SearchWatchClaim): SearchWatchItem | null {
  let url: string;
  try { url = canonicalPublicSearchUrl(citation.url); } catch { return null; }
  const summary = (claim?.summary || citation.modelClaimContexts?.join(' ') || citation.modelClaimContext || '').replace(/【\d+†source】/gu, '').trim().slice(0, 600);
  const location = requestedLocation(query);
  const fact=<T,>(value:T|null,claimExcerpt:string|null):SearchWatchFact<T>|null=>value!==null&&claimExcerpt?{value,evidence:'search_cited',sourceUrl:url,claimExcerpt}:null;
  const conflictingFacts = claim?.conflictingFacts === true;
  const requestedFacets = requestedVariantFacets(query);
  const variantMatched = !!claim?.variant && requestedFacets.length > 0 && requestedFacets.every(facet => {
    const size = /^(?:(UK|US|EU) )?size (\d+(?:\.5)?)$/iu.exec(facet);
    if (!size) {
      const escaped = facet.replace(/[.*+?^$\x7b\x7d()|[\]\\]/gu, '\\$&');
      return new RegExp('(?:^|[^\\p{L}\\p{N}])' + escaped + '(?=$|[^\\p{L}\\p{N}])','iu').test(claim.variant!);
    }
    const count = size[2].replace('.', '\\.');
    const system = size[1];
    const pattern = system ? '\\b(?:' + system + '\\s+(?:size\\s*)?' + count + '(?![.\\d])|size\\s*' + count + '\\s+' + system + '\\b)'
      : '\\bsize\\s*' + count + '(?![.\\d])';
    return new RegExp(pattern, 'iu').test(claim.variant!);
  });
  const normalizedEventDate=claim?.eventDate?normalizeDate(claim.eventDate):null;
  const eventRequest=/\b(?:concerts?|gigs?|shows?|events?|pop[ -]?ups?)\b/i.test(query);
  const occurrencePlace=(claim?.location||'unknown-place').normalize('NFKC').toLocaleLowerCase('en-GB').replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/gu,'').slice(0,80);
  const id=eventRequest&&normalizedEventDate?`${url}#event=${normalizedEventDate.slice(0,10)}:${occurrencePlace}`:url;
  const base: Omit<SearchWatchItem, 'contentHash'> = {
    id,
    url,
    title: (claim?.title||citation.title).slice(0, 160),
    summary,
    publisher: new URL(url).hostname,
    publishedAt: fact(!conflictingFacts&&claim?.publishedAt?normalizeDate(claim.publishedAt):null,claim?.publishedAtExcerpt||null),
    updatedAt: fact(!conflictingFacts&&claim?.updatedAt?normalizeDate(claim.updatedAt):null,claim?.updatedAtExcerpt||null),
    eventDate: fact(!conflictingFacts?normalizedEventDate:null,claim?.eventDateExcerpt||null),
    location: fact(!conflictingFacts&&location&&claim?.location&&locationMatches(claim.location,location)?claim.location:null,claim?.locationExcerpt||null),
    price: fact(!conflictingFacts&&claim&&claim.priceAmount!==null?{amount:claim.priceAmount,currency:claim.priceCurrency,unit:claim.priceUnit||'unknown'}:null,claim?.priceExcerpt||null),
    availability: fact(!conflictingFacts&&claim&&claim.availability!=='unknown'?{value:claim.availability,state:claim.availability}:null,claim?.availabilityExcerpt||null),
    variant: fact(!conflictingFacts&&variantMatched?claim!.variant:null,claim?.variantExcerpt||null),
    evidenceLevel: 'search_cited',
    conflictingFacts,
    retrievedAt,
  };
  return { ...base, contentHash: contentHash(base, query) };
}

const TOPIC_STOP_WORDS = new Set('a an the i me my we our you your please could would can will let know notify alert tell track monitor watch find discover search public web source pages about for of to in on near around within at by from with and or is are was were be been when latest recent new upcoming next this week month today tonight after before every daily weekly hourly changes changed official exact current dates change price cost deals deal discounts discount under below less than above between excluding without include including available availability stock tickets social media posts'.split(' '));
function topicTerms(query: string): string[] {
  let value = query.toLocaleLowerCase('en-GB').replace(/[“"][^”"]+[”"]/gu, ' ');
  const location = requestedLocation(query);if(location)value=value.replace(location.toLocaleLowerCase('en-GB'),' ');
  value=value.replace(/\b(?:every\s+\d+\s*(?:minutes?|hours?|days?)|hourly|daily|weekly|every\s+(?:hour|day|week))\b/giu,' ')
    .replace(/\b(?:under|below|less than|above|between)\s*(?:[$£€]\s*)?[0-9][0-9,.]*(?:\s*(?:GBP|USD|EUR))?\b/giu,' ')
    .replace(/\b(?:excluding|exclude|without|not|avoid)\s+[\p{L}\p{N}][\p{L}\p{N} .'-]{1,40}/giu,' ')
    .replace(/\b(?:size|SKU|model|variant|colour|color)\s*[:#-]?\s*[\p{L}\p{N}][\p{L}\p{N} .'-]{0,40}/giu,' ')
    .replace(/[^\p{L}\p{N}]+/gu,' ');
  const normalized=(word:string)=>word.length>4&&word.endsWith('s')?word.slice(0,-1):word;
  return [...new Set(value.split(/\s+/u).map(normalized).filter(word=>word.length>2&&!TOPIC_STOP_WORDS.has(word)))];
}
function excludedTopicTerms(query: string): string[] {
  return [...query.matchAll(/\b(?:excluding|exclude|without|avoid)\s+([\p{L}\p{N}][\p{L}\p{N}'’-]*)/giu)].map(match=>match[1].toLocaleLowerCase('en-GB'));
}
function hasPriceCondition(query: string): boolean {
  return /\b(?:price|cost|deal|discount)\b/i.test(query) || /\b(?:under|below|less than)\s*(?:[$£€]|GBP|USD|EUR)\s*\d/i.test(query);
}
function requestedPriceUnit(query:string):SearchWatchPriceUnit|null{
  const unit = query.match(/(?:[$£€]\s*\d[\d,.]*|\d[\d,.]*\s*(?:GBP|USD|EUR))\s*(?:\/|per\s+|a\s+)(hour|day|week|month|year)\b/iu);
  if (unit) return unit[1].toLowerCase() as SearchWatchPriceUnit;
  const named = query.match(/\b(hourly|daily|weekly|monthly|yearly)\s+(?:rent|rate|cost|price|fee)\b/iu);
  const periods: Record<string, SearchWatchPriceUnit> = { hourly:'hour', daily:'day', weekly:'week', monthly:'month', yearly:'year' };
  if (named) return periods[named[1].toLowerCase()];
  return /\b(?:rent|rental|rentals|room|rooms|flat|flats|tenancy|tenancies)\b/iu.test(query)?'month':null;
}

export function buildSearchWatchSnapshot(research: WebResearch, query: string, extractedClaims: SearchWatchClaim[] = []): SearchWatchSnapshot {
  const retrievedAt = research.retrievedAt || new Date().toISOString();
  const claims=new Map<string,SearchWatchClaim[]>();
  for(const claim of extractedClaims){try{const url=canonicalPublicSearchUrl(claim.sourceUrl);const list=claims.get(url)||[];list.push(claim);claims.set(url,list);}catch{}}
  const itemsById = new Map<string, SearchWatchItem>();
  const matchVariant = requestedVariantFacets(query).length > 0;
  const compareDelivery = needsDeliveredPrice(query);
  for (const citation of research.citations) {
    let sourceUrl:string;try{sourceUrl=canonicalPublicSearchUrl(citation.url);}catch{continue;}
    const sourceClaims=claims.get(sourceUrl)||[];
    const candidates=sourceClaims.length?sourceClaims.map(claim=>itemFromCitation(citation,query,retrievedAt,claim)):[itemFromCitation(citation,query,retrievedAt)];
    for(const item of candidates){
      if(!item)continue;
      const prior=itemsById.get(item.id);
      if(!prior){itemsById.set(item.id,item);continue;}
      // One retailer URL can list multiple sizes. Only join facts for the requested variant.
      if (matchVariant && Boolean(prior.variant) !== Boolean(item.variant)) {
        if (item.variant) itemsById.set(item.id,item);
        continue;
      }
      const priorDelivery = compareDelivery && prior.price ? deliveredAmount(prior.price) : null;
      const nextDelivery = compareDelivery && item.price ? deliveredAmount(item.price) : null;
      const deliveryConflict = priorDelivery !== null && nextDelivery !== null && priorDelivery !== nextDelivery;
      const mergeFact=<T,>(left:SearchWatchFact<T>|null,right:SearchWatchFact<T>|null):SearchWatchFact<T>|null=>{
        if(!left)return right;if(!right)return left;
        return JSON.stringify(left.value)===JSON.stringify(right.value)?left:null;
      };
      const conflict=deliveryConflict||prior.conflictingFacts||item.conflictingFacts||Boolean(prior.eventDate&&item.eventDate&&JSON.stringify(prior.eventDate.value)!==JSON.stringify(item.eventDate.value))||Boolean(prior.location&&item.location&&JSON.stringify(prior.location.value)!==JSON.stringify(item.location.value))||Boolean(prior.price&&item.price&&JSON.stringify(prior.price.value)!==JSON.stringify(item.price.value))||Boolean(prior.availability&&item.availability&&JSON.stringify(prior.availability.value)!==JSON.stringify(item.availability.value))||Boolean(prior.variant&&item.variant&&JSON.stringify(prior.variant.value)!==JSON.stringify(item.variant.value));
      const mergedBase={...prior,summary:prior.summary||item.summary,eventDate:mergeFact(prior.eventDate,item.eventDate),location:mergeFact(prior.location,item.location),price:deliveryConflict ? null : priorDelivery === null && nextDelivery !== null ? item.price : mergeFact(prior.price,item.price),availability:mergeFact(prior.availability,item.availability),variant:mergeFact(prior.variant,item.variant),conflictingFacts:conflict};
      itemsById.set(item.id,{...mergedBase,contentHash:contentHash(mergedBase,query)});
    }
  }
  const items = [...itemsById.values()];
  const uniquePageCount=new Set(items.map(item=>item.url)).size;
  const coverage = research.evidenceMode === 'citation_linked_provider_summary'
    ? `Public web search results with citation-linked model summaries; ${uniquePageCount} unique cited pages. Search summaries are not a direct page read. Social coverage includes only publicly indexed results returned by the search provider.`
    : `Public web search; ${uniquePageCount} unique cited pages.`;
  return { items, checkedAt: Date.parse(retrievedAt) || Date.now(), query, coverage, evidenceLevel: 'search_cited', ...(research.partialReason ? { limitation: research.partialReason } : {}) };
}

/** A cited search result is a candidate, not verified stock, ticket availability, or a live price. */
export function qualifySearchWatchItem(item: SearchWatchItem, query: string, watchStartedAt: number, now = Date.now()): SearchWatchMatch {
  const terms=topicTerms(query);const itemText=`${item.title} ${item.summary}`.toLocaleLowerCase('en-GB');
  const excluded=excludedTopicTerms(query);if(excluded.some(term=>itemText.includes(term)))return { eligible: false, reason: 'The cited result matched an excluded term.' };
  if (terms.length && !terms.some(term=>itemText.includes(term))) return { eligible: false, reason: 'The cited result did not match the requested topic or item.' };
  if (item.conflictingFacts) return { eligible: false, reason: 'The citation-linked claims conflict about one or more facts.' };
  const date=item.updatedAt?.value||item.publishedAt?.value;
  const freshness = date ? Date.parse(date) : NaN;
  const eventRequest=/\b(?:concerts?|gigs?|shows?|events?|pop[ -]?ups?)\b/i.test(query);
  const eventDate=item.eventDate?.value?Date.parse(item.eventDate.value):NaN;
  const currentEvent=eventRequest&&Number.isFinite(eventDate)&&eventDate>=now-24*60*60_000&&eventDate<=now+365*24*60*60_000;
  const eventWindow=eventRequest?requestedEventWindow(query,now):null;
  if(eventRequest&&!item.eventDate)return {eligible:false,reason:'Event date unknown; no citation-linked event date is available to treat this as current.'};
  if(eventWindow&&(!Number.isFinite(eventDate)||eventDate<eventWindow.start||eventDate>eventWindow.end))return {eligible:false,reason:'The citation-linked event date does not fall within the requested time window.'};
  if (!currentEvent && (!Number.isFinite(freshness) || freshness < watchStartedAt || freshness > now + 24 * 60 * 60_000)) return { eligible: false, reason: eventRequest ? 'Publication/update date or a current citation-linked event date is required.' : 'Publication or update date unknown; this result may be old.' };

  if (hasPriceCondition(query)) {
    const threshold = query.match(/\b(?:under|below|less than)\s*(?:(GBP|USD|EUR|[$£€])\s*)?([0-9][0-9,]*(?:\.\d{1,2})?)\s*(GBP|USD|EUR)?\b/i);
    if (!item.price) return { eligible: false, reason: 'No citation-linked exact price; no threshold match can be claimed.' };
    const comparedAmount = needsDeliveredPrice(query) ? deliveredAmount(item.price) : item.price.value.amount;
    if (comparedAmount === null) return {eligible:false,reason:'No exact delivered price was stated for this offer.'};
    const requestedUnit=requestedPriceUnit(query);
    if(requestedUnit&&item.price.value.unit!==requestedUnit)return {eligible:false,reason:`The cited price period does not match the requested ${requestedUnit} amount.`};
    if (threshold) {
      const units: Record<string,string> = { '£':'GBP', '$':'USD', '€':'EUR' };
      const prefix = units[threshold[1]] || threshold[1]?.toUpperCase();
      const suffix = threshold[3]?.toUpperCase();
      if (prefix && suffix && prefix !== suffix) return {eligible:false,reason:'The threshold has conflicting currencies.'};
      const currency = prefix || suffix || item.price.value.currency;
      const amount = Number(threshold[2].replace(/,/g, ''));
      if(currency==='unknown')return {eligible:false,reason:'The cited price currency is unknown; it cannot be compared to the requested threshold.'};
      if (currency !== item.price.value.currency || comparedAmount >= amount) return { eligible: false, reason: 'The citation-linked price does not meet the requested threshold and currency.' };
    }
  }
  if (/\b(?:in stock|availability|available|restock|tickets?)\b/i.test(query) && item.availability?.value.state !== 'available') return { eligible: false, reason: 'No positive citation-linked availability statement.' };
  const location = requestedLocation(query);
  if (location && !item.location) return { eligible: false, reason: 'No citation-linked evidence matched the requested location.' };
  if (requestedVariantFacets(query).length && !item.variant) return { eligible: false, reason: 'No citation-linked evidence matched every requested model, size, colour or SKU facet.' };
  return { eligible: true, reason: null };
}

export function changedSearchWatchItems(previous: SearchWatchItem[], current: SearchWatchItem[], query: string, startedAt: number, now = Date.now()): { changed: SearchWatchItem[]; excludedReasons: string[] } {
  const prior = new Map(previous.map(item => [item.id, item.contentHash]));
  const changed: SearchWatchItem[] = [];
  const excludedReasons = new Set<string>();
  for (const item of current) {
    if (prior.get(item.id) === item.contentHash) continue;
    const qualification = qualifySearchWatchItem(item, query, startedAt, now);
    if (!qualification.eligible) { if (qualification.reason) excludedReasons.add(qualification.reason); continue; }
    changed.push(item);
  }
  return { changed, excludedReasons: [...excludedReasons] };
}

