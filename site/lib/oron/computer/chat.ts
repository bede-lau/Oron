import { parseShoppingRequest, type ShopMerchant } from '../shopping.ts';
import { db, get } from '../store.ts';
import { turnFenceGuard, type TurnFence } from '../turn-guard.ts';
import { turnFingerprint } from '../turns.ts';
import { ComputerError } from './contracts.ts';
import { computerApi, computerConfig, discoveryInstruction, stripCloudComputerPhrase, type ComputerEnv } from './site-api.ts';

export type ComputerReadTask = { siteName: string; instruction: string; startUrl: string; kind: 'general' | 'shopping_discovery' };

export function computerReadTask(message: string, testShop: ShopMerchant): ComputerReadTask | null {
  const direct = /^use (?:the )?cloud (?:computer|browser) to (read|inspect|summari[sz]e) ([^\n]+)$/i.exec(message.trim());
  if (direct) {
    const urls = direct[2]?.match(/https?:\/\/[^\s<>"'\x60]+/gi) ?? [];
    if (urls.length !== 1) return null;
    try {
      const url = new URL(urls[0] ?? '');
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
      return { siteName: url.hostname, instruction: `${direct[1]} ${direct[2]}`, startUrl: url.href, kind: 'general' };
    } catch { return null; }
  }
  const wanted = parseShoppingRequest(stripCloudComputerPhrase(message), [testShop]);
  const merchant = wanted && !wanted.storesDefaulted && wanted.merchants.length === 1 ? wanted.merchants[0] : null;
  if (!wanted || !merchant?.searchUrl) return null;
  return {
    siteName: merchant.name, kind: 'shopping_discovery',
    instruction: discoveryInstruction(wanted.query),
    startUrl: merchant.searchUrl.replace('{query}', encodeURIComponent(wanted.query)),
  };
}

/** Reserve dispatch durably before crossing the service boundary. A lost response cannot dispatch twice. */
export async function startComputerRead(owner: string, turn: TurnFence, task: ComputerReadTask, env: ComputerEnv) {
  if (!computerConfig(env)) throw new ComputerError(503, 'Computer use is switched off.', 'disabled');
  const key = 'computer_' + await turnFingerprint(turn.id);
  const kind = 'computer-chat-dispatch';
  const guard = turnFenceGuard(owner, turn);
  const now = Date.now();
  const claimed = await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,?,?,?,? WHERE 1=1${guard.sql}`)
    .bind(key, owner, kind, JSON.stringify({ state: 'starting', conversationId: turn.conversationId }), now, now, ...guard.bindings).run();
  if (!claimed.meta.changes) {
    const record = await get(owner, kind, key);
    if (typeof record?.jobId === 'string') return record.jobId;
    if (record) throw new ComputerError(409, 'That browser job may already have started. Check Shopping for its status.', 'start_unknown');
    throw new ComputerError(409, 'The conversation changed before the browser job could start.', 'stale_turn');
  }
  const job = await computerApi(env).start(owner, { kind: task.kind, startUrl: task.startUrl, instruction: task.instruction, key });
  if (!/^cj_[A-Za-z0-9]{1,80}$/.test(job?.id ?? '')) {
    throw new ComputerError(502, 'The browser job may have started, but its status could not be confirmed. Check Shopping.', 'start_unknown');
  }
  // A successful response can be recovered by a retry even if the final chat reply was not saved.
  await db().prepare('UPDATE records SET data=?,updated_at=? WHERE id=? AND owner=? AND kind=?')
    .bind(JSON.stringify({ state: 'started', conversationId: turn.conversationId, jobId: job.id }), Date.now(), key, owner, kind).run();
  return job.id;
}
