/** Deterministic formatting for an observed watch change; source text remains data. */
function compact(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/gu, ' ').trim();
  const characters = Array.from(clean);
  return characters.length > max ? characters.slice(0, max - 1).join('').trimEnd() + '…' : clean;
}

/** Return an exact excerpt from the new snapshot around the first differing word. */
export function updatedPageExcerpt(previous: string, current: string): string | null {
  const before = previous.split(/\s+/u).filter(Boolean), after = current.split(/\s+/u).filter(Boolean);
  let index = 0;
  while (index < before.length && index < after.length && before[index] === after[index]) index++;
  if (index === before.length && index === after.length) return null;
  // Only deletions at the end have no changed text to display in the new page.
  if (index >= after.length) return null;
  return compact(after.slice(Math.max(0, index - 4), index + 12).join(' '), 200) || null;
}

export function formatWatchAlert(input: { title: string; sourceTitle: string; sourceUrl: string | null; refreshedAt: number | null; excerpt?: string | null }): string {
  const title = compact(input.title, 120) || 'Watched source';
  const sourceTitle = compact(input.sourceTitle, 120) || 'Source';
  const timestamp = input.refreshedAt !== null && Number.isFinite(new Date(input.refreshedAt).getTime()) ? new Date(input.refreshedAt).toISOString() : null;
  const excerpt = compact(input.excerpt, 200);
  let governmentSource = false;
  try { governmentSource = !!input.sourceUrl && ['www.gov.uk','www.gov.scot','www.gov.wales'].includes(new URL(input.sourceUrl).hostname); } catch { /* A missing source has no licence line. */ }
  return [
    'Watch update',
    title,
    '',
    `${sourceTitle} has changed.`,
    ...(excerpt ? [`Updated page excerpt: ${excerpt}`] : []),
    timestamp ? `Source checked: ${timestamp}` : 'Source refresh time is unavailable.',
    ...(input.sourceUrl ? [`Source: ${input.sourceUrl}`] : []),
    ...(governmentSource ? ['Contains public sector information licensed under the Open Government Licence v3.0: https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/'] : []),
  ].join('\n');
}

export function formatApplePriceAlert(input: { title: string; pricePence: number; thresholdPence: number; sourceUrl: string; checkedAt: number }): string {
  const money = (value: number) => `£${(value / 100).toFixed(2)}`;
  return ['Price alert', compact(input.title, 120) || 'App Store listing', '', `GB listing price: ${money(input.pricePence)}`, `Your threshold: below ${money(input.thresholdPence)}`, 'Subscriptions and in-app purchases are excluded.', `Source checked: ${new Date(input.checkedAt).toISOString()}`, `Source: ${input.sourceUrl}`].join('\n');
}

export function formatGovNewsAlert(input: { topic: string; items: { title:string; url:string; updatedAt:string }[]; checkedAt: number; sourceUrl: string }): string {
  const visible = input.items.slice(0, 5);
  return ['GOV.UK news update', `Topic: ${compact(input.topic, 100)}`, '', ...visible.flatMap(item => [`• ${compact(item.title, 240)}`, `  ${item.url}`]), ...(input.items.length > visible.length ? [`${input.items.length - visible.length} more matching entries are in the feed.`] : []), '', 'Coverage: latest 20 feed entries; exact phrase match.', `Source checked: ${new Date(input.checkedAt).toISOString()}`, `Feed: ${input.sourceUrl}`, 'Contains public sector information licensed under the Open Government Licence v3.0: https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/'].join('\n');
}
import { deliveredAmount, needsDeliveredPrice, type SearchWatchItem } from './public-search-watch';
import type { PublisherFeedItem } from './publisher-feed';
import type { MastodonWatchItem } from './mastodon-watch';
import type { BlueskyWatchItem } from './bluesky-watch';


/** A restrained digest of citation-linked public search matches, never a verified price/stock alert. */
export function formatPublicSearchDigest(input: { query:string; items:SearchWatchItem[]; checkedAt:number; coverage:string; currentMatches?:boolean }): string {
  const rows=input.items.slice(0,5).flatMap(item=>[
    `• ${compact(item.title,180)}`,
    ...(item.eventDate ? [`  Event date: ${item.eventDate.value.slice(0,10)}`] : []),
    ...(item.location ? [`  Place: ${compact(item.location.value,100)}`] : []),
    ...(item.price ? [`  ${item.price.value.amount===0&&item.price.value.unit==='one_time'&&/\b(?:entry|admission|ticket)\b/iu.test(item.price.claimExcerpt)?'Free entry/admission listed (search summary)':`Search summary reports: ${item.price.value.currency==='unknown'?`${item.price.value.amount} (currency not stated)`:item.price.value.currency+' '+item.price.value.amount}${item.price.value.unit==='unknown'?'':item.price.value.unit==='one_time'?' (one-time)':` per ${item.price.value.unit}`}`}`] : []),
    ...(item.price && needsDeliveredPrice(input.query) && deliveredAmount(item.price) !== null ? [`  Including delivery: ${item.price.value.currency} ${deliveredAmount(item.price)!.toFixed(2)}`] : []),
    ...(item.availability ? [`  Search summary reports: ${item.availability.value.state.replace('_',' ')}`] : []),
    `  Why it matched: ${compact(item.summary,320) || 'The cited result matched the watch topic.'}`,
    `  Source: ${item.url}`,
  ]);
  return [input.currentMatches?'Quick heads-up 👀 Current matches for your watch:':'Quick heads-up 👀 New or changed search results for your watch:',compact(input.query,180),'',...(rows.length?rows:['No qualifying cited matches on this check.']),...(input.items.length>5?[`${input.items.length-5} more matches are available in the watch results.`]:[]),'',`Checked: ${new Date(input.checkedAt).toISOString()}`,`Coverage: ${compact(input.coverage,500)}`,'Prices and availability are search-summary claims, not direct page verification. Publicly indexed social results may be incomplete.'].join('\n');
}

/** Preserve publisher feed titles verbatim and pair every title with its original article link. */
export function formatPublisherFeedAlert(input:{publisher:string;feedTitle:string;feedUrl:string;items:PublisherFeedItem[];checkedAt:number;query?:string|null;currentMatches?:boolean}):string {
  const visible=input.items.slice(0,5);
  return [
    input.publisher==='Vortex Jazz Club' ? (input.currentMatches?'Current Vortex Jazz Club listings':'Vortex Jazz Club event update') : input.publisher==='WordPress.com' ? (input.currentMatches?'Current WordPress.com posts':'New WordPress.com posts') : input.publisher==='U.S. Securities and Exchange Commission' ? (input.currentMatches?'Current company filings':'New company filing') : input.publisher==='European Central Bank' ? (input.currentMatches?'Current ECB information':'ECB watch update') : input.publisher==='OpenLigaDB' ? (input.currentMatches?'Current fixture and score information':'Team fixture or score update') : input.publisher==='YouTube' ? (input.currentMatches?'Current YouTube uploads':'New YouTube uploads') : (input.currentMatches?'Publisher feed matches':'New publisher feed items'),
    input.publisher === 'WordPress.com' ? compact(input.feedTitle,140) : input.publisher,
    ...(input.query?[`Topic: ${compact(input.query,160)}`]:[]),
    '',
    ...visible.flatMap(item=>[`• ${item.title}`,...(input.publisher==='Vortex Jazz Club'?[`  ${item.summary}`]:[]),`  ${item.url}`,...(item.publishedAt?[`  Published: ${item.publishedAt}`]:[])]),
    ...(input.items.length>visible.length?[`${input.items.length-visible.length} more items are in the feed.`]:[]),
    '',
    input.publisher==='Vortex Jazz Club' ? 'Source: official Vortex Jazz Club events calendar. Open the event page for doors, performance time and admission.' : input.publisher==='WordPress.com' ? 'Source: WordPress.com public posts API. Open the original post for its publisher’s full text.' : input.publisher==='U.S. Securities and Exchange Commission' ? 'Source: SEC EDGAR submissions. Open the filing for the original report.' : input.publisher==='European Central Bank' ? 'Source: European Central Bank. Reference rates are published on TARGET working days and can differ from trading prices.' : input.publisher==='OpenLigaDB' ? 'Data from OpenLigaDB · ODbL 1.0 · https://opendatacommons.org/licenses/odbl/1-0/' : input.publisher==='YouTube' ? 'Source: the selected YouTube channel. Open a video to watch it.' : `${input.publisher} RSS. Titles are shown as supplied by the publisher; open the article for full content.`,
    `Checked: ${new Date(input.checkedAt).toISOString()}`,
    `Feed: ${input.feedUrl}`,
  ].join('\n');
}

/** A bounded public Mastodon digest; each excerpt is paired with its stable status permalink. */
export function formatMastodonDigest(input:{handle:string;items:MastodonWatchItem[];checkedAt:number;currentMatches?:boolean}):string {
  const visible=input.items.slice(0,8);
  return [
    input.currentMatches?'Current Mastodon statuses':'New or edited Mastodon statuses',
    compact(input.handle,80),
    '',
    ...visible.flatMap(item=>[
      `• ${item.summary?compact(item.summary,320):'Public status'}`,
      ...(item.createdAt?[`  Published: ${item.createdAt}`]:[]),
      `  ${item.url}`,
    ]),
    ...(input.items.length>visible.length?[`${input.items.length-visible.length} more statuses are in the watch results.`]:[]),
    '',
    'Public statuses from this mastodon.social account only. Replies and boosts are excluded; older and deleted statuses may be missed.',
    `Checked: ${new Date(input.checkedAt).toISOString()}`,
  ].join('\n');
}

/** A bounded public Bluesky digest paired with DID-stable post permalinks. */
export function formatBlueskyDigest(input:{handle:string;items:BlueskyWatchItem[];checkedAt:number;currentMatches?:boolean}):string {
  const visible=input.items.slice(0,8);
  return [
    input.currentMatches?'Current Bluesky posts':'New or edited Bluesky posts',
    compact(input.handle,100),
    '',
    ...visible.flatMap(item=>[
      `• ${item.summary?compact(item.summary,320):'Public post'}`,
      ...(item.createdAt?[`  Published: ${item.createdAt}`]:[]),
      `  ${item.url}`,
    ]),
    ...(input.items.length>visible.length?[`${input.items.length-visible.length} more posts are in the watch results.`]:[]),
    '',
    'Public posts from this exact Bluesky account identity only. Replies and reposts are excluded; older and deleted posts may be missed.',
    `Checked: ${new Date(input.checkedAt).toISOString()}`,
  ].join('\n');
}
