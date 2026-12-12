import { robotsAllow, robotsDelayMs, publicPageText } from './public-page-watch';
import { INVALID_FEED_TEXT as INVALID_TEXT, feedXmlLimits, parseFeedXml, readFeedUtf8, type XmlNode } from './feed-xml';

/** Public GOV.UK Atom feeds reviewed for monitoring. */
export const GOV_NEWS_FEED = 'https://www.gov.uk/search/news-and-communications.atom';
export const GOV_APPRENTICESHIPS_FEED = `${GOV_NEWS_FEED}?topic=aaeb7f58-d410-4c42-8775-05b0bdeceeea`;
const ORIGIN = 'https://www.gov.uk';
const MAX_FEED_BYTES = feedXmlLimits.govuk.bytes;
const MAX_ROBOTS_BYTES = 64_000;
const MAX_ITEMS = 20;
const READ_ERRORS = {
  size: 'GOV.UK response exceeds the size limit.',
  empty: 'GOV.UK returned an empty response.',
  encoding: 'GOV.UK returned invalid UTF-8.',
};
export type GovNewsItem = { id: string; title: string; url: string; summary: string; updatedAt: string; source: 'GOV.UK' };
export type GovNewsResult = { items: GovNewsItem[]; checkedAt: number; sourceUrl: typeof GOV_NEWS_FEED; coverage: string; crawlDelayMs: number };
export type GovApprenticeshipNewsItem = Omit<GovNewsItem, 'summary'>;
export type GovApprenticeshipNewsResult = Omit<GovNewsResult, 'items' | 'sourceUrl' | 'coverage'> & { items: GovApprenticeshipNewsItem[]; sourceUrl: typeof GOV_APPRENTICESHIPS_FEED; coverage: string };
function requiredText(entry: XmlNode, name: string, limit: number): string {
  const matches = entry.children.filter(child => child.name === name);
  if (matches.length !== 1 || matches[0].children.length) throw new Error(`The GOV.UK feed has an invalid ${name}.`);
  const value = matches[0].text.replace(/\s+/gu, ' ').trim();
  if (!value || value.length > limit || INVALID_TEXT.test(value)) throw new Error(`The GOV.UK feed has an invalid ${name}.`);
  return value;
}
function validDate(value: string): boolean {
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,9})?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute, second, zone] = match;
  const y=Number(year), m=Number(month), d=Number(day), h=Number(hour), min=Number(minute), sec=Number(second);
  if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate() || h > 23 || min > 59 || sec > 59) return false;
  if (zone !== 'Z' && (Number(zone.slice(1,3)) > 23 || Number(zone.slice(4,6)) > 59)) return false;
  return Number.isFinite(Date.parse(value));
}

function parseGovFeed(xml: string, topic: string, expectedSelf?: string): GovNewsItem[] {
  if (typeof topic !== 'string' || topic.length > 100 || INVALID_TEXT.test(topic)) throw new TypeError('Choose a news topic up to 100 characters.');
  const feed = parseFeedXml(xml, 'govuk');
  requiredText(feed, 'id', 2000); requiredText(feed, 'title', 300);
  if (expectedSelf) {
    const selfLinks = feed.children.filter(child => child.name === 'link' && child.attributes.rel === 'self');
    if (selfLinks.length !== 1 || selfLinks[0].attributes.href !== expectedSelf) throw new Error('The GOV.UK feed does not match the reviewed topic.');
  }
  if (!validDate(requiredText(feed, 'updated', 60))) throw new Error('The GOV.UK feed has an invalid update time.');
  const entries = feed.children.filter(child => child.name === 'entry').slice(0, MAX_ITEMS);
  const ids = new Set<string>();
  return entries.map(entry => {
    const id = requiredText(entry, 'id', 2000); const title = requiredText(entry, 'title', 300); const updatedAt = requiredText(entry, 'updated', 60);
    if (!validDate(updatedAt)) throw new Error('The GOV.UK feed has an invalid update time.');
    const links = entry.children.filter(child => child.name === 'link' && child.attributes.rel === 'alternate');
    if (links.length !== 1 || !links[0].attributes.href) throw new Error('The GOV.UK feed has an invalid article link.');
    if (/\s/u.test(links[0].attributes.href)) throw new Error('The GOV.UK feed has an invalid article link.');
    let url: URL; try { url = new URL(links[0].attributes.href); } catch { throw new Error('The GOV.UK feed has an invalid article link.'); }
    if (url.protocol !== 'https:' || url.hostname !== 'www.gov.uk' || url.username || url.password || url.port || url.search || url.hash || id !== `tag:www.gov.uk,2005:${url.pathname}` || ids.has(id)) throw new Error('The GOV.UK feed has an unsafe or duplicate article.');
    ids.add(id);
    const summaries = entry.children.filter(child => child.name === 'summary');
    if (summaries.length > 1 || summaries.some(item => item.children.length)) throw new Error('The GOV.UK feed has an invalid summary.');
    const summary = summaries.length ? publicPageText(summaries[0].text, 'text/html') : '';
    if (summary.length > 2000 || INVALID_TEXT.test(summary)) throw new Error('The GOV.UK feed has an invalid summary.');
    return { id, title, url: url.href, summary, updatedAt, source: 'GOV.UK' as const };
  }).filter(item => !topic.trim() || `${item.title}\n${item.summary}`.toLocaleLowerCase('en-GB').includes(topic.trim().toLocaleLowerCase('en-GB')));
}

export function parseGovNewsFeed(xml: string, topic = ''): GovNewsItem[] {
  return parseGovFeed(xml, topic);
}

async function readGovFeed(
  source: typeof GOV_NEWS_FEED | typeof GOV_APPRENTICESHIPS_FEED,
  topic: string,
  fetcher: typeof fetch,
  onPolicy?: (delayMs:number)=>void,
) {
  if (typeof topic !== 'string' || topic.length > 100 || INVALID_TEXT.test(topic)) throw new TypeError('Choose a news topic up to 100 characters.');
  const options: RequestInit = { method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'OronWatch', Accept: 'application/atom+xml, application/xml;q=0.9, text/xml;q=0.8' }, signal: AbortSignal.timeout(15_000) };
  let crawlDelayMs = 0;
  const robots = await fetcher(`${ORIGIN}/robots.txt`, options);
  if (robots.status === 404 || robots.status === 410) await robots.body?.cancel();
  else {
    if (!robots.ok || !(robots.headers.get('content-type') || '').toLowerCase().startsWith('text/')) { await robots.body?.cancel(); throw new Error('GOV.UK monitoring rules could not be checked.'); }
    const rules = await readFeedUtf8(robots, MAX_ROBOTS_BYTES, READ_ERRORS);
    const address = new URL(source);
    if (!robotsAllow(rules, address.pathname + address.search)) throw new Error('GOV.UK does not allow this feed to be monitored.');
    crawlDelayMs = robotsDelayMs(rules);
    onPolicy?.(crawlDelayMs);
    if (crawlDelayMs > 10_000) throw new Error('The site requires a longer crawl delay than this monitor supports.');
    if (crawlDelayMs) await new Promise(resolve => setTimeout(resolve, crawlDelayMs));
  }
  const response = await fetcher(source, options);
  if (!response.ok) { await response.body?.cancel(); throw new Error(`The GOV.UK news feed could not be read (HTTP ${response.status}).`); }
  const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['application/atom+xml', 'application/xml', 'text/xml'].includes(type)) { await response.body?.cancel(); throw new Error('GOV.UK returned an unsupported feed format.'); }
  return {
    items: parseGovFeed(await readFeedUtf8(response, MAX_FEED_BYTES, READ_ERRORS), topic, source === GOV_APPRENTICESHIPS_FEED ? source : undefined),
    checkedAt: Date.now(), crawlDelayMs,
  };
}

export async function readGovNews(topic = '', fetcher: typeof fetch = fetch, onPolicy?: (delayMs:number)=>void): Promise<GovNewsResult> {
  const result = await readGovFeed(GOV_NEWS_FEED, topic, fetcher, onPolicy);
  return { ...result, sourceUrl: GOV_NEWS_FEED, coverage: 'Latest 20 GOV.UK news and communication entries; literal title/summary matching only.' };
}

/** Reads the fixed apprenticeship topic feed and returns headline metadata without feed summaries. */
export async function readGovApprenticeshipNews(fetcher: typeof fetch = fetch, onPolicy?: (delayMs:number)=>void): Promise<GovApprenticeshipNewsResult> {
  const result = await readGovFeed(GOV_APPRENTICESHIPS_FEED, '', fetcher, onPolicy);
  return {
    ...result,
    items: result.items.map(({ id, title, url, updatedAt, source }) => ({ id, title, url, updatedAt, source })),
    sourceUrl: GOV_APPRENTICESHIPS_FEED,
    coverage: 'Latest 20 GOV.UK news and communications entries for the apprenticeships topic; feed update timestamps and original article links.',
  };
}
