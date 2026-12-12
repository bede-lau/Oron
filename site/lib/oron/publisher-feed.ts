import {vortexId,vortexFeed,readVortex} from './vortex-events';
import { isWordPressFeedId, wordPressHome, readWordPressPosts, type WordPressFeedId } from './wordpress-posts';
import {isSecId, filingUrl, type SecFeedId} from './sec-filings';
import { ecbNewsId, isFxId, fxSourceUrl, fxTerms, type FxFeedId } from './ecb-market';
import { isSportsFeedId, sportsFeedUrl, type SportsFeedId } from './openliga-watch';
import { isYouTubeFeedId, youtubeChannelUrl, type YouTubeFeedId } from './youtube-uploads';
import { INVALID_FEED_TEXT as INVALID_TEXT, feedXmlLimits, parseFeedXml, readFeedUtf8, type XmlNode } from './feed-xml';
export type { XmlNode } from './feed-xml';
export type PublisherFeedId = 'techcrunch' | typeof ecbNewsId | FxFeedId | SecFeedId | YouTubeFeedId | SportsFeedId | WordPressFeedId | typeof vortexId;
export type PublisherFeedItem = {
  id: string;
  title: string;
  url: string;
  summary: string;
  publishedAt: string | null;
  updatedAt: string | null;
  eventDate?: string;
  location?: string;
  publisher: string;
  sourceName?: string;
};
export type PublisherFeedSnapshot = {
  feedId: PublisherFeedId|'google-news';
  feedTitle: string;
  feedUrl: string;
  checkedAt: number;
  items: PublisherFeedItem[];
  coverage: string;
};

type PublisherFeedMetadata = {
  publisher: string;
  feedTitle: string;
  feedUrl: string;
  attribution: string;
  coverage: string;
  googleNews?: boolean;
};

export const PUBLISHER_FEEDS: Readonly<Record<'techcrunch' | typeof ecbNewsId, PublisherFeedMetadata>> = Object.freeze({
  [ecbNewsId]: Object.freeze({
    publisher: 'European Central Bank', feedTitle: 'ECB news', feedUrl: 'https://www.ecb.europa.eu/rss/press.html',
    coverage: 'Latest European Central Bank press releases, speeches and interviews. Links open the original ECB publications.',
    attribution: 'Source: European Central Bank.',
  }),
  techcrunch: Object.freeze({
    publisher: 'TechCrunch',
    feedTitle: 'TechCrunch',
    feedUrl: 'https://techcrunch.com/feed/',
    attribution: 'Content from TechCrunch RSS. Display only feed-provided content with attribution and link to the full article.',
    coverage: 'Latest items in the TechCrunch RSS feed only; not comprehensive web or social search.',
  }),
});

export function isPublisherFeedId(input: unknown): input is PublisherFeedId {
  return input===vortexId || isWordPressFeedId(input) || isSecId(input) || input === ecbNewsId || isFxId(input) || input === 'techcrunch' || isYouTubeFeedId(input) || isSportsFeedId(input);
}

export function publisherFeedUrl(id: PublisherFeedId) {
  if (id===vortexId) return vortexFeed;
  if (isWordPressFeedId(id)) return wordPressHome(id);
  if (isSecId(id)) return filingUrl(id);
  if (isFxId(id)) return fxSourceUrl(fxTerms(id).currency);
  return id === 'techcrunch' || id === ecbNewsId ? PUBLISHER_FEEDS[id].feedUrl : isSportsFeedId(id) ? sportsFeedUrl(id) : youtubeChannelUrl(id);
}

const MAX_FEED_BYTES = feedXmlLimits.publisher.bytes;
const MAX_ITEMS = 50;
const MAX_TEXT = 8000;
const READ_ERRORS = {
  size: 'The publisher feed exceeds the size limit.',
  empty: 'The publisher returned an empty feed.',
  encoding: 'The publisher returned invalid UTF-8.',
};
function localName(name: string): string {
  const colon = name.lastIndexOf(':');
  return colon < 0 ? name : name.slice(colon + 1);
}

export function parseXml(input: string): XmlNode {
  return parseFeedXml(input, 'publisher');
}

function childrenNamed(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter(child => localName(child.name).toLowerCase() === name.toLowerCase());
}

function childText(node: XmlNode, name: string, limit = MAX_TEXT, allowNested = false): string | null {
  const matches = childrenNamed(node, name);
  if (matches.length > 1 || (!allowNested && matches.some(match => match.children.length))) throw new Error('The publisher feed has an ambiguous ' + name + ' field.');
  if (!matches.length) return null;
  const value = (allowNested ? matches[0].contentText : matches[0].text).replace(/\s+/gu, ' ').trim();
  if (value.length > limit || INVALID_TEXT.test(value)) throw new Error('The publisher feed has an invalid ' + name + ' field.');
  return value || null;
}

function childSourceText(node: XmlNode, name: string, limit = MAX_TEXT): string | null {
  const matches = childrenNamed(node, name);
  if (matches.length > 1 || matches.some(match => match.children.length)) throw new Error('The publisher feed has an ambiguous ' + name + ' field.');
  if (!matches.length) return null;
  const value = matches[0].text;
  if (value.length > limit || INVALID_TEXT.test(value)) throw new Error('The publisher feed has an invalid ' + name + ' field.');
  return value.trim() ? value : null;
}

function normalizedUrl(raw: string, allowedHost: string, googleNews=false): string {
  if (!raw || raw.length > 2000 || /\s/u.test(raw) || INVALID_TEXT.test(raw)) throw new Error('The publisher feed contains an invalid article link.');
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('The publisher feed contains an invalid article link.'); }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== allowedHost || url.username || url.password || url.port) {
    throw new Error('The publisher feed contains an unsafe article link.');
  }
  if(googleNews&&!/^\/rss\/articles\/[A-Za-z0-9_-]+\/?$/u.test(url.pathname))throw new Error('The Google News feed contains an unsafe result link.');
  url.hash = '';
  if(googleNews){url.search='';url.pathname=url.pathname.replace(/\/$/u,'');}
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_[a-z0-9_]+|fbclid|gclid|mc_cid|mc_eid)$/iu.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

function safeId(raw: string | null, url: string): string {
  const candidate = raw?.trim();
  const id = candidate || url;
  if (!id || id.length > 2000 || INVALID_TEXT.test(id)) throw new Error('The publisher feed contains an invalid item identifier.');
  return id;
}

function feedDate(raw: string | null, field: string): string | null {
  if (raw === null) return null;
  if (raw.length > 100 || INVALID_TEXT.test(raw)) throw new Error('The publisher feed contains an invalid ' + field + ' date.');
  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp) || timestamp < Date.UTC(2000, 0, 1) || timestamp >= Date.UTC(2100, 0, 1)) throw new Error('The publisher feed contains an invalid ' + field + ' date.');
  // A small allowance handles clock skew; farther-future publisher dates are not recency evidence.
  if (timestamp > Date.now() + 5 * 60_000) return null;
  return new Date(timestamp).toISOString();
}

function stableEntries(items: PublisherFeedItem[]): PublisherFeedItem[] {
  const ids = new Set<string>();
  const urls = new Set<string>();
  return items.filter(item => {
    if (ids.has(item.id) || urls.has(item.url)) return false;
    ids.add(item.id);
    urls.add(item.url);
    return true;
  });
}

function parseRss(root: XmlNode, metadata: PublisherFeedMetadata): { title: string; items: PublisherFeedItem[] } {
  const host=new URL(metadata.feedUrl).hostname;
  if (localName(root.name).toLowerCase() !== 'rss') throw new Error('The publisher response is not RSS 2.0 or Atom.');
  const channels = childrenNamed(root, 'channel');
  if (channels.length !== 1) throw new Error('The RSS feed has no unique channel.');
  const channel = channels[0];
  const title = childSourceText(channel, 'title', 300);
  if (!title) throw new Error('The RSS feed has no title.');

  const items = childrenNamed(channel, 'item').slice(0, MAX_ITEMS).map(item => {
    const title = childSourceText(item, 'title', 300);
    const link = childText(item, 'link', 2000);
    const guid = childText(item, 'guid', 2000);
    if (!title || !link) throw new Error('The RSS feed contains an item without a title or link.');
    const url = normalizedUrl(link, host, !!metadata.googleNews);
    const publishedAt = feedDate(childText(item, 'pubDate', 100), 'published');
    const updatedAt = feedDate(childText(item, 'updated', 100), 'updated');
    const sourceName=metadata.googleNews?childText(item,'source',140)?.trim():undefined;
    const safeSource=sourceName&&sourceName.length<=120&&!/[\u0000-\u001f\u007f]|https?:\/\/|www\.|@|(?:^|\s)[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/iu.test(sourceName)?sourceName:undefined;
    return { id: safeId(guid, url), title, url, summary: '', publishedAt, updatedAt, publisher:metadata.publisher,...(safeSource?{sourceName:safeSource}:{}) };
  });
  return { title, items: stableEntries(items) };
}

function parseAtom(root: XmlNode, metadata: PublisherFeedMetadata): { title: string; items: PublisherFeedItem[] } {
  const host=new URL(metadata.feedUrl).hostname;
  if (localName(root.name).toLowerCase() !== 'feed') throw new Error('The publisher response is not RSS 2.0 or Atom.');
  const title = childSourceText(root, 'title', 300);
  if (!title) throw new Error('The Atom feed has no title.');

  const items = childrenNamed(root, 'entry').slice(0, MAX_ITEMS).map(entry => {
    const title = childSourceText(entry, 'title', 300);
    if (!title) throw new Error('The Atom feed contains an entry without a title.');
    const linkNodes = childrenNamed(entry, 'link').filter(link => !link.attributes.rel || link.attributes.rel === 'alternate');
    if (linkNodes.length !== 1) throw new Error('The Atom feed contains an ambiguous entry link.');
    const url = normalizedUrl(linkNodes[0].attributes.href || linkNodes[0].text.trim(), host, !!metadata.googleNews);
    const id = safeId(childText(entry, 'id', 2000), url);
    const publishedAt = feedDate(childText(entry, 'published', 100), 'published');
    const updatedAt = feedDate(childText(entry, 'updated', 100), 'updated');
    return { id, title, url, summary: '', publishedAt, updatedAt, publisher:metadata.publisher };
  });
  return { title, items: stableEntries(items) };
}

function parseFeed(xml: string, metadata: PublisherFeedMetadata): { title: string; items: PublisherFeedItem[] } {
  const root = parseXml(xml);
  if (localName(root.name).toLowerCase() === 'rss') return parseRss(root, metadata);
  if (localName(root.name).toLowerCase() === 'feed') return parseAtom(root, metadata);
  throw new Error('The publisher response is not RSS 2.0 or Atom.');
}

export function googleNewsFeedUrl(query:string){
  const value=query.trim();
  if(value.length<3||value.length>200||/[\u0000-\u001f\u007f]/u.test(value)||/(?:https?:\/\/|www\.|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|\b(?:api[-_ ]?key|password|secret|access[-_ ]?token)\s*[:=]\s*\S+|\bbearer\s+\S{8,}|\bsk-[a-z0-9_-]{8,})/iu.test(value))throw new TypeError('Choose a short public Google News query.');
  const params=new URLSearchParams();params.set('q',value);params.set('hl','en-GB');params.set('gl','GB');params.set('ceid','GB:en');
  return 'https://news.google.com/rss/search?'+params.toString();
}

async function readFeed(feedId:PublisherFeedId|'google-news',metadata:PublisherFeedMetadata,fetcher:typeof fetch):Promise<PublisherFeedSnapshot>{
  if (feedId===vortexId) return readVortex(fetcher);
  if (isWordPressFeedId(feedId)) return readWordPressPosts(feedId, fetcher);
  const response = await fetcher(metadata.feedUrl, {
    method: 'GET',
    redirect: 'manual',
    headers: {
      'User-Agent': 'OronWatch',
      Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8',
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('The ' + metadata.publisher + ' feed could not be read (HTTP ' + response.status + ').');
  }
  const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['application/rss+xml', 'application/atom+xml', 'application/xml', 'text/xml'].includes(type)) {
    await response.body?.cancel();
    throw new Error('The ' + metadata.publisher + ' returned an unsupported feed format.');
  }
  const parsed = parseFeed(await readFeedUtf8(response, MAX_FEED_BYTES, READ_ERRORS), metadata);
  return {
    feedId,
    feedTitle: parsed.title,
    feedUrl: metadata.feedUrl,
    checkedAt: Date.now(),
    items: parsed.items,
    coverage: metadata.coverage,
  };
}

export async function readPublisherFeed(feedId:PublisherFeedId,fetcher:typeof fetch=fetch):Promise<PublisherFeedSnapshot>{
  if(feedId===vortexId)return readVortex(fetcher);
  if(isWordPressFeedId(feedId))return readWordPressPosts(feedId,fetcher);
  if(feedId!=='techcrunch'&&feedId!==ecbNewsId)throw new TypeError('Choose a supported publisher feed.');
  return readFeed(feedId,PUBLISHER_FEEDS[feedId],fetcher);
}

export async function readGoogleNewsFeed(query:string,fetcher:typeof fetch=fetch):Promise<PublisherFeedSnapshot>{
  const feedUrl=googleNewsFeedUrl(query);
  const metadata:PublisherFeedMetadata={publisher:'Google News',feedTitle:'Google News',feedUrl,
    attribution:'Search results from Google News. Publisher names and article links are shown as provided by its RSS feed.',
    coverage:'Up to 50 recent Google News indexed results for this query; coverage may be incomplete or delayed. Your query is sent to Google. The first successful check sets a quiet baseline; publication links open the Google News result.',
    googleNews:true};
  return readFeed('google-news',metadata,fetcher);
}

