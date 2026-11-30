import { ownerActions } from './actions';
import { actionHash } from './actions-store';
import type { ActionRecord } from './action-types';
import { isQuietTime, type QuietHours } from './schedule-time';
import { db } from './store';
import { currentPrivacyRevisionSql } from './turn-guard';

const KIND = 'calendar-outcome-watch';
const INTERVAL = 15 * 60_000;
const LIFETIME = 7 * 86_400_000;
type Pair = { chatId: string; userId: string };
type Watch = {
  actionId: string; conversationId: string; payloadHash: string; telegram: Pair;
  nextCheckAt: number; expiresAt: number; privacyRevision: number; observedUncertain: boolean;
};
type Row = { id: string; data: string };

const watchId = (actionId: string) => 'calendar-outcome:' + actionId;
const pairMatches = (owner: string, pair: string) => `EXISTS (
  SELECT 1 FROM keys k WHERE k.key='settings:'||${owner}
    AND json_extract(k.value,'$.telegramChatId')=json_extract(${pair},'$.chatId')
    AND json_extract(k.value,'$.telegramUserId')=json_extract(${pair},'$.userId')
)`;
const isCurrent = `json_extract(w.data,'$.privacyRevision')=${currentPrivacyRevisionSql('w.owner')}
  AND ${pairMatches('w.owner', "json_extract(w.data,'$.telegram')")}
  AND EXISTS (SELECT 1 FROM records c WHERE c.owner=w.owner AND c.kind='conversation'
    AND c.id=json_extract(w.data,'$.conversationId'))`;

export async function armCalendarOutcomeWatch(owner: string, action: ActionRecord, telegram: Pair) {
  if (action.payload.kind !== 'calendar' || !action.conversationId) return false;
  const now = Date.now();
  const payloadHash = await actionHash(action.payload);
  const result = await db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,a.owner,?,json_set(?,'$.privacyRevision',${currentPrivacyRevisionSql('a.owner')}),?,?
    FROM records a WHERE a.owner=? AND a.kind='action' AND a.id=? AND json_extract(a.data,'$.revision')=?
      AND json_extract(a.data,'$.status') IN ('draft','approved')
      AND EXISTS (SELECT 1 FROM records c WHERE c.owner=a.owner AND c.kind='conversation'
        AND c.id=json_extract(a.data,'$.conversationId'))
      AND ${pairMatches('a.owner', '?')}
    ON CONFLICT(id) DO NOTHING`).bind(watchId(action.id), KIND, JSON.stringify({
    actionId: action.id, conversationId: action.conversationId, payloadHash, telegram,
    nextCheckAt: now + INTERVAL, expiresAt: now + LIFETIME, observedUncertain: false,
  }), now, now, owner, action.id, action.revision, JSON.stringify(telegram), JSON.stringify(telegram)).run();
  return !!result.meta.changes;
}

export async function stopCalendarOutcomeWatch(owner: string, actionId: string) {
  await db().prepare('DELETE FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, KIND, watchId(actionId)).run();
}

async function consume(owner: string, row: Row) {
  const result = await db().prepare(`DELETE FROM records AS w WHERE owner=? AND kind=? AND id=? AND data=? AND ${isCurrent}`)
    .bind(owner, KIND, row.id, row.data).run();
  return !!result.meta.changes;
}

async function checkWatch(owner: string, row: Row, now: number, quiet: boolean, send: (text: string, pair: Pair) => Promise<void>) {
  const watch = JSON.parse(row.data) as Watch;
  const actions = ownerActions();
  let action = await actions.get(owner, watch.actionId);
  if (action.payload.kind !== 'calendar' || action.conversationId !== watch.conversationId
    || await actionHash(action.payload) !== watch.payloadHash
    || ['draft','approved','cancelled','failed'].includes(action.status)) {
    await consume(owner, row);
    return;
  }
  const title = action.payload.title;
  const canReconcile = action.status === 'unknown'
    || action.status === 'executing' && now - (action.executionStartedAt ?? action.updatedAt) >= INTERVAL;
  const next = JSON.stringify({
    ...watch, nextCheckAt: now + INTERVAL, observedUncertain: watch.observedUncertain || canReconcile,
  } satisfies Watch);
  // Keep uncertainty before the provider read so a restart after reconciliation can still deliver the result.
  const claimed = await db().prepare(`UPDATE records AS w SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=?
    AND data=? AND ${isCurrent}`).bind(next, now, owner, KIND, row.id, row.data).run();
  if (!claimed.meta.changes) return;
  if (canReconcile) action = await actions.reconcile(owner, action.id);
  if (action.status !== 'succeeded' || action.receipt?.provider !== 'calendar' || !action.receipt.verified) return;
  const shouldNotify = watch.observedUncertain || canReconcile;
  if (quiet && shouldNotify) return;
  // Consume before Telegram delivery. An ambiguous send cannot result in duplicate confirmations.
  if (await consume(owner, { ...row, data: next }) && shouldNotify) {
    await send(`Booked “${title}”`, watch.telegram);
  }
}

export async function checkCalendarOutcomeWatches(owner: string, now: number, zone: string, hours: QuietHours, send: (text: string, pair: Pair) => Promise<void>) {
  const rows = await db().prepare(`SELECT id,data FROM records w WHERE owner=? AND kind=? AND
    json_extract(data,'$.nextCheckAt')<=? AND json_extract(data,'$.expiresAt')>? AND ${isCurrent}
    ORDER BY json_extract(data,'$.nextCheckAt') LIMIT 4`).bind(owner, KIND, now, now).all<Row>();
  const quiet = isQuietTime(now, zone, hours);
  for (const row of rows.results ?? []) {
    try { await checkWatch(owner, row, now, quiet, send); }
    catch { /* The action remains available for read-only reconciliation. Other watches can still run. */ }
  }
  await db().prepare(`DELETE FROM records WHERE owner=? AND kind=? AND id IN (
    SELECT id FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.expiresAt')<=? LIMIT 16
  )`).bind(owner, KIND, owner, KIND, now).run();
}
