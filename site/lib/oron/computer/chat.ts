import { parseShoppingRequest, type ShopMerchant } from '../shopping.ts';
import { db, get } from '../store.ts';
import { turnFenceGuard, type TurnFence } from '../turn-guard.ts';
import { turnFingerprint } from '../turns.ts';
import { ComputerError, DEFAULT_LIMITS } from './contracts.ts';
import { linkProblem, validateJobInput } from './policy.ts';
import { computerApi, computerConfig, discoveryInstruction, stripCloudComputerPhrase, type ComputerEnv } from './site-api.ts';

export type ComputerReadTask = { siteName: string; instruction: string; startUrl: string; kind: 'general' | 'shopping_discovery' };

export type TelegramComputerOrigin = {
  updateId: number; chatId: string; userId: string; includeSource: boolean;
};
export const COMPUTER_CHAT_DISPATCH = 'computer-chat-dispatch';

function explicitPublicRead(message: string): ComputerReadTask | null {
  const direct = /^(?:please )?use (?:the )?cloud (?:computer|browser) to (read|inspect|summari[sz]e) ([^\n]+)$/i.exec(message.trim());
  if (direct) {
    const body = direct[2];
    const links = [...body.matchAll(/https?:\/\/[^\s<>"'\x60]+/gi)];
    if (links.length !== 1) return null;
    const link = links[0];
    const raw = link[0], offset = link.index ?? 0, end = offset + raw.length;
    const before = body[offset - 1], after = body[end];
    const delimited = before === '<' && after === '>' || ['"', "'", '`'].includes(before) && before === after;
    // A bare link in a sentence can be followed by prose punctuation. Explicit delimiters preserve the literal URL.
    const address = delimited ? raw : raw.replace(/[.,;:!?]+$/, '');
    try {
      const url = new URL(address);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
      const instruction = address === raw ? body : `${body.slice(0, offset)}<${address}>${raw.slice(address.length)}${body.slice(end)}`;
      return { siteName: url.hostname, instruction: `${direct[1]} ${instruction}`, startUrl: url.href, kind: 'general' };
    } catch { return null; }
  }
  return null;
}

export function telegramComputerReadTask(message: string): ComputerReadTask | null {
  const task = explicitPublicRead(message);
  if (!task) return null;
  // Reject sensitive or unsafe task data before it can cross to the remote executor.
  try {
    const job = validateJobInput({ instruction: task.instruction, startUrl: task.startUrl, kind: task.kind },
      { limits: DEFAULT_LIMITS, hosts: [task.siteName] });
    return linkProblem(task.startUrl, job) ? null : task;
  } catch { return null; }
}

export function computerReadTask(message: string, testShop: ShopMerchant): ComputerReadTask | null {
  const direct = explicitPublicRead(message);
  if (direct || /^(?:please )?use (?:the )?cloud (?:computer|browser) to (?:read|inspect|summari[sz]e) /i.test(message.trim())) return direct;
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
export async function startComputerRead(owner: string, turn: TurnFence, task: ComputerReadTask, env: ComputerEnv, telegram?: TelegramComputerOrigin) {
  if (!computerConfig(env)) throw new ComputerError(503, 'Computer use is switched off.', 'disabled');
  const key = 'computer_' + await turnFingerprint(turn.id);
  const kind = COMPUTER_CHAT_DISPATCH;
  const guard = turnFenceGuard(owner, turn);
  const now = Date.now();
  const scope = { conversationId: turn.conversationId, ...(telegram ? { turnId: turn.id, telegram, startUrl: task.startUrl } : {}) };
  const claimed = await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,?,?,?,? WHERE 1=1${guard.sql}`)
    .bind(key, owner, kind, JSON.stringify({ ...scope, state: 'starting' }), now, now, ...guard.bindings).run();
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
    .bind(JSON.stringify({ ...scope, state: 'started', jobId: job.id, ...(telegram ? { delivery: 'pending' } : {}) }), Date.now(), key, owner, kind).run();
  return job.id;
}
