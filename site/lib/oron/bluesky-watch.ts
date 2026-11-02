import { readBounded, robotsAllow, robotsDelayMs } from './public-page-watch';

const API_ORIGIN = 'https://public.api.bsky.app';
const APP_ORIGIN = 'https://bsky.app';
const HANDLE = /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/iu;
const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,256}$/u;
const RKEY = /^[A-Za-z0-9._~:-]{1,512}$/u;
const ROBOTS_LIMIT = 64_000;
const RESPONSE_LIMIT = 750_000;
const REQUEST_TIMEOUT_MS = 10_000;
const TOTAL_TIMEOUT_MS = 30_000;
export const isBlueskyHandle = (value: string): boolean => HANDLE.test(value);

export type BlueskyWatchItem = { id: string; createdAt: string | null; url: string; summary: string; contentHash: string };
export type BlueskyWatchSnapshot = {
  platform: 'bsky.app';
  account: { handle: string; did: string; url: string };
  items: BlueskyWatchItem[];
  checkedAt: number;
  coverage: string;
};

export class BlueskyWatchError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

function boundedSignal(deadline: number): AbortSignal {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new BlueskyWatchError(503, 'timeout', 'The Bluesky check exceeded its time limit. The previous baseline was kept.');
  return AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remaining));
}

function safeActor(value: string): string {
  if (isBlueskyHandle(value)) return value.toLowerCase();
  if (DID.test(value)) return value;
  throw new BlueskyWatchError(400, 'invalid_actor', 'Use one exact Bluesky handle or DID.');
}

function allowedApiPath(path: string): boolean {
  const url = new URL(path, API_ORIGIN);
  if (url.origin !== API_ORIGIN || url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  if (url.pathname === '/robots.txt' && !url.search) return true;
  if (url.pathname === '/xrpc/app.bsky.actor.getProfile' && url.searchParams.size === 1 && !!url.searchParams.get('actor')) return true;
  return url.pathname === '/xrpc/app.bsky.feed.getAuthorFeed'
    && url.searchParams.get('limit') === '20'
    && url.searchParams.get('filter') === 'posts_no_replies'
    && url.searchParams.size === 3
    && !!url.searchParams.get('actor');
}

function sha256(value: string): Promise<string> {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)).then(bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join(''));
}

function cleanText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim();
}

/** Read one public Bluesky account through the official public AppView API. */
export async function readBlueskyAccount(actor: string, expectedDid?: string, fetcher: typeof fetch = fetch, now = Date.now): Promise<BlueskyWatchSnapshot> {
  const requestedActor = safeActor(actor);
  if (expectedDid !== undefined && !DID.test(expectedDid)) throw new BlueskyWatchError(400, 'invalid_did', 'The saved Bluesky account identity is invalid.');
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  const request = async (path: string): Promise<unknown> => {
    if (!allowedApiPath(path)) throw new BlueskyWatchError(400, 'request_refused', 'The Bluesky request is outside the approved public API scope.');
    const page = new URL(path, API_ORIGIN);
    const robots = await fetcher(`${API_ORIGIN}/robots.txt`, { method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'OronWatch', Accept: 'text/plain' }, signal: boundedSignal(deadline) });
      if (robots.status !== 404 && robots.status !== 410) {
      if (!robots.ok || !(robots.headers.get('content-type') || '').toLowerCase().startsWith('text/')) throw new BlueskyWatchError(503, 'robots_unavailable', 'The Bluesky API monitoring policy could not be checked. The previous baseline was kept.');
      const rules = await readBounded(robots, ROBOTS_LIMIT);
      if (!robotsAllow(rules, page.pathname)) throw new BlueskyWatchError(403, 'robots_denied', 'The Bluesky API robots policy does not allow this request. The previous baseline was kept.');
      let delayMs: number;
      try { delayMs = robotsDelayMs(rules); } catch { throw new BlueskyWatchError(503, 'crawl_delay', 'The Bluesky API crawl delay could not be interpreted. The previous baseline was kept.'); }
      if (delayMs > 10_000) throw new BlueskyWatchError(503, 'crawl_delay', 'The Bluesky API requires a longer delay than this monitor supports. The previous baseline was kept.');
      if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
      } else await robots.body?.cancel().catch(() => undefined);
    const response = await fetcher(page.href, { method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'OronWatch', Accept: 'application/json' }, signal: boundedSignal(deadline) });
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel().catch(() => undefined); throw new BlueskyWatchError(503, 'redirect_refused', 'The Bluesky API redirected. The previous baseline was kept.'); }
    if (response.status === 429) { await response.body?.cancel().catch(() => undefined); throw new BlueskyWatchError(429, 'rate_limited', 'The Bluesky API asked Oron to slow down. The previous baseline was kept.'); }
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new BlueskyWatchError(response.status === 404 ? 404 : 503, response.status === 404 ? 'account_not_found' : 'provider_unavailable', response.status === 404 ? 'The Bluesky account or feed was not found. The previous baseline was kept.' : `The Bluesky API returned HTTP ${response.status}. The previous baseline was kept.`); }
    if ((response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase() !== 'application/json') { await response.body?.cancel().catch(() => undefined); throw new BlueskyWatchError(503, 'invalid_response', 'The Bluesky API returned an unexpected response. The previous baseline was kept.'); }
    let text: string;
    try { text = await readBounded(response, RESPONSE_LIMIT); } catch { throw new BlueskyWatchError(503, 'response_too_large', 'The Bluesky response exceeded the size limit. The previous baseline was kept.'); }
    try { return JSON.parse(text) as unknown; } catch { throw new BlueskyWatchError(503, 'invalid_response', 'The Bluesky API returned invalid JSON. The previous baseline was kept.'); }
  };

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
    const created = typeof record.createdAt === 'string' ? Date.parse(record.createdAt) : NaN;
    const createdAt = Number.isFinite(created) ? new Date(created).toISOString() : null;
    const summary = Array.from(cleanText(record.text)).slice(0, 400).join('');
    items.push({ id: post.uri, createdAt, url: `${APP_ORIGIN}/profile/${profile.did}/post/${encodeURIComponent(match[1])}`, summary, contentHash: await sha256(cleanText(record.text)) });
  }
  return {
    platform: 'bsky.app',
    account: { handle: profile.handle.toLowerCase(), did: profile.did, url: `${APP_ORIGIN}/profile/${profile.did}` },
    items,
    checkedAt: now(),
    coverage: 'Public posts from this exact Bluesky account identity only; at most 20 recent feed items, with replies and reposts excluded. The DID binds the watch if a handle changes. Older and deleted posts may be missed.',
  };
}
