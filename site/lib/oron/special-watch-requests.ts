import {vortexQuery,vortexId} from './vortex-events';
import {wordPressFeedFromUrl} from './wordpress-posts';
import {filingWatchRequest} from './sec-filings';
import {marketWatchRequest} from './ecb-market';
import { youtubeFeedFromUrl } from './youtube-uploads';
import { youtubeWatchVideoUrl } from './youtube-video-channel';
import type { PublisherFeedId } from './publisher-feed';
import { appleProductId } from './apple-price';
import { GOV_NEWS_FEED } from './gov-news';
import { isBlueskyHandle } from './bluesky-watch';

export type SpecialWatchRequest =
  | { condition: 'apple_price'; url: string; thresholdPence: number; intervalMinutes: number }
  | { condition: 'gov_news'; url: typeof GOV_NEWS_FEED; topic: string; intervalMinutes: number }
  | { condition: 'publisher_feed'; feedId: PublisherFeedId; query: string | null; sportsTeam?: string; intervalMinutes: number }
  | { condition: 'mastodon_account'; username: string; intervalMinutes: number }
  | { condition: 'bluesky_account'; username: string; intervalMinutes: number }
  | { condition: 'topic_watch'; query: string; intervalMinutes: number };
export type YouTubeVideoWatchRequest={condition:'youtube_video_channel';url:string;intervalMinutes:number};

/** Narrow explicit requests only: never infer price, currency, topic or consent. */
export function parseSpecialWatchRequest(message: string): SpecialWatchRequest | YouTubeVideoWatchRequest | null {
  const text = message.trim();
  if (!/^(?:(?:please|can you|could you|would you)\s+)*(?:watch|monitor|track|let me know|notify me(?:\s+when)?|alert(?: me)?(?:\s+when)?)\b/i.test(text) || /\b(?:don't|do not|never|hypothetically)\b/i.test(text)) return null;
  const frequency = /\b(?:daily|every day)\b/i.test(text) ? 1440 : /\b(?:weekly|every week)\b/i.test(text) ? 10080 : /\b(?:hourly|every hour)\b/i.test(text) ? 60 : 360;
  const interval = text.match(/\bevery\s+(\d{1,3})\s*(minutes?|hours?|days?)\b/i);
  if (/\bevery\b/i.test(text) && !interval && !/\bevery (?:day|hour|week)\b/i.test(text)) throw new TypeError('Choose a supported interval between one hour and seven days.');
  const minutes = interval ? Number(interval[1]) * (/^day/i.test(interval[2]) ? 1440 : /^hour/i.test(interval[2]) ? 60 : 1) : frequency;
  if (minutes < 60 || minutes > 10080) throw new TypeError('Choose a check interval between one hour and seven days.');
  const links = text.match(/https:\/\/[^\s<>"']+/gi) || [];
  if (/\bwordpress\.com\b/i.test(text) && (links.length || /\b(?:blog|site|posts?)\b/i.test(text))) {
    const link = links.length === 1 ? links[0].replace(/[.,;!)]*$/, '') : '';
    const feedId = link && wordPressFeedFromUrl(link);
    if (!feedId) throw new TypeError('Provide one HTTPS WordPress.com blog home URL, such as https://example.wordpress.com/.');
    const criteria = text.replace(links[0] ?? '', ' SOURCE_LINK ').replace(/\b(?:(?:on|from|at)\s+)?SOURCE_LINK\b/gi, ' ').replace(/\b(?:daily|weekly|hourly|every\s+(?:\d{1,3}\s*(?:minutes?|hours?|days?)|day|hour|week))\b/gi, ' ').trim().replace(/[.!?]+$/, '').trim();
    if (/\b(?:posts?|articles?)\s+(?:tagged|categorised|categorized|written by|by)\b|\b(?:in|with)\s+(?:the\s+)?(?:category|tag)\b/i.test(criteria)) {
      throw new TypeError('Choose a phrase to match in post titles or excerpts. This watch can’t filter by author, tag or category.');
    }
    const topic = criteria.match(/\b(?:about|matching|mentioning|containing|on|for)\s+(.+)$/i)?.[1]
      .replace(/^(?:(?:its|the|any|new|public|blog)\s+)*(?:posts?|articles?|updates?)\b\s*(?:(?:about|on|matching|mentioning|containing)\s+)?/i, '')
      .replace(/\s+(?:on|from|at)\s*$/i, '').trim().replace(/^["“](.+)["”]$/, '$1') || null;
    if (topic && (topic.length > 180 || !/[\p{L}\p{N}]/u.test(topic) || /[\r\n\u0000-\u001f]/u.test(topic))) throw new TypeError('Choose one short topic phrase for this blog.');
    if ((!topic || /^(?:about|on|matching|mentioning|containing)$/i.test(topic)) && /\b(?:about|matching|mentioning|containing|only)\b/i.test(criteria)) throw new TypeError('Enter the topic phrase to match in post titles or excerpts.');
    return {condition:'publisher_feed',feedId,query:topic,intervalMinutes:minutes};
  }
  const youtubeSource = links.some(link => /youtube\.com|youtu\.be/i.test(link));
  const bareChannelIds=text.split(/\s+/).map(word=>word.replace(/[.,;!?)]*$/,'')).filter(word=>/^UC[A-Za-z0-9_-]{22}$/.test(word));
  if (youtubeSource || bareChannelIds.length || (/\byoutube\b/i.test(text) && /\b(?:channel|uploads?)\b/i.test(text))) {
    const targets=[...links,...bareChannelIds];
    const raw=targets.length===1?targets[0].replace(/[.,;!?)]*$/,''):'';
    const feedId=raw?youtubeFeedFromUrl(bareChannelIds.length?'https://www.youtube.com/channel/'+raw:raw):null;
    const criteria = text.replace(raw || '', '');
    const video=feedId?null:youtubeWatchVideoUrl(raw);
    if (/\b(?:only|about|matching|shorts|live streams?|reels|titles? contain|keywords?)\b/i.test(criteria)) throw new TypeError('This channel watch checks all new public uploads. Topic and format filters are unavailable.');
    if (video) {
      if (!/\b(?:new|future) (?:public )?uploads\b/i.test(criteria)) throw new TypeError('To follow its channel, ask me to watch this YouTube video for new uploads.');
      return {condition:'youtube_video_channel',url:video,intervalMinutes:minutes};
    }
    if (!feedId) throw new TypeError('Provide one exact YouTube channel ID, its channel URL or a public video link.');
    return {condition:'publisher_feed', feedId, query:null, intervalMinutes:minutes};
  }
  const accountAddresses = [...text.matchAll(/(?:^|\s)@([A-Za-z0-9_][A-Za-z0-9_.-]{0,29})@mastodon\.social\b/giu)];
  const blueskyAddresses = [...text.matchAll(/(?:^|\s)@([A-Za-z0-9][A-Za-z0-9.-]{1,252})(?=\b|$)/giu)].filter(match => isBlueskyHandle(match[1]));
  if (accountAddresses.length > 1) throw new TypeError('Provide one Mastodon account per watch.');
  const accountAddress = accountAddresses[0];
  const mastodonLink = links.find(link => /mastodon\.social/i.test(link));
  if (mastodonLink || accountAddress) {
    if (links.length > 1) throw new TypeError('Provide one Mastodon profile per watch.');
    let username = accountAddress?.[1];
    if (mastodonLink) {
      let url: URL;
      try { url = new URL(mastodonLink.replace(/[.,;!?)]*$/, '')); }
      catch { throw new TypeError('Use a profile link on mastodon.social.'); }
      const match = url.origin === 'https://mastodon.social' && /^\/@([A-Za-z0-9_][A-Za-z0-9_.-]{0,29})\/?$/u.exec(url.pathname);
      if (!match || url.search || url.hash || url.username || url.password || url.port) throw new TypeError('Use one profile link in the form https://mastodon.social/@name. Post links and other Mastodon instances are not supported.');
      if (username && username.toLowerCase() !== match[1].toLowerCase()) throw new TypeError('The account handle and profile link do not match.');
      username = match[1];
    }
    if (!username) throw new TypeError('Provide an exact account such as @name@mastodon.social.');
    return { condition: 'mastodon_account', username: username.toLowerCase(), intervalMinutes: minutes };
  }
  const blueskyLink = links.find(link => /bsky\.app/i.test(link));
  if (blueskyLink || blueskyAddresses.length) {
    if (blueskyAddresses.length > 1 || links.length > 1 || accountAddress) throw new TypeError('Provide one Bluesky account per watch.');
    let username = blueskyAddresses[0]?.[1];
    if (blueskyLink) {
      let url: URL;
      try { url = new URL(blueskyLink.replace(/[.,;!?)]*$/, '')); }
      catch { throw new TypeError('Use a profile link on bsky.app.'); }
      const match = url.origin === 'https://bsky.app' && /^\/profile\/([^/]+)\/?$/u.exec(url.pathname);
      let pathHandle: string | undefined;
      try { pathHandle = match ? decodeURIComponent(match[1]) : undefined; } catch { /* Invalid encoded handle. */ }
      if (!pathHandle || !isBlueskyHandle(pathHandle) || url.search || url.hash || url.username || url.password || url.port) throw new TypeError('Use one exact Bluesky profile link in the form https://bsky.app/profile/handle.bsky.social.');
      if (username && username.toLowerCase() !== pathHandle.toLowerCase()) throw new TypeError('The Bluesky handle and profile link do not match.');
      username = pathHandle;
    }
    if (!username || !isBlueskyHandle(username)) throw new TypeError('Provide one exact Bluesky handle such as @name.bsky.social.');
    return { condition: 'bluesky_account', username: username.toLowerCase(), intervalMinutes: minutes };
  }
  if (links.some(link => /bsky|bluesky/i.test(link))) throw new TypeError('Only exact profile links on bsky.app are supported for Bluesky watches.');
  if (links.some(link => /mastodon/i.test(link))) throw new TypeError('Only exact local profile links on mastodon.social are supported.');
  if (/\b(?:gov\.uk|government)\s+news\b/i.test(text)) {
    const match = text.match(/\b(?:gov\.uk|government)\s+news\s+about\s+(.+?)(?:\s+(?:daily|weekly|hourly|every\s+.+))?[.!]?$/i);
    const topic = match?.[1]?.trim() || '';
    if (!topic || topic.length > 100 || /[\r\n\u0000-\u001f]/.test(topic)) throw new TypeError('Tell me the exact topic for the GOV.UK news watch.');
    return { condition: 'gov_news', url: GOV_NEWS_FEED, topic, intervalMinutes: minutes };
  }
  if (!links.length && /\btechcrunch\b/i.test(text)) {
    const topicMatch=text.match(/\b(?:about|on)\s+(.+?)(?=\s+(?:daily|weekly|hourly|every\s+\d{1,3}\s*(?:minutes?|hours?|days?)|every\s+(?:day|hour|week))\b|[.!?]|$)/i);
    const query=topicMatch?.[1]?.replace(/\btechcrunch\b/ig,'').trim()||null;
    if(query&&query.length>180)throw new TypeError('Keep the TechCrunch topic under 180 characters.');
    return {condition:'publisher_feed',feedId:'techcrunch',query,intervalMinutes:minutes};
  }
  if (!links.length) {
    const query = text.replace(/^(?:(?:please|can you|could you|would you)\s+)*(?:watch|monitor|track|let me know|notify me(?:\s+when)?|alert(?: me)?(?:\s+when)?)\s+/i, '')
      .replace(/\b(?:daily|weekly|hourly|every\s+\d{1,3}\s*(?:minutes?|hours?|days?)|every\s+(?:day|hour|week))\b/ig, '')
      .replace(/[.!?]+$/g, '').trim();
    if (/\b(?:this|that|the)\s+(?:page|website|webpage|site)\b/i.test(query)) return null;
    if (!query || query.length < 3 || query.length > 240 || /[\r\n\u0000-\u001f]/.test(query)) return null;
    const venue=vortexQuery(query);
    if(venue)return {condition:'publisher_feed',feedId:vortexId,query:venue.artist,intervalMinutes:minutes};
    const market=marketWatchRequest(query)||filingWatchRequest(query);
    if(market)return {condition:'publisher_feed',feedId:market,query:null,intervalMinutes:minutes};
    return { condition: 'topic_watch', query, intervalMinutes: minutes };
  }
  if (!links.some(link => /^https:\/\/apps\.apple\.com\//i.test(link))) return null;
  if (links.length !== 1) throw new TypeError('Please provide one App Store link per watch.');
  const input = links[0].replace(/[.,;!?)]*$/, '');
  const productId = appleProductId(input);
  const amount = text.match(/\b(?:below|under|less than)\s*(?:£|GBP\s*)(\d{1,7})(?:\.(\d{1,2}))?\b/i);
  if (!amount) throw new TypeError('Tell me the price threshold in pounds, for example “below £5”.');
  const thresholdPence = Number(amount[1]) * 100 + Number((amount[2] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(thresholdPence) || thresholdPence <= 0) throw new TypeError('Choose a price above £0.');
  return { condition: 'apple_price', url: `https://apps.apple.com/gb/app/id${productId}`, thresholdPence, intervalMinutes: minutes };
}
