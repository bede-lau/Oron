import {isPrivateHost} from './mcp-remote';
import { publicPageText, readBounded } from './public-page-watch';
import type { PublisherFeedItem, PublisherFeedSnapshot } from './publisher-feed';

export type WordPressFeedId = `wpcom:${string}`;
const siteName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function isWordPressFeedId(id: unknown): id is WordPressFeedId {
  return typeof id === 'string' && id.startsWith('wpcom:') && siteName.test(id.slice(6));
}

export function wordPressHome(id: WordPressFeedId) {
  if (!isWordPressFeedId(id)) throw new Error('Choose a WordPress.com blog home page.');
  return 'https://' + id.slice(6) + '.wordpress.com/';
}

export function wordPressFeedFromUrl(link: string): WordPressFeedId | null {
  let url: URL;
  try { url = new URL(link); } catch { return null; }
  const match = /^([a-z0-9-]+)\.wordpress\.com$/.exec(url.hostname);
  if (!match || !siteName.test(match[1]) || url.protocol !== 'https:' || url.username || url.password || url.port
    || url.search || url.hash || !/^\/(?:feed\/?)?$/.test(url.pathname)) return null;
  return `wpcom:${match[1]}`;
}

function cleanText(raw: unknown, limit: number) {
  return typeof raw === 'string' ? publicPageText(raw, 'text/html').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,limit) : '';
}

const validId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

export async function readWordPressPosts(id: WordPressFeedId, fetcher: typeof fetch = fetch, expectedSiteId?: number, expectedOrigin?: string): Promise<PublisherFeedSnapshot & {siteId:number}> {
  const home = wordPressHome(id);
  const root = 'https://public-api.wordpress.com/rest/v1.1/sites/';
  const signal = AbortSignal.timeout(12_000);
  async function json(path: string) {
    const response = await fetcher(root + path, {headers: {Accept:'application/json'}, redirect:'manual', credentials:'omit', signal});
    if (response.status>=300&&response.status<400){await response.body?.cancel();throw new Error('WordPress.com returned a redirect.');}
    if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      throw new Error('WordPress.com could not read this public blog (HTTP ' + response.status + ').');
    }
    return JSON.parse(await readBounded(response,160_000));
  }
  const site = await json(new URL(home).hostname + '?fields=ID,name,URL');
  if (!validId(site?.ID) || typeof site.URL !== 'string') throw new Error('WordPress.com could not verify the blog.');
  if (expectedSiteId !== undefined && site.ID !== expectedSiteId) throw new Error('The WordPress.com blog identity changed. Confirm a new watch.');
  const canonical = new URL(site.URL);
  if (canonical.protocol !== 'https:' || canonical.username || canonical.password || canonical.port || canonical.hostname.endsWith('.') || isPrivateHost(canonical.hostname)) throw new Error('The blog needs a verified HTTPS address.');
  if (expectedOrigin && canonical.origin !== expectedOrigin) throw new Error('The WordPress.com publisher address changed.');
  const feedTitle = cleanText(site.name,140) || new URL(home).hostname;
  const entries = await json(site.ID + '/posts/?number=20&order_by=date&order=DESC&fields=ID,site_ID,title,date,URL,status,type,password,excerpt');
  if (!Array.isArray(entries?.posts) || entries.posts.length > 20) throw new Error('The blog returned an incomplete post list.');
  const items: PublisherFeedItem[] = [];
  const seen = new Set<number>();
  const checkedAt = Date.now();
  for (const post of entries.posts) {
    if (!post || post.site_ID !== site.ID || !validId(post.ID)) throw new Error('WordPress.com returned an unverified post identity.');
    if (post.status !== 'publish' || post.type !== 'post' || post.password !== '' || seen.has(post.ID)) continue;
    const published = typeof post.date === 'string' ? Date.parse(post.date) : NaN;
    const url = typeof post.URL === 'string' ? new URL(post.URL) : null;
    const title = cleanText(post.title,220);
    if (!Number.isFinite(published) || !title || !url || url.href.length > 2048 || url.origin !== canonical.origin || url.username || url.password) throw new Error('A public blog post is missing its original title, date or link.');
    if (published > checkedAt) continue;
    seen.add(post.ID);
    items.push({id:site.ID + '/' + post.ID, title, url:url.href, summary:cleanText(post.excerpt,220), publishedAt:new Date(published).toISOString(), updatedAt:null, publisher:feedTitle});
  }
  return {siteId:site.ID,feedId:id,feedUrl:home,feedTitle,checkedAt,items,coverage:'Latest 20 publicly published posts from this WordPress.com blog. The original publisher provides the headlines and dates.'};
}

/** Match the entire requested word sequence in a title or public excerpt, including short terms such as AI. */
export function wordPressPostMatches(item: PublisherFeedItem, phrase: string | null) {
  if (!phrase) return true;
  const words = (text: string) => text.normalize('NFKC').toLocaleLowerCase('en-GB').match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? '';
  const search = words(phrase);
  return Boolean(search) && [item.title, item.summary].some(text => (' ' + words(text) + ' ').includes(' ' + search + ' '));
}
