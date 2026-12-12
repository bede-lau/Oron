import {SocialWatchError, socialWatchPost, socialWatchTransport, type SocialWatchItem} from './social-watch-transport';

const ORIGIN = 'https://mastodon.social';
const HANDLE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,29}$/u;
const ACCOUNT_ID = /^\d{1,40}$/u;
const STATUS_ID = /^\d{1,40}$/u;
export type MastodonWatchItem = SocialWatchItem;
export type MastodonWatchSnapshot = {
  platform: 'mastodon.social';
  account: { handle: string; url: string };
  items: MastodonWatchItem[];
  checkedAt: number;
  coverage: string;
};

export class MastodonWatchError extends SocialWatchError {}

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

function publicJsonPath(url: URL): boolean {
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
    let url = `${ORIGIN}/@${username}/${status.id}`;
    if (typeof status.url === 'string') {
      try {
        const candidate = new URL(status.url);
        if (candidate.origin === ORIGIN && candidate.pathname.toLowerCase().startsWith(`/@${username.toLowerCase()}/`)) url = candidate.href;
      } catch { /* Construct a safe permalink from the trusted account and status ID. */ }
    }
    return socialWatchPost(status.id, status.created_at, url, mastodonText(status.content));
  })).then(items => items.filter((item): item is MastodonWatchItem => item !== null));
}

/** Read one exact, locally hosted Mastodon account. No remote-instance resolution or status search. */
export async function readMastodonAccount(username: string, fetcher: typeof fetch = fetch, now = Date.now): Promise<MastodonWatchSnapshot> {
  if (typeof username !== 'string' || !HANDLE.test(username)) throw new MastodonWatchError(400, 'invalid_handle', 'Use one mastodon.social account username.');
  const handle = username.toLowerCase();
  const request = socialWatchTransport({
    origin: ORIGIN, name: 'Mastodon', permits: publicJsonPath, ErrorType: MastodonWatchError, scope: 'API',
    robots: 'The instance', rateLimit: 'The Mastodon instance asked Oron to slow down.',
    unexpected: 'Mastodon returned an unexpected response.', invalidJson: 'Mastodon returned invalid JSON.',
  },fetcher);
  const json = (path: string) => request(path,text => {
    let response: Response;
    try { response=new Response(text,{status:200,headers:{'content-type':'application/json'}}); }
    catch { throw new MastodonWatchError(503, 'invalid_response', 'Mastodon returned an invalid response. The previous baseline was kept.'); }
    return response.json();
  });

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
