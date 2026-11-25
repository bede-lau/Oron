import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSearchWatchSnapshot,
  canonicalPublicSearchUrl,
  changedSearchWatchItems,
  qualifySearchWatchItem,
} from '../lib/oron/public-search-watch.ts';
import type { WebCitation, WebResearch } from '../lib/oron/web-research.ts';
import type { SearchWatchClaim } from '../lib/oron/search-watch-extraction.ts';

const retrievedAt = '2026-10-29T10:00:00.000Z';
const watchStartedAt = Date.parse('2026-10-28T00:00:00.000Z');
const now = Date.parse('2026-10-30T00:00:00.000Z');

function citation(url: string, title: string, claim: string): WebCitation {
  return { url, title, marker: '【1†source】', modelClaimContext: claim };
}

function research(citations: WebCitation[], at = retrievedAt, partialReason?: string): WebResearch {
  return {
    content: citations.map(item => item.modelClaimContext).join('\n'),
    urls: citations.map(item => item.url),
    citations,
    retrievedAt: at,
    evidenceMode: 'citation_linked_provider_summary',
    ...(partialReason ? { partialReason } : {}),
  };
}

function extractedClaim(url: string, claim: string, overrides: Partial<SearchWatchClaim> = {}): SearchWatchClaim {
  return {
    sourceUrl: url,
    title: 'Nike Air Max 90 listing',
    summary: claim,
    publishedAt: '2026-10-29T00:00:00.000Z',
    publishedAtExcerpt: 'Published 29 October 2026',
    updatedAt: null,
    updatedAtExcerpt: null,
    eventDate: null,
    eventDateExcerpt: null,
    location: 'London',
    locationExcerpt: 'London',
    priceAmount: 74.99,
    priceCurrency: 'GBP',
    priceExcerpt: '£74.99',
    availability: 'available',
    availabilityExcerpt: 'in stock',
    variant: 'Nike Air Max 90; size 8',
    variantExcerpt: 'Nike Air Max 90 size 8',
    conflictingFacts: false,
    ...overrides,
  };
}

function shoeSnapshot(claim: string, url = 'https://shop.example/products/nike-air-max-90', at = retrievedAt, overrides: Partial<SearchWatchClaim> = {}) {
  const query = 'Notify me when "Nike Air Max 90" size 8 is under £80 and in stock in London.';
  return buildSearchWatchSnapshot(research([citation(url, 'Nike Air Max 90 listing', claim)], at), query, [extractedClaim(url, claim, overrides)]);
}

test('canonical public URLs remove tracking/fragments and deduplicate one source item', () => {
  assert.equal(
    canonicalPublicSearchUrl('https://shop.example/item?utm_source=newsletter&color=blue#reviews'),
    'https://shop.example/item?color=blue',
  );
  for (const url of [
    'http://shop.example/item',
    'https://user:pass@shop.example/item',
    'https://shop.example:444/item',
    'https://shop.example/item\n',
  ]) assert.throws(() => canonicalPublicSearchUrl(url), /public HTTPS URL/);
  assert.equal(canonicalPublicSearchUrl('https://shop.example.evil.test/item'), 'https://shop.example.evil.test/item', 'search results may be hosted on any public HTTPS domain');

  const query = 'Notify me when "Nike Air Max 90" size 8 is under £80 and in stock in London.';
  const items = buildSearchWatchSnapshot(research([
    citation('https://shop.example/item?utm_source=feed#reviews', 'Nike listing', 'Nike Air Max 90 size 8 in London, in stock for £74.99. Updated 28 October 2026.'),
    citation('https://shop.example/item?fbclid=tracking', 'Nike listing mirror', 'Same Nike Air Max 90 size 8 listing in London at £74.99. Updated 28 October 2026.'),
  ]), query, [
    extractedClaim('https://shop.example/item?utm_source=feed#reviews', 'Nike Air Max 90 size 8 in London, in stock for £74.99. Updated 28 October 2026.', { updatedAt:'2026-10-28T00:00:00.000Z', updatedAtExcerpt:'Updated 28 October 2026' }),
    extractedClaim('https://shop.example/item?fbclid=tracking', 'Same Nike Air Max 90 size 8 listing in London at £74.99. Updated 28 October 2026.', { updatedAt:'2026-10-28T00:00:00.000Z', updatedAtExcerpt:'Updated 28 October 2026' }),
  ]);
  assert.equal(items.items.length, 1);
  assert.equal(items.items[0]!.id, 'https://shop.example/item');
  assert.equal(items.evidenceLevel, 'search_cited');
  assert.match(items.coverage, /not a direct page read/);
});

test('exact model and size are checked separately; a citation repeating only the user threshold is not a price', () => {
  const query = 'Notify me when "Nike Air Max 90" size 8 is under £80 and in stock in London.';
  const echoed = shoeSnapshot('A Nike Air Max 90 size 8 deal may be available in London under £80. Updated 29 October 2026.', undefined, undefined, { priceAmount:null, priceCurrency:'unknown', priceExcerpt:null });
  const echoedItem = echoed.items[0]!;
  assert.equal(echoedItem.price, null, 'the query threshold cannot be copied into the result as a price');
  assert.equal(echoedItem.evidenceLevel, 'search_cited');
  assert.equal(qualifySearchWatchItem(echoedItem, query, watchStartedAt, now).eligible, false);

  const exact = shoeSnapshot('Nike Air Max 90 size 8 is in stock in London for £74.99. Updated 29 October 2026.');
  const exactItem = exact.items[0]!;
  assert.equal(exactItem.price?.value.amount, 74.99);
  assert.equal(exactItem.price?.value.currency, 'GBP');
  assert.equal(exactItem.availability?.value.state, 'available');
  assert.equal(exactItem.variant?.value, 'Nike Air Max 90; size 8');
  assert.equal(exactItem.price?.value.unit, 'unknown', 'a non-recurring product query without a requested cadence remains unit-agnostic');
  assert.equal(qualifySearchWatchItem(exactItem, query, watchStartedAt, now).eligible, true);

  const wrongCurrency = shoeSnapshot('Nike Air Max 90 size 8 is available in London for €74.99. Updated 29 October 2026.', undefined, undefined, { priceCurrency:'EUR', priceExcerpt:'€74.99' });
  assert.equal(qualifySearchWatchItem(wrongCurrency.items[0]!, query, watchStartedAt, now).eligible, false);
  const soldOut = shoeSnapshot('Nike Air Max 90 size 8 is sold out in London for £74.99. Updated 29 October 2026.', undefined, undefined, { availability:'unavailable', availabilityExcerpt:'sold out' });
  assert.equal(qualifySearchWatchItem(soldOut.items[0]!, query, watchStartedAt, now).eligible, false);
});

test('rental prices with different billing periods are never numerically compared', () => {
  const query = 'Track student rooms for rent in London under £1,000/month.';
  const weeklyUrl = 'https://rentals.example/listings/room-250-week';
  const weeklyClaim = 'Student room for rent in London for £250 per week. Updated 29 October 2026.';
  const weekly = buildSearchWatchSnapshot(research([
    citation(weeklyUrl, 'Student room for rent', weeklyClaim),
  ]), query, [extractedClaim(weeklyUrl, weeklyClaim, {
    title:'Student room for rent', summary:weeklyClaim,
    publishedAt:null, publishedAtExcerpt:null,
    updatedAt:'2026-10-29T00:00:00.000Z', updatedAtExcerpt:'Updated 29 October 2026',
    location:'London', locationExcerpt:'London',
    priceAmount:250, priceCurrency:'GBP', priceUnit:'week', priceExcerpt:'£250 per week',
    availability:'unknown', availabilityExcerpt:null, variant:null, variantExcerpt:null,
  })]).items[0]!;
  const mismatch = qualifySearchWatchItem(weekly, query, watchStartedAt, now);
  assert.equal(mismatch.eligible, false);
  assert.match(mismatch.reason || '', /period does not match/i);

  const monthlyUrl = 'https://rentals.example/listings/room-900-month';
  const monthlyClaim = 'Student room for rent in London for £900 per month. Updated 29 October 2026.';
  const monthly = buildSearchWatchSnapshot(research([
    citation(monthlyUrl, 'Student room for rent', monthlyClaim),
  ]), query, [extractedClaim(monthlyUrl, monthlyClaim, {
    title:'Student room for rent', summary:monthlyClaim,
    publishedAt:null, publishedAtExcerpt:null,
    updatedAt:'2026-10-29T00:00:00.000Z', updatedAtExcerpt:'Updated 29 October 2026',
    location:'London', locationExcerpt:'London',
    priceAmount:900, priceCurrency:'GBP', priceUnit:'month', priceExcerpt:'£900 per month',
    availability:'unknown', availabilityExcerpt:null, variant:null, variantExcerpt:null,
  })]).items[0]!;
  assert.equal(qualifySearchWatchItem(monthly, query, watchStartedAt, now).eligible, true);
});

test('topic relevance and source freshness reject adjacent or stale results', () => {
  const query = 'Track Taylor Swift concerts in London daily.';
  const unrelatedUrl = 'https://news.example/student-rentals';
  const unrelatedClaim = 'A guide to student rooms in London was published 29 October 2026.';
  const unrelated = buildSearchWatchSnapshot(research([
    citation('https://news.example/student-rentals', 'Student rental guide', 'A guide to student rooms in London was published 29 October 2026.'),
  ]), query, [extractedClaim(unrelatedUrl, unrelatedClaim, { title:'Student rental guide', summary:unrelatedClaim, priceAmount:null, priceCurrency:'unknown', priceExcerpt:null, availability:'unknown', availabilityExcerpt:null, variant:null, variantExcerpt:null, location:'London', locationExcerpt:'London' })]).items[0]!;
  assert.equal(qualifySearchWatchItem(unrelated, query, watchStartedAt, now).eligible, false);

  const staleUrl = 'https://news.example/taylor-archive';
  const staleClaim = 'Taylor Swift played a concert in London. Published 10 May 2025.';
  const stale = buildSearchWatchSnapshot(research([
    citation('https://news.example/taylor-archive', 'Taylor Swift London concert archive', 'Taylor Swift played a concert in London. Published 10 May 2025.'),
  ]), query, [extractedClaim(staleUrl, staleClaim, { title:'Taylor Swift London concert archive', summary:staleClaim, publishedAt:'2025-05-10T00:00:00.000Z', publishedAtExcerpt:'Published 10 May 2025', eventDate:'2025-05-10T00:00:00.000Z', eventDateExcerpt:'played a concert in London' })]).items[0]!;
  assert.equal(qualifySearchWatchItem(stale, query, watchStartedAt, now).eligible, false);

  const undatedUrl = 'https://news.example/taylor';
  const undatedClaim = 'Taylor Swift has announced a concert in London.';
  const undated = buildSearchWatchSnapshot(research([
    citation('https://news.example/taylor', 'Taylor Swift London concert', 'Taylor Swift has announced a concert in London.'),
  ]), query, [extractedClaim(undatedUrl, undatedClaim, { title:'Taylor Swift London concert', summary:undatedClaim, publishedAt:null, publishedAtExcerpt:null, eventDate:'2026-11-15T00:00:00.000Z', eventDateExcerpt:'15 November 2026' })]).items[0]!;
  assert.equal(qualifySearchWatchItem(undated, query, watchStartedAt, now).eligible, true, 'an exact future event date can establish an event result without a publication timestamp');

  const undatedPostQuery = 'Track student housing news in London weekly.';
  const undatedPostUrl = 'https://news.example/student-housing';
  const undatedPostClaim = 'A new student housing platform launches in London.';
  const undatedPost = buildSearchWatchSnapshot(research([
    citation(undatedPostUrl, 'Student housing platform launches', undatedPostClaim),
  ]), undatedPostQuery, [extractedClaim(undatedPostUrl, undatedPostClaim, {
    title:'Student housing platform launches', summary:undatedPostClaim,
    publishedAt:null, publishedAtExcerpt:null, updatedAt:null, updatedAtExcerpt:null,
    eventDate:null, eventDateExcerpt:null, location:'London', locationExcerpt:'London',
    priceAmount:null, priceCurrency:'unknown', priceExcerpt:null,
    availability:'unknown', availabilityExcerpt:null, variant:null, variantExcerpt:null,
  })]).items[0]!;
  assert.match(qualifySearchWatchItem(undatedPost, undatedPostQuery, watchStartedAt, now).reason || '', /date unknown/i);
});

test('generic city or student overlap cannot qualify a non-rental result for a London rental watch', () => {
  const query = 'Track student rentals near Camden in London this month.';
  const url = 'https://events.example/student-welcome';
  const claim = 'London student society is holding a welcome event near Camden this month. Published 29 October 2026.';
  const item = buildSearchWatchSnapshot(research([
    citation(url, 'London student society welcome event', claim),
  ]), query, [extractedClaim(url, claim, {
    title:'London student society welcome event', summary:claim,
    publishedAt:'2026-10-29T00:00:00.000Z', publishedAtExcerpt:'Published 29 October 2026',
    location:'Camden', locationExcerpt:'Camden',
    priceAmount:null, priceCurrency:'unknown', priceExcerpt:null,
    availability:'unknown', availabilityExcerpt:null, variant:null, variantExcerpt:null,
  })]).items[0]!;
  assert.equal(qualifySearchWatchItem(item, query, watchStartedAt, now).eligible, false);
});

test('only semantic fact changes produce repeat alerts, independent of wording, retrieval time or result order', () => {
  const query = 'Notify me when "Nike Air Max 90" size 8 is under £80 and in stock in London.';
  const first = shoeSnapshot('Nike Air Max 90 size 8 is in stock in London for £74.99. Updated 29 October 2026.');
  const reworded = shoeSnapshot('The Nike Air Max 90, size 8, can be bought in London for £74.99 and is in stock. Updated 30 October 2026.', 'https://shop.example/products/nike-air-max-90?utm_campaign=again', '2026-10-29T11:00:00.000Z', { summary:'The Nike Air Max 90, size 8, can be bought in London for £74.99 and is in stock. Updated 30 October 2026.', updatedAt:'2026-10-30T00:00:00.000Z', updatedAtExcerpt:'Updated 30 October 2026' });
  assert.equal(first.items[0]!.contentHash, reworded.items[0]!.contentHash);
  assert.deepEqual(changedSearchWatchItems(first.items, reworded.items, query, watchStartedAt, now).changed, []);

  const secondProduct = shoeSnapshot('Nike Air Max 90 size 8 is in stock in London for £74.99. Updated 29 October 2026.', 'https://shop.example/products/another-nike');
  const reordered = changedSearchWatchItems(first.items, [...secondProduct.items, ...reworded.items], query, watchStartedAt, now);
  assert.deepEqual(reordered.changed.map(item => item.id), ['https://shop.example/products/another-nike']);

  const newPrice = shoeSnapshot('Nike Air Max 90 size 8 is in stock in London for £69.99. Updated 29 October 2026.', undefined, undefined, { priceAmount:69.99, priceExcerpt:'£69.99' });
  assert.deepEqual(changedSearchWatchItems(first.items, newPrice.items, query, watchStartedAt, now).changed.map(item => item.price?.value.amount), [69.99]);
});

test('event dates are distinct from publication timestamps and semantic date changes are detectable', () => {
  const query = 'Track official concerts by Mitski in London this month and alert me when dates change.';
  const beforeUrl='https://venue.example/mitski';
  const beforeClaim='Mitski will play London on 15 November 2026. Published 20 October 2026.';
  const before = buildSearchWatchSnapshot(research([
    citation(beforeUrl, 'Mitski at Example Hall', beforeClaim),
  ]), query, [extractedClaim(beforeUrl, beforeClaim, { title:'Mitski at Example Hall', summary:beforeClaim, publishedAt:'2026-10-20T00:00:00.000Z', publishedAtExcerpt:'Published 20 October 2026', eventDate:'2026-11-15T00:00:00.000Z', eventDateExcerpt:'15 November 2026', updatedAt:null, updatedAtExcerpt:null, location:'London', locationExcerpt:'London', priceAmount:null, priceCurrency:'unknown', priceExcerpt:null, availability:'unknown', availabilityExcerpt:null, variant:null, variantExcerpt:null })]).items[0]!;
  const afterClaim='Mitski will play London on 18 November 2026. Published 20 October 2026.';
  const after = buildSearchWatchSnapshot(research([
    citation(beforeUrl, 'Mitski at Example Hall', afterClaim),
  ], '2026-10-30T10:00:00.000Z'), query, [extractedClaim(beforeUrl, afterClaim, { title:'Mitski at Example Hall', summary:afterClaim, publishedAt:'2026-10-20T00:00:00.000Z', publishedAtExcerpt:'Published 20 October 2026', eventDate:'2026-11-18T00:00:00.000Z', eventDateExcerpt:'18 November 2026', updatedAt:null, updatedAtExcerpt:null, location:'London', locationExcerpt:'London', priceAmount:null, priceCurrency:'unknown', priceExcerpt:null, availability:'unknown', availabilityExcerpt:null, variant:null, variantExcerpt:null })]).items[0]!;
  assert.equal(before.eventDate?.value, '2026-11-15T00:00:00.000Z');
  assert.equal(after.eventDate?.value, '2026-11-18T00:00:00.000Z');
  assert.notEqual(before.contentHash, after.contentHash);
});

test('an explicit event month accepts an exact in-month date and rejects an event outside the requested month', () => {
  const query = 'Track pop-up markets in London for November 2026 and notify me with exact dates.';
  const inMonthUrl = 'https://market.example/london-november';
  const inMonthClaim = 'London pop-up market on 14 November 2026. Published 29 October 2026.';
  const inMonth = buildSearchWatchSnapshot(research([
    citation(inMonthUrl, 'London pop-up market', inMonthClaim),
  ]), query, [extractedClaim(inMonthUrl, inMonthClaim, {
    title:'London pop-up market', summary:inMonthClaim,
    publishedAt:'2026-10-29T00:00:00.000Z', publishedAtExcerpt:'Published 29 October 2026',
    eventDate:'2026-11-14T00:00:00.000Z', eventDateExcerpt:'14 November 2026',
    location:'London', locationExcerpt:'London',
    priceAmount:null, priceCurrency:'unknown', priceExcerpt:null,
    availability:'unknown', availabilityExcerpt:null, variant:null, variantExcerpt:null,
  })]).items[0]!;
  assert.equal(qualifySearchWatchItem(inMonth, query, watchStartedAt, now).eligible, true);

  const outsideUrl = 'https://market.example/london-december';
  const outsideClaim = 'London pop-up market announced during November 2026 will take place on 2 December 2026. Published 29 October 2026.';
  const outside = buildSearchWatchSnapshot(research([
    citation(outsideUrl, 'London pop-up market', outsideClaim),
  ]), query, [extractedClaim(outsideUrl, outsideClaim, {
    title:'London pop-up market', summary:outsideClaim,
    publishedAt:'2026-10-29T00:00:00.000Z', publishedAtExcerpt:'Published 29 October 2026',
    eventDate:'2026-12-02T00:00:00.000Z', eventDateExcerpt:'2 December 2026',
    location:'London', locationExcerpt:'London',
    priceAmount:null, priceCurrency:'unknown', priceExcerpt:null,
    availability:'unknown', availabilityExcerpt:null, variant:null, variantExcerpt:null,
  })]).items[0]!;
  const rejected = qualifySearchWatchItem(outside, query, watchStartedAt, now);
  assert.equal(rejected.eligible, false);
  assert.match(rejected.reason || '', /requested time window/i);
});

test('a month used as a date filter cannot replace the explicit city as the requested location', () => {
  const query = 'Monitor London pop-up markets in November 2026 across multiple independent organizer and venue sources; alert me when exact event dates, locations, prices or ticketing change.';
  const url = 'https://market.example/london-pop-up';
  const claim = 'London pop-up market at Example Hall on 14 November 2026. Entry is free. Published 29 October 2026.';
  const item = buildSearchWatchSnapshot(research([
    citation(url, 'London pop-up market at Example Hall', claim),
  ]), query, [extractedClaim(url, claim, {
    title:'London pop-up market at Example Hall', summary:claim,
    publishedAt:'2026-10-29T00:00:00.000Z', publishedAtExcerpt:'Published 29 October 2026',
    eventDate:'2026-11-14T00:00:00.000Z', eventDateExcerpt:'14 November 2026',
    location:'London', locationExcerpt:'London',
    priceAmount:0, priceCurrency:'GBP', priceExcerpt:'Entry is free',
    availability:'unknown', availabilityExcerpt:null,
  })]).items[0]!;
  const result = qualifySearchWatchItem(item, query, watchStartedAt, now);
  assert.equal(result.eligible, true);
});

test('an artist name before concerts is not guessed to be a location without a preposition', () => {
  const query = 'Watch Blackpink concerts.';
  const url = 'https://artist.example.com/blackpink';
  const claim = 'BLACKPINK is scheduled to perform on 14 November 2026. Published 29 October 2026.';
  const item = buildSearchWatchSnapshot(research([
    citation(url, 'BLACKPINK concert announcement', claim),
  ]), query, [extractedClaim(url, claim, {
    title:'BLACKPINK concert announcement', summary:claim,
    publishedAt:'2026-10-29T00:00:00.000Z', publishedAtExcerpt:'Published 29 October 2026',
    eventDate:'2026-11-14T00:00:00.000Z', eventDateExcerpt:'14 November 2026',
    location:null, locationExcerpt:null,
    priceAmount:null, priceCurrency:'unknown', priceExcerpt:null,
    availability:'unknown', availabilityExcerpt:null, variant:null, variantExcerpt:null,
  })]).items[0]!;
  assert.equal(qualifySearchWatchItem(item, query, watchStartedAt, now).eligible, true);
});

test('one canonical organizer URL can retain and qualify two distinct dated event occurrences', () => {
  const query = 'Monitor Mitski concerts in London for November 2026 and alert me when dates change.';
  const url = 'https://venue.example/mitski?utm_source=search#events';
  const rows = [
    { title:'Mitski at Royal Albert Hall', eventDate:'2026-11-14T19:00:00.000Z', dateExcerpt:'14 November 2026', summary:'Mitski performs at Royal Albert Hall in London on 14 November 2026.' },
    { title:'Mitski at O2 Academy Brixton', eventDate:'2026-11-21T19:00:00.000Z', dateExcerpt:'21 November 2026', summary:'Mitski performs at O2 Academy Brixton in London on 21 November 2026.' },
    { title:'Mitski’s Royal Albert Hall show', eventDate:'2026-11-14T19:00:00.000Z', dateExcerpt:'14 November 2026', summary:'The Royal Albert Hall in London hosts Mitski on 14 November 2026.' },
  ];
  const citations = rows.map(row => citation(url, row.title, row.summary));
  const claims = rows.map(row => extractedClaim(url, row.summary, {
    title:row.title, summary:row.summary,
    publishedAt:'2026-10-20T00:00:00.000Z', publishedAtExcerpt:'Published 20 October 2026',
    eventDate:row.eventDate, eventDateExcerpt:row.dateExcerpt,
    location:'London', locationExcerpt:'London',
    priceAmount:null, priceCurrency:'unknown', priceExcerpt:null,
    availability:'unknown', availabilityExcerpt:null, variant:null, variantExcerpt:null,
  }));
  const snapshot = buildSearchWatchSnapshot(research(citations), query, claims);
  assert.equal(snapshot.items.length, 2);
  assert.equal(new Set(snapshot.items.map(item => item.id)).size, 2);
  assert.ok(snapshot.items.every(item => item.url === 'https://venue.example/mitski'));
  assert.deepEqual(snapshot.items.map(item => item.eventDate?.value).sort(), ['2026-11-14T19:00:00.000Z','2026-11-21T19:00:00.000Z']);
  assert.deepEqual(snapshot.items.map(item => item.location?.value), ['London','London']);
  assert.match(snapshot.coverage,/1 unique cited pages/);
  assert.ok(snapshot.items.every(item => qualifySearchWatchItem(item, query, watchStartedAt, now).eligible));
});

test('separates monitoring cadence from price periods and respects ISO currency before the threshold', () => {
  const item = shoeSnapshot('Nike Air Max 90 size 8 in stock in London.').items[0];
  assert.equal(qualifySearchWatchItem(item, 'Check Nike shoes under GBP 80 daily', watchStartedAt, now).eligible, true);
  assert.equal(qualifySearchWatchItem(item, 'Check Nike shoes under EUR 80', watchStartedAt, now).eligible, false);
  assert.equal(qualifySearchWatchItem(item, 'Check Nike shoes under GBP 60', watchStartedAt, now).eligible, false);
});

test('exact shoe sizes keep their sizing system and fractional part', () => {
  const url = 'https://shop.example/products/synthetic';
  const query = 'Watch "Nike Air Max" UK size 8 under £80';
  const offer = (variant: string) => buildSearchWatchSnapshot(research([citation(url,'Nike Air Max',variant)]), query, [extractedClaim(url,variant,{variant,variantExcerpt:variant})]).items[0];
  for (const variant of ['Nike Air Max US size 8','Nike Air Max UK size 8.5','Nike Air Max size 8']) {
    assert.equal(qualifySearchWatchItem(offer(variant),query,watchStartedAt,now).eligible,false,variant);
  }
  assert.equal(qualifySearchWatchItem(offer('Nike Air Max UK size 8'),query,watchStartedAt,now).eligible,true);
});

test('a delivered-price watch needs explicit evidence for the delivered amount', () => {
  const query = 'Watch Nike trainers under £80 delivered';
  const offer = (priceExcerpt: string) => shoeSnapshot('Nike trainers in stock.',undefined,undefined,{priceExcerpt}).items[0];
  for(const evidence of ['£74.99','£74.99 plus delivery','£74.99 plus £8 delivery','£74.99 delivered before fees','£74.99, free delivery on orders over £100']) {
    assert.equal(qualifySearchWatchItem(offer(evidence),query,watchStartedAt,now).eligible,false,evidence);
  }
  assert.equal(qualifySearchWatchItem(offer('£74.99 plus £4.99 standard delivery'),query,watchStartedAt,now).eligible,true);
  assert.equal(qualifySearchWatchItem(offer('£74.99 plus $1 delivery'),query,watchStartedAt,now).eligible,false);
  assert.equal(qualifySearchWatchItem(offer('£74.99 delivered'),query,watchStartedAt,now).eligible,true);
  assert.equal(qualifySearchWatchItem(offer('£74.99 with free delivery'),query,watchStartedAt,now).eligible,true);
});

test('offers from the same page cannot borrow a different shoe size’s price, stock, or model number', () => {
  const url = 'https://shop.example/trainers';
  const query = 'Watch "Nike Air Max 90" UK size 8 under £80 and in stock';
  const source = research([citation(url,'Nike Air Max 90 offers','Sizes listed separately.')]);
  const offer = (variant: string, fields: Partial<SearchWatchClaim>) => extractedClaim(url,variant,{variant,variantExcerpt:variant,...fields});
  const matching = offer('Nike Air Max 90 UK size 8',{priceAmount:null,priceExcerpt:null});
  const other = offer('Nike Air Max 90 UK size 7',{});
  const wrongModel = offer('Nike Air Max 900 UK size 8',{});
  for (const claims of [[matching,other],[other,matching],[wrongModel]]) {
    const result = buildSearchWatchSnapshot(source,query,claims).items[0];
    assert.equal(qualifySearchWatchItem(result,query,watchStartedAt,now).eligible,false);
  }
  const ready = offer('Nike Air Max 90 UK size 8',{});
  const soldOut = offer('Nike Air Max 90 UK size 7',{availability:'unavailable',availabilityExcerpt:'out of stock'});
  for (const claims of [[ready,soldOut],[soldOut,ready]]) {
    assert.equal(qualifySearchWatchItem(buildSearchWatchSnapshot(source,query,claims).items[0],query,watchStartedAt,now).eligible,true);
  }
});

test('two different delivery totals for the same item cannot qualify under either ordering', () => {
  const url = 'https://shop.example/offer';
  const query = 'Watch Nike Air Max 90 under £80 delivered';
  const store = research([citation(url,'Nike Air Max 90','Retailer quotes')]);
  const prices = ['£74.99 plus £2 standard delivery','£74.99 plus £9 standard delivery'];
  for (const order of [prices,prices.toReversed()]) {
    const items = buildSearchWatchSnapshot(store,query,order.map(priceExcerpt=>extractedClaim(url,'Nike Air Max 90',{priceExcerpt}))).items;
    assert.equal(items.length,1);
    assert.equal(qualifySearchWatchItem(items[0],query,watchStartedAt,now).eligible,false);
  }
});
