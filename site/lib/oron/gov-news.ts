import { robotsAllow, robotsDelayMs, publicPageText } from './public-page-watch';

/** Public GOV.UK Atom feeds reviewed for monitoring. */
export const GOV_NEWS_FEED = 'https://www.gov.uk/search/news-and-communications.atom';
export const GOV_APPRENTICESHIPS_FEED = `${GOV_NEWS_FEED}?topic=aaeb7f58-d410-4c42-8775-05b0bdeceeea`;
const ORIGIN = 'https://www.gov.uk';
const MAX_FEED_BYTES = 250_000;
const MAX_ROBOTS_BYTES = 64_000;
const MAX_ITEMS = 20;
const XML_SPACE = /^[\t\n\r ]*$/;
const INVALID_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;

export type GovNewsItem = { id: string; title: string; url: string; summary: string; updatedAt: string; source: 'GOV.UK' };
export type GovNewsResult = { items: GovNewsItem[]; checkedAt: number; sourceUrl: typeof GOV_NEWS_FEED; coverage: string; crawlDelayMs: number };
export type GovApprenticeshipNewsItem = Omit<GovNewsItem, 'summary'>;
export type GovApprenticeshipNewsResult = Omit<GovNewsResult, 'items' | 'sourceUrl' | 'coverage'> & { items: GovApprenticeshipNewsItem[]; sourceUrl: typeof GOV_APPRENTICESHIPS_FEED; coverage: string };
type Node = { name: string; attributes: Record<string, string>; text: string; children: Node[] };

async function boundedText(response: Response, limit: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) { await response.body?.cancel(); throw new Error('GOV.UK response exceeds the size limit.'); }
  if (!response.body) throw new Error('GOV.UK returned an empty response.');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) {
      const item = await reader.read(); if (item.done) break;
      length += item.value.byteLength;
      if (length > limit) { await reader.cancel(); throw new Error('GOV.UK response exceeds the size limit.'); }
      chunks.push(item.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('GOV.UK returned invalid UTF-8.'); }
}

function xmlText(text: string): string {
  if (INVALID_TEXT.test(text) || /&(?!amp;|lt;|gt;|quot;|apos;|#\d{1,7};|#x[0-9a-fA-F]{1,6};)/.test(text)) throw new Error('The GOV.UK feed contains invalid text.');
  return text.replace(/&(amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (_, value: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (value in named) return named[value];
    const point = value.startsWith('#x') ? Number.parseInt(value.slice(2), 16) : Number.parseInt(value.slice(1), 10);
    if (!Number.isInteger(point) || point < 0x20 && ![9, 10, 13].includes(point) || point > 0x10ffff || point >= 0xd800 && point <= 0xdfff || point === 0xfffe || point === 0xffff) throw new Error('The GOV.UK feed contains invalid character references.');
    return String.fromCodePoint(point);
  });
}

/** Fail closed on unsupported XML constructs instead of expanding entities or following links. */
function parseXml(input: string): Node {
  if (input.length > MAX_FEED_BYTES || INVALID_TEXT.test(input) || /<!DOCTYPE|<!ENTITY/i.test(input)) throw new Error('The GOV.UK feed contains unsupported XML.');
  const nodes: Node[] = []; let root: Node | null = null; let cursor = 0; let count = 0;
  while (cursor < input.length) {
    const next = input.indexOf('<', cursor); const end = next < 0 ? input.length : next;
    const rawText = input.slice(cursor, end);
    if (rawText.includes(']]>')) throw new Error('The GOV.UK feed is malformed.');
    if (nodes.length) nodes[nodes.length - 1].text += xmlText(rawText);
    else if (!XML_SPACE.test(rawText.replace(/^\ufeff/, ''))) throw new Error('The GOV.UK feed has text outside its root.');
    cursor = end; if (next < 0) break;
    if (input.startsWith('<?xml', cursor) && cursor <= 1 && !root && !nodes.length) {
      const finish = input.indexOf('?>', cursor + 5); if (finish < 0) throw new Error('The GOV.UK feed is malformed.');
      const declaration = input.slice(cursor, finish + 2);
      if (!/^<\?xml\s+version=(['"])1\.0\1(?:\s+encoding=(['"])UTF-8\2)?\s*\?>$/i.test(declaration)) throw new Error('The GOV.UK feed uses an unsupported XML declaration.');
      cursor = finish + 2; continue;
    }
    if (input.startsWith('<!--', cursor)) {
      const finish = input.indexOf('-->', cursor + 4);
      if (finish < 0 || input.slice(cursor + 4, finish).includes('--')) throw new Error('The GOV.UK feed contains a malformed comment.');
      cursor = finish + 3; continue;
    }
    if (input.startsWith('<![CDATA[', cursor)) {
      if (!nodes.length) throw new Error('The GOV.UK feed has data outside its root.');
      const finish = input.indexOf(']]>', cursor + 9); if (finish < 0) throw new Error('The GOV.UK feed contains malformed CDATA.');
      nodes[nodes.length - 1].text += input.slice(cursor + 9, finish); cursor = finish + 3; continue;
    }
    if (input.startsWith('<!', cursor) || input.startsWith('<?', cursor)) throw new Error('The GOV.UK feed contains unsupported XML.');
    let finish = cursor + 1; let quote = '';
    for (; finish < input.length; finish++) {
      const character = input[finish];
      if (quote) { if (character === quote) quote = ''; }
      else if (character === '"' || character === "'") quote = character;
      else if (character === '>') break;
      else if (character === '<') throw new Error('The GOV.UK feed is malformed.');
    }
    if (finish >= input.length || quote) throw new Error('The GOV.UK feed is malformed.');
    const tag = input.slice(cursor + 1, finish); cursor = finish + 1;
    const close = tag.match(/^\/([A-Za-z_:][A-Za-z0-9_.:-]*)\s*$/);
    if (close) {
      if (!nodes.length || nodes[nodes.length - 1].name !== close[1]) throw new Error('The GOV.UK feed has mismatched tags.');
      nodes.pop(); continue;
    }
    const open = tag.match(/^([A-Za-z_:][A-Za-z0-9_.:-]*)([\s\S]*?)\s*(\/?)$/);
    if (!open || ++count > 2000 || nodes.length >= 16) throw new Error('The GOV.UK feed is malformed or too complex.');
    const [, name, rawAttrs, selfClosing] = open;
    const attributes: Record<string, string> = {}; let rest = rawAttrs;
    while (rest.trim()) {
      const attr = rest.match(/^\s+([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(["'])([^<>]*?)\2/);
      if (!attr || Object.hasOwn(attributes, attr[1])) throw new Error('The GOV.UK feed has malformed attributes.');
      attributes[attr[1]] = xmlText(attr[3]); rest = rest.slice(attr[0].length);
    }
    if (name.includes(':') || Object.keys(attributes).some(key => key === 'xmlns' && !!root)) throw new Error('The GOV.UK feed uses unsupported namespaces.');
    const node: Node = { name, attributes, text: '', children: [] };
    if (nodes.length) nodes[nodes.length - 1].children.push(node);
    else { if (root) throw new Error('The GOV.UK feed has multiple roots.'); root = node; }
    if (!selfClosing) nodes.push(node);
  }
  if (!root || nodes.length || root.name !== 'feed' || root.attributes.xmlns !== 'http://www.w3.org/2005/Atom') throw new Error('The GOV.UK feed is incomplete or not an Atom feed.');
  return root;
}

function requiredText(entry: Node, name: string, limit: number): string {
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
  const feed = parseXml(xml);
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
    const rules = await boundedText(robots, MAX_ROBOTS_BYTES);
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
    items: parseGovFeed(await boundedText(response, MAX_FEED_BYTES), topic, source === GOV_APPRENTICESHIPS_FEED ? source : undefined),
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
