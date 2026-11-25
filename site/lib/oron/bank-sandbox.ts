import { readBounded } from './public-page-watch';
import { HttpError } from './auth';
import { db, keyGet, runtime, seal, unseal } from './store';

type BankState = {
  stage: 'opening' | 'pending' | 'exchanging' | 'exchange_unknown' | 'restart_required' | 'reauth_required' | 'connected' | 'disconnecting';
  operationId?: string;
  linkSessionId?: string;
  token?: string;
  url?: string;
  expiresAt?: number;
};
type Row = { raw: string; state: BankState };
type Account = { name?: string; type?: string; balances?: { current?: number | null; iso_currency_code?: string | null; last_updated_datetime?: string | null } };
type Transaction = { date: string; name: string; amount: number; iso_currency_code?: string | null; pending: boolean; personal_finance_category?: { primary?: string } | null };
type BankEnvironment = { PLAID_SANDBOX_CLIENT_ID?: string; PLAID_SANDBOX_SECRET?: string };

const key = (owner: string) => 'bank-sandbox:' + owner;
const binding = (owner: string) => 'bank-sandbox/v1/' + owner;
const environment = () => runtime() as ReturnType<typeof runtime> & BankEnvironment;

async function read(owner: string): Promise<Row | null> {
  const raw = await keyGet(key(owner));
  return raw ? { raw, state: JSON.parse(await unseal(raw, binding(owner))) as BankState } : null;
}

async function transition(owner: string, before: Row | null, state: BankState | null): Promise<Row | null> {
  const raw = state && await seal(JSON.stringify(state), binding(owner));
  const at = Date.now();
  const result = before
    ? raw ? await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(raw,at,key(owner),before.raw).run()
      : await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind(key(owner),before.raw).run()
    : await db().prepare('INSERT OR IGNORE INTO keys(key,value,updated_at) VALUES(?,?,?)').bind(key(owner),raw,at).run();
  if (!result.meta.changes) throw new HttpError(409, 'Your test-bank connection changed. Refresh its status.');
  return raw && state ? { raw, state } : null;
}

class PlaidFailure extends HttpError {
  readonly providerCode: string;
  readonly providerStatus: number;
  constructor(providerCode: string, providerStatus: number) {
    super(502, 'Plaid Sandbox could not complete this request.');
    this.providerCode = providerCode;
    this.providerStatus = providerStatus;
  }
}

async function plaid<T>(path: string, data: Record<string, unknown>): Promise<T> {
  const { PLAID_SANDBOX_CLIENT_ID: client, PLAID_SANDBOX_SECRET: secret } = environment();
  if (!client || !secret) throw new HttpError(503, 'The test bank needs Plaid Sandbox credentials in server settings.');
  const response = await fetch('https://sandbox.plaid.com' + path, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json', 'PLAID-CLIENT-ID': client, 'PLAID-SECRET': secret, 'Plaid-Version': '2020-09-14' },
    body: JSON.stringify(data),
  }).catch(() => { throw new HttpError(502, 'Plaid Sandbox did not return a response.'); });
  let payload: unknown;
  try { payload = JSON.parse(await readBounded(response, 1024 * 1024)); }
  catch { throw new HttpError(502, 'Plaid Sandbox returned an unreadable response.'); }
  if (!response.ok) {
    // A remove may have succeeded even if its first acknowledgement was lost.
    if (path === '/item/remove' && response.status === 400 && payload && typeof payload === 'object' && 'error_code' in payload && payload.error_code === 'ITEM_NOT_FOUND') return {} as T;
    const code = payload && typeof payload === 'object' && 'error_code' in payload && typeof payload.error_code === 'string' ? payload.error_code : '';
    throw new PlaidFailure(code, response.status);
  }
  return payload as T;
}

function uncertain(row: Row) {
  return row.state.stage === 'exchange_unknown' || (row.state.stage === 'exchanging' && (row.state.expiresAt ?? 0) <= Date.now());
}

async function abandonId(row: Row) {
  if (row.state.operationId) return row.state.operationId;
  // Older interrupted exchanges have no operation ID. Bind their review to the exact ciphertext.
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(row.raw));
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2,'0')).join('');
}

export async function bankSandboxStatus(owner: string) {
  const row = await read(owner);
  return { configured: !!(environment().PLAID_SANDBOX_CLIENT_ID && environment().PLAID_SANDBOX_SECRET),
    stage: row && uncertain(row) ? 'exchange_unknown' as const : row?.state.stage ?? 'disconnected',
    abandonId: row && uncertain(row) ? await abandonId(row) : undefined,
    reference: row && uncertain(row) ? row.state.linkSessionId : undefined,
    link: row?.state.stage === 'pending' && (row.state.expiresAt ?? 0) > Date.now() ? row.state.url : undefined };
}

export async function startSandboxBank(owner: string) {
  const previous = await read(owner);
  if (previous?.state.stage === 'pending' && (previous.state.expiresAt ?? 0) > Date.now()) return bankSandboxStatus(owner);
  if (previous && previous.state.stage !== 'restart_required' && !(['pending','opening'].includes(previous.state.stage) && (previous.state.expiresAt ?? Infinity) <= Date.now())) {
    throw new HttpError(409, 'Check the existing test-bank connection before starting another.');
  }
  const claim = await transition(owner, previous, { stage: 'opening', expiresAt: Date.now() + 60000 });
  try {
    const ownerBytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(binding(owner)));
    const userId = Array.from(new Uint8Array(ownerBytes), b => b.toString(16).padStart(2,'0')).join('');
    const result = await plaid<{link_token: string; hosted_link_url: string; expiration: string}>('/link/token/create', {
      client_name: 'Oron', country_codes: ['GB'], language: 'en', products: ['transactions'],
      user: { client_user_id: userId }, hosted_link: { url_lifetime_seconds: 1800 },
    });
    const url = new URL(result.hosted_link_url);
    const expiresAt = Date.parse(result.expiration);
    if (url.origin !== 'https://secure.plaid.com' || url.username || url.password || !result.link_token?.startsWith('link-sandbox-') || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      throw new HttpError(502, 'Plaid Sandbox returned an invalid connection link.');
    }
    await transition(owner, claim, { stage: 'pending', token: result.link_token, url: url.href, expiresAt });
    return bankSandboxStatus(owner);
  } catch (error) {
    if (claim) await transition(owner, claim, null);
    throw error;
  }
}

export async function finishSandboxBank(owner: string) {
  const row = await read(owner);
  if (row && (row.state.stage === 'connected' || row.state.stage === 'exchanging' || uncertain(row))) return bankSandboxStatus(owner);
  if (row?.state.stage !== 'pending' || !row.state.token) throw new HttpError(409, 'Start a test-bank connection first.');
  const result = await plaid<{link_sessions?: {link_session_id?: string; results?: {item_add_results?: {public_token: string}[]}}[]}>('/link/token/get', { link_token: row.state.token });
  const tokens = new Set((result.link_sessions ?? []).flatMap(session => (session.results?.item_add_results ?? []).map(item => item.public_token)));
  if (tokens.size !== 1 || ![...tokens][0]?.startsWith('public-sandbox-')) throw new HttpError(409, 'Complete one account link on Plaid, then check again.');
  const token = [...tokens][0];
  const session = result.link_sessions?.find(value => value.results?.item_add_results?.some(item => item.public_token === token));
  const exchange: BankState = {stage:'exchanging', operationId:crypto.randomUUID(), expiresAt:Date.now()+60_000,
    linkSessionId: typeof session?.link_session_id === 'string' ? session.link_session_id.slice(0,128) : undefined};
  const claim = await transition(owner, row, exchange);
  let exchanged: {access_token: string};
  try {
    exchanged = await plaid('/item/public_token/exchange', {public_token: token});
    if (!exchanged?.access_token?.startsWith('access-sandbox-')) throw new HttpError(502,'Plaid Sandbox returned an incomplete exchange.');
  } catch (reason) {
    if (reason instanceof HttpError && reason.status === 503) {
      await transition(owner, claim, row.state);
      throw reason;
    }
    const refused = reason instanceof PlaidFailure && reason.providerStatus === 400 && reason.providerCode === 'INVALID_PUBLIC_TOKEN';
    await transition(owner, claim, {...exchange, stage:refused?'restart_required':'exchange_unknown'});
    throw new HttpError(refused?409:502,refused?'Plaid rejected the one-use token. Start a fresh test connection.':'Plaid did not confirm the exchange. Review the unresolved setup before starting again.');
  }
  await transition(owner, claim, { stage: 'connected', token: exchanged.access_token });
  return bankSandboxStatus(owner);
}

export async function sandboxBankOverview(owner: string, now = Date.now()) {
  const row = await read(owner);
  if (row?.state.stage !== 'connected' || !row.state.token) throw new HttpError(409, 'Connect a test bank first.');
  const end = new Date(now).toISOString().slice(0,10);
  const start = new Date(now - 29 * 86400000).toISOString().slice(0,10);
  let data: {accounts: Account[]; transactions: Transaction[]; total_transactions: number};
  try {
    data = await plaid('/transactions/get', {access_token:row.state.token, start_date:start, end_date:end, options:{count:100,offset:0}});
  } catch (reason) {
    if (!(reason instanceof PlaidFailure)) throw reason;
    if (['ITEM_NOT_FOUND','ITEM_CONCURRENTLY_DELETED'].includes(reason.providerCode)) {
      await transition(owner,row,null);
      throw new HttpError(409,'Plaid reports this test connection was removed. Connect a test bank again.');
    }
    if (['ITEM_LOGIN_REQUIRED','ACCESS_NOT_GRANTED','USER_PERMISSION_REVOKED'].includes(reason.providerCode)) {
      await transition(owner,row,{...row.state,stage:'reauth_required'});
      throw new HttpError(409,'Plaid requires renewed permission. Remove the old test connection, then link again.');
    }
    if (reason.providerCode === 'PRODUCT_NOT_READY') throw new HttpError(503,'Plaid is preparing this transaction history. Try reading again shortly.');
    throw reason;
  }
  if (await keyGet(key(owner)) !== row.raw) throw new HttpError(409, 'This test-bank connection changed during the read.');
  if (!data || !Array.isArray(data.accounts) || !Array.isArray(data.transactions) || !Number.isSafeInteger(data.total_transactions) || data.total_transactions < data.transactions.length
    || data.accounts.some(a => !a || (a.balances?.current != null && !Number.isFinite(a.balances.current)))
    || data.transactions.some(t => !t || typeof t.name !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(t.date) || !Number.isFinite(t.amount) || typeof t.pending !== 'boolean')) {
    throw new HttpError(502, 'Plaid returned an incomplete account response.');
  }
  return { source: 'Plaid Sandbox', checkedAt: now, start, end, total: data.total_transactions,
    accounts: data.accounts.map(a => ({ name: a.name || 'Account', balanceKind: ['credit','loan'].includes(a.type || '') ? 'Debt account balance' : 'Account balance', balance: a.balances?.current ?? null, currency: a.balances?.iso_currency_code ?? null, asOf: a.balances?.last_updated_datetime ?? null })),
    transactions: data.transactions.slice(0,100).map(t => ({ name: t.name, date: t.date, amount: t.amount, currency: t.iso_currency_code ?? null, pending: t.pending, category: t.personal_finance_category?.primary ?? null })) };
}

export async function abandonSandboxExchange(owner: string, body: unknown) {
  const row = await read(owner);
  if (!row || !uncertain(row) || !body || typeof body !== 'object' || !('abandonId' in body) || body.abandonId !== await abandonId(row)) {
    throw new HttpError(409,'Refresh and review this unresolved exchange before abandoning it.');
  }
  await transition(owner,row,null);
  return bankSandboxStatus(owner);
}

export async function disconnectSandboxBank(owner: string) {
  const row = await read(owner);
  if (!row) return bankSandboxStatus(owner);
  if (['pending','restart_required'].includes(row.state.stage)) { await transition(owner,row,null); return bankSandboxStatus(owner); }
  if (!row.state.token || !['connected','reauth_required','disconnecting'].includes(row.state.stage)) throw new HttpError(409, 'The connection is being established. Check its status before disconnecting.');
  const claim = row.state.stage === 'disconnecting' ? row : await transition(owner,row,{ ...row.state, stage:'disconnecting' });
  await plaid('/item/remove', { access_token: row.state.token });
  await transition(owner,claim,null);
  return bankSandboxStatus(owner);
}
