import {SocialWatchError, socialWatchPost, socialWatchTransport, type SocialWatchItem} from './social-watch-transport';

const API_ORIGIN = 'https://public.api.bsky.app';
const APP_ORIGIN = 'https://bsky.app';
const HANDLE = /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/iu;
const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,256}$/u;
const RKEY = /^[A-Za-z0-9._~:-]{1,512}$/u;
export const isBlueskyHandle = (value: string): boolean => HANDLE.test(value);

export type BlueskyWatchItem = SocialWatchItem;
export type BlueskyWatchSnapshot = {
  platform: 'bsky.app';
  account: { handle: string; did: string; url: string };
  items: BlueskyWatchItem[];
  checkedAt: number;
  coverage: string;
};

export class BlueskyWatchError extends SocialWatchError {}

function safeActor(value: string): string {
  if (isBlueskyHandle(value)) return value.toLowerCase();
  if (DID.test(value)) return value;
  throw new BlueskyWatchError(400, 'invalid_actor', 'Use one exact Bluesky handle or DID.');
}

function allowedApiPath(url: URL): boolean {
  if (url.pathname === '/robots.txt' && !url.search) return true;
  if (url.pathname === '/xrpc/app.bsky.actor.getProfile' && url.searchParams.size === 1 && !!url.searchParams.get('actor')) return true;
  return url.pathname === '/xrpc/app.bsky.feed.getAuthorFeed'
    && url.searchParams.get('limit') === '20'
    && url.searchParams.get('filter') === 'posts_no_replies'
    && url.searchParams.size === 3
    && !!url.searchParams.get('actor');
}

function cleanText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim();
}

/** Read one public Bluesky account through the official public AppView API. */
export async function readBlueskyAccount(actor: string, expectedDid?: string, fetcher: typeof fetch = fetch, now = Date.now): Promise<BlueskyWatchSnapshot> {
  const requestedActor = safeActor(actor);
  if (expectedDid !== undefined && !DID.test(expectedDid)) throw new BlueskyWatchError(400, 'invalid_did', 'The saved Bluesky account identity is invalid.');
  const request = socialWatchTransport({
    origin: API_ORIGIN, name: 'Bluesky', permits: allowedApiPath, ErrorType: BlueskyWatchError, scope: 'public API',
    robots: 'The Bluesky API', rateLimit: 'The Bluesky API asked Oron to slow down.',
    unexpected: 'The Bluesky API returned an unexpected response.', invalidJson: 'The Bluesky API returned invalid JSON.',
    wrapDelayError: 'The Bluesky API crawl delay could not be interpreted.',
    http404: 'The Bluesky account or feed was not found.', cancelRejectedBody: true,
  },fetcher);

  const profileUrl = new URL('/xrpc/app.bsky.actor.getProfile', API_ORIGIN);
  profileUrl.searchParams.set('actor', requestedActor);
  const profile = await request(`${profileUrl.pathname}${profileUrl.search}`) as Record<string, unknown>;
  if (!profile || typeof profile !== 'object' || typeof profile.did !== 'string' || !DID.test(profile.did) || typeof profile.handle !== 'string' || !HANDLE.test(profile.handle)) throw new BlueskyWatchError(503, 'invalid_response', 'Bluesky returned an invalid public account profile. The previous baseline was kept.');
  if (isBlueskyHandle(requestedActor) && profile.handle.toLowerCase() !== requestedActor.toLowerCase()) throw new BlueskyWatchError(404, 'account_not_found', 'The exact Bluesky handle was not found. The previous baseline was kept.');
  if (DID.test(requestedActor) && profile.did !== requestedActor) throw new BlueskyWatchError(503, 'invalid_response', 'Bluesky returned a profile for a different account identity. The previous baseline was kept.');
  if (expectedDid && profile.did !== expectedDid) throw new BlueskyWatchError(409, 'account_changed', 'That Bluesky handle now resolves to a different account. Review the account before continuing.');

  const feedUrl = new URL('/xrpc/app.bsky.feed.getAuthorFeed', API_ORIGIN);
  feedUrl.searchParams.set('actor', profile.did);
  feedUrl.searchParams.set('limit', '20');
  feedUrl.searchParams.set('filter', 'posts_no_replies');
  const feed = await request(`${feedUrl.pathname}${feedUrl.search}`) as Record<string, unknown>;
  if (!feed || typeof feed !== 'object' || !Array.isArray(feed.feed)) throw new BlueskyWatchError(503, 'invalid_response', 'Bluesky returned an invalid public feed. The previous baseline was kept.');
  const seen = new Set<string>();
  const items: BlueskyWatchItem[] = [];
  for (const value of feed.feed.slice(0, 20)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BlueskyWatchError(503, 'invalid_response', 'Bluesky returned an invalid feed item. The previous baseline was kept.');
    const entry = value as Record<string, unknown>;
    const post = entry.post && typeof entry.post === 'object' && !Array.isArray(entry.post) ? entry.post as Record<string, unknown> : null;
    const author = post?.author && typeof post.author === 'object' && !Array.isArray(post.author) ? post.author as Record<string, unknown> : null;
    const record = post?.record && typeof post.record === 'object' && !Array.isArray(post.record) ? post.record as Record<string, unknown> : null;
    if (entry.reason || entry.reply || record?.reply) continue; // Exclude reposts and replies even if the service ignores the filter.
    if (!post || !author || !record || author.did !== profile.did || record.reply || typeof post.uri !== 'string' || typeof record.text !== 'string') throw new BlueskyWatchError(503, 'invalid_response', 'Bluesky returned an incomplete public post. The previous baseline was kept.');
    const match = new RegExp(`^at://${profile.did.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}/app\\.bsky\\.feed\\.post/([A-Za-z0-9._~:-]{1,512})$`, 'u').exec(post.uri);
    if (!match || !RKEY.test(match[1]) || seen.has(post.uri)) throw new BlueskyWatchError(503, 'invalid_response', 'Bluesky returned a post with an invalid identity. The previous baseline was kept.');
    seen.add(post.uri);
    items.push(await socialWatchPost(post.uri, record.createdAt, `${APP_ORIGIN}/profile/${profile.did}/post/${encodeURIComponent(match[1])}`, cleanText(record.text)));
  }
  return {
    platform: 'bsky.app',
    account: { handle: profile.handle.toLowerCase(), did: profile.did, url: `${APP_ORIGIN}/profile/${profile.did}` },
    items,
    checkedAt: now(),
    coverage: 'Public posts from this exact Bluesky account identity only; at most 20 recent feed items, with replies and reposts excluded. The DID binds the watch if a handle changes. Older and deleted posts may be missed.',
  };
}
