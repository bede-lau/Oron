import { parseXml, type PublisherFeedItem, type XmlNode } from './publisher-feed';
import { isYouTubeFeedId, uploadFingerprint, type YouTubeFeedId } from './youtube-uploads';

const ATOM = 'http://www.w3.org/2005/Atom';
const YOUTUBE = 'http://www.youtube.com/xml/schemas/2015';
const MAX_BODY_BYTES = 300_000;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/u;
const INVALID_TEXT = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const invalid = () => new Error('YouTube sent an unverified push notification.');

function channelPart(feedId: YouTubeFeedId): string {
  if (!isYouTubeFeedId(feedId)) throw new TypeError('Choose an exact YouTube channel ID.');
  return feedId.slice('youtube:'.length);
}

export function youtubeWebSubTopic(feedId: YouTubeFeedId): string {
  return 'https://www.youtube.com/xml/feeds/videos.xml?channel_id=' + channelPart(feedId);
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let difference = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return difference === 0;
}

/** Verifies the Google hub's legacy PubSubHubbub 0.4 HMAC-SHA1 body signature. */
export async function verifyYouTubeWebSubSignature(
  body: Uint8Array,
  header: string | null,
  secret: string,
): Promise<boolean> {
  const match = /^sha1=([a-fA-F0-9]{40})$/u.exec(header ?? '');
  const keyBytes = new TextEncoder().encode(secret);
  if (!match || keyBytes.length === 0 || keyBytes.length >= 200) return false;
  try {
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, new Uint8Array(body)));
    const supplied = new Uint8Array(20);
    for (let index = 0; index < supplied.length; index++) {
      supplied[index] = Number.parseInt(match[1].slice(index * 2, index * 2 + 2), 16);
    }
    return constantTimeEqual(expected, supplied);
  } catch {
    return false;
  }
}

function children(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter(child => child.name === name);
}

function onlyChild(node: XmlNode, name: string, required = true): XmlNode | null {
  const matches = children(node, name);
  if (matches.length > 1 || (required && matches.length !== 1)) throw invalid();
  return matches[0] ?? null;
}

function field(node: XmlNode, name: string, limit: number): string {
  const child = onlyChild(node, name);
  if (!child || child.children.length || Object.keys(child.attributes).length || child.text.length > limit || INVALID_TEXT.test(child.text)) throw invalid();
  const value = child.text.trim();
  if (!value) throw invalid();
  return value;
}

function optionalField(node: XmlNode, name: string, limit: number): string | null {
  const child = onlyChild(node, name, false);
  if (!child) return null;
  if (child.children.length || Object.keys(child.attributes).length || child.text.length > limit || INVALID_TEXT.test(child.text)) throw invalid();
  const value = child.text.trim();
  if (!value) throw invalid();
  return value;
}

function assertNames(node: XmlNode, names: readonly string[]): void {
  if (node.text.trim() || node.children.some(child => !names.includes(child.name))) throw invalid();
  for (const child of node.children) {
    if (Object.keys(child.attributes).some(key => key === 'xmlns' || key.startsWith('xmlns:'))) throw invalid();
  }
}

function channelMatches(value: string, channel: string): boolean {
  return value === channel || value === channel.slice(2);
}

function channelUriMatches(value: string, channel: string): boolean {
  return value === 'https://www.youtube.com/channel/' + channel
    || value === 'http://www.youtube.com/channel/' + channel;
}

function videoUrlMatches(value: string, id: string): boolean {
  return value === 'https://www.youtube.com/watch?v=' + id
    || value === 'http://www.youtube.com/watch?v=' + id;
}

function topicUrlMatches(value: string, channel: string): boolean {
  return value === youtubeWebSubTopic(`youtube:${channel}`)
    || value === youtubeWebSubTopic(`youtube:${channel}` as YouTubeFeedId).replace('https://', 'http://');
}

function timestamp(node: XmlNode, name: string): number {
  const value = field(node, name, 40);
  const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.exec(value);
  const result = Date.parse(value);
  if (!match || !Number.isFinite(result)
      || new Date(match[1] + 'T00:00:00Z').toISOString().slice(0, 10) !== match[1]) throw invalid();
  return result;
}

function link(node: XmlNode, allowedRelations: readonly string[]): { relation: string; href: string } {
  if (node.name !== 'link' || node.children.length || node.text.trim()
      || Object.keys(node.attributes).sort().join(',') !== 'href,rel') throw invalid();
  const relation = node.attributes.rel;
  const href = node.attributes.href;
  if (!allowedRelations.includes(relation) || !href || href.length > 500 || /\s/u.test(href) || INVALID_TEXT.test(href)) throw invalid();
  return { relation, href };
}

function validateRoot(root: XmlNode, channel: string): void {
  if (root.name !== 'feed' || root.attributes.xmlns !== ATOM || root.attributes['xmlns:yt'] !== YOUTUBE
      || Object.keys(root.attributes).sort().join(',') !== 'xmlns,xmlns:yt') throw invalid();
  assertNames(root, ['link', 'title', 'updated', 'id', 'yt:channelId', 'entry']);

  const rootChannel = optionalField(root, 'yt:channelId', 64);
  if (rootChannel !== null && !channelMatches(rootChannel, channel)) throw invalid();
  const rootId = optionalField(root, 'id', 100);
  if (rootId !== null && rootId !== 'yt:channel:' + (rootChannel ?? channel)) {
    if (rootChannel === null || rootId !== 'yt:channel:' + rootChannel) throw invalid();
  }
  const feedTitle = optionalField(root, 'title', 240);
  if (feedTitle !== null && INVALID_TEXT.test(feedTitle)) throw invalid();
  const feedUpdated = onlyChild(root, 'updated', false);
  if (feedUpdated) timestamp(root, 'updated');

  const links = children(root, 'link').map(item => link(item, ['hub', 'self']));
  const relations = new Set<string>();
  for (const item of links) {
    if (relations.has(item.relation)) throw invalid();
    relations.add(item.relation);
    if (item.relation === 'self' && !topicUrlMatches(item.href, channel)) throw invalid();
    if (item.relation === 'hub'
        && !['https://pubsubhubbub.appspot.com', 'https://pubsubhubbub.appspot.com/',
          'http://pubsubhubbub.appspot.com', 'http://pubsubhubbub.appspot.com/'].includes(item.href)) throw invalid();
  }
}

function parseEntry(entry: XmlNode, channel: string, checkedAt: number): Promise<PublisherFeedItem | null> {
  assertNames(entry, ['id', 'yt:videoId', 'yt:channelId', 'title', 'link', 'author', 'published', 'updated']);
  const video = field(entry, 'yt:videoId', 32);
  const entryChannel = field(entry, 'yt:channelId', 64);
  const videoIdField = field(entry, 'id', 64);
  const title = field(entry, 'title', 240);
  if (!VIDEO_ID.test(video) || videoIdField !== 'yt:video:' + video || !channelMatches(entryChannel, channel)
      || INVALID_TEXT.test(title)) throw invalid();

  const links = children(entry, 'link');
  if (links.length !== 1) throw invalid();
  const alternate = link(links[0], ['alternate']);
  if (!videoUrlMatches(alternate.href, video)) throw invalid();

  const author = onlyChild(entry, 'author');
  if (!author) throw invalid();
  assertNames(author, ['name', 'uri']);
  field(author, 'name', 160);
  if (!channelUriMatches(field(author, 'uri', 200), channel)) throw invalid();

  const published = timestamp(entry, 'published');
  const updated = timestamp(entry, 'updated');
  if (updated < published) throw invalid();
  if (published > checkedAt) return Promise.resolve(null);
  return uploadFingerprint(video).then(id => ({
    id,
    title,
    url: 'https://www.youtube.com/watch?v=' + video,
    summary: '',
    publishedAt: new Date(published).toISOString(),
    updatedAt: new Date(updated).toISOString(),
    publisher: 'YouTube',
  }));
}

/** Parses one bounded, signed Google YouTube push body after its caller verifies the HMAC. */
export async function parseYouTubeWebSub(
  body: Uint8Array,
  feedId: YouTubeFeedId,
  now = Date.now(),
): Promise<PublisherFeedItem[]> {
  const channel = channelPart(feedId);
  if (body.byteLength === 0 || body.byteLength > MAX_BODY_BYTES || !Number.isFinite(now)) throw invalid();

  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    throw invalid();
  }

  const root = parseXml(xml);
  validateRoot(root, channel);
  const entries = children(root, 'entry');
  if (entries.length < 1 || entries.length > 50) throw invalid();

  const seen = new Set<string>();
  const result: PublisherFeedItem[] = [];
  for (const entry of entries) {
    const videoId = field(entry, 'yt:videoId', 32);
    if (seen.has(videoId)) throw invalid();
    seen.add(videoId);
    const item = await parseEntry(entry, channel, now);
    if (item) result.push(item);
  }
  return result;
}
