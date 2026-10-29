import { db, get, list, put, remove, runtime, settings, type RecordItem } from './store';
import { isQuietTime, localDateTime, zonedTimeToUtc, type QuietHours } from './schedule-time';
import { sendPlainText } from './telegram';
import { refreshPublicWatchSource } from './public-watch-store';
import { formatWatchAlert, updatedPageExcerpt, formatApplePriceAlert, formatGovNewsAlert } from './watch-alert';
import { claimMonitorFetch, releaseMonitorFetch } from './monitor-limits';
import { HttpError } from './auth';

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
  const next = { ...item };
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
  return put(owner, item.kind === 'watch' ? 'watch' : 'followup', next, id);
}

async function setStatus(owner: string, id: string, status: FollowupStatus, extra: Record<string, unknown> = {}) {
  const item = await findFollowup(owner, id);
  if (!item) return null;
  const kind = item.kind === 'watch' ? 'watch' : 'followup';
  return put(owner, kind, { ...item, status, ...extra }, id);
}

export async function snoozeFollowup(owner: string, id: string, until?: number) {
  const snoozedUntil = until ?? Date.now() + 24 * 60 * 60_000;
  if (!validDue(snoozedUntil) || snoozedUntil <= Date.now()) throw new TypeError('Choose a future snooze time.');
  return setStatus(owner, id, 'snoozed', { snoozedUntil, reminderSentAt: null });
}

export async function dismissFollowup(owner: string, id: string) { return setStatus(owner, id, 'dismissed', { dismissedAt: Date.now() }); }
export async function stopFollowup(owner: string, id: string) { return setStatus(owner, id, 'stopped', { stoppedAt: Date.now() }); }
export async function completeFollowup(owner: string, id: string) { return setStatus(owner, id, 'completed', { completedAt: Date.now() }); }
export async function resumeWatch(owner: string, id: string) {
  const watch = validId(id) ? await get(owner, 'watch', id) : null;
  if (!watch) return null;
  if (!['stopped', 'snoozed'].includes(watch.status)) throw new TypeError('Only a paused or snoozed watch can be resumed.');
  const source = typeof watch.sourceId === 'string' ? await get(owner, 'source', watch.sourceId) : null;
  if (!source || (source.status !== 'ready' && !(['public-page','apple-price','gov-news'].includes(source.provider) && source.status === 'stale')) || source.accessStatus === 'revoked') throw new TypeError('Reconnect the watched source before resuming.');
  if (!await saveWatchProgress(owner, watch, { status: 'active', dueAt: Date.now(), snoozedUntil: null, stoppedAt: null, stopReason: null, monitorState: 'watching' })) {
    throw new TypeError('The watch changed. Refresh it and try again.');
  }
  return get(owner, 'watch', id);
}

export async function deleteFollowup(owner: string, id: string) {
  const item = await findFollowup(owner, id);
  if (!item) return false;
  const source = item.kind === 'watch' && typeof item.sourceId === 'string' ? await get(owner, 'source', item.sourceId) : null;
  if (source && ['public-page', 'apple-price', 'gov-news'].includes(source.provider)) {
    // A public watch owns its snapshot unless another record still references it.
    // Delete both in one batch so a deleted watch cannot leave an unused capture.
    const removeWatch = db().prepare("DELETE FROM records WHERE owner=? AND kind='watch' AND id=? AND json_extract(data,'$.sourceId')=?").bind(owner, id, source.id);
    const removeUnusedSource = db().prepare("DELETE FROM records WHERE owner=? AND kind='source' AND id=? AND json_extract(data,'$.provider') IN ('public-page','apple-price','gov-news') AND NOT EXISTS (SELECT 1 FROM records other WHERE other.owner=? AND other.id<>? AND instr(other.data,?)>0)").bind(owner, source.id, owner, source.id, source.id);
    const results = await db().batch([removeWatch, removeUnusedSource]);
    return !!results[0].meta.changes;
  }
  await remove(owner, item.kind === 'watch' ? 'watch' : 'followup', id);
  return true;
}

export async function getPendingDecisions(owner: string) {
  const all = await listFollowups(owner);
  return all.filter((item) => ['active', 'snoozed'].includes(item.status) && (item.kind === 'decision' || item.kind === 'followup'));
}

type DeliveryState = { status: 'sending' | 'sent' | 'uncertain' | 'failed'; startedAt: number; sentAt?: number };
async function claimReminder(id: string, now: number): Promise<boolean> {
  const key = `followup-delivery:${id}`;
  const current = await db().prepare('SELECT value FROM keys WHERE key=?').bind(key).first<{ value: string }>();
  if (!current) {
    const state: DeliveryState = { status: 'sending', startedAt: now };
    const inserted = await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(key, JSON.stringify(state), now).run();
    return !!inserted.meta.changes;
  }
  let prior: DeliveryState | null = null;
  try { prior = JSON.parse(current.value) as DeliveryState; } catch { /* Claim a corrupt legacy state safely. */ }
  if (prior?.status === 'sent' || prior?.status === 'uncertain') return false;
  if (prior?.status === 'sending' && now - prior.startedAt < 4 * 60_000) return false;
  // A prior sending state may have reached Telegram; record uncertainty instead of replaying it.
  if (prior?.status === 'sending') {
    await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(JSON.stringify({ ...prior, status: 'uncertain' }), now, key, current.value).run();
    return false;
  }
  const next: DeliveryState = { status: 'sending', startedAt: now };
  const updated = await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(JSON.stringify(next), now, key, current.value).run();
  return !!updated.meta.changes;
}

export async function deliverDueFollowups(owner: string, now = Date.now(), timeZone = 'Europe/London', quietHours: QuietHours = { start: '22:00', end: '07:00' }) {
  const prefs = await settings(owner);
  if (!prefs.telegramChatId || (!prefs.telegramToken && !runtime().TELEGRAM_BOT_TOKEN)) return 0;
  const items = await listFollowups(owner);
  let sent = 0;
  for (const item of items.slice(0, 20)) {
    if (item.kind === 'watch') continue;
    if (item.status !== 'active' && item.status !== 'snoozed') continue;
    const dueAt = item.status === 'snoozed' ? item.snoozedUntil : item.dueAt;
    if (!validDue(dueAt) || dueAt > now) continue;
    if (isQuietTime(now, timeZone, quietHours)) {
      const localDate = localDateTime(now, timeZone).date;
      const dueAt = zonedTimeToUtc(localDate, quietHours.end, timeZone);
      await put(owner, item.kind === 'watch' ? 'watch' : 'followup', { ...item, status: 'active', dueAt, snoozedUntil: null }, item.id);
      continue;
    }
    if (!await claimReminder(item.id, now)) {
      const state = await db().prepare('SELECT value FROM keys WHERE key=?').bind(`followup-delivery:${item.id}`).first<{ value: string }>();
      let delivery: DeliveryState | null = null;
      try { delivery = state ? JSON.parse(state.value) as DeliveryState : null; } catch { /* Keep the reminder visible for manual review. */ }
      if (delivery?.status === 'sent') await put(owner, item.kind === 'watch' ? 'watch' : 'followup', { ...item, status: 'completed', reminderSentAt: delivery.sentAt || now }, item.id);
      else if (delivery?.status === 'uncertain') await put(owner, item.kind === 'watch' ? 'watch' : 'followup', { ...item, deliveryState: 'uncertain' }, item.id);
      continue;
    }
    try {
      const kind = item.kind === 'watch' ? 'Watch' : item.kind === 'decision' ? 'Decision' : 'Follow-up';
      await sendPlainText(owner, `${kind}: ${item.title}${item.detail ? `\n${item.detail}` : ''}`);
      await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').bind(JSON.stringify({ status: 'sent', startedAt: now, sentAt: Date.now() } satisfies DeliveryState), Date.now(), `followup-delivery:${item.id}`).run();
      await put(owner, item.kind === 'watch' ? 'watch' : 'followup', { ...item, status: 'completed', reminderSentAt: Date.now() }, item.id);
      sent++;
    } catch (error) {
      const uncertain = error instanceof Error && 'uncertain' in error && error.uncertain === true;
      await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').bind(JSON.stringify({ status: uncertain ? 'uncertain' : 'failed', startedAt: now }), Date.now(), `followup-delivery:${item.id}`).run();
      if (uncertain) await put(owner, item.kind === 'watch' ? 'watch' : 'followup', { ...item, deliveryState: 'uncertain' }, item.id);
    }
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

async function claimWatchNotification(key: string, now: number): Promise<'claimed' | 'busy' | 'sent' | 'uncertain'> {
  const current = await db().prepare('SELECT value FROM keys WHERE key=?').bind(key).first<{ value: string }>();
  if (!current) {
    const state: DeliveryState = { status: 'sending', startedAt: now };
    const result = await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(key, JSON.stringify(state), now).run();
    return result.meta.changes ? 'claimed' : 'busy';
  }
  let state: DeliveryState | null = null;
  try { state = JSON.parse(current.value) as DeliveryState; } catch { /* A corrupt receipt must not trigger duplicate delivery. */ }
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

/** Check saved-source revisions and alert only when the watched content changes. */
export async function checkDueWatches(owner: string, now = Date.now(), timeZone = 'Europe/London', quietHours: QuietHours = { start: '22:00', end: '07:00' }) {
  const prefs = await settings(owner);
  // Query due watches directly. Limiting the newest updated records first can
  // permanently starve older watches as their peers keep updating.
  const dueExpr = "CASE WHEN json_extract(data,'$.status')='snoozed' THEN json_extract(data,'$.snoozedUntil') ELSE json_extract(data,'$.dueAt') END";
  const rows = await db().prepare(`SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='watch'
    AND json_extract(data,'$.status') IN ('active','snoozed') AND typeof(${dueExpr}) IN ('integer','real')
    AND ${dueExpr}>0 AND ${dueExpr}<=? ORDER BY ${dueExpr},id LIMIT 20`).bind(owner, now).all<{id:string;data:string;created_at:number;updated_at:number}>();
  const dueWatches = (rows.results || []).map(row => ({...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at}));
  if (!prefs.telegramChatId || (!prefs.telegramToken && !runtime().TELEGRAM_BOT_TOKEN)) {
    for (const item of dueWatches) if (item.monitorState !== 'delivery_not_ready') await saveWatchProgress(owner, item, { monitorState: 'delivery_not_ready' });
    return 0;
  }
  let notified = 0;
  for (const item of dueWatches) {
    if (item.status !== 'active' && item.status !== 'snoozed') continue;
    const dueAt = item.status === 'snoozed' ? item.snoozedUntil : item.dueAt;
    if (!validDue(dueAt) || dueAt > now) continue;
    if (isQuietTime(now, timeZone, quietHours)) {
      const date = localDateTime(now, timeZone).date;
      const deferredUntil = zonedTimeToUtc(date, quietHours.end, timeZone);
      await saveWatchProgress(owner, item, { status: 'active', dueAt: deferredUntil, snoozedUntil: null });
      continue;
    }
    let source = typeof item.sourceId === 'string' ? await get(owner, 'source', item.sourceId) : null;
    if (!source || source.status === 'revoked' || source.accessStatus === 'revoked') {
      await saveWatchProgress(owner, item, { status: 'stopped', stopReason: 'The watched source is no longer available.', stoppedAt: now });
      continue;
    }
    if (source.status !== 'ready' && !(['public-page','apple-price','gov-news'].includes(source.provider) && source.status === 'stale')) {
      await saveWatchProgress(owner, item, { monitorState: 'waiting_for_source', dueAt: now + 60 * 60_000 });
      continue;
    }
    const managed = ['public-page','apple-price','gov-news'].includes(source.provider);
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
      const interval = Number.isInteger(item.intervalMinutes) && item.intervalMinutes >= 15 && item.intervalMinutes <= 10080 ? item.intervalMinutes : DEFAULT_WATCH_INTERVAL_MINUTES;
      if (currentHash === item.observedHash) {
        await saveWatchProgress(owner, item, { monitorState: 'watching', lastCheckedAt: now, dueAt: now + interval * 60_000 });
        continue;
      }
      const version = Number.isSafeInteger(item.observationVersion) && item.observationVersion >= 0 ? item.observationVersion : 0;
      let statePatch: Record<string, unknown> = {};
      let specificMessage: string | null = null;
      if (source.provider === 'apple-price') {
        let value: { pricePence:number;currency:string;title:string };
        try { value = JSON.parse(source.content); } catch { await saveWatchProgress(owner,item,{monitorState:'source_check_failed',lastCheckAttemptAt:now,dueAt:now+60*60_000}); continue; }
        if (!Number.isSafeInteger(value.pricePence) || value.pricePence < 0 || value.currency !== 'GBP' || !Number.isSafeInteger(item.thresholdPence) || item.thresholdPence <= 0 || typeof item.priceMatched !== 'boolean') {
          await saveWatchProgress(owner,item,{monitorState:'source_check_failed',lastCheckAttemptAt:now,dueAt:now+60*60_000}); continue;
        }
        const matched = value.pricePence < item.thresholdPence;
        statePatch = { priceMatched: matched, lastPricePence: value.pricePence };
        if (!matched || item.priceMatched) {
          await saveWatchProgress(owner,item,{...statePatch,observedHash:currentHash,observationVersion:version+1,monitorState:'watching',lastCheckedAt:now,dueAt:now+interval*60_000}); continue;
        }
        specificMessage = formatApplePriceAlert({title:value.title,pricePence:value.pricePence,thresholdPence:item.thresholdPence,sourceUrl:source.url,checkedAt:source.syncedAt});
      } else if (source.provider === 'gov-news') {
        let articles: {id:string;title:string;url:string;updatedAt:string}[];
        try { articles = JSON.parse(source.content); } catch { await saveWatchProgress(owner,item,{monitorState:'source_check_failed',lastCheckAttemptAt:now,dueAt:now+60*60_000}); continue; }
        if (!Array.isArray(articles) || !Array.isArray(item.seenNewsIds) || item.seenNewsIds.some((id:unknown)=>typeof id!=='string')) {
          await saveWatchProgress(owner,item,{monitorState:'source_check_failed',lastCheckAttemptAt:now,dueAt:now+60*60_000}); continue;
        }
        const seen = new Set<string>(item.seenNewsIds); const fresh = articles.filter(article=>!seen.has(article.id));
        statePatch = { seenNewsIds: [...new Set([...item.seenNewsIds,...articles.map(article=>article.id)])].slice(-500) };
        if (!fresh.length) {
          await saveWatchProgress(owner,item,{...statePatch,observedHash:currentHash,observationVersion:version+1,monitorState:'watching',lastCheckedAt:now,dueAt:now+interval*60_000}); continue;
        }
        specificMessage = formatGovNewsAlert({topic:source.topic,items:fresh,sourceUrl:source.url,checkedAt:source.syncedAt});
      }
      // Continue a legacy in-flight receipt before switching that watch to versioned keys.
      const legacyKey = `watch-delivery:${item.id}:${currentHash}`;
      const legacyReceipt = item.observationVersion === undefined ? await db().prepare('SELECT value FROM keys WHERE key=?').bind(legacyKey).first<{value:string}>() : null;
      const receiptKey = legacyReceipt ? legacyKey : `watch-delivery:${item.id}:${version}:${currentHash}`;
      const claim = await claimWatchNotification(receiptKey, now);
      if (claim === 'busy') continue;
      if (claim === 'sent' || claim === 'uncertain') {
        await saveWatchProgress(owner, item, { ...statePatch, observedHash: currentHash, observationVersion: version + 1, lastNotifiedHash: claim === 'sent' ? currentHash : item.lastNotifiedHash, monitorState: claim === 'sent' ? 'watching' : 'delivery_uncertain', lastCheckedAt: now, dueAt: now + interval * 60_000 });
        continue;
      }
      if (!await saveWatchProgress(owner, item, { monitorState: 'sending' }, source)) {
        await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').bind(JSON.stringify({ status: 'failed', startedAt: now } satisfies DeliveryState), Date.now(), receiptKey).run();
        continue;
      }
      try {
        const title = typeof source.title === 'string' ? source.title : item.title;
        const sourceTime = typeof source.syncedAt === 'number' && Number.isFinite(source.syncedAt) && Number.isFinite(new Date(source.syncedAt).getTime()) ? source.syncedAt : null;
        let sourceLink: string | null = null;
        try { sourceLink = validSourceUrl(source.url); } catch { /* A snapshot without a safe link remains a snapshot-only alert. */ }
        const excerpt = priorPublicContent === null ? null : updatedPageExcerpt(priorPublicContent, source.content || '');
        await sendPlainText(owner, specificMessage || formatWatchAlert({ title: item.title, sourceTitle: title, sourceUrl: sourceLink, refreshedAt: sourceTime, excerpt }));
        await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').bind(JSON.stringify({ status: 'sent', startedAt: now, sentAt: Date.now() } satisfies DeliveryState), Date.now(), receiptKey).run();
        await saveWatchProgress(owner, item, { ...statePatch, observedHash: currentHash, observationVersion: version + 1, lastNotifiedHash: currentHash, monitorState: 'watching', lastCheckedAt: now, dueAt: now + interval * 60_000 });
        notified++;
      } catch (error) {
        const uncertain = error instanceof Error && 'uncertain' in error && error.uncertain === true;
        const state: DeliveryState = { status: uncertain ? 'uncertain' : 'failed', startedAt: now };
        await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').bind(JSON.stringify(state), Date.now(), receiptKey).run();
        await saveWatchProgress(owner, item, { monitorState: uncertain ? 'delivery_uncertain' : 'delivery_failed', lastCheckedAt: now, dueAt: now + interval * 60_000 });
        try { const { emitEvent } = await import('./events'); await emitEvent(owner, { type: 'followup.delivery.failed', key: `${item.id}:${currentHash}`, note: uncertain ? 'delivery uncertain' : 'delivery failed' }); } catch { /* telemetry never blocks the monitor */ }
      }
    } finally {
      if (lease) await releaseMonitorFetch(item.id, lease);
    }
  }
  return notified;
}
