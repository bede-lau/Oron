import {vortexId,vortexMatches,evaluateVortex} from './vortex-events';
import {isWordPressFeedId,wordPressPostMatches} from './wordpress-posts';
import { db, get, list, put, remove, runtime, settings, type RecordItem } from './store';
import { deliverySchedule, isQuietTime, quietHoursEnd, type QuietHours } from './schedule-time';
import { sendPlainText } from './telegram';
import { refreshPublicWatchSource } from './public-watch-store';
import {YouTubePushUnavailable} from './youtube-websub';
import { formatWatchAlert, updatedPageExcerpt, formatApplePriceAlert, formatGovNewsAlert, formatPublicSearchDigest, formatPublisherFeedAlert, formatMastodonDigest, formatBlueskyDigest } from './watch-alert';
import { changedSearchWatchItems, qualifySearchWatchItem, type SearchWatchItem, type SearchWatchSnapshot } from './public-search-watch';
import { claimMonitorFetch, releaseMonitorFetch } from './monitor-limits';
import { HttpError } from './auth';
import { isOverloadError } from './d1-errors';
import {isSecId} from './sec-filings';
import {ecbNewsId,isFxId,evaluateFx} from './ecb-market';
import { isSportsFeedId, sportsHistory } from './openliga-watch';
import { isYouTubeFeedId } from './youtube-uploads';
import { isPublisherFeedId, type PublisherFeedItem, type PublisherFeedSnapshot } from './publisher-feed';
import type { MastodonWatchItem } from './mastodon-watch';
import type { BlueskyWatchItem } from './bluesky-watch';
import { chatCommitmentConfirmed } from './commitment-capture-store';
import { followupDeliveryAt, pendingFollowupDelivery } from '../../db/followup-delivery-sql';

export type FollowupStatus = 'active' | 'snoozed' | 'dismissed' | 'stopped' | 'completed';
export type FollowupKind = 'followup' | 'watch' | 'decision';
export type FollowupInput = {
  title: string;
  detail?: string;
  dueAt?: number;
  kind?: FollowupKind;
  sourceUrl?: string;
  sourceId?: string;
  intervalMinutes?: number;
  status?: 'active';
};

const validId = (id: string) => typeof id === 'string' && id.length > 0 && id.length <= 200;
const validDue = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
function validSourceUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 2048) throw new TypeError('Use a valid HTTPS source link.');
  let url: URL;
  try { url = new URL(value); } catch { throw new TypeError('Use a valid HTTPS source link.'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new TypeError('Use a valid HTTPS source link.');
  return url.href;
}

export async function listFollowups(owner: string) {
  const [followups, watches] = await Promise.all([list(owner, 'followup', 200), list(owner, 'watch', 200)]);
  return [...followups, ...watches].sort((a, b) => (a.dueAt || a.createdAt) - (b.dueAt || b.createdAt));
}

export async function createFollowup(owner: string, input: FollowupInput) {
  if (!input || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 240) throw new TypeError('Add a title under 240 characters.');
  if (input.detail !== undefined && (typeof input.detail !== 'string' || input.detail.length > 2000)) throw new TypeError('Keep follow-up details under 2,000 characters.');
  if (input.dueAt !== undefined && !validDue(input.dueAt)) throw new TypeError('Choose a valid due date.');
  const sourceUrl = validSourceUrl(input.sourceUrl);
  const kind = input.kind || 'followup';
  if (!['followup', 'watch', 'decision'].includes(kind)) throw new TypeError('Choose a follow-up, watch or decision.');
  if (input.intervalMinutes !== undefined && (!Number.isInteger(input.intervalMinutes) || input.intervalMinutes < 15 || input.intervalMinutes > 10080)) throw new TypeError('Choose a watch interval from 15 minutes to 7 days.');
  let sourceId: string | null = null;
  let observedHash: string | null = null;
  let sourceLink = sourceUrl;
  if (kind === 'watch') {
    if (!validId(input.sourceId || '')) throw new TypeError('Choose a saved source to watch.');
    const source = await get(owner, 'source', input.sourceId!);
    if (!source || source.status !== 'ready' || source.accessStatus === 'revoked') throw new TypeError('Choose a saved source that is available to Oron.');
    sourceId = source.id;
    observedHash = await hashContent(source.content || '');
    // A watch may cite only the saved source itself, never an unrelated caller-supplied URL.
    try { sourceLink = validSourceUrl(source.url); } catch { sourceLink = null; }
  }
  const recordKind = kind === 'watch' ? 'watch' : 'followup';
  const now = Date.now();
  const intervalMinutes = input.intervalMinutes || 360;
  return put(owner, recordKind, {
    title: input.title.trim(), detail: input.detail?.trim() || '', dueAt: input.dueAt ?? (kind === 'watch' ? now + intervalMinutes * 60_000 : null),
    kind, sourceUrl: sourceLink, sourceId, observedHash, intervalMinutes, lastCheckedAt: kind === 'watch' ? now : null, status: 'active', createdBy: 'owner',
  });
}

async function hashContent(content: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function findFollowup(owner: string, id: string) {
  if (!validId(id)) return null;
  return (await get(owner, 'followup', id)) || (await get(owner, 'watch', id));
}

export async function updateFollowup(owner: string, id: string, patch: Partial<FollowupInput>) {
  const item = await findFollowup(owner, id);
  if (!item) return null;
  const next: Partial<FollowupInput> = {};
  if (patch.title !== undefined) {
    if (typeof patch.title !== 'string' || !patch.title.trim() || patch.title.length > 240) throw new TypeError('Add a title under 240 characters.');
    next.title = patch.title.trim();
  }
  if (patch.detail !== undefined) {
    if (typeof patch.detail !== 'string' || patch.detail.length > 2000) throw new TypeError('Keep follow-up details under 2,000 characters.');
    next.detail = patch.detail.trim();
  }
  if (patch.dueAt !== undefined) {
    if (!validDue(patch.dueAt)) throw new TypeError('Choose a valid due date.');
    next.dueAt = patch.dueAt;
  }
  const kind = item.kind === 'watch' ? 'watch' : 'followup';
  if (Object.keys(next).length) {
    await db().prepare('UPDATE records SET data=json_patch(data,?),updated_at=MAX(updated_at+1,?) WHERE owner=? AND kind=? AND id=?')
      .bind(JSON.stringify(next), Date.now(), owner, kind, id).run();
  }
  return get(owner, kind, id);
}

async function setStatus(owner: string, id: string, status: FollowupStatus, extra: Record<string, unknown> = {}) {
  const item = await findFollowup(owner, id);
  if (!item) return null;
  const kind = item.kind === 'watch' ? 'watch' : 'followup';
  if (kind === 'watch') return put(owner, kind, { ...item, status, ...extra }, id);
  await db().prepare('UPDATE records SET data=json_patch(data,?),updated_at=MAX(updated_at+1,?) WHERE owner=? AND kind=? AND id=?')
    .bind(JSON.stringify({status, ...extra}), Date.now(), owner, kind, id).run();
  return get(owner, kind, id);
}

export async function snoozeFollowup(owner: string, id: string, until?: number, expectedRevision?: number) {
  const snoozedUntil = until ?? Date.now() + 24 * 60 * 60_000;
  if (!validDue(snoozedUntil) || snoozedUntil <= Date.now()) throw new TypeError('Choose a future snooze time.');
  const item = await findFollowup(owner, id);
  if (!item || item.kind === 'watch') return item ? setStatus(owner, id, 'snoozed', { snoozedUntil, reminderSentAt: null }) : null;
  if (!['active', 'snoozed'].includes(item.status)) throw new HttpError(409, 'This reminder is no longer active.');
  const revision = item.reminderRevision ?? 0;
  if (item.status === 'snoozed' && item.snoozedUntil === snoozedUntil) return item;
  if (expectedRevision !== undefined && expectedRevision !== revision) throw new HttpError(409, 'This reminder changed. Refresh it before choosing another time.');
  const result = await db().prepare(`UPDATE records
    SET data=json_set(data,'$.status','snoozed','$.snoozedUntil',?,'$.reminderSentAt',null,'$.reminderRevision',?),updated_at=?
    WHERE owner=? AND id=? AND kind='followup' AND json_extract(data,'$.status') IN ('active','snoozed')
      AND COALESCE(json_extract(data,'$.reminderRevision'),0)=?
      AND COALESCE(json_extract(data,'$.deliveryState'),'')<>'uncertain'
      AND NOT EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.status') IN ('sending','uncertain'))`)
    .bind(snoozedUntil, revision + 1, Date.now(), owner, id, revision, reminderKey(item)).run();
  if (!result.meta.changes) throw new HttpError(409, 'This reminder changed or its delivery is unresolved. Refresh to check it.');
  return get(owner, 'followup', id);
}

export async function dismissFollowup(owner: string, id: string) { return setStatus(owner, id, 'dismissed', { dismissedAt: Date.now() }); }
export async function stopFollowup(owner: string, id: string) { return setStatus(owner, id, 'stopped', { stoppedAt: Date.now() }); }
export async function completeFollowup(owner: string, id: string) { return setStatus(owner, id, 'completed', { completedAt: Date.now() }); }
export async function completeCommitment(owner: string, id: string) {
  if (!validId(id)) return null;
  const now = Date.now();
  await db().prepare("UPDATE records SET data=json_set(data,'$.status','completed','$.completedAt',?),updated_at=? WHERE owner=? AND kind='followup' AND id=? AND json_type(data,'$.commitment')='object' AND json_extract(data,'$.status') IN ('active','snoozed')")
    .bind(now, now, owner, id).run();
  const current = await get(owner, 'followup', id);
  return current?.commitment && current.status === 'completed' ? current : null;
}
/** Move a single scheduled check. The scheduler still owns retrieval and delivery. */
export async function scheduleNextWatchCheck(owner: string, id: string, input: { dueAt?: unknown; expectedDueAt?: unknown }) {
  const dueAt = input?.dueAt;
  if (!validDue(dueAt) || !Number.isSafeInteger(dueAt) || dueAt <= Date.now() || dueAt > 8.64e15) {
    throw new HttpError(400, 'Choose a future time for the next check.');
  }
  const watch = validId(id) ? await get(owner, 'watch', id) : null;
  if (!watch) throw new HttpError(404, 'Watch not found.');
  if (watch.status !== 'active') throw new HttpError(409, 'Resume the watch before changing its next check.');
  if (watch.dueAt !== input.expectedDueAt || !await saveWatchProgress(owner, watch, watch.monitorState === 'quiet_hours_deferred' ? { dueAt, monitorState: 'watching' } : { dueAt })) {
    throw new HttpError(409, 'The watch changed. Refresh it and try again.');
  }
  return { dueAt };
}

export async function resumeWatch(owner: string, id: string) {
  const watch = validId(id) ? await get(owner, 'watch', id) : null;
  if (!watch) return null;
  if (!['stopped', 'snoozed'].includes(watch.status)) throw new TypeError('Only a paused or snoozed watch can be resumed.');
  const source = typeof watch.sourceId === 'string' ? await get(owner, 'source', watch.sourceId) : null;
  if (!source || (source.status !== 'ready' && !(['public-page','apple-price','gov-news','web-search-watch','publisher-feed','mastodon-account','bluesky-account'].includes(source.provider) && source.status === 'stale')) || source.accessStatus === 'revoked') throw new TypeError('Reconnect the watched source before resuming.');
  const now=Date.now();
  if (!await saveWatchProgress(owner, watch, { status: 'active', dueAt: now, snoozedUntil: null, stoppedAt: null, stopReason: null, monitorState: 'watching', ...(isYouTubeFeedId(watch.feedId)?{youtubeNotBefore:now}:{}) })) {
    throw new TypeError('The watch changed. Refresh it and try again.');
  }
  return get(owner, 'watch', id);
}

export async function deleteFollowup(owner: string, id: string) {
  const item = await findFollowup(owner, id);
  if (!item) return false;
  const source = item.kind === 'watch' && typeof item.sourceId === 'string' ? await get(owner, 'source', item.sourceId) : null;
  if (source && ['public-page', 'apple-price', 'gov-news','web-search-watch','publisher-feed','mastodon-account','bluesky-account'].includes(source.provider)) {
    // A public watch owns its snapshot unless another record still references it.
    // Delete both in one batch so a deleted watch cannot leave an unused capture.
    const removeWatch = db().prepare("DELETE FROM records WHERE owner=? AND kind='watch' AND id=? AND json_extract(data,'$.sourceId')=?").bind(owner, id, source.id);
    const removeUnusedSource = db().prepare("DELETE FROM records WHERE owner=? AND kind='source' AND id=? AND json_extract(data,'$.provider') IN ('public-page','apple-price','gov-news','web-search-watch','publisher-feed','mastodon-account','bluesky-account') AND NOT EXISTS (SELECT 1 FROM records other WHERE other.owner=? AND other.id<>? AND instr(other.data,?)>0)").bind(owner, source.id, owner, source.id, source.id);
    const results = await db().batch([removeWatch, removeUnusedSource]);
    return !!results[0].meta.changes;
  }
  await remove(owner, item.kind === 'watch' ? 'watch' : 'followup', id);
  return true;
}

export async function getPendingDecisions(owner: string) {
  const rows = await db().prepare(`SELECT id,data,created_at,updated_at FROM records
    WHERE owner=? AND kind='followup' AND CASE WHEN json_valid(data) THEN
      json_extract(data,'$.status') IN ('active','snoozed') AND json_extract(data,'$.kind') IN ('decision','followup')
    ELSE 0 END ORDER BY COALESCE(json_extract(data,'$.dueAt'),created_at),id LIMIT 200`)
    .bind(owner).all<{id:string;data:string;created_at:number;updated_at:number}>();
  const existing = (rows.results ?? []).map(row=>({...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at} as RecordItem));
  const watched = await (await import('./decision-watch')).pendingDecisionWatches(owner);
  return [...existing, ...watched].sort((a,b)=>(a.dueAt ?? a.createdAt)-(b.dueAt ?? b.createdAt));
}

type DeliveryState = { status: 'sending' | 'sent' | 'uncertain' | 'failed'; startedAt: number; sentAt?: number };
function reminderKey(item: RecordItem) {
  return item.reminderRevision ? `followup-delivery:${item.id}:revision:${item.reminderRevision}` : `followup-delivery:${item.id}`;
}
function readDeliveryState(value: string): DeliveryState | null {
  try { return JSON.parse(value) as DeliveryState; } catch { return null; }
}

// Recheck admission and update only delivery fields, so a concurrent edit or
// completion cannot be overwritten by a stale scheduler snapshot.
async function markReminder(owner: string, item: RecordItem, state: 'sent' | 'uncertain', now: number) {
  const patch = state === 'sent'
    ? { reminderSentAt: now, ...(!item.commitment ? { status: 'completed' } : {}) }
    : { deliveryState: 'uncertain' };
  await db().prepare("UPDATE records SET data=json_patch(data,?),updated_at=? WHERE owner=? AND kind='followup' AND id=? AND json_extract(data,'$.status') IN ('active','snoozed') AND COALESCE(json_extract(data,'$.reminderRevision'),0)=?")
    .bind(JSON.stringify(patch), now, owner, item.id, item.reminderRevision ?? 0).run();
}

export async function deliverDueFollowups(owner: string, now = Date.now(), timeZone = 'Europe/London', quietHours: QuietHours = { start: '22:00', end: '07:00' }) {
  const prefs = await settings(owner);
  if (!telegramDeliveryConfigured(prefs)) return 0;
  // Leave due items in place during quiet hours. The next ordinary tick will
  // recheck them, including across midnight and a daylight-saving change.
  if (isQuietTime(now, timeZone, quietHours)) return 0;
  const pair = prefs.telegramUserId ? { chatId:prefs.telegramChatId, userId:prefs.telegramUserId } : undefined;
  const reminderContext = `${chatCommitmentConfirmed('pending')}
    AND (json_extract(data,'$.commitment.reminderPair') IS NULL
      OR (json_extract(data,'$.commitment.reminderPair.chatId')=? AND json_extract(data,'$.commitment.reminderPair.userId')=?))`;
  const pairValues=[pair?.chatId??'',pair?.userId??''];
  const rows = await db().prepare(`SELECT id FROM records pending
    WHERE owner=? AND ${pendingFollowupDelivery} AND ${followupDeliveryAt}<=?
      AND CASE WHEN json_valid(data) THEN ${reminderContext} ELSE 0 END
    ORDER BY ${followupDeliveryAt},id LIMIT 20`)
    .bind(owner, now, ...pairValues).all<{id:string}>();
  let sent = 0;
  for (const row of rows.results ?? []) {
    const item = await get(owner, 'followup', row.id);
    if (!item || !['active','snoozed'].includes(item.status) || item.reminderSentAt || item.deliveryState === 'uncertain') continue;
    const dueAt = item.status === 'snoozed' ? item.snoozedUntil : item.dueAt;
    if (!validDue(dueAt) || dueAt > now) continue;
    const key = reminderKey(item);
    if (await claimDelivery(key, now, 'recover') !== 'claimed') {
      const state = await db().prepare('SELECT value FROM keys WHERE key=?').bind(key).first<{ value: string }>();
      const delivery = state ? readDeliveryState(state.value) : null;
      if (delivery?.status === 'sent') await markReminder(owner, item, 'sent', delivery.sentAt || now);
      else if (delivery?.status === 'uncertain') await markReminder(owner, item, 'uncertain', now);
      continue;
    }
    const current = await get(owner, 'followup', item.id);
    const needsConfirmation=current?.commitment?.reviewMessageId||current?.commitment?.reminderPair;
    const checked= !needsConfirmation || !!await db().prepare(`SELECT 1 AS ok FROM records pending
      WHERE owner=? AND kind='followup' AND id=? AND updated_at=? AND ${reminderContext}`)
      .bind(owner,item.id,item.updatedAt,...pairValues).first();
    if (!checked || !current || current.updatedAt !== item.updatedAt || current.status !== item.status || current.reminderRevision !== item.reminderRevision || current.dueAt !== item.dueAt || current.snoozedUntil !== item.snoozedUntil || current.reminderSentAt || current.deliveryState === 'uncertain') {
      await writeDeliveryReceipt(key, {status:'failed',startedAt:now}, now);
      continue;
    }
    try {
      const label = current.commitment ? 'Commitment reminder' : current.kind === 'decision' ? 'Decision' : 'Follow-up';
      await sendPlainText(owner, `${label}: ${current.title}${current.detail ? `\n${current.detail}` : ''}`, pair);
    } catch (error) {
      const uncertain = error instanceof Error && 'uncertain' in error && error.uncertain === true;
      await writeDeliveryReceipt(key, { status: uncertain ? 'uncertain' : 'failed', startedAt: now });
      if (uncertain) await markReminder(owner, current, 'uncertain', now);
      continue;
    }
    // Keep a claim in sending if receipt persistence throws. A later runner
    // classifies it as uncertain, so an accepted send can't be replayed.
    const sentAt = Date.now();
    await writeDeliveryReceipt(key, { status: 'sent', startedAt: now, sentAt }, sentAt);
    await markReminder(owner, current, 'sent', sentAt);
    sent++;
  }
  return sent;
}

// A worker must never recreate or overwrite a watch changed while it was working.
async function saveWatchProgress(owner: string, item: RecordItem, patch: Record<string, unknown>, source?: RecordItem): Promise<boolean> {
  const previous: Record<string, unknown> = { ...item }; delete previous.id; delete previous.createdAt; delete previous.updatedAt;
  const next = { ...previous, ...patch };
  // SQLite json_set can preserve numeric representations such as 1.0, so
  // compare parsed values first and fence the write against the exact raw row.
  const current = await db().prepare("SELECT data FROM records WHERE owner=? AND kind='watch' AND id=?").bind(owner, item.id).first<{data:string}>();
  if (!current || JSON.stringify(JSON.parse(current.data)) !== JSON.stringify(previous)) return false;
  let rawSource: string | null = null;
  if (source) {
    const previousSource: Record<string, unknown> = { ...source }; delete previousSource.id; delete previousSource.createdAt; delete previousSource.updatedAt;
    const currentSource = await db().prepare("SELECT data FROM records WHERE owner=? AND kind='source' AND id=?").bind(owner, source.id).first<{data:string}>();
    if (!currentSource || JSON.stringify(JSON.parse(currentSource.data)) !== JSON.stringify(previousSource)) return false;
    rawSource = currentSource.data;
  }
  const sourceGuard = source ? " AND EXISTS (SELECT 1 FROM records AS evidence WHERE evidence.owner=? AND evidence.kind='source' AND evidence.id=? AND evidence.data=?)" : '';
  const statement = db().prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='watch' AND id=? AND data=?" + sourceGuard);
  const bindings = [JSON.stringify(next), Date.now(), owner, item.id, current.data];
  if (source && rawSource !== null) bindings.push(owner, source.id, rawSource);
  const result = await statement.bind(...bindings).run();
  if (result.meta.changes) Object.assign(item, patch);
  return !!result.meta.changes;
}

const WATCH_LEASE_MS = 4 * 60_000;
const DEFAULT_WATCH_INTERVAL_MINUTES = 360;
function watchInterval(item: RecordItem, minimum = 60) {
  return Number.isInteger(item.intervalMinutes) && item.intervalMinutes >= minimum && item.intervalMinutes <= 10080 ? item.intervalMinutes : DEFAULT_WATCH_INTERVAL_MINUTES;
}
type WatchRunOptions = {
  sendDigest?: boolean;
  automatic?: { quietUntil: number | null };
};

async function claimDelivery(key: string, now: number, malformed: 'hold' | 'recover' = 'hold'): Promise<'claimed' | 'busy' | 'sent' | 'uncertain'> {
  const current = await db().prepare('SELECT value FROM keys WHERE key=?').bind(key).first<{ value: string }>();
  if (!current) {
    const state: DeliveryState = { status: 'sending', startedAt: now };
    const result = await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(key, JSON.stringify(state), now).run();
    return result.meta.changes ? 'claimed' : 'busy';
  }
  const state = readDeliveryState(current.value);
  // Legacy reminders can reclaim malformed rows. Public watches suppress uncertain replay.
  if (malformed === 'hold' && (!state || !['sending','sent','uncertain','failed'].includes(state.status))) return 'uncertain';
  if (state?.status === 'sent') return 'sent';
  if (state?.status === 'uncertain') return 'uncertain';
  if (state?.status === 'sending' && now - state.startedAt < WATCH_LEASE_MS) return 'busy';
  if (state?.status === 'sending') {
    await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(JSON.stringify({ ...state, status: 'uncertain' }), now, key, current.value).run();
    return 'uncertain';
  }
  const next: DeliveryState = { status: 'sending', startedAt: now };
  const result = await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(JSON.stringify(next), now, key, current.value).run();
  return result.meta.changes ? 'claimed' : 'busy';
}

function watchReceiptKey(id:string,sequence:number,hash:string,manual:boolean){
  return (manual?'watch-manual:':'watch-delivery:')+id+':'+sequence+':'+hash;
}

async function writeDeliveryReceipt(key:string,state:DeliveryState,updatedAt?:number){
  await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').bind(JSON.stringify(state),updatedAt??Date.now(),key).run();
}

async function sendWatchNotification(owner:string,item:RecordItem,source:RecordItem,key:string,startedAt:number,format:()=>string,progress:Record<string,unknown>={}){
  try {
    await sendPlainText(owner,format());
    return null;
  } catch(error) {
    const uncertain=error instanceof Error&&'uncertain' in error&&error.uncertain===true;
    await writeDeliveryReceipt(key,{status:uncertain?'uncertain':'failed',startedAt});
    await saveWatchProgress(owner,item,{monitorState:uncertain?'delivery_uncertain':'delivery_failed',...progress},source);
    return uncertain?'Telegram delivery is uncertain; duplicate send suppressed.':'Telegram delivery failed.';
  }
}

async function recordAcceptedWatch(key: string, startedAt: number, saveBaseline: () => Promise<boolean>): Promise<boolean> {
  const now = Date.now();
  try {
    await writeDeliveryReceipt(key,{status:'sent',startedAt,sentAt:now},now);
    return await saveBaseline();
  } catch (error) {
    // Telegram already accepted. Leave either the sending claim or the sent
    // receipt intact, and let the next tick reconcile without repeating it.
    if (isOverloadError(error)) throw error;
    return false;
  }
}

const WATCH_DUE_AT="CASE WHEN json_extract(data,'$.status')='snoozed' THEN json_extract(data,'$.snoozedUntil') ELSE json_extract(data,'$.dueAt') END";
const CONVENTIONAL_WATCH="COALESCE(json_extract(data,'$.condition'),'') NOT IN ('topic_watch','publisher_feed','mastodon_account','bluesky_account')";
const MANAGED_WATCH_SOURCES=new Set(['public-page','apple-price','gov-news','mastodon-account','bluesky-account']);

/** Check saved-source revisions and alert only when the watched content changes. */
export async function checkDueWatches(owner: string, now = Date.now(), timeZone = 'Europe/London', quietHours: QuietHours = { start: '22:00', end: '07:00' }, limit = 20) {
  const prefs = await settings(owner);
  // Query due watches directly. Limiting the newest updated records first can
  // permanently starve older watches as their peers keep updating.
  const rows = await db().prepare(`SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='watch'
    AND ${CONVENTIONAL_WATCH}
    AND json_extract(data,'$.status') IN ('active','snoozed') AND typeof(${WATCH_DUE_AT}) IN ('integer','real')
    AND ${WATCH_DUE_AT}>0 AND ${WATCH_DUE_AT}<=? ORDER BY ${WATCH_DUE_AT},id LIMIT ?`).bind(owner, now, Math.max(1,Math.min(20,Math.floor(limit)||1))).all<{id:string;data:string;created_at:number;updated_at:number}>();
  const dueWatches = (rows.results || []).map(row => ({...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at}));
  if (!telegramDeliveryConfigured(prefs)) {
    for (const item of dueWatches) if (item.monitorState !== 'delivery_not_ready') await saveWatchProgress(owner, item, { monitorState: 'delivery_not_ready' });
    return 0;
  }
  let notified = 0;
  for (const item of dueWatches) {
    if (item.status !== 'active' && item.status !== 'snoozed') continue;
    if (publicWatchHandlers.has(item.condition)) continue;
    if(item.status==='snoozed'&&!await saveWatchProgress(owner,item,{status:'active',snoozedUntil:null}))continue;
    const dueAt = item.status === 'snoozed' ? item.snoozedUntil : item.dueAt;
    if (!validDue(dueAt) || dueAt > now) continue;
    if (isQuietTime(now, timeZone, quietHours)) {
      const deferredUntil = quietHoursEnd(now, timeZone, quietHours);
      await saveWatchProgress(owner, item, { status: 'active', dueAt: deferredUntil, snoozedUntil: null, monitorState: 'quiet_hours_deferred' });
      continue;
    }
    let source = typeof item.sourceId === 'string' ? await get(owner, 'source', item.sourceId) : null;
    if (!source || source.status === 'revoked' || source.accessStatus === 'revoked') {
      await saveWatchProgress(owner, item, { status: 'stopped', stopReason: 'The watched source is no longer available.', stoppedAt: now });
      continue;
    }
    const managed = MANAGED_WATCH_SOURCES.has(source.provider);
    if (source.status !== 'ready' && !(managed && source.status === 'stale')) {
      await saveWatchProgress(owner, item, { monitorState: 'waiting_for_source', dueAt: now + 60 * 60_000 });
      continue;
    }
    const lease = managed ? await claimMonitorFetch(item.id) : null;
    if (managed && !lease) continue;
    try {
      const priorPublicContent = source.provider === 'public-page' && typeof source.content === 'string' && await hashContent(source.content) === item.observedHash ? source.content : null;
      if (managed) {
        try { source = await refreshPublicWatchSource(owner, source); }
        catch (error) {
          if (error instanceof HttpError && error.status === 409) continue;
          const rateLimited = error instanceof HttpError && error.status === 429;
          await saveWatchProgress(owner, item, { monitorState: rateLimited ? 'rate_limited' : 'source_check_failed', lastCheckAttemptAt: now, dueAt: now + 60 * 60_000 });
          continue;
        }
      }
      const currentHash = await hashContent(source.content || '');
      const interval = watchInterval(item, 15);
      if (currentHash === item.observedHash) {
        await saveWatchProgress(owner, item, { monitorState: 'watching', lastCheckedAt: now, dueAt: now + interval * 60_000 });
        continue;
      }
      const version = Number.isSafeInteger(item.observationVersion) && item.observationVersion >= 0 ? item.observationVersion : 0;
      let statePatch: Record<string, unknown> = {};
      let specificMessage: string | null = null;
      if (source.provider === 'apple-price' || source.provider === 'gov-news') {
        const failure = {monitorState:'source_check_failed',lastCheckAttemptAt:now,dueAt:now+60*60_000};
        let value;
        try { value = JSON.parse(source.content); } catch { await saveWatchProgress(owner,item,failure); continue; }
        let shouldNotify: boolean;
        if (source.provider === 'apple-price') {
          if (!Number.isSafeInteger(value.pricePence) || value.pricePence < 0 || value.currency !== 'GBP' || !Number.isSafeInteger(item.thresholdPence) || item.thresholdPence <= 0 || typeof item.priceMatched !== 'boolean') {
            await saveWatchProgress(owner,item,failure); continue;
          }
          const matched = value.pricePence < item.thresholdPence;
          statePatch = {priceMatched:matched,lastPricePence:value.pricePence};
          shouldNotify=matched&&!item.priceMatched;
          if(shouldNotify)specificMessage=formatApplePriceAlert({title:value.title,pricePence:value.pricePence,thresholdPence:item.thresholdPence,sourceUrl:source.url,checkedAt:source.syncedAt});
        } else {
          if (!Array.isArray(value) || !Array.isArray(item.seenNewsIds) || item.seenNewsIds.some((id:unknown)=>typeof id!=='string')) {
            await saveWatchProgress(owner,item,failure); continue;
          }
          const seen=new Set<string>(item.seenNewsIds),fresh=value.filter(article=>!seen.has(article.id));
          statePatch={seenNewsIds:[...new Set([...item.seenNewsIds,...value.map(article=>article.id)])].slice(-500)};
          shouldNotify=fresh.length>0;
          if(shouldNotify)specificMessage=formatGovNewsAlert({topic:source.topic,items:fresh,sourceUrl:source.url,checkedAt:source.syncedAt});
        }
        if(!shouldNotify){
          await saveWatchProgress(owner,item,{...statePatch,observedHash:currentHash,observationVersion:version+1,monitorState:'watching',lastCheckedAt:now,dueAt:now+interval*60_000}); continue;
        }
      }
      // Continue a legacy in-flight receipt before switching that watch to versioned keys.
      const legacyKey = `watch-delivery:${item.id}:${currentHash}`;
      const legacyReceipt = item.observationVersion === undefined ? await db().prepare('SELECT value FROM keys WHERE key=?').bind(legacyKey).first<{value:string}>() : null;
      const receiptKey = legacyReceipt ? legacyKey : `watch-delivery:${item.id}:${version}:${currentHash}`;
      const claim = await claimDelivery(receiptKey, now);
      if (claim === 'busy') continue;
      if (claim === 'sent' || claim === 'uncertain') {
        await saveWatchProgress(owner, item, { ...statePatch, observedHash: currentHash, observationVersion: version + 1, lastNotifiedHash: claim === 'sent' ? currentHash : item.lastNotifiedHash, monitorState: claim === 'sent' ? 'watching' : 'delivery_uncertain', lastCheckedAt: now, dueAt: now + interval * 60_000 });
        continue;
      }
      if (!await saveWatchProgress(owner, item, { monitorState: 'sending' }, source)) {
        await writeDeliveryReceipt(receiptKey, { status: 'failed', startedAt: now });
        continue;
      }
      try {
        const title = typeof source.title === 'string' ? source.title : item.title;
        const sourceTime = typeof source.syncedAt === 'number' && Number.isFinite(source.syncedAt) && Number.isFinite(new Date(source.syncedAt).getTime()) ? source.syncedAt : null;
        let sourceLink: string | null = null;
        try { sourceLink = validSourceUrl(source.url); } catch { /* A snapshot without a safe link remains a snapshot-only alert. */ }
        const excerpt = priorPublicContent === null ? null : updatedPageExcerpt(priorPublicContent, source.content || '');
        await sendPlainText(owner, specificMessage || formatWatchAlert({ title: item.title, sourceTitle: title, sourceUrl: sourceLink, refreshedAt: sourceTime, excerpt }));
      } catch (error) {
        const uncertain = error instanceof Error && 'uncertain' in error && error.uncertain === true;
        await writeDeliveryReceipt(receiptKey, { status: uncertain ? 'uncertain' : 'failed', startedAt: now });
        await saveWatchProgress(owner, item, { monitorState: uncertain ? 'delivery_uncertain' : 'delivery_failed', lastCheckedAt: now, dueAt: now + interval * 60_000 });
        try { const { emitEvent } = await import('./events'); await emitEvent(owner, { type: 'followup.delivery.failed', key: `${item.id}:${currentHash}`, note: uncertain ? 'delivery uncertain' : 'delivery failed' }); } catch { /* telemetry never blocks the monitor */ }
        continue;
      }
      notified++;
      await recordAcceptedWatch(receiptKey,now,()=>saveWatchProgress(owner,item,{...statePatch,observedHash:currentHash,observationVersion:version+1,lastNotifiedHash:currentHash,monitorState:'watching',lastCheckedAt:now,dueAt:now+interval*60_000}));
    } finally {
      if (lease) await releaseMonitorFetch(item.id, lease);
    }
  }
  return notified;
}

export type PublicWatchRunResult = {
  checked:boolean;
  notified:boolean;
  reason:string;
  matchCount?:number;
  preview?:Array<{title:string;url:string;summary:string;publishedAt:string|null;eventDate:string|null;location:string|null;price:{amount:number;currency:string;unit:string}|null;availability:{state:string;value:string}|null;evidenceLevel:'search_cited'|'publisher_feed'}>;
};
function searchSnapshot(content:unknown):SearchWatchSnapshot|null {
  if(typeof content!=='string'||content.length>1_500_000)return null;
  try {
    const value=JSON.parse(content) as SearchWatchSnapshot;
    if(!value||!Array.isArray(value.items)||typeof value.checkedAt!=='number'||typeof value.query!=='string'||typeof value.coverage!=='string')return null;
    return value;
  } catch { return null; }
}
function searchPreview(items:SearchWatchItem[]) {
  return items.slice(0,10).map(item=>({title:item.title,url:item.url,summary:item.summary,publishedAt:item.publishedAt?.value||null,eventDate:item.eventDate?.value||null,location:item.location?.value||null,price:item.price?.value||null,availability:item.availability?.value||null,evidenceLevel:'search_cited' as const}));
}
function publisherSnapshot(content:unknown):PublisherFeedSnapshot|null {
  if(typeof content!=='string'||content.length>300_000)return null;
  try {const value=JSON.parse(content) as PublisherFeedSnapshot;if(!isPublisherFeedId(value?.feedId)||!Array.isArray(value.items)||typeof value.checkedAt!=='number')return null;return value;}catch{return null;}
}
function publisherMatches(item:PublisherFeedItem,query:string|null):boolean {
  if(!query)return true;
  const terms=query.toLocaleLowerCase('en-GB').split(/[^\p{L}\p{N}]+/u).filter(term=>term.length>2&&!['the','and','for','with','from','about','news','posts','stories'].includes(term));
  return terms.length===0||terms.every(term=>`${item.title} ${item.summary}`.toLocaleLowerCase('en-GB').includes(term));
}
async function deferWatchRetry(owner:string,item:RecordItem,now:number,reason:string,state='source_check_failed') {
  const interval=watchInterval(item);
  await saveWatchProgress(owner,item,{monitorState:state,lastCheckAttemptAt:now,lastCheckError:reason.slice(0,400),dueAt:now+Math.min(interval,60)*60_000});
}
const watchDeliveryUnavailable='Telegram delivery is not configured.';
const telegramDeliveryConfigured=(prefs:Awaited<ReturnType<typeof settings>>)=>!!(prefs.telegramChatId&&(prefs.telegramToken||runtime().TELEGRAM_BOT_TOKEN));

const uncheckedWatch=(reason:string):PublicWatchRunResult=>({checked:false,notified:false,reason});

async function observePublicWatch(owner:string,item:RecordItem,options:WatchRunOptions,now:number,policy:{
  provider:string; sourceLabel:string; sourceMatches?:(source:RecordItem)=>boolean;
  busy:string; changed:string; matches:(latest:RecordItem)=>boolean; settingsFirst?:boolean; leaseMs?:number;
},observe:(latest:RecordItem,source:RecordItem)=>Promise<PublicWatchRunResult>,onError:(error:unknown)=>Promise<PublicWatchRunResult>){
  const allowDelivery=async(prefs:Awaited<ReturnType<typeof settings>>)=>{
    if(!(options.sendDigest||options.automatic)||telegramDeliveryConfigured(prefs))return true;
    if(options.automatic)await deferWatchRetry(owner,item,now,watchDeliveryUnavailable,'delivery_not_ready');
    return false;
  };
  if(policy.settingsFirst&&!await allowDelivery(await settings(owner)))return uncheckedWatch(watchDeliveryUnavailable);
  const source=await get(owner,'source',item.sourceId),label=policy.sourceLabel;
  if(!source||source.provider!==policy.provider||(policy.sourceMatches&&!policy.sourceMatches(source))||source.status==='revoked'||source.accessStatus==='revoked'){
    await saveWatchProgress(owner,item,{status:'stopped',stoppedAt:now,stopReason:label+' is no longer available.'});
    return uncheckedWatch(label+' is unavailable.');
  }
  if(source.status!=='ready'&&source.status!=='stale'){
    const reason=label+' is not ready.';
    await deferWatchRetry(owner,item,now,reason);
    return uncheckedWatch(reason);
  }
  if(!policy.settingsFirst&&(options.sendDigest||options.automatic)&&!await allowDelivery(await settings(owner)))return uncheckedWatch(watchDeliveryUnavailable);
  const lease=await claimMonitorFetch(item.id,now,policy.leaseMs??60_000);
  if(!lease)return uncheckedWatch(policy.busy);
  try{
    const latest=await get(owner,'watch',item.id);
    if(!latest||latest.status!=='active'||latest.condition!==item.condition||!policy.matches(latest)||latest.sourceId!==source.id)return uncheckedWatch(policy.changed);
    return await observe(latest,source);
  }catch(error){return await onError(error);}
  finally{await releaseMonitorFetch(item.id,lease);}
}

async function runPublisherWatch(owner:string,item:RecordItem,options:WatchRunOptions,now:number):Promise<PublicWatchRunResult> {
  if(item.kind!=='watch'||item.condition!=='publisher_feed'||item.status!=='active'||(item.feedId!==undefined&&!isPublisherFeedId(item.feedId))||typeof item.sourceId!=='string')return {checked:false,notified:false,reason:'This publisher feed watch is unavailable.'};
  if(options.automatic?.quietUntil){
    await saveWatchProgress(owner,item,{dueAt:options.automatic.quietUntil,monitorState:'quiet_hours_deferred'});
    return {checked:false,notified:false,reason:'New posts are held until quiet hours end.'};
  }
  // Early TechCrunch watches stored the feed ID only on the owned source.
  const feedId=item.feedId??'techcrunch';
  const venue=feedId===vortexId;
  const wordpress=isWordPressFeedId(feedId);
  const youtube=isYouTubeFeedId(feedId);
  const sports=isSportsFeedId(feedId);
  const fx=isFxId(feedId);
  const ecb=fx||feedId===ecbNewsId;
  const sec=isSecId(feedId);
  const publisher=venue?'Vortex Jazz Club':wordpress?'WordPress.com':sec?'U.S. Securities and Exchange Commission':ecb?'European Central Bank':sports?'OpenLigaDB':youtube?'YouTube':'TechCrunch';
  return observePublicWatch(owner,item,options,now,{
    provider:'publisher-feed',sourceLabel:'The publisher feed source',sourceMatches:source=>source.feedId===feedId,
    busy:'This publisher feed is already checking.',changed:'The feed watch changed before its check began.',matches:latest=>latest.feedId===item.feedId,
  },async (latest,source)=>{
    let content: string | undefined;
    const push=youtube?{reference:{scope:owner,watchId:latest.id,kind:'watch' as const},notBefore:Math.max(latest.createdAt,Number(latest.youtubeNotBefore)||0),now}:undefined;
    const refreshed=await refreshPublicWatchSource(owner,source,undefined,value=>{ content=value; },push);
    const snapshot=publisherSnapshot(content);if(!snapshot||snapshot.feedId!==feedId){await deferWatchRetry(owner,latest,now,'The publisher feed returned invalid data.');return {checked:false,notified:false,reason:'The publisher feed returned invalid data.'};}
    const query=typeof latest.query==='string'?latest.query:null;
    const matches=snapshot.items.filter(feedItem=>venue?vortexMatches(feedItem,query):wordpress?wordPressPostMatches(feedItem,query):publisherMatches(feedItem,query));
    const started=Number(latest.createdAt||item.createdAt);
    const publicationFloor=youtube?started:(wordpress||ecb||sec)?Math.floor(started/1000)*1000:started-24*60*60_000;
    const recent=(venue||sports||fx)?matches:matches.filter(feedItem=>{const freshness=youtube?feedItem.publishedAt:feedItem.publishedAt||feedItem.updatedAt;const published=freshness?Date.parse(freshness):NaN;return Number.isFinite(published)&&published>=publicationFloor&&published<=(wordpress||youtube||ecb||sec?now:now+24*60*60_000);});
    const previous=new Set<string>(Array.isArray(latest.publisherItemIds)?latest.publisherItemIds.filter((id:unknown):id is string=>typeof id==='string'):[]);
    const threshold=venue?evaluateVortex(previous,snapshot.items,query,started,now):fx?evaluateFx(previous,snapshot.items):null;
    const baselineIds=threshold?threshold.baseline:sports?sportsHistory(previous,snapshot.items):[...new Set([...previous,...snapshot.items.map(feedItem=>feedItem.id)])].slice(-500);
    // When the history window rotates, an old upload resurfacing from outside it
    // must not be presented as newly published.
    const oldestUnseen = (wordpress || youtube) && previous.size >= 500 ? Math.floor(Number(latest.lastCheckedAt || started)/1000)*1000 : publicationFloor;
    const fresh=threshold?threshold.fresh:recent.filter(feedItem=>!previous.has(feedItem.id) && (!(wordpress || youtube) || Date.parse(feedItem.publishedAt || '') >= oldestUnseen));
    const interval=watchInterval(latest);
    const previewItems=options.sendDigest?recent:fresh;
    const preview=previewItems.slice(0,10).map(feedItem=>({title:feedItem.title,url:feedItem.url,summary:feedItem.summary,publishedAt:feedItem.publishedAt,eventDate:feedItem.eventDate||null,location:feedItem.location||null,price:null,availability:null,evidenceLevel:'publisher_feed' as const}));
    if(!options.automatic&&!options.sendDigest)return {checked:true,notified:false,reason:`Preview of new matching ${publisher} items.`,matchCount:previewItems.length,preview};
    if(options.sendDigest&&!recent.length)return {checked:true,notified:false,reason:`No current ${publisher} feed items met this topic.`,matchCount:0,preview:[]};
    if(options.sendDigest||fresh.length) {
      const manual=options.sendDigest===true;
      const hash=await hashContent((manual?recent:fresh).map(feedItem=>feedItem.id).sort().join('\n'));
      const receiptKey=watchReceiptKey(item.id,manual?now:Number(latest.observationVersion||0),hash,manual);
      const claim=await claimDelivery(receiptKey,now);
      if(claim!=='claimed'){
        if(!manual&&claim!=='busy')await saveWatchProgress(owner,latest,{publisherItemIds:baselineIds,observationVersion:Number(latest.observationVersion||0)+1,monitorState:claim==='sent'?'watching':'delivery_uncertain',lastCheckedAt:now,dueAt:now+interval*60_000},refreshed);
        else if(!manual&&claim==='busy')await deferWatchRetry(owner,latest,now,'A publisher feed alert is already in progress.','sending');
        return {checked:true,notified:false,reason:'This feed digest was already sent or its delivery status is uncertain.',matchCount:previewItems.length,preview};
      }
      if(!await saveWatchProgress(owner,latest,{monitorState:manual?'sending_manual':'sending'},refreshed))return {checked:false,notified:false,reason:'The feed watch changed during its check.'};
      const failure=await sendWatchNotification(owner,latest,refreshed,receiptKey,now,()=>formatPublisherFeedAlert({
        publisher,feedTitle:snapshot.feedTitle,feedUrl:snapshot.feedUrl,items:previewItems,checkedAt:snapshot.checkedAt,query,currentMatches:manual,
      }),{lastCheckedAt:now,dueAt:now+interval*60_000});
      if(failure)return {checked:true,notified:false,reason:failure,matchCount:previewItems.length,preview};
      const recorded=await recordAcceptedWatch(receiptKey,now,()=>saveWatchProgress(owner,latest,{publisherItemIds:baselineIds,observationVersion:Number(latest.observationVersion||0)+1,monitorState:'watching',lastCheckedAt:now,dueAt:now+interval*60_000},refreshed));
      return {checked:true,notified:true,reason:recorded?(manual?`Sent a requested ${publisher} feed digest.`:`Sent new ${publisher} feed items.`):'Telegram accepted the feed digest. Watch bookkeeping will reconcile on the next check.',matchCount:previewItems.length,preview};
    }
    const observed=snapshot.items.length>0||refreshed.youtubeMode==='push';
    const saved=await saveWatchProgress(owner,latest,{publisherItemIds:baselineIds,monitorState:observed?'watching':'partial',lastCheckedAt:now,lastCheckError:null,dueAt:now+interval*60_000,partialReason:observed?null:'The feed returned an empty snapshot; prior item IDs were preserved.'},refreshed);
    return {checked:saved,notified:false,reason:`No new ${publisher} feed items matched this watch.`,matchCount:0,preview:[]};
  },async error=>{
    if(isOverloadError(error))throw error;
    if(error instanceof YouTubePushUnavailable){
      await saveWatchProgress(owner,item,{monitorState:'subscription_pending',lastCheckAttemptAt:now,lastCheckError:error.message,dueAt:error.retryAt});
      return {checked:false,notified:false,reason:error.message};
    }
    const reason=`The ${publisher} feed could not be refreshed.`;
    await deferWatchRetry(owner,item,now,reason);
    return {checked:false,notified:false,reason};
  });
}
type SocialCondition='mastodon_account'|'bluesky_account';
type SocialSnapshot={account:{handle:string;did?:string};items:Array<MastodonWatchItem|BlueskyWatchItem>;coverage:string};

async function runSocialWatch(owner:string,item:RecordItem,options:WatchRunOptions,now:number,condition:SocialCondition):Promise<PublicWatchRunResult> {
  const mastodon=condition==='mastodon_account',service=mastodon?'Mastodon':'Bluesky';
  const provider=mastodon?'mastodon-account':'bluesky-account',history=mastodon?'mastodonStatusHashes':'blueskyPostHashes';
  const sameAccount=(row:RecordItem)=>row.username===item.username&&(mastodon||row.did===item.did);
  if(item.kind!=='watch'||item.condition!==condition||item.status!=='active'||typeof item.sourceId!=='string'||typeof item.username!=='string'||(!mastodon&&typeof item.did!=='string'))return {checked:false,notified:false,reason:'This active '+service+' account watch is unavailable.'};
  if(options.automatic?.quietUntil){
    const saved=await saveWatchProgress(owner,item,{monitorState:'quiet_hours_deferred',dueAt:options.automatic.quietUntil,lastCheckAttemptAt:now});
    return {checked:saved,notified:false,reason:'Automatic '+service+' checks are held until quiet hours end.'};
  }
  return observePublicWatch(owner,item,options,now,{
    provider,sourceLabel:'The '+service+' account source',sourceMatches:sameAccount,matches:sameAccount,
    busy:'This '+service+' watch is already checking.',changed:'The '+service+' watch changed before its check began.',
  },async (latest,source)=>{
    const refreshed=await refreshPublicWatchSource(owner,source);
    const invalid=()=>new HttpError(503,service+' returned an invalid watch snapshot. The previous baseline was kept.');
    let snapshot:SocialSnapshot;
    try {snapshot=JSON.parse(refreshed.content) as SocialSnapshot;} catch {throw invalid();}
    const matched=mastodon?snapshot?.account?.handle==='@'+item.username+'@mastodon.social':snapshot?.account?.did===item.did;
    if(!snapshot||!matched||!Array.isArray(snapshot.items)||!Number.isFinite(refreshed.syncedAt)||snapshot.items.some(post=>!post||typeof post.id!=='string'||typeof post.contentHash!=='string'||typeof post.url!=='string'))throw invalid();
    const savedHistory=latest[history];
    const previous=Array.isArray(savedHistory)?savedHistory.filter((row:unknown):row is [string,string]=>Array.isArray(row)&&typeof row[0]==='string'&&typeof row[1]==='string'):[];
    const currentMatches=options.sendDigest===true,prior=new Map(previous);
    const visible=currentMatches?snapshot.items:snapshot.items.filter(post=>prior.get(post.id)!==post.contentHash);
    const observation={matchCount:visible.length,preview:[]};
    if(!currentMatches&&!options.automatic)return {checked:true,notified:false,reason:service+' preview only; use the explicit current-'+(mastodon?'status':'post')+' digest to send to Telegram.',...observation};
    for(const post of snapshot.items)prior.set(post.id,post.contentHash);
    const interval=watchInterval(latest, mastodon?15:60);
    const timing={lastCheckedAt:now,dueAt:now+interval*60_000},version=Number(latest.observationVersion||0);
    const baselinePatch={[history]:[...prior.entries()].slice(-500),observedHash:await hashContent(refreshed.content),observationVersion:version+1,monitorState:'watching',...timing,coverage:snapshot.coverage};
    if(!visible.length){
      const saved=await saveWatchProgress(owner,latest,baselinePatch,refreshed);
      const reason=mastodon?'No new public statuses were found in the current Mastodon window.':'No new public Bluesky posts were found in the current feed window.';
      return {checked:saved,notified:false,reason,...observation};
    }
    if(!telegramDeliveryConfigured(await settings(owner)))return {checked:false,notified:false,reason:watchDeliveryUnavailable};
    const semanticHash=await hashContent(visible.map(post=>post.id+':'+post.contentHash).sort().join('\n'));
    const receiptKey=watchReceiptKey(item.id,currentMatches?now:version,semanticHash,currentMatches);
    if(await claimDelivery(receiptKey,now)!=='claimed')return {checked:true,notified:false,reason:'This '+service+' digest was already sent or its delivery status is uncertain.',...observation};
    if(!await saveWatchProgress(owner,latest,{monitorState:currentMatches?'sending_manual':'sending'},refreshed)){
      await writeDeliveryReceipt(receiptKey,{status:'failed',startedAt:now});
      return {checked:false,notified:false,reason:'The '+service+' watch changed during its check.'};
    }
    const failure=await sendWatchNotification(owner,latest,refreshed,receiptKey,now,()=>{
      const checkedAt=Number(refreshed.syncedAt);
      return mastodon?formatMastodonDigest({handle:snapshot.account.handle,items:visible as MastodonWatchItem[],checkedAt,currentMatches})
        :formatBlueskyDigest({handle:'@'+snapshot.account.handle,items:visible as BlueskyWatchItem[],checkedAt,currentMatches});
    },timing);
    if(failure)return {checked:true,notified:false,reason:failure,...observation};
    try {await writeDeliveryReceipt(receiptKey,{status:'sent',startedAt:now,sentAt:Date.now()});}
    catch {return {checked:true,notified:true,reason:'Telegram accepted the '+service+' digest; its receipt could not be updated, so duplicate delivery is suppressed.',...observation};}
    try {
      const saved=await saveWatchProgress(owner,latest,{...baselinePatch,lastNotifiedHash:semanticHash},refreshed);
      const publication=mastodon?'Mastodon statuses':'Bluesky posts';
      return {checked:saved,notified:true,reason:(currentMatches?'Sent a requested digest of current public ':'Sent new or edited public ')+publication+'.',...observation};
    } catch {
      return {checked:false,notified:true,reason:'Telegram accepted the '+service+' digest; watch progress could not be saved, and its sent receipt prevents duplicate delivery.',...observation};
    }
  },async error=>{
    const rateLimited=error instanceof HttpError&&error.status===429;
    const reason=rateLimited?'The '+(mastodon?'Mastodon instance':'Bluesky API')+' is rate limited; the previous baseline was kept.':error instanceof HttpError?(error.message.includes('previous baseline was kept')?error.message:error.message+' The previous baseline was kept.'):'The '+service+' account could not be refreshed; the previous baseline was kept.';
    await deferWatchRetry(owner,item,now,reason,rateLimited?'rate_limited':'source_check_failed');
    return {checked:false,notified:false,reason};
  });
}

async function runSearchWatch(owner:string,item:RecordItem,options:WatchRunOptions,now:number):Promise<PublicWatchRunResult> {
  if(item.kind!=='watch'||item.condition!=='topic_watch'||item.status!=='active'||typeof item.sourceId!=='string')return {checked:false,notified:false,reason:'This active public search watch is unavailable.'};
  const originalQuery=typeof item.query==='string'?item.query:'';
  if(originalQuery.length<3||originalQuery.length>240)return {checked:false,notified:false,reason:'The saved search query is invalid.'};
  return observePublicWatch(owner,item,options,now,{
    provider:'web-search-watch',sourceLabel:'The public search source',settingsFirst:true,leaseMs:240_000,
    busy:'This watch is already checking.',changed:'The watch changed before its check began.',matches:latest=>latest.query===originalQuery,
  },async (latest,source)=>{
    const refreshed=await refreshPublicWatchSource(owner,source,Number(latest.createdAt||item.createdAt));
    const snapshot=searchSnapshot(refreshed.content);
    if(!snapshot||snapshot.query!==originalQuery){await deferWatchRetry(owner,latest,now,'The search provider returned an invalid watch snapshot.');return {checked:false,notified:false,reason:'The search provider returned an invalid watch snapshot.'};}
    const previous=Array.isArray(latest.searchSnapshot?.items)?latest.searchSnapshot.items as SearchWatchItem[]:[];
    const limitation=refreshed.partialReason||snapshot.limitation||null;
    const current=snapshot.items.filter(candidate=>qualifySearchWatchItem(candidate,originalQuery,latest.createdAt||item.createdAt,now).eligible);
    const changed=changedSearchWatchItems(previous,snapshot.items,originalQuery,latest.createdAt||item.createdAt,now).changed;
    const baselineMap=new Map(previous.map(candidate=>[candidate.id,candidate]));
    if(limitation){for(const candidate of snapshot.items)if(!baselineMap.has(candidate.id))baselineMap.set(candidate.id,candidate);for(const candidate of changed)baselineMap.set(candidate.id,candidate);}
    const baselineItems=limitation||!snapshot.items.length?[...baselineMap.values()]:snapshot.items;
    const baselineSnapshot={...snapshot,items:baselineItems,...(limitation?{limitation}:{})};
    const interval=watchInterval(latest);
    const version=Number.isSafeInteger(latest.observationVersion)&&latest.observationVersion>=0?latest.observationVersion:0;
    const manual=!!options.sendDigest,baselinePending=latest.baselinePending===true;
    const previewItems=manual?current:changed,preview=searchPreview(previewItems);
    const result=(reason:string,checked=true,notified=false):PublicWatchRunResult=>({checked,notified,reason,matchCount:previewItems.length,preview});
    const timing={lastCheckedAt:now,dueAt:now+interval*60_000};
    const monitorState=limitation?'partial':'watching';
    const evidence=()=>({searchSnapshot:baselineSnapshot,searchItemHashes:baselineItems.map(candidate=>[candidate.id,candidate.contentHash])});
    const semanticHash=await hashContent(previewItems.map(candidate=>`${candidate.id}:${candidate.contentHash}`).sort().join('\n'));
    if(baselinePending&&snapshot.items.length>0&&(!manual||!current.length)){
      const saved=await saveWatchProgress(owner,latest,{...evidence(),baselinePending:false,observedHash:await hashContent(refreshed.content),monitorState,...timing,partialReason:limitation},refreshed);
      if(!manual)return {checked:saved,notified:false,reason:limitation||'Initial search baseline saved; existing results will not trigger an alert.',matchCount:current.length,preview:searchPreview(current)};
    }
    if(manual&&!current.length)return result(limitation||'No current search-cited matches met the watch conditions.');
    if(!manual){
      if(!options.automatic)return result(limitation||'Preview of new or changed search results.');
      if(options.automatic.quietUntil&&changed.length){
        await saveWatchProgress(owner,latest,{lastCheckedAt:now,dueAt:options.automatic.quietUntil,monitorState:'quiet_hours_deferred'},refreshed);
        return result('New matches are held until quiet hours end.');
      }
      if(!changed.length){
        const baselinePatch=limitation||!snapshot.items.length?{}:evidence();
        const saved=await saveWatchProgress(owner,latest,{...baselinePatch,observedHash:await hashContent(refreshed.content),observationVersion:version,monitorState,...timing,partialReason:limitation},refreshed);
        return result(limitation||'No new or changed qualifying search results.',saved);
      }
    }
    const receiptKey=watchReceiptKey(item.id,manual?now:version,semanticHash,manual);
    const claim=await claimDelivery(receiptKey,now);
    if(manual&&claim!=='claimed')return result('This current-match digest was already requested or its delivery status is uncertain.');
    if(claim==='busy')return result('A matching alert is already being delivered.');
    if(claim==='sent'||claim==='uncertain'){
      await saveWatchProgress(owner,latest,{...evidence(),observedHash:await hashContent(refreshed.content),observationVersion:version+1,...timing,monitorState:claim==='sent'?'watching':'delivery_uncertain'},refreshed);
      return result(claim==='sent'?'This match was already delivered.':'Delivery status is uncertain; duplicate alert suppressed.');
    }
    if(!await saveWatchProgress(owner,latest,{monitorState:manual?'sending_manual':'sending'},refreshed)){
      if(manual)await writeDeliveryReceipt(receiptKey,{status:'failed',startedAt:now});
      return uncheckedWatch('The watch changed during its check.');
    }
    const format=()=>formatPublicSearchDigest({query:originalQuery,items:previewItems,checkedAt:snapshot.checkedAt,coverage:[snapshot.coverage,refreshed.coverage].filter(Boolean).join(' '),...(manual?{currentMatches:true}:{})});
    // Manual formatting failures reach the refresh error handler. Automatic ones settle the receipt.
    const message=manual?format():undefined;
    const failure=await sendWatchNotification(owner,latest,refreshed,receiptKey,now,()=>message??format(),manual?undefined:timing);
    if(failure)return result(failure);
    const observedHash=await hashContent(refreshed.content);
    const recorded=await recordAcceptedWatch(receiptKey,now,()=>saveWatchProgress(owner,latest,manual
      ?{...evidence(),baselinePending:false,observedHash,monitorState,lastCheckedAt:now,partialReason:limitation}
      :{...evidence(),observedHash,observationVersion:version+1,lastNotifiedHash:semanticHash,monitorState,...timing,partialReason:limitation},refreshed));
    return result(manual
      ?(recorded?'Sent a user-requested digest of current search-cited matches.':'Telegram accepted the digest. Watch bookkeeping will reconcile on the next check.')
      :(recorded?'Sent new or changed citation-linked search results.':'Telegram accepted the alert. Watch bookkeeping will reconcile on the next check.'),true,true);
  },async error=>{
    if(isOverloadError(error))throw error;
    const rateLimited=error instanceof HttpError&&error.status===429;
    const reason=rateLimited?'The public search watch is rate limited; retry on its next scheduled check.':'The public search watch could not be refreshed.';
    await deferWatchRetry(owner,item,now,reason,rateLimited?'rate_limited':'source_check_failed');
    return {checked:false,notified:false,reason};
  });
}

const publicWatchHandlers=new Map<string,typeof runSearchWatch>([
  ['publisher_feed',runPublisherWatch],
  ['mastodon_account',(owner,item,options,now)=>runSocialWatch(owner,item,options,now,'mastodon_account')],
  ['bluesky_account',(owner,item,options,now)=>runSocialWatch(owner,item,options,now,'bluesky_account')],
  ['topic_watch',runSearchWatch],
]);

/** Run an exact owner watch only; it never executes the general scheduler. */
export async function runPublicWatchNow(owner:string,watchId:string,options:{sendDigest?:boolean}={},now=Date.now()):Promise<PublicWatchRunResult> {
  const item=validId(watchId)?await get(owner,'watch',watchId):null;
  if(!item)return {checked:false,notified:false,reason:'Watch not found.'};
  const run=publicWatchHandlers.get(item.condition)??runSearchWatch;
  return run(owner,item,item.condition==='publisher_feed'?options:{sendDigest:options.sendDigest===true},now);
}

/** Process one expensive search watch OR a small conventional watch batch per invocation. */
export async function checkDuePublicWatches(owner:string,now=Date.now()):Promise<{checked:number;notified:number}> {
  const rows=await db().prepare(`SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='watch' AND json_extract(data,'$.status') IN ('active','snoozed') AND typeof(${WATCH_DUE_AT}) IN ('integer','real') AND ${WATCH_DUE_AT}>0 AND ${WATCH_DUE_AT}<=? ORDER BY ${WATCH_DUE_AT},id LIMIT 1`).bind(owner,now).all<{id:string;data:string;created_at:number;updated_at:number}>();
  const row=rows.results?.[0];
  if(!row)return {checked:0,notified:0};
  let item={...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at} as RecordItem;
  if(item.status==='snoozed') {
    const resumedAt=isYouTubeFeedId(item.feedId)?{youtubeNotBefore:Number(item.snoozedUntil)||now}:{};
    if(!await saveWatchProgress(owner,item,{status:'active',snoozedUntil:null,...resumedAt}))return {checked:0,notified:0};
    const resumed=await get(owner,'watch',item.id);if(!resumed)return {checked:0,notified:0};item=resumed;
  }
  const { timeZone, quietHours } = deliverySchedule(await settings(owner));
  const run=publicWatchHandlers.get(item.condition);
  if(!run) {
    const conventional=await db().prepare(`SELECT id FROM records WHERE owner=? AND kind='watch' AND ${CONVENTIONAL_WATCH} AND json_extract(data,'$.status') IN ('active','snoozed') AND typeof(${WATCH_DUE_AT}) IN ('integer','real') AND ${WATCH_DUE_AT}>0 AND ${WATCH_DUE_AT}<=? ORDER BY ${WATCH_DUE_AT},id LIMIT 2`).bind(owner,now).all<{id:string}>();
    const checked=conventional.results?.length||0;
    const notified=checked?await checkDueWatches(owner, now, timeZone, quietHours, 2):0;
    return {checked,notified};
  }
  const quietUntil = isQuietTime(now, timeZone, quietHours) ? quietHoursEnd(now, timeZone, quietHours) : null;
  const result=await run(owner,item,{automatic:{quietUntil}},now);
  return {checked:result.checked?1:0,notified:result.notified?1:0};
}
