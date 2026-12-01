import { redactCredentials } from '../credential-guard.ts';
import { db, runtime, settings } from '../store.ts';
import { currentPrivacyRevisionSql, TURN_KIND } from '../turn-guard.ts';
import { TERMINAL } from './contracts.ts';
import { COMPUTER_CHAT_DISPATCH, type TelegramComputerOrigin } from './chat.ts';
import { computerApi, computerConfig } from './site-api.ts';
import type { JobView } from './wire.ts';

const DELIVERY_WINDOW_MS = 30 * 60_000;
type Dispatch = { telegram: TelegramComputerOrigin; jobId: string; startUrl: string };
type Pending = { id: string; data: string; updated_at: number };
type Delivery = (text: string, pair: Pick<TelegramComputerOrigin, 'chatId' | 'userId'>) => Promise<void>;

// Deliver only a receipt whose acknowledgement was sent, and whose original turn remains disclosable.
const eligible = `
  AND CASE WHEN json_valid(d.data) THEN json_extract(d.data,'$.delivery')='pending' END
  AND EXISTS (
    SELECT 1 FROM records r
    JOIN records c ON c.owner=r.owner AND c.kind='conversation' AND c.id=json_extract(r.data,'$.conversationId')
    JOIN records a ON a.owner=r.owner AND a.kind='message' AND a.id=json_extract(r.data,'$.messageId')
    JOIN records u ON u.owner=r.owner AND u.kind='message' AND u.id=json_extract(r.data,'$.userMessageId')
    JOIN telegram_updates update_receipt ON update_receipt.id=json_extract(d.data,'$.telegram.updateId')
    WHERE r.owner=d.owner AND r.kind='${TURN_KIND}' AND r.id=json_extract(d.data,'$.turnId')
      AND json_extract(r.data,'$.channel')='telegram' AND json_extract(r.data,'$.status')='succeeded'
      AND json_extract(r.data,'$.privacyRevision')=${currentPrivacyRevisionSql('r.owner')}
      AND json_extract(a.data,'$.content.computerJobId')=json_extract(d.data,'$.jobId')
      AND update_receipt.status='done'
  )`;

function resultText(job: JobView, dispatch: Dispatch): string {
  if (job.status === 'cancelled') return `ok, I stopped checking ${job.site}`;
  if (job.status === 'timed_out') return `I ran out of time checking ${job.site}`;
  if (job.status === 'blocked') return `I couldn’t get past a page restriction on ${job.site}`;
  const summary = job.status === 'done' && typeof job.result?.summary === 'string'
    ? redactCredentials(job.result.summary)
      .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi, '$1')
      .replace(/(?:https?:\/\/|www\.)\S+/gi, '')
      .replace(/(?:^|[\s([{])(?:sources?|citations?|references?|links?|urls?)\s*:\s*[\])}\s]*$/i, '')
      .replace(/\s+/g, ' ').trim().replace(/\.$/, '')
    : '';
  if (!summary) return `I couldn’t get an answer from ${job.site}`;
  return dispatch.telegram.includeSource ? `${summary}\n\nPage requested: ${dispatch.startUrl}` : summary;
}

/** The signed scheduler can start this worker with no browser or Telegram UI open. */
export async function deliverComputerReadResults(owner: string, now: number, deliver: Delivery, jobId?: string) {
  if (!computerConfig(runtime())) return;
  const prefs = await settings(owner);
  if (!prefs.telegramChatId || !prefs.telegramUserId) return;
  const { results = [] } = await db().prepare(`SELECT d.id,d.data,d.updated_at FROM records d
    WHERE d.owner=? AND d.kind=? AND d.created_at>? ${eligible}
      AND json_extract(d.data,'$.telegram.chatId')=? AND json_extract(d.data,'$.telegram.userId')=?
      AND (? IS NULL OR json_extract(d.data,'$.jobId')=?)
    ORDER BY d.updated_at,d.id LIMIT 3`).bind(owner, COMPUTER_CHAT_DISPATCH, now - DELIVERY_WINDOW_MS,
    prefs.telegramChatId, prefs.telegramUserId, jobId ?? null, jobId ?? null).all<Pending>();
  const api = computerApi(runtime(), { timeoutMs: 2500 });
  await Promise.all(results.map(async row => {
    const dispatch = JSON.parse(row.data) as Dispatch;
    const binding = { chatId: dispatch.telegram.chatId, userId: dispatch.telegram.userId };
    let job: JobView | null = null;
    try { job = await api.get(owner, dispatch.jobId); } catch { /* A later tick can retry a status read. */ }
    if (job?.id !== dispatch.jobId || job?.kind !== 'general' || !TERMINAL.includes(job.status)) {
      // Rotate slow jobs so later completed jobs still get a turn.
      await db().prepare('UPDATE records SET updated_at=? WHERE owner=? AND kind=? AND id=? AND updated_at=?')
        .bind(now, owner, COMPUTER_CHAT_DISPATCH, row.id, row.updated_at).run();
      return;
    }
    const text = resultText(job, dispatch);
    const claim = await db().prepare(`UPDATE records AS d SET data=json_set(data,'$.delivery','sending'),updated_at=?
      WHERE d.id=? AND d.owner=? AND d.kind=? ${eligible}`)
      .bind(now, row.id, owner, COMPUTER_CHAT_DISPATCH).run();
    if (!claim.meta.changes) return;
    let state = 'sent';
    try { await deliver(text, binding); }
    catch { state = 'unconfirmed'; } // Acceptance may have occurred. Never resend the notice.
    await db().prepare(`UPDATE records SET data=json_set(data,'$.delivery',?),updated_at=? WHERE id=? AND owner=? AND kind=?`)
      .bind(state, Date.now(), row.id, owner, COMPUTER_CHAT_DISPATCH).run();
  }));
}
