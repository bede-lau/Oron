import { db, get, type RecordItem } from './store';
import { HttpError } from './auth';
import { turnFenceGuard, type TurnFence } from './turn-guard';
import { publicWatchUrl, readPublicWatchPage } from './public-page-watch';
import { readApplePrice, appleProductId } from './apple-price';
import { readGovNews, GOV_NEWS_FEED } from './gov-news';
import { reserveMonitorRead, claimMonitorFetch, releaseMonitorFetch } from './monitor-limits';
import type { SpecialWatchRequest } from './special-watch-requests';

export type PublicWatchProposal = ({ url: string; intervalMinutes: number; condition: 'page_change' } | SpecialWatchRequest) & { id: string; expiresAt: number };

export function parsePublicWatchRequest(message: string): { url: string; intervalMinutes: number } | null {
  const text = message.trim();
  if (!/^(?:(?:please|can you|could you|would you)\s+)*(?:watch|monitor|track|let me know|tell me|notify me|alert me)\b/i.test(text)) return null;
  if (/\b(?:don't|do not|never|not|if you could|hypothetically)\b/i.test(text) || /(?:[$£€]|\b(?:price|cheaper|below|under|stock price|deal|discount)\b)/i.test(text)) return null;
  if (!/\b(?:watch|monitor|track|changes?|updated?)\b/i.test(text)) return null;
  const links = text.match(/https:\/\/[^\s<>"']+/gi) || [];
  if (links.length > 1) throw new TypeError('Please provide one page link per watch.');
  const raw = links[0]?.replace(/[.,;!?)]*$/, '');
  if (!raw) return null;
  const url = publicWatchUrl(raw);
  const explicit = text.match(/\bevery\s+(\d{1,3})\s*(minutes?|mins?|hours?|hrs?|days?)\b/i);
  if (/\bevery\b/i.test(text) && !explicit && !/\bevery (?:day|hour|week)\b/i.test(text)) throw new TypeError('Choose an interval between one hour and seven days.');
  const units = explicit?.[2].toLowerCase() || '';
  const intervalMinutes = explicit ? Number(explicit[1]) * (units.startsWith('d') ? 1440 : units.startsWith('h') ? 60 : 1) : /\bweekly\b|\bevery week\b/i.test(text) ? 10080 : /\bdaily\b|\bevery day\b/i.test(text) ? 1440 : /\bhourly\b|\bevery hour\b/i.test(text) ? 60 : 360;
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 60 || intervalMinutes > 10080) throw new TypeError('Choose a check interval between one hour and seven days.');
  return { url, intervalMinutes };
}

function storedData(record: RecordItem): Record<string, unknown> {
  const data: Record<string, unknown> = { ...record }; delete data.id; delete data.createdAt; delete data.updatedAt; return data;
}
async function digest(content: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function monitorProviderKey(provider: string, url: string): 'apple' | 'gov' | 'scot' | 'wales' | 'github' {
  if (provider === 'apple-price') return 'apple';
  if (provider === 'gov-news') return 'gov';
  const host = new URL(publicWatchUrl(url)).hostname;
  if (host === 'www.gov.scot') return 'scot';
  if (host === 'www.gov.wales') return 'wales';
  if (host === 'raw.githubusercontent.com') return 'github';
  return 'gov';
}

async function readMonitorSource(provider: string, url: string, topic?: string) {
  const key = monitorProviderKey(provider, url); const lockKey = `provider:${key}`;
  const lease = await claimMonitorFetch(lockKey);
  if (!lease) throw new HttpError(429, 'The source is busy. Please retry shortly.');
  let cooldown = 0;
  try {
    if (!await reserveMonitorRead(key)) throw new HttpError(429, 'The source is busy. Please retry shortly.');
    if (provider === 'apple-price') {
      const value = await readApplePrice(url);
      const content = JSON.stringify({ productId:value.productId, title:value.title, pricePence:value.pricePence, currency:value.currency, sourceUrl:value.sourceUrl });
      return { title:value.title, url:value.sourceUrl, content, checkedAt:value.checkedAt, coverage:'GB App Store listing price only; in-app purchases and subscriptions are excluded.' };
    }
    if (provider === 'gov-news') {
      const value = await readGovNews(topic || '', fetch, delay => { cooldown = delay; });
      return { title:`GOV.UK news: ${topic}`, url:value.sourceUrl, content:JSON.stringify(value.items), checkedAt:value.checkedAt, coverage:value.coverage };
    }
    const value = await readPublicWatchPage(url, fetch, delay => { cooldown = delay; });
    return { title:new URL(value.url).hostname + new URL(value.url).pathname, url:value.url, content:value.content, checkedAt:value.checkedAt, coverage:'Visible public page text; dynamic and inaccessible content may be absent.' };
  } finally { await releaseMonitorFetch(lockKey, lease, cooldown); }
}

/** Confirmed chat proposals produce one source and watch, fenced to the exact turn and proposal message. */
export async function confirmPublicWatch(owner: string, conversationId: string, proposalMessageId: string, proposal: PublicWatchProposal, turn: TurnFence | undefined) {
  if (!turn || turn.conversationId !== conversationId) throw new HttpError(409, 'Please confirm this watch in the current conversation.');
  if (!/^[0-9a-f-]{36}$/i.test(proposal.id) || !Number.isInteger(proposal.intervalMinutes) || proposal.intervalMinutes < 60 || proposal.intervalMinutes > 10080 || !Number.isFinite(proposal.expiresAt) || proposal.expiresAt <= Date.now()) throw new HttpError(409, 'That watch proposal has expired. Please ask again.');
  const provider = proposal.condition === 'apple_price' ? 'apple-price' : proposal.condition === 'gov_news' ? 'gov-news' : 'public-page';
  if (proposal.condition === 'page_change') publicWatchUrl(proposal.url);
  else if (proposal.condition === 'apple_price') { appleProductId(proposal.url); if (!Number.isSafeInteger(proposal.thresholdPence) || proposal.thresholdPence <= 0) throw new HttpError(400, 'Choose a valid price threshold.'); }
  else if (proposal.condition === 'gov_news') { if (proposal.url !== GOV_NEWS_FEED || !proposal.topic || proposal.topic.length > 100) throw new HttpError(400, 'Choose a valid news topic.'); }
  else throw new HttpError(400, 'Unsupported watch type.');
  const idHash = await digest(`${owner}\n${conversationId}\n${proposal.id}`); const sourceId = `public-source:${idHash}`; const watchId = `public-watch:${idHash}`;
  const existing = await get(owner, 'watch', watchId);
  if (existing) return existing;
  const snapshot = await readMonitorSource(provider, proposal.url, proposal.condition === 'gov_news' ? proposal.topic : undefined);
  const observedHash = await digest(snapshot.content); const now = Date.now();
  const source = { provider, title:snapshot.title, url:snapshot.url, content:snapshot.content, status:'ready', accessStatus:'available', revision:1, syncedAt:snapshot.checkedAt, syncMode:'watch-only', coverage:snapshot.coverage, ...(proposal.condition === 'gov_news' ? {topic:proposal.topic} : {}) };
  const baseline = proposal.condition === 'apple_price' ? { thresholdPence:proposal.thresholdPence, priceMatched:JSON.parse(snapshot.content).pricePence < proposal.thresholdPence, lastPricePence:JSON.parse(snapshot.content).pricePence } : proposal.condition === 'gov_news' ? { seenNewsIds:JSON.parse(snapshot.content).map((item:{id:string})=>item.id) } : {};
  const watch = { title:source.title.slice(0,240), detail:source.coverage, kind:'watch', condition:proposal.condition, sourceUrl:snapshot.url, sourceId, observedHash, intervalMinutes:proposal.intervalMinutes, lastCheckedAt:snapshot.checkedAt, dueAt:now+proposal.intervalMinutes*60_000, status:'active', createdBy:'owner', monitorState:'watching', ...baseline };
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
export async function refreshPublicWatchSource(owner: string, source: RecordItem): Promise<RecordItem> {
  if (!['public-page','apple-price','gov-news'].includes(source.provider)) throw new TypeError('This is not a supported public watch source.');
  const prior = storedData(source);
  const raw = await db().prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id=?").bind(owner, source.id).first<{data:string}>();
  if (!raw || JSON.stringify(JSON.parse(raw.data)) !== JSON.stringify(prior)) throw new HttpError(409, 'The watched source changed before refresh.');
  const snapshot = await readMonitorSource(source.provider, source.url, source.topic);
  const next = { ...prior, title:snapshot.title, content:snapshot.content, syncedAt:snapshot.checkedAt, status:'ready', revision:Number(source.revision || 0)+1 };
  const result = await db().prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='source' AND id=? AND data=?").bind(JSON.stringify(next), snapshot.checkedAt, owner, source.id, raw.data).run();
  if (!result.meta.changes) throw new HttpError(409, 'The watched source changed during refresh.');
  const saved = await get(owner, 'source', source.id); if (!saved) throw new HttpError(409, 'The watched source is no longer available.');
  return saved;
}
