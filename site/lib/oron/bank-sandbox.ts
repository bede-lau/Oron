import {readBankPages,sourceFreshness,recurringBankCandidates,type BankPage} from './bank-recurring';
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
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json', 'PLAID-CLIENT-ID': client, 'PLAID-SECRET': secret, 'Plaid-Version': '2020-09-14' },
    body: JSON.stringify(data),
  }).catch(() => { throw new HttpError(502, 'Plaid Sandbox did not return a response.'); });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new HttpError(502, 'Plaid Sandbox returned an unexpected redirect.');
  }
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

const reminderTitle='Review a possible recurring expense';
async function digestId(input:string) {
  const hashed=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input));
  return Array.from(new Uint8Array(hashed),n=>n.toString(16).padStart(2,'0')).join('');
}
const recoverableRead=(reason:unknown)=>reason instanceof PlaidFailure?reason.providerStatus>=500||reason.providerStatus===429:reason instanceof HttpError&&reason.status===502;

export async function sandboxBankOverview(owner: string, now = Date.now(), reviewRecurring=false) {
  const row=await read(owner);
  if(row?.state.stage!=='connected'||!row.state.token)throw new HttpError(409,'Connect a test bank first.');
  const end=new Date(now).toISOString().slice(0,10);
  const start=new Date(now-(reviewRecurring?89:29)*86_400_000).toISOString().slice(0,10);
  const guard=async()=>{if(await keyGet(key(owner))!==row.raw)throw new HttpError(409,'This test-bank connection changed during the read.');};
  let data:Awaited<ReturnType<typeof readBankPages>>;
  let freshness=sourceFreshness(null,now);
  try {
    if(reviewRecurring){
      const item=await plaid<{status?:{transactions?:{last_successful_update?:string}}}>('/item/get',{access_token:row.state.token});
      freshness=sourceFreshness(item.status?.transactions?.last_successful_update,now);
    }
    data=await readBankPages(async(offset,count)=>{
      await guard();
      return plaid<BankPage>('/transactions/get',{access_token:row.state.token,start_date:start,end_date:end,options:{count,offset}});
    },start,end,recoverableRead);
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
  await guard();
  const complete=!data.gaps.length;
  const possible=reviewRecurring&&complete&&freshness.state==='recent'?recurringBankCandidates(data.rows,data.accounts,end):[];
  const session=await abandonId(row);
  const candidates=await Promise.all(possible.map(async({identity,...candidate})=>{
    const fingerprint=await digestId(session+'|'+identity+'|'+candidate.evidence.at(-1)?.date);
    const reviewToken=await seal(JSON.stringify({session,id:fingerprint,expires:now+15*60_000}),binding(owner)+'/recurring');
    return {...candidate,reviewToken};
  }));
  await guard();
  return {source:'Plaid Sandbox',checkedAt:now,start,end,total:data.total,pages:data.pages,complete,gaps:data.gaps,reviewRecurring,freshness,candidates,
    accounts:data.accounts.map(a=>({name:a.name||'Account',balanceKind:['credit','loan'].includes(a.type||'')?'Debt account balance':'Account balance',balance:a.balances?.current??null,currency:a.balances?.iso_currency_code??null,asOf:sourceFreshness(a.balances?.last_updated_datetime,now).asOf})),
    transactions:data.rows.map(t=>({name:t.name,date:t.date,amount:t.amount,currency:t.iso_currency_code??null,pending:t.pending,category:t.personal_finance_category?.primary??null}))};
}

export async function createBankReviewReminder(owner:string,body:unknown,now=Date.now()) {
  if(!body||typeof body!=='object'||!('reviewToken' in body)||typeof body.reviewToken!=='string'||body.reviewToken.length>4000||
      !('confirmed' in body)||body.confirmed!==true||!('dueAt' in body)||typeof body.dueAt!=='number'||!Number.isSafeInteger(body.dueAt)||body.dueAt<=now||body.dueAt>now+366*86_400_000)
    throw new HttpError(400,'Review the candidate and choose a future reminder time within one year.');
  const row=await read(owner);
  if(row?.state.stage!=='connected')throw new HttpError(409,'The test-bank connection has changed.');
  let approval:{session:string;id:string;expires:number};
  try { approval=JSON.parse(await unseal(body.reviewToken,binding(owner)+'/recurring')); }
  catch { throw new HttpError(409,'This recurring-expense review is unavailable.'); }
  if(!approval || approval.session!==await abandonId(row)||!Number.isSafeInteger(approval.expires)||approval.expires<=now||!/^[a-f0-9]{64}$/.test(approval.id)) throw new HttpError(409,'Read and review the current test-bank evidence again.');
  const id='bank-reminder-'+approval.id;
  const reminder={title:reminderTitle,detail:'',dueAt:body.dueAt,kind:'decision',sourceUrl:null,sourceId:null,observedHash:null,intervalMinutes:360,lastCheckedAt:null,status:'active',createdBy:'owner'};
  // A consumed approval must not restore a reminder the owner subsequently removed.
  // The short-lived receipt contains only a digest and its expiry.
  const prefix='bank-review-used:'+await digestId(owner)+':';
  const receipt=prefix+approval.id;
  await db().batch([
    db().prepare("DELETE FROM keys WHERE key GLOB ? AND updated_at<=?").bind(prefix+'*',now),
    db().prepare("INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,'followup',?,?,? WHERE EXISTS(SELECT 1 FROM keys WHERE key=? AND value=?) AND NOT EXISTS(SELECT 1 FROM keys WHERE key=?)").bind(id,owner,JSON.stringify(reminder),now,now,key(owner),row.raw,receipt),
    db().prepare("INSERT INTO keys(key,value,updated_at) SELECT ?,'used',? WHERE EXISTS(SELECT 1 FROM records WHERE id=? AND owner=? AND kind='followup') AND EXISTS(SELECT 1 FROM keys WHERE key=? AND value=?) ON CONFLICT(key) DO UPDATE SET updated_at=MAX(keys.updated_at,excluded.updated_at)").bind(receipt,approval.expires,id,owner,key(owner),row.raw),
  ]);
  const saved=await db().prepare("SELECT data FROM records WHERE id=? AND owner=? AND kind='followup' AND EXISTS(SELECT 1 FROM keys WHERE key=? AND value=?)").bind(id,owner,key(owner),row.raw).first<{data:string}>();
  const existing=saved?JSON.parse(saved.data):null;
  if(!existing||existing.status!=='active'||existing.dueAt!==body.dueAt)throw new HttpError(409,'The reminder or connection changed. An old review cannot replace it.');
  return {id,title:reminderTitle,dueAt:body.dueAt};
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
  await db().prepare('DELETE FROM keys WHERE key GLOB ? AND NOT EXISTS(SELECT 1 FROM keys WHERE key=?)').bind('bank-review-used:'+await digestId(owner)+':*',key(owner)).run();
  return bankSandboxStatus(owner);
}
