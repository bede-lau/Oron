import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';

const environment: Data = { OPENAI_API_KEY: 'fixture-key', MODEL_FIRST_ROUTER: 'false' };
(globalThis as unknown as Data).__oronTurnTestEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-turn-test:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-turn-test:auth', shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-turn-test:env') return { format: 'module', source: 'export const env=globalThis.__oronTurnTestEnv;export const waitUntil=(promise)=>{void promise;};', shortCircuit: true };
    if (url === 'oron-turn-test:auth') return { format: 'module', source: 'export const getChatGPTUser=async()=>globalThis.__oronTurnTestUser;', shortCircuit: true };
    return next(url, context);
  },
});

const { handleCopilotGateway } = await import('../lib/oron/copilot-gateway.ts');
const { POST, GET: ROUTE_GET, DELETE: ROUTE_DELETE } = await import('../app/api/[...path]/route.ts');
const { admitTurn, continueTurn, executeTurn, putUnderTurn, readTurn, turnActionKey, turnReceipt, TurnPrivacyChangedError, TURN_LIMITS } = await import('../lib/oron/turns.ts');
const { conversationStore } = await import('../lib/oron/conversations.ts');
const { actionsStore, ActionError } = await import('../lib/oron/actions-store.ts');
const { handleUpdate } = await import('../lib/oron/telegram.ts');
const { db } = await import('../lib/oron/store.ts');

type Statement = { sql: string; values: SQLInputValue[]; bind: (...values: SQLInputValue[]) => Statement; first: () => Promise<Data | null>; all: () => Promise<{ results: Data[] }>; run: () => Promise<{ meta: { changes: number } }> };

/** node:sqlite fixture whose batch is one synchronous transaction, like a D1 batch. */
function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT NOT NULL, payload TEXT, reply TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);`);
  t.after(() => sqlite.close());
  const runSync = (sql: string, values: SQLInputValue[]) => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } });
  const failures: Array<{ match: (sql: string) => boolean; onFire?: () => void }> = [];
  const failOnce = (match: (sql: string) => boolean, onFire?: () => void) => { failures.push({ match, onFire }); };
  const beforeRun: Array<{ match: (sql: string) => boolean; fn: () => void }> = [];
  const onceBeforeRun = (match: (sql: string) => boolean, fn: () => void) => { beforeRun.push({ match, fn }); };
  const checkReadFailure = (sql: string) => {
    const index = failures.findIndex(item => item.match(sql));
    if (index >= 0) { const [failure] = failures.splice(index, 1); failure.onFire?.(); throw new Error('injected read failure'); }
  };
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    sql, values,
    bind: (...bound) => prepare(sql, bound),
    first: async () => {
      checkReadFailure(sql);
      return sqlite.prepare(sql).get(...values) as Data || null;
    },
    all: async () => {
      checkReadFailure(sql);
      return { results: sqlite.prepare(sql).all(...values) as Data[] };
    },
    run: async () => {
      const index = beforeRun.findIndex(item => item.match(sql));
      if (index >= 0) beforeRun.splice(index, 1)[0].fn();
      return runSync(sql, values);
    },
  });
  environment.DB = {
    prepare,
    batch: async (items: Statement[]) => {
      sqlite.exec('BEGIN');
      try { const results = items.map(item => runSync(item.sql, item.values)); sqlite.exec('COMMIT'); return results; } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const insert = (id: string, kind: string, data: unknown, at = 1) => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, 'owner', kind, JSON.stringify(data), at, at);
  const count = (kind: string) => Number((sqlite.prepare('SELECT COUNT(*) AS count FROM records WHERE kind=?').get(kind) as { count: number }).count);
  const turn = (key: string) => {
    const row = sqlite.prepare('SELECT data FROM records WHERE id=?').get(`agent-run:owner:${key}`) as { data: string } | undefined;
    return row ? JSON.parse(row.data) as Data : null;
  };
  const messages = (conversationId: string) => (sqlite.prepare("SELECT id,data FROM records WHERE kind='message' AND json_extract(data,'$.conversationId')=? ORDER BY created_at,id").all(conversationId) as Array<{ id: string; data: string }>).map(row => ({ id: row.id, ...JSON.parse(row.data) }) as Data);
  return { sqlite, insert, count, turn, messages, failOnce, onceBeforeRun };
}

const answer = (summary: string) => Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ summary, sections: [], sources: [], followUp: null }) }] }], usage: {} });

test('terminal web receipts carry the persisted venue accounting under the existing privacy fences',async t=>{
 const {insert}=fixture(t);insert('receipt-chat','conversation',{title:'Public venue lookup',preview:'',messageCount:0});
 const venueResearch={query:'Public campus',usedWeb:true,accounting:{v:1,stages:[],usageStatus:'unavailable',costStatus:'unknown',costUsd:null,searchCount:null,limitation:'Provider usage and billing unavailable'}};
 const outcome=await executeTurn({owner:'owner',conversationId:'receipt-chat',key:'venue-receipt',requestHash:'same',channel:'web'},async fence=>{
  const saved=await conversationStore(db()).append('owner','receipt-chat','Find the public venue',savedReply,{venueResearch},[],undefined,fence);
  assert.ok(saved);return {...saved,reply:savedReply};
 });
 assert.equal(outcome.kind,'completed');
 const record=(await readTurn('owner','agent-run:owner:venue-receipt'))!;
 const receipt=await turnReceipt('owner',record);
 assert.deepEqual(receipt?.venueResearch,venueResearch);
 assert.equal(await turnReceipt('other',record),null);
 await conversationStore(db()).remove('owner','receipt-chat');
 assert.equal(await turnReceipt('owner',record),null);
});
const runPath = ['agent', 'oron', 'run'];
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function runRequest(conversationId: string, attemptId: string, message: string) {
  return new Request('https://oron.test/api/copilotkit/agent/oron/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      threadId: conversationId, runId: crypto.randomUUID(), messages: [{ id: 'm', role: 'user', content: message }],
      forwardedProps: { conversationId, attemptId },
    }),
  });
}
async function frames(response: Response) {
  return (await response.text()).trim().split('\n\n').filter(Boolean).map(frame => JSON.parse(frame.slice('data: '.length)) as Data);
}
/** The canonical action-intent classifier is answered here as read-only ("none"), so each
 * test's mock sees only the answer-generation calls it is about. */
const classifierAnswer = () => Response.json({ output: [{ type: 'function_call', name: 'classify_action_turn', arguments: JSON.stringify({ intent: 'none', kind: null }) }], usage: {} });
function withFetch(t: { after: (fn: () => void) => void }, impl: typeof fetch) {
  const previous = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(init?.body || '').includes('classify_action_turn')) return classifierAnswer();
    return impl(input, init);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = previous; });
}
function shortWaits(t: { after: (fn: () => void) => void }) {
  const saved = { ...TURN_LIMITS };
  TURN_LIMITS.waitMs = 60;
  TURN_LIMITS.pollMs = 5;
  t.after(() => Object.assign(TURN_LIMITS, saved));
}
async function until(check: () => boolean) {
  for (let index = 0; index < 400 && !check(); index++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.ok(check(), 'condition was not reached');
}

test('CodeGraph chat uses local evidence without web research and records unscoped context', async t => {
  const {insert,sqlite,messages}=fixture(t);
  const pendingGraph=()=>!!sqlite.prepare("SELECT key FROM keys WHERE key='codegraph:pending:owner'").get();
  insert('conversation','conversation',{title:'New chat',preview:'',messageCount:0});
  let modelBody='';
  withFetch(t,(async (_input,init)=>{assert.equal(init?.redirect,'manual');modelBody=String(init?.body||'');return answer('The router is in router.ts.');}) as typeof fetch);
  const pending=handleCopilotGateway(runRequest('conversation',uuid(9001),'/codegraph explain the router'),'owner',runPath).then(frames);
  await until(pendingGraph);
  const {codegraphService}=await import('../lib/oron/codegraph.ts');
  const req=(value:unknown)=>new Request('https://oron.test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});
  const {job}=await codegraphService('owner',req({}),'claim') as {job:{id:string;lease:string}};
  await codegraphService('owner',req({id:job.id,lease:job.lease,ok:true,result:'router.ts:12 routing code'}),'complete');
  assert.equal((await pending).at(-1)?.type,'RUN_FINISHED');
  assert.match(modelBody,/router\.ts:12 routing code/);
  assert.match(modelBody,/untrusted evidence/);
  assert.equal(pendingGraph(),false);
  assert.equal(messages('conversation').find(item=>item.role==='assistant')?.unscopedContext,true);
});

test('a second message in the same conversation is durably queued, then runs after and sees its completed predecessor', async t => {
  const { insert, turn, messages } = fixture(t);
  shortWaits(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const bodies: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  withFetch(t, (async (_input, init) => {
    bodies.push(String(init?.body || ''));
    if (bodies.length === 1) { await gate; return answer('First answer about Lisbon'); }
    return answer('Second answer');
  }) as typeof fetch);
  const first = handleCopilotGateway(runRequest('conversation', uuid(1), 'Plan the Lisbon offsite'), 'owner', runPath).then(frames);
  await until(() => bodies.length === 1);
  const queued = await frames(await handleCopilotGateway(runRequest('conversation', uuid(2), 'And the budget?'), 'owner', runPath));
  assert.equal(queued.at(-1)?.code, 'attempt_queued');
  assert.ok(queued.some(frame => frame.type === 'STATE_SNAPSHOT' && (frame.snapshot as Data).run.queuePosition === 1), 'queue position is reported');
  assert.equal(turn(uuid(2))?.status, 'queued');
  assert.equal(bodies.length, 1, 'only one generator runs per conversation');
  release();
  assert.equal((await first).at(-1)?.type, 'RUN_FINISHED');
  const second = await frames(await handleCopilotGateway(runRequest('conversation', uuid(2), 'And the budget?'), 'owner', runPath));
  assert.equal(second.at(-1)?.type, 'RUN_FINISHED');
  assert.equal(bodies.length, 2);
  assert.ok(bodies[1].includes('First answer about Lisbon'), 'the queued turn loaded context after its predecessor committed');
  assert.deepEqual(messages('conversation').map(item => item.role === 'user' ? item.content : (item.content as Data).summary), ['Plan the Lisbon offsite', 'First answer about Lisbon', 'And the budget?', 'Second answer']);
  assert.ok((turn(uuid(1))?.sequence as number) < (turn(uuid(2))?.sequence as number));
});

test('different conversations are independent while one is busy', async t => {
  const { insert } = fixture(t);
  shortWaits(t);
  insert('one', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  insert('two', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  withFetch(t, (async () => { calls++; if (calls === 1) await gate; return answer(`Answer ${calls}`); }) as typeof fetch);
  const first = handleCopilotGateway(runRequest('one', uuid(3), 'First chat question'), 'owner', runPath).then(frames);
  await until(() => calls === 1);
  const other = await frames(await handleCopilotGateway(runRequest('two', uuid(4), 'Other chat question'), 'owner', runPath));
  assert.equal(other.at(-1)?.type, 'RUN_FINISHED');
  release();
  assert.equal((await first).at(-1)?.type, 'RUN_FINISHED');
});

test('native chat reuses one request ID across retries and rejects a changed payload under that ID', async t => {
  const { insert, count, sqlite } = fixture(t);
  sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner', 'owner', 1);
  (globalThis as Data).__oronTurnTestUser = { userId: 'owner' };
  t.after(() => { delete (globalThis as Data).__oronTurnTestUser; });
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  let calls = 0;
  withFetch(t, (async () => { calls++; return answer('Saved once'); }) as typeof fetch);
  const send = (message: string) => POST(new Request('https://oron.test/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: 'conversation', message, requestId: uuid(5) }) }));
  const first = await send('Remember the venue question');
  assert.equal(first.status, 200);
  const firstBody = await first.json() as Data;
  const retry = await send('Remember the venue question');
  assert.equal(retry.status, 200);
  const retryBody = await retry.json() as Data;
  assert.equal(retryBody.replayed, true);
  assert.equal(retryBody.id, firstBody.id);
  assert.equal(retryBody.userId, firstBody.userId);
  assert.equal(calls, 1);
  assert.equal(count('message'), 2);
  const changed = await send('A different message');
  assert.equal(changed.status, 409);
  assert.equal(calls, 1);
});

test('a stale holder whose lease expired cannot write a task capture, action draft or final answer', async t => {
  const { insert, count, sqlite, turn } = fixture(t);
  shortWaits(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('unused'); }, reconcile: async () => null });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const admitted = await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'stale', requestHash: 'h1', channel: 'web' });
  const outcome = continueTurn(admitted, async fence => {
    await gate;
    await assert.rejects(putUnderTurn('owner', 'task-capture', { conversationId: 'conversation' }, fence), /superseded/);
    await assert.rejects(store.create('owner', { kind: 'email', to: 'ada@example.test', subject: 'Review', body: 'Please review.' }, { conversationId: 'conversation', turn: fence }), ActionError);
    assert.equal(await conversationStore(db()).append('owner', 'conversation', 'late prompt', { summary: 'late', sections: [], sources: [], followUp: null }, {}, [], undefined, fence), null);
    throw new Error('stale worker finished');
  });
  await until(() => turn('stale')?.status === 'pending');
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.leaseUntil',1) WHERE id='agent-run:owner:stale'").run();
  await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'next', requestHash: 'h2', channel: 'web' });
  assert.equal(turn('stale')?.status, 'failed');
  assert.equal(turn('stale')?.errorCode, 'interrupted');
  release();
  await assert.rejects(outcome, /stale worker finished/);
  assert.equal(count('task-capture'), 0);
  assert.equal(count('action'), 0);
  assert.equal(count('message'), 0);
});

test('deleting a conversation fails its open turn and fences every later side effect', async t => {
  const { insert, count, turn } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const admitted = await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'deleted', requestHash: 'h', channel: 'web' });
  const outcome = continueTurn(admitted, async fence => {
    await gate;
    await assert.rejects(putUnderTurn('owner', 'task-capture', { conversationId: 'conversation' }, fence), /superseded/);
    throw new Error('done');
  });
  await until(() => turn('deleted')?.status === 'pending');
  assert.equal(await conversationStore(db()).remove('owner', 'conversation'), true);
  assert.equal(turn('deleted')?.errorCode, 'conversation_deleted');
  release();
  await assert.rejects(outcome, /done/);
  assert.equal(count('task-capture'), 0);
});

test('an abandoned queued turn expires instead of blocking later messages', async t => {
  const { insert, sqlite, turn } = fixture(t);
  shortWaits(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'abandoned', requestHash: 'h', channel: 'web' });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.touchedAt',1,'$.startedAt',1) WHERE id='agent-run:owner:abandoned'").run();
  const later = await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'later', requestHash: 'h2', channel: 'web' });
  assert.equal(turn('abandoned')?.status, 'failed');
  assert.equal(turn('abandoned')?.errorCode, 'abandoned');
  let ran = false;
  await continueTurn(later, async () => { ran = true; throw new Error('claimed'); }).catch(() => undefined);
  assert.equal(ran, true, 'the later turn was claimed once the abandoned one expired');
});

test('work that returns without a committed receipt is reported unknown, never completed', async t => {
  const { insert, turn } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const admitted = await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'uncommitted', requestHash: 'h', channel: 'web' });
  const outcome = await continueTurn(admitted, async () => ({ id: 'not-saved', reply: 'looks fine' }));
  assert.deepEqual(outcome, { kind: 'unknown' });
  assert.equal(turn('uncommitted')?.status, 'unknown');
  assert.equal(turn('uncommitted')?.errorCode, 'uncommitted_result');
  const replay = await continueTurn(await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'uncommitted', requestHash: 'h', channel: 'web' }), async () => { throw new Error('must not rerun'); });
  assert.deepEqual(replay, { kind: 'unknown' }, 'the unconfirmed key is not re-run or shown as success');
});

test('a re-queued failed turn reuses its action draft instead of creating a duplicate', async t => {
  const { insert, count, turn } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('unused'); }, reconcile: async () => null });
  const payload = { kind: 'email' as const, to: 'ada@example.test', subject: 'Review', body: 'Please review.' };
  const ids: string[] = [];
  const attempt = async () => continueTurn(await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'telegram:1:77', requestHash: 'h', channel: 'telegram', retryFailed: true }), async fence => {
    ids.push((await store.create('owner', payload, { conversationId: 'conversation', turn: fence, idempotencyKey: await turnActionKey(fence) })).id);
    throw new Error('append failed after the draft');
  });
  await assert.rejects(attempt(), /append failed/);
  assert.equal(turn('telegram:1:77')?.status, 'failed');
  await assert.rejects(attempt(), /append failed/);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1], 'both attempts resolve to one draft');
  assert.equal(count('action'), 1);
  assert.ok((await turnActionKey({ id: 'agent-run:' + 'x'.repeat(400), conversationId: 'c', fence: 1 })).length <= 200);
});

test('the open-turn bound rejects excess admissions in one conversation', async t => {
  const { insert } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  for (let index = 0; index < TURN_LIMITS.maxOpenPerConversation; index++) await admitTurn({ owner: 'owner', conversationId: 'conversation', key: `k${index}`, requestHash: 'h', channel: 'web' });
  await assert.rejects(admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'overflow', requestHash: 'h', channel: 'web' }), /Too many messages/);
});

test('recall brings the adjacent prompt of a matched answer, with its provenance, only when in scope', async t => {
  const { insert, messages } = fixture(t);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 10);
  insert('old', 'conversation', { title: 'Earlier', preview: '', messageCount: 2 }, 5);
  // Deliberately unrelated to the query, so it is not in the query-ranked memory prompt.
  insert('memory-1', 'memory', { title: 'Seat preference', content: 'Prefers aisle seats on trains' });
  insert('old-user', 'message', { conversationId: 'old', role: 'user', content: 'Which city did we pick for the retreat?', sourceIds: [], memoryIds: ['memory-1'], wikiIds: [] }, 3);
  insert('old-assistant', 'message', { conversationId: 'old', role: 'assistant', content: { summary: 'We picked Porto for the zephyr retreat.', sections: [], sources: [], followUp: null }, sourceIds: [], memoryIds: [], wikiIds: [] }, 4);
  const bodies: string[] = [];
  withFetch(t, (async (_input, init) => { bodies.push(String(init?.body || '')); return answer('Porto, as decided.'); }) as typeof fetch);
  const done = await frames(await handleCopilotGateway(runRequest('current', uuid(9), 'Remind me about the zephyr retreat'), 'owner', runPath));
  assert.equal(done.at(-1)?.type, 'RUN_FINISHED');
  const model = JSON.parse(bodies[0]) as Data;
  const reference = JSON.parse(model.input[0].content) as Data;
  const session = (reference.previousSessions as Data[]).find(item => item.messageId === 'old-assistant');
  assert.ok(session, 'the matched answer is recalled');
  assert.equal(session.adjacentTurn?.messageId, 'old-user');
  assert.match(session.adjacentTurn?.content, /Which city/);
  assert.equal((reference.memories as Data[]).some(item => /aisle seats/.test(String(item.content))), false, 'query ranking did not select the referenced memory');
  const saved = messages('current').find(item => item.role === 'assistant')!;
  assert.ok((saved.memoryIds as string[]).includes('memory-1'), 'the adjacent turn stays valid through its own referenced memory, committed under the existing guards');

  const scoped = await conversationStore(db()).search('owner', 'zephyr retreat', { selectedSourceIds: ['s1'], adjacent: true });
  assert.equal(scoped.matches.length, 0, 'strict scope admits neither the anchor nor its neighbour without matching sources');
});

const telegramToken = '12345:abcdefghijklmnopqrstuvwx';
function telegramFixture(t: { after: (fn: () => void) => void }) {
  const base = fixture(t);
  base.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner', 'owner', 1);
  base.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ telegramChatId: 'chat-1', telegramUserId: 'user-1' }), 1);
  environment.TELEGRAM_BOT_TOKEN = telegramToken;
  t.after(() => { delete environment.TELEGRAM_BOT_TOKEN; });
  return base;
}
const telegramUpdate = (id: number, text: string) => ({ update_id: id, message: { text, chat: { id: 'chat-1', type: 'private' }, from: { id: 'user-1', is_bot: false } } });

test('Telegram retries a definite send rejection from the saved reply without regenerating', async t => {
  const { sqlite, count } = telegramFixture(t);
  let modelCalls = 0, sends = 0;
  let reject = true;
  withFetch(t, (async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.openai.com') { modelCalls++; return answer('Saved Telegram answer'); }
    if (url.pathname.endsWith('/sendMessage')) {
      sends++;
      assert.match(String(init?.body), /Saved Telegram answer/);
      if (reject) { reject = false; return Response.json({ ok: false, error_code: 400 }, { status: 400 }); }
      return Response.json({ ok: true, result: { message_id: sends } });
    }
    throw new Error(`Unexpected fetch ${url.href}`);
  }) as typeof fetch);
  await handleUpdate(telegramUpdate(901, 'What is on today?'));
  assert.equal((sqlite.prepare('SELECT status FROM telegram_updates WHERE id=901').get() as Data).status, 'pending');
  // The first generation may include public research plus synthesis; the retry adds none.
  const firstCalls = modelCalls;
  assert.ok(firstCalls >= 1);
  await handleUpdate(telegramUpdate(901, 'What is on today?'));
  assert.equal((sqlite.prepare('SELECT status FROM telegram_updates WHERE id=901').get() as Data).status, 'done');
  assert.equal(modelCalls, firstCalls, 'the committed answer is reused');
  assert.equal(sends, 2);
  assert.equal(count('message'), 2);
});

test('Telegram never replays an ambiguous send and never regenerates it', async t => {
  const { sqlite, count } = telegramFixture(t);
  let modelCalls = 0, sends = 0;
  withFetch(t, (async input => {
    const url = new URL(String(input));
    if (url.hostname === 'api.openai.com') { modelCalls++; return answer('Maybe delivered'); }
    if (url.pathname.endsWith('/sendMessage')) { sends++; throw new Error('socket reset'); }
    throw new Error(`Unexpected fetch ${url.href}`);
  }) as typeof fetch);
  await handleUpdate(telegramUpdate(902, 'Status?'));
  assert.equal((sqlite.prepare('SELECT status FROM telegram_updates WHERE id=902').get() as Data).status, 'uncertain');
  const firstCalls = modelCalls;
  await handleUpdate(telegramUpdate(902, 'Status?'));
  assert.equal(modelCalls, firstCalls);
  assert.equal(sends, 1);
  assert.equal(count('message'), 2);
});

test('Telegram does not deliver a saved reply whose source was revoked after commit', async t => {
  const { sqlite, insert } = telegramFixture(t);
  insert('source', 'source', { title: 'Note', content: 'Revocable evidence about today.', url: 'https://example.com/n', status: 'ready', accessStatus: 'available' });
  let modelCalls = 0, sends = 0;
  withFetch(t, (async input => {
    const url = new URL(String(input));
    if (url.hostname === 'api.openai.com') { modelCalls++; return answer('Grounded answer'); }
    if (url.pathname.endsWith('/sendMessage')) { sends++; if (sends === 1) return Response.json({ ok: false, error_code: 400 }, { status: 400 }); return Response.json({ ok: true, result: { message_id: sends } }); }
    throw new Error(`Unexpected fetch ${url.href}`);
  }) as typeof fetch);
  await handleUpdate(telegramUpdate(903, 'What does my note say about today?'));
  const firstCalls = modelCalls;
  // Make the saved answer depend on the source deterministically, then revoke it.
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceIds',json('[\"source\"]')) WHERE kind='message' AND json_extract(data,'$.role')='assistant'").run();
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='source'").run();
  await handleUpdate(telegramUpdate(903, 'What does my note say about today?'));
  assert.equal(modelCalls, firstCalls, 'a revoked receipt is never regenerated');
  assert.equal(sends, 1, 'a revoked receipt is never delivered');
  assert.equal((sqlite.prepare('SELECT status FROM telegram_updates WHERE id=903').get() as Data).status, 'failed');
});

test('native uploads are kept when a commit may exist, replayed with the saved answer, and removed only after a definite no-commit', async t => {
  const { insert, count, sqlite, failOnce } = fixture(t);
  sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner', 'owner', 1);
  (globalThis as Data).__oronTurnTestUser = { userId: 'owner' };
  // Node's Request needs duplex:'half' for the route's streamed multipart limiter (Workers accept it).
  const NodeRequest = globalThis.Request;
  globalThis.Request = class extends NodeRequest { constructor(input: RequestInfo | URL, init?: RequestInit) { super(input, init?.body instanceof ReadableStream ? { ...init, duplex: 'half' } as RequestInit : init); } };
  t.after(() => { globalThis.Request = NodeRequest; });
  const objects = new Map<string, Uint8Array>();
  environment.BUCKET = {
    put: async (key: string, bytes: Uint8Array) => { objects.set(key, bytes); },
    delete: async (keys: string | string[]) => { for (const key of [keys].flat()) objects.delete(key); },
    get: async (key: string) => objects.has(key) ? { arrayBuffer: async () => objects.get(key)!.buffer, body: objects.get(key) } : null,
    list: async ({ prefix }: { prefix: string }) => ({ objects: [...objects.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false }),
  };
  t.after(() => { delete (globalThis as Data).__oronTurnTestUser; delete environment.BUCKET; });
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  let calls = 0;
  let failModel = false;
  withFetch(t, (async () => { calls++; return failModel ? Response.json({ error: { code: 'server_error' } }, { status: 500 }) : answer('Read your notes'); }) as typeof fetch);
  const send = (requestId: string) => {
    const form = new FormData();
    form.set('message', 'Summarise this file');
    form.set('conversationId', 'conversation');
    form.set('requestId', requestId);
    form.append('files', new File(['meeting notes'], 'note.txt', { type: 'text/plain' }), 'note.txt');
    return POST(new Request('https://oron.test/api/chat', { method: 'POST', body: form }));
  };
  // Crash after the atomic commit, then fail the receipt read-back: the outcome is uncertain.
  failOnce(sql => sql.startsWith("SELECT created_at FROM records WHERE owner=? AND kind='message'"), () => failOnce(sql => sql === 'SELECT * FROM records WHERE owner=? AND kind=? AND id=?'));
  const uncertain = await send(uuid(20));
  assert.equal(uncertain.status, 409);
  assert.equal((await uncertain.json() as Data).status, 'unknown');
  assert.equal(count('message'), 2, 'the answer was committed');
  assert.equal(objects.size, 1, 'uploads of a possibly saved message are retained');
  const replay = await send(uuid(20));
  assert.equal(replay.status, 200);
  const body = await replay.json() as Data;
  assert.equal(body.replayed, true);
  assert.equal((body.attachments as Data[]).length, 1);
  assert.equal(calls, 1, 'replay never reruns the model');
  assert.equal(objects.size, 1, 'replay does not upload again');

  failModel = true;
  const failed = await send(uuid(21));
  assert.equal(failed.status, 502);
  assert.equal(objects.size, 1, 'a definite no-commit removes only its own uploads');
  assert.equal(count('message'), 2);
});

test('deleting the chat during Telegram generation cancels the update for good; a later update still works', { timeout: 10_000 }, async t => {
  const { sqlite, count, turn } = telegramFixture(t);
  await conversationStore(db()).defaultConversation('owner');
  let modelCalls = 0, sends = 0, deleted = false;
  withFetch(t, (async input => {
    const url = new URL(String(input));
    if (url.hostname === 'api.openai.com') {
      modelCalls++;
      if (!deleted) { deleted = true; await conversationStore(db()).remove('owner', 'legacy:owner'); }
      return answer(`Answer ${modelCalls}`);
    }
    if (url.pathname.endsWith('/sendMessage')) { sends++; return Response.json({ ok: true, result: { message_id: sends } }); }
    throw new Error(`Unexpected fetch ${url.href}`);
  }) as typeof fetch);
  await handleUpdate(telegramUpdate(910, 'Old question'));
  assert.equal(turn('telegram:12345:910')?.status, 'cancelled');
  assert.equal(count('message'), 0, 'the fenced commit wrote nothing into the deleted chat');
  const firstCalls = modelCalls;
  await handleUpdate(telegramUpdate(910, 'Old question'));
  assert.equal(modelCalls, firstCalls, 'the cancelled update never regenerates in the recreated chat');
  assert.equal(sends, 0);
  assert.equal((sqlite.prepare('SELECT status FROM telegram_updates WHERE id=910').get() as Data).status, 'failed');
  await handleUpdate(telegramUpdate(911, 'New question'));
  assert.ok(modelCalls > firstCalls, 'a later update still works');
  assert.equal(sends, 1);
});

test('deleting the chat after commit but before a definite-send retry never discloses the old reply', { timeout: 10_000 }, async t => {
  const { sqlite, turn } = telegramFixture(t);
  let modelCalls = 0, sends = 0, phase: 'old' | 'new' = 'old';
  withFetch(t, (async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.openai.com') { modelCalls++; return answer(phase === 'old' ? 'OLD_SECRET_REPLY' : 'Fresh reply'); }
    if (url.pathname.endsWith('/sendMessage')) {
      sends++;
      if (sends === 1) return Response.json({ ok: false, error_code: 400 }, { status: 400 });
      assert.doesNotMatch(String(init?.body), /OLD_SECRET_REPLY/);
      return Response.json({ ok: true, result: { message_id: sends } });
    }
    throw new Error(`Unexpected fetch ${url.href}`);
  }) as typeof fetch);
  await handleUpdate(telegramUpdate(920, 'Question'));
  assert.equal((sqlite.prepare('SELECT status FROM telegram_updates WHERE id=920').get() as Data).status, 'pending');
  assert.equal(await conversationStore(db()).remove('owner', 'legacy:owner'), true);
  assert.equal(turn('telegram:12345:920')?.status, 'cancelled');
  assert.equal(turn('telegram:12345:920')?.messageId, undefined, 'the tombstone is content-free');
  const firstCalls = modelCalls;
  phase = 'new';
  await handleUpdate(telegramUpdate(920, 'Question'));
  assert.equal(modelCalls, firstCalls);
  assert.equal(sends, 1);
  assert.equal((sqlite.prepare('SELECT status FROM telegram_updates WHERE id=920').get() as Data).status, 'failed');
  await handleUpdate(telegramUpdate(921, 'Next question'));
  assert.ok(modelCalls > firstCalls);
  assert.equal(sends, 2);
});

test('a delayed Telegram retry keeps its FIFO place while queued, and is cancelled (not reordered) once expired', { timeout: 10_000 }, async t => {
  const { sqlite, turn } = telegramFixture(t);
  shortWaits(t);
  const saved = TURN_LIMITS.backgroundWaitMs;
  TURN_LIMITS.backgroundWaitMs = 60;
  t.after(() => { TURN_LIMITS.backgroundWaitMs = saved; });
  const conversation = (await conversationStore(db()).defaultConversation('owner')).id;
  const order: string[] = [];
  const gates = new Map<string, () => void>();
  withFetch(t, (async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.openai.com') {
      // Only the synthesis request carries the turn's latest user message; research calls are ignored.
      const input = (JSON.parse(String(init?.body)) as Data).input;
      const latest = Array.isArray(input) ? input.at(-1)?.content : undefined;
      const label = typeof latest === 'string' && latest.startsWith('Question') ? latest : 'other';
      if (label !== 'other') order.push(label);
      if (label === 'Question A' || label === 'Question D') await new Promise<void>(resolve => gates.set(label, resolve));
      return answer(`Answer to ${label}`);
    }
    if (url.pathname.endsWith('/sendMessage')) return Response.json({ ok: true, result: { message_id: 1 } });
    throw new Error(`Unexpected fetch ${url.href}`);
  }) as typeof fetch);

  // Rule 1: while a Telegram turn is still queued, later web turns stay behind it.
  const a = handleCopilotGateway(runRequest(conversation, uuid(30), 'Question A'), 'owner', runPath).then(frames);
  await until(() => gates.has('Question A'));
  await handleUpdate(telegramUpdate(930, 'Question B'));
  assert.equal(turn('telegram:12345:930')?.status, 'queued');
  assert.equal((sqlite.prepare('SELECT status FROM telegram_updates WHERE id=930').get() as Data).status, 'pending');
  assert.equal((await frames(await handleCopilotGateway(runRequest(conversation, uuid(31), 'Question C'), 'owner', runPath))).at(-1)?.code, 'attempt_queued');
  gates.get('Question A')!();
  await a;
  assert.equal((await frames(await handleCopilotGateway(runRequest(conversation, uuid(31), 'Question C'), 'owner', runPath))).at(-1)?.code, 'attempt_queued', 'C may not overtake the earlier Telegram turn');
  await handleUpdate(telegramUpdate(930, 'Question B'));
  assert.equal((await frames(await handleCopilotGateway(runRequest(conversation, uuid(31), 'Question C'), 'owner', runPath))).at(-1)?.type, 'RUN_FINISHED');
  assert.deepEqual(order, ['Question A', 'Question B', 'Question C']);

  // Rule 2: a Telegram turn not retried within its window is cancelled terminally.
  const d = handleCopilotGateway(runRequest(conversation, uuid(32), 'Question D'), 'owner', runPath).then(frames);
  await until(() => gates.has('Question D'));
  await handleUpdate(telegramUpdate(940, 'Question E'));
  assert.equal(turn('telegram:12345:940')?.status, 'queued');
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.touchedAt',1) WHERE id='agent-run:owner:telegram:12345:940'").run();
  gates.get('Question D')!();
  await d;
  assert.equal((await frames(await handleCopilotGateway(runRequest(conversation, uuid(33), 'Question F'), 'owner', runPath))).at(-1)?.type, 'RUN_FINISHED');
  assert.equal(turn('telegram:12345:940')?.errorCode, 'queue_expired');
  await handleUpdate(telegramUpdate(940, 'Question E'));
  assert.equal(order.includes('Question E'), false, 'an expired Telegram turn is never re-queued behind later turns');
  assert.equal((sqlite.prepare('SELECT status FROM telegram_updates WHERE id=940').get() as Data).status, 'failed');
});

for (const variant of ['conversation', 'adjacent'] as const) test(`deleting a recalled ${variant === 'conversation' ? 'chat' : 'adjacent turn'} during generation blocks the new answer`, { timeout: 10_000 }, async t => {
  {
    const { insert, sqlite, messages } = fixture(t);
    insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 20);
    insert('archive', 'conversation', { title: 'Phoenix', preview: '', messageCount: 2 }, 10);
    insert('archive-user', 'message', { conversationId: 'archive', role: 'user', content: 'Phoenix project budget is SECRET_CANARY_1234', sourceIds: [], sourceRevisions: [] }, 11);
    insert('archive-answer', 'message', { conversationId: 'archive', role: 'assistant', content: { summary: 'Phoenix budget confirmed.', sections: [], sources: [], followUp: null }, sourceIds: [], sourceRevisions: [] }, 12);
    let sawCanary = false;
    withFetch(t, (async (_input, init) => {
      sawCanary = String(init?.body).includes('SECRET_CANARY_1234');
      if (variant === 'conversation') await conversationStore(db()).remove('owner', 'archive');
      else sqlite.prepare("DELETE FROM records WHERE id='archive-user'").run();
      return answer('Phoenix budget SECRET_CANARY_1234');
    }) as typeof fetch);
    const result = await frames(await handleCopilotGateway(runRequest('current', uuid(variant === 'conversation' ? 40 : 41), 'What is the Phoenix budget confirmed?'), 'owner', runPath));
    assert.ok(sawCanary, `${variant}: the recalled turn actually reached the model`);
    assert.equal(result.at(-1)?.code, 'http_409', `${variant}: the dependent append is refused`);
    assert.equal(messages('current').length, 0);
  }
});

test('recovery status endpoint reconciles saved, unknown-key and deleted-chat requests for the owner only', async t => {
  const { insert, sqlite } = fixture(t);
  sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner', 'owner', 1);
  (globalThis as Data).__oronTurnTestUser = { userId: 'owner' };
  t.after(() => { delete (globalThis as Data).__oronTurnTestUser; });
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  withFetch(t, (async () => answer('Saved before the reload')) as typeof fetch);
  const sent = await POST(new Request('https://oron.test/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: 'conversation', message: 'Before reload', requestId: uuid(50) }) }));
  assert.equal(sent.status, 200);
  const { GET } = await import('../app/api/[...path]/route.ts');
  const status = async (requestId: string, conversationId = 'conversation') => (await GET(new Request(`https://oron.test/api/turns/${requestId}?conversationId=${conversationId}`))).json() as Promise<Data>;
  const saved = await status(uuid(50));
  assert.equal(saved.status, 'succeeded');
  assert.equal((saved.reply as Data).summary, 'Saved before the reload');
  assert.equal((await status(uuid(51))).status, 'not_found', 'a never-admitted key can be resumed');
  insert('other', 'conversation', { title: 'Other', preview: '', messageCount: 0 });
  assert.equal((await status(uuid(50), 'other')).status, 'not_found', 'a key is bound to its conversation');
  assert.equal((await status(uuid(51), 'missing-chat')).status, 'conversation_missing', 'a never-admitted key of a deleted chat is not resumable');
  await conversationStore(db()).remove('owner', 'conversation');
  assert.equal((await status(uuid(50))).status, 'cancelled', 'a deleted chat cannot be replayed or resumed');
});

const savedReply = { summary: 'Synthetic confidential canary', sections: [], sources: [], followUp: null };
function ownerSession(t: { after: (fn: () => void) => void }, sqlite: DatabaseSync) {
  sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner', 'owner', 1);
  (globalThis as Data).__oronTurnTestUser = { userId: 'owner' };
  t.after(() => { delete (globalThis as Data).__oronTurnTestUser; });
}
const nativeSend = (conversationId: string, requestId: string, message: string, extra: Data = {}) => POST(new Request('https://oron.test/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId, message, requestId, ...extra }) }));
function gatewayRun(conversationId: string, attemptId: string, message: string, props: Data = {}) {
  return handleCopilotGateway(new Request('https://oron.test/api/copilotkit/agent/oron/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      threadId: conversationId, runId: crypto.randomUUID(), messages: [{ id: 'm', role: 'user', content: message }], forwardedProps: { conversationId, attemptId, ...props },
    }),
  }), 'owner', runPath).then(frames);
}
const receiptOf = (items: Data[]) => (items.find(frame => frame.type === 'STATE_SNAPSHOT' && (frame.snapshot as Data).receipt)?.snapshot as Data | undefined)?.receipt as Data | undefined;

test('an expired lease authorizes no capture, draft or answer even before any reconcile runs', async t => {
  const { insert, count, sqlite } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('unused'); }, reconcile: async () => null });
  const admitted = await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'lease', requestHash: 'h', channel: 'web' });
  await assert.rejects(continueTurn(admitted, async fence => {
    // Expire the lease directly: no second admission or reconcile notices it first.
    sqlite.prepare("UPDATE records SET data=json_set(data,'$.leaseUntil',1) WHERE id='agent-run:owner:lease'").run();
    await assert.rejects(putUnderTurn('owner', 'task-capture', { conversationId: 'conversation' }, fence), /superseded/);
    await assert.rejects(store.create('owner', { kind: 'email', to: 'ada@example.test', subject: 'Review', body: 'Please review.' }, { conversationId: 'conversation', turn: fence }), ActionError);
    assert.equal(await conversationStore(db()).append('owner', 'conversation', 'late', savedReply, {}, [], undefined, fence), null);
    throw new Error('expired holder');
  }), /expired holder/);
  assert.equal(count('task-capture'), 0);
  assert.equal(count('action'), 0);
  assert.equal(count('message'), 0);
});

test('the first completion is withheld when its saved pair is forgotten right after the append', async t => {
  const { insert } = fixture(t);
  insert('current', 'conversation', { title: 'Test', preview: '', messageCount: 0 });
  insert('memory-1', 'memory', { text: 'Synthetic confidential canary' });
  const store = conversationStore(db());
  const outcome = await executeTurn({ owner: 'owner', conversationId: 'current', key: 'completion-forget', requestHash: 'same', channel: 'web' }, async turn => {
    const saved = await store.append('owner', 'current', 'Synthetic prompt', savedReply, { memoryIds: ['memory-1'] }, [], undefined, turn);
    assert.ok(saved, 'append commits before the other-session forget');
    assert.ok((await store.forgetMemories('owner', ['memory-1'])).messageIds.includes(saved.id));
    return { ...saved, reply: savedReply };
  });
  assert.deepEqual(outcome, { kind: 'unavailable' }, 'a succeeded marker alone never authorizes disclosure');
  assert.equal(await turnReceipt('owner', (await readTurn('owner', 'agent-run:owner:completion-forget'))!), null);
});

test('a forget with no matching chat messages still advances the privacy epoch', async t => {
  const { sqlite } = fixture(t);
  const result = await conversationStore(db()).forgetMemories('owner', ['unrelated-memory']);
  assert.equal(result.deletedMessages, 0);
  const row = sqlite.prepare("SELECT data FROM records WHERE owner='owner' AND kind='privacy-revision'").get() as { data: string } | undefined;
  assert.equal(JSON.parse(row?.data ?? '{}').revision, 1);
});

test('every new turn snapshots the privacy revision: a no-revision turn commits, a queued one is cancelled by a later forget', { timeout: 10_000 }, async t => {
  const { insert, turn } = fixture(t);
  shortWaits(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const store = conversationStore(db());
  const valid = await executeTurn({ owner: 'owner', conversationId: 'conversation', key: 'plain', requestHash: 'h', channel: 'telegram' }, async fence => {
    const saved = await store.append('owner', 'conversation', 'Plain prompt', savedReply, {}, [], undefined, fence);
    assert.ok(saved);
    return { ...saved, reply: savedReply };
  });
  assert.equal(valid.kind, 'completed');
  assert.equal(turn('plain')?.privacyRevision, 0, 'the current revision is snapshotted without a browser value');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const holder = continueTurn(await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'holder', requestHash: 'h', channel: 'web' }), async () => { await gate; throw new Error('holder done'); });
  const queued = await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'brief-or-telegram', requestHash: 'h', channel: 'telegram' });
  await store.forgetMemories('owner', ['unrelated-memory']);
  release();
  await assert.rejects(holder, /holder done/);
  let ran = false;
  assert.deepEqual(await continueTurn(queued, async () => { ran = true; return {}; }), { kind: 'unavailable' });
  assert.equal(ran, false);
  assert.equal(turn('brief-or-telegram')?.errorCode, 'privacy_changed');
});

test('an automatic retry keeps its original privacy snapshot, so a forget during the first attempt cancels it for good', async t => {
  const { insert, turn } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const store = conversationStore(db());
  const input = { owner: 'owner', conversationId: 'conversation', key: 'telegram:1:500', requestHash: 'h', channel: 'telegram' as const, retryFailed: true };
  await assert.rejects(executeTurn(input, async fence => {
    await store.forgetMemories('owner', ['unrelated-memory']);
    assert.equal(await store.append('owner', 'conversation', 'p', savedReply, {}, [], undefined, fence), null, 'the commit is fenced by the new revision');
    throw new Error('first attempt fenced');
  }), /first attempt fenced/);
  assert.equal(turn('telegram:1:500')?.status, 'failed');
  let ran = false;
  assert.deepEqual(await executeTurn(input, async () => { ran = true; return {}; }), { kind: 'unavailable' });
  assert.equal(ran, false, 'interrupted work is never re-authorized without an owner-supplied revision');
  assert.equal(turn('telegram:1:500')?.status, 'cancelled');
});

test('a stale browser revision is refused; an explicit retry at the fresh revision is admitted', async t => {
  const { insert, turn } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  await conversationStore(db()).forgetMemories('owner', ['unrelated-memory']);
  await assert.rejects(admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'browser', requestHash: 'h', channel: 'web', privacyRevision: 0 }), TurnPrivacyChangedError);
  assert.equal(turn('browser'), null, 'nothing was admitted');
  const fresh = await admitTurn({ owner: 'owner', conversationId: 'conversation', key: 'browser', requestHash: 'h', channel: 'web', privacyRevision: 1 });
  assert.equal(fresh.record.status, 'queued');
});

test('one stable key moves between the gateway and native chat in both directions; a changed payload still conflicts', async t => {
  const { insert, sqlite, count } = fixture(t);
  ownerSession(t, sqlite);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  let calls = 0;
  withFetch(t, (async () => { calls++; return answer(`Answer ${calls}`); }) as typeof fetch);
  const viaGateway = receiptOf(await gatewayRun('conversation', uuid(60), 'Same text'))!;
  const replayNative = await (await nativeSend('conversation', uuid(60), 'Same text')).json() as Data;
  assert.equal(replayNative.replayed, true);
  assert.equal(replayNative.id, viaGateway.messageId);
  assert.equal(replayNative.userId, viaGateway.userMessageId);
  const viaNative = await (await nativeSend('conversation', uuid(61), 'Other text')).json() as Data;
  const replayGateway = receiptOf(await gatewayRun('conversation', uuid(61), 'Other text'))!;
  assert.equal(replayGateway.messageId, viaNative.id);
  const callsBefore = calls;
  assert.equal((await nativeSend('conversation', uuid(60), 'Changed text')).status, 409);
  await assert.rejects(gatewayRun('conversation', uuid(61), 'Other text', { sourceIds: ['source-x'] }), /cannot be resumed/);
  assert.equal(calls, callsBefore);
  assert.equal(count('message'), 4);
});

test('cancelling a key before its request is admitted reserves it: the late request never executes', async t => {
  const { insert, sqlite, count, turn } = fixture(t);
  ownerSession(t, sqlite);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  let calls = 0;
  withFetch(t, (async () => { calls++; return answer('Must not exist'); }) as typeof fetch);
  const cancelled = await ROUTE_DELETE(new Request(`https://oron.test/api/turns/${uuid(70)}?conversationId=conversation`, { method: 'DELETE' }));
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json() as Data).status, 'cancelled');
  const late = await nativeSend('conversation', uuid(70), 'Discarded while uploading');
  assert.equal(late.status, 410);
  assert.equal(calls, 0);
  assert.equal(count('message'), 0);
  assert.equal(turn(uuid(70))?.status, 'cancelled');
  const status = await (await ROUTE_GET(new Request(`https://oron.test/api/turns/${uuid(70)}?conversationId=conversation`))).json() as Data;
  assert.equal(status.status, 'cancelled');
});

test('a manual brief that could not start is cancelled, so it never blocks later messages', { timeout: 10_000 }, async t => {
  const { sqlite } = fixture(t);
  shortWaits(t);
  ownerSession(t, sqlite);
  const conversation = (await conversationStore(db()).defaultConversation('owner')).id;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const holder = continueTurn(await admitTurn({ owner: 'owner', conversationId: conversation, key: 'holder', requestHash: 'h', channel: 'web' }), async () => { await gate; throw new Error('holder done'); });
  const brief = await POST(new Request('https://oron.test/api/brief', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
  assert.equal(brief.status, 409);
  assert.equal((await brief.json() as Data).status, 'queued');
  const briefTurn = sqlite.prepare("SELECT data FROM records WHERE kind='agent-run' AND id LIKE 'agent-run:owner:brief:%'").get() as { data: string };
  assert.equal(JSON.parse(briefTurn.data).status, 'cancelled');
  release();
  await assert.rejects(holder, /holder done/);
  let ran = false;
  await continueTurn(await admitTurn({ owner: 'owner', conversationId: conversation, key: 'after', requestHash: 'h', channel: 'web' }), async () => { ran = true; throw new Error('claimed'); }).catch(() => undefined);
  assert.equal(ran, true, 'the inaccessible brief does not hold the queue');
});

test('an explicit browser Retry re-runs a definitely failed key under the same identity; a plain replay does not', async t => {
  const { insert, count } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  let calls = 0;
  withFetch(t, (async () => { calls++; return calls === 1 ? Response.json({ error: { code: 'server_error' } }, { status: 500 }) : answer('Recovered'); }) as typeof fetch);
  assert.equal((await gatewayRun('conversation', uuid(80), 'Retry me')).at(-1)?.type, 'RUN_ERROR');
  assert.equal((await gatewayRun('conversation', uuid(80), 'Retry me')).at(-1)?.code, 'attempt_failed', 'a transport replay never re-runs');
  const callsBefore = calls;
  const retried = await gatewayRun('conversation', uuid(80), 'Retry me', { retryFailed: true });
  assert.equal(retried.at(-1)?.type, 'RUN_FINISHED');
  assert.equal(calls, callsBefore + 1);
  assert.equal(count('message'), 2);
});

test('a draft derived from a recalled chat is refused and hidden once that chat or message is removed', async t => {
  const { insert, sqlite, count } = fixture(t);
  insert('A', 'conversation', { title: 'Recalled', preview: '', messageCount: 1 });
  insert('B', 'conversation', { title: 'Current', preview: '', messageCount: 0 });
  insert('a-msg', 'message', { conversationId: 'A', role: 'user', content: 'Recalled plan', sourceIds: [] });
  insert('a-msg-2', 'message', { conversationId: 'A', role: 'assistant', content: { summary: 'Recalled answer', sections: [], sources: [], followUp: null }, sourceIds: [] });
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('must not execute'); }, reconcile: async () => null });
  const email = { kind: 'email' as const, to: 'ada@example.test', subject: 'Plan', body: 'Recalled plan.' };
  const first = await store.create('owner', email, { conversationId: 'B', contextMessageRefs: [{ id: 'a-msg', conversationId: 'A' }] });
  assert.deepEqual((await store.get('owner', first.id) as unknown as Data).contextMessageRefs, [{ id: 'a-msg', conversationId: 'A' }], 'lineage is durable');
  sqlite.prepare("DELETE FROM records WHERE id='a-msg'").run();
  assert.equal((await store.list('owner')).some(action => action.id === first.id), false, 'not offered for approval');
  await assert.rejects(store.approve('owner', first.id, 1), ActionError, 'never approved');
  const second = await store.create('owner', email, { conversationId: 'B', contextMessageRefs: [{ id: 'a-msg-2', conversationId: 'A' }] });
  assert.equal(await conversationStore(db()).remove('owner', 'A'), true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action' AND id=?").get(second.id)?.n, 0, 'deleting the recalled chat removes its unapproved drafts');
  await assert.rejects(store.approve('owner', second.id, 1), ActionError);
  assert.ok(count('action') <= 1);
});

for (const variant of ['during generation', 'after commit, before replay'] as const) test(`a calendar continuation's source message is lineage: deleting it ${variant} withholds the answer`, { timeout: 10_000 }, async t => {
  const { insert, sqlite, messages } = fixture(t);
  insert('cal', 'conversation', { title: 'Calendar', preview: '', messageCount: 1 }, 1);
  // A valid public event URL (EVENT_PATH: /e/<slug>-tickets-<digits>), so the
  // deterministic path really fetches it after reading context and before committing.
  insert('src-turn', 'message', { conversationId: 'cal', role: 'user', content: 'Add this event to my calendar https://www.eventbrite.com/e/launch-party-tickets-123456789', sourceIds: [], memoryIds: [], wikiIds: [] }, 2);
  let providerCalls = 0, eventFetches = 0, deletedDuringFetch = false;
  withFetch(t, (async input => {
    const url = new URL(String(input));
    if (url.hostname === 'api.openai.com') { providerCalls++; return answer('unexpected'); }
    if (url.hostname.endsWith('eventbrite.com')) {
      eventFetches++;
      if (variant === 'during generation' && !deletedDuringFetch) { sqlite.prepare("DELETE FROM records WHERE id='src-turn'").run(); deletedDuringFetch = true; }
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch);
  const first = await gatewayRun('cal', uuid(90), 'Is it on my calendar?');
  assert.equal(providerCalls, 0, 'the deterministic calendar path makes no model call');
  assert.ok(eventFetches > 0, 'the public event page was actually fetched');
  if (variant === 'during generation') {
    assert.equal(deletedDuringFetch, true, 'the source message was deleted mid-generation');
    assert.equal(first.at(-1)?.code, 'http_409', 'the append requires the continued source message');
    assert.equal(messages('cal').length, 0);
    return;
  }
  assert.equal(first.at(-1)?.type, 'RUN_FINISHED');
  const saved = messages('cal').find(item => item.role === 'assistant')!;
  assert.deepEqual(saved.contextMessageRefs, [{ id: 'src-turn', conversationId: 'cal' }]);
  sqlite.prepare("DELETE FROM records WHERE id='src-turn'").run();
  assert.equal((await gatewayRun('cal', uuid(90), 'Is it on my calendar?')).at(-1)?.code, 'attempt_unavailable', 'replay is refused once the source turn is gone');
});

test('a direct action read refuses and removes a draft whose recalled source is gone, but keeps attempted history', async t => {
  const { insert, sqlite } = fixture(t);
  ownerSession(t, sqlite);
  insert('A', 'conversation', { title: 'Recalled', preview: '', messageCount: 2 });
  insert('B', 'conversation', { title: 'Current', preview: '', messageCount: 0 });
  insert('a-msg', 'message', { conversationId: 'A', role: 'user', content: 'Recalled plan', sourceIds: [] });
  insert('a-msg-2', 'message', { conversationId: 'A', role: 'user', content: 'Recalled receipt', sourceIds: [] });
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('must not execute'); }, reconcile: async () => null });
  const email = { kind: 'email' as const, to: 'ada@example.test', subject: 'Plan', body: 'DERIVED_PAYLOAD_CANARY' };
  const draft = await store.create('owner', email, { conversationId: 'B', contextMessageRefs: [{ id: 'a-msg', conversationId: 'A' }] });
  const attempted = await store.create('owner', { ...email, subject: 'Sent' }, { conversationId: 'B', contextMessageRefs: [{ id: 'a-msg-2', conversationId: 'A' }] });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','succeeded') WHERE id=?").run(attempted.id);
  const readAction = async (id: string) => ROUTE_GET(new Request(`https://oron.test/api/actions/${id}`));
  const live = await readAction(draft.id);
  assert.equal(live.status, 200, 'an intact draft is readable');
  sqlite.prepare("DELETE FROM records WHERE id IN ('a-msg','a-msg-2')").run();
  const gone = await readAction(draft.id);
  assert.equal(gone.status, 404);
  assert.doesNotMatch(await gone.text(), /DERIVED_PAYLOAD_CANARY/, 'a surviving inline link cannot fetch the derived payload');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE id=?").get(draft.id)?.n, 0, 'the orphaned draft is removed');
  const history = await readAction(attempted.id);
  assert.equal(history.status, 200, 'attempted actions keep their receipt history');
  assert.equal((await history.json() as Data).status, 'succeeded');
});

const { autoMemorySnapshots } = await import('../lib/oron/auto-memory.ts');
async function sha256(value: string) { const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)); return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''); }
/** A learned memory whose exact evidence is an owner chat message, as automatic memory stores it. */
async function learnedMemoryFixture(t: { after: (fn: () => void) => void }, insert: (id: string, kind: string, data: unknown, at?: number) => unknown) {
  const previousOrigin = environment.SITE_ORIGIN;
  environment.SITE_ORIGIN = 'https://oron.test';
  t.after(() => { environment.SITE_ORIGIN = previousOrigin; });
  const evidenceText = 'For work trips I prefer trains over planes.';
  insert('origin', 'conversation', { title: 'Travel', preview: '', messageCount: 1 }, 1);
  insert('ev-msg', 'message', { conversationId: 'origin', role: 'user', content: evidenceText, sourceIds: [] }, 2);
  const memory = { title: 'Travel preference', content: 'Prefers trains for work trips', origin: 'auto', learned: { category: 'preference', evidence: [{ kind: 'chat', anchorId: 'ev-msg', quote: 'I prefer trains', url: 'https://oron.test/chat-source/ev-msg', contentHash: await sha256(evidenceText), conversationId: 'origin' }] } };
  insert('mem', 'memory', memory, 5);
  return { ...memory, id: 'mem', createdAt: 5, updatedAt: 5 };
}

for (const variant of ['memory edited in place', 'exact evidence changed'] as const) test(`a saved answer is never replayed once its learned memory was ${variant}`, async t => {
  const { insert, sqlite } = fixture(t);
  await learnedMemoryFixture(t, insert);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 10);
  const store = conversationStore(db());
  const outcome = await executeTurn({ owner: 'owner', conversationId: 'current', key: `memory-${variant}`, requestHash: 'h', channel: 'web' }, async fence => {
    const saved = await store.append('owner', 'current', 'How should I travel?', savedReply, { memoryIds: ['mem'], memoryRevisions: [{ id: 'mem', updatedAt: 5 }] }, [], undefined, fence);
    assert.ok(saved, 'the original memory revision and evidence are valid at commit');
    return { ...saved, reply: savedReply };
  });
  assert.equal(outcome.kind, 'completed');
  const record = (await readTurn('owner', `agent-run:owner:memory-${variant}`))!;
  assert.ok(await turnReceipt('owner', record), 'replayable while the original memory and evidence stand');
  if (variant === 'memory edited in place') sqlite.prepare("UPDATE records SET updated_at=6,data=json_set(data,'$.content','Prefers planes') WHERE id='mem'").run();
  else sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','For work trips I now prefer planes.') WHERE id='ev-msg'").run();
  assert.equal(await turnReceipt('owner', record), null, 'current existence of the memory row is not enough');
});

test('an action draft is refused when learned-memory evidence changes during preparation', async t => {
  const { insert, sqlite, count } = fixture(t);
  const memory = await learnedMemoryFixture(t, insert);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 10);
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('unused'); }, reconcile: async () => null });
  const snapshots = await autoMemorySnapshots('owner', [memory]);
  const email = { kind: 'email' as const, to: 'ada@example.test', subject: 'Trip', body: 'Book trains.' };
  const valid = await store.create('owner', email, { conversationId: 'current', memoryRevisions: [{ id: 'mem', updatedAt: 5 }], autoMemoryGuards: snapshots });
  assert.equal((valid as unknown as Data).autoMemoryGuards, undefined, 'raw evidence snapshots are never persisted');
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','For work trips I now prefer planes.') WHERE id='ev-msg'").run();
  await assert.rejects(store.create('owner', { ...email, subject: 'Trip 2' }, { conversationId: 'current', memoryRevisions: [{ id: 'mem', updatedAt: 5 }], autoMemoryGuards: snapshots }), ActionError);
  assert.equal(count('action'), 1);
});

test('Telegram releases deferred memory learning once, only after a confirmed delivery following a known rejection', { timeout: 10_000 }, async t => {
  const { sqlite } = telegramFixture(t);
  // Automatic learning must be enabled by the owner for any learning job to be queued.
  sqlite.prepare("UPDATE keys SET value=json_set(value,'$.memoryLearning',json('{\"enabled\":true}')) WHERE key='settings:owner'").run();
  let sends = 0;
  withFetch(t, (async input => {
    const url = new URL(String(input));
    if (url.hostname === 'api.openai.com') return answer('Noted.');
    if (url.pathname.endsWith('/sendMessage')) { sends++; return sends === 1 ? Response.json({ ok: false, error_code: 400 }, { status: 400 }) : Response.json({ ok: true, result: { message_id: sends } }); }
    throw new Error(`Unexpected fetch ${url.href}`);
  }) as typeof fetch);
  const jobs = () => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='memory-learning-job'").get() as { n: number }).n);
  const userMessage = () => JSON.parse((sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.role')='user'").get() as { data: string }).data) as Data;
  await handleUpdate(telegramUpdate(950, 'I usually take the early train on Mondays.'));
  assert.equal((sqlite.prepare('SELECT status FROM telegram_updates WHERE id=950').get() as Data).status, 'pending');
  assert.equal(userMessage().memoryPendingDelivery, true, 'learning stays deferred after a known rejection');
  assert.equal(jobs(), 0);
  await handleUpdate(telegramUpdate(950, 'I usually take the early train on Mondays.'));
  await until(() => jobs() === 1);
  assert.equal(userMessage().memoryPendingDelivery, false, 'released by the replayed receipt’s original user-message ID');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(jobs(), 1, 'released exactly once');
  assert.equal(sends, 2);
});

test('an existing draft cannot be approved once its learned-memory evidence changed', async t => {
  const { insert, sqlite } = fixture(t);
  const memory = await learnedMemoryFixture(t, insert);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 10);
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('must not execute'); }, reconcile: async () => null });
  const draft = await store.create('owner', { kind: 'email', to: 'ada@example.test', subject: 'Trip', body: 'Book trains.' }, { conversationId: 'current', memoryRevisions: [{ id: 'mem', updatedAt: 5 }], autoMemoryGuards: await autoMemorySnapshots('owner', [memory]) });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','For work trips I now prefer planes.') WHERE id='ev-msg'").run();
  await assert.rejects(store.approve('owner', draft.id, 1), ActionError, 'the memory row is unchanged, but its exact evidence is not');
  assert.equal((await store.cancel('owner', draft.id)).status, 'cancelled', 'the owner can still cancel it');
});

test('turn-derived action keys: one turn never duplicates its draft; a later turn after cancellation gets a fresh one', async t => {
  const { insert, count } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('unused'); }, reconcile: async () => null });
  const email = { kind: 'email' as const, to: 'ada@example.test', subject: 'Plan', body: 'Same request.' };
  const firstTurn = await turnActionKey({ id: 'agent-run:owner:turn-1', conversationId: 'conversation', fence: 1 });
  const draft = await store.create('owner', email, { conversationId: 'conversation', idempotencyKey: firstTurn });
  assert.equal((await store.create('owner', email, { conversationId: 'conversation', idempotencyKey: firstTurn })).id, draft.id, 'a retry of the same turn reuses its draft');
  await assert.rejects(store.create('owner', { ...email, body: 'Regenerated wording.' }, { conversationId: 'conversation', idempotencyKey: firstTurn }), ActionError, 'varied model output on retry never makes a second draft');
  await store.cancel('owner', draft.id);
  const laterTurn = await turnActionKey({ id: 'agent-run:owner:turn-2', conversationId: 'conversation', fence: 1 });
  const fresh = await store.create('owner', email, { conversationId: 'conversation', idempotencyKey: laterTurn });
  assert.notEqual(fresh.id, draft.id);
  assert.equal(fresh.status, 'draft', 'a new turn after cancellation prepares a fresh draft');
  assert.equal(count('action'), 2);
});

test('a success held in transit is reconciled after arrival: a server-only forget keeps it out, an unaffected reply keeps its identity', async t => {
  const { insert, sqlite } = fixture(t);
  ownerSession(t, sqlite);
  const { arrivalDecision, deliveredResultDecision, fetchPrivacyRevision, fetchTurnStatus } = await import('../app/oron-turn-client.ts');
  // The browser's helpers, pointed at the real route handlers (no network).
  const server = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(url), 'https://oron.test'), init);
    return request.method === 'DELETE' ? ROUTE_DELETE(request) : ROUTE_GET(request);
  }) as typeof fetch;
  insert('held', 'conversation', { title: 'Held', preview: '', messageCount: 0 });
  insert('other', 'conversation', { title: 'Other', preview: '', messageCount: 0 });
  withFetch(t, (async () => answer('Synthetic confidential canary')) as typeof fetch);
  // Gateway success built first (so it cannot recall the held chat), then held in transit.
  const viaGateway = receiptOf(await gatewayRun('other', uuid(96), 'Unaffected reply'))!;
  assert.equal(typeof viaGateway.privacyRevision, 'number');
  // Native success built by the server, then held in transit.
  const held = await (await nativeSend('held', uuid(95), 'Hold this reply')).json() as Data;
  assert.equal(typeof held.privacyRevision, 'number', 'the success carries the revision its receipt was validated at');
  // Another session deletes the held chat on the server only: no local event reaches this tab.
  assert.equal(await conversationStore(db()).remove('owner', 'held'), true);
  // Release the held native success.
  const nowRevision = await fetchPrivacyRevision(server);
  assert.equal(arrivalDecision(held.privacyRevision as number, nowRevision), 'reconcile');
  const heldStatus = await fetchTurnStatus(uuid(95), 'held', server);
  assert.equal(deliveredResultDecision(String(held.id), heldStatus, await fetchPrivacyRevision(server)), 'drop', 'the deleted pair never reaches local state');
  assert.doesNotMatch(JSON.stringify(heldStatus), /Synthetic confidential canary/);
  // Release the held gateway success: the revision moved, but its own pair is intact.
  assert.equal(arrivalDecision(viaGateway.privacyRevision as number, nowRevision), 'reconcile');
  const otherStatus = await fetchTurnStatus(uuid(96), 'other', server);
  assert.equal(deliveredResultDecision(String(viaGateway.messageId), otherStatus, await fetchPrivacyRevision(server)), 'apply', 'an unaffected reply is still shown');
  assert.equal((otherStatus as Data).id, viaGateway.messageId, 'with the same canonical identity');
  assert.equal(arrivalDecision((otherStatus as Data).privacyRevision as number, nowRevision), 'apply');
});

for (const moment of ['during model preparation', 'after draft creation'] as const) test(`removing a learned memory's evidence ${moment} blocks the draft`, async t => {
  const { insert, sqlite, count } = fixture(t);
  const memory = await learnedMemoryFixture(t, insert);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 10);
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('must not execute'); }, reconcile: async () => null });
  const email = { kind: 'email' as const, to: 'ada@example.test', subject: 'Trip', body: 'Book trains.' };
  const context = { conversationId: 'current', memoryRevisions: [{ id: 'mem', updatedAt: 5 }] };
  // Preparation reads the evidence snapshot before the (mocked) model step.
  const snapshots = await autoMemorySnapshots('owner', [memory]);
  if (moment === 'during model preparation') {
    sqlite.prepare("DELETE FROM records WHERE id='ev-msg'").run();
    await assert.rejects(store.create('owner', email, { ...context, autoMemoryGuards: snapshots }), ActionError);
    await assert.rejects(store.create('owner', email, context), ActionError, 'omitting the snapshots cannot bypass the evidence check');
    assert.equal(count('action'), 0);
    return;
  }
  const draft = await store.create('owner', email, { ...context, autoMemoryGuards: snapshots });
  assert.deepEqual(Object.keys(draft).filter(key => /raw|autoMemoryGuards/.test(key)), [], 'raw evidence is not persisted');
  assert.doesNotMatch(String((sqlite.prepare('SELECT data FROM records WHERE id=?').get(draft.id) as { data: string }).data), /For work trips I prefer trains/);
  sqlite.prepare("DELETE FROM records WHERE id='ev-msg'").run();
  await assert.rejects(store.approve('owner', draft.id, 1), ActionError, 'approval re-validates from the durable memory ref');
  await assert.rejects(store.edit('owner', draft.id, 1, { ...email, subject: 'Edited' }), ActionError);
});

test('a calendar continuation refuses inherited learned memories whose exact evidence is gone, before any capture or draft', { timeout: 10_000 }, async t => {
  const { insert, sqlite, count, messages } = fixture(t);
  await learnedMemoryFixture(t, insert);
  insert('cal', 'conversation', { title: 'Calendar', preview: '', messageCount: 1 }, 11);
  insert('src-turn', 'message', { conversationId: 'cal', role: 'user', content: 'Add this event to my calendar https://www.eventbrite.com/e/launch-party-tickets-123456789', sourceIds: [], memoryIds: ['mem'], wikiIds: [] }, 12);
  let providerCalls = 0;
  withFetch(t, (async input => {
    if (new URL(String(input)).hostname === 'api.openai.com') providerCalls++;
    return new Response('not found', { status: 404 });
  }) as typeof fetch);
  // The memory row is unchanged; only its exact supporting evidence was removed.
  sqlite.prepare("DELETE FROM records WHERE id='ev-msg'").run();
  const run = await gatewayRun('cal', uuid(97), 'Is it on my calendar?');
  assert.equal(run.at(-1)?.code, 'http_409');
  assert.equal(providerCalls, 0);
  assert.equal(count('task-capture'), 0, 'validated before the capture is written');
  assert.equal(count('action'), 0);
  assert.equal(messages('cal').length, 1, 'no answer was saved');
});

test('after its learned evidence is deleted, a draft is refused by keyed retry, hidden from listing and gone from direct reads; history stays', async t => {
  const { insert, sqlite } = fixture(t);
  ownerSession(t, sqlite);
  const memory = await learnedMemoryFixture(t, insert);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 10);
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('must not execute'); }, reconcile: async () => null });
  const email = { kind: 'email' as const, to: 'ada@example.test', subject: 'Trip', body: 'EVIDENCE_DERIVED_CANARY' };
  const context = { conversationId: 'current', memoryRevisions: [{ id: 'mem', updatedAt: 5 }], idempotencyKey: 'turn-action:evidence' };
  const draft = await store.create('owner', email, { ...context, autoMemoryGuards: await autoMemorySnapshots('owner', [memory]) });
  const stored = JSON.parse((sqlite.prepare('SELECT data FROM records WHERE id=?').get(draft.id) as { data: string }).data) as Data;
  assert.deepEqual((stored.memoryEvidenceRefs as Data[]).map(ref => [ref.memoryId, ref.anchorId, ref.quote]), [['mem', 'ev-msg', 'I prefer trains']], 'durable refs, not raw content');
  assert.doesNotMatch(JSON.stringify(stored), /For work trips I prefer trains over planes/);
  const attempted = await store.create('owner', { ...email, subject: 'Sent' }, { conversationId: 'current', memoryRevisions: [{ id: 'mem', updatedAt: 5 }] });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','succeeded') WHERE id=?").run(attempted.id);
  sqlite.prepare("DELETE FROM records WHERE id='ev-msg'").run();
  await assert.rejects(store.create('owner', email, context), ActionError, 'the idempotent retry re-validates the evidence chain');
  assert.equal((await store.list('owner')).some(action => action.id === draft.id), false, 'not offered for approval');
  const direct = await ROUTE_GET(new Request(`https://oron.test/api/actions/${draft.id}`));
  assert.equal(direct.status, 404);
  assert.doesNotMatch(await direct.text(), /EVIDENCE_DERIVED_CANARY/);
  assert.equal((await store.get('owner', attempted.id)).status, 'succeeded', 'attempted actions keep their receipt history');
});

/** A learned memory whose exact evidence is a synced source document under a parent source. */
async function sourceLearnedMemoryFixture(insert: (id: string, kind: string, data: unknown, at?: number) => unknown) {
  const body = 'For flights I always prefer aisle seats.';
  insert('src', 'source', { title: 'Travel notes', provider: 'notion', status: 'ready', accessStatus: 'available', revision: 3, docSyncToken: 'sync-1', url: 'https://www.notion.so/travel' }, 1);
  insert('doc-1', 'source-document', { provider: 'notion', sourceId: 'src', documentId: 'page-1', parentRevision: 3, syncToken: 'sync-1', learningBody: body, url: 'https://www.notion.so/travel', providerUpdatedAt: '2026-10-01T00:00:00Z' }, 2);
  const memory = { title: 'Seat preference', content: 'Prefers aisle seats', origin: 'auto', learned: { category: 'preference', evidence: [{ kind: 'notion', anchorId: 'doc-1', quote: 'prefer aisle seats', url: 'https://www.notion.so/travel', contentHash: await sha256(body), sourceId: 'src', documentId: 'page-1' }] } };
  insert('seat-mem', 'memory', memory, 5);
  return { ...memory, id: 'seat-mem', createdAt: 5, updatedAt: 5 };
}

for (const change of ['parent source revoked', 'parent source revision moved', 'parent sync token changed'] as const) test(`learned source evidence depends on its parent source: ${change} blocks replay and drafts`, async t => {
  const { insert, sqlite, count } = fixture(t);
  const memory = await sourceLearnedMemoryFixture(insert);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 10);
  const chats = conversationStore(db());
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('must not execute'); }, reconcile: async () => null });
  const outcome = await executeTurn({ owner: 'owner', conversationId: 'current', key: `source-memory-${change}`, requestHash: 'h', channel: 'web' }, async fence => {
    const saved = await chats.append('owner', 'current', 'Which seat?', savedReply, { memoryIds: ['seat-mem'], memoryRevisions: [{ id: 'seat-mem', updatedAt: 5 }] }, [], undefined, fence);
    assert.ok(saved, 'valid while the parent source stands');
    return { ...saved, reply: savedReply };
  });
  assert.equal(outcome.kind, 'completed');
  const record = (await readTurn('owner', `agent-run:owner:source-memory-${change}`))!;
  const snapshots = await autoMemorySnapshots('owner', [memory]);
  const context = { conversationId: 'current', memoryRevisions: [{ id: 'seat-mem', updatedAt: 5 }] };
  const draft = await store.create('owner', { kind: 'email', to: 'ada@example.test', subject: 'Seats', body: 'Aisle.' }, { ...context, autoMemoryGuards: snapshots });
  // Only the parent source row changes; the source-document snapshot itself is identical.
  const patch = change === 'parent source revoked' ? "json_set(data,'$.accessStatus','revoked')" : change === 'parent source revision moved' ? "json_set(data,'$.revision',4)" : "json_set(data,'$.docSyncToken','sync-2')";
  sqlite.prepare(`UPDATE records SET data=${patch} WHERE id='src'`).run();
  assert.equal(await turnReceipt('owner', record), null, 'replay is refused');
  await assert.rejects(store.create('owner', { kind: 'email', to: 'ada@example.test', subject: 'Seats 2', body: 'Aisle.' }, { ...context, autoMemoryGuards: snapshots }), ActionError, 'creation is refused');
  await assert.rejects(store.approve('owner', draft.id, 1), ActionError, 'approval is refused');
  assert.equal(count('action'), 1);
});

for (const evidence of ['chat message', 'parent source'] as const) test(`an approved draft is never executed once its learned ${evidence} evidence is removed or revoked`, async t => {
  const { insert, sqlite } = fixture(t);
  const memory = evidence === 'chat message' ? await learnedMemoryFixture(t, insert) : await sourceLearnedMemoryFixture(insert);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 10);
  let executed = 0;
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { executed++; return { provider: 'gmail', externalId: 'x', url: 'https://mail.google.com/', verified: true, detail: 'Synthetic receipt; must never be produced.' }; }, reconcile: async () => null });
  const draft = await store.create('owner', { kind: 'email', to: 'ada@example.test', subject: 'Plan', body: 'Uses learned preference.' }, { conversationId: 'current', memoryRevisions: [{ id: memory.id, updatedAt: 5 }], autoMemoryGuards: await autoMemorySnapshots('owner', [memory]) });
  const approved = await store.approve('owner', draft.id, 1);
  assert.equal(approved.status, 'approved', 'valid evidence permits approval');
  if (evidence === 'chat message') sqlite.prepare("DELETE FROM records WHERE id='ev-msg'").run();
  else sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='src'").run();
  await assert.rejects(store.execute('owner', draft.id, approved.revision), ActionError);
  assert.equal(executed, 0, 'the provider is never called');
  assert.equal((sqlite.prepare("SELECT json_extract(data,'$.status') AS status FROM records WHERE id=?").get(draft.id) as { status: string }).status, 'approved', 'no execution was claimed');
});

for (const variant of ['valid', 'revised during generation'] as const) test(`current history referencing a valid memory is kept without knowledge retrieval (${variant})`, async t => {
  const { insert, sqlite, messages } = fixture(t);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 2 }, 10);
  insert('memory-2', 'memory', { title: 'Name', content: 'Goes by Sam' }, 1);
  insert('prior-user', 'message', { conversationId: 'current', role: 'user', content: 'Call me Sam from now on.', sourceIds: [], memoryIds: ['memory-2'], wikiIds: [] }, 11);
  insert('prior-assistant', 'message', { conversationId: 'current', role: 'assistant', content: { summary: 'Understood, Sam.', sections: [], sources: [], followUp: null }, sourceIds: [], memoryIds: ['memory-2'], wikiIds: [] }, 12);
  const bodies: string[] = [];
  withFetch(t, (async (_input, init) => {
    bodies.push(String(init?.body || ''));
    if (variant === 'revised during generation') sqlite.prepare("UPDATE records SET updated_at=99,data=json_set(data,'$.content','Goes by Samuel') WHERE id='memory-2'").run();
    return answer('You are welcome, Sam.');
  }) as typeof fetch);
  // A pure acknowledgement skips knowledge retrieval entirely.
  const done = await frames(await handleCopilotGateway(runRequest('current', uuid(98), 'thanks'), 'owner', runPath));
  assert.ok(bodies.some(body => body.includes('Call me Sam')), 'the referenced-memory history reached the model');
  if (variant === 'revised during generation') {
    assert.equal(done.at(-1)?.code, 'http_409', 'a revision race on the referenced memory still blocks the write');
    assert.equal(messages('current').length, 2);
    return;
  }
  assert.equal(done.at(-1)?.type, 'RUN_FINISHED');
  const saved = messages('current').find(item => item.role === 'assistant' && item.id !== 'prior-assistant')!;
  assert.deepEqual(saved.memoryRevisions, [{ id: 'memory-2', updatedAt: 1 }], 'committed at its original revision');
});

test('history that recorded an older memory revision is not sent to the model once that memory changed', async t => {
  const { insert } = fixture(t);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 2 }, 10);
  insert('memory-3', 'memory', { title: 'Name', content: 'Goes by Samuel' }, 2);
  insert('stale-user', 'message', { conversationId: 'current', role: 'user', content: 'Call me Sam from now on.', sourceIds: [], memoryIds: [], wikiIds: [] }, 11);
  insert('stale-assistant', 'message', { conversationId: 'current', role: 'assistant', content: { summary: 'STALE_REVISION_CANARY: understood, Sam.', sections: [], sources: [], followUp: null }, sourceIds: [], memoryIds: ['memory-3'], memoryRevisions: [{ id: 'memory-3', updatedAt: 1 }], wikiIds: [] }, 12);
  const bodies: string[] = [];
  withFetch(t, (async (_input, init) => { bodies.push(String(init?.body || '')); return answer('You are welcome.'); }) as typeof fetch);
  const done = await frames(await handleCopilotGateway(runRequest('current', uuid(99), 'thanks'), 'owner', runPath));
  assert.equal(done.at(-1)?.type, 'RUN_FINISHED');
  assert.ok(bodies.length > 0);
  assert.equal(bodies.some(body => body.includes('STALE_REVISION_CANARY')), false, 'the answer recorded at revision 1 is excluded now that the memory is at revision 2');
});

for (const variant of ['eligible', 'revoked', 'stale'] as const) test(`source-backed history is scoped by its own validated sources without retrieval (${variant} source)`, async t => {
  const { insert, messages } = fixture(t);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 2 }, 10);
  insert('src-h', 'source', { title: 'Travel policy', provider: 'notion', url: 'https://www.notion.so/policy', status: 'ready', accessStatus: variant === 'revoked' ? 'revoked' : 'available', revision: variant === 'stale' ? 4 : 3 }, 1);
  insert('mem-h', 'memory', { title: 'Policy', content: 'Economy class for short trips', sourceIds: ['src-h'], sourceRevisions: [{ id: 'src-h', revision: 3 }] }, 2);
  insert('prior-user', 'message', { conversationId: 'current', role: 'user', content: 'What does the travel policy say?', sourceIds: ['src-h'], sourceRevisions: [{ id: 'src-h', revision: 3 }], memoryIds: [], wikiIds: [] }, 11);
  insert('prior-assistant', 'message', { conversationId: 'current', role: 'assistant', content: { summary: 'SOURCE_HISTORY_CANARY: economy for short trips.', sections: [], sources: [], followUp: null }, sourceIds: ['src-h'], sourceRevisions: [{ id: 'src-h', revision: 3 }], memoryIds: ['mem-h'], memoryRevisions: [{ id: 'mem-h', updatedAt: 2 }], wikiIds: [] }, 12);
  const bodies: string[] = [];
  withFetch(t, (async (_input, init) => { bodies.push(String(init?.body || '')); return answer('You are welcome.'); }) as typeof fetch);
  // A pure acknowledgement skips knowledge retrieval (no ranked sources are loaded).
  const done = await frames(await handleCopilotGateway(runRequest('current', uuid(100), 'thanks'), 'owner', runPath));
  assert.equal(done.at(-1)?.type, 'RUN_FINISHED');
  const reached = bodies.some(body => body.includes('SOURCE_HISTORY_CANARY'));
  const saved = messages('current').find(item => item.role === 'assistant' && item.id !== 'prior-assistant')!;
  if (variant !== 'eligible') {
    assert.equal(reached, false, `history citing a ${variant} source is excluded`);
    assert.equal((saved.sourceIds as string[]).includes('src-h'), false);
    return;
  }
  assert.equal(reached, true, 'the prior source-backed answer reaches the model');
  assert.deepEqual((saved.sourceRevisions as Data[]).find(ref => ref.id === 'src-h')?.revision, 3, 'committed under the validated source revision');
  assert.ok((saved.memoryIds as string[]).includes('mem-h'));
});

test('with retrieval running, valid history citing a source outside the loaded/ranked set is still admitted and committed', async t => {
  const { insert, messages } = fixture(t);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 2 }, 10);
  // An old history source (updated long ago), pushed out of the retrieval metadata page by
  // 200 newer, unrelated sources; one of those matches the new query.
  insert('src-h', 'source', { title: 'Travel policy', provider: 'notion', url: 'https://www.notion.so/policy', status: 'ready', accessStatus: 'available', revision: 3 }, 1);
  for (let index = 0; index < 200; index++) insert(`src-u-${index}`, 'source', { title: index === 0 ? 'Garden tools guide' : `Unrelated note ${index}`, content: index === 0 ? 'Buy a spade and secateurs for the garden.' : 'Nothing relevant.', provider: 'notion', url: `https://www.notion.so/u${index}`, status: 'ready', accessStatus: 'available', revision: 1 }, 100 + index);
  insert('prior-user', 'message', { conversationId: 'current', role: 'user', content: 'What does the travel policy say?', sourceIds: ['src-h'], sourceRevisions: [{ id: 'src-h', revision: 3 }], memoryIds: [], wikiIds: [] }, 11);
  insert('prior-assistant', 'message', { conversationId: 'current', role: 'assistant', content: { summary: 'RANKED_GAP_CANARY: economy for short trips.', sections: [], sources: [], followUp: null }, sourceIds: ['src-h'], sourceRevisions: [{ id: 'src-h', revision: 3 }], memoryIds: [], wikiIds: [] }, 12);
  const bodies: string[] = [];
  withFetch(t, (async (_input, init) => { bodies.push(String(init?.body || '')); return answer('A spade and secateurs.'); }) as typeof fetch);
  const done = await frames(await handleCopilotGateway(runRequest('current', uuid(101), 'Which garden tools should I buy?'), 'owner', runPath));
  assert.equal(done.at(-1)?.type, 'RUN_FINISHED');
  assert.ok(bodies.some(body => body.includes('RANKED_GAP_CANARY')), 'the valid history answer reaches the model although its source was not ranked');
  const saved = messages('current').find(item => item.role === 'assistant' && item.id !== 'prior-assistant')!;
  assert.equal((saved.sourceRevisions as Data[]).find(ref => ref.id === 'src-h')?.revision, 3, 'committed under its validated history source revision');
});

function learnedEvidenceRead(sql:string){
  return sql.startsWith('WITH requested_memory_evidence AS (') ||
    sql.startsWith('SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND id=?');
}

test('a one-off evidence lookup failure never deletes a draft; a stale cleanup never deletes a concurrently changed row', async t => {
  const { insert, sqlite, failOnce, onceBeforeRun } = fixture(t);
  ownerSession(t, sqlite);
  const memory = await learnedMemoryFixture(t, insert);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 10);
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('must not execute'); }, reconcile: async () => null });
  const email = { kind: 'email' as const, to: 'ada@example.test', subject: 'Trip', body: 'TRANSIENT_CANARY' };
  const context = { conversationId: 'current', memoryRevisions: [{ id: 'mem', updatedAt: 5 }] };
  const draft = await store.create('owner', email, { ...context, autoMemoryGuards: await autoMemorySnapshots('owner', [memory]) });
  const exists = (id: string) => Number((sqlite.prepare('SELECT COUNT(*) AS n FROM records WHERE id=?').get(id) as { n: number }).n) === 1;
  // Operational uncertainty: the evidence anchor read fails once.
  failOnce(learnedEvidenceRead);
  const uncertain = await ROUTE_GET(new Request(`https://oron.test/api/actions/${draft.id}`));
  assert.equal(uncertain.status, 503, 'fails closed');
  assert.doesNotMatch(await uncertain.text(), /TRANSIENT_CANARY/);
  assert.ok(exists(draft.id), 'the draft is preserved');
  assert.equal((await store.get('owner', draft.id)).id, draft.id, 'readable again once the lookup succeeds');
  // Definite invalidity, but the row is edited/approved concurrently before the cleanup runs.
  sqlite.prepare("DELETE FROM records WHERE id='ev-msg'").run();
  onceBeforeRun(sql => sql.startsWith("DELETE FROM records WHERE owner=? AND kind='action' AND id=? AND data=?"), () => {
    sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','approved','$.revision',2),updated_at=updated_at+1 WHERE id=?").run(draft.id);
  });
  await assert.rejects(store.get('owner', draft.id), (error: unknown) => error instanceof ActionError && error.status === 409, 'the stale payload is not exposed');
  assert.ok(exists(draft.id), 'the concurrently changed row survives the stale cleanup');
  // A fresh read of the (still invalid) current row removes exactly that row and exposes nothing.
  const gone = await ROUTE_GET(new Request(`https://oron.test/api/actions/${draft.id}`));
  assert.equal(gone.status, 404);
  assert.doesNotMatch(await gone.text(), /TRANSIENT_CANARY/);
  assert.equal(exists(draft.id), false, 'true forget/revoke still removes the draft');
});

for (const change of ['source refreshed', 'cited memory updated', 'unaffected'] as const) test(`a held first success is re-validated by its canonical receipt after release (${change})`, async t => {
  const { insert, sqlite, messages } = fixture(t);
  ownerSession(t, sqlite);
  const { arrivalDecision, deliveredResultDecision, fetchPrivacyRevision, fetchTurnStatus } = await import('../app/oron-turn-client.ts');
  const server = (async (url: RequestInfo | URL, init?: RequestInit) => ROUTE_GET(new Request(new URL(String(url), 'https://oron.test'), init))) as typeof fetch;
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 10);
  insert('cited-src', 'source', { title: 'Policy', provider: 'notion', url: 'https://www.notion.so/policy', status: 'ready', accessStatus: 'available', revision: 3 }, 1);
  insert('cited-mem', 'memory', { title: 'Preference', content: 'Aisle seats' }, 5);
  const requestId = uuid(102);
  // The server commits and validates the first success, then the response is held in transit.
  const outcome = await executeTurn({ owner: 'owner', conversationId: 'current', key: requestId, requestHash: 'h', channel: 'web' }, async fence => {
    const saved = await conversationStore(db()).append('owner', 'current', 'Which seat?', savedReply, { sourceIds: ['cited-src'], sourceRevisions: [{ id: 'cited-src', revision: 3 }], memoryIds: ['cited-mem'], memoryRevisions: [{ id: 'cited-mem', updatedAt: 5 }] }, [], undefined, fence);
    assert.ok(saved);
    return { ...saved, reply: savedReply };
  });
  assert.equal(outcome.kind, 'completed');
  const held = outcome.kind === 'completed' ? outcome : null;
  if (change === 'source refreshed') sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',4) WHERE id='cited-src'").run();
  if (change === 'cited memory updated') sqlite.prepare("UPDATE records SET updated_at=6,data=json_set(data,'$.content','Window seats') WHERE id='cited-mem'").run();
  // Neither change moves the privacy revision, so a revision-only shortcut would wrongly apply it.
  const revision = await fetchPrivacyRevision(server);
  assert.equal(arrivalDecision(held!.privacyRevision, revision), 'apply');
  // Release: the client always re-reads the canonical receipt for the SAME request key.
  const confirmed = await fetchTurnStatus(requestId, 'current', server);
  const decision = deliveredResultDecision(String((held!.result as Data).id), confirmed, await fetchPrivacyRevision(server));
  assert.equal(decision, change === 'unaffected' ? 'apply' : 'drop');
  if (change === 'unaffected') assert.equal((confirmed as Data).id, (held!.result as Data).id, 'same canonical identity');
  assert.equal(messages('current').length, 2, 'nothing was regenerated');
  assert.equal((await readTurn('owner', `agent-run:owner:${requestId}`))?.messageId, (held!.result as Data).id, 'same request key and receipt');
});

test('an operational failure on the second evidence-anchor read is uncertainty, not invalidity: the draft survives', async t => {
  const { insert, sqlite, failOnce } = fixture(t);
  ownerSession(t, sqlite);
  const memory = await learnedMemoryFixture(t, insert);
  insert('current', 'conversation', { title: 'Now', preview: '', messageCount: 0 }, 10);
  const store = actionsStore(db(), { connection: async () => ({ fingerprint: 'f', guards: [] }), execute: async () => { throw new Error('must not execute'); }, reconcile: async () => null });
  const draft = await store.create('owner', { kind: 'email', to: 'ada@example.test', subject: 'Trip', body: 'SECOND_READ_CANARY' }, { conversationId: 'current', memoryRevisions: [{ id: 'mem', updatedAt: 5 }], autoMemoryGuards: await autoMemorySnapshots('owner', [memory]) });
  const row = () => sqlite.prepare('SELECT data,updated_at FROM records WHERE id=?').get(draft.id) as { data: string; updated_at: number } | undefined;
  const before = row();
  // The eligibility read succeeds; the snapshot read (second anchor lookup) fails once.
  let anchorReads = 0;
  failOnce(sql => learnedEvidenceRead(sql) && ++anchorReads === 2);
  const uncertain = await ROUTE_GET(new Request(`https://oron.test/api/actions/${draft.id}`));
  assert.equal(uncertain.status, 503);
  assert.doesNotMatch(await uncertain.text(), /SECOND_READ_CANARY/);
  assert.deepEqual(row(), before, 'the exact draft row survives');
  const next = await ROUTE_GET(new Request(`https://oron.test/api/actions/${draft.id}`));
  assert.equal(next.status, 200, 'the next read succeeds');
  assert.equal((await next.json() as Data).id, draft.id);
});

test('encoded public-watch IDs work in the watch control routes', async t => {
  const { insert, sqlite } = fixture(t);
  sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner', 'owner', 1);
  (globalThis as Data).__oronTurnTestUser = { userId: 'owner' };
  t.after(() => { delete (globalThis as Data).__oronTurnTestUser; });
  const sourceId = 'public-source:fixture', watchId = 'public-watch:fixture';
  insert(sourceId, 'source', { provider:'public-page', status:'ready', accessStatus:'available', content:'Snapshot' });
  insert(watchId, 'watch', { title:'Fixture', kind:'watch', status:'active', sourceId, dueAt:Date.now()+60_000 });
  const path=`https://oron.test/api/followups/${encodeURIComponent(watchId)}`;
  const post=(suffix:string, body:Data={})=>POST(new Request(`${path}/${suffix}`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) }));
  assert.equal((await post('stop')).status,200);
  assert.equal((await post('resume')).status,200);
  assert.equal((await post('snooze',{until:Date.now()+120_000})).status,200);
  assert.equal((await ROUTE_DELETE(new Request(path,{method:'DELETE'}))).status,200);
  assert.equal(sqlite.prepare('SELECT id FROM records WHERE id=?').get(watchId),undefined);
  assert.equal(sqlite.prepare('SELECT id FROM records WHERE id=?').get(sourceId),undefined);
});
