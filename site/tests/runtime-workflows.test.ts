import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';

const runtimeEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronTestEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { url: 'data:text/javascript,export const env=globalThis.__oronTestEnv', shortCircuit: true };
    }
    if (specifier === './agent' && context.parentURL?.endsWith('/lib/oron/scheduling.ts')) {
      return { url: 'data:text/javascript,export const ask=async(...args)=>globalThis.__oronTestCommit(args,await globalThis.__oronTestAsk(...args))', shortCircuit: true };
    }
    if (specifier === '@/app/chatgpt-auth') {
      return { url: 'data:text/javascript,export const getChatGPTUser=async()=>null', shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const path = `../${specifier.slice(2)}${specifier.endsWith('.ts') ? '' : '.ts'}`;
      return { url: new URL(path, import.meta.url).href, shortCircuit: true };
    }
    if (specifier.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

type SqlValue = string | number | null | Uint8Array;
class D1Statement {
  database: DatabaseSync;
  sql: string;
  values: SqlValue[];
  constructor(database: DatabaseSync, sql: string, values: SqlValue[] = []) { this.database = database; this.sql = sql; this.values = values; }
  bind(...values: SqlValue[]) { return new D1Statement(this.database, this.sql, values); }
  async first<T>() { return (this.database.prepare(this.sql).get(...this.values) as T | undefined) || null; }
  async all<T>() { return { results: this.database.prepare(this.sql).all(...this.values) as T[] }; }
  async run() {
    const result = this.database.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(result.changes) } };
  }
}
class D1Fixture {
  sqlite = new DatabaseSync(':memory:');
  constructor() {
    this.sqlite.exec(`
      CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT NOT NULL, payload TEXT, reply TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
      CREATE INDEX records_owner_kind ON records(owner,kind,updated_at);
    `);
  }
  prepare(sql: string) { return new D1Statement(this.sqlite, sql); }
  async batch(statements: D1Statement[]) {
    this.sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  close() { this.sqlite.close(); }
}

const telegramCalls: { method: string; payload: Record<string, unknown> }[] = [];
let telegramMode: 'success' | 'reject' | 'network' | 'unauthorized' | 'redirect' = 'success';
let telegramFailure:unknown=null;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = url.pathname.split('/').at(-1) || '';
  const payload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
  if (url.hostname === 'api.telegram.org') {
    assert.equal(init?.redirect,'manual');
    telegramCalls.push({ method, payload });
    if(telegramMode==='redirect')return new Response('PRIVATE_REDIRECT_BODY',{status:307,headers:{Location:'https://private-redirect.invalid/PRIVATE_TOKEN'}});
    if (telegramFailure) throw telegramFailure;
    if (telegramMode === 'unauthorized' && method !== 'sendMessage') return Response.json({ ok: false, description: 'PRIVATE_TELEGRAM_DESCRIPTION' }, {status:401});
    if (method === 'getUpdates') return Response.json({ ok: true, result: [] });
    if (method === 'sendMessage' && telegramMode === 'network') throw new Error('connection reset after request');
    if (method === 'sendMessage' && telegramMode === 'reject') return Response.json({ ok: false, description: 'temporary rejection' });
    return Response.json({ ok: true, result: method === 'getMe' ? { username: 'oron_test_bot' } : { message_id: telegramCalls.length } });
  }
  throw new Error(`Unexpected fetch to ${url.origin}`);
}) as typeof fetch;

const { keyGet, keySet, put, get, remove, saveSettings, seal, unseal } = await import('../lib/oron/store.ts');
const { getBriefStatus, setBriefPreferences, tickScheduled } = await import('../lib/oron/scheduling.ts');
const { createFollowup, listFollowups, snoozeFollowup, dismissFollowup, stopFollowup, resumeWatch, deleteFollowup, checkDueWatches, deliverDueFollowups } = await import('../lib/oron/followups.ts');
const { serviceAccessEnabled } = await import('../lib/oron/service-capability.ts');
const { serviceTick } = await import('../lib/oron/service.ts');
const {checkBotConnection,sendPlainText,TelegramDeliveryError}=await import('../lib/oron/telegram.ts');
const {googleStart,googleCallback,googleToken}=await import('../lib/oron/google.ts');
const { checkIntegrations } = await import('../lib/oron/integrations.ts');
// The mocked model turn commits like the real `ask`: message pair and turn receipt
// are written atomically under the claimed fence of the shared default conversation.
const { conversationStore } = await import('../lib/oron/conversations.ts');
(globalThis as Record<string, unknown>).__oronTestCommit = async (args: unknown[], result: { reply: unknown }) => {
  const turn = (args[5] as { turn?: { id: string; conversationId: string; fence: number } } | undefined)?.turn;
  if (!turn) return result;
  const saved = await conversationStore(runtimeEnv.DB as D1Database).append(String(args[0]), String(args[4]), String(args[1]).slice(0, 200), result.reply, {}, [], undefined, turn);
  if (!saved) throw new Error('fixture commit was fenced');
  return { ...result, ...saved };
};
const now = Date.parse('2026-10-11T12:00:00.000Z');
const owner = 'test-owner';
const reply = { summary: 'Today is ready.', sections: [], sources: [], followUp: null };

async function fixture() {
  const fake = new D1Fixture();
  runtimeEnv.DB = fake as unknown as D1Database;
  runtimeEnv.TELEGRAM_BOT_TOKEN = '12345:abcdefghijklmnopqrstuvwxyz';
  runtimeEnv.SERVICE_TICKS_ENABLED = 'true';
  runtimeEnv.SITE_OWNER_PRIVATE = 'true';
  telegramMode = 'success';
  telegramFailure = null;
  telegramCalls.length = 0;
  (globalThis as Record<string, unknown>).__oronTestAsk = async () => ({ reply });
  await keySet('owner', owner);
  await saveSettings(owner, { telegramChatId: 'private-chat', telegramUserId: 'private-user', briefEnabled: false, briefTime: '08:00', timeZone: 'UTC', quietHours: { start: '22:00', end: '06:00' }, schedulerConnected: true });
  return fake;
}

test('service capability requires both a private Site and the explicit service switch', () => {
  assert.equal(serviceAccessEnabled({ siteOwnerPrivate: 'true', serviceTicksEnabled: 'true' }), true);
  assert.equal(serviceAccessEnabled({ siteOwnerPrivate: 'false', serviceTicksEnabled: 'true' }), false);
  assert.equal(serviceAccessEnabled({ siteOwnerPrivate: 'true', serviceTicksEnabled: 'false' }), false);
  assert.equal(serviceAccessEnabled({}), false);
});

test('brief preferences validate real time zones and report a future local due time', async () => {
  const fake = await fixture();
  try {
    const status = await setBriefPreferences(owner, { briefEnabled: true, briefTime: '08:00', timeZone: 'Europe/London', quietHours: { start: '22:00', end: '07:00' } });
    assert.equal(status.enabled, true);
    assert.equal(status.timeZone, 'Europe/London');
    assert.equal(status.deliveryReady, true);
    assert.equal(status.triggerReady, true);
    await assert.rejects(() => setBriefPreferences(owner, { timeZone: 'Mars/Olympus' }), /valid time zone/i);
    const early = await getBriefStatus(owner, Date.parse('2026-10-25T06:59:00Z'));
    assert.equal(early.nextDue, Date.parse('2026-10-25T08:00:00Z'));
    const quiet = await setBriefPreferences(owner, { briefTime: '02:00' });
    assert.equal(quiet.quietHours.start, '22:00');
    const atNight = await getBriefStatus(owner, Date.parse('2026-10-25T02:00:00Z'));
    assert.equal(atNight.nextDue, Date.parse('2026-10-25T07:00:00Z'), 'quiet hours defer the brief to the configured local end time');
  } finally { fake.close(); }
});

test('brief tick stays idle when Telegram is unlinked or no token is available', async () => {
  const fake = await fixture();
  try {
    runtimeEnv.TELEGRAM_BOT_TOKEN = undefined;
    await saveSettings(owner, { briefEnabled: true, briefTime: '00:00', timeZone: 'UTC', telegramChatId: null });
    let generations = 0;
    (globalThis as Record<string, unknown>).__oronTestAsk = async () => { generations++; return { reply }; };
    const status = await getBriefStatus(owner, now);
    assert.equal(status.deliveryReady, false);
    assert.equal((await tickScheduled(owner, now)).brief, 'delivery_not_ready');
    assert.equal(generations, 0);
    assert.equal(telegramCalls.some((call) => call.method === 'sendMessage'), false);
  } finally { fake.close(); }
});

test('brief retries a definite pre-delivery failure, then remains idempotent after success', async () => {
  const fake = await fixture();
  try {
    await setBriefPreferences(owner, { briefEnabled: true, briefTime: '00:00', timeZone: 'UTC' });
    let generations = 0;
    (globalThis as Record<string, unknown>).__oronTestAsk = async () => { generations++; return { reply }; };
    telegramMode = 'reject';
    const failed = await tickScheduled(owner, now);
    assert.equal(failed.brief, 'failed');
    assert.equal(JSON.parse((await keyGet(`brief-run:${owner}:2026-10-11`))!).status, 'failed');
    telegramMode = 'success';
    const sent = await tickScheduled(owner, now);
    assert.equal(sent.brief, 'sent');
    const sentAgain = await tickScheduled(owner, now);
    assert.equal(sentAgain.brief, 'sent');
    assert.equal(generations, 1, 'the committed brief is reused after a definite send rejection, not regenerated');
    assert.equal(telegramCalls.filter((call) => call.method === 'sendMessage').length, 2);
  } finally { fake.close(); }
});

test('concurrent brief ticks share one generation and one Telegram delivery', async () => {
  const fake = await fixture();
  try {
    await setBriefPreferences(owner, { briefEnabled: true, briefTime: '00:00', timeZone: 'UTC' });
    let start!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    const gated = new Promise<void>((resolve) => { release = resolve; });
    let generations = 0;
    (globalThis as Record<string, unknown>).__oronTestAsk = async () => { generations++; start(); await gated; return { reply }; };
    const first = tickScheduled(owner, now);
    await started;
    const overlapping = await tickScheduled(owner, now);
    assert.equal(overlapping.brief, 'running');
    release();
    assert.equal((await first).brief, 'sent');
    assert.equal(generations, 1);
    assert.equal(telegramCalls.filter((call) => call.method === 'sendMessage').length, 1);
  } finally { fake.close(); }
});

test('uncertain brief delivery is recorded and never retried automatically', async () => {
  const fake = await fixture();
  try {
    await setBriefPreferences(owner, { briefEnabled: true, briefTime: '00:00', timeZone: 'UTC' });
    let generations = 0;
    (globalThis as Record<string, unknown>).__oronTestAsk = async () => { generations++; return { reply }; };
    telegramMode = 'network';
    const first = await tickScheduled(owner, now);
    assert.equal(first.brief, 'uncertain');
    telegramMode = 'success';
    const retry = await tickScheduled(owner, now);
    assert.equal(retry.brief, 'uncertain');
    assert.equal(generations, 1);
    assert.equal(telegramCalls.filter((call) => call.method === 'sendMessage').length, 1);
  } finally { fake.close(); }
});

test('follow-up delivery retries explicit Telegram rejection but never retries an uncertain send', async () => {
  const fake = await fixture();
  try {
    const rejected = await createFollowup(owner, { title: 'Retry after rejection', dueAt: now - 1000 });
    telegramMode = 'reject';
    assert.equal(await deliverDueFollowups(owner, now, 'UTC', { start: '00:00', end: '00:00' }), 0);
    assert.equal((await get(owner, 'followup', rejected.id))?.status, 'active');
    telegramMode = 'success';
    assert.equal(await deliverDueFollowups(owner, now + 1, 'UTC', { start: '00:00', end: '00:00' }), 1);
    assert.equal((await get(owner, 'followup', rejected.id))?.status, 'completed');

    const uncertain = await createFollowup(owner, { title: 'Do not duplicate', dueAt: now - 1000 });
    telegramMode = 'network';
    assert.equal(await deliverDueFollowups(owner, now + 2, 'UTC', { start: '00:00', end: '00:00' }), 0);
    telegramMode = 'success';
    assert.equal(await deliverDueFollowups(owner, now + 3, 'UTC', { start: '00:00', end: '00:00' }), 0);
    assert.equal((await get(owner, 'followup', uncertain.id))?.deliveryState, 'uncertain');
  } finally { fake.close(); }
});

test('follow-up controls persist, and source watches notify only on content changes', async () => {
  const fake = await fixture();
  try {
    const followup = await createFollowup(owner, { title: 'Review the proposal', dueAt: now - 1000 });
    const snoozed = await snoozeFollowup(owner, followup.id, Date.now() + 60_000);
    assert.equal(snoozed?.status, 'snoozed');
    assert.equal((await dismissFollowup(owner, followup.id))?.status, 'dismissed');
    const watchSource = await put(owner, 'source', { title: 'Release notes', content: 'Version one', status: 'ready', accessStatus: 'available', url: 'https://example.com/releases' });
    const watch = await createFollowup(owner, { title: 'Release notes changed', kind: 'watch', sourceId: watchSource.id, dueAt: now - 1000, intervalMinutes: 60 });
    await put(owner, 'source', { ...watchSource, content: 'Version two' }, watchSource.id);
    assert.equal(await checkDueWatches(owner, now, 'UTC', { start: '00:00', end: '00:00' }), 1);
    assert.equal((await get(owner, 'watch', watch.id))?.status, 'active', 'a watch remains active after detecting a change');
    assert.equal(telegramCalls.filter((call) => call.method === 'sendMessage').length, 1);
    assert.equal(await checkDueWatches(owner, now + 1, 'UTC', { start: '00:00', end: '00:00' }), 0, 'an unchanged source is not announced again');
    await put(owner, 'source', { ...watchSource, content: 'Version three' }, watchSource.id);
    await put(owner, 'watch', { ...(await get(owner, 'watch', watch.id)), dueAt: now - 1000 }, watch.id);
    assert.equal(await checkDueWatches(owner, now + 2, 'UTC', { start: '00:00', end: '00:00' }), 1);
    assert.equal(telegramCalls.filter((call) => call.method === 'sendMessage').length, 2);
    assert.equal((await stopFollowup(owner, watch.id))?.status, 'stopped');
    assert.ok((await listFollowups(owner)).some((item) => item.id === followup.id));
  } finally { fake.close(); }
});


test('runtime Telegram tokens are verified and valid tokens awaiting pairing report the link step', async () => {
  const fake = await fixture();
  try {
    await saveSettings(owner, {});
    const unlinked = (await checkIntegrations(owner)).integrations.find(result => result.provider === 'telegram');
    assert.equal(unlinked?.status, 'needs_attention');
    assert.match(unlinked?.detail || '', /Bot token works.*link your Telegram account/);
    assert.deepEqual(telegramCalls.map(call => call.method), ['getMe']);
    await saveSettings(owner, {telegramChatId:'private-chat',telegramUserId:'private-user'});
    const linked = (await checkIntegrations(owner)).integrations.find(result => result.provider === 'telegram');
    assert.match(linked?.detail || '', /your Telegram account is linked/);
    telegramMode = 'unauthorized';
    const rejected = (await checkIntegrations(owner)).integrations.find(result => result.provider === 'telegram');
    assert.equal(rejected?.status, 'needs_attention');
    assert.equal(rejected?.detail, 'Could not verify the Telegram bot token.');
    assert.ok(!JSON.stringify(rejected).includes('PRIVATE_TELEGRAM_DESCRIPTION'));
  } finally { fake.close(); }
});

test('service Telegram diagnostics expose authored errors and keep unknown failures private', async () => {
  const fake = await fixture();
  try {
    telegramMode = 'unauthorized';
    const rejected = await serviceTick(owner);
    assert.deepEqual(rejected.telegram, {status:502,error:'Telegram could not complete that request. Check the bot token and connection.'});
    assert.ok(!JSON.stringify(rejected).includes('PRIVATE_TELEGRAM_DESCRIPTION'));
    telegramMode = 'success';
    runtimeEnv.DB = {prepare(sql:string){if(sql.startsWith('UPDATE telegram_updates'))throw new Error('PRIVATE_INTERNAL_ERROR');return fake.prepare(sql);},batch:(statements:D1Statement[])=>fake.batch(statements)} as unknown as D1Database;
    const unknown = await serviceTick(owner);
    assert.deepEqual(unknown.telegram, {error:'Telegram needs attention in Settings.'});
    assert.ok(!JSON.stringify(unknown).includes('PRIVATE_INTERNAL_ERROR'));
    runtimeEnv.DB = fake as unknown as D1Database;
    const success = await serviceTick(owner);
    assert.deepEqual(success.telegram, {processed:0,received:0,accepted:0});
  } finally { fake.close(); }
});


test('Telegram transport errors use bounded safe categories without exposing exception text or credentials',async()=>{
 const fake=await fixture();
 const privateText='PRIVATE_EXCEPTION https://api.telegram.org/botPRIVATE_TOKEN/getMe PRIVATE_OWNER';
 try{
  const cases:[unknown,RegExp][]=[
   [Object.assign(new TypeError(privateText),{cause:{code:'ENOTFOUND',message:privateText}}),/DNS resolution failed.*TypeError \/ ENOTFOUND/],
   [Object.assign(new Error(privateText),{cause:{code:'ERR_TLS_CERT_ALTNAME_INVALID'}}),/secure connection failed.*ERR_TLS_CERT_ALTNAME_INVALID/],
   [new DOMException(privateText,'TimeoutError'),/network request timed out.*TimeoutError/],
   [new DOMException(privateText,'AbortError'),/network request was aborted.*AbortError/],
   [new DOMException(privateText,'SecurityError'),/hosting network denied.*SecurityError/],
   [new Error('Network connection lost '+privateText),/network connection failed/],
   [new TypeError('redirect rejected '+privateText),/redirect handling failed/],
   [new TypeError('AbortSignal.timeout is not a function '+privateText),/runtime does not support/],
   [{name:'PRIVATE_ERROR_NAME',code:'PRIVATE_ERROR_CODE',message:privateText},/^Telegram could not be reached\.$/],
  ];
  for(const [failure,expected] of cases){
   telegramFailure=failure;
   await assert.rejects(checkBotConnection(owner),(error:unknown)=>{
    assert.ok(error instanceof Error);assert.match(error.message,expected);
    for(const secret of ['PRIVATE_EXCEPTION','PRIVATE_TOKEN','PRIVATE_OWNER','PRIVATE_ERROR_NAME','PRIVATE_ERROR_CODE','https://','api.telegram.org'])assert.ok(!error.message.includes(secret));
    assert.ok(error.message.length<250);return true;
   });
  }
  telegramFailure=Object.assign(new Error(privateText),{cause:{code:'ECONNRESET'}});
  await assert.rejects(sendPlainText(owner,'Fixture notification'),(error:unknown)=>{assert.ok(error instanceof TelegramDeliveryError);assert.equal(error.uncertain,true);assert.equal(error.message,'Telegram could not complete delivery.');return true;});
 }finally{telegramFailure=null;fake.close();}
});


test('manual Telegram redirects are rejected and sends retain uncertain delivery without following Location',async()=>{
 const fake=await fixture();
 try{
  telegramMode='redirect';
  await assert.rejects(checkBotConnection(owner),/Telegram returned an unexpected redirect\. No redirected request was sent\./);
  assert.deepEqual(telegramCalls.map(call=>call.method),['getMe']);
  await assert.rejects(sendPlainText(owner,'Fixture notification'),(error:unknown)=>{assert.ok(error instanceof TelegramDeliveryError);assert.equal(error.uncertain,true);return true;});
  assert.deepEqual(telegramCalls.map(call=>call.method),['getMe','sendMessage']);
  telegramMode='success';const result=await checkBotConnection(owner);assert.equal(result.username,'oron_test_bot');
 }finally{fake.close();}
});

test('Google code and refresh exchanges use manual redirects, reject them safely, and accept fixed-endpoint token responses',async()=>{
 const fake=await fixture(),originalFetch=globalThis.fetch;
 runtimeEnv.TOKEN_ENCRYPTION_KEY=btoa('a'.repeat(32));runtimeEnv.GOOGLE_CLIENT_ID='fixture-google-client';runtimeEnv.GOOGLE_CLIENT_SECRET='PRIVATE_CLIENT_SECRET';runtimeEnv.SITE_ORIGIN='https://oron.example';
 let responseMode:'redirect'|'unreadable'|'network'|'revoked'|'success'='redirect';const grants:string[]=[];
 globalThis.fetch=(async(input,init)=>{
  assert.equal(String(input),'https://oauth2.googleapis.com/token');assert.equal(init?.redirect,'manual');assert.equal(init?.method,'POST');const body=new URLSearchParams(String(init?.body));grants.push(body.get('grant_type')||'');assert.equal(body.get('client_secret'),'PRIVATE_CLIENT_SECRET');
  if(responseMode==='redirect')return new Response('PRIVATE_REDIRECT_BODY',{status:302,headers:{Location:'https://private-redirect.invalid/PRIVATE_CLIENT_SECRET'}});
  if(responseMode==='unreadable')return new Response('PRIVATE_INVALID_JSON',{status:502});
  if(responseMode==='network')throw new Error('PRIVATE_NETWORK_DETAILS');
  if(responseMode==='revoked')return Response.json({error:'invalid_grant',error_description:'PRIVATE_GOOGLE_DESCRIPTION'},{status:400});
  return Response.json({access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:3600});
 }) as typeof fetch;
 const connect=async()=>{const start=await googleStart(owner,'https://untrusted-request.example');const state=new URL(start.url).searchParams.get('state')!;return googleCallback(owner,new URL('https://oron.example/api/google/callback?state='+state+'&code=fixture-code'));};
 try{
  await assert.rejects(connect(),/Google token endpoint returned an unexpected redirect\. No redirected request was sent\./);assert.deepEqual(grants,['authorization_code']);assert.equal(await keyGet('google-oauth:'+owner),null);
  for(const mode of ['unreadable','network'] as const){responseMode=mode;await assert.rejects(connect(),/^Error: Google could not complete the connection\. Please try again\.$/);}
  responseMode='success';await connect();const prefs=JSON.parse((await keyGet('settings:'+owner))!);assert.equal(await unseal(prefs.googleAccessToken,owner),'fixture-access');assert.equal(await unseal(prefs.googleRefreshToken,owner),'fixture-refresh');
  await saveSettings(owner,{...prefs,googleAccessToken:await seal('fixture-expired',owner),googleExpires:1});
  responseMode='redirect';await assert.rejects(googleToken(owner),/unexpected redirect/);assert.equal(grants.at(-1),'refresh_token');
  for(const mode of ['unreadable','network'] as const){responseMode=mode;await assert.rejects(googleToken(owner),/^Error: Google token refresh is temporarily unavailable\. Try again shortly\.$/);}
  responseMode='revoked';await assert.rejects(googleToken(owner),/Google access expired or was revoked/);
  responseMode='success';assert.equal(await googleToken(owner),'fixture-access');
 }finally{globalThis.fetch=originalFetch;delete runtimeEnv.GOOGLE_CLIENT_ID;delete runtimeEnv.GOOGLE_CLIENT_SECRET;delete runtimeEnv.TOKEN_ENCRYPTION_KEY;delete runtimeEnv.SITE_ORIGIN;fake.close();}
});

test('Google action consent is opt-in and callback persists the returned scopes with a fresh connection revision',async()=>{
 const fake=await fixture(),originalFetch=globalThis.fetch;
 runtimeEnv.TOKEN_ENCRYPTION_KEY=btoa('c'.repeat(32));runtimeEnv.GOOGLE_CLIENT_ID='fixture-google-client';runtimeEnv.GOOGLE_CLIENT_SECRET='fixture-google-secret';runtimeEnv.SITE_ORIGIN='https://oron.example';
 try{
  const readOnly=await googleStart(owner,'https://untrusted.example');
  const readOnlyScopes=new Set((new URL(readOnly.url).searchParams.get('scope')||'').split(/\s+/));
  assert.equal(readOnlyScopes.has('https://www.googleapis.com/auth/gmail.send'),false);
  assert.equal(readOnlyScopes.has('https://www.googleapis.com/auth/calendar.events'),false);
  const started=await googleStart(owner,'https://untrusted.example','actions');
  const authorize=new URL(started.url);
  const scopes=(authorize.searchParams.get('scope')||'').split(/\s+/);
  assert.ok(scopes.includes('https://www.googleapis.com/auth/gmail.send'));
  assert.ok(scopes.includes('https://www.googleapis.com/auth/calendar.events'));
  globalThis.fetch=(async(input,init)=>{
   const target=new URL(String(input));assert.equal(target.href,'https://oauth2.googleapis.com/token');assert.equal(init?.redirect,'manual');
   return Response.json({access_token:'action-access',refresh_token:'action-refresh',expires_in:3600,scope:'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events'});
  }) as typeof fetch;
  await googleCallback(owner,new URL(`https://oron.example/api/google/callback?state=${encodeURIComponent(authorize.searchParams.get('state')!)}&code=action-code`));
  const saved=JSON.parse((await keyGet('settings:'+owner))||'{}');
  assert.deepEqual(saved.googleScopes,['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/calendar.events']);
  assert.match(saved.googleConnectionId,/^[0-9a-f-]{36}$/i);
 }finally{globalThis.fetch=originalFetch;delete runtimeEnv.GOOGLE_CLIENT_ID;delete runtimeEnv.GOOGLE_CLIENT_SECRET;delete runtimeEnv.TOKEN_ENCRYPTION_KEY;delete runtimeEnv.SITE_ORIGIN;fake.close();}
});

test('Google Tasks consent adds only Tasks to the same current owner grant',async t=>{
 const fake=await fixture(),originalFetch=globalThis.fetch;
 runtimeEnv.TOKEN_ENCRYPTION_KEY=btoa('c'.repeat(32));runtimeEnv.GOOGLE_CLIENT_ID='fixture-google-client';runtimeEnv.GOOGLE_CLIENT_SECRET='fixture-google-secret';runtimeEnv.SITE_ORIGIN='https://oron.example';
 t.after(()=>{globalThis.fetch=originalFetch;delete runtimeEnv.GOOGLE_CLIENT_ID;delete runtimeEnv.GOOGLE_CLIENT_SECRET;delete runtimeEnv.TOKEN_ENCRYPTION_KEY;delete runtimeEnv.SITE_ORIGIN;fake.close();});
 const tasks='https://www.googleapis.com/auth/tasks';
 const existing=['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/drive.readonly','https://www.googleapis.com/auth/calendar.events'];
 const stored=await seal('old-access',owner),refresh=await seal('old-refresh',owner);
 const original={googleAccessToken:stored,googleRefreshToken:refresh,googleExpires:Date.now()+600_000,
  googleScopes:existing,googleConnectionId:'original-connection',theme:'light',googleLive:{status:'connected'}};
 await saveSettings(owner,original);
 let mode='success',exchanges=0;
 const load=async()=>JSON.parse((await keyGet('settings:'+owner))!);
 const restore=()=>saveSettings(owner,original);
 globalThis.fetch=(async(input,init)=>{
  const target=new URL(String(input));assert.equal(init?.redirect,'manual');
  if(target.href==='https://oauth2.googleapis.com/token'){
   exchanges++;
   const params=new URLSearchParams(String(init?.body));
   assert.equal(params.get('redirect_uri'),'https://oron.example/api/google/callback');
   assert.ok(params.get('code_verifier'));
   const scope=mode==='no-tasks'?existing:mode==='lost-scope'?[existing[0],tasks]
    :mode==='extra'?[...existing,tasks,'https://www.googleapis.com/auth/gmail.send']:[tasks,...existing];
   return Response.json({access_token:'new-access',expires_in:3600,scope:scope.join(' '),
    ...(mode==='no-refresh'?{}:{refresh_token:'old-refresh'})});
  }
  assert.equal(target.href,'https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress');
  const authorization=new Headers(init?.headers).get('authorization');
  if(authorization==='Bearer old-access')return Response.json({emailAddress:'owner@example.test'});
  assert.equal(authorization,'Bearer new-access');
  if(mode==='replace')await saveSettings(owner,{...original,googleConnectionId:'newer-connection'});
  if(mode==='new-start')await googleStart(owner,'https://oron.example','tasks');
  if(mode==='success')await saveSettings(owner,{...await load(),theme:'dark'});
  return Response.json({emailAddress:mode==='wrong-account'?'other@example.test':'Owner@example.test'});
 }) as typeof fetch;
 const start=async()=>{
  const {url}=await googleStart(owner,'https://spoofed.example','tasks');
  const authorize=new URL(url);
  assert.equal(authorize.origin,'https://accounts.google.com');
  assert.equal(authorize.searchParams.get('scope'),tasks);
  assert.equal(authorize.searchParams.get('include_granted_scopes'),'true');
  assert.equal(authorize.searchParams.get('access_type'),'offline');
  assert.equal(authorize.searchParams.get('code_challenge_method'),'S256');
  assert.doesNotMatch((await keyGet('google-oauth:'+owner))!,/owner@example\.test/);
  return (tail='code=fixture-code')=>new URL('https://oron.example/api/google/callback?state='+authorize.searchParams.get('state')+'&'+tail);
 };
 const decline=await start();
 await assert.rejects(googleCallback(owner,decline('error=access_denied')),/not granted/);
 assert.equal(exchanges,0);
 assert.deepEqual(await load(),original);
 for(const [scenario,error] of [['no-tasks',/permission was not granted/],['lost-scope',/different set of permissions/],
  ['extra',/different set of permissions/],['wrong-account',/same Google account/],['no-refresh',/ongoing access/]] as const){
  mode=scenario;const callback=await start();
  await assert.rejects(googleCallback(owner,callback()),error);
  assert.deepEqual(await load(),original,scenario);
 }
 mode='replace';const replaced=await start();
 await assert.rejects(googleCallback(owner,replaced()),/connection changed/);
 assert.equal((await load()).googleConnectionId,'newer-connection');
 await restore();
 mode='new-start';const superseded=await start();
 await assert.rejects(googleCallback(owner,superseded()),/connection changed/);
 assert.deepEqual(await load(),original);
 mode='success';const accept=await start();
 assert.equal(await googleCallback(owner,accept()),'tasks');
 const saved=await load();
 assert.equal(await unseal(saved.googleAccessToken,owner),'new-access');
 assert.equal(saved.googleRefreshToken,refresh);
 assert.equal(saved.googleConnectionId,original.googleConnectionId);
 assert.deepEqual(saved.googleScopes,[...existing,tasks]);
 assert.equal(saved.theme,'dark');
 assert.equal(saved.googleLive,undefined);
 await assert.rejects(googleCallback(owner,accept()),/connection expired/);
});

test('a Google token refresh merges unrelated concurrent settings without losing preferences',async()=>{
 const fake=await fixture(),originalFetch=globalThis.fetch;
 runtimeEnv.TOKEN_ENCRYPTION_KEY=btoa('e'.repeat(32));runtimeEnv.GOOGLE_CLIENT_ID='fixture-google-client';runtimeEnv.GOOGLE_CLIENT_SECRET='fixture-google-secret';
 try{
  await saveSettings(owner,{googleAccessToken:await seal('expired-access',owner),googleRefreshToken:await seal('refresh-token',owner),googleExpires:0,googleScopes:['https://www.googleapis.com/auth/gmail.readonly'],googleConnectionId:'same-connection',theme:'light',brief:{enabled:true}});
  globalThis.fetch=(async(input)=>{assert.equal(String(input),'https://oauth2.googleapis.com/token');const current=JSON.parse((await keyGet('settings:'+owner))!);await saveSettings(owner,{...current,theme:'dark',brief:{enabled:false}});return Response.json({access_token:'replacement-access',expires_in:3600});}) as typeof fetch;
  assert.equal(await googleToken(owner),'replacement-access');const saved=JSON.parse((await keyGet('settings:'+owner))!);assert.equal(await unseal(saved.googleAccessToken,owner),'replacement-access');assert.equal(await unseal(saved.googleRefreshToken,owner),'refresh-token');assert.equal(saved.googleConnectionId,'same-connection');assert.deepEqual(saved.googleScopes,['https://www.googleapis.com/auth/gmail.readonly']);assert.equal(saved.theme,'dark');assert.deepEqual(saved.brief,{enabled:false});
 }finally{globalThis.fetch=originalFetch;delete runtimeEnv.GOOGLE_CLIENT_ID;delete runtimeEnv.GOOGLE_CLIENT_SECRET;delete runtimeEnv.TOKEN_ENCRYPTION_KEY;fake.close();}
});

test('a Google token refresh cannot overwrite a concurrent client credential change',async()=>{
 const fake=await fixture(),originalFetch=globalThis.fetch;
 runtimeEnv.TOKEN_ENCRYPTION_KEY=btoa('f'.repeat(32));runtimeEnv.GOOGLE_CLIENT_ID='fixture-google-client';runtimeEnv.GOOGLE_CLIENT_SECRET='fixture-google-secret';
 try{
  const expired=await seal('expired-access',owner);await saveSettings(owner,{googleAccessToken:expired,googleRefreshToken:await seal('refresh-token',owner),googleExpires:0,googleClientId:'old-client',googleConnectionId:'connection'});
  globalThis.fetch=(async()=>{const current=JSON.parse((await keyGet('settings:'+owner))!);await saveSettings(owner,{...current,googleClientId:'new-client'});return Response.json({access_token:'stale-refresh-result',expires_in:3600});}) as typeof fetch;
  await assert.rejects(googleToken(owner),(error:unknown)=>error instanceof Error&&(error as {code?:string}).code==='connection_settings_changed');const saved=JSON.parse((await keyGet('settings:'+owner))!);assert.equal(saved.googleClientId,'new-client');assert.equal(saved.googleAccessToken,expired);
 }finally{globalThis.fetch=originalFetch;delete runtimeEnv.GOOGLE_CLIENT_ID;delete runtimeEnv.GOOGLE_CLIENT_SECRET;delete runtimeEnv.TOKEN_ENCRYPTION_KEY;fake.close();}
});

test('successful and rejected old refreshes cannot overwrite or revoke a reauthorized Google connection',async()=>{
 const fake=await fixture(),originalFetch=globalThis.fetch;
 runtimeEnv.TOKEN_ENCRYPTION_KEY=btoa('h'.repeat(32));runtimeEnv.GOOGLE_CLIENT_ID='fixture-google-client';runtimeEnv.GOOGLE_CLIENT_SECRET='fixture-google-secret';
 try{
  for(const mode of ['success','invalid_grant']){
   await saveSettings(owner,{googleAccessToken:await seal('old-access',owner),googleRefreshToken:await seal('old-refresh',owner),googleExpires:0,googleConnectionId:'old-connection',googleScopes:['scope']});
   const replacement={googleAccessToken:await seal('new-access',owner),googleRefreshToken:await seal('new-refresh',owner),googleExpires:Date.now()+3600000,googleConnectionId:'new-connection',googleScopes:['scope']};
   globalThis.fetch=(async(input,init)=>{assert.equal(String(input),'https://oauth2.googleapis.com/token');assert.equal(new URLSearchParams(String(init?.body)).get('refresh_token'),'old-refresh');await saveSettings(owner,replacement);return mode==='success'?Response.json({access_token:'stale-result',expires_in:3600}):Response.json({error:'invalid_grant'},{status:400});}) as typeof fetch;
   await assert.rejects(googleToken(owner),(error:unknown)=>error instanceof Error&&(error as {status?:number;code?:string}).status===409&&(error as {code?:string}).code==='connection_settings_changed');
   const saved=JSON.parse((await keyGet('settings:'+owner))!);assert.equal(saved.googleConnectionId,'new-connection');assert.equal(await unseal(saved.googleAccessToken,owner),'new-access');assert.equal(await unseal(saved.googleRefreshToken,owner),'new-refresh');
  }
 }finally{globalThis.fetch=originalFetch;delete runtimeEnv.GOOGLE_CLIENT_ID;delete runtimeEnv.GOOGLE_CLIENT_SECRET;delete runtimeEnv.TOKEN_ENCRYPTION_KEY;fake.close();}
});

test('a refresh racing disconnect cannot restore removed Google credentials',async()=>{
 const fake=await fixture(),originalFetch=globalThis.fetch;
 runtimeEnv.TOKEN_ENCRYPTION_KEY=btoa('d'.repeat(32));runtimeEnv.GOOGLE_CLIENT_ID='fixture-google-client';runtimeEnv.GOOGLE_CLIENT_SECRET='fixture-google-secret';
 try{
  await saveSettings(owner,{googleAccessToken:await seal('expired-access',owner),googleRefreshToken:await seal('refresh-token',owner),googleExpires:0,googleScopes:['https://www.googleapis.com/auth/gmail.readonly'],googleConnectionId:'old-connection'});
  globalThis.fetch=(async(input,init)=>{
   const target=new URL(String(input));assert.equal(target.href,'https://oauth2.googleapis.com/token');assert.equal(init?.redirect,'manual');
   await saveSettings(owner,{});
   return Response.json({access_token:'replacement-access',expires_in:3600});
  }) as typeof fetch;
  await assert.rejects(googleToken(owner),(error:unknown)=>error instanceof Error&&error.message.includes('Connection settings changed during token refresh')&&(error as {status?:number;code?:string}).status===409&&(error as {code?:string}).code==='connection_settings_changed');
  const saved=JSON.parse((await keyGet('settings:'+owner))||'{}');
  assert.equal(saved.googleAccessToken,undefined);
  assert.equal(saved.googleRefreshToken,undefined);
  assert.equal(saved.googleConnectionId,undefined);
 }finally{globalThis.fetch=originalFetch;delete runtimeEnv.GOOGLE_CLIENT_ID;delete runtimeEnv.GOOGLE_CLIENT_SECRET;delete runtimeEnv.TOKEN_ENCRYPTION_KEY;fake.close();}
});

test('Google reauthorization without a returned refresh token never retains a prior account refresh credential',async()=>{
 const fake=await fixture(),originalFetch=globalThis.fetch;
 runtimeEnv.TOKEN_ENCRYPTION_KEY=btoa('d'.repeat(32));runtimeEnv.GOOGLE_CLIENT_ID='fixture-google-client';runtimeEnv.GOOGLE_CLIENT_SECRET='fixture-google-secret';runtimeEnv.SITE_ORIGIN='https://oron.example';
 try{
  await saveSettings(owner,{...(JSON.parse((await keyGet('settings:'+owner))||'{}')),googleAccessToken:await seal('account-a-access',owner),googleRefreshToken:await seal('account-a-refresh',owner),googleExpires:1,googleConnectionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'});
  const started=await googleStart(owner,'https://untrusted.example','actions');
  globalThis.fetch=(async(input,init)=>{
   assert.equal(new URL(String(input)).href,'https://oauth2.googleapis.com/token');assert.equal(init?.redirect,'manual');
   return Response.json({access_token:'account-b-access',expires_in:3600,scope:'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events'});
  }) as typeof fetch;
  await googleCallback(owner,new URL(`https://oron.example/api/google/callback?state=${encodeURIComponent(new URL(started.url).searchParams.get('state')!)}&code=account-b-code`));
  const saved=JSON.parse((await keyGet('settings:'+owner))||'{}');
  assert.equal(await unseal(saved.googleAccessToken,owner),'account-b-access');
  assert.equal(saved.googleRefreshToken,undefined);
  assert.notEqual(saved.googleConnectionId,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
 }finally{globalThis.fetch=originalFetch;delete runtimeEnv.GOOGLE_CLIENT_ID;delete runtimeEnv.GOOGLE_CLIENT_SECRET;delete runtimeEnv.TOKEN_ENCRYPTION_KEY;delete runtimeEnv.SITE_ORIGIN;fake.close();}
});

test('watch alerts cite only the saved source and report snapshot freshness', async () => {
  const fake = await fixture();
  try {
    const source = await put(owner, 'source', { title: 'Student support', content: 'Applications open', status: 'ready', accessStatus: 'available', url: 'https://example.com/support', syncedAt: now - 60_000 });
    const watch = await createFollowup(owner, { title: 'Scholarship updates', kind: 'watch', sourceId: source.id, sourceUrl: 'https://unrelated.example/', dueAt: now - 1000 });
    assert.equal(watch.sourceUrl, 'https://example.com/support');
    await put(owner, 'source', { ...source, content: 'Applications close soon', syncedAt: now - 30_000 }, source.id);
    assert.equal(await checkDueWatches(owner, now, 'UTC', { start: '00:00', end: '00:00' }), 1);
    const payload = telegramCalls.find(call => call.method === 'sendMessage')?.payload;
    const message = String(payload?.text);
    assert.deepEqual(payload?.link_preview_options, { is_disabled: true });
    assert.match(message, /https:\/\/example\.com\/support/);
    assert.match(message, new RegExp(new Date(now - 30_000).toISOString().replaceAll('.', '\\.')));
    assert.doesNotMatch(message, /unrelated\.example/);
  } finally { fake.close(); }
});

test('future watches do not crowd out an older due watch', async () => {
  const fake = await fixture();
  try {
    const source = await put(owner, 'source', { title: 'Updates', content: 'Before', status: 'ready', accessStatus: 'available' });
    const due = await createFollowup(owner, { title: 'Due watch', kind: 'watch', sourceId: source.id, dueAt: now - 1000 });
    for (let i = 0; i < 25; i++) await createFollowup(owner, { title: `Future ${i}`, kind: 'watch', sourceId: source.id, dueAt: now + 3_600_000 });
    await put(owner, 'source', { ...source, content: 'After' }, source.id);
    assert.equal(await checkDueWatches(owner, now, 'UTC', { start: '00:00', end: '00:00' }), 1);
    assert.equal((await get(owner, 'watch', due.id))?.monitorState, 'watching');
  } finally { fake.close(); }
});

test('a watch stopped while delivery is in flight remains stopped', async () => {
  const fake = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    const source = await put(owner, 'source', { title: 'Updates', content: 'Before', status: 'ready', accessStatus: 'available' });
    const watch = await createFollowup(owner, { title: 'Watch updates', kind: 'watch', sourceId: source.id, dueAt: now - 1000 });
    await put(owner, 'source', { ...source, content: 'After' }, source.id);
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/sendMessage')) await stopFollowup(owner, watch.id);
      return originalFetch(input, init);
    }) as typeof fetch;
    assert.equal(await checkDueWatches(owner, now, 'UTC', { start: '00:00', end: '00:00' }), 1);
    assert.equal((await get(owner, 'watch', watch.id))?.status, 'stopped');
    assert.equal(await checkDueWatches(owner, now + 3_600_000, 'UTC', { start: '00:00', end: '00:00' }), 0);
  } finally { globalThis.fetch = originalFetch; fake.close(); }
});


test('a watch stopped before dispatch cannot send or be restored by a stale worker', async () => {
  const fake = await fixture();
  const originalRun = D1Statement.prototype.run;
  let targetId = '';
  let intercepted = false;
  try {
    const source = await put(owner, 'source', { title: 'Updates', content: 'Before', status: 'ready', accessStatus: 'available' });
    const watch = await createFollowup(owner, { title: 'Watch updates', kind: 'watch', sourceId: source.id, dueAt: now - 1000 });
    targetId = watch.id;
    await put(owner, 'source', { ...source, content: 'After' }, source.id);
    D1Statement.prototype.run = async function () {
      const result = await originalRun.call(this);
      if (!intercepted && this.sql.startsWith('INSERT OR IGNORE INTO keys') && String(this.values[0]).startsWith(`watch-delivery:${targetId}:`)) {
        intercepted = true;
        await stopFollowup(owner, targetId);
      }
      return result;
    };
    assert.equal(await checkDueWatches(owner, now, 'UTC', { start: '00:00', end: '00:00' }), 0);
    assert.equal((await get(owner, 'watch', watch.id))?.status, 'stopped');
    assert.equal(telegramCalls.filter(call => call.method === 'sendMessage').length, 0);
    assert.equal((await resumeWatch(owner, watch.id))?.status, 'active');
  } finally { D1Statement.prototype.run = originalRun; fake.close(); }
});


test('removing a source before watch dispatch prevents its notification', async () => {
  const fake = await fixture();
  const originalRun = D1Statement.prototype.run;
  let intercepted = false;
  try {
    const source = await put(owner, 'source', { title: 'Updates', content: 'Before', status: 'ready', accessStatus: 'available' });
    const watch = await createFollowup(owner, { title: 'Watch updates', kind: 'watch', sourceId: source.id, dueAt: now - 1000 });
    await put(owner, 'source', { ...source, content: 'After' }, source.id);
    D1Statement.prototype.run = async function () {
      const result = await originalRun.call(this);
      if (!intercepted && this.sql.startsWith('INSERT OR IGNORE INTO keys') && String(this.values[0]).startsWith(`watch-delivery:${watch.id}:`)) {
        intercepted = true;
        await remove(owner, 'source', source.id);
      }
      return result;
    };
    assert.equal(await checkDueWatches(owner, now, 'UTC', { start: '00:00', end: '00:00' }), 0);
    assert.equal(telegramCalls.filter(call => call.method === 'sendMessage').length, 0);
  } finally { D1Statement.prototype.run = originalRun; fake.close(); }
});

test('public page retrieval failures remain visible and do not count as unchanged checks', async () => {
  const fake = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    const source = await put(owner, 'source', { provider: 'public-page', title: 'Public page', url: 'https://www.gov.uk/example', content: 'Original', status: 'ready', accessStatus: 'available', revision: 1, syncedAt: now - 10000 });
    const watch = await createFollowup(owner, { title: 'Public updates', kind: 'watch', sourceId: source.id, dueAt: now - 1000 });
    const lastCheckedAt = watch.lastCheckedAt;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === 'www.gov.uk' && url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (url.hostname === 'www.gov.uk') return new Response('Unavailable', { status: 503 });
      return originalFetch(input, init);
    }) as typeof fetch;
    assert.equal(await checkDueWatches(owner, now, 'UTC', { start: '00:00', end: '00:00' }), 0);
    const saved = await get(owner, 'watch', watch.id);
    assert.equal(saved?.monitorState, 'source_check_failed');
    assert.equal(saved?.lastCheckedAt, lastCheckedAt);
    assert.equal(telegramCalls.filter(call => call.method === 'sendMessage').length, 0);
  } finally { globalThis.fetch = originalFetch; fake.close(); }
});


test('deleting a public watch removes its unused source but keeps a shared source', async () => {
  const fake = await fixture();
  try {
    const source = await put(owner, 'source', { provider: 'public-page', title: 'Public page', url: 'https://www.gov.uk/example', content: 'Original', status: 'ready', accessStatus: 'available', revision: 1 });
    const watch = await createFollowup(owner, { title: 'Public updates', kind: 'watch', sourceId: source.id });
    const shared = await createFollowup(owner, { title: 'Also watching', kind: 'watch', sourceId: source.id });
    assert.equal(await deleteFollowup(owner, watch.id), true);
    assert.ok(await get(owner, 'source', source.id), 'another watch still references the source');
    assert.equal(await deleteFollowup(owner, shared.id), true);
    assert.equal(await get(owner, 'source', source.id), null);
  } finally { fake.close(); }
});

test('a stale public source can recover on its next scheduled check', async () => {
  const fake = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    const source = await put(owner, 'source', { provider: 'public-page', title: 'Public page', url: 'https://www.gov.uk/example', content: 'Original', status: 'ready', accessStatus: 'available', revision: 1 });
    const watch = await createFollowup(owner, { title: 'Public updates', kind: 'watch', sourceId: source.id, dueAt: now - 1000 });
    await put(owner, 'source', { ...source, status: 'stale' }, source.id);
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === 'www.gov.uk' && url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (url.hostname === 'www.gov.uk') return new Response('Updated', { headers: { 'content-type': 'text/plain' } });
      return originalFetch(input, init);
    }) as typeof fetch;
    assert.equal(await checkDueWatches(owner, now, 'UTC', { start: '00:00', end: '00:00' }), 1);
    assert.equal((await get(owner, 'source', source.id))?.status, 'ready');
    assert.equal((await get(owner, 'watch', watch.id))?.monitorState, 'watching');
  } finally { globalThis.fetch = originalFetch; fake.close(); }
});

test('overlapping public-page checks lease fetches and deliver one alert', async () => {
  const fake = await fixture();
  const originalFetch = globalThis.fetch;
  let arrivals = 0;
  let releasePage: (() => void) | undefined;
  let reportStarted: (() => void) | undefined;
  const barrier = new Promise<void>(resolve => { releasePage = resolve; });
  const started = new Promise<void>(resolve => { reportStarted = resolve; });
  try {
    const source = await put(owner, 'source', { provider: 'public-page', title: 'Public page', url: 'https://www.gov.uk/example', content: 'Original', status: 'ready', accessStatus: 'available', revision: 1 });
    const watch = await createFollowup(owner, { title: 'Public updates', kind: 'watch', sourceId: source.id, dueAt: now - 1000 });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === 'www.gov.uk' && url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (url.hostname === 'www.gov.uk') { arrivals++; reportStarted?.(); await barrier; return new Response('Updated', { headers: { 'content-type': 'text/plain' } }); }
      return originalFetch(input, init);
    }) as typeof fetch;
    const first = checkDueWatches(owner, now, 'UTC', { start: '00:00', end: '00:00' });
    await started;
    // The scheduler's supplied time can predate this watch's actual acquisition.
    const leaseRow = fake.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(`monitor-fetch:${watch.id}`) as { value: string };
    assert.ok(JSON.parse(leaseRow.value).until > Date.now(), 'fetch lease must start when the watch is acquired');
    const second = await checkDueWatches(owner, now, 'UTC', { start: '00:00', end: '00:00' });
    releasePage?.();
    assert.equal((await first) + second, 1);
    assert.equal(arrivals, 1);
    assert.equal(telegramCalls.filter(call => call.method === 'sendMessage').length, 1);
    assert.equal((await get(owner, 'watch', watch.id))?.monitorState, 'watching');
  } finally { releasePage?.(); globalThis.fetch = originalFetch; fake.close(); }
});

test('provider budgets and fetch leases bound overlapping requests', async () => {
  const fake = await fixture();
  try {
    const {reserveMonitorRead,claimMonitorFetch,releaseMonitorFetch}=await import('../lib/oron/monitor-limits.ts');
    const first = await claimMonitorFetch('provider:apple', now);assert.ok(first);
    assert.equal(await claimMonitorFetch('provider:apple', now),null);
    await releaseMonitorFetch('provider:apple', first);
    for(let i=0;i<15;i++) assert.equal(await reserveMonitorRead('apple',now),true);
    assert.equal(await reserveMonitorRead('apple',now),false);
    assert.equal(await reserveMonitorRead('apple',now+60_000),true);
  } finally { fake.close(); }
});

test('legacy watch receipts are honored on the first versioned observation', async () => {
  for (const status of ['sent', 'uncertain', 'failed'] as const) {
    const fake = await fixture();
    try {
      const source = await put(owner, 'source', { title: 'Updates', content: 'Before', status: 'ready', accessStatus: 'available' });
      const watch = await createFollowup(owner, { title: 'Legacy watch', kind: 'watch', sourceId: source.id, dueAt: now - 1000 });
      await put(owner, 'source', { ...source, content: 'After' }, source.id);
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('After'));
      const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
      fake.sqlite.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').run(`watch-delivery:${watch.id}:${hash}`, JSON.stringify({ status, startedAt: now - 1000 }), now);
      assert.equal(await checkDueWatches(owner, now, 'UTC', { start: '00:00', end: '00:00' }), status === 'failed' ? 1 : 0);
      assert.equal(telegramCalls.filter(call => call.method === 'sendMessage').length, status === 'failed' ? 1 : 0);
      const saved = await get(owner, 'watch', watch.id);
      assert.equal(saved?.observationVersion, 1);
      assert.equal(saved?.monitorState, status === 'uncertain' ? 'delivery_uncertain' : 'watching');
    } finally { fake.close(); }
  }
});

test('accepted watch alerts are not resent after receipt or baseline persistence fails', async () => {
  for (const failure of ['receipt', 'baseline'] as const) {
    const fake = await fixture();
    const originalRun = D1Statement.prototype.run;
    let injected = false;
    try {
      const source = await put(owner, 'source', { title: 'Watch receipt source', content: 'Before', status: 'ready', accessStatus: 'available' });
      const watch = await createFollowup(owner, { title: 'Watch receipt test', kind: 'watch', sourceId: source.id, dueAt: now - 1000 });
      await put(owner, 'source', { ...source, content: 'After' }, source.id);
      D1Statement.prototype.run = async function () {
        const first = String(this.values[0]);
        const receipt = failure === 'receipt' && first.includes('"status":"sent"') && String(this.values[2]).startsWith(`watch-delivery:${watch.id}:`);
        const baseline = failure === 'baseline' && this.sql.includes("kind='watch'") && first.includes('"observationVersion":1') && first.includes('lastNotifiedHash');
        if (!injected && (receipt || baseline)) { injected = true; throw new Error('fixture persistence failure after accepted send'); }
        return originalRun.call(this);
      };
      const quiet = { start: '00:00', end: '00:00' };
      assert.equal(await checkDueWatches(owner, now, 'UTC', quiet), 1, failure);
      assert.equal(injected, true, failure);
      assert.equal(await checkDueWatches(owner, now + 61 * 60_000, 'UTC', quiet), 0, failure);
      assert.equal(telegramCalls.filter(call => call.method === 'sendMessage').length, 1, failure);
      const saved=await get(owner,'watch',watch.id);
      assert.equal(saved?.monitorState, failure === 'receipt' ? 'delivery_uncertain' : 'watching', failure);
    } finally { D1Statement.prototype.run = originalRun; fake.close(); }
  }
});

test('an evening watch defers once to tomorrow morning and sends after quiet hours',async()=>{
  const fake = await fixture();
  try {
    const night = Date.parse('2026-11-16T22:15:00Z');
    const morning = Date.parse('2026-11-17T07:00:00Z');
    const source = await put(owner, 'source', { title:'Updates', content:'Before', status:'ready' });
    const watch = await createFollowup(owner, {title:'Evening quiet watch',kind:'watch',sourceId:source.id,dueAt:night-1000});
    await put(owner,'source',{...source,content:'After'},source.id);
    assert.equal(await checkDueWatches(owner,night,'Europe/London'),0);
    assert.equal((await get(owner,'watch',watch.id))?.dueAt,morning);
    assert.equal(await checkDueWatches(owner,morning-60_000,'Europe/London'),0);
    assert.equal(await checkDueWatches(owner,morning,'Europe/London'),1);
    assert.equal(telegramCalls.filter(call=>call.method==='sendMessage').length,1);
  } finally { fake.close(); }
});

test('an unfinished commitment can receive a new reminder once after its first reminder was delivered', async t => {
  const fake = await fixture();
  const clock = Date.now();
  const hours = { start: '00:00', end: '00:00' };
  t.mock.method(Date, 'now', () => clock);
  try {
    const task = await put(owner, 'followup', {
      kind: 'followup', status: 'active', title: 'Send the group slides',
      dueAt: clock, commitment: { person: 'Maya', conversationId: 'project' },
    });
    assert.equal(await deliverDueFollowups(owner, clock, 'UTC', hours), 1);
    const until = clock + 3600000;
    assert.equal(await snoozeFollowup('other-owner', task.id, until), null);
    await snoozeFollowup(owner, task.id, until);
    await snoozeFollowup(owner, task.id, until);
    assert.equal(await deliverDueFollowups(owner, until - 1, 'UTC', hours), 0);
    assert.equal(await deliverDueFollowups(owner, until, 'UTC', hours), 1);
    assert.equal(await deliverDueFollowups(owner, until + 1, 'UTC', hours), 0);
    assert.equal((await get(owner, 'followup', task.id))?.commitment.person, 'Maya');
  } finally { fake.close(); }
});

test('snooze fences competing revisions, terminal states and an unresolved Telegram send', async () => {
  const fake = await fixture();
  try {
    const start = Date.now(), first = start + 60000, next = start + 120000;
    const task = await createFollowup(owner, { title: 'Decide on the workshop', dueAt: start });
    await snoozeFollowup(owner, task.id, first, 0);
    await assert.rejects(() => snoozeFollowup(owner, task.id, next, 0), /reminder changed/i);
    await keySet('followup-delivery:' + task.id + ':revision:1', JSON.stringify({status:'sending',startedAt:start}));
    await assert.rejects(() => snoozeFollowup(owner, task.id, next, 1), /delivery is unresolved/i);
    await keySet('followup-delivery:' + task.id + ':revision:1', JSON.stringify({status:'uncertain',startedAt:start}));
    await assert.rejects(() => snoozeFollowup(owner, task.id, next, 1), /delivery is unresolved/i);
    const stopped = await stopFollowup(owner,task.id);
    assert.equal(stopped?.status, 'stopped');
    await assert.rejects(() => snoozeFollowup(owner, task.id, next, 1), /no longer active/i);
    assert.equal((await get(owner,'followup',task.id))?.snoozedUntil,first);
  } finally { fake.close(); }
});

test('two independently pinned fixture workspaces schedule one private Telegram brief each and keep destinations and evidence isolated', async t => {
  const first=await fixture(), second=new D1Fixture();
  t.after(()=>{first.close();second.close();});
  const {ownerForUser}=await import('../lib/oron/auth.ts');
  const accounts=[
    {database:first,id:'student-fixture-a',chat:'telegram-fixture-a',marker:'exam-room-amber'},
    {database:second,id:'student-fixture-b',chat:'telegram-fixture-b',marker:'seminar-room-violet'},
  ];
  const user=(id:string)=>({userId:id,displayName:id,email:id+'@example.test',fullName:null});
  const use=(account:typeof accounts[number])=>{runtimeEnv.DB=account.database as unknown as D1Database;};
  const now=Date.parse('2026-11-25T12:00:00Z');
  for(const account of accounts){
    use(account);
    await keySet('owner',account.id);
    await ownerForUser(user(account.id));
    await put(account.id,'memory',{text:account.marker},'same-record-id');
    await saveSettings(account.id,{telegramChatId:account.chat,telegramUserId:account.id,briefEnabled:true,briefTime:'08:00',timeZone:'UTC',quietHours:{start:'22:00',end:'07:00'},schedulerConnected:true});
  }
  (globalThis as Record<string,unknown>).__oronTestAsk=async(actor:string)=>{
    const source=await get(actor,'memory','same-record-id');
    assert.ok(source);
    return {reply:{summary:String(source.text),sections:[],sources:[],followUp:null}};
  };
  for(const [index,account] of accounts.entries()){
    use(account);
    const other=accounts[1-index];
    await assert.rejects(()=>ownerForUser(user(other.id)),{status:403});
    assert.equal(await get(other.id,'memory','same-record-id'),null);
    assert.equal((await tickScheduled(account.id,now)).brief,'sent');
    assert.equal((await tickScheduled(account.id,now+60_000)).brief,'sent');
    assert.equal(await keyGet('brief-run:'+other.id+':2026-11-25'),null);
  }
  const sends=telegramCalls.filter(call=>call.method==='sendMessage').map(call=>call.payload);
  assert.equal(sends.length,2);
  for(const [index,account] of accounts.entries()){
    const recipients=sends.filter(payload=>payload.chat_id===account.chat);
    assert.equal(recipients.length,1);
    assert.ok(String(recipients[0].text).includes(account.marker));
    assert.ok(!String(recipients[0].text).includes(accounts[1-index].marker));
  }
});

for(const transition of ['preference','connection'] as const)test('historical Google refresh authority fences '+transition,async t=>{
 const fake=await fixture();t.after(()=>fake.close());
 const key='settings:'+owner;
 const priorEnv={...runtimeEnv};
 Object.assign(runtimeEnv,{TOKEN_ENCRYPTION_KEY:btoa('q'.repeat(32)),GOOGLE_CLIENT_ID:'oauth-fixture-client',GOOGLE_CLIENT_SECRET:'oauth-fixture-secret'});
 t.after(()=>{for(const name of ['TOKEN_ENCRYPTION_KEY','GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET'])runtimeEnv[name]=priorEnv[name];});
 const token=(await seal('expired-fixture-access',owner));
 const refresh=await seal('prior-fixture-refresh',owner);
 const before={googleAccessToken:token,googleRefreshToken:refresh,googleExpires:0,googleConnectionId:'fixture-previous',theme:'light',quietHours:{start:'23:00',end:'07:00'}};
 const prefs={...before,theme:'dark',quietHours:{start:'21:00',end:'08:00'}};
 const replacement={...prefs,googleConnectionId:'fixture-updated',googleAccessToken:await seal('authorized-fixture-access',owner),googleRefreshToken:await seal('authorized-fixture-refresh',owner),googleExpires:Date.now()+3_600_000};
 await saveSettings(owner,before);
 const exchanges:string[]=[];
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  exchanges.push(String(input));
  if(new URLSearchParams(String(init?.body)).get('refresh_token')!=='prior-fixture-refresh')throw Error('Unexpected fixture refresh credential');
  await saveSettings(owner,transition==='preference'?prefs:replacement);
  return transition==='preference'?Response.json({access_token:'replacement-fixture-access',expires_in:3600}):
   Response.json({error:'invalid_grant'},{status:400});
 });
 const result=await googleToken(owner).then(value=>({value}),error=>({status:error.status,code:error.code}));
 assert.deepEqual(exchanges,['https://oauth2.googleapis.com/token']);
 const stored=JSON.parse((await keyGet(key))!);
 assert.equal(stored.theme,prefs.theme);assert.deepEqual(stored.quietHours,prefs.quietHours);
 if(transition==='preference'){
  assert.deepEqual(result,{value:'replacement-fixture-access'});
  assert.equal(await unseal(stored.googleAccessToken,owner),'replacement-fixture-access');
  assert.equal(stored.googleRefreshToken,refresh);
 }else{
  assert.deepEqual(stored,replacement);
  assert.deepEqual(result,{status:409,code:'connection_settings_changed'});
 }
});
