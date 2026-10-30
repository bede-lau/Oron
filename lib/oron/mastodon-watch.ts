import { readBounded, robotsAllow, robotsDelayMs } from './public-page-watch';

const ORIGIN = 'https://mastodon.social';
const HANDLE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,29}$/u;
const ACCOUNT_ID = /^\d{1,40}$/u;
const STATUS_ID = /^\d{1,40}$/u;
const ROBOTS_LIMIT = 64_000;
const RESPONSE_LIMIT = 750_000;
const REQUEST_TIMEOUT_MS = 10_000;
const TOTAL_TIMEOUT_MS = 30_000;

export type MastodonWatchItem = { id: string; createdAt: string | null; url: string; summary: string; contentHash: string };
export type MastodonWatchSnapshot = {
  platform: 'mastodon.social';
  account: { handle: string; url: string };
  items: MastodonWatchItem[];
  checkedAt: number;
  coverage: string;
};

export class MastodonWatchError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

function boundedSignal(deadline: number): AbortSignal {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new MastodonWatchError(503, 'timeout', 'The Mastodon check exceeded its time limit. The previous baseline was kept.');
  return AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remaining));
}

function mastodonText(html: string): string {
  return html
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, ' ')
    .replace(/<br\s*\/?>|<\/(?:p|div|li|blockquote)\s*>/giu, '\n')
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39|#\d{1,7}|#x[0-9a-f]{1,6});/giu, entity => {
      const named: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ', '&#39;': "'" };
      const lower = entity.toLowerCase(); if (named[lower]) return named[lower];
      const code = lower.startsWith('&#x') ? Number.parseInt(lower.slice(3, -1), 16) : Number.parseInt(lower.slice(2, -1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
    })
    .replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim();
}

function sha256(value: string): Promise<string> {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)).then(bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join(''));
}

function publicJsonPath(path: string): boolean {
  const url = new URL(path, ORIGIN);
  if (url.origin !== ORIGIN || url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  if (url.pathname === '/robots.txt' && !url.search) return true;
  if (url.pathname === '/api/v2/search' && url.searchParams.get('type') === 'accounts' && url.searchParams.get('limit') === '5' && url.searchParams.size === 3 && !!url.searchParams.get('q')) return true;
  if (/^\/api\/v1\/accounts\/\d{1,40}$/u.test(url.pathname) && !url.search) return true;
  return /^\/api\/v1\/accounts\/\d{1,40}\/statuses$/u.test(url.pathname)
    && url.searchParams.get('limit') === '12'
    && url.searchParams.get('exclude_replies') === 'true'
    && url.searchParams.get('exclude_reblogs') === 'true'
    && url.searchParams.size === 3;
}

function accountMatch(rows: unknown, username: string): Record<string, unknown> {
  if (!Array.isArray(rows)) throw new MastodonWatchError(503, 'invalid_response', 'Mastodon returned an invalid account search response. The previous baseline was kept.');
  const expected = username.toLowerCase();
  const matching = rows.filter((value): value is Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const account = value as Record<string, unknown>;
    if (typeof account.acct !== 'string' || typeof account.url !== 'string') return false;
    try {
      const url = new URL(account.url);
      return url.origin === ORIGIN && account.acct.toLowerCase() === expected && url.pathname.toLowerCase() === `/@${expected}`;
    } catch { return false; }
  });
  if (!matching.length) throw new MastodonWatchError(404, 'account_not_found', 'No exact public account was found on mastodon.social. The previous baseline was kept.');
  if (matching.length !== 1) throw new MastodonWatchError(409, 'account_ambiguous', 'The account search returned more than one exact match. The previous baseline was kept.');
  const account = matching[0];
  if (typeof account.id !== 'string' || !ACCOUNT_ID.test(account.id) || account.locked !== false || account.indexable !== true) {
    throw new MastodonWatchError(403, 'account_not_public', 'This account is locked or is not publicly indexable. The previous baseline was kept.');
  }
  return account;
}

function normalizeStatuses(raw: unknown, username: string): Promise<MastodonWatchItem[]> {
  if (!Array.isArray(raw)) throw new MastodonWatchError(503, 'invalid_response', 'Mastodon returned an invalid status response. The previous baseline was kept.');
  return Promise.all(raw.slice(0, 12).map(async value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MastodonWatchError(503, 'invalid_response', 'Mastodon returned an invalid status item. The previous baseline was kept.');
    const status = value as Record<string, unknown>;
    if (status.visibility !== 'public' || status.reblog) return null;
    if (typeof status.id !== 'string' || !STATUS_ID.test(status.id) || typeof status.content !== 'string') throw new MastodonWatchError(503, 'invalid_response', 'Mastodon returned an incomplete public status. The previous baseline was kept.');
    const created = typeof status.created_at === 'string' ? Date.parse(status.created_at) : NaN;
    const createdAt = Number.isFinite(created) ? new Date(created).toISOString() : null;
    let url = `${ORIGIN}/@${username}/${status.id}`;
    if (typeof status.url === 'string') {
      try {
        const candidate = new URL(status.url);
        if (candidate.origin === ORIGIN && candidate.pathname.toLowerCase().startsWith(`/@${username.toLowerCase()}/`)) url = candidate.href;
      } catch { /* Construct a safe permalink from the trusted account and status ID. */ }
    }
    const fullText = mastodonText(status.content);
    return { id: status.id, createdAt, url, summary: Array.from(fullText).slice(0, 400).join(''), contentHash: await sha256(fullText) };
  })).then(items => items.filter((item): item is MastodonWatchItem => item !== null));
}

/** Read one exact, locally hosted Mastodon account. No remote-instance resolution or status search. */
export async function readMastodonAccount(username: string, fetcher: typeof fetch = fetch, now = Date.now): Promise<MastodonWatchSnapshot> {
  if (typeof username !== 'string' || !HANDLE.test(username)) throw new MastodonWatchError(400, 'invalid_handle', 'Use one mastodon.social account username.');
  const handle = username.toLowerCase();
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  const request = async (path: string): Promise<Response> => {
    if (!publicJsonPath(path)) throw new MastodonWatchError(400, 'request_refused', 'The Mastodon request is outside the approved API scope.');
    const page = new URL(path, ORIGIN);
    const robots = await fetcher(`${ORIGIN}/robots.txt`, { method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'OronWatch', Accept: 'text/plain' }, signal: boundedSignal(deadline) });
    if (robots.status !== 404 && robots.status !== 410) {
      if (!robots.ok || !(robots.headers.get('content-type') || '').toLowerCase().startsWith('text/')) throw new MastodonWatchError(503, 'robots_unavailable', 'The instance monitoring policy could not be checked. The previous baseline was kept.');
      const rules = await readBounded(robots, ROBOTS_LIMIT);
      if (!robotsAllow(rules, page.pathname)) throw new MastodonWatchError(403, 'robots_denied', 'The instance robots policy does not allow this request. The previous baseline was kept.');
      const delayMs = robotsDelayMs(rules);
      if (delayMs > 10_000) throw new MastodonWatchError(503, 'crawl_delay', 'The instance requires a longer delay than this monitor supports. The previous baseline was kept.');
      if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    }
    const response = await fetcher(page.href, { method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'OronWatch', Accept: 'application/json' }, signal: boundedSignal(deadline) });
    if (response.status >= 300 && response.status < 400) throw new MastodonWatchError(503, 'redirect_refused', 'The Mastodon API redirected. The previous baseline was kept.');
    if (response.status === 429) throw new MastodonWatchError(429, 'rate_limited', 'The Mastodon instance asked Oron to slow down. The previous baseline was kept.');
    if (!response.ok) throw new MastodonWatchError(503, 'provider_unavailable', `The Mastodon API returned HTTP ${response.status}. The previous baseline was kept.`);
    if ((response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new MastodonWatchError(503, 'invalid_response', 'Mastodon returned an unexpected response. The previous baseline was kept.');
    let text: string;
    try { text = await readBounded(response, RESPONSE_LIMIT); }
    catch { throw new MastodonWatchError(503, 'response_too_large', 'The Mastodon response exceeded the size limit. The previous baseline was kept.'); }
    try { return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } }); }
    catch { throw new MastodonWatchError(503, 'invalid_response', 'Mastodon returned an invalid response. The previous baseline was kept.'); }
  };
  const json = async (path: string): Promise<unknown> => {
    const response = await request(path);
    try { return await response.json(); }
    catch { throw new MastodonWatchError(503, 'invalid_response', 'Mastodon returned invalid JSON. The previous baseline was kept.'); }
  };

  const search = new URL('/api/v2/search', ORIGIN);
  search.searchParams.set('q', handle);
  search.searchParams.set('type', 'accounts');
  search.searchParams.set('limit', '5');
  const searchResult = await json(`${search.pathname}${search.search}`);
  const accountRows = Array.isArray(searchResult) ? searchResult : searchResult && typeof searchResult === 'object' && !Array.isArray(searchResult) ? (searchResult as Record<string, unknown>).accounts : null;
  const account = accountMatch(accountRows, handle);
  const accountPath = `/api/v1/accounts/${account.id}`;
  const profile = await json(accountPath) as Record<string, unknown>;
  if (!profile || profile.id !== account.id || profile.locked !== false || profile.indexable !== true) throw new MastodonWatchError(403, 'account_not_public', 'The account is not confirmed as public and indexable. The previous baseline was kept.');
  const statusPath = `${accountPath}/statuses?limit=12&exclude_replies=true&exclude_reblogs=true`;
  const items = await normalizeStatuses(await json(statusPath), handle);
  return {
    platform: 'mastodon.social',
    account: { handle: `@${handle}@mastodon.social`, url: `${ORIGIN}/@${handle}` },
    items,
    checkedAt: now(),
    coverage: 'Public statuses only from this exact mastodon.social account; at most 12 recent statuses, with replies and boosts excluded. The account must remain publicly indexable. This is not a full archive; older or deleted statuses may be missed.',
  };
}
