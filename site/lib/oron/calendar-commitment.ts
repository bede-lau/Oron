import { actionHash, normalizeAction } from './actions-store';
import { ownerActions } from './actions';
import { readCalendarBusy } from './calendar-availability';
import { describeOutsideEvent, eventIdentity, runCalendarEvidencePreflight, sameGuard, searchEventEvidence } from './calendar-evidence';
import { exactReminderTime } from './commitment-conversation';
import type { ActionRecord, CalendarAction, EvidenceRef } from './action-types';
import { redactCredentials } from './credential-guard';
import { stripQuotedOwnerText } from './telegram-natural-language';
import { db, listSourceMetadata, settings, type Data } from './store';
import { isSourceEligible } from './knowledge';
import { isQuietTime, localDateTime, validClockTime, validTimeZone, type QuietHours } from './schedule-time';
import { currentPrivacyRevisionSql, turnFenceGuard, type TurnFence } from './turn-guard';

const KIND = 'calendar-commitment';
const DAY = 86_400_000;
const VERIFY_INTERVAL = 15 * 60_000;
const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
type TelegramBinding = { chatId: string; userId: string };
const WRITE_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value);
type Status = 'waiting' | 'draft' | 'verified' | 'stopped' | 'expired';
type Tracking = {
  conversationId: string; originTurnId: string; privacyRevision: number; title: string;
  telegram: TelegramBinding; reminderAt: number | null; expiresAt: number; status: Status; actionId?: string;
  actionHash?: string; source?: EvidenceRef; outcome?: { id: string; url: string };
  noticeAt?: number; nextCheckAt?: number; verifiedNotice?: 'pending' | 'claimed' | 'stopped'; sharedOutcomeUntil?: number;
};
type Result = { summary: string; status: 'needs_input' | 'approval_required' | 'evidence_ready' | 'incomplete'; sources?: EvidenceRef[]; actionIds?: string[]; commitmentId?: string };

const privacy = async (owner: string) => Number((await db().prepare(
  "SELECT COALESCE((SELECT json_extract(data,'$.revision') FROM records WHERE owner=? AND kind='privacy-revision' LIMIT 1),0) AS revision",
).bind(owner).first<{revision: number}>())?.revision ?? 0);

async function current(owner: string, id: string) {
  const row = await db().prepare(`SELECT data FROM records item
    WHERE owner=? AND id=? AND kind=? AND json_extract(item.data,'$.privacyRevision')=${currentPrivacyRevisionSql('item.owner')}
    AND EXISTS (SELECT 1 FROM records anchor JOIN records message
      ON message.owner=anchor.owner AND message.kind='message' AND message.id=json_extract(anchor.data,'$.userMessageId')
      WHERE anchor.owner=item.owner AND anchor.kind='agent-run' AND anchor.id=json_extract(item.data,'$.originTurnId')
      AND json_extract(anchor.data,'$.status')='succeeded')`)
    .bind(owner, id, KIND).first<{data: string}>();
  return row ? { raw: row.data, value: JSON.parse(row.data) as Tracking } : null;
}

export async function activeInvitationBooking(owner: string, id: string, conversationId: string) {
  const tracked = (await current(owner, id))?.value;
  return tracked?.conversationId === conversationId ? { title: tracked.title, status: tracked.status } : null;
}

async function update(owner: string, id: string, raw: string, next: Tracking) {
  return !!(await db().prepare(`UPDATE records AS item SET data=?,updated_at=?
    WHERE owner=? AND id=? AND kind=? AND data=?
    AND json_extract(item.data,'$.privacyRevision')=${currentPrivacyRevisionSql('item.owner')}`)
    .bind(JSON.stringify(next), Date.now(), owner, id, KIND, raw).run()).meta.changes;
}

/** Attach the action store's exact verified receipt to the original sourced commitment. */
export async function recordTrackedInvitationOutcome(owner: string, action: ActionRecord, id: string, now: number) {
  const receipt = action.receipt;
  if (action.inviteCommitment?.id !== id || action.payload.kind !== 'calendar' || action.status !== 'succeeded'
    || receipt?.provider !== 'calendar' || !receipt.verified) return false;
  const tracked = await current(owner, id);
  if (!tracked || tracked.value.conversationId !== action.conversationId || tracked.value.actionId !== action.id
    || tracked.value.actionHash !== await actionHash(action.payload)) return false;
  if (tracked.value.status === 'verified') return tracked.value.outcome?.id === receipt.externalId;
  if (tracked.value.status !== 'draft') return false;
  return update(owner, id, tracked.raw, {
    ...tracked.value, status: 'verified', nextCheckAt: now, outcome: { id: receipt.externalId, url: receipt.url },
  });
}

function activeSummary(tracking: Tracking, action: ActionRecord | null) {
  if (action?.status === 'succeeded' && action.receipt?.verified && action.receipt.provider === 'calendar') return `Booked “${tracking.title}”`;
  if (action?.status === 'unknown' || action?.status === 'executing') return `Still checking whether “${tracking.title}” was booked`;
  if (action?.status === 'draft' || action?.status === 'approved') return `“${tracking.title}” is waiting for your approval`;
  if (action?.status === 'failed') return `“${tracking.title}” isn’t booked. Start a fresh commitment to review it again`;
  return `“${tracking.title}” is saved and still needs a calendar draft`;
}

function reminder(args: Data, message: string, zone: string, now: number) {
  const requested = /\b(?:remind me|follow up|nudge me)\b/i.test(stripQuotedOwnerText(message));
  if (!requested || /\b(?:don['’]t|do not|never)\s+(?:remind|follow up|nudge)\b/i.test(message)) return null;
  if (!isDate(args.reminderDate) || !validClockTime(args.reminderTime)) return 'When should I remind you? Include the day and time';
  return exactReminderTime(args.reminderDate, args.reminderTime, zone, now);
}

function toPayload(draft: Extract<Awaited<ReturnType<typeof runCalendarEvidencePreflight>>, { kind: 'evidence' }>['draft']): CalendarAction {
  return {
    kind: 'calendar', calendarId: draft.calendarId, title: draft.title,
    start: draft.allDay ? draft.date : new Date(draft.start).toISOString(),
    end: draft.allDay ? draft.endDate : new Date(draft.end).toISOString(),
    timeZone: draft.timeZone, location: draft.location, description: '',
    ...(draft.allDay ? { allDay: true } : {}),
  };
}

export async function handleCalendarCommitment(owner: string, message: string, args: Data, turn: TurnFence, previousId?: string): Promise<Result> {
  const ownerText = stripQuotedOwnerText(message);
  const operation = args.operation;
  if (!['draft','status','retry','stop','cancel'].includes(operation)) return { summary: 'What should I do with the invite?', status: 'needs_input' };
  const control = operation === 'draft' ? null : operation;
  // A model can interpret the request. Check for owner-supplied authority before any state change.
  const declined = /\b(?:never|do not|don['’]t|should not|shouldn['’]t)\s+(?:please\s+)?(?:add|put|schedule|book|create|track|save|stop|cancel|retry|try again)\b/i.test(ownerText);
  const target = /\b(?:commitment|booking|reminder|follow(?:ing)?[ -]up|invite|invitation)\b/i.test(ownerText);
  if (control !== 'status' && (declined
    || (!control && (!/\b(?:gmail|e-?mail|inbox|invitation|invite|accept(?:ed|ance)|confirm(?:ation|ed))\b/i.test(ownerText)
       || !/\b(?:add|put|schedule|book|create|save|block|pencil|enter|slot|track|remember)\b/i.test(ownerText)))
    || (control === 'stop' && (!target || !/\b(?:stop|end|pause|disable)\b/i.test(ownerText)))
    || (control === 'cancel' && (!target || !/\b(?:cancel|drop|discard)\b/i.test(ownerText)))
    || (control === 'retry' && !/\b(?:retry|try again|check again|another look)\b/i.test(ownerText)))) {
    return { summary: 'What should I do with the invite?', status: 'needs_input' };
  }
  const previous = previousId ? await current(owner, previousId) : null;
  const older = previous?.value.conversationId === turn.conversationId ? previous : null;
  const linked = older?.value.actionId ? await ownerActions().get(owner, older.value.actionId).catch(() => null) : null;
  const action = linked && linked.inviteCommitment?.id === previousId && older?.value.actionHash === await actionHash(linked.payload) ? linked : null;
  if (control && !older) return { summary: 'I couldn’t find a current booking commitment in this chat', status: 'needs_input' };
  if (older?.value.status === 'verified' && control) {
    const tracked = older.value;
    const alreadyOnCalendar = Boolean(tracked.outcome && !tracked.actionId);
    if ((control === 'stop' || control === 'cancel') && tracked.verifiedNotice !== 'stopped') {
      if (!await update(owner, previousId!, older.raw, { ...tracked, verifiedNotice: 'stopped' })) {
        return { summary: 'The commitment changed. Ask me to check it again', status: 'incomplete', commitmentId: previousId };
      }
      return { summary: alreadyOnCalendar ? 'It was already on your calendar. I’ll stop the updates' : 'It’s already booked. I’ll stop the updates', status: 'evidence_ready', commitmentId: previousId };
    }
    const sources: EvidenceRef[] = [];
    if (tracked.outcome?.url) sources.push({ kind: 'calendar', ...tracked.outcome, title: tracked.title });
    if (tracked.source) sources.push(tracked.source);
    const summary = tracked.outcome ? alreadyOnCalendar ? `“${tracked.title}” was already on your calendar` : `Booked “${tracked.title}”` : 'I can’t confirm that booking right now';
    return { summary, status: tracked.outcome ? 'evidence_ready' : 'incomplete', commitmentId: previousId, sources };
  }
  if (older && control && ['stopped','expired'].includes(older.value.status)) {
    return { summary: 'That commitment is no longer active', status: 'evidence_ready', commitmentId: previousId };
  }
  if (older && control && control !== 'retry') {
    const old = older.value;
    if (control === 'stop' || control === 'cancel') {
      if (!await update(owner, previousId!, older.raw, { ...old, status: 'stopped' })) return { summary: 'The commitment changed. Ask me to check it again', status: 'incomplete' };
      if (control === 'cancel' && action && ['draft', 'approved'].includes(action.status)) await ownerActions().cancel(owner, action.id).catch(() => undefined);
      return { summary: 'I’ll stop following up on that booking', status: 'evidence_ready', commitmentId: previousId };
    }
    return {
      summary: activeSummary(old, action),
      status: 'evidence_ready', commitmentId: previousId, sources: old.source ? [old.source] : [],
    };
  }
  if (control === 'retry' && older && action && ['draft', 'approved', 'executing', 'unknown', 'succeeded'].includes(action.status)) {
    return { summary: activeSummary(older.value, action), status: 'evidence_ready', commitmentId: previousId, actionIds: action.status === 'draft' ? [action.id] : [] };
  }
  const restarting = control === 'retry' && !!older && older.value.status === 'waiting';
  if (control === 'retry' && !restarting) return { summary: 'Start a fresh commitment and tell me the invite name', status: 'needs_input' };
  const label = restarting ? older.value.title : typeof args.eventName === 'string' ? args.eventName.trim() : '';
  const event = label.length <= 180 && label && redactCredentials(label) === label
    && (restarting || message.split(/\r?\n/).filter(line => !/^\s*>/.test(line)).join('\n').replace(/```[\s\S]*?```/g, ' ').toLowerCase().includes(label.toLowerCase()))
    ? describeOutsideEvent(`Invited to “${label}”`) : null;
  if (!event) return { summary: 'What’s the event called in your Gmail invite?', status: 'needs_input' };
  const prefs = await settings(owner);
  const zone = validTimeZone(prefs.timeZone) ? prefs.timeZone : 'Europe/London';
  if (typeof prefs.telegramChatId !== 'string' || typeof prefs.telegramUserId !== 'string') return { summary: 'Link your private Telegram chat to track a booking', status: 'needs_input' };
  const telegram = { chatId: prefs.telegramChatId, userId: prefs.telegramUserId };
  const now = Date.now();
  const reminderAt = restarting ? older.value.reminderAt : reminder(args, message, zone, now);
  if (typeof reminderAt === 'string') return { summary: reminderAt, status: 'needs_input' };
  const id = restarting ? previousId! : 'calendar-commitment:' + await actionHash(turn.id);
  const privacyRevision = restarting ? older.value.privacyRevision : await privacy(owner);
  const saved: Tracking = restarting ? older.value : { conversationId: turn.conversationId, originTurnId: turn.id, privacyRevision, title: label, telegram, reminderAt, expiresAt: now + 30 * DAY, status: 'waiting' };
  const fence = turnFenceGuard(owner, turn);
  await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE 1=1${fence.sql}`)
    .bind(id, owner, KIND, JSON.stringify(saved), now, now, ...fence.bindings).run();
  const row = await db().prepare('SELECT data FROM records WHERE id=? AND owner=? AND kind=?').bind(id, owner, KIND).first<{data: string}>();
  if (!row) throw new Error('The commitment could not be saved');
  const existing = JSON.parse(row.data) as Tracking;
  const answer = (summary: string, status: Result['status'], sources: EvidenceRef[] = [], actionIds: string[] = []): Result =>
    ({ summary, status, sources, actionIds, commitmentId: id });
  if (existing.actionId) {
    const prior = await ownerActions().get(owner, existing.actionId);
    return answer(activeSummary(existing, prior), 'evidence_ready', existing.source ? [existing.source] : [], prior.status === 'draft' ? [prior.id] : []);
  }
  if (!prefs.googleScopes?.includes(GMAIL_SCOPE) || !prefs.googleScopes?.includes(WRITE_SCOPE)) return answer('I saved it. Connect Gmail and Calendar before I check the invite', 'needs_input');
  const calendarIds = [...new Set(['primary', ...(await listSourceMetadata(owner)).filter(source => source.provider === 'calendar' && isSourceEligible(source)).map(source => String(source.selection?.calendarId || 'primary'))])];
  if (calendarIds.length > 6) return answer('I saved it. Select up to six calendars so I can check them all', 'needs_input');
  const found = await runCalendarEvidencePreflight({ owner, event, anchorDate: null, timeZone: zone, calendarIds, now, user: { title: null, location: null, slot: null } });
  if (found.kind === 'existing' && found.evidence && found.guard) {
    const { event: calendar, evidence } = found;
    if (evidence.start === calendar.start && evidence.end === calendar.end && evidence.title === calendar.title && (evidence.location || '') === calendar.location && evidence.allDay === calendar.allDay) {
      if (!await update(owner,id,row.data,{...existing,status:'verified',source:found.refs.find(ref=>ref.kind==='gmail'),outcome:{id:calendar.id,url:calendar.url}})) throw new Error('The commitment changed during verification');
      return answer('It’s already on your calendar', 'evidence_ready', found.refs);
    }
  }
  if (found.kind !== 'evidence' || !found.guard) {
    if (found.kind === 'ambiguous' || found.kind === 'pending_registration') return answer(found.question, 'needs_input', found.refs);
    return answer('I saved it, but couldn’t confirm one matching Gmail invite and calendar slot. Ask me to retry once you have the exact invite', 'needs_input');
  }
  if (found.draft.start <= now) return answer('I found the invite, but its start time has already passed', 'needs_input', found.refs);
  if (reminderAt && reminderAt >= found.draft.start) return answer('The reminder is after the event starts. Choose an earlier time', 'needs_input', found.refs);
  let busyGuard: typeof found.guard | undefined;
  const busy = await readCalendarBusy(owner, calendarIds, found.draft.start, found.draft.end, zone, { onConnectionGuard: guard => { busyGuard = guard; } });
  if (!busyGuard || !sameGuard(found.guard, busyGuard) || busy.status !== 'complete') return answer('I found the invite, but couldn’t verify your calendar just now', 'incomplete', found.refs);
  if (busy.busy.some(slot => slot.end > found.draft.start && slot.start < found.draft.end)) return answer('I found the invite, but your calendar is busy then', 'needs_input', found.refs);
  const payload = normalizeAction(toPayload(found.draft)) as CalendarAction;
  const source = found.refs.find(ref => ref.kind === 'gmail');
  if (!source) throw new Error('Missing Gmail evidence');
  const identity = await eventIdentity(owner, { ...payload, uid: found.evidence.uid, calendars: calendarIds });
  const peer = (await ownerActions().list(owner)).find(item => item.eventIdentity?.key === identity.key && ['draft','approved','executing','unknown','succeeded'].includes(item.status));
  if (peer && peer.inviteCommitment?.id !== id) return answer('A draft or booking for this invitation already exists. Check it before starting another', 'needs_input', found.refs);
  const draft = await ownerActions().create(owner, payload, {
    conversationId: turn.conversationId, turn, idempotencyKey: id, eventIdentity: identity,
    evidenceRefs: found.refs, lookupConnectionGuard: found.guard, sourceRevisions: [],
    memoryRevisions: [], wikiRevisions: [],
    ...(payload.allDay ? {} : { availabilityCheck: { calendars: calendarIds, start: found.draft.start, end: found.draft.end, checkedAt: now } }),
    inviteCommitment: { id, event, gmailId: source.id },
  });
  if (!await update(owner, id, row.data, { ...existing, title: payload.title, expiresAt: found.draft.start, status: 'draft', actionId: draft.id, actionHash: await actionHash(payload), source })) {
    throw new Error('The commitment changed before the draft was linked');
  }
  const followup = reminderAt ? ' I’ll follow up from ' + new Intl.DateTimeFormat('en-GB', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(reminderAt) + ' if it’s still pending' : '';
  return answer('Found the invite and saved the commitment. Your draft is ready.' + followup, 'approval_required', found.refs, [draft.id]);
}

/** Recheck the exact invitation under current authorization just before execution. */
export async function inviteCommitmentExecutionGuard(owner: string, action: ActionRecord) {
  const binding = action.inviteCommitment;
  if (!binding || action.payload.kind !== 'calendar') return null;
  const tracked = await current(owner, binding.id);
  if (!tracked || tracked.value.status !== 'draft' || tracked.value.expiresAt <= Date.now() || tracked.value.actionId !== action.id || tracked.value.actionHash !== await actionHash(action.payload)) return null;
  const payload = action.payload;
  const checked = await searchEventEvidence(owner, binding.event, { date: null, timeZone: payload.timeZone });
  if (checked.status !== 'searched' || !checked.guard || checked.cancelled || checked.conflicts || checked.pending.length || checked.messages.length !== 1) return null;
  const match = checked.messages[0];
  const start = payload.allDay ? match.date : match.start === null ? '' : new Date(match.start).toISOString();
  const end = payload.allDay ? match.end : match.end === null ? '' : new Date(match.end).toISOString();
  const endMatches = payload.allDay ? typeof end === 'number' && localDateTime(end, payload.timeZone).date === payload.end : end === payload.end;
  const stillTracked = await current(owner, binding.id);
  if (stillTracked?.value.status !== 'draft' || stillTracked.value.actionId !== action.id || stillTracked.value.actionHash !== tracked.value.actionHash || match.messageId !== binding.gmailId || match.title !== payload.title || start !== payload.start || !endMatches || match.allDay !== !!payload.allDay || (match.location || '') !== payload.location) return null;
  // The send claim rechecks authorization and exact tracking state in the same statement.
  return {
    sql: ` AND EXISTS (SELECT 1 FROM records tracked WHERE tracked.id=? AND tracked.owner=? AND tracked.kind=?
      AND json_extract(tracked.data,'$.actionId')=? AND json_extract(tracked.data,'$.actionHash')=?
      AND json_extract(tracked.data,'$.status')='draft' AND json_extract(tracked.data,'$.expiresAt')>?
      AND json_extract(tracked.data,'$.privacyRevision')=${currentPrivacyRevisionSql('tracked.owner')})`,
    bindings: [binding.id, owner, KIND, action.id, tracked.value.actionHash!, Date.now()],
  };
}

export async function checkCalendarCommitments(owner: string, now: number, zone: string, quietHours: QuietHours, send: (text: string, binding: TelegramBinding) => Promise<void>) {
  const rows = await db().prepare(`SELECT id FROM records item WHERE owner=? AND kind=?
    AND json_extract(item.data,'$.privacyRevision')=${currentPrivacyRevisionSql('item.owner')} AND (json_extract(data,'$.status') IN ('waiting','draft') OR json_extract(data,'$.verifiedNotice')='pending')
    AND (json_extract(data,'$.nextCheckAt') IS NULL OR json_extract(data,'$.nextCheckAt')<=?)
    ORDER BY COALESCE(json_extract(data,'$.nextCheckAt'),created_at) LIMIT 6`).bind(owner, KIND, now).all<{id: string}>();
  for (const {id} of rows.results ?? []) {
    const tracked = await current(owner, id);
    if (!tracked) continue;
    const old = tracked.value;
    if (old.status === 'verified') {
      if (!isQuietTime(now, zone, quietHours) && await update(owner, id, tracked.raw, { ...old, verifiedNotice: 'claimed' })) {
        try { await send(`Booked “${old.title}”`, old.telegram); } catch { /* An uncertain delivery is never repeated. */ }
      }
      continue;
    }
    let action = old.actionId ? await ownerActions().get(owner, old.actionId).catch(() => null) : null;
    if (action && (action.payload.kind !== 'calendar' || action.inviteCommitment?.id !== id || old.actionHash !== await actionHash(action.payload))) action = null;
    const next = { ...old, nextCheckAt: now + VERIFY_INTERVAL };
    const uncertain = action?.status === 'executing' || action?.status === 'unknown';
    if (uncertain && old.sharedOutcomeUntil !== undefined && now < old.sharedOutcomeUntil) {
      // The shared watch owns this approved action's readback and notice even after the event starts.
      await update(owner, id, tracked.raw, next);
      continue;
    }
    // Legacy approved invitations keep their existing recovery during rollout.
    let reconciled = false;
    if (old.sharedOutcomeUntil === undefined && (action?.status === 'unknown'
      || action?.status === 'executing' && now - (action.executionStartedAt ?? action.updatedAt) >= VERIFY_INTERVAL)) {
      try { action = await ownerActions().reconcile(owner, action.id); reconciled = action.status === 'succeeded'; } catch { /* Keep the unresolved status until the next check. */ }
    }
    if (action?.status === 'succeeded' && action.receipt?.verified && action.receipt.provider === 'calendar') {
      await update(owner, id, tracked.raw, { ...next, status: 'verified', nextCheckAt: now, ...(reconciled ? { verifiedNotice: 'pending' } : {}), outcome: { id: action.receipt.externalId, url: action.receipt.url } });
      continue;
    }
    const stopped = action?.status === 'cancelled' || action?.status === 'failed';
    if (stopped || now >= old.expiresAt) {
      await update(owner, id, tracked.raw, { ...next, status: stopped ? 'stopped' : 'expired' });
      continue;
    }
    const due = old.noticeAt === undefined ? old.reminderAt : old.noticeAt + DAY;
    if (!due || now < due || isQuietTime(now, zone, quietHours) || action?.status === 'executing') {
      await update(owner, id, tracked.raw, next);
      continue;
    }
    // Consume the notice slot before delivery. Ambiguous Telegram sends never repeat this slot.
    if (!await update(owner, id, tracked.raw, { ...next, noticeAt: now })) continue;
    const latest = await current(owner, id);
    const latestAction = old.actionId ? await ownerActions().get(owner, old.actionId).catch(() => null) : null;
    if (latest?.value.status === old.status && latest.value.noticeAt === now && (!latestAction || ['draft','approved','failed','unknown'].includes(latestAction.status))) {
      try { await send(activeSummary(old, latestAction), old.telegram); } catch { /* Keep reconciliation independent of delivery. */ }
    }
  }
}
