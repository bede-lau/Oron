import {structuredSnapshot} from './public-structured-snapshot';
import {vortexId,readVortex} from './vortex-events';
import {isWordPressFeedId,readWordPressPosts} from './wordpress-posts';
import { db, get, runtime, type RecordItem } from './store';
import { HttpError } from './auth';
import { turnFenceGuard, type TurnFence } from './turn-guard';
import { publicWatchUrl, readPublicWatchPage } from './public-page-watch';
import { registeredAgentWebsite } from './agent-runtime-client';
import { readApplePrice, appleProductId } from './apple-price';
import { readGovNews, GOV_NEWS_FEED } from './gov-news';
import { reserveMonitorRead, claimMonitorFetch, releaseMonitorFetch } from './monitor-limits';
import type { SpecialWatchRequest } from './special-watch-requests';
import { searchStructuredWeb, type StructuredWebSearchResult } from './structured-web-search';
import { qualifySearchWatchItem, type SearchWatchSnapshot } from './public-search-watch';
import { planWebRetrieval } from './retrieval-strategy';
import {isSecId,readFilings} from './sec-filings';
import {ecbNewsId, isFxId, fxSnapshot} from './ecb-market';
import { isSportsFeedId, readSportsTeam } from './openliga-watch';
import { isYouTubeFeedId, readYouTubeUploads } from './youtube-uploads';
import { readYouTubePushUploads,youtubePushCoverage,type YouTubePushReference } from './youtube-websub';
import { PUBLISHER_FEEDS, isPublisherFeedId, publisherFeedUrl, readPublisherFeed, type PublisherFeedId } from './publisher-feed';
import { readMastodonAccount, MastodonWatchError } from './mastodon-watch';
import { readBlueskyAccount, BlueskyWatchError, isBlueskyHandle } from './bluesky-watch';

export type PublicWatchProposal = ({ url: string; intervalMinutes: number; condition: 'page_change' } | SpecialWatchRequest) & { id: string; expiresAt: number; youtubeApiOnly?:true;youtubeMode?:'data-api'|'push' };
export type ParsedPublicWatchRequest = { url:string;intervalMinutes:number } | { condition:'topic_watch';query:string;intervalMinutes:number };

function safePublicSearchTarget(input:string):string|null{
  if(input.length>2048||/[\u0000-\u0020\u007f]/u.test(input))return null;
  let url:URL;try{url=new URL(input);}catch{return null;}
  const host=url.hostname.toLocaleLowerCase('en-US').replace(/\.$/u,'');
  for(const key of [...url.searchParams.keys()])if(/^utm_[a-z0-9_]+$/iu.test(key)||/^(?:fbclid|gclid|igsh|igshid)$/iu.test(key))url.searchParams.delete(key);
  url.hash='';
  let path:string;try{path=decodeURIComponent(url.pathname);}catch{return null;}
  if(url.protocol!=='https:'||!host.includes('.')||url.username||url.password||url.port||url.search||host.startsWith('[')||/^\d+(?:\.\d+){3}$/u.test(host)||/(?:^|\.)(?:localhost|local|internal|test|example|invalid|onion)$/u.test(host)||host==='metadata'||host==='metadata.google.internal'||/(?:^|[/._-])(?:login|signin|sign-in|logout|checkout|payment|unsubscribe|register|delete|oauth|token)(?:[/._-]|$)/iu.test(path))return null;
  return url.href;
}

export function parsePublicWatchRequest(message: string): ParsedPublicWatchRequest | null {
  const text = message.trim();
  if (!/^(?:(?:please|can you|could you|would you)\s+)*(?:watch|monitor|track|let me know|tell me|notify me|alert me)\b/i.test(text)) return null;
  if (/\b(?:don't|do not|never|not|if you could|hypothetically)\b/i.test(text)) return null;
  if (!/\b(?:watch|monitor|track|changes?|updated?)\b/i.test(text)) return null;
  const links = text.match(/https:\/\/[^\s<>"']+/gi) || [];
  if (links.length > 1) throw new TypeError('Please provide one page link per watch.');
  const raw = links[0]?.replace(/[.,;!?)]*$/, '');
  if (!raw) return null;
  const explicit = text.match(/\bevery\s+(\d{1,3})\s*(minutes?|mins?|hours?|hrs?|days?)\b/i);
  if (/\bevery\b/i.test(text) && !explicit && !/\bevery (?:day|hour|week)\b/i.test(text)) throw new TypeError('Choose an interval between one hour and seven days.');
  const units = explicit?.[2].toLowerCase() || '';
  const intervalMinutes = explicit ? Number(explicit[1]) * (units.startsWith('d') ? 1440 : units.startsWith('h') ? 60 : 1) : /\bweekly\b|\bevery week\b/i.test(text) ? 10080 : /\bdaily\b|\bevery day\b/i.test(text) ? 1440 : /\bhourly\b|\bevery hour\b/i.test(text) ? 60 : 360;
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 60 || intervalMinutes > 10080) throw new TypeError('Choose a check interval between one hour and seven days.');
  if (/\b(?:price|below|under|deal|discount)\b|[$£€]/i.test(text)) {
    try { publicWatchUrl(raw); return null; } catch { /* safe unsupported public URLs can use indexed search below */ }
  }
  try { return { url:publicWatchUrl(raw), intervalMinutes }; }
  catch(error) {
    const safeUrl=safePublicSearchTarget(raw);
    if(!safeUrl)throw error;
    const query=text.replace(raw,' ').replace(/^(?:(?:please|can you|could you|would you)\s+)*(?:watch|monitor|track|let me know|tell me|notify me|alert me)\s*/i,'')
      .replace(/\bevery\s+\d{1,3}\s*(?:minutes?|mins?|hours?|hrs?|days?)\b|\b(?:daily|weekly|hourly)\b/ig,' ')
      .replace(/[.!?]+$/g,'').replace(/\s+/gu,' ').trim();
    const searchQuery=(query?`${query} `:'Track public updates from ')+safeUrl;
    if(searchQuery.length>240)throw new TypeError('Keep the public search watch question under 240 characters.');
    return {condition:'topic_watch',query:searchQuery,intervalMinutes};
  }
}

function storedData(record: RecordItem): Record<string, unknown> {
  const data: Record<string, unknown> = { ...record }; delete data.id; delete data.createdAt; delete data.updatedAt; return data;
}
async function digest(content: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))), byte => byte.toString(16).padStart(2, '0')).join('');
}

function hardQualifierGaps(snapshot:SearchWatchSnapshot,query:string,watchStartedAt:number):string[]{
  const now=snapshot.checkedAt;
  if(!snapshot.items.length)return ['relevant, citation-linked candidate items'];
  const reasons=new Set<string>();
  for(const item of snapshot.items){const result=qualifySearchWatchItem(item,query,watchStartedAt,now);if(result.reason)reasons.add(result.reason);}
  return [...reasons];
}

function mergeStructuredResults(first:StructuredWebSearchResult,second:StructuredWebSearchResult):StructuredWebSearchResult{
  return {...second,items:[...first.items,...second.items],consultedURLs:[...new Set([...first.consultedURLs,...second.consultedURLs])],actionSourceCount:first.actionSourceCount+second.actionSourceCount,toolCallCount:first.toolCallCount+second.toolCallCount,limitation:second.limitation||first.limitation};
}

export function monitorProviderKey(provider: string, url: string): 'apple' | 'gov' | 'scot' | 'wales' | 'github' | 'search' | 'publisher' | 'mastodon' | 'bluesky' {
  if (provider === 'apple-price') return 'apple';
  if (provider === 'gov-news') return 'gov';
  if (provider === 'web-search-watch') return 'search';
  if (provider === 'publisher-feed') return 'publisher';
  if (provider === 'mastodon-account') return 'mastodon';
  if (provider === 'bluesky-account') return 'bluesky';
  const host = new URL(publicWatchUrl(url)).hostname;
  if (host === 'www.gov.scot') return 'scot';
  if (host === 'www.gov.wales') return 'wales';
  if (host === 'raw.githubusercontent.com') return 'github';
  return 'gov';
}

type PushRead={reference:YouTubePushReference;notBefore:number;now:number};
type MonitorReadOptions={watchStartedAt?:number;identity?:string;wordPressSiteId?:number;youtubeApiOnly?:boolean;youtubeMode?:'data-api'|'push';push?:PushRead};
async function readMonitorSource(owner: string, provider: string, url: string, topic?: string, feedId?: PublisherFeedId,
  {watchStartedAt=Date.now()-60_000,identity,wordPressSiteId,youtubeApiOnly=false,youtubeMode,push}:MonitorReadOptions={}) {
  const key = monitorProviderKey(provider, url); const lockKey = `provider:${key}`;
  const lease = await claimMonitorFetch(lockKey, Date.now(), provider === 'web-search-watch' ? 240_000 : 60_000);
  if (!lease) throw new HttpError(429, 'The source is busy. Please retry shortly.');
  let cooldown = 0;
  try {
    if (!await reserveMonitorRead(key, Date.now(), owner)) throw new HttpError(429, 'The source is busy. Please retry shortly.');
    if (provider === 'apple-price') {
      const value = await readApplePrice(url);
      const content = JSON.stringify({ productId:value.productId, title:value.title, pricePence:value.pricePence, currency:value.currency, sourceUrl:value.sourceUrl });
      return { title:value.title, url:value.sourceUrl, content, checkedAt:value.checkedAt, coverage:'GB App Store listing price only; in-app purchases and subscriptions are excluded.' };
    }
    if (provider === 'gov-news') {
      const value = await readGovNews(topic || '', fetch, delay => { cooldown = delay; });
      return { title:`GOV.UK news: ${topic}`, url:value.sourceUrl, content:JSON.stringify(value.items), checkedAt:value.checkedAt, coverage:value.coverage };
    }
    if (provider === 'mastodon-account') {
      if (!topic || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,29}$/u.test(topic)) throw new TypeError('Choose one exact mastodon.social account.');
      try {
        const value = await readMastodonAccount(topic);
        const content = JSON.stringify({ account:value.account, items:value.items, coverage:value.coverage });
        return { title:`Mastodon ${value.account.handle}`, url:value.account.url, content, checkedAt:value.checkedAt, coverage:value.coverage };
      } catch (error) {
        if (error instanceof MastodonWatchError) throw new HttpError(error.status, error.message);
        throw error;
      }
    }
    if (provider === 'bluesky-account') {
      if (!topic || !isBlueskyHandle(topic) || identity !== undefined && !/^did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,256}$/u.test(identity)) throw new TypeError('Choose one exact Bluesky account.');
      try {
        const value = await readBlueskyAccount(topic, identity);
        const content = JSON.stringify({ account:value.account, items:value.items, coverage:value.coverage });
        return { title:`Bluesky @${value.account.handle}`, url:value.account.url, content, checkedAt:value.checkedAt, coverage:value.coverage, did:value.account.did };
      } catch (error) {
        if (error instanceof BlueskyWatchError) throw new HttpError(error.status, error.message);
        throw error;
      }
    }
    if (provider === 'web-search-watch') {
      if (!topic || topic.length > 240) throw new TypeError('Add a public search watch question.');
      // Reserve one bounded exact-criteria verification pass so typed claim
      // evaluation can feed missing dates, locations and prices back into search.
      const started=Date.now();
      const plan=planWebRetrieval(topic);
      const initialCaps=plan.effort==='high'?{maxToolCalls:plan.firstRoundToolCalls,maxOutputTokens:9_000,timeoutMs:135_000}:plan.effort==='medium'?{maxToolCalls:plan.firstRoundToolCalls,maxOutputTokens:6_000,timeoutMs:67_500}:{maxToolCalls:plan.firstRoundToolCalls,maxOutputTokens:4_000,timeoutMs:plan.timeoutMs};
      const reasoningEffort=plan.effort==='low'?'low':'medium';
      const first=await searchStructuredWeb(topic,{effort:reasoningEffort,searchContextSize:plan.contextSize,maxToolCalls:initialCaps.maxToolCalls,maxOutputTokens:initialCaps.maxOutputTokens,timeoutMs:initialCaps.timeoutMs});
      let result=first;
      let snapshot=structuredSnapshot(result,topic);
      const qualifies=(value:SearchWatchSnapshot)=>value.items.some(item=>qualifySearchWatchItem(item,topic,watchStartedAt,value.checkedAt).eligible);
      const gapReasons=hardQualifierGaps(snapshot,topic,watchStartedAt);
      const elapsed=Date.now()-started;
      const maximumCalls=plan.maxTotalToolCalls;
      const maximumOutput=plan.maxOutputTokens;
      const usedCalls=first.toolCallCount;
      const usedOutput=Number(first.receipt.usage?.output_tokens||0);
      const remainingSearchMs=Math.min(Math.max(0,plan.timeoutMs-elapsed),Math.max(0,180_000-elapsed));
      if(first.status==='completed'&&!qualifies(snapshot)&&gapReasons.length&&usedCalls<maximumCalls&&usedOutput<maximumOutput&&remainingSearchMs>=5_000){
        const missing=gapReasons.join('; ').slice(0,800);
        const priorUrls=first.consultedURLs.slice(0,4).map(value=>value.slice(0,180));
        const targeted=[`Original watch request: ${topic}.`,`No item from the first pass satisfied these requested qualifiers: ${missing}.`,`Search one targeted follow-up, preferring official organizers, venues, or ticketing sources.`,`Keep each distinct event as its own result with an exact full-year date and the requested location together.`,`Do not infer missing fields.`,`Prior source URLs already checked: ${priorUrls.join('; ')}.`,`Look for new or more authoritative sources and leave unsupported details unknown.`].join(' ').slice(0,1_900);
        const remainingCalls=Math.max(1,maximumCalls-usedCalls);
        const remainingOutput=Math.max(500,maximumOutput-usedOutput);
        const verification=await searchStructuredWeb(targeted,{effort:reasoningEffort,searchContextSize:plan.contextSize,maxToolCalls:remainingCalls,maxOutputTokens:remainingOutput,timeoutMs:remainingSearchMs});
        result=mergeStructuredResults(first,verification);
        snapshot=structuredSnapshot(result,topic);
      }
      const finalGaps=hardQualifierGaps(snapshot,topic,watchStartedAt);
      const evidenceLimitation=!qualifies(snapshot)?`Requested evidence remains incomplete after bounded search: ${finalGaps.join('; ')||'no citation-linked result matched the watch criteria'}.`:null;
      const content = JSON.stringify(snapshot);
      const providerLimitation=result.status!=='completed'?result.limitation:null;
      return { title:`Public search: ${topic.slice(0,120)}`, url:'https://api.openai.com/v1/responses', content, checkedAt:snapshot.checkedAt, coverage:[snapshot.coverage,result.limitation].filter(Boolean).join(' '), receipts:[first.receipt,...(result===first?[]:[result.receipt])], partialReason:providerLimitation||evidenceLimitation||null };
    }
    if (provider === 'publisher-feed') {
      if (feedId===vortexId) {
        const value=await readVortex();
        return {title:value.feedTitle,url:value.feedUrl,content:JSON.stringify(value),checkedAt:value.checkedAt,coverage:value.coverage};
      }
      if (isWordPressFeedId(feedId)) {
        const value = await readWordPressPosts(feedId, fetch, wordPressSiteId);
        return {title:value.feedTitle,url:value.feedUrl,content:JSON.stringify(value),checkedAt:value.checkedAt,coverage:value.coverage,wordPressSiteId:value.siteId};
      }
      if (isSecId(feedId)) {
        const value=await readFilings(feedId,runtime().SEC_CONTACT_EMAIL);
        return {title:value.feedTitle,url:value.feedUrl,content:JSON.stringify(value),checkedAt:value.checkedAt,coverage:value.coverage};
      }
      if (isFxId(feedId)) {
        const value=await fxSnapshot(feedId);
        return {title:value.feedTitle,url:value.feedUrl,content:JSON.stringify(value),checkedAt:value.checkedAt,coverage:value.coverage};
      }
      if (isSportsFeedId(feedId)) {
        const value = await readSportsTeam(feedId);
        return {title:value.feedTitle,url:value.feedUrl,content:JSON.stringify(value),checkedAt:value.checkedAt,coverage:value.coverage};
      }
      if (isYouTubeFeedId(feedId)) {
        const apiKey=runtime().YOUTUBE_DATA_API_KEY;
        const usePush=!youtubeApiOnly&&(youtubeMode==='push'||youtubeMode!=='data-api'&&!apiKey);
        if(!usePush&&!apiKey)throw new HttpError(503,'The YouTube Data API connection is unavailable.');
        const value = usePush?await readYouTubePushUploads(feedId,push?.now,push?.notBefore,push?.reference):await readYouTubeUploads(feedId,apiKey);
        return {title:value.feedTitle, url:value.feedUrl, content:JSON.stringify(value), checkedAt:value.checkedAt, coverage:value.coverage,...(usePush?{youtubeMode:'push' as const}:{})};
      }
      if (feedId !== 'techcrunch' && feedId !== ecbNewsId) throw new TypeError('Choose a supported publisher feed.');
      const value=await readPublisherFeed(feedId);
      return {title:value.feedTitle,url:value.feedUrl,content:JSON.stringify(value),checkedAt:value.checkedAt,coverage:`${value.coverage} ${PUBLISHER_FEEDS[feedId].attribution}`};
    }
    const value = await readPublicWatchPage(url, fetch, delay => { cooldown = delay; }, registeredAgentWebsite(runtime(), url));
    return { title:new URL(value.url).hostname + new URL(value.url).pathname, url:value.url, content:value.content, checkedAt:value.checkedAt, coverage:'Visible public page text; dynamic and inaccessible content may be absent.' };
  } finally { await releaseMonitorFetch(lockKey, lease, cooldown); }
}

/** Same robots, redirect, provider lease and quota rules as the original owner watch. */
export function readStudentPublicPage(scope:string,url:string){return readMonitorSource(scope,'public-page',publicWatchUrl(url));}

export async function verifyOwnerYouTubeWatchVideo(owner:string,url:string){
  const apiKey=runtime().YOUTUBE_DATA_API_KEY;
  if(!apiKey)throw new HttpError(503,'YouTube video-link watches need a connected YouTube Data API.');
  const lockKey='provider:publisher';
  const lease=await claimMonitorFetch(lockKey,Date.now(),60_000);
  if(!lease)throw new HttpError(429,'The publisher is busy. Try again shortly.');
  try{
    const {readYouTubeVideoChannel}=await import('./youtube-video-channel');
    const fetcher:typeof fetch=async(address,options)=>{
      if(!await reserveMonitorRead('publisher',Date.now(),owner))throw new HttpError(429,'The publisher is busy. Try again shortly.');
      return fetch(address,options);
    };
    return await readYouTubeVideoChannel(url,{apiKey,fetcher});
  }finally{await releaseMonitorFetch(lockKey,lease);}
}

/** Confirmed chat proposals produce one source and watch, fenced to the exact turn and proposal message. */
export async function confirmPublicWatch(owner: string, conversationId: string, proposalMessageId: string, proposal: PublicWatchProposal, turn: TurnFence | undefined) {
  if (!turn || turn.conversationId !== conversationId) throw new HttpError(409, 'Please confirm this watch in the current conversation.');
  const youtube=proposal.condition==='publisher_feed'&&isYouTubeFeedId(proposal.feedId);
  if((proposal.youtubeApiOnly||proposal.youtubeMode)&&!youtube)throw new HttpError(400,'Review one verified YouTube channel.');
  if(proposal.youtubeApiOnly&&proposal.youtubeMode==='push')throw new HttpError(400,'Review this YouTube video with the Data API.');
  if (!/^[0-9a-f-]{36}$/i.test(proposal.id) || !Number.isInteger(proposal.intervalMinutes) || proposal.intervalMinutes < 60 || proposal.intervalMinutes > 10080 || !Number.isFinite(proposal.expiresAt) || proposal.expiresAt <= Date.now()) throw new HttpError(409, 'That watch proposal has expired. Please ask again.');
  const provider = proposal.condition === 'apple_price' ? 'apple-price' : proposal.condition === 'gov_news' ? 'gov-news' : proposal.condition === 'topic_watch' ? 'web-search-watch' : proposal.condition === 'publisher_feed' ? 'publisher-feed' : proposal.condition === 'mastodon_account' ? 'mastodon-account' : proposal.condition === 'bluesky_account' ? 'bluesky-account' : 'public-page';
  if (proposal.condition === 'page_change') publicWatchUrl(proposal.url);
  else if (proposal.condition === 'apple_price') { appleProductId(proposal.url); if (!Number.isSafeInteger(proposal.thresholdPence) || proposal.thresholdPence <= 0) throw new HttpError(400, 'Choose a valid price threshold.'); }
  else if (proposal.condition === 'gov_news') { if (proposal.url !== GOV_NEWS_FEED || !proposal.topic || proposal.topic.length > 100) throw new HttpError(400, 'Choose a valid news topic.'); }
  else if (proposal.condition === 'publisher_feed') { if (!isPublisherFeedId(proposal.feedId) || proposal.query!==null&&(typeof proposal.query!=='string'||proposal.query.length>180)) throw new HttpError(400, 'Choose a supported publisher feed.'); }
  else if (proposal.condition === 'mastodon_account') { if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,29}$/u.test(proposal.username)) throw new HttpError(400, 'Choose one exact mastodon.social account.'); }
  else if (proposal.condition === 'bluesky_account') { if (!isBlueskyHandle(proposal.username)) throw new HttpError(400, 'Choose one exact Bluesky account handle.'); }
  else if (proposal.condition === 'topic_watch') { if (!proposal.query || proposal.query.length < 3 || proposal.query.length > 240 || /[\r\n\u0000-\u001f]/.test(proposal.query)) throw new HttpError(400, 'Choose a short public search question.'); }
  else throw new HttpError(400, 'Unsupported watch type.');
  const idHash = await digest(`${owner}\n${conversationId}\n${proposal.id}`); const sourceId = `public-source:${idHash}`; const watchId = `public-watch:${idHash}`;
  const existing = await get(owner, 'watch', watchId);
  if (existing) return existing;
  const sourceUrl = proposal.condition === 'topic_watch' ? 'https://api.openai.com/v1/responses' : proposal.condition === 'publisher_feed' ? publisherFeedUrl(proposal.feedId) : proposal.condition === 'mastodon_account' ? `https://mastodon.social/@${proposal.username}` : proposal.condition === 'bluesky_account' ? `https://bsky.app/profile/${proposal.username}` : proposal.url;
  const topic = proposal.condition === 'gov_news' ? proposal.topic : proposal.condition === 'topic_watch' ? proposal.query : proposal.condition === 'publisher_feed' ? proposal.query||undefined : proposal.condition === 'mastodon_account' || proposal.condition === 'bluesky_account' ? proposal.username : undefined;
  const now = Date.now();
  const deferredSearch=proposal.condition==='topic_watch';
  const youtubeMode=youtube?(proposal.youtubeApiOnly?'data-api':proposal.youtubeMode??(runtime().YOUTUBE_DATA_API_KEY?'data-api':'push')):undefined;
  const deferredPush=youtubeMode==='push';
  const snapshot = deferredPush
    ? {title:'YouTube uploads · '+sourceUrl.split('/').at(-1),url:sourceUrl,content:JSON.stringify({items:[]}),checkedAt:now,coverage:youtubePushCoverage,receipts:[],partialReason:'Waiting for YouTube to verify the subscription.'}
    : deferredSearch
    ? {title:`Public search: ${proposal.query.slice(0,120)}`,url:sourceUrl,content:JSON.stringify({items:[],checkedAt:now,query:proposal.query,coverage:'Initial public search baseline is pending.',evidenceLevel:'search_cited',limitation:'The first scheduled check establishes the baseline without alerting on existing results.'} satisfies SearchWatchSnapshot),checkedAt:now,coverage:'Initial public search baseline is pending.',receipts:[],partialReason:'The first scheduled check establishes the baseline without alerting on existing results.'}
    : await readMonitorSource(owner, provider, sourceUrl, topic,proposal.condition==='publisher_feed'?proposal.feedId:undefined,{youtubeApiOnly:proposal.youtubeApiOnly,youtubeMode});
  const observedHash = await digest(snapshot.content);
  // YouTube responses stay in the active read. Persist only the configured URL and an opaque watch baseline.
  const savedContent = proposal.condition === 'publisher_feed' && isYouTubeFeedId(proposal.feedId) ? '' : snapshot.content;
  const source = { ...('wordPressSiteId' in snapshot ? {wordPressSiteId:snapshot.wordPressSiteId} : {}), ...(proposal.youtubeApiOnly?{youtubeApiOnly:true}:{}), ...(youtubeMode?{youtubeMode}:{}), provider, title:snapshot.title, url:snapshot.url, content:savedContent, status:deferredPush?'stale':'ready', accessStatus:'available', revision:1, syncedAt:deferredPush?null:snapshot.checkedAt, syncMode:'watch-only', coverage:snapshot.coverage, receipts:snapshot.receipts || [], partialReason:snapshot.partialReason || null, ...(proposal.condition === 'gov_news' ? {topic:proposal.topic} : {}), ...(proposal.condition === 'topic_watch' ? {query:proposal.query} : {}), ...(proposal.condition === 'publisher_feed' ? {feedId:proposal.feedId,query:proposal.query} : {}), ...(proposal.condition === 'mastodon_account' || proposal.condition === 'bluesky_account' ? {username:proposal.username} : {}), ...(proposal.condition === 'bluesky_account' ? {did:(snapshot as typeof snapshot & {did?:string}).did} : {}) };
  const baseline = proposal.condition === 'apple_price' ? { thresholdPence:proposal.thresholdPence, priceMatched:JSON.parse(snapshot.content).pricePence < proposal.thresholdPence, lastPricePence:JSON.parse(snapshot.content).pricePence } : proposal.condition === 'gov_news' ? { seenNewsIds:JSON.parse(snapshot.content).map((item:{id:string})=>item.id) } : proposal.condition === 'topic_watch' ? { searchSnapshot:JSON.parse(snapshot.content), searchItemHashes:JSON.parse(snapshot.content).items.map((item:{id:string;contentHash:string})=>[item.id,item.contentHash]), query:proposal.query, baselinePending:true } : proposal.condition==='publisher_feed'?{feedId:proposal.feedId,publisherItemIds:JSON.parse(snapshot.content).items.map((item:{id:string})=>item.id),query:proposal.query}:proposal.condition==='mastodon_account'?{mastodonStatusHashes:JSON.parse(snapshot.content).items.map((item:{id:string;contentHash:string})=>[item.id,item.contentHash]),username:proposal.username}:proposal.condition==='bluesky_account'?{blueskyPostHashes:JSON.parse(snapshot.content).items.map((item:{id:string;contentHash:string})=>[item.id,item.contentHash]),username:proposal.username,did:(snapshot as typeof snapshot & {did?:string}).did}:{};
  const watch = { title:source.title.slice(0,240), detail:source.coverage, kind:'watch', condition:proposal.condition, sourceUrl:snapshot.url, sourceId, observedHash, intervalMinutes:proposal.intervalMinutes, lastCheckedAt:deferredSearch||deferredPush?null:snapshot.checkedAt, dueAt:deferredSearch||deferredPush?now:now+proposal.intervalMinutes*60_000, status:'active', createdBy:'owner', monitorState:deferredPush?'subscription_pending':deferredSearch?'baseline_pending':'watching', ...baseline };
  const fence = turnFenceGuard(owner, turn);
  const proposalGuard = ` AND EXISTS (SELECT 1 FROM records message WHERE message.owner=? AND message.kind='message' AND message.id=? AND json_extract(message.data,'$.role')='assistant' AND json_extract(message.data,'$.conversationId')=? AND json_extract(message.data,'$.watchProposal')=?)`;
  const guards = [...fence.bindings, owner, proposalMessageId, conversationId, JSON.stringify(proposal)];
  const sourceInsert = db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'source',?,?,? WHERE 1=1${fence.sql}${proposalGuard}`).bind(sourceId, owner, JSON.stringify(source), now, now, ...guards);
  const watchInsert = db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'watch',?,?,? WHERE 1=1${fence.sql}${proposalGuard} AND EXISTS (SELECT 1 FROM records s WHERE s.owner=? AND s.kind='source' AND s.id=? AND s.data=?)`).bind(watchId, owner, JSON.stringify(watch), now, now, ...guards, owner, sourceId, JSON.stringify(source));
  await db().batch([sourceInsert, watchInsert]);
  const saved = await get(owner, 'watch', watchId);
  if (!saved) throw new HttpError(409, 'The watch could not be saved because the conversation changed.');
  return saved;
}

/** Refresh exactly the source revision read by the watch; deletion and edits fence stale reads. */
export async function refreshPublicWatchSource(owner: string, source: RecordItem, watchStartedAt?:number, observeContent?: (content: string) => void,push?:PushRead): Promise<RecordItem> {
  if (!['public-page','apple-price','gov-news','web-search-watch','publisher-feed','mastodon-account','bluesky-account'].includes(source.provider)) throw new TypeError('This is not a supported public watch source.');
  const prior = storedData(source);
  const raw = await db().prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id=?").bind(owner, source.id).first<{data:string}>();
  if (!raw || JSON.stringify(JSON.parse(raw.data)) !== JSON.stringify(prior)) throw new HttpError(409, 'The watched source changed before refresh.');
  const snapshot = await readMonitorSource(owner, source.provider, source.url, source.topic || source.query || source.username,source.provider==='publisher-feed'?source.feedId as PublisherFeedId:undefined,{
    watchStartedAt,identity:source.provider==='bluesky-account'&&typeof source.did==='string'?source.did:undefined,
    wordPressSiteId:source.wordPressSiteId,youtubeApiOnly:source.youtubeApiOnly===true,youtubeMode:source.youtubeMode,push,
  });
  if(source.provider==='mastodon-account'){
    let previous:unknown,current:unknown;
    try{previous=JSON.parse(String(source.content||'')).items;current=JSON.parse(snapshot.content).items;}catch{throw new HttpError(503,'Mastodon returned an invalid snapshot. The previous baseline was kept.');}
    if(Array.isArray(previous)&&previous.length>0&&Array.isArray(current)&&current.length===0)throw new HttpError(503,'Mastodon returned an empty status window. The previous baseline was kept.');
  }
  if(source.provider==='bluesky-account'){
    let previous:unknown,current:unknown;
    try{previous=JSON.parse(String(source.content||'')).items;current=JSON.parse(snapshot.content).items;}catch{throw new HttpError(503,'Bluesky returned an invalid snapshot. The previous baseline was kept.');}
    if(Array.isArray(previous)&&previous.length>0&&Array.isArray(current)&&current.length===0)throw new HttpError(503,'Bluesky returned an empty post window. The previous baseline was kept.');
  }
  const keepContent = !(source.provider === 'publisher-feed' && isYouTubeFeedId(source.feedId));
  const next = { ...prior, ...('youtubeMode' in snapshot?{youtubeMode:snapshot.youtubeMode}:{}), title:snapshot.title, content:keepContent ? snapshot.content : '', syncedAt:snapshot.checkedAt, coverage:snapshot.coverage, receipts:snapshot.receipts || [], partialReason:snapshot.partialReason || null, status:'ready', revision:Number(source.revision || 0)+1 };
  const result = await db().prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='source' AND id=? AND data=?").bind(JSON.stringify(next), snapshot.checkedAt, owner, source.id, raw.data).run();
  if (!result.meta.changes) throw new HttpError(409, 'The watched source changed during refresh.');
  const saved = await get(owner, 'source', source.id); if (!saved || saved.revision !== next.revision) throw new HttpError(409, 'The watched source is no longer available.');
  observeContent?.(snapshot.content);
  return saved;
}
