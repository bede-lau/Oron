import { db, get, list, put, remove, runtime, settings } from './store';
import { isQuietTime, localDateTime, zonedTimeToUtc, type QuietHours } from './schedule-time';
import { sendPlainText } from './telegram';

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
    sourceLink ||= typeof source.url === 'string' ? source.url : null;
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
export async function deleteFollowup(owner: string, id: string) {
  const item = await findFollowup(owner, id);
  if (!item) return false;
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

const WATCH_LEASE_MS = 4 * 60_000;
const DEFAULT_WATCH_INTERVAL_MINUTES = 360;

async function claimWatchNotification(id: string, hash: string, now: number): Promise<'claimed' | 'busy' | 'sent' | 'uncertain'> {
  const key = `watch-delivery:${id}:${hash}`;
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
  if (!prefs.telegramChatId || (!prefs.telegramToken && !runtime().TELEGRAM_BOT_TOKEN)) return 0;
  const watches = await list(owner, 'watch', 200);
  let notified = 0;
  for (const item of watches.slice(0, 20)) {
    if (item.status !== 'active' && item.status !== 'snoozed') continue;
    const dueAt = item.status === 'snoozed' ? item.snoozedUntil : item.dueAt;
    if (!validDue(dueAt) || dueAt > now) continue;
    const kind = 'watch';
    if (isQuietTime(now, timeZone, quietHours)) {
      const date = localDateTime(now, timeZone).date;
      const deferredUntil = zonedTimeToUtc(date, quietHours.end, timeZone);
      await put(owner, kind, { ...item, status: 'active', dueAt: deferredUntil, snoozedUntil: null }, item.id);
      continue;
    }
    const source = typeof item.sourceId === 'string' ? await get(owner, 'source', item.sourceId) : null;
    if (!source || source.status === 'revoked' || source.accessStatus === 'revoked') {
      await put(owner, kind, { ...item, status: 'stopped', stopReason: 'The watched source is no longer available.', stoppedAt: now }, item.id);
      continue;
    }
    if (source.status !== 'ready') {
      await put(owner, kind, { ...item, monitorState: 'waiting_for_source', dueAt: now + 60 * 60_000 }, item.id);
      continue;
    }
    const currentHash = await hashContent(source.content || '');
    const interval = Number.isInteger(item.intervalMinutes) && item.intervalMinutes >= 15 && item.intervalMinutes <= 10080 ? item.intervalMinutes : DEFAULT_WATCH_INTERVAL_MINUTES;
    if (currentHash === item.observedHash) {
      await put(owner, kind, { ...item, monitorState: 'watching', lastCheckedAt: now, dueAt: now + interval * 60_000 }, item.id);
      continue;
    }
    const claim = await claimWatchNotification(item.id, currentHash, now);
    if (claim === 'busy') continue;
    if (claim === 'sent' || claim === 'uncertain') {
      await put(owner, kind, { ...item, observedHash: currentHash, lastNotifiedHash: claim === 'sent' ? currentHash : item.lastNotifiedHash, monitorState: claim === 'sent' ? 'watching' : 'delivery_uncertain', lastCheckedAt: now, dueAt: now + interval * 60_000 }, item.id);
      continue;
    }
    try {
      const title = typeof source.title === 'string' ? source.title : item.title;
      await sendPlainText(owner, `Watch update: ${item.title}\nThe saved source “${title}” has changed.`);
      await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').bind(JSON.stringify({ status: 'sent', startedAt: now, sentAt: Date.now() } satisfies DeliveryState), Date.now(), `watch-delivery:${item.id}:${currentHash}`).run();
      await put(owner, kind, { ...item, observedHash: currentHash, lastNotifiedHash: currentHash, monitorState: 'watching', lastCheckedAt: now, dueAt: now + interval * 60_000 }, item.id);
      notified++;
    } catch (error) {
      const uncertain = error instanceof Error && 'uncertain' in error && error.uncertain === true;
      const state: DeliveryState = { status: uncertain ? 'uncertain' : 'failed', startedAt: now };
      await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').bind(JSON.stringify(state), Date.now(), `watch-delivery:${item.id}:${currentHash}`).run();
      await put(owner, kind, { ...item, monitorState: uncertain ? 'delivery_uncertain' : 'delivery_failed', lastCheckedAt: now, dueAt: now + interval * 60_000 }, item.id);
      try { const { emitEvent } = await import('./events'); await emitEvent(owner, { type: 'followup.delivery.failed', key: `${item.id}:${currentHash}`, note: uncertain ? 'delivery uncertain' : 'delivery failed' }); } catch { /* telemetry never blocks the monitor */ }
    }
  }
  return notified;
}
