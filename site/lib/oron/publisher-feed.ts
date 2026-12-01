import {vortexId,vortexFeed,readVortex} from './vortex-events';
import { isWordPressFeedId, wordPressHome, readWordPressPosts, type WordPressFeedId } from './wordpress-posts';
import {isSecId, filingUrl, type SecFeedId} from './sec-filings';
import { ecbNewsId, isFxId, fxSourceUrl, fxTerms, type FxFeedId } from './ecb-market';
import { isSportsFeedId, sportsFeedUrl, type SportsFeedId } from './openliga-watch';
import { isYouTubeFeedId, youtubeChannelUrl, type YouTubeFeedId } from './youtube-uploads';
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

const MAX_FEED_BYTES = 300_000;
const MAX_ITEMS = 50;
const MAX_XML_NODES = 5000;
const MAX_XML_DEPTH = 24;
const MAX_TEXT = 8000;
const INVALID_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const XML_WHITESPACE = /^[\t\n\r ]*$/;

export type XmlNode = {
  name: string;
  attributes: Record<string, string>;
  text: string;
  contentText: string;
  children: XmlNode[];
};

function localName(name: string): string {
  const colon = name.lastIndexOf(':');
  return colon < 0 ? name : name.slice(colon + 1);
}

function decodeXmlText(value: string): string {
  if (INVALID_TEXT.test(value) || /&(?!amp;|lt;|gt;|quot;|apos;|#\d{1,7};|#x[0-9a-fA-F]{1,6};)/u.test(value)) {
    throw new Error('The publisher feed contains invalid XML text.');
  }
  return value.replace(/&(amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/gu, (_match, entity: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (Object.hasOwn(named, entity)) return named[entity];
    const point = entity.startsWith('#x')
      ? Number.parseInt(entity.slice(2), 16)
      : Number.parseInt(entity.slice(1), 10);
    if (!Number.isInteger(point)
      || (point < 0x20 && ![9, 10, 13].includes(point))
      || point > 0x10ffff
      || (point >= 0xd800 && point <= 0xdfff)
      || point === 0xfffe
      || point === 0xffff) {
      throw new Error('The publisher feed contains an invalid character reference.');
    }
    return String.fromCodePoint(point);
  });
}

/** Small, non-expanding XML reader for bounded public feeds. DTDs and custom entities are refused. */
export function parseXml(input: string): XmlNode {
  if (input.length > MAX_FEED_BYTES || INVALID_TEXT.test(input) || /<!DOCTYPE|<!ENTITY/iu.test(input)) {
    throw new Error('The publisher feed contains unsupported XML.');
  }

  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let cursor = 0;
  let nodeCount = 0;

  while (cursor < input.length) {
    const nextTag = input.indexOf('<', cursor);
    const textEnd = nextTag < 0 ? input.length : nextTag;
    const rawText = input.slice(cursor, textEnd);
    if (rawText.includes(']]>')) throw new Error('The publisher feed is malformed.');
    if (stack.length) {
      const decoded = decodeXmlText(rawText);
      stack[stack.length - 1].text += decoded;
      for (const parent of stack) parent.contentText += decoded;
    }
    else if (!XML_WHITESPACE.test(rawText.replace(/^\ufeff/u, ''))) throw new Error('The publisher feed has text outside its root.');
    cursor = textEnd;
    if (nextTag < 0) break;

    if (!root && stack.length === 0 && cursor <= 1 && input.startsWith('<?xml', cursor)) {
      const end = input.indexOf('?>', cursor + 5);
      if (end < 0) throw new Error('The publisher feed has a malformed XML declaration.');
      const declaration = input.slice(cursor, end + 2);
      if (!/^<\?xml\s+version=(['"])1\.0\1(?:\s+encoding=(['"])UTF-8\2)?(?:\s+standalone=(['"])(?:yes|no)\3)?\s*\?>$/iu.test(declaration)) {
        throw new Error('The publisher feed uses an unsupported XML declaration.');
      }
      cursor = end + 2;
      continue;
    }

    if (input.startsWith('<!--', cursor)) {
      const end = input.indexOf('-->', cursor + 4);
      if (end < 0 || input.slice(cursor + 4, end).includes('--')) throw new Error('The publisher feed has a malformed comment.');
      cursor = end + 3;
      continue;
    }

    if (input.startsWith('<![CDATA[', cursor)) {
      if (!stack.length) throw new Error('The publisher feed has data outside its root.');
      const end = input.indexOf(']]>', cursor + 9);
      if (end < 0) throw new Error('The publisher feed has malformed CDATA.');
      const cdata = input.slice(cursor + 9, end);
      if (INVALID_TEXT.test(cdata)) throw new Error('The publisher feed contains invalid text.');
      stack[stack.length - 1].text += cdata;
      for (const parent of stack) parent.contentText += cdata;
      cursor = end + 3;
      continue;
    }

    if (input.startsWith('<!', cursor) || input.startsWith('<?', cursor)) throw new Error('The publisher feed contains unsupported XML declarations.');
    let end = cursor + 1;
    let quote = '';
    for (; end < input.length; end++) {
      const character = input[end];
      if (quote) {
        if (character === quote) quote = '';
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === '>') {
        break;
      } else if (character === '<') {
        throw new Error('The publisher feed is malformed.');
      }
    }
    if (end >= input.length || quote) throw new Error('The publisher feed is malformed.');

    const tag = input.slice(cursor + 1, end);
    cursor = end + 1;
    const close = /^\/([A-Za-z_:][A-Za-z0-9_.:-]*)\s*$/u.exec(tag);
    if (close) {
      if (!stack.length || stack[stack.length - 1].name !== close[1]) throw new Error('The publisher feed has mismatched XML tags.');
      stack.pop();
      continue;
    }

    const open = /^([A-Za-z_:][A-Za-z0-9_.:-]*)([\s\S]*?)\s*(\/?)$/u.exec(tag);
    if (!open || ++nodeCount > MAX_XML_NODES || stack.length >= MAX_XML_DEPTH) throw new Error('The publisher feed is malformed or too complex.');
    const name = open[1];
    const rawAttributes = open[2];
    const selfClosing = open[3] === '/';
    const attributes: Record<string, string> = {};
    let remaining = rawAttributes;
    while (remaining.trim()) {
      const attribute = /^\s+([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(["'])([^<>]*?)\2/u.exec(remaining);
      if (!attribute || Object.hasOwn(attributes, attribute[1])) throw new Error('The publisher feed has malformed XML attributes.');
      attributes[attribute[1]] = decodeXmlText(attribute[3]);
      remaining = remaining.slice(attribute[0].length);
    }

    const node: XmlNode = { name, attributes, text: '', contentText: '', children: [] };
    if (stack.length) stack[stack.length - 1].children.push(node);
    else {
      if (root) throw new Error('The publisher feed has multiple XML roots.');
      root = node;
    }
    if (!selfClosing) stack.push(node);
  }

  if (!root || stack.length) throw new Error('The publisher feed is incomplete.');
  return root;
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

async function boundedText(response: Response, limit: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    throw new Error('The publisher feed exceeds the size limit.');
  }
  if (!response.body) throw new Error('The publisher returned an empty feed.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new Error('The publisher feed exceeds the size limit.');
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('The publisher returned invalid UTF-8.');
  }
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
  const parsed = parseFeed(await boundedText(response, MAX_FEED_BYTES), metadata);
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

