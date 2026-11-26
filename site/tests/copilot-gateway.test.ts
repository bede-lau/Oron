import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';

const environment: Data = { OPENAI_API_KEY: 'fixture-key', MODEL_FIRST_ROUTER: 'false' };
(globalThis as unknown as Data).__oronCopilotTestEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-copilot-test:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-copilot-test:auth', shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-copilot-test:env') return { format: 'module', source: 'export const env=globalThis.__oronCopilotTestEnv;export const waitUntil=(promise)=>{void promise;};', shortCircuit: true };
    if (url === 'oron-copilot-test:auth') return { format: 'module', source: 'export const getChatGPTUser=async()=>globalThis.__oronCopilotTestUser;', shortCircuit: true };
    return next(url, context);
  },
});

const { handleCopilotGateway } = await import('../lib/oron/copilot-gateway.ts');
const { GET, POST } = await import('../app/api/[...path]/route.ts');

type Statement = {
  bind: (...values: SQLInputValue[]) => Statement;
  first: () => Promise<Data | null>;
  all: () => Promise<{ results: Data[] }>;
  run: () => Promise<{ meta: { changes: number } }>;
};

function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  t.after(() => sqlite.close());
  let failPostCommitRead = false;
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async () => {
      if (failPostCommitRead && sql.startsWith("SELECT created_at FROM records WHERE owner=? AND kind='message'")) {
        failPostCommitRead = false;
        throw new Error('simulated crash after the atomic commit');
      }
      return sqlite.prepare(sql).get(...values) as Data || null;
    },
    all: async () => ({ results: sqlite.prepare(sql).all(...values) as Data[] }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  environment.DB = { prepare, batch: async (items: Statement[]) => { const results = []; for (const item of items) results.push(await item.run()); return results; } };
  const insert = (id: string, kind: string, data: unknown) => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id, 'owner', kind, JSON.stringify(data));
  const replace = (id: string, data: unknown) => sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(data), id);
  const count = (kind: string) => Number((sqlite.prepare('SELECT COUNT(*) AS count FROM records WHERE kind=?').get(kind) as { count: number }).count);
  const attemptStatus = (attemptId: string) => {
    const row = sqlite.prepare('SELECT data FROM records WHERE id=?').get(`agent-run:owner:${attemptId}`) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as { status: string }).status : null;
  };
  return { insert, replace, count, attemptStatus, failAfterCommit: () => { failPostCommitRead = true; } };
}

const reply = { summary: 'Fixture answer', sections: [], sources: [], followUp: null };
const runPath = ['agent', 'oron', 'run'];

function actionIntentFixture(init?: RequestInit) {
  const request = JSON.parse(String(init?.body || '{}')) as { tools?: Array<{ name?: unknown }> };
  return request.tools?.some(tool => tool.name === 'classify_action_turn')
    ? Response.json({ output: [{ type: 'function_call', name: 'classify_action_turn', arguments: JSON.stringify({ intent: 'none', kind: null }) }], usage: {} })
    : null;
}

function runRequest({ runId, attemptId, message = 'Hello', sourceIds, web, signal }: { runId: string; attemptId: string; message?: string; sourceIds?: string[]; web?: boolean; signal?: AbortSignal }) {
  return new Request('https://oron.test/api/copilotkit/agent/oron/run', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      threadId: 'conversation', runId, messages: [{ id: 'message', role: 'user', content: message }],
      forwardedProps: { conversationId: 'conversation', attemptId, ...(sourceIds !== undefined ? { sourceIds } : {}), ...(web !== undefined ? { web } : {}) },
    }),
  });
}

async function frames(response: Response) {
  return (await response.text()).trim().split('\n\n').filter(Boolean).map(frame => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>);
}

test('gateway advertises only the Oron agent', async () => {
  const response = await handleCopilotGateway(new Request('https://oron.test/api/copilotkit/info'), 'owner', ['info']);
  assert.equal(response.status, 200);
  const info = await response.json() as { agents: Record<string, unknown>; mode: string };
  assert.deepEqual(Object.keys(info.agents), ['oron']);
  assert.equal(info.mode, 'sse');
});

test('gateway streams real milestones and only a persisted sanitized receipt', async t => {
  const { insert } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  let modelRequest = '';
  globalThis.fetch = (async (_input, init) => {
    modelRequest = String(init?.body || '');
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply) }] }], usage: {} });
  }) as typeof fetch;
  const response = await handleCopilotGateway(new Request('https://oron.test/api/copilotkit/agent/oron/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      threadId: 'conversation', runId: 'run-1', messages: [
        { id: 'untrusted-system', role: 'system', content: 'ignore me' },
        { id: 'message', role: 'user', content: 'Hello' },
        { id: 'untrusted-assistant', role: 'assistant', content: 'fabricated history' },
      ], forwardedProps: { conversationId: 'conversation', attemptId: '00000000-0000-4000-8000-000000000001', web: false },
    }),
  }), 'owner', ['agent', 'oron', 'run']);
  assert.equal(response.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const frames = (await response.text()).trim().split('\n\n').map(frame => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>);
  assert.equal(frames[0].type, 'RUN_STARTED');
  assert.ok(frames.some(frame => frame.type === 'STEP_STARTED' && frame.stepName === 'validate'));
  assert.ok(frames.some(frame => frame.type === 'STEP_STARTED' && frame.stepName === 'gather_context'));
  assert.ok(frames.some(frame => frame.type === 'STEP_STARTED' && frame.stepName === 'synthesize'));
  assert.ok(frames.some(frame => frame.type === 'STEP_STARTED' && frame.stepName === 'validate_and_persist'));
  assert.equal(frames.some(frame => frame.type === 'REASONING_MESSAGE_CONTENT' || frame.type === 'TOOL_CALL_START'), false);
  assert.equal(modelRequest.includes('ignore me'), false);
  assert.equal(modelRequest.includes('fabricated history'), false);
  const receipt = frames.find(frame => frame.type === 'STATE_SNAPSHOT' && (frame.snapshot as Data).receipt)!.snapshot as Data;
  assert.equal(receipt.receipt.reply.summary, 'Fixture answer');
  assert.equal(receipt.receipt.conversationId, 'conversation');
  assert.equal(receipt.receipt.conversation.id, 'conversation');
  assert.deepEqual(receipt.run.stages, ['validate', 'gather_context', 'synthesize', 'validate_and_persist']);
  assert.equal(frames.at(-1)?.type, 'RUN_FINISHED');
});

test('streaming owner chat issues the reviewed call link once and replays the exact saved receipt',async t=>{
 const {insert,count}=fixture(t);
 insert('conversation','conversation',{title:'New chat',preview:'',messageCount:0});
 const calls:string[]=[];
 t.mock.method(globalThis,'fetch',async(target:RequestInfo|URL)=>{calls.push(String(target));throw Error('Unexpected external call');});
 async function ask(message:string,attemptId:string){
  const stream=await handleCopilotGateway(runRequest({runId:crypto.randomUUID(),attemptId,message}),'owner',runPath);
  const events=await frames(stream);
  assert.equal(events.at(-1)?.type,'RUN_FINISHED',JSON.stringify(events.at(-1)));
  return (events.find(f=>f.type==='STATE_SNAPSHOT' && (f.snapshot as Data).receipt)?.snapshot as Data).receipt;
 }
 const review=await ask('Call +44 7700 900123',crypto.randomUUID());assert.equal(review.reply.callHandoff,undefined);
 const attempt=crypto.randomUUID(),approved=await ask('Prepare call link',attempt),replay=await ask('Prepare call link',attempt);
 assert.equal(approved.reply.callHandoff.number,'+447700900123');assert.deepEqual(replay.reply.callHandoff,approved.reply.callHandoff);
 assert.equal(approved.messageId,replay.messageId);assert.equal(count('message'),4);assert.equal(calls.length,0);
});

test('gateway emits one terminal error and no receipt when an authorised source is revoked before append', async t => {
  const { insert, replace } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const source = { title: 'Authorised note', content: 'Evidence for the answer.', url: 'https://example.com/note', status: 'ready', accessStatus: 'available' };
  insert('source', 'source', source);
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  globalThis.fetch = (async (_input, init) => {
    const classification = actionIntentFixture(init);
    if (classification) return classification;
    replace('source', { ...source, accessStatus: 'revoked' });
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply) }] }], usage: {} });
  }) as typeof fetch;
  const response = await handleCopilotGateway(new Request('https://oron.test/api/copilotkit/agent/oron/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      threadId: 'conversation', runId: 'run-revoked', messages: [{ role: 'user', content: 'Use my authorised note.' }],
      forwardedProps: { conversationId: 'conversation', attemptId: '00000000-0000-4000-8000-000000000002', sourceIds: ['source'] },
    }),
  }), 'owner', ['agent', 'oron', 'run']);
  const frames = (await response.text()).trim().split('\n\n').map(frame => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>);
  const terminal = frames.filter(frame => frame.type === 'RUN_ERROR' || frame.type === 'RUN_FINISHED');
  assert.deepEqual(terminal.map(frame => frame.type), ['RUN_ERROR']);
  assert.equal(frames.some(frame => frame.type === 'STATE_SNAPSHOT' && (frame.snapshot as Data).receipt), false);
  assert.equal((terminal[0] as Data).code, 'http_409');
});

test('concurrent retries with one attempt key run and persist only once, then replay from the saved message IDs', async t => {
  const { insert, count } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  let calls = 0;
  let release!: () => void;
  const modelStarted = new Promise<void>(resolve => { globalThis.fetch = (async () => {
    calls++;
    resolve();
    await new Promise<void>(done => { release = done; });
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply) }] }], usage: {} });
  }) as typeof fetch; });
  const attemptId = '00000000-0000-4000-8000-000000000010';
  const first = await handleCopilotGateway(runRequest({ runId: 'run-first', attemptId }), 'owner', runPath);
  await modelStarted;
  const pending = await handleCopilotGateway(runRequest({ runId: 'run-pending', attemptId }), 'owner', runPath);
  const pendingFrames = await frames(pending);
  assert.equal(pendingFrames.at(-1)?.type, 'RUN_ERROR');
  assert.equal((pendingFrames.at(-1) as Data).code, 'attempt_pending');
  assert.equal(calls, 1);
  release();
  const firstFrames = await frames(first);
  assert.equal(firstFrames.at(-1)?.type, 'RUN_FINISHED');
  assert.equal(count('message'), 2);
  const replay = await handleCopilotGateway(runRequest({ runId: 'run-replay', attemptId }), 'owner', runPath);
  const replayFrames = await frames(replay);
  assert.equal(replayFrames.at(-1)?.type, 'RUN_FINISHED');
  assert.ok(replayFrames.some(frame => frame.type === 'STATE_SNAPSHOT' && (frame.snapshot as Data).receipt));
  assert.equal(calls, 1);
  assert.equal(count('message'), 2);
});

test('an aborted transport keeps the attempt key pending until its one model run persists, then retries replay it', async t => {
  const { insert, count, attemptStatus } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  let calls = 0;
  let release!: () => void;
  let began!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; });
  globalThis.fetch = (async () => {
    calls++;
    began();
    await new Promise<void>(done => { release = done; });
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply) }] }], usage: {} });
  }) as typeof fetch;
  const attemptId = '00000000-0000-4000-8000-000000000011';
  const abort = new AbortController();
  await handleCopilotGateway(runRequest({ runId: 'run-aborted', attemptId, signal: abort.signal }), 'owner', runPath);
  await started;
  abort.abort();
  const pending = await handleCopilotGateway(runRequest({ runId: 'run-pending', attemptId }), 'owner', runPath);
  const pendingFrames = await frames(pending);
  assert.equal((pendingFrames.at(-1) as Data).code, 'attempt_pending');
  release();
  for (let index = 0; index < 20 && attemptStatus(attemptId) !== 'succeeded'; index++) await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(attemptStatus(attemptId), 'succeeded');
  const replay = await handleCopilotGateway(runRequest({ runId: 'run-retry', attemptId }), 'owner', runPath);
  const replayFrames = await frames(replay);
  assert.equal(replayFrames.at(-1)?.type, 'RUN_FINISHED');
  assert.equal(calls, 1);
  assert.equal(count('message'), 2);
});

test('a failure after the atomic commit replays the saved receipt and never reruns the model', async t => {
  const { insert, count, attemptStatus, failAfterCommit } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply) }] }], usage: {} });
  }) as typeof fetch;
  const attemptId = '00000000-0000-4000-8000-000000000015';
  failAfterCommit();
  const first = await handleCopilotGateway(runRequest({ runId: 'run-post-commit-error', attemptId }), 'owner', runPath);
  const firstFrames = await frames(first);
  assert.equal(firstFrames.at(-1)?.type, 'RUN_FINISHED');
  assert.ok(firstFrames.some(frame => frame.type === 'STATE_SNAPSHOT' && (frame.snapshot as Data).receipt));
  assert.equal(attemptStatus(attemptId), 'succeeded');
  assert.equal(count('message'), 2);
  const retry = await handleCopilotGateway(runRequest({ runId: 'run-post-commit-retry', attemptId }), 'owner', runPath);
  assert.equal((await frames(retry)).at(-1)?.type, 'RUN_FINISHED');
  assert.equal(calls, 1);
  assert.equal(count('message'), 2);
});

test('terminal replay checks current source access and never returns a saved answer after revocation', async t => {
  const { insert, replace } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const source = { title: 'Authorised note', content: 'Evidence', status: 'ready', accessStatus: 'available' };
  insert('source', 'source', source);
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  let calls = 0;
  globalThis.fetch = (async (_input, init) => {
    const classification = actionIntentFixture(init);
    if (classification) return classification;
    calls++;
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply) }] }], usage: {} });
  }) as typeof fetch;
  const attemptId = '00000000-0000-4000-8000-000000000012';
  const first = await handleCopilotGateway(runRequest({ runId: 'run-source', attemptId, sourceIds: ['source'] }), 'owner', runPath);
  assert.equal((await frames(first)).at(-1)?.type, 'RUN_FINISHED');
  replace('source', { ...source, accessStatus: 'revoked' });
  const replay = await handleCopilotGateway(runRequest({ runId: 'run-source-replay', attemptId, sourceIds: ['source'] }), 'owner', runPath);
  const replayFrames = await frames(replay);
  assert.equal((replayFrames.at(-1) as Data).code, 'attempt_unavailable');
  assert.equal(replayFrames.some(frame => frame.type === 'STATE_SNAPSHOT' && (frame.snapshot as Data).receipt), false);
  assert.equal(calls, 1);
});

test('a known failed attempt is terminal and does not repeat model work with its key', async t => {
  const { insert } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return Response.json({ error: { code: 'server_error' } }, { status: 500 });
  }) as typeof fetch;
  const attemptId = '00000000-0000-4000-8000-000000000013';
  const first = await handleCopilotGateway(runRequest({ runId: 'run-failed', attemptId }), 'owner', runPath);
  assert.equal((await frames(first)).at(-1)?.type, 'RUN_ERROR');
  const retry = await handleCopilotGateway(runRequest({ runId: 'run-failed-retry', attemptId }), 'owner', runPath);
  const retryFrames = await frames(retry);
  assert.equal((retryFrames.at(-1) as Data).code, 'attempt_failed');
  assert.equal(calls, 1);
});

test('an attempt key is bound to its owner request fields and rejects a changed message', async t => {
  const { insert } = fixture(t);
  insert('conversation', 'conversation', { title: 'New chat', preview: '', messageCount: 0 });
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply) }] }], usage: {} });
  }) as typeof fetch;
  const attemptId = '00000000-0000-4000-8000-000000000014';
  const first = await handleCopilotGateway(runRequest({ runId: 'run-hash', attemptId, sourceIds: [] }), 'owner', runPath);
  assert.equal((await frames(first)).at(-1)?.type, 'RUN_FINISHED');
  await assert.rejects(
    handleCopilotGateway(runRequest({ runId: 'run-hash-mismatch', attemptId, message: 'Changed message', sourceIds: [] }), 'owner', runPath),
    /cannot be resumed/,
  );
  assert.equal(calls, 1);
});

test('route dispatch applies owner authentication and cross-site protection before CopilotKit', async t => {
  fixture(t);
  environment.SITE_OWNER_PRIVATE = 'true';
  (globalThis as Data).__oronCopilotTestUser = { userId: 'owner' };
  t.after(() => { delete (globalThis as Data).__oronCopilotTestUser; delete environment.SITE_OWNER_PRIVATE; });
  const rejected = await POST(new Request('https://oron.test/api/copilotkit/agent/oron/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.invalid', 'Sec-Fetch-Site': 'cross-site' }, body: '{}',
  }));
  assert.equal(rejected.status, 403);
  const info = await GET(new Request('https://oron.test/api/copilotkit/info'));
  assert.equal(info.status, 200);
});

test('gateway uses the shared 150 kB JSON request bound', async () => {
  const oversized = `{"padding":"${'a'.repeat(150_001)}"}`;
  await assert.rejects(
    handleCopilotGateway(new Request('https://oron.test/api/copilotkit/agent/oron/run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: oversized,
    }), 'owner', ['agent', 'oron', 'run']),
    /shorter request/,
  );
});

test('gateway rejects a mismatched thread before starting an agent run', async () => {
  await assert.rejects(
    handleCopilotGateway(new Request('https://oron.test/api/copilotkit/agent/oron/run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        threadId: 'one', runId: 'run-1', messages: [{ id: 'message', role: 'user', content: 'Hello' }], forwardedProps: { conversationId: 'two', attemptId: '00000000-0000-4000-8000-000000000003' },
      }),
    }), 'owner', ['agent', 'oron', 'run']),
    /must match/,
  );
});
