import { readBounded } from './public-page-watch';
import type { PublisherFeedItem, PublisherFeedSnapshot } from './publisher-feed';

export type YouTubeFeedId = `youtube:${string}`;
// Keep only an opaque deduplication token between checks.
export async function uploadFingerprint(id: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('youtube-upload:' + id));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
const channelIdPattern = /^UC[A-Za-z0-9_-]{22}$/;
export function isYouTubeFeedId(input: unknown): input is YouTubeFeedId {
  return typeof input === 'string' && input.startsWith('youtube:') && channelIdPattern.test(input.slice(8));
}

export function youtubeChannelUrl(feedId: YouTubeFeedId) {
  if (!isYouTubeFeedId(feedId)) throw new TypeError('Choose an exact YouTube channel ID.');
  return 'https://www.youtube.com/channel/' + feedId.slice(8);
}

export function youtubeFeedFromUrl(raw: string): YouTubeFeedId | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  const match = /^\/channel\/(UC[A-Za-z0-9_-]{22})\/?$/.exec(url.pathname);
  if (!['https://www.youtube.com', 'https://youtube.com'].includes(url.origin) || url.username || url.password || url.search || url.hash || !match) return null;
  return `youtube:${match[1]}`;
}

interface Channel {
  id?: string;
  contentDetails?: {relatedPlaylists?: {uploads?: string}};
}
interface Video {
  snippet?: {title?: string; channelId?: string; videoOwnerChannelId?: string; resourceId?: {kind?: string; videoId?: string}};
  status?: {privacyStatus?: string};
  contentDetails?: {videoId?: string; videoPublishedAt?: string};
}
export async function readYouTubeUploads(feedId: YouTubeFeedId, apiKey: string | undefined, fetcher: typeof fetch = fetch): Promise<PublisherFeedSnapshot> {
  const feedUrl = youtubeChannelUrl(feedId);
  const channelId = feedId.slice(8);
  if (!apiKey) return (await import('./youtube-atom')).readYouTubeAtom(feedId, fetcher);

  const signal = AbortSignal.timeout(15_000);
  async function rows<T>(method: 'channels' | 'playlistItems', params: Record<string,string>): Promise<T[]> {
    const url = new URL('https://www.googleapis.com/youtube/v3/' + method);
    url.search = new URLSearchParams(params).toString();
    const response = await fetcher(url, {headers: {'X-Goog-Api-Key': apiKey!, Accept: 'application/json'}, redirect: 'manual', signal});
    if (response.status>=300&&response.status<400){await response.body?.cancel();throw new Error('YouTube Data API returned a redirect.');}
    if (!response.ok || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel();
      throw new Error(`YouTube Data API could not verify public uploads (HTTP ${response.status}).`);
    }
    const data = JSON.parse(await readBounded(response, 150_000));
    if (!Array.isArray(data.items) || data.items.length > 50) throw new Error('YouTube returned an invalid uploads response.');
    return data.items;
  }
  const [channel, ...extra] = await rows<Channel>('channels', {part: 'contentDetails', id: channelId, fields: 'items(id,contentDetails/relatedPlaylists/uploads)'});
  const playlist = channel?.contentDetails?.relatedPlaylists?.uploads;
  if (extra.length || channel?.id !== channelId || typeof playlist !== 'string' || !/^[a-zA-Z0-9_-]{2,80}$/.test(playlist)) {
    throw new Error('YouTube could not verify this public channel and its uploads playlist.');
  }
  const videos = await rows<Video>('playlistItems', {part: 'snippet,contentDetails,status', playlistId: playlist, maxResults: '50', fields: 'items(snippet(title,channelId,videoOwnerChannelId,resourceId),contentDetails(videoId,videoPublishedAt),status/privacyStatus)'});
  const items: PublisherFeedItem[] = [];
  const seen = new Set<string>();
  const checkedAt = Date.now();
  for (const video of videos) {
    if (!video || typeof video !== 'object' || !video.status?.privacyStatus) throw new Error('YouTube returned an incomplete upload.');
    if (video.status.privacyStatus !== 'public') continue;
    const details = video.snippet;
    const id = video.contentDetails?.videoId;
    const at = Date.parse(video.contentDetails?.videoPublishedAt || '');
    if (!details || details.channelId !== channelId || details.videoOwnerChannelId !== channelId
      || !id || !/^[A-Za-z0-9_-]{11}$/.test(id) || details.resourceId?.kind !== 'youtube#video' || details.resourceId.videoId !== id
      || typeof details.title !== 'string' || !details.title.trim() || !Number.isFinite(at)) throw new Error('YouTube returned an upload with an unverified channel, video or date.');
    if (seen.has(id) || at > checkedAt) continue;
    seen.add(id);
    items.push({id: await uploadFingerprint(id), title: details.title, url: 'https://www.youtube.com/watch?v=' + id, summary: '', publishedAt: new Date(at).toISOString(), updatedAt: null, publisher: 'YouTube'});
  }
  return {feedId, feedTitle: `YouTube uploads · ${channelId}`, feedUrl, checkedAt, items,
    coverage: 'Latest 50 uploads from the selected channel through the YouTube Data API. Private and unlisted videos are excluded. Older or removed uploads may be missed.'};
}
